-- Install after the credentials migration, one database per environment.
begin;
create table rendix_private.connection_policy (
 org uuid primary key references public.organizations on delete cascade,
 paused boolean not null default false
);
create table rendix_private.connections (
 id uuid primary key default gen_random_uuid(),
 org uuid not null references public.organizations on delete cascade,
 member_id uuid not null references public.organization_members(id) on delete cascade,
 actor uuid not null,
 role_at_consent text not null,
 scopes text[] not null,
 client text not null,
 resource text not null,
 redirect_uri text not null,
 challenge text not null,
 code_hash bytea unique,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '30 days',
 revoked_at timestamptz,
 access_hash bytea unique,
 access_until timestamptz,
 refresh_hash bytea unique,
 used_at timestamptz,
 check (scopes <@ array['projects:read','expenses:read','documents:read'] and cardinality(scopes)>0)
);
create index connection_member on rendix_private.connections(member_id);
create index connection_org on rendix_private.connections(org,created_at desc);
create table rendix_private.used_refresh (
 digest bytea primary key,
 connection_id uuid not null references rendix_private.connections on delete cascade,
 expires_at timestamptz not null
);
create index used_refresh_connection on rendix_private.used_refresh(connection_id);
create table rendix_private.activity (
 id bigint generated always as identity primary key,
 org uuid not null references public.organizations on delete cascade,
 actor uuid, connection_id uuid, channel text not null,
 operation text not null, outcome text not null, happened_at timestamptz not null default now()
);
create index activity_org on rendix_private.activity(org,happened_at desc,id desc);
create index activity_time on rendix_private.activity(happened_at);
create table rendix_private.minute_usage (
 bucket text primary key, minute timestamptz not null, hits int not null
);
alter table rendix_private.credentials add column permissions text[] not null default array['projects:read','expenses:read','documents:read'];
alter table rendix_private.connections enable row level security;
alter table rendix_private.connection_policy enable row level security;
alter table rendix_private.activity enable row level security;
alter table rendix_private.minute_usage enable row level security;
alter table rendix_private.used_refresh enable row level security;
revoke all on all tables in schema rendix_private from public,anon,authenticated;
revoke all on all sequences in schema rendix_private from public,anon,authenticated;

create function rendix_private.hit(k text) returns integer language sql volatile set search_path='' as $$
 insert into rendix_private.minute_usage as t values(k,date_trunc('minute',clock_timestamp()),1)
 on conflict (bucket) do update set hits=case when t.minute=excluded.minute then least(t.hits+1,10000) else 1 end,
 minute=excluded.minute returning hits
$$;

create function rendix_private.audit(o uuid,u uuid,c uuid,ch text,op text,result text) returns void language sql volatile set search_path='' as $$
 insert into rendix_private.activity(org,actor,connection_id,channel,operation,outcome) values(o,u,c,ch,op,result)
$$;
create function rendix_private.valid_scopes(sc text[]) returns boolean language sql immutable set search_path='' as $$
 select coalesce(cardinality(sc) between 1 and 3 and array_ndims(sc)=1
  and array_position(sc,null) is null and sc <@ array['projects:read','expenses:read','documents:read']
  and 'projects:read'=any(sc) and cardinality(sc)=(select count(distinct value) from unnest(sc) as value),false)
$$;

-- Public clients have exactly one approved redirect, issuer and resource per environment.
create function rendix_private.mcp_resource() returns text language sql stable set search_path='' as $$
 select case environment when 'staging' then 'https://rendix-mcp-staging.vercel.app/api/mcp'
 when 'production' then 'https://app.getrendix.com/api/mcp' end from rendix_private.credential_environment
$$;

create function rendix_private.live(c rendix_private.connections) returns boolean language sql stable set search_path='' as $$
 select c.revoked_at is null and c.expires_at>now() and c.resource=rendix_private.mcp_resource()
 and not exists (select 1 from rendix_private.connection_policy where org=c.org and paused)
 and exists(select 1 from public.organization_members m join auth.users u on u.id=m.user_id
   where m.id=c.member_id and m.user_id=c.actor and m.organization_id=c.org and m.role=c.role_at_consent
   and m.role in ('owner','admin') and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
$$;

create function rendix_private.connections_ui(p_org uuid,action text,target uuid,sc text[],params jsonb)
 returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 actor_id uuid:=auth.uid();
 member public.organization_members%rowtype;
 env text; code text; cid uuid; frozen boolean; needs_mfa boolean;
begin
 if actor_id is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' or auth.jwt()->>'client_id' is not null then
   raise insufficient_privilege;
 end if;
 select * into member from public.organization_members m where m.organization_id=p_org and m.user_id=actor_id for share;
 if not found or member.role not in ('owner','admin') then raise insufficient_privilege; end if;
 select environment into strict env from rendix_private.credential_environment;
 select exists(select 1 from rendix_private.connection_policy where org=p_org and paused) into frozen;
 needs_mfa:=(env='production' or exists(select 1 from auth.mfa_factors where user_id=actor_id and status='verified')) and coalesce(auth.jwt()->>'aal','')<>'aal2';
 if action in ('consent','resume','permissions') and needs_mfa then raise exception 'mfa_required' using errcode='42501'; end if;
 if action in ('consent','permissions') and not rendix_private.valid_scopes(sc) then raise invalid_parameter_value; end if;
 if action='consent' then
   if frozen or params->>'resource' is distinct from rendix_private.mcp_resource()
     or params->>'client_id' is distinct from 'https://chatgpt.com/oauth/client.json'
     or params->>'redirect_uri' is distinct from 'https://chatgpt.com/connector_platform_oauth_redirect'
     or params->>'code_challenge_method' is distinct from 'S256'
     or coalesce(params->>'code_challenge','') !~ '^[A-Za-z0-9_-]{43}$'
     or params->>'response_type' is distinct from 'code'
     or not (sc <@ string_to_array(coalesce(params->>'scope',''),' '))
     or rendix_private.hit('consent:'||actor_id)>10 then raise insufficient_privilege; end if;
   code:=translate(encode(extensions.gen_random_bytes(32),'base64'),'+/=','-_');
   insert into rendix_private.connections(org,member_id,actor,role_at_consent,scopes,client,resource,redirect_uri,challenge,code_hash)
   values(p_org,member.id,actor_id,member.role,sc,params->>'client_id',params->>'resource',params->>'redirect_uri',
     params->>'code_challenge',sha256(convert_to(code,'UTF8'))) returning id into cid;
   perform rendix_private.audit(p_org,actor_id,cid,'oauth','consent','ok');
   return jsonb_build_object('code',code);
 elsif action='revoke' then
   update rendix_private.connections set revoked_at=now(),access_hash=null,refresh_hash=null,code_hash=null
     where org=p_org and id=target and revoked_at is null;
   if not found then raise no_data_found; end if;
 elsif action in ('pause','resume') then
   frozen:=(action='pause');
   insert into rendix_private.connection_policy(org,paused) values(p_org,frozen)
   on conflict(org) do update set paused=excluded.paused;
 elsif action='permissions' then
   update rendix_private.credentials set permissions=sc where id=target and organization_id=p_org and revoked_at is null;
   if not found then raise no_data_found; end if;
 elsif action is distinct from 'list' then raise invalid_parameter_value;
 end if;
 if action<>'list' then perform rendix_private.audit(p_org,actor_id,target,'admin',action,'ok'); end if;
 return jsonb_build_object('environment',env,'resource',rendix_private.mcp_resource(),'paused',frozen,'needs_mfa',needs_mfa,
  'connections',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'account',u.email,'created_at',c.created_at,
    'expires_at',c.expires_at,'used_at',c.used_at,'scopes',c.scopes,
    'status',case when c.revoked_at is not null then 'revoked' when c.expires_at<=now() then 'expired'
    when not rendix_private.live(c) then 'disabled' else 'active' end) order by c.created_at desc)
   from rendix_private.connections c join auth.users u on u.id=c.actor where c.org=p_org and c.access_until is not null),'[]'::jsonb),
  'credentials',coalesce((select jsonb_agg(jsonb_build_object('id',k.id,'scopes',k.permissions)) from rendix_private.credentials k
   where k.organization_id=p_org and k.revoked_at is null),'[]'::jsonb),
  'alerts',(select count(*) from rendix_private.activity where org=p_org and outcome<>'ok' and happened_at>now()-interval '24 hours'),
  'activity',coalesce((select jsonb_agg(row_to_json(logs) order by logs.id desc) from
   (select a.id,a.happened_at,a.channel,a.operation,a.outcome,a.connection_id,u.email as account
    from rendix_private.activity a left join auth.users u on u.id=a.actor
    where a.org=p_org order by a.happened_at desc,a.id desc limit 50) logs),'[]'::jsonb));
end $$;
create function public.rendix_connections_v1(p_org uuid,p_action text default 'list',p_target uuid default null,
 p_scopes text[] default null,p_params jsonb default null)
 returns jsonb language sql volatile security invoker set search_path='' as $$
 select rendix_private.connections_ui(p_org,p_action,p_target,p_scopes,p_params)
$$;
-- Only opaque, high-entropy codes and tokens. No Supabase user session is delegated.
create function rendix_private.exchange(g text, secret text, client text, resource_url text, callback text, verifier text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 conn rendix_private.connections%rowtype;
 proof bytea:=sha256(convert_to(secret,'UTF8'));
 env text;
 access_value text;
 refresh_value text;
begin
 if client is distinct from 'https://chatgpt.com/oauth/client.json' or resource_url is distinct from rendix_private.mcp_resource()
  or secret is null or length(secret)>150 then return null; end if;
 if g='authorization_code' then
   select * into conn from rendix_private.connections where code_hash=proof for update;
   if not found or conn.created_at<=now()-interval '3 minutes' or callback is distinct from conn.redirect_uri
     or coalesce(verifier,'') !~ '^[a-zA-Z0-9._~-]{43,128}$'
     or conn.challenge<>translate(encode(sha256(convert_to(verifier,'UTF8')),'base64'),'+/=','-_') then return null; end if;
 elsif g='refresh_token' then
   select * into conn from rendix_private.connections where refresh_hash=proof for update;
   if not found then
     update rendix_private.connections c set revoked_at=now(), access_hash=null,refresh_hash=null
       from rendix_private.used_refresh f where f.digest=proof and f.connection_id=c.id and c.revoked_at is null
       returning c.* into conn;
     if found then perform rendix_private.audit(conn.org,conn.actor,conn.id,'oauth','refresh_token','replay'); end if;
     return null;
   end if;
 elsif g='revoke' then
   update rendix_private.connections set revoked_at=now(),access_hash=null,refresh_hash=null
     where revoked_at is null and (refresh_hash=proof or access_hash=sha256(convert_to('rendix-v1:'||encode(proof,'hex'),'UTF8')))
     returning * into conn;
   if found then perform rendix_private.audit(conn.org,conn.actor,conn.id,'oauth','revoke','ok'); end if;
   return null;
 else return null; end if;
 if not rendix_private.live(conn) or conn.client<>client or conn.resource<>resource_url then return null; end if;
 delete from rendix_private.used_refresh where expires_at<now();
 delete from rendix_private.connections where access_until is null and created_at<now()-interval '1 day';
 delete from rendix_private.minute_usage where minute<now()-interval '1 day';
 delete from rendix_private.activity where id in (select id from rendix_private.activity where happened_at<now()-interval '90 days' order by happened_at limit 2000);
 if g='refresh_token' then
  insert into rendix_private.used_refresh values(proof,conn.id,conn.expires_at);
 end if;
 select environment into strict env from rendix_private.credential_environment;
 access_value:='rdx_'||env||'_oauth_'||translate(encode(extensions.gen_random_bytes(32),'base64'),'+/=','-_');
 refresh_value:='rfr_'||translate(encode(extensions.gen_random_bytes(48),'base64'),'+/=','-_');
 update rendix_private.connections set code_hash=null,
  access_until=least(conn.expires_at,now()+interval '15 minutes'),
  access_hash=sha256(convert_to('rendix-v1:'||encode(sha256(convert_to(access_value,'UTF8')),'hex'),'UTF8')),
  refresh_hash=sha256(convert_to(refresh_value,'UTF8')) where id=conn.id;
 perform rendix_private.audit(conn.org,conn.actor,conn.id,'oauth',g,'ok');
 return jsonb_build_object('access_token',access_value,'refresh_token',refresh_value,'token_type','Bearer',
   'expires_in',least(900,floor(extract(epoch from (conn.expires_at-now())))::int),'scope',array_to_string(conn.scopes,' '));
end $$;
create function public.rendix_token_v1(p_grant text,p_secret text,p_client text,p_resource text,
 p_redirect text default null,p_verifier text default null) returns jsonb
 language sql volatile security invoker set search_path='' as $$
 select rendix_private.exchange(p_grant,p_secret,p_client,p_resource,p_redirect,p_verifier)
$$;

create function rendix_private.trace_key() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' or old.revoked_at is distinct from new.revoked_at or old.label is distinct from new.label then
  perform rendix_private.audit(new.organization_id,auth.uid(),new.id,new.interface,
   case when tg_op='INSERT' then 'create' when new.revoked_at is not null then 'revoke' else 'rename' end,'ok');
 end if;
 return new;
end $$;
create trigger integration_activity after insert or update of label,revoked_at on rendix_private.credentials
 for each row execute function rendix_private.trace_key();

-- Role changes invalidate the grant permanently. Deleting membership cascades.
create function rendix_private.member_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare r record;
begin
 for r in update rendix_private.connections set revoked_at=now(),access_hash=null,refresh_hash=null,code_hash=null
    where member_id=old.id and revoked_at is null returning * loop
   perform rendix_private.audit(r.org,r.actor,r.id,'oauth','membership','revoked');
 end loop;
 return new;
end $$;
create trigger invalidate_chatgpt after update of role,user_id,organization_id on public.organization_members
 for each row when (old.role is distinct from new.role or old.user_id is distinct from new.user_id or old.organization_id is distinct from new.organization_id)
 execute function rendix_private.member_changed();

-- Per-organization and per-principal counters also apply to direct PostgREST requests.
create or replace function public.rendix_read_v1(
 p_proof text,p_environment text,p_interface text,p_resource text,p_filters jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 access_row record; payload jsonb; page_size int; min_date timestamptz; after_date timestamptz; after_id uuid;
 conn rendix_private.connections%rowtype; actor uuid; sc text[]; quota int; user_quota int; credential_quota int;
 digest bytea; event text; env text;
begin
 if p_proof is null or p_proof !~ '^[a-f0-9]{64}$' then return null; end if;
 select environment into strict env from rendix_private.credential_environment;
 if env is distinct from p_environment then return null; end if;
 digest:=sha256(convert_to('rendix-v1:'||p_proof,'UTF8'));
 if p_interface='oauth' then
   select * into conn from rendix_private.connections where access_hash=digest;
   if not found or conn.access_until<=now() or not rendix_private.live(conn) then return null; end if;
   select conn.id as id,conn.org as organization_id,o.name into access_row from public.organizations o where o.id=conn.org;
   sc:=conn.scopes; actor:=conn.actor;
 else
   select c.id,c.organization_id,o.name,k.permissions into access_row
    from rendix_private.credential_state c join rendix_private.credentials k on k.id=c.id
    join public.organizations o on o.id=c.organization_id where c.environment=env
     and c.interface=p_interface and c.status='active' and c.verifier=digest;
   if not found then return null; end if;
   sc:=access_row.permissions;
 end if;
 if exists(select 1 from rendix_private.connection_policy where org=access_row.organization_id and paused) then return null; end if;
 if p_resource is null or p_resource not in ('context','projects','expenses') then return null; end if;
 event:=case when p_filters->>'_document'='true' then 'documents' else p_resource end;
 quota:=rendix_private.hit('org:'||access_row.organization_id);
 user_quota:=rendix_private.hit('actor:'||coalesce(actor,access_row.id));
 credential_quota:=rendix_private.hit('key:'||access_row.id);
 if quota>1200 or user_quota>360 or credential_quota>240 then
   if quota=1201 or user_quota=361 or credential_quota=241 then
    perform rendix_private.audit(access_row.organization_id,actor,access_row.id,p_interface,event,'rate_limited');
   end if;
   return jsonb_build_object('failure','rate_limited');
 end if;
 if p_resource<>'context' and (not (p_resource||':read'=any(sc)) or not (event||':read'=any(sc))) then
   perform rendix_private.audit(access_row.organization_id,actor,access_row.id,p_interface,event,'denied');
   return jsonb_build_object('failure','forbidden');
 end if;
 if actor is not null then
   update rendix_private.connections set used_at=now() where id=access_row.id and revoked_at is null;
   if not found then return null; end if;
 end if;
 perform rendix_private.audit(access_row.organization_id,actor,access_row.id,p_interface,event,'ok');
 if p_resource='context' then
   return jsonb_build_object('integration',access_row.id,'id',access_row.organization_id,'name',access_row.name,'permissions',sc);
 end if;
  page_size := greatest(1,least(100,coalesce((p_filters->>'limit')::int,50)));
  min_date := coalesce((p_filters->>'updated_since')::timestamptz, '-infinity'::timestamptz);
  after_date := (p_filters->>'after_at')::timestamptz;
  after_id := (p_filters->>'after_id')::uuid;
  if p_resource='projects' then
    select coalesce(jsonb_agg(q order by q.updated_at,q.id),'[]'::jsonb) into payload from (
      select p.id,p.custom_id,p.name,p.client,p.status,p.sale_amount,p.projected_cost,
        p.projected_margin,p.real_cost,p.real_margin,p.start_date,p.end_date,
        p.purchase_order,p.hes,p.invoice,p.sale_invoice,p.created_at,p.updated_at,
        array_remove(array[
          case when nullif(p.purchase_order_url,'') is not null then 'purchase_order' end,
          case when nullif(p.hes_url,'') is not null then 'hes' end,
          case when nullif(p.sale_invoice_url,'') is not null then 'sale_invoice' end
        ],null) as attachments
      from public.projects p
      where p.organization_id=access_row.organization_id
        and p.updated_at>=min_date
        and (after_date is null or (p.updated_at,p.id)>(after_date,after_id))
        and (p_filters->>'id' is null or p.id=(p_filters->>'id')::uuid)
        and (p_filters->>'custom_id' is null or p.custom_id=p_filters->>'custom_id')
        and (p_filters->>'status' is null or p.status=p_filters->>'status')
      order by p.updated_at,p.id limit page_size
    ) q;
  elsif p_resource='expenses' then
    select coalesce(jsonb_agg(q order by q.updated_at,q.id),'[]'::jsonb) into payload from (
      select e.id,e.project_id,e.description,e.date,e.category,e.supplier,e.status,e.credit_due_date,
        e.document_type,e.document_number,e.invoice_number,e.net_amount,e.tax_amount,e.amount,e.created_at,e.updated_at,
        case when nullif(e.receipt_url,'') is not null then array['receipt'] else array[]::text[] end as attachments
      from public.expenses e
      join public.projects p on p.id=e.project_id and p.organization_id=e.organization_id
      where e.organization_id=access_row.organization_id
        and e.updated_at>=min_date
        and (after_date is null or (e.updated_at,e.id)>(after_date,after_id))
        and (p_filters->>'id' is null or e.id=(p_filters->>'id')::uuid)
        and (p_filters->>'project_id' is null or e.project_id=(p_filters->>'project_id')::uuid)
        and (p_filters->>'status' is null or e.status=p_filters->>'status')
        and (p_filters->>'category' is null or e.category=p_filters->>'category')
        and (p_filters->>'date_from' is null or e.date>=(p_filters->>'date_from')::date)
        and (p_filters->>'date_to' is null or e.date<=(p_filters->>'date_to')::date)
      order by e.updated_at,e.id limit page_size
    ) q;
  else
    return null;
  end if;
  if not ('documents:read'=any(sc)) then
    select coalesce(jsonb_agg((row_data - array['purchase_order','hes','invoice','sale_invoice','document_type',
      'document_number','invoice_number']) || jsonb_build_object('attachments','[]'::jsonb) order by n),'[]'::jsonb)
    into payload from jsonb_array_elements(payload) with ordinality rows(row_data,n);
  end if;
  return jsonb_build_object('id',access_row.organization_id,'data',payload);
end;
$$;
revoke all on function public.rendix_read_v1(text,text,text,text,jsonb) from public,authenticated,anon;
grant execute on function public.rendix_read_v1(text,text,text,text,jsonb) to anon;

-- No client has table access. Private helpers are not exposed through PostgREST.
revoke execute on function rendix_private.hit(text),rendix_private.audit(uuid,uuid,uuid,text,text,text),
 rendix_private.valid_scopes(text[]),rendix_private.mcp_resource(),rendix_private.live(rendix_private.connections),
 rendix_private.connections_ui(uuid,text,uuid,text[],jsonb),rendix_private.exchange(text,text,text,text,text,text),
 rendix_private.trace_key(),rendix_private.member_changed() from public,anon,authenticated;
grant usage on schema rendix_private to anon,authenticated;
grant execute on function rendix_private.manage_credentials(uuid,text,uuid,text,text,int) to authenticated;
grant execute on function rendix_private.connections_ui(uuid,text,uuid,text[],jsonb) to authenticated;
grant execute on function rendix_private.exchange(text,text,text,text,text,text) to anon;
revoke all on function public.rendix_token_v1(text,text,text,text,text,text) from public,authenticated,anon;
revoke all on function public.rendix_connections_v1(uuid,text,uuid,text[],jsonb) from public,authenticated,anon;
grant execute on function public.rendix_token_v1(text,text,text,text,text,text) to anon;
grant execute on function public.rendix_connections_v1(uuid,text,uuid,text[],jsonb) to authenticated;
commit;

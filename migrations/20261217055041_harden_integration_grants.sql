-- Explicit opt-in per organization. Production starts empty even after deployment.
begin;
create table rendix_private.oauth_organizations (
 org uuid primary key references public.organizations on delete cascade
);
alter table rendix_private.oauth_organizations enable row level security;
revoke all on rendix_private.oauth_organizations from public,anon,authenticated;
insert into rendix_private.oauth_organizations(org)
 select id from public.organizations where id='8679145d-6e7e-4886-b62c-4dd32ec2933e' and name='Rendix Team'
 and exists(select 1 from rendix_private.credential_environment where environment='staging');

create or replace function rendix_private.live(c rendix_private.connections) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from rendix_private.oauth_organizations where org=c.org)
 and c.revoked_at is null and c.expires_at>now() and c.resource=rendix_private.mcp_resource()
 and not exists (select 1 from rendix_private.connection_policy where org=c.org and paused)
 and exists(select 1 from public.organization_members m join auth.users u on u.id=m.user_id
   where m.id=c.member_id and m.user_id=c.actor and m.organization_id=c.org and m.role=c.role_at_consent
   and m.role in ('owner','admin') and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
$$;

create or replace function rendix_private.connections_ui(p_org uuid,action text,target uuid,sc text[],params jsonb)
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
   if not exists(select 1 from rendix_private.oauth_organizations where org=p_org) or frozen or params->>'resource' is distinct from rendix_private.mcp_resource()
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
 return jsonb_build_object('oauth_enabled',exists(select 1 from rendix_private.oauth_organizations where org=p_org),
  'environment',env,'resource',rendix_private.mcp_resource(),'paused',frozen,'needs_mfa',needs_mfa,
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

-- Enforce AAL2 at the point of issuance, including direct calls to the credentials RPC.
create function rendix_private.guard_integration_key() returns trigger
 language plpgsql security definer set search_path='' as $$
begin
 if (exists(select 1 from rendix_private.credential_environment where environment='production')
     or exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified'))
     and coalesce(auth.jwt()->>'aal','')<>'aal2' then
   raise exception 'mfa_required' using errcode='42501';
 end if;
 return new;
end $$;
revoke all on function rendix_private.guard_integration_key() from public,anon,authenticated;
create trigger guard_integration_key before insert on rendix_private.credentials
 for each row execute function rendix_private.guard_integration_key();

-- Keep the elevated read implementation outside the exposed PostgREST schema.
alter function public.rendix_read_v1(text,text,text,text,jsonb) set schema rendix_private;
revoke all on function rendix_private.rendix_read_v1(text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function rendix_private.rendix_read_v1(text,text,text,text,jsonb) to anon;
create function public.rendix_read_v1(
 p_proof text,p_environment text,p_interface text,p_resource text,p_filters jsonb default '{}'::jsonb
) returns jsonb language sql volatile security invoker set search_path='' as $$
 select rendix_private.rendix_read_v1(p_proof,p_environment,p_interface,p_resource,p_filters)
$$;
revoke all on function public.rendix_read_v1(text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.rendix_read_v1(text,text,text,text,jsonb) to anon;
commit;

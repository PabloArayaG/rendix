-- A delegation belongs to a single membership. It never grants API key management.
begin;
create table rendix_private.member_oauth_grants (
 member_id uuid primary key references public.organization_members(id) on delete cascade,
 org uuid not null references public.organizations(id) on delete cascade,
 actor uuid not null references auth.users(id) on delete cascade,
 email_digest bytea not null check (octet_length(email_digest)=32),
 granted_at timestamptz not null default now()
);
alter table rendix_private.member_oauth_grants enable row level security;
revoke all on rendix_private.member_oauth_grants from public, anon, authenticated;

create function rendix_private.delegated(p_member uuid,p_org uuid,p_actor uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select exists(
   select from rendix_private.member_oauth_grants g
   join public.organization_members m on m.id=g.member_id and m.organization_id=g.org and m.user_id=g.actor
   join auth.users u on u.id=g.actor
   join rendix_private.oauth_organizations o on o.org=g.org
   where g.member_id=p_member and g.org=p_org and g.actor=p_actor and m.role='member'
   and u.email_confirmed_at is not null and u.deleted_at is null
   and (u.banned_until is null or u.banned_until<=now())
   and g.email_digest=sha256(convert_to(lower(u.email),'UTF8'))
 )
$$;
revoke all on function rendix_private.delegated(uuid,uuid,uuid) from public,anon,authenticated;

-- Prevent previous tokens from becoming valid again on re-grant.
create function rendix_private.clear_member_oauth() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='organization_members' then
   delete from rendix_private.member_oauth_grants where member_id=old.id;
   return new;
 end if;
 update rendix_private.connections set revoked_at=now(),access_hash=null,refresh_hash=null,code_hash=null
   where member_id=old.member_id and org=old.org and actor=old.actor and revoked_at is null;
 return old;
end $$;
revoke all on function rendix_private.clear_member_oauth() from public,anon,authenticated;
create trigger remove_member_authorization after update of role,user_id,organization_id on public.organization_members
 for each row when (old.role is distinct from new.role or old.user_id is distinct from new.user_id or old.organization_id is distinct from new.organization_id)
 execute function rendix_private.clear_member_oauth();
create trigger remove_granted_connections after delete on rendix_private.member_oauth_grants
 for each row execute function rendix_private.clear_member_oauth();

create or replace function rendix_private.live(c rendix_private.connections) returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from rendix_private.oauth_organizations where org=c.org)
 and c.revoked_at is null and c.expires_at>now() and c.resource=rendix_private.mcp_resource()
 and not exists (select 1 from rendix_private.connection_policy where org=c.org and paused)
 and exists(select 1 from public.organization_members m join auth.users u on u.id=m.user_id
   where m.id=c.member_id and m.user_id=c.actor and m.organization_id=c.org and m.role=c.role_at_consent
   and (m.role in ('owner','admin') or rendix_private.delegated(m.id,m.organization_id,m.user_id))
   and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now()))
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
 if not found then raise insufficient_privilege; end if;
 if member.role not in ('owner','admin') then
   if action is null or action not in ('list','consent','revoke') then raise insufficient_privilege; end if;
   perform 1 from rendix_private.member_oauth_grants where member_id=member.id for share;
   if not found or not rendix_private.delegated(member.id,p_org,actor_id) then raise insufficient_privilege; end if;
 end if;
 select environment into strict env from rendix_private.credential_environment;
 select exists(select 1 from rendix_private.connection_policy where org=p_org and paused) into frozen;
 needs_mfa:=rendix_private.integration_mfa_needed(actor_id);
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
     where org=p_org and id=target and revoked_at is null
       and (member.role in ('owner','admin') or (actor=actor_id and member_id=member.id));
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
 if action<>'list' then perform rendix_private.audit(p_org,actor_id,target,
   case when member.role='member' then 'oauth' else 'admin' end,action,'ok'); end if;
 if member.role='member' then
   return jsonb_build_object('oauth_enabled',true,'delegated',true,'environment',env,
    'resource',rendix_private.mcp_resource(),'paused',frozen,'needs_mfa',needs_mfa,
    'connections',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'created_at',c.created_at,
      'expires_at',c.expires_at,'used_at',c.used_at,'scopes',c.scopes,
      'status',case when c.revoked_at is not null then 'revoked' when c.expires_at<=now() then 'expired'
      when not rendix_private.live(c) then 'disabled' else 'active' end) order by c.created_at desc)
      from rendix_private.connections c where c.org=p_org and c.actor=actor_id and c.member_id=member.id
        and c.access_until is not null),'[]'::jsonb),
    'credentials','[]'::jsonb,'activity','[]'::jsonb,'alerts',0);
 end if;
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

commit;

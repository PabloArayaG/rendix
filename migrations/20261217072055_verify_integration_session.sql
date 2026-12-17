-- Harden enrollment-sensitive integration actions. Staging without a factor
-- remains available for isolated demos. Production always requires MFA.
begin;

create function rendix_private.integration_mfa_needed(actor_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
 select case
   when not exists(select 1 from auth.users u where u.id=actor_id and u.deleted_at is null
     and (u.banned_until is null or u.banned_until<=now())) then true
   when (select environment from rendix_private.credential_environment)='staging'
     and not exists(select 1 from auth.mfa_factors where user_id=actor_id and status='verified')
     and coalesce(auth.jwt()->>'aal','')<>'aal2' then false
   else coalesce(auth.jwt()->>'aal','')<>'aal2' or not exists (
     select 1 from auth.sessions s
     join auth.mfa_factors f on f.id=s.factor_id and f.user_id=s.user_id and f.status='verified'
     where s.id=(auth.jwt()->>'session_id')::uuid and s.user_id=actor_id and s.aal='aal2'
       and (s.not_after is null or s.not_after>now())
   )
 end
$$;
revoke all on function rendix_private.integration_mfa_needed(uuid) from public,anon,authenticated;

create or replace function rendix_private.guard_integration_key() returns trigger
 language plpgsql security definer set search_path='' as $$
begin
 if rendix_private.integration_mfa_needed(auth.uid()) then
   raise exception 'mfa_required' using errcode='42501';
 end if;
 return new;
end $$;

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
commit;

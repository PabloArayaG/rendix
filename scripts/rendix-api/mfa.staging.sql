-- Run as a single transaction in the seeded staging project.
begin;
do $$
declare
 target uuid;
 actor uuid;
 state jsonb;
begin
 if (select environment from rendix_private.credential_environment) is distinct from 'staging'
 then raise exception 'staging only'; end if;
 select id,owner_id into strict target,actor from public.organizations where slug='rendix-api-demo';
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',actor,
   'aal','aal2','session_id',gen_random_uuid())::text,true);
 set local role authenticated;
 state:=public.rendix_connections_v1(target);
 if state->>'needs_mfa' is distinct from 'true' then raise exception 'missing live second factor'; end if;
 begin
   perform public.rendix_connections_v1(target,'resume');
   raise exception 'resume without session';
 exception when insufficient_privilege then
   if sqlerrm<>'mfa_required' then raise; end if;
 end;
 begin
   perform public.rendix_credentials_v1(target,'create',null,'api','Test stale AAL',30);
   raise exception 'key without session';
 exception when insufficient_privilege then
   if sqlerrm<>'mfa_required' then raise; end if;
 end;
 reset role;
end $$;
select 'passed' as stale_session_guard;
rollback;

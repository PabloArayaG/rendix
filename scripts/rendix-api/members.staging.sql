-- Run in staging only. All grants, changes and events roll back.
begin;
do $$
declare
 target uuid; other_org uuid; manager uuid; reader uuid; v text:=repeat('v',48); p jsonb; reply jsonb;
 app text:='https://chatgpt.com/oauth/client.json';
 redirect_uri text:='https://chatgpt.com/connector_platform_oauth_redirect';
 resource text:='https://rendix-mcp-staging.vercel.app/api/mcp';
 mid uuid; admin_conn uuid; cid uuid; code text; old_refresh text; proof text; next_proof text; k jsonb; i int;
begin
 select o.id,o.owner_id,g.viewer_id into strict target,manager,reader from public.organizations o
 join rendix_private.integrations g on g.organization_id=o.id where o.slug='rendix-api-demo' and g.environment='staging';
 select id into strict other_org from public.organizations where id<>target limit 1;
 p:=jsonb_build_object('response_type','code','client_id',app,'resource',resource,'redirect_uri',redirect_uri,
   'code_challenge_method','S256','code_challenge',translate(encode(sha256(convert_to(v,'UTF8')),'base64'),'+/=','-_'),
   'scope','projects:read expenses:read documents:read');
 insert into rendix_private.oauth_organizations(org) values(target);
 update public.organization_members set role='member' where organization_id=target and user_id=reader returning id into strict mid;
 set local role authenticated;
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',reader)::text,true);
 begin perform public.rendix_connections_v1(target); raise exception 'unexpected member access'; exception when insufficient_privilege then null; end;
 reset role;
 insert into rendix_private.member_oauth_grants(member_id,org,actor,email_digest)
 select mid,target,reader,sha256(convert_to(lower(email),'UTF8')) from auth.users where id=reader;
 if not rendix_private.delegated(mid,target,reader) then raise exception 'check staging user confirmation'; end if;
 set local role authenticated;
 begin perform public.rendix_connections_v1(other_org); raise exception 'cross organization'; exception when insufficient_privilege then null; end;
 begin perform public.rendix_connections_v1(target,'pause'); raise exception 'pause allowed'; exception when insufficient_privilege then null; end;
 begin perform public.rendix_connections_v1(target,'permissions',null,array['projects:read']); raise exception 'scopes change allowed'; exception when insufficient_privilege then null; end;
 begin perform public.rendix_connections_v1(target,'consent',null,array['projects:read','write'],p); raise exception 'write scope allowed'; exception when invalid_parameter_value then null; end;
 for i in 1..3 loop
  perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',case when i=1 then manager else reader end)::text,true);
  reply:=public.rendix_connections_v1(target,'consent',null,array['projects:read'],p);
  code:=reply->>'code';
  reset role;
  set local role anon;
  reply:=public.rendix_token_v1('authorization_code',code,app,resource,redirect_uri,v);
  proof:=encode(sha256(convert_to(reply->>'access_token','UTF8')),'hex');
  k:=public.rendix_read_v1(proof,'staging','oauth','context');
  if k->>'id' is distinct from target::text then raise exception 'wrong organization'; end if;
  cid:=(k->>'integration')::uuid;
  if i=1 then admin_conn:=cid; end if;
  if public.rendix_read_v1(proof,'staging','oauth','expenses')->>'failure' is distinct from 'forbidden' then raise exception 'overscope'; end if;
  reset role;
  set local role authenticated;
  if i=2 then
   reply:=public.rendix_connections_v1(target);
   if jsonb_array_length(reply->'connections')<>1 or reply#>>'{connections,0,id}' is distinct from cid::text
    or reply->'activity'<>'[]'::jsonb or reply->'credentials'<>'[]'::jsonb or reply::text like '%'||admin_conn::text||'%'
    then raise exception 'visibility'; end if;
   begin perform public.rendix_connections_v1(target,'revoke',admin_conn); raise exception 'revoked another account'; exception when no_data_found or insufficient_privilege then null; end;
   perform public.rendix_connections_v1(target,'revoke',cid);
  elsif i=3 then
   reset role;
   delete from rendix_private.member_oauth_grants where member_id=mid;
   set local role authenticated;
  end if;
  if i>1 then
   reset role;
   set local role anon;
   if public.rendix_read_v1(proof,'staging','oauth','context') is not null then raise exception 'stale token'; end if;
   reset role;
   set local role authenticated;
  end if;
 end loop;
 reset role;
end $$;
rollback;

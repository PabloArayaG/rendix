-- Run in staging only. All grants, changes and events roll back.
begin;
do $$
declare
 target uuid; other_org uuid; manager uuid; reader uuid; v text:=repeat('v',48); p jsonb; reply jsonb;
 app text:='https://chatgpt.com/oauth/client.json';
 redirect_uri text:='https://chatgpt.com/connector_platform_oauth_redirect';
 resource text:='https://rendix-mcp-staging.vercel.app/api/mcp';
 cid uuid; code text; old_refresh text; proof text; next_proof text; k jsonb; i int;
begin
 select o.id,o.owner_id,g.viewer_id into strict target,manager,reader from public.organizations o
 join rendix_private.integrations g on g.organization_id=o.id where o.slug='rendix-api-demo' and g.environment='staging';
 select id into strict other_org from public.organizations where id<>target limit 1;
 p:=jsonb_build_object('response_type','code','client_id',app,'resource',resource,'redirect_uri',redirect_uri,
   'code_challenge_method','S256','code_challenge',translate(encode(sha256(convert_to(v,'UTF8')),'base64'),'+/=','-_'),
   'scope','projects:read expenses:read documents:read');
 set local role anon;
 begin perform public.rendix_connections_v1(target); raise exception 'anonymous admin'; exception when insufficient_privilege then null; end;
 set local role authenticated;
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',reader)::text,true);
 begin perform public.rendix_connections_v1(target,'consent',null,array['projects:read'],p);
 raise exception 'viewer consent'; exception when insufficient_privilege then null; end;
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',manager)::text,true);
 begin perform public.rendix_connections_v1(target,'consent',null,array['projects:read'],p);
 raise exception 'organization not enabled'; exception when insufficient_privilege then null; end;
 reset role;
 insert into rendix_private.oauth_organizations(org) values(target);
 set local role authenticated;
 begin perform public.rendix_connections_v1(target,'consent',null,array['projects:read','write'],p);
 raise exception 'invalid privilege'; exception when invalid_parameter_value then null; end;
 begin perform public.rendix_connections_v1(target,'consent',null,array['projects:read'],p||'{"redirect_uri":"https://invalid.example"}');
 raise exception 'wrong callback'; exception when insufficient_privilege then null; end;
 for i in 1..3 loop
  if i=3 then
   reset role;
   update public.organization_members set role='admin' where user_id=reader and organization_id=target;
   perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',reader)::text,true);
  end if;
  set local role authenticated;
  code:=public.rendix_connections_v1(target,'consent',null,case when i=1 then array['projects:read'] else array['projects:read','expenses:read','documents:read'] end,p)->>'code';
  set local role anon;
  if public.rendix_token_v1('authorization_code',code,app,resource,redirect_uri,repeat('a',46)) is not null then raise exception 'PKCE'; end if;
  if public.rendix_token_v1('authorization_code',code,app,'https://app.getrendix.com/api/mcp',redirect_uri,v) is not null then raise exception 'audience'; end if;
  reply:=public.rendix_token_v1('authorization_code',code,app,resource,redirect_uri,v);
  if reply->>'expires_in' is distinct from '900' or reply->>'access_token' not like 'rdx_staging_oauth_%' then raise exception 'token'; end if;
  if public.rendix_token_v1('authorization_code',code,app,resource,redirect_uri,v) is not null then raise exception 'code replay'; end if;
  old_refresh:=reply->>'refresh_token';
  proof:=encode(sha256(convert_to(reply->>'access_token','UTF8')),'hex');
  k:=public.rendix_read_v1(proof,'staging','oauth','context');
  if k->>'id' is distinct from target::text then raise exception 'context'; end if;
  cid:=(k->>'integration')::uuid;
  if public.rendix_read_v1(proof,'staging','api','context') is not null then raise exception 'api'; end if;
  if public.rendix_read_v1(proof,'production','oauth','context') is not null then raise exception 'stage'; end if;
  k:=public.rendix_read_v1(proof,'staging','oauth','projects');
  if k#>>'{data,0,custom_id}' is distinct from 'DEMO-01' then raise exception 'projects'; end if;
  if i=1 and (k#>'{data,0}') ? 'purchase_order' then raise exception 'redaction'; end if;
  k:=public.rendix_read_v1(proof,'staging','oauth','expenses');
  if i=1 and k->>'failure' is distinct from 'forbidden' then raise exception 'expenses access'; end if;
  if i<>1 and jsonb_array_length(k->'data') is distinct from 2 then raise exception 'expenses'; end if;
  set local role authenticated;
  begin perform public.rendix_connections_v1(other_org,'revoke',cid); raise exception 'cross org'; exception when insufficient_privilege or no_data_found then null; end;
  reply:=public.rendix_connections_v1(target);
  if reply::text like '%'||old_refresh||'%' or reply::text like '%access_hash%' then raise exception 'leak'; end if;
  if i=1 then
    set local role anon;
    k:=public.rendix_token_v1('refresh_token',old_refresh,app,resource);
    next_proof:=encode(sha256(convert_to(k->>'access_token','UTF8')),'hex');
    if next_proof is null or next_proof=proof or public.rendix_read_v1(proof,'staging','oauth','context') is not null then raise exception 'rotation'; end if;
    if public.rendix_token_v1('refresh_token',old_refresh,app,resource) is not null or public.rendix_read_v1(next_proof,'staging','oauth','context') is not null then raise exception 'replay'; end if;
  elsif i=2 then
    perform public.rendix_connections_v1(target,'pause');
    set local role anon;
    if public.rendix_read_v1(proof,'staging','oauth','context') is not null then raise exception 'pause'; end if;
    set local role authenticated;
    perform public.rendix_connections_v1(target,'resume');
    perform public.rendix_connections_v1(target,'revoke',cid);
  else
    reset role;
    update rendix_private.connections set access_until=now()-interval '1 minute' where id=cid;
    set local role anon;
    if public.rendix_read_v1(proof,'staging','oauth','context') is not null then raise exception 'expired'; end if;
    reset role;
    update rendix_private.connections set access_until=now()+interval '5 minutes' where id=cid;
    update public.organization_members set role='viewer' where user_id=reader and organization_id=target;
  end if;
  set local role anon;
  if public.rendix_read_v1(proof,'staging','oauth','context') is not null or public.rendix_token_v1('refresh_token',old_refresh,app,resource) is not null then raise exception 'revocation'; end if;
 end loop;
 reset role;
end $$;
select 'passed' as authorization_lifecycle;
rollback;

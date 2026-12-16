-- Run only on the seeded staging demo as a single transaction. Do not commit.
begin;
do $$
declare
  target uuid;
  other_org uuid;
  manager uuid;
  reader uuid;
  item jsonb;
  listing jsonb;
  identifier uuid;
  proof text;
  channel text;
  env text;
  secret text;
begin
  select o.id,o.owner_id,i.viewer_id into strict target,manager,reader
  from public.organizations o join rendix_private.integrations i on i.organization_id=o.id
  where o.slug='rendix-api-demo' and i.environment='staging';
  select id into strict other_org from public.organizations where id<>target limit 1;
  set local role anon;
  begin
    perform public.rendix_credentials_v1(target);
    raise exception 'Anonymous listing allowed';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',reader,'role','authenticated')::text,true);
  set local role authenticated;
  begin
    perform public.rendix_credentials_v1(target);
    raise exception 'Viewer should not manage keys';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager,'role','authenticated')::text,true);
  listing:=public.rendix_credentials_v1(target);
  env:=listing->>'environment';
  if env is distinct from 'staging' or listing ? 'token' or jsonb_array_length(listing->'credentials')<2 then
    raise exception 'Missing previous keys';
  end if;
  -- Legacy revocation must leave the other channel active.
  select (value->>'id')::uuid into strict identifier from jsonb_array_elements(listing->'credentials')
  where value->>'interface'='api' and value->>'legacy'='true';
  listing:=public.rendix_credentials_v1(target,'revoke',identifier);
  if not exists (select 1 from jsonb_array_elements(listing->'credentials')
      where value->>'interface'='mcp' and value->>'legacy'='true' and value->>'status'='active')
    or not exists (select 1 from jsonb_array_elements(listing->'credentials')
      where value->>'id'=identifier::text and value->>'status'='revoked')
    then raise exception 'Legacy revocation not isolated'; end if;

  foreach channel in array array['api','mcp'] loop
    item:=public.rendix_credentials_v1(target,'create',null,channel,'QA temporal',30);
    identifier:=(item->>'id')::uuid;
    secret:=item->>'token';
    if secret is null or secret !~ ('^rdx_staging_' ||channel||'_[a-zA-Z0-9_-]{43}$') then raise exception 'Bad format'; end if;
    proof:=encode(sha256(convert_to(secret,'UTF8')),'hex');
    listing:=public.rendix_credentials_v1(target,'rename',identifier,null,'Prueba de nombre');
    if listing::text like '%'||secret||'%' or listing::text like '%verifier%' or listing::text not like '%Prueba de nombre%' then
      raise exception 'Invalid listing';
    end if;
    begin
      perform public.rendix_credentials_v1(other_org,'revoke',identifier);
      raise exception 'Other organization should not revoke keys';
    exception when insufficient_privilege or no_data_found then null; end;
    set local role anon;
    if public.rendix_read_v1(proof,env,channel,'context')->>'id' is distinct from target::text then raise exception 'Wrong context'; end if;
    if public.rendix_read_v1(proof,env,case channel when 'api' then 'mcp' else 'api' end,'context') is not null then raise exception 'Wrong interface'; end if;
    if jsonb_array_length(public.rendix_read_v1(proof,env,channel,'expenses')->'data')<>2 then raise exception 'Bad scope'; end if;
    set local role authenticated;
    perform public.rendix_credentials_v1(target,'revoke',identifier);
    set local role anon;
    if public.rendix_read_v1(proof,env,channel,'projects') is not null then raise exception 'Key still active'; end if;
    set local role authenticated;
  end loop;
  reset role;
  -- Exercise expiry without waiting. This demo-only transaction always rolls back.
  set local role authenticated;
  item:=public.rendix_credentials_v1(target,'create',null,'api','Expiry',30);
  identifier:=(item->>'id')::uuid;
  proof:=encode(sha256(convert_to(item->>'token','UTF8')),'hex');
  reset role;
  update rendix_private.credentials set expires_at=now()-interval '1 day' where id=identifier;
  set local role anon;
  if public.rendix_read_v1(proof,env,'api','context') is not null then raise exception 'Expired key still active'; end if;
  reset role;
  update public.organization_members set role='admin' where user_id=reader and organization_id=target;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',reader,'role','authenticated')::text,true);
  set local role authenticated;
  item:=public.rendix_credentials_v1(target,'create',null,'mcp','QA admin',90);
  perform public.rendix_credentials_v1(target,'revoke',(item->>'id')::uuid);
  reset role;
end $$;
select 'ok' as lifecycle;
rollback;

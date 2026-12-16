-- One record per credential. Existing technical accounts retain their membership checks.
begin;
create table rendix_private.credential_environment (
  singleton boolean primary key default true check (singleton),
  environment text not null check (environment in ('staging','production'))
);
-- Derive the environment from the original provisioning, never from browser input.
insert into rendix_private.credential_environment (environment)
values ((select distinct environment from rendix_private.integrations));

create table rendix_private.credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  interface text not null check (interface in ('api','mcp')),
  label text not null check (char_length(btrim(label)) between 1 and 64),
  legacy_id text references rendix_private.integrations(id) on delete cascade,
  verifier bytea unique check (octet_length(verifier)=32),
  suffix text,
  created_at timestamptz,
  created_by uuid,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  unique (legacy_id,interface),
  check (legacy_id is not null or revoked_at is not null or verifier is not null)
);
create index credentials_organization_idx on rendix_private.credentials(organization_id,created_at desc);
alter table rendix_private.credentials enable row level security;
alter table rendix_private.credential_environment enable row level security;
revoke all on rendix_private.credentials, rendix_private.credential_environment from public,anon,authenticated;
insert into rendix_private.credentials(organization_id,interface,label,legacy_id)
select i.organization_id, k.kind, left(i.id,64), i.id
from rendix_private.integrations i
cross join (values ('api'),('mcp')) k(kind)
where k.kind='api' or i.mcp_verifier is not null;

-- One source of truth for list status and authorization. Only private functions read this view.
create view rendix_private.credential_state with (security_invoker=true) as
select c.id,c.organization_id,c.interface,c.label,c.suffix,c.created_at,c.revoked_at,
  c.legacy_id,env.environment,
  coalesce(c.expires_at,i.expires_at) expires_at,
  coalesce(c.verifier,case c.interface when 'api' then i.api_verifier else i.mcp_verifier end) verifier,
  case
    when c.revoked_at is not null then 'revoked'
    when coalesce(c.expires_at,i.expires_at)<=now() then 'expired'
    when c.legacy_id is not null and (
      i.id is null or not i.enabled or i.environment<>env.environment or
      not exists (select 1 from public.organization_members m join public.organizations o on o.id=m.organization_id
        where m.organization_id=i.organization_id and m.user_id=i.viewer_id and m.role='viewer' and o.owner_id<>i.viewer_id)
      or exists (select 1 from public.organization_members m where m.user_id=i.viewer_id and m.organization_id<>i.organization_id)
    ) then 'disabled'
    else 'active'
  end status
from rendix_private.credentials c cross join rendix_private.credential_environment env
left join rendix_private.integrations i on i.id=c.legacy_id and i.organization_id=c.organization_id;
revoke all on rendix_private.credential_state from public,anon,authenticated;

-- Only the current organization's owner or administrators can manage keys.
create function rendix_private.manage_credentials(
  p_org uuid, p_action text, p_id uuid, p_interface text, p_label text, p_days int
) returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
  actor uuid := auth.uid();
  env text;
  token text;
  new_id uuid;
  items jsonb;
  clean_label text := btrim(p_label);
begin
  if actor is null or coalesce(auth.jwt()->>'is_anonymous','false')='true'
     or auth.jwt()->>'client_id' is not null then
    raise exception 'forbidden' using errcode='42501';
  end if;
  perform 1 from public.organization_members m
  where m.organization_id=p_org and m.user_id=actor and m.role in ('owner','admin')
  for share;
  if not found then raise exception 'forbidden' using errcode='42501'; end if;
  select environment into strict env from rendix_private.credential_environment;
  if p_action in ('create','rename') and
     (clean_label is null or char_length(clean_label) not between 1 and 64
      or clean_label ~ '[[:cntrl:]]' or clean_label ~* 'rdx_(staging|production|local)_') then
    raise exception 'invalid_label' using errcode='22023';
  end if;

  if p_action='create' then
    if p_interface is null or p_interface not in ('api','mcp')
       or p_days is null or p_days not in (0,30,90,180,365) then
      raise exception 'invalid_credential' using errcode='22023';
    end if;
    token := 'rdx_' || env || '_' || p_interface || '_' ||
      translate(encode(extensions.gen_random_bytes(32),'base64'),'+/=','-_');
    insert into rendix_private.credentials
      (organization_id,interface,label,verifier,suffix,created_at,created_by,expires_at)
    values (p_org,p_interface,clean_label,
      sha256(convert_to('rendix-v1:' || encode(sha256(convert_to(token,'UTF8')),'hex'),'UTF8')),
      right(token,4),now(),actor,case when p_days>0 then now()+make_interval(days=>p_days) end)
    returning id into new_id;
  elsif p_action='rename' then
    update rendix_private.credentials set label=clean_label
    where id=p_id and organization_id=p_org and revoked_at is null;
    if not found then raise exception 'credential_unavailable' using errcode='P0002'; end if;
  elsif p_action='revoke' then
    update rendix_private.credentials set revoked_at=now(), revoked_by=actor, verifier=null
    where id=p_id and organization_id=p_org and revoked_at is null;
    if not found then raise exception 'credential_unavailable' using errcode='P0002'; end if;
  elsif p_action is distinct from 'list' then
    raise exception 'invalid_action' using errcode='22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',c.id,'label',c.label,'interface',c.interface,'suffix',c.suffix,
    'created_at',c.created_at,'expires_at',c.expires_at,'revoked_at',c.revoked_at,
    'status',c.status,'legacy',c.legacy_id is not null)
    order by (c.status='active') desc,c.created_at desc nulls last,c.interface,c.id),'[]'::jsonb)
  into items from rendix_private.credential_state c where c.organization_id=p_org;
  return jsonb_build_object('environment',env,'credentials',items) ||
    case when new_id is not null then jsonb_build_object('id',new_id,'token',token) else '{}'::jsonb end;
end $$;
revoke all on function rendix_private.manage_credentials(uuid,text,uuid,text,text,int) from public,anon,authenticated;
grant usage on schema rendix_private to authenticated;
grant execute on function rendix_private.manage_credentials(uuid,text,uuid,text,text,int) to authenticated;

create function public.rendix_credentials_v1(
  p_org uuid, p_action text default 'list', p_id uuid default null, p_interface text default null,
  p_label text default null, p_days int default 90
) returns jsonb language sql volatile security invoker set search_path=''
as $$ select rendix_private.manage_credentials(p_org,p_action,p_id,p_interface,p_label,p_days) $$;
revoke all on function public.rendix_credentials_v1(uuid,text,uuid,text,text,int) from public,anon,authenticated;
grant execute on function public.rendix_credentials_v1(uuid,text,uuid,text,text,int) to authenticated;

-- Fixed projections. No caller-controlled SQL, column names, organization or joins.
create or replace function public.rendix_read_v1(
  p_proof text, p_environment text, p_interface text, p_resource text,
  p_filters jsonb default '{}'::jsonb
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  access_row record;
  payload jsonb;
  page_size int;
  min_date timestamptz;
  after_date timestamptz;
  after_id uuid;
begin
  if p_proof is null or p_proof !~ '^[a-f0-9]{64}$' then return null; end if;
  select c.id,c.organization_id,o.name into access_row
  from rendix_private.credential_state c
  join public.organizations o on o.id=c.organization_id
  where c.environment=p_environment and c.interface=p_interface and c.status='active'
    and c.verifier=sha256(convert_to('rendix-v1:' || p_proof,'UTF8'));
  if not found then return null; end if;
  if p_resource='context' then
    return jsonb_build_object('integration',access_row.id,'id',access_row.organization_id,'name',access_row.name);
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
  return jsonb_build_object('id',access_row.organization_id,'data',payload);
end;
$$;
revoke all on function public.rendix_read_v1(text,text,text,text,jsonb) from public,authenticated,anon;
grant execute on function public.rendix_read_v1(text,text,text,text,jsonb) to anon;
commit;

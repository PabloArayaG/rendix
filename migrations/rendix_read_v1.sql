-- One-time, additive migration. No changes to existing application policies.
begin;
create schema rendix_private;
revoke all on schema rendix_private from public, anon, authenticated;
create table rendix_private.integrations (
  id text primary key,
  organization_id uuid not null,
  viewer_id uuid not null,
  environment text not null check (environment in ('staging','production')),
  api_verifier bytea not null unique check (octet_length(api_verifier)=32),
  mcp_verifier bytea unique check (octet_length(mcp_verifier)=32),
  enabled boolean not null default true,
  expires_at timestamptz,
  constraint rendix_distinct_keys check (mcp_verifier is distinct from api_verifier),
  foreign key (organization_id, viewer_id)
    references public.organization_members(organization_id,user_id) on delete cascade
);
alter table rendix_private.integrations enable row level security;
revoke all on rendix_private.integrations from public, anon, authenticated;

-- Fixed projections. No caller-controlled SQL, column names, organization or joins.
create function public.rendix_read_v1(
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
  select i.id, i.organization_id, o.name into access_row
  from rendix_private.integrations i
  join public.organizations o on o.id=i.organization_id
  join public.organization_members m on m.organization_id=i.organization_id and m.user_id=i.viewer_id
  where i.enabled and (i.expires_at is null or i.expires_at > now())
    and i.environment=p_environment
    and (case p_interface when 'api' then i.api_verifier when 'mcp' then i.mcp_verifier end)
        = sha256(convert_to('rendix-v1:' || p_proof, 'UTF8'))
    and m.role='viewer' and o.owner_id <> i.viewer_id
    and not exists (select 1 from public.organization_members other
      where other.user_id=i.viewer_id and other.organization_id<>i.organization_id);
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

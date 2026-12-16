// Isolated demo. Nothing here reads the local .env or sends network requests.
import { digest } from '../../server/rendix/access.mjs'
import { randomBytes } from 'node:crypto'

export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
export const stamp = '2026-09-07T09:00:00.012345+00:00'
export function demoConfig(stage = 'local') {
  const token = 'rdx_' + stage + '_api_' + randomBytes(32).toString('base64url')
  const mcpToken = 'rdx_' + stage + '_mcp_' + randomBytes(32).toString('base64url')
  const profile = {
    id: 'demo', org: id(1), stage, api: digest(token), mcp: digest(mcpToken),
  }
  const env = {
    RENDIX_API_ENV: stage,
    ...(stage !== 'local' && {
      VERCEL_ENV: stage === 'production' ? 'production' : 'preview',
      VERCEL_GIT_COMMIT_REF: stage === 'production' ? 'master' : 'staging',
    }),
    VITE_SUPABASE_URL: 'https://fixture.supabase.co', VITE_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  }
  return { env, token, mcpToken, profile }
}

export function fixture(profile) {
  const common = { organization_id: id(1), created_at: stamp, updated_at: stamp, notes: 'internal' }
  const project = {
    ...common, id: id(3), custom_id: 'DEMO-01', name: 'Montaje de prueba', client: 'Cliente ficticio',
    status: 'in_progress', sale_amount: 1000000, projected_cost: 200000,
    projected_margin: 800000, real_cost: 100000, real_margin: 900000,
    purchase_order: 'OC-001', hes: 'HES-001', sale_invoice: 'FV-001',
    purchase_order_url: 'projects/' + id(3) + '/purchase_order_100.pdf',
  }
  const projects = [project, { ...project, organization_id: id(9), id: id(10), name: 'Otra empresa' }]
  const expense = {
    ...common, id: id(4), project_id: id(3), projects: { id: id(3), organization_id: id(1) },
    description: 'Material de prueba', date: '2026-09-06', category: 'materials',
    supplier: 'Proveedor ficticio', status: 'credit', credit_due_date: '2026-09-30',
    document_type: 'factura', document_number: 'F-001', net_amount: 80000, tax_amount: 15200,
    amount: 95200, receipt_url: 'receipts/' + id(3) + '/' + id(4) + '_100.pdf',
  }
  const expenses = [expense, {
    ...expense, id: id(5), status: 'paid', credit_due_date: null, document_number: 'F-002',
    category: 'transport', net_amount: 20000, tax_amount: 3800, amount: 23800, receipt_url: null,
  }]
  const orgs = [{ org_id: id(1), org_name: 'Organización de prueba', user_role: 'viewer', is_owner: false }]
  const calls = []
  async function transport(raw, options) {
    if (!raw.endsWith('/rest/v1/rpc/rendix_read_v1') || options.method !== 'POST') throw Error('Unexpected URL')
    const { p_interface, p_environment, p_proof, p_resource, p_filters: f } = JSON.parse(options.body)
    calls.push({ resource: p_resource, filters: f })
    const org = orgs[0]
    if (profile[p_interface] !== p_proof || profile.stage !== p_environment || orgs.length !== 1 ||
        org.org_id !== profile.org || org.is_owner || org.user_role !== 'viewer') return Response.json(null)
    if (p_resource === 'context') return Response.json({ id: profile.org, name: org.org_name, integration: profile.id })
    const rows = p_resource === 'projects' ? projects : expenses
    const data = rows.filter(row => {
      if (row.organization_id !== profile.org || (row.projects && row.projects.organization_id !== profile.org)) return false
      for (const key of ['status','project_id','id','custom_id','category']) {
        if (f[key] && f[key] !== row[key]) return false
      }
      if (f.updated_since && Date.parse(row.updated_at) < Date.parse(f.updated_since)) return false
      if (f.date_from && row.date < f.date_from || f.date_to && row.date > f.date_to) return false
      return !f.after_at || row.updated_at > f.after_at || (row.updated_at === f.after_at && row.id > f.after_id)
    }).slice(0, f.limit).map(row => ({
      ...row, attachments: ['purchase_order','receipt'].filter(type => row[type + '_url']),
    }))
    return Response.json({ id: org.org_id, data })
  }
  return { transport, projects, expenses, orgs, calls }
}

// Isolated demo. Nothing here reads the local .env or sends network requests.
import { digest } from '../../server/rendix/api.mjs'

export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
export const stamp = '2026-09-07T09:00:00.012345+00:00'
export function demoConfig(token) {
  return {
    RENDIX_API_ENV: 'local', RENDIX_API_TOKEN_SHA256: digest(token),
    RENDIX_SOLIDPRO_ORG_ID: id(1), RENDIX_VIEWER_ID: id(2),
    RENDIX_VIEWER_EMAIL: 'demo@example.invalid', RENDIX_VIEWER_PASSWORD: 'fixture',
    VITE_SUPABASE_URL: 'https://fixture.supabase.co', VITE_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  }
}

export function fixture() {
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
  const orgs = [{ org_id: id(1), org_name: 'Solidpro SpA', user_role: 'viewer', is_owner: false }]
  const calls = []
  async function transport(raw, options) {
    const { pathname: path, searchParams: q } = new URL(raw)
    calls.push({ path, q, method: options.method })
    if (path === '/auth/v1/token') return Response.json({
      user: { id: id(2) }, access_token: 'demo-session', expires_in: 3600,
    })
    if (options.headers.Authorization !== 'Bearer demo-session') return new Response(null, { status: 401 })
    if (path === '/rest/v1/rpc/get_user_organizations') return Response.json(orgs)
    if (path.startsWith('/storage/v1/object/sign/')) {
      return Response.json({ signedURL: path.slice('/storage/v1'.length) + '?token=synthetic' })
    }
    const rows = { '/rest/v1/projects': projects, '/rest/v1/expenses': expenses }[path]
    if (!rows || options.method !== 'GET') throw new Error('Unexpected fixture operation')
    const match = q.get('or')?.match(/^\(updated_at\.gt\.(.+),and\(updated_at\.eq\.\1,id\.gt\.([\da-f-]+)\)\)$/)
    const filtered = rows.filter(row => {
      for (const [key, expr] of q) {
        if (expr.startsWith('eq.') && (key === 'projects.organization_id' ? row.projects.organization_id
          : row[key]) !== expr.slice(3)) return false
        if (key === 'updated_at' && Date.parse(row.updated_at) < Date.parse(expr.slice(4))) return false
        if (key === 'date' && (expr.startsWith('gte.') ? row.date < expr.slice(4) : row.date > expr.slice(4))) return false
      }
      return !match || row.updated_at > match[1] || (row.updated_at === match[1] && row.id > match[2])
    })
    return Response.json(filtered.slice(0, Number(q.get('limit'))))
  }
  return { transport, projects, expenses, orgs, calls }
}

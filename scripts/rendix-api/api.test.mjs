import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createApi } from '../../server/rendix/api.mjs'
import { demoConfig, fixture, id, stamp } from './fixture.mjs'

function setup(overrides = {}, wrap = fn => fn) {
  const mock = fixture()
  const token = randomBytes(32).toString('base64url')
  const audit = []
  const handler = createApi({ ...demoConfig(token), ...overrides }, wrap(mock.transport), e => audit.push(e))
  async function get(path, expected = 200, method = 'GET', value = token) {
    const request = new Request('https://example.invalid/api/v1/' + path,
      { method, headers: value ? { authorization: 'Bearer ' + value } : {} })
    const response = await handler(path.split('?')[0], request)
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.ok(response.headers.get('x-request-id'))
    if (expected !== 200) assert.deepEqual(Object.keys(result), ['error', 'request_id'])
    return result
  }
  return { ...mock, get, audit, token }
}

test('deployment is opt-in, branch and environment must match', async () => {
  const staging = { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', RENDIX_API_ENV: 'staging' }
  for (const env of [
    { RENDIX_API_TOKEN_SHA256: '' }, { RENDIX_SOLIDPRO_ORG_ID: '' }, { VITE_SUPABASE_ANON_KEY: 'sb_secret_invalid' },
    { VERCEL: '1' }, { ...staging, VERCEL_GIT_COMMIT_REF: 'master' }, { ...staging, RENDIX_API_ENV: 'production' },
  ]) {
    const app = setup(env)
    assert.equal((await app.get('projects', 503)).error, 'api_disabled')
    assert.equal(app.calls.length, 0)
  }
  await setup(staging).get('projects')
})
test('no writes, missing or invalid tokens, tenant selectors or raw PostgREST filters', async () => {
  const { get, calls } = setup()
  for (const method of ['POST','PATCH','DELETE','PUT','HEAD','OPTIONS']) await get('projects', 405, method)
  for (const value of ['', 'x'.repeat(43)]) await get('expenses', 401, 'GET', value)
  for (const query of ['organization_id=' + id(9), 'org_id=other', 'limit=101', 'limit=0', 'select=*',
    'limit=1&limit=2', 'date_from=2026-02-29', 'date_from=2026-04-01&date_to=2026-03-31',
    'status=other', 'id=1', 'updated_since=yesterday', 'cursor=bad', 'category=x,y']) {
    await get('expenses?' + query, 400)
  }
  assert.equal(calls.length, 0)
})
test('revalidate exclusive viewer on each request, cache only the session', async () => {
  const { get, orgs, calls } = setup()
  await get('projects')
  orgs.push({ ...orgs[0], org_id: id(9) })
  await get('projects', 503)
  orgs.pop()
  const original = orgs[0]
  for (const change of [{ user_role: 'admin' }, { is_owner: true }, { org_id: id(8) }, { org_name: 'Otro' }]) {
    orgs[0] = { ...original, ...change }
    await get('expenses', 503)
  }
  assert.equal(calls.filter(c => c.path === '/auth/v1/token').length, 1)
  assert.equal(calls.filter(c => c.method === 'GET').length, 1)
  await setup({ RENDIX_VIEWER_ID: id(90) }).get('projects', 503)
})
test('CLP, financial totals and document references are consistent, internal data stays private', async () => {
  const { get, calls, audit, token } = setup()
  const { data: [p], currency } = await get('projects?custom_id=DEMO-01')
  const { data } = await get('expenses?project_id=' + p.id)
  assert.equal(currency, 'CLP')
  assert.equal(p.real_cost, data.reduce((s, e) => s + e.net_amount, 0))
  assert.equal(p.real_margin, p.sale_amount - p.real_cost)
  assert.equal(p.projected_margin, p.sale_amount - p.projected_cost)
  assert.equal(p.purchase_order, 'OC-001')
  assert.equal(p.hes, 'HES-001')
  assert.equal(p.sale_invoice, 'FV-001')
  assert.deepEqual(data[0].attachments, ['receipt'])
  assert.deepEqual(data[1].attachments, [])
  for (const row of [p, ...data]) {
    assert.doesNotMatch(JSON.stringify(row), /_url|notes|organization_id|user_id|metadata|\.pdf/)
  }
  assert.ok(!JSON.stringify(audit).includes(token))
  for (const { q } of calls.filter(c => c.method === 'GET')) assert.equal(q.get('organization_id'), 'eq.' + id(1))
  assert.deepEqual((await get('projects?id=' + id(10))).data, [])
  assert.equal((await get('expenses?date_from=2026-09-06&date_to=2026-09-06&status=credit&category=materials')).data.length, 1)
  assert.deepEqual((await get('expenses?updated_since=2026-09-08T00:00:00Z')).data, [])
})
test('even unexpected source rows cannot cross organization boundaries', async () => {
  const { get } = setup({}, fn => async (url, init) => {
    const res = await fn(url, init)
    if (init.method !== 'GET') return res
    const [row] = await res.json()
    if (row.projects) row.projects.organization_id = id(9)
    else row.organization_id = id(9)
    return Response.json([row])
  })
  await get('projects', 503)
  await get('expenses', 503)
})
test('microsecond keyset with tied timestamps, inclusive sync and cursor integrity', async () => {
  const { get } = setup()
  const path = 'expenses?limit=1&updated_since=' + encodeURIComponent(stamp)
  const first = await get(path)
  assert.equal(first.last_updated_at, stamp)
  const second = await get(path + '&cursor=' + first.next_cursor)
  assert.deepEqual([first.data[0].id, second.data[0].id], [id(4), id(5)])
  assert.equal((await get(path + '&cursor=' + second.next_cursor)).next_cursor, null)
  await get(path + '&cursor=' + first.next_cursor + 'x', 400)
  await get('projects?cursor=' + first.next_cursor, 400)
  await get(path + '&status=paid&cursor=' + first.next_cursor, 400)
})
test('files require opt-in, an owned record and the exact project and document path', async () => {
  const doc = 'documents?type=receipt&id=' + id(4)
  await setup().get(doc, 403)
  const { get, expenses, calls } = setup({ RENDIX_API_FILES: 'enabled' })
  await get('documents?type=bad&id=' + id(3), 400)
  assert.equal((await get(doc)).expires_in, 60)
  await get('documents?type=purchase_order&id=' + id(3))
  await get('documents?type=purchase_order&id=' + id(10), 404)
  for (const path of ['receipts/' + id(9) + '/' + id(4) + '_100.pdf',
    'receipts/' + id(3) + '/' + id(5) + '_100.pdf', '../other.pdf', 'https://example.invalid/file.pdf']) {
    expenses[0].receipt_url = path
    await get(doc, 404)
  }
  assert.equal(calls.filter(c => c.path.includes('/object/sign/')).length, 2)
})
test('upstream errors are redacted and pages are rate limited', async () => {
  const broken = setup({}, () => async () => { throw new Error('private') })
  assert.equal((await broken.get('expenses', 503)).error, 'source_unavailable')
  const { get } = setup()
  for (let i = 0; i < 120; i++) await get('projects')
  await get('projects', 429)
})

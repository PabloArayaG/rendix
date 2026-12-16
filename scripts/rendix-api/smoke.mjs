import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

// The live runner never prints credentials, document links or business data.
export async function verify({ base, stage, token, mcpToken, expectedOrg, demo = false, extra = {} }) {
  const headers = value => ({ ...extra, authorization: 'Bearer ' + value })
  const read = async (path, status = 200, value = token, method = 'GET') => {
    const response = await fetch(base + '/api/v1/' + path, {
      method, redirect: 'error', headers: headers(value), signal: AbortSignal.timeout(15000),
    })
    assert.equal(response.status, status, path.split('?')[0] + ' HTTP ' + response.status)
    assert.match(response.headers.get('content-type'), /application\/json/)
    return response.json()
  }
  const health = await read('health')
  assert.equal(health.environment, stage)
  assert.equal((await read('openapi')).info.version, health.version)
  await read('projects', 401, mcpToken)
  await read('expenses', 401, 'invalid')
  await read('projects', 405, token, 'POST')
  await read('projects?organization_id=other', 400)
  const context = await read('context')
  assert.equal(context.environment, stage)
  assert.ok(context.organization.id === expectedOrg, 'unexpected organization')
  const p = await read('projects?limit=1')
  const e = await read('expenses?limit=1')
  for (const page of [p, e]) {
    assert.ok(page.data.length <= 1 && Array.isArray(page.data))
    assert.ok(!/organization_id|receipt_url|user_id|metadata/.test(JSON.stringify(page.data.map(Object.keys))))
  }
  if (demo) {
    assert.equal(p.data[0]?.custom_id, 'DEMO-01')
    const costs = await read('expenses?project_id=' + p.data[0].id)
    assert.equal(costs.data.length, 2)
    assert.equal(costs.data.reduce((a, b) => a + b.net_amount, 0), 100000)
    assert.equal(p.data[0].real_cost, 100000)
    assert.equal(p.data[0].real_margin, 900000)
    const doc = await read('documents?id=' + p.data[0].id + '&type=purchase_order')
    assert.ok(doc.number === 'OC-001' && !('url' in doc))
    assert.ok(e.next_cursor)
    const more = await read('expenses?limit=1&cursor=' + e.next_cursor)
    assert.ok(e.data[0].id !== more.data[0].id)
    const since = await read('expenses?updated_since=' + encodeURIComponent(e.last_updated_at))
    assert.ok(since.data.some(row => row.id === e.data[0].id))
    assert.equal((await read('expenses?status=credit')).data.length, 1)
  }
  const endpoint = new URL(base + '/api/mcp')
  for (const [value, origin, status] of [[token, null, 401], [mcpToken, 'https://example.invalid', 403]]) {
    const res = await fetch(endpoint, { method: 'POST', headers: { ...headers(value), ...(origin && { origin }) }, redirect: 'error' })
    assert.equal(res.status, status)
  }
  const client = new Client({ name: 'rendix-verifier', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: headers(mcpToken), redirect: 'error' },
  })
  try {
    await client.connect(transport)
    assert.equal(client.getServerVersion().version, health.version)
    const { tools } = await client.listTools()
    const expected = ['rendix_context', 'rendix_projects', 'rendix_expenses']
    if (context.permissions.includes('documents:read')) expected.push('rendix_documents')
    assert.deepEqual(tools.map(t => t.name).sort(), expected.sort())
    assert.ok(tools.every(t => t.annotations.readOnlyHint))
    for (const [resource, result] of [['context', context], ['projects', p], ['expenses', e]]) {
      const reply = await client.callTool({ name: 'rendix_' + resource, arguments: resource === 'context' ? {} : { limit: 1 } })
      assert.ok(!reply.isError && reply.structuredContent, resource + ' MCP response')
      const actual = reply.structuredContent
      if (resource === 'context') assert.ok(actual.organization.id === expectedOrg && actual.environment === stage)
      else assert.ok(JSON.stringify(actual.data) === JSON.stringify(result.data), 'REST/MCP mismatch')
    }
    if (demo) {
      const doc = await client.callTool({ name: 'rendix_documents', arguments: { id: p.data[0].id, type: 'purchase_order' } })
      assert.ok(doc.structuredContent?.number === 'OC-001')
    }
    const invalid = await client.callTool({ name: 'rendix_projects', arguments: { organization_id: 'invalid' } })
    assert.ok(invalid.isError)
  } finally {
    await client.close()
  }
}

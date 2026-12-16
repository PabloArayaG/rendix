import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { listen } from './http.mjs'
import { demoConfig, fixture, id } from './fixture.mjs'
import { verify } from './smoke.mjs'
import { createApi } from '../../server/rendix/api.mjs'
import { api } from '../../server/rendix/openapi.mjs'

for (const stage of ['local', 'staging', 'production']) {
  test('HTTP + official SDK: ' + stage + ' configuration with isolated fixture', async () => {
    const { token, mcpToken, env, profile } = demoConfig(stage)
    const app = await listen(env, fixture(profile).transport)
    try {
      await verify({ base: app.base, stage, token, mcpToken, expectedOrg: id(1), demo: true })
    } finally { app.close() }
  })
}
test('OpenAPI artifact matches service contract', () => {
  const json = readFileSync(new URL('../../docs/rendix-api/openapi.json', import.meta.url), 'utf8')
  assert.deepEqual(JSON.parse(json), api)
})
test('cross-environment credentials, mismatched branches and admin keys are refused', async () => {
  const { env, profile, token } = demoConfig('staging')
  const mock = fixture(profile)
  for (const [change, value, status] of [
    [{}, demoConfig('production').token, 401],
    [{ VERCEL_GIT_COMMIT_REF: 'master' }, token, 503],
    [{ VITE_SUPABASE_ANON_KEY: 'sb_secret_not_allowed' }, token, 503],
  ]) {
    const api = createApi({ ...env, ...change }, mock.transport)
    const response = await api.handle('projects', new Request('https://example.invalid', {
      headers: { authorization: 'Bearer ' + value },
    }))
    assert.equal(response.status, status)
  }
  assert.equal(mock.calls.length, 0)
})

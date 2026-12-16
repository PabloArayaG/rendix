import { verify } from './smoke.mjs'

const stage = process.argv[2]
if (!['staging', 'production'].includes(stage)) throw new Error('Expected staging or production')
const base = stage === 'staging' ? 'https://staging.getrendix.com' : 'https://app.getrendix.com'
const { RENDIX_REST_TOKEN: token, RENDIX_MCP_TOKEN: mcpToken, RENDIX_EXPECT_ORG: expectedOrg } = process.env
if (!token?.startsWith('rdx_' + stage + '_api_') || !mcpToken?.startsWith('rdx_' + stage + '_mcp_') || !expectedOrg) {
  throw new Error('Faltan las credenciales o el UUID esperado para este entorno.')
}
const extra = {}
if (stage === 'staging' && process.env.VERCEL_AUTOMATION_BYPASS_SECRET) {
  extra['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
}
try {
  await verify({ base, stage, token, mcpToken, expectedOrg, demo: stage === 'staging', extra })
  console.log('REST y MCP verificados en ' + stage)
} catch (error) {
  console.error('Verificación fallida en ' + stage, error.name, error.code || '', error.stack?.split('\n').find(s => s.includes('smoke.mjs'))?.trim() || '')
  process.exitCode = 1
}

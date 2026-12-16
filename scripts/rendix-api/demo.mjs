import { demoConfig, fixture } from './fixture.mjs'
import { listen } from './http.mjs'

const { token, mcpToken, env, profile } = demoConfig()
const { base } = await listen(env, fixture(profile).transport, 8787)
console.log('Rendix · Solo datos ficticios · Ctrl+C para salir')
console.log('curl.exe -H "Authorization: Bearer ' + token + '" "' + base + '/api/v1/projects"')
console.log('MCP Streamable HTTP', base + '/api/mcp')
console.log('Authorization: Bearer ' + mcpToken)

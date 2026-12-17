import { gateway } from '../server/rendix/api.mjs'
import { mcpHttp } from '../server/rendix/mcp.mjs'
import { configuration, serveOAuth } from '../server/rendix/oauth.mjs'

const legacy = mcpHttp(gateway)
const oauth = configuration(process.env)
export default {
  fetch(request) {
    const auth = request.headers.get('authorization')
    if (oauth && (!auth || auth.startsWith('Bearer rdx_production_oauth_'))) {
      return serveOAuth('mcp', request)
    }
    return legacy(request)
  },
}

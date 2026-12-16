import { gateway } from '../server/rendix/api.mjs'
import { mcpHttp } from '../server/rendix/mcp.mjs'

export default { fetch: mcpHttp(gateway) }

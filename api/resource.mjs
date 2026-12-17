import { serveOAuth } from '../server/rendix/oauth.mjs'

export default { fetch: request => serveOAuth('resource', request) }

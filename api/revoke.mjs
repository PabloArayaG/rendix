import { serveOAuth } from '../server/rendix/oauth.mjs'

export default { fetch: request => serveOAuth('revoke', request) }

import { handle } from '../../server/rendix/api.mjs'

export default { fetch: request => handle('projects', request) }

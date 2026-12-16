import { writeFileSync } from 'node:fs'
import { api } from '../../server/rendix/openapi.mjs'
writeFileSync(new URL('../../docs/rendix-api/openapi.json', import.meta.url), JSON.stringify(api, null, 2) + '\n')

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createApi } from '../../server/rendix/api.mjs'
import { demoConfig, fixture } from './fixture.mjs'

const token = randomBytes(32).toString('base64url')
const serve = createApi(demoConfig(token), fixture().transport, () => {})
const base = 'http://127.0.0.1:8787'
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, base)
    const route = /^\/api\/v1\/(projects|expenses|documents)$/.exec(url.pathname)
    if (!route || url.origin !== base) return res.writeHead(404).end()
    const response = await serve(route[1], new Request(url, { method: req.method, headers: req.headers }))
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text())
  } catch {
    res.writeHead(400).end()
  }
})
server.listen(8787, '127.0.0.1', () => {
  console.log('Rendix · Solo datos ficticios · Ctrl+C para salir')
  console.log('curl.exe -H "Authorization: Bearer ' + token + '" "' + base + '/api/v1/projects"')
})

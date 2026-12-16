import { createServer } from 'node:http'
import { createApi } from '../../server/rendix/api.mjs'
import { mcpHttp } from '../../server/rendix/mcp.mjs'
import openapi from '../../api/v1/openapi.mjs'

export async function listen(env, transport, port = 0) {
  const gateway = createApi(env, transport, () => {})
  const mcp = mcpHttp(gateway)
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== server.address().address + ':' + server.address().port) return res.writeHead(403).end()
      const url = new URL(req.url, 'http://' + req.headers.host)
      const route = /^\/api\/v1\/(context|projects|expenses|documents|openapi|health)$/.exec(url.pathname)
      const options = { method: req.method, headers: req.headers }
      if (req.method === 'POST') {
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 65536) return res.writeHead(413).end()
          chunks.push(chunk)
        }
        options.body = Buffer.concat(chunks)
      }
      const request = new Request(url, options)
      let response
      if (url.pathname === '/api/mcp') response = await mcp(request)
      else if (!route) return res.writeHead(404).end()
      else if (route[1] === 'openapi') response = openapi.fetch(request)
      else response = await gateway.handle(route[1], request)
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text())
    } catch {
      res.writeHead(400).end()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  return { base: 'http://127.0.0.1:' + server.address().port, close: () => {
    server.close()
    server.closeAllConnections()
  } }
}

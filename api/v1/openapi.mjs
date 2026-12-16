import { api } from '../../server/rendix/openapi.mjs'

export default {
  fetch(request) {
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
    return Response.json(api, { headers: { 'Cache-Control': 'public, max-age=300' } })
  },
}

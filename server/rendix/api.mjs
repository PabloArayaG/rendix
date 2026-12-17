import { randomUUID } from 'node:crypto'
import { Failure, parseQuery, present } from './query.mjs'
import { registry } from './access.mjs'

export const version = '1.0.0'

export function failureResponse(error, id = randomUUID()) {
  const failure = error instanceof Failure ? error : new Failure(503, 'source_unavailable')
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Request-Id': id })
  if (failure.status === 401) headers.set('WWW-Authenticate', 'Bearer')
  if (failure.status === 429) headers.set('Retry-After', '60')
  if (failure.status === 405) headers.set('Allow', 'GET')
  return Response.json({ error: failure.message, request_id: id }, { status: failure.status, headers })
}

// Both adapters use the same validation, permissions, filters, projections and audit.
export function createApi(env, transport = fetch, audit = console.info) {
  const { stage, authenticate } = registry(env, transport)
  async function authorize(request, audience) {
    const { context, source, hash } = await authenticate(request, audience)
    async function read(resource, url) {
      if (resource === 'context') {
        if (new URL(url).search) throw new Failure(400, 'invalid_query')
        return { version, environment: stage, organization: { id: context.id, name: context.name },
          permissions: context.permissions ?? ['projects:read', 'expenses:read', 'documents:read'] }
      }
      if (!['projects','expenses','documents'].includes(resource)) throw new Failure(404, 'not_found')
      const query = parseQuery(resource, url, { hash, org: context.id })
      const result = await source.list(query, context.id)
      if (query.file) {
        const row = result[0]
        if (!row) throw new Failure(404, 'document_unavailable')
        const type = query.input.type
        const number = type === 'receipt' ? (row.document_number ?? row.invoice_number) : row[type]
        return { id: row.id, type, number: number ?? null, attached: row.attachments.includes(type) }
      }
      return {
        data: result.map(row => present(query.table, row)), currency: 'CLP',
        next_cursor: result.length === query.limit ? query.encode(result.at(-1)) : null,
        last_updated_at: result.at(-1)?.updated_at ?? null,
      }
    }
    return {
      async execute(resource, url) {
        const id = randomUUID()
        let response
        try {
          const data = await read(resource, url)
          response = Response.json(data, { headers: {
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Request-Id': id,
          } })
        } catch (error) {
          response = failureResponse(error, id)
        }
        audit({ request_id: id, integration: context.integration, audience, resource, status: response.status })
        return response
      },
    }
  }
  async function handle(resource, request) {
    try {
      if (request.method !== 'GET') throw new Failure(405, 'method_not_allowed')
      if (resource === 'health') {
        return Response.json({ service: 'rendix', version, environment: stage },
          { headers: { 'Cache-Control': 'no-store' } })
      }
      const client = await authorize(request, 'api')
      return await client.execute(resource, request.url)
    } catch (error) {
      return failureResponse(error)
    }
  }
  return { handle, authorize }
}

export const gateway = createApi(process.env)
export const handle = gateway.handle

import { Failure, uuid, validTime } from './query.mjs'

export function supabase({ base, anon, stage, audience, proof }, transport) {
  async function rpc(resource, filters = {}) {
    const response = await transport(base + '/rest/v1/rpc/rendix_read_v1', {
      method: 'POST',
      headers: { apikey: anon, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_proof: proof, p_interface: audience, p_environment: stage,
        p_resource: resource, p_filters: filters,
      }),
      signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
    })
    if (!response.ok) throw new Failure(503, 'source_unavailable')
    const result = await response.json()
    if (result?.failure === 'forbidden') throw new Failure(403, 'insufficient_scope')
    if (result?.failure === 'rate_limited') throw new Failure(429, 'rate_limited')
    if (result === null) throw new Failure(401, 'unauthorized')
    return result
  }
  return {
    context: () => rpc('context'),
    async list({ table, input, limit, after, file }, org) {
      const filters = { ...input, limit }
      if (file) filters._document = true
      delete filters.cursor
      delete filters.type
      if (after) Object.assign(filters, { after_at: after.at, after_id: after.id })
      const result = await rpc(table, filters)
      if (result.id !== org || !Array.isArray(result.data) || result.data.length > limit) {
        throw new Failure(503, 'source_unavailable')
      }
      for (const row of result.data) {
        if (!uuid.test(row.id) || !validTime(row.updated_at) || !Array.isArray(row.attachments)
          || (input.id && input.id !== row.id) || (table === 'expenses' && !uuid.test(row.project_id))) {
          throw new Failure(503, 'source_unavailable')
        }
      }
      return result.data
    },
  }
}

import { documents, fields, Failure, uuid, validTime } from './query.mjs'

function requireAccess(condition) {
  if (!condition) throw new Failure(503, 'source_unavailable')
}

// This module uses only the public Supabase key and a dedicated viewer session.
// No caller-supplied headers, URLs or PostgREST expressions are forwarded.
export function supabase(config, request = fetch) {
  let session
  let pending
  async function call(path, token, body) {
    const response = await request(config.base + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        apikey: config.anon,
        'Content-Type': 'application/json',
        ...(token && { Authorization: 'Bearer ' + token }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
      cache: 'no-store',
    })
    if (response.status === 401) session = undefined
    requireAccess(response.ok)
    return response.json()
  }

  async function login() {
    const result = await call('/auth/v1/token?grant_type=password', null, {
      email: config.email, password: config.password,
    })
    requireAccess(result.user?.id === config.viewer && result.access_token && result.expires_in > 60)
    session = { token: result.access_token, until: Date.now() + (result.expires_in - 60) * 1000 }
    return session
  }

  async function viewer() {
    if (!session || Date.now() >= session.until) {
      pending ??= login().finally(() => { pending = undefined })
      await pending
    }
    const token = session.token
    const orgs = await call('/rest/v1/rpc/get_user_organizations', token, { user_uuid: config.viewer })
    requireAccess(Array.isArray(orgs) && orgs.length === 1 && orgs[0].org_id === config.org
      && orgs[0].user_role === 'viewer' && orgs[0].is_owner === false
      && /^solidpro(?:spa)?$/.test(orgs[0].org_name.toLowerCase().replace(/[.\s]/g, '')))
    return token
  }

  async function list(query) {
    const { table, input, file, limit, after } = query
    const token = await viewer()
    const expense = table === 'expenses'
    const select = file ? ['id', input.type + '_url', ...(expense ? ['project_id'] : [])]
      : [...fields[table], ...documents[table].map(type => type + '_url')]
    select.push('organization_id')
    if (expense) select.push('projects!expenses_project_organization_fkey!inner(id,organization_id)')
    const q = new URLSearchParams({
      select: select.join(','), organization_id: 'eq.' + config.org,
      order: 'updated_at.asc,id.asc', limit: String(limit),
    })
    if (expense) q.set('projects.organization_id', 'eq.' + config.org)
    for (const key of ['id', 'custom_id', 'project_id', 'category', 'status']) {
      if (input[key]) q.set(key, 'eq.' + input[key])
    }
    if (input.date_from) q.append('date', 'gte.' + input.date_from)
    if (input.date_to) q.append('date', 'lte.' + input.date_to)
    if (input.updated_since) q.set('updated_at', 'gte.' + input.updated_since)
    if (after) q.set('or', '(updated_at.gt.' + after.at + ',and(updated_at.eq.' + after.at + ',id.gt.' + after.id + '))')

    const rows = await call('/rest/v1/' + table + '?' + q, token)
    requireAccess(Array.isArray(rows) && rows.length <= limit)
    for (const row of rows) {
      requireAccess(row.organization_id === config.org && uuid.test(row.id)
        && (!input.id || input.id === row.id) && (file || validTime(row.updated_at)))
      if (expense) requireAccess(uuid.test(row.project_id) && row.projects?.id === row.project_id
        && row.projects.organization_id === config.org)
    }
    if (!file) return rows
    const path = storagePath(config.base, rows[0], input.type)
    const endpoint = '/object/sign/receipts/' + path
    const signed = await call('/storage/v1' + endpoint, token, { expiresIn: 60 })
    requireAccess(typeof signed.signedURL === 'string' && signed.signedURL.startsWith(endpoint + '?token='))
    return { url: config.base + '/storage/v1' + signed.signedURL, expires_in: 60 }
  }
  return { list }
}

// Only sign the referenced document in this record's project, never an arbitrary path.
function storagePath(base, row, type) {
  const missing = new Failure(404, 'document_unavailable')
  const value = row?.[type + '_url']
  if (typeof value !== 'string') throw missing
  let path = value
  for (const mode of ['public', 'sign']) {
    const prefix = base + '/storage/v1/object/' + mode + '/receipts/'
    if (value.startsWith(prefix)) path = value.slice(prefix.length).split('?')[0]
  }
  const receipt = type === 'receipt'
  const folder = receipt ? 'receipts/' + row.project_id : 'projects/' + row.id
  const prefix = folder + '/' + (receipt ? row.id : type) + '_'
  if (!path.startsWith(prefix) || !/^\d+\.(pdf|png|jpe?g)$/i.test(path.slice(prefix.length))) throw missing
  return path
}

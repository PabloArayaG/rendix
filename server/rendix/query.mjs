import { createHmac, timingSafeEqual } from 'node:crypto'

export const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/
const validDate = value => /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)
export const validTime = value => typeof value === 'string' && timestamp.test(value)
  && validDate(value.slice(0,10)) && Number.isFinite(Date.parse(value)) && Number(value.slice(11,13)) < 24

export class Failure extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}
function check(condition) {
  if (!condition) throw new Failure(400, 'invalid_query')
}

export const documents = {
  projects: ['purchase_order', 'hes', 'sale_invoice'],
  expenses: ['receipt'],
}
export const fields = {
  projects: ['id', 'custom_id', 'name', 'client', 'status', 'sale_amount', 'projected_cost',
    'projected_margin', 'real_cost', 'real_margin', 'start_date', 'end_date', 'purchase_order',
    'hes', 'invoice', 'sale_invoice', 'created_at', 'updated_at'],
  expenses: ['id', 'project_id', 'description', 'date', 'category', 'supplier', 'status',
    'credit_due_date', 'document_type', 'document_number', 'invoice_number',
    'net_amount', 'tax_amount', 'amount', 'created_at', 'updated_at'],
}

const statuses = {
  projects: ['in_progress', 'completed'],
  expenses: ['paid', 'provision', 'credit', 'advance'],
}
const shared = ['id', 'status', 'updated_since', 'limit', 'cursor']
const params = {
  projects: [...shared, 'custom_id'],
  expenses: [...shared, 'project_id', 'category', 'date_from', 'date_to'],
  documents: ['id', 'type'],
}

// Preserve PostgreSQL microseconds. Bind the position to the organization,
// resource and filters so that a cursor cannot change the meaning of a scan.
function cursorCodec(key, scope) {
  const mac = body => createHmac('sha256', key).update(JSON.stringify(scope)).update(body).digest()
  return {
    encode(row) {
      const body = Buffer.from(JSON.stringify([row.updated_at, row.id])).toString('base64url')
      return body + '.' + mac(body).toString('base64url')
    },
    decode(value) {
      check(/^[\w-]{1,200}\.[\w-]{43}$/.test(value))
      const [body, signature] = value.split('.')
      check(timingSafeEqual(mac(body), Buffer.from(signature, 'base64url')))
      const [at, id] = JSON.parse(Buffer.from(body, 'base64url').toString())
      check(validTime(at) && uuid.test(id))
      return { at, id }
    },
  }
}

export function parseQuery(resource, url, config) {
  const search = new URL(url).searchParams
  for (const [name, value] of search) {
    check(params[resource].includes(name) && search.getAll(name).length === 1 && value.length > 0)
  }
  const input = Object.fromEntries(search)
  const file = resource === 'documents'
  if (file) check([...documents.projects, ...documents.expenses].includes(input.type) && uuid.test(input.id))
  const table = file ? (input.type === 'receipt' ? 'expenses' : 'projects') : resource
  const limit = file ? 1 : Number(input.limit ?? 50)
  if (input.limit) check(/^([1-9]\d?|100)$/.test(input.limit))
  if (input.id) check(uuid.test(input.id))
  if (input.project_id) check(uuid.test(input.project_id))
  if (input.custom_id) check(/^[A-Za-z0-9_.-]{1,50}$/.test(input.custom_id))
  if (input.category) check(/^[a-z_]{1,100}$/.test(input.category))
  if (input.status) check(statuses[table].includes(input.status))
  if (input.updated_since) check(validTime(input.updated_since))
  if (input.date_from) check(validDate(input.date_from))
  if (input.date_to) check(validDate(input.date_to))
  if (input.date_from && input.date_to) check(input.date_from <= input.date_to)

  const filters = [...search].filter(([name]) => !['cursor', 'limit'].includes(name)).sort()
  const codec = cursorCodec(config.hash, [config.org, table, filters])
  const after = input.cursor ? codec.decode(input.cursor) : null
  return { table, input, file, limit, after, encode: codec.encode }
}

export function present(table, row) {
  const item = Object.fromEntries(fields[table].map(key => [key, row[key] ?? null]))
  item.attachments = documents[table].filter(type => row.attachments.includes(type))
  return item
}

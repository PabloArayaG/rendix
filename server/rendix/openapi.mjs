import { fields, documents } from './query.mjs'

const ref = name => ({ $ref: '#/components/schemas/' + name })
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties })
const json = (description, schema) => ({ description, content: { 'application/json': { schema } } })
const string = { type: 'string' }
const uuid = { ...string, format: 'uuid' }
const time = { ...string, format: 'date-time' }
const date = { ...string, format: 'date' }
const nullable = schema => ({ ...schema, type: [schema.type, 'null'] })
const parameter = (name, schema, description, required = false) => ({
  name, in: 'query', required, schema, description,
})
const money = ['sale_amount','projected_cost','projected_margin','real_cost','real_margin','net_amount','tax_amount','amount']
const statuses = { projects: ['in_progress','completed'], expenses: ['provision','paid','credit','advance'] }
function record(table) {
  const props = {}
  for (const key of fields[table]) {
    if (['id', 'project_id'].includes(key)) props[key] = uuid
    else if (key === 'updated_at') props[key] = time
    else if (key === 'created_at') props[key] = nullable(time)
    else if (key === 'date' || key.endsWith('_date')) props[key] = nullable(date)
    else if (money.includes(key)) props[key] = nullable({ type: 'number', description: 'Importe en CLP' })
    else props[key] = nullable(string)
  }
  props.attachments = { type: 'array', items: { ...string, enum: documents[table] },
    description: 'Tipos de adjunto registrados. No se exponen enlaces.' }
  return object(props)
}
const errors = {
  400: 'Parámetros o cursor inválidos', 401: 'Credencial inválida o ausente',
  404: 'Adjunto no disponible', 405: 'Solo GET', 429: 'Límite temporal', 503: 'Integración desactivada o fuente no disponible',
}
function route(operationId, summary, parameters, schema) {
  const responses = { 200: json('Consulta correcta', schema) }
  for (const [status, label] of Object.entries(errors)) {
    if (['404'].includes(status) && operationId !== 'getDocument') continue
    responses[status] = json(label, ref('Error'))
  }
  return { get: { operationId, summary, parameters, responses } }
}
function collection(table, schema, summary, extra) {
  return route('list' + schema + 's', summary, [
    parameter('id', uuid, 'Identificador del registro. Si no está disponible, data queda vacío.'),
    parameter('status', { ...string, enum: statuses[table] }, 'Estado exacto'),
    ...extra,
    parameter('updated_since', time, 'Fecha de modificación inclusiva, con zona horaria y hasta seis decimales.'),
    parameter('limit', { type: 'integer', minimum: 1, maximum: 100, default: 50 }, 'Registros por página'),
    parameter('cursor', string, 'Continuación opaca. Mantener todos los filtros originales.'),
  ], object({
    data: { type: 'array', items: ref(schema) }, currency: { type: 'string', const: 'CLP' },
    next_cursor: nullable(string), last_updated_at: nullable(time),
  }))
}
export const api = {
  openapi: '3.1.0',
  info: { title: 'Rendix API', version: '1.0.0',
    description: 'Consultas de solo lectura. Cada credencial identifica una integración, una organización y un entorno.' },
  servers: [
    { url: 'http://127.0.0.1:8787', description: 'Simulador local' },
    { url: 'https://staging.getrendix.com', description: 'Staging' },
    { url: 'https://app.getrendix.com', description: 'Producción' },
  ],
  security: [{ rendixApi: [] }],
  paths: {
    '/api/v1/health': { get: { operationId: 'checkHealth', summary: 'Comprobar la versión desplegada sin consultar datos',
      security: [], responses: { 200: json('Versión y entorno', object({ service: string, version: string, environment: string })) } } },
    '/api/v1/context': route('getContext', 'Verificar la organización y permisos de la credencial', [], object({
      version: string, environment: string, organization: object({ id: uuid, name: string }),
      permissions: { type: 'array', items: string },
    })),
    '/api/v1/projects': collection('projects', 'Project', 'Consultar proyectos, clientes, costos, márgenes y documentos', [
      parameter('custom_id', { ...string, pattern: '^[A-Za-z0-9_.-]{1,50}$' }, 'Código comercial exacto'),
    ]),
    '/api/v1/expenses': collection('expenses', 'Expense', 'Consultar gastos y estados de pago', [
      parameter('project_id', uuid, 'UUID del proyecto'),
      parameter('category', { ...string, pattern: '^[a-z_]{1,100}$' }, 'Categoría de Rendix'),
      parameter('date_from', date, 'Fecha de gasto desde, inclusive'),
      parameter('date_to', date, 'Fecha de gasto hasta, inclusive'),
    ]),
    '/api/v1/documents': route('getDocument', 'Consultar número y presencia de documento', [
      parameter('id', uuid, 'UUID del gasto para receipt o UUID del proyecto para los demás tipos', true),
      parameter('type', { ...string, enum: [...documents.projects, ...documents.expenses] }, 'Tipo de adjunto', true),
    ], object({ id: uuid, type: string, number: nullable(string), attached: { type: 'boolean' } })),
  },
  components: {
    securitySchemes: { rendixApi: { type: 'http', scheme: 'bearer', description: 'Token opaco del conector. Solo en servidor.' } },
    schemas: { Project: record('projects'), Expense: record('expenses'), Error: object({ error: string, request_id: uuid }) },
  },
}

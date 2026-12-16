import { createHash, timingSafeEqual, randomUUID } from 'node:crypto'
import { Failure, parseQuery, present, uuid } from './query.mjs'
import { supabase } from './supabase.mjs'

export const digest = value => createHash('sha256').update(value).digest('hex')

function configure(env) {
  const hash = env.RENDIX_API_TOKEN_SHA256
  const org = env.RENDIX_SOLIDPRO_ORG_ID
  const viewer = env.RENDIX_VIEWER_ID
  const email = env.RENDIX_VIEWER_EMAIL
  const password = env.RENDIX_VIEWER_PASSWORD
  const base = env.VITE_SUPABASE_URL
  const anon = env.VITE_SUPABASE_ANON_KEY
  const stage = env.RENDIX_API_ENV
  const allowed = (stage === 'staging' && env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging')
    || (stage === 'production' && env.VERCEL_ENV === 'production' && env.VERCEL_GIT_COMMIT_REF === 'master')
    || (stage === 'local' && !env.VERCEL && !env.VERCEL_ENV)
  if (!allowed || !/^[a-f0-9]{64}$/.test(hash) || !uuid.test(org) || !uuid.test(viewer)
    || !email || !password || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)
    || !anon || anon.startsWith('sb_secret_')) return null
  if (!anon.startsWith('sb_publishable_')) {
    try {
      if (JSON.parse(Buffer.from(anon.split('.')[1], 'base64url').toString()).role !== 'anon') return null
    } catch { return null }
  }
  return { hash, org, viewer, email, password, base, anon, files: env.RENDIX_API_FILES === 'enabled' }
}

export function createApi(env, transport = fetch, audit = console.info) {
  const config = configure(env)
  const source = config && supabase(config, transport)
  let windowEnd = 0
  let count = 0

  return async function handle(resource, request) {
    const id = randomUUID()
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': id,
    })
    const reply = (status, body) => {
      audit({ request_id: id, resource, status, code: body.error ?? 'ok' })
      return Response.json(body, { status, headers })
    }
    try {
      if (request.method !== 'GET') {
        headers.set('Allow', 'GET')
        throw new Failure(405, 'method_not_allowed')
      }
      if (!config) throw new Failure(503, 'api_disabled')
      const token = /^Bearer ([\w-]{43})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
      if (!token || !timingSafeEqual(Buffer.from(digest(token), 'hex'), Buffer.from(config.hash, 'hex'))) {
        headers.set('WWW-Authenticate', 'Bearer')
        throw new Failure(401, 'unauthorized')
      }
      if (Date.now() >= windowEnd) {
        windowEnd = Date.now() + 60_000
        count = 0
      }
      if (++count > 120) {
        headers.set('Retry-After', '60')
        throw new Failure(429, 'rate_limited')
      }
      if (resource === 'documents' && !config.files) throw new Failure(403, 'files_disabled')
      const query = parseQuery(resource, request.url, config)
      const result = await source.list(query)
      if (query.file) return reply(200, result)
      const last = result.at(-1)
      return reply(200, {
        data: result.map(row => present(query.table, row)),
        currency: 'CLP',
        next_cursor: result.length === query.limit ? query.encode(last) : null,
        last_updated_at: last?.updated_at ?? null,
      })
    } catch (failure) {
      if (failure instanceof Failure) return reply(failure.status, { error: failure.message, request_id: id })
      return reply(503, { error: 'source_unavailable', request_id: id })
    }
  }
}

export const handle = createApi(process.env)

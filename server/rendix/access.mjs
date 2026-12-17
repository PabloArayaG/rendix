import { createHash } from 'node:crypto'
import { Failure, uuid } from './query.mjs'
import { supabase } from './supabase.mjs'

export const digest = value => createHash('sha256').update(value).digest('hex')

function deployment(env) {
  if (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging') return 'staging'
  if (env.VERCEL_ENV === 'production' && env.VERCEL_GIT_COMMIT_REF === 'master') return 'production'
  if (!env.VERCEL && !env.VERCEL_ENV && env.RENDIX_API_ENV === 'local') return 'local'
  return 'disabled'
}

export function registry(env, transport) {
  const stage = deployment(env)
  const base = env.VITE_SUPABASE_URL
  const anon = env.VITE_SUPABASE_ANON_KEY
  const counters = new Map()
  const enabled = stage !== 'disabled' && (!env.RENDIX_API_ENV || env.RENDIX_API_ENV === stage) && /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)
    && (anon?.startsWith('sb_publishable_') || isPublicJwt(anon))
  async function authenticate(request, audience) {
    if (!enabled) throw new Failure(503, 'api_disabled')
    const token = /^Bearer (rdx_(local|staging|production)_(api|mcp|oauth)_[\w-]{43})$/i
      .exec(request.headers.get('authorization') ?? '')
    if (!token || token[2] !== stage || (token[3] === 'oauth'
      ? audience !== 'mcp' || request.url !== env.RENDIX_OAUTH_RESOURCE
      : token[3] !== audience)) throw new Failure(401, 'unauthorized')
    // The local simulation cannot be used against a real PostgREST endpoint.
    if (stage === 'local' && transport === fetch) throw new Failure(503, 'api_disabled')
    const proof = digest(token[1])
    const source = supabase({ base, anon, stage, audience: token[3], proof }, transport)
    const context = await source.context()
    if (!uuid.test(context.id) || !context.integration || typeof context.name !== 'string') {
      throw new Failure(503, 'source_unavailable')
    }
    const counter = counters.get(context.integration)
    if (!counter || Date.now() >= counter.until) {
      counters.set(context.integration, { until: Date.now() + 60000, count: 1 })
    } else if (++counter.count > 120) {
      throw new Failure(429, 'rate_limited')
    }
    return { source, context, hash: digest('cursor:' + token[1]) }
  }
  return { stage, authenticate }
}

function isPublicJwt(key) {
  try {
    return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'anon'
  } catch { return false }
}

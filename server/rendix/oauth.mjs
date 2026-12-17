import { createApi } from './api.mjs'
import { mcpHttp } from './mcp.mjs'

export const client = 'https://chatgpt.com/oauth/client.json'
export const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect'
export const scopes = ['projects:read', 'expenses:read', 'documents:read']
const staging = 'https://rendix-mcp-staging.vercel.app'
const app = 'https://app.getrendix.com'
const stageDB = 'https://lkqjqvzddqsvgyxkvjcf.supabase.co'
const headers = {
  'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
}
const json = (body, status=200, extra={}) => Response.json(body,{status,headers:{...headers,...extra}})
const error = (name='invalid_request', status=400) => json({error:name},status)

export function configuration(env) {
  if (env.VERCEL_ENV !== 'production') return null
  if (env.VERCEL_PROJECT_PRODUCTION_URL === new URL(staging).host && env.RENDIX_STAGING_PUBLIC_KEY?.trim()) {
    return { issuer: staging, consent: 'https://staging.getrendix.com', env: {
      VERCEL_ENV:'preview', VERCEL_GIT_COMMIT_REF:'staging',
      VITE_SUPABASE_URL:stageDB, VITE_SUPABASE_ANON_KEY:env.RENDIX_STAGING_PUBLIC_KEY.trim(),
    } }
  }
  if (env.RENDIX_OAUTH_ENABLED==='true' && env.VERCEL_GIT_COMMIT_REF==='master'
      && env.VITE_SUPABASE_URL==='https://ufdwxiygivwseqssnihx.supabase.co') return {issuer:app,consent:app,env}
  return null
}
function unique(input) {
  const out=Object.create(null)
  for(const [key,value] of input){
    if(key in out || value.length>2048 || key.length>60) return null
    out[key]=value
  }
  return out
}
export function oauthServer(config,transport=fetch) {
  if(!config) return async()=>error('disabled',503)
  const {issuer,consent,env}=config
  const resource=issuer+'/api/mcp'
  const mcp=mcpHttp(createApi({...env, RENDIX_OAUTH_RESOURCE:resource},transport,()=>{}),true)
  const metadata=issuer+'/.well-known/oauth-protected-resource/api/mcp'
  const challenge='Bearer resource_metadata="'+metadata+'", scope="'+scopes.join(' ')+'"'
  return async function handle(route,request) {
    const url=new URL(request.url)
    if(url.origin!==issuer) return error('invalid_host',400)
    const get=request.method==='GET' || request.method==='HEAD'
    if(route==='resource' && get) return json({resource,resource_name:'Rendix',authorization_servers:[issuer],
      scopes_supported:scopes,bearer_methods_supported:['header']})
    if(route==='discovery' && get) return json({issuer,authorization_endpoint:issuer+'/api/authorize',
      token_endpoint:issuer+'/api/token',revocation_endpoint:issuer+'/api/revoke',
      scopes_supported:scopes,response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
      token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256'],
      authorization_response_iss_parameter_supported:true,client_id_metadata_document_supported:true})
    if(route==='authorize' && get) {
      const q=unique(url.searchParams)
      if(!q || q.client_id!==client || q.redirect_uri!==redirect || q.response_type!=='code'
        || q.resource!==resource || q.code_challenge_method!=='S256'
        || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge||'') || !q.state || q.state.length>1024
        || /[\u0000-\u001F]/.test(q.state))return error()
      const selected=(q.scope||scopes.join(' ')).split(' ')
      if(!selected.includes(scopes[0]) || selected.some(s=>!scopes.includes(s)))return error('invalid_scope')
      const query=new URLSearchParams({client_id:client,redirect_uri:redirect,response_type:'code',resource,
        code_challenge_method:'S256',code_challenge:q.code_challenge,state:q.state,scope:selected.join(' ')})
      return new Response(null,{status:302,headers:{...headers,Location:consent+'/#/authorize?'+query}})
    }
    if(route==='mcp'){
      const auth=request.headers.get('authorization')||''
      if(request.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'POST'}})
      if(request.headers.has('origin'))return error('forbidden',403)
      if(!auth.startsWith('Bearer rdx_'+(issuer===staging?'staging':'production')+'_oauth_'))
        return json({error:'unauthorized'},401,{'WWW-Authenticate':challenge})
      if(Number(request.headers.get('content-length'))>65536)return error('too_large',413)
      const result=await mcp(request)
      if(result.status===401) return json({error:'unauthorized'},401,{'WWW-Authenticate':challenge})
      return result
    }
    if(!['token','revoke'].includes(route) || request.method!=='POST')return error('method_not_allowed',405)
    if(url.search || request.headers.has('origin') || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('content-type')||''))return error()
    if(Number(request.headers.get('content-length'))>8192)return error('too_large',413)
    const raw=await request.text()
    if(raw.length>8192)return error()
    const p=unique(new URLSearchParams(raw))
    if(!p || p.client_id!==client)return error('invalid_client')
    const grant=route==='revoke'?'revoke':p.grant_type
    if(route!=='revoke' && p.resource!==resource)return error('invalid_target')
    if(grant==='authorization_code'){
      if(!p.code || p.redirect_uri!==redirect || !/^[A-Za-z0-9._~-]{43,128}$/.test(p.code_verifier||''))return error('invalid_grant')
    }else if(grant==='refresh_token'){
      if(!p.refresh_token || p.scope)return error()
    }else if(route!=='revoke'||!p.token)return error('unsupported_grant_type')
    const secret=grant==='authorization_code'?p.code:grant==='refresh_token'?p.refresh_token:p.token
    try {
      const res=await transport(env.VITE_SUPABASE_URL+'/rest/v1/rpc/rendix_token_v1',{
        method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(7000),
        headers:{apikey:env.VITE_SUPABASE_ANON_KEY,'content-type':'application/json'},
        body:JSON.stringify({p_client:client,p_grant:grant,p_resource:resource,p_secret:secret,
          p_redirect:p.redirect_uri??null,p_verifier:p.code_verifier??null})
      })
      if(!res.ok)return error('temporarily_unavailable',503)
      if(grant==='revoke')return json({})
      const data=await res.json()
      return data?.access_token?json(data):error('invalid_grant')
    }catch{return error('temporarily_unavailable',503)}
  }
}
export const serveOAuth=oauthServer(configuration(process.env))

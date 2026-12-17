import test from 'node:test'
import assert from 'node:assert/strict'
import { configuration, oauthServer, client, redirect, scopes } from '../../server/rendix/oauth.mjs'
import { registry } from '../../server/rendix/access.mjs'

const config = configuration({
  VERCEL_ENV:'production', VERCEL_PROJECT_PRODUCTION_URL:'rendix-mcp-staging.vercel.app',
  RENDIX_STAGING_PUBLIC_KEY:'sb_publishable_test',
})
const base = config.issuer
const resource = base + '/api/mcp'
const common = { client_id:client, redirect_uri:redirect, resource }
const authorize = { ...common, scope:scopes.join(' '), response_type:'code', state:'a+b/c', code_challenge:'x'.repeat(43), code_challenge_method:'S256' }
const form = fields => new Request(base+'/api/token',{method:'POST',body:new URLSearchParams(fields)})
const post = token => new Request(resource,{method:'POST',headers:{authorization:'Bearer '+token}})
const handle = oauthServer(config,()=>{ throw Error('unexpected transport') })

test('OAuth requires explicit deployment settings and the canonical host',async()=>{
  assert.equal(configuration({...config.env,RENDIX_OAUTH_ENABLED:'true'}),null)
  assert.equal(configuration({VERCEL_ENV:'production',VERCEL_GIT_COMMIT_REF:'master'}),null)
  assert.equal((await handle('discovery',new Request('https://example.invalid'))).status,400)
  const metadata = await (await handle('discovery',new Request(base))).json()
  assert.deepEqual(metadata.code_challenge_methods_supported,['S256'])
  assert.equal(metadata.client_id_metadata_document_supported,true)
  assert.equal((await (await handle('resource',new Request(base))).json()).resource,resource)
})
test('only the registered ChatGPT client with S256 can request consent', async()=>{
  const go = (values,extra='')=>handle('authorize',new Request(base+'/api/authorize?'+new URLSearchParams({...authorize,...values})+extra))
  const result = await go({})
  assert.equal(result.status,302)
  const url = new URL(result.headers.get('location'))
  assert.equal(url.origin,'https://staging.getrendix.com')
  assert.equal(new URLSearchParams(url.hash.split('?')[1]).get('state'),authorize.state)
  for(const key of Object.keys(authorize).filter(k=>k!=='scope')){
    assert.equal((await go({[key]:''})).status,400)
  }
  for(const fields of [{client_id:client+'.bad'},{redirect_uri:redirect+'/bad'},{resource:resource+'2'},{scope:'projects:read write'},{code_challenge_method:'plain'}]){
    assert.equal((await go(fields)).status,400)
  }
  assert.equal((await go({},'&state=again')).status,400)
})
test('exchange binds proof, redirect, client and resource. Replay failures stay private',async()=>{
  const calls=[]
  const exchange=oauthServer(config,async(url,options)=>{
    calls.push(JSON.parse(options.body))
    return Response.json(calls.length===1 ? {access_token:'sample'} : null)
  })
  const grant = {...common,grant_type:'authorization_code',code:'a'.repeat(43),code_verifier:'b'.repeat(43)}
  for(const change of [{code_verifier:'x'},{resource:''},{redirect_uri:''},{client_id:''}]){
    assert.equal((await exchange('token',form({...grant,...change}))).status,400)
  }
  assert.equal(calls.length,0)
  const result=await exchange('token',form(grant))
  assert.match(result.headers.get('cache-control'),/no-store/)
  assert.equal((await result.json()).access_token,'sample')
  assert.deepEqual(calls[0],{p_client:client,p_grant:'authorization_code',p_resource:resource,p_secret:grant.code,p_redirect:redirect,p_verifier:grant.code_verifier})
  const refresh={client_id:client,resource,grant_type:'refresh_token',refresh_token:'old'}
  assert.deepEqual(await (await exchange('token',form(refresh))).json(),{error:'invalid_grant'})
  assert.equal((await exchange('revoke',form({client_id:client,token:'old'}))).status,200)
})
test('OAuth proof cannot be used at REST, legacy MCP or another deployment',async()=>{
  const secret = 'rdx_staging_oauth_'+'a'.repeat(43)
  for(const kind of ['rdx_production_oauth_', 'rdx_staging_api_', 'rdx_staging_mcp_']){
    const result = await handle('mcp',post(kind+'a'.repeat(43)))
    assert.equal(result.status,401)
    assert.match(result.headers.get('www-authenticate'),/resource_metadata=/)
  }
  const mock=async(_,options)=>{
    const body=JSON.parse(options.body)
    assert.equal(body.p_interface,'oauth')
    assert.equal(body.p_environment,'staging')
    assert.match(body.p_proof,/^[0-9a-f]{64}$/)
    return Response.json({id:'10000000-0000-4000-8000-000000000001',name:'Test',integration:'test'})
  }
  const configured=registry({...config.env,RENDIX_OAUTH_RESOURCE:resource},mock)
  await assert.rejects(registry(config.env,mock).authenticate(post(secret),'mcp'),{status:401})
  await assert.rejects(configured.authenticate(post(secret),'api'),{status:401})
  const {context}=await configured.authenticate(post(secret),'mcp')
  assert.equal(context.name,'Test')
  await assert.rejects(registry({...config.env,RENDIX_OAUTH_RESOURCE:resource},async()=>Response.json({failure:'forbidden'})).authenticate(post(secret),'mcp'),{status:403})
})

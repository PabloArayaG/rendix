import { mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const base=fileURLToPath(new URL('../../',import.meta.url))
const output=resolve(process.argv[2]||'')
if(!process.argv[2] || output===resolve(base) || existsSync(join(output,'.git'))) throw Error('Specify an isolated staging build directory')
const lock=JSON.parse(readFileSync(join(base,'package-lock.json'),'utf8'))
const targets=['api','public','server/rendix']
for(const name of targets) mkdirSync(join(output,name),{recursive:true})
const write=(name,body)=>writeFileSync(join(output,name),body+'\n')
for(const file of ['access','api','supabase','query','mcp','oauth']) {
  const name='server/rendix/'+file+'.mjs'
  copyFileSync(join(base,name),join(output,name))
}
for(const route of ['resource','discovery','authorize','token','revoke','mcp']){
  write('api/'+route+'.mjs', "import { serveOAuth } from '../server/rendix/oauth.mjs'\nexport default {fetch: req => serveOAuth('"+route+"',req)}")
}
write('public/index.html','<!doctype html><html lang="es"><meta charset="utf-8"><title>Rendix MCP · Staging</title><h1>Rendix MCP · Staging</h1><p>Conexión privada de solo lectura para pruebas. Requiere autorización de Rendix.</p></html>')
write('vercel.json',JSON.stringify({outputDirectory:'public',rewrites:[
  {source:'/.well-known/oauth-authorization-server',destination:'/api/discovery'},
  {source:'/.well-known/oauth-protected-resource/api/mcp',destination:'/api/resource'},
  {source:'/.well-known/oauth-protected-resource',destination:'/api/resource'}
]},null,2))
const dependencies=Object.fromEntries(['@modelcontextprotocol/sdk','zod'].map(name=>[name,lock.packages['node_modules/'+name].version]))
const pkg={name:'rendix-mcp-staging',private:true,type:'module',engines:{node:'24.x'},dependencies}
write('package.json',JSON.stringify(pkg,null,2))
const packages={'':{name:pkg.name,dependencies,engines:pkg.engines}}
function include(name,from=''){
 let dir=from
 while(true){
   const path=(dir?dir+'/':'')+'node_modules/'+name
   if(lock.packages[path]){
     if(packages[path])return
     const info=packages[path]=lock.packages[path]
     for(const dep of Object.keys({...info.dependencies,...info.optionalDependencies,...info.peerDependencies}))include(dep,path)
     return
   }
   if(!dir)return
   dir=dir.split('/node_modules/').slice(0,-1).join('/node_modules/')
 }
}
for(const name of Object.keys(dependencies))include(name)
write('package-lock.json',JSON.stringify({name:pkg.name,lockfileVersion:3,requires:true,packages},null,2))

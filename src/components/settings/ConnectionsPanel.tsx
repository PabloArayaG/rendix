import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Clock, Lock, Pause, Play, Plug, RefreshCw, ShieldCheck } from 'lucide-react';
import { Button, Card } from '../ui';
import { supabase } from '../../lib/supabase';
import { ChatGPTGuide } from './ChatGPTGuide';
import type { Credential } from './credentials';
import { allScopes, connections, scopeNames, authenticators, verifyFactor, type Authenticator, type Command, type Registry, type Scope } from './connections';

const label: Record<string,string> = {
  active:'Activa', expired:'Vencida', disabled:'Inactiva', revoked:'Revocada',
  authorization_code:'Conexión autorizada', refresh_token:'Renovación', consent:'Consentimiento',
  revoke:'Revocación', pause:'Pausa', resume:'Reanudación', permissions:'Permisos',
  membership:'Cambio de rol', context:'Organización', projects:'Proyectos', documents:'Documentos',
  expenses:'Gastos', create:'Creación de clave', rename:'Cambio de nombre', ok:'Correcto',
  rate_limited:'Límite alcanzado', replay:'Reutilización de token', denied:'Acceso denegado',
};
const muted = 'text-sm text-gray-500 dark:text-gray-400';
const date = (s:string) => new Date(s).toLocaleString('es-CL',{dateStyle:'medium',timeStyle:'short'});
const channelName = (ch:string) => ch === 'oauth' ? 'ChatGPT' : ch === 'admin' ? 'Configuración' : ch.toUpperCase();

function SecondFactor({ needs, reload }: { needs:boolean; reload:()=>void }) {
  const [setup,setSetup] = useState<{id:string;qr:string}>();
  const [factors,setFactors] = useState<Authenticator[]>();
  const [selected,setSelected] = useState('');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [code,setCode] = useState('');
  const refreshFactors = useCallback(async () => {
    try {
      const list = await authenticators();
      setFactors(list);
      setSelected(prev => list.some(f => f.id === prev) ? prev : (list[0]?.id ?? ''));
    } catch {
      setFactors(undefined);
      setMessage('No se pudieron consultar los autenticadores. Vuelve a iniciar sesión.');
    }
  }, []);
  useEffect(() => { void refreshFactors(); }, [refreshFactors, needs]);
  const count = factors?.length ?? 0;
  async function handle(action:'enroll'|'verify'|'cancel') {
    setMessage('');
    setBusy(true);
    try {
      if(action==='enroll') {
        const friendlyName=(count ? 'Respaldo Rendix ' : 'Rendix ')+new Date().toISOString().slice(0,16).replace('T',' ')+' UTC';
        const {data,error}=await supabase.auth.mfa.enroll({factorType:'totp',friendlyName,issuer:'Rendix'});
        if(error)throw error;
        setSetup({id:data.id,qr:data.totp.qr_code});
      } else if(action==='cancel' && setup) {
        const {error}=await supabase.auth.mfa.unenroll({factorId:setup.id});
        if(error)throw error;
        setSetup(undefined);setCode('');
      } else {
        if(setup) {
          const {error}=await supabase.auth.mfa.challengeAndVerify({factorId:setup.id,code});
          if(error)throw error;
        } else await verifyFactor(code, selected);
        setSetup(undefined);setCode('');await refreshFactors();reload();
      }
    } catch {
      setCode('');
      setMessage('No se pudo completar la operación. Revisa el autenticador seleccionado y usa un código nuevo.');
    } finally {setBusy(false);}
  }
  return <div className="space-y-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="flex items-center gap-2 font-medium"><Lock size={15}/> Segundo factor {count ? '· Activo ('+count+')' : ''}</p>
      {factors && (count===0 || (count===1 && !needs)) && !setup && <Button size="sm" variant="secondary" loading={busy} onClick={()=>void handle('enroll')}>{count?'Añadir autenticador de respaldo':'Configurar autenticador'}</Button>}
    </div>
    {count===1 && !setup && <p className={muted}>Guarda un segundo autenticador en otro dispositivo para recuperar el acceso si pierdes el primero.{needs?' Verifica el actual para añadir el respaldo.':''}</p>}
    {count>1 && !setup && needs && <label className="block">Autenticador
      <select className="mt-1 block w-full rounded-lg border-gray-300 text-sm dark:bg-gray-950" disabled={busy}
        value={selected} onChange={e=>{setSelected(e.target.value);setCode('');setMessage('');}}>
        {factors?.map(f=><option key={f.id} value={f.id}>{f.label}</option>)}
      </select>
    </label>}
    {setup && <div>
      <p>{count?'Escanea este QR en un dispositivo de respaldo independiente.':'Escanea este QR en tu autenticador.'} Confirma el código de seis dígitos para registrarlo en tu cuenta. No compartas el QR.</p>
      <img className="my-2 h-40 w-40 bg-white" src={setup.qr} alt="QR privado para tu autenticador"/>
    </div>}
    {(setup || (count>0 && needs)) && <div className="flex flex-wrap items-center gap-2">
      <input aria-label="Código del autenticador" autoComplete="one-time-code" inputMode="numeric" placeholder="6 dígitos" maxLength={6} className="w-28 rounded-lg bg-transparent text-sm" value={code} disabled={busy} onChange={e=>setCode(e.target.value.replace(/\D/g,''))}/>
      <Button size="sm" disabled={!/^\d{6}$/.test(code)} loading={busy} onClick={()=>void handle('verify')}>Verificar</Button>
      {setup && <Button size="sm" variant="ghost" disabled={busy} onClick={()=>void handle('cancel')}>Cancelar</Button>}
    </div>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function ConnectionsPanel({ org, name, credentials }: {org:string;name:string;credentials:Credential[]}) {
  const [registry,setRegistry]=useState<Registry>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [edit,setEdit]=useState('');
  const [scopes,setScopes]=useState<Scope[]>([]);
  const seq=useRef(0);
  const confirmation=useRef<HTMLDialogElement>(null);
  const [pending,setPending]=useState<{action:'pause'|'resume'|'revoke';id?:string;detail:string}>();
  useEffect(()=>{
    if(pending) confirmation.current?.showModal();
    else confirmation.current?.close();
  },[pending]);
  const run=useCallback(async(action:Command='list',id?:string,next?:Scope[])=>{
    const n=++seq.current;
    setBusy(true);setMessage('');
    try {
      const data=await connections(org,action,id,next);
      if(seq.current===n){setRegistry(data);setEdit('');}
    } catch(e) {
      if(seq.current===n)setMessage(e instanceof Error ? e.message : 'No se pudo actualizar.');
    } finally {if(seq.current===n)setBusy(false);}
  },[org]);
  useEffect(()=>{void run();},[run,credentials]);
  useEffect(()=>{
    if(busy || edit || pending || message) return;
    const timer=window.setInterval(()=>{if(!document.hidden)void run();},60000);
    return ()=>window.clearInterval(timer);
  },[busy,edit,pending,message,run]);
  const refresh=()=>void run();
  const frozen=registry?.paused;
  const records=registry?.connections ?? [];
  return <Card className="space-y-4">
    <dialog ref={confirmation} aria-labelledby="confirm-integration" onCancel={()=>setPending(undefined)}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-6 text-gray-900 shadow-xl backdrop:bg-gray-950/50 dark:bg-gray-900 dark:text-gray-100">
      {pending && <>
        <h4 id="confirm-integration" className="text-lg font-semibold">{pending.action==='revoke'?'Revocar conexión':pending.action==='pause'?'Pausar integraciones':'Reanudar integraciones'}</h4>
        <p className="my-4 break-words text-sm">{pending.detail}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={()=>setPending(undefined)}>Cancelar</Button>
          <Button disabled={busy} onClick={()=>{setPending(undefined);void run(pending.action,pending.id);}}>
            {pending.action==='revoke'?'Confirmar revocación':pending.action==='pause'?'Confirmar pausa':'Confirmar reanudación'}
          </Button>
        </div>
      </>}
    </dialog>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 font-semibold"><Plug size={18}/>Aplicaciones conectadas</h3>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={refresh} aria-label="Actualizar conexiones"><RefreshCw className={busy?'animate-spin':''} size={16}/></Button>
        {registry && <Button size="sm" disabled={busy} variant="secondary" className="gap-2" onClick={()=>{
          setPending({action:frozen?'resume':'pause',detail:frozen ? '¿Reanudar las integraciones vigentes de '+name+'?' :
            '¿Pausar todas las claves REST, MCP y conexiones de ChatGPT de '+name+'? Las aplicaciones perderán acceso hasta que las reanudes.'});
        }}>{frozen?<Play size={14}/>:<Pause size={14}/>}{frozen?'Reanudar integraciones':'Pausar integraciones'}</Button>}
      </div>
    </div>
    {message && <p role="alert" className="text-sm text-red-600 dark:text-red-300">{message}</p>}
    {registry && <>
      {frozen && <p role="status" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-950">Acceso externo pausado para {name}. Las credenciales conservan su vigencia, pero no permiten consultas.</p>}
      {registry.alerts>0 && <p role="alert" className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"><AlertTriangle size={16}/>Eventos de seguridad en las últimas 24 horas ({registry.alerts}). Revisa la actividad.</p>}
      {!registry.oauth_enabled && <p className={muted}>ChatGPT no está habilitado para esta organización.</p>}
      {!records.length && <p className={muted}>Todavía no hay conexiones de ChatGPT para {name}.</p>}
      {records.map(c=><div key={c.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
        <div className="min-w-0 flex-1 basis-64">
          <p className="break-all text-sm font-semibold">ChatGPT · {c.account || 'Cuenta eliminada'} · {label[c.status]}</p>
          <p className={muted}>{c.scopes.map(s=>label[s.split(':')[0]]).join(' · ')}</p>
          <p className="mt-1 text-xs text-gray-500">Autorizada el {date(c.created_at)} · Vence el {date(c.expires_at)}</p>
          <p className="text-xs text-gray-500">{c.used_at?'Último uso '+date(c.used_at):'Sin consultas'} · {c.id.slice(0,8)}</p>
        </div>
        {['active','disabled'].includes(c.status) && <Button variant="ghost" size="sm" disabled={busy} className="text-red-600 dark:text-red-400"
          onClick={()=>setPending({action:'revoke',id:c.id,detail:'¿Revocar el acceso de ChatGPT para '+c.account+' en '+name+' ('+c.id.slice(0,8)+')? Necesitará autorizar una nueva conexión.'})}>Revocar conexión</Button>}
      </div>)}
      {registry.credentials.length>0 && <details className="border-t border-gray-200 pt-3 dark:border-gray-700">
        <summary className="cursor-pointer text-sm font-medium">Permisos de las claves REST y MCP</summary>
        {registry.credentials.map(k=>{
          const key=credentials.find(c=>c.id===k.id);
          if(!key || key.status!=='active')return null;
          return <div key={k.id} className="mt-3 space-y-2">
            <button type="button" className="flex w-full flex-wrap items-center justify-between gap-1 rounded-md bg-gray-50 p-3 text-left text-sm dark:bg-gray-950"
              onClick={()=>{setEdit(edit===k.id?'':k.id);setScopes(k.scopes);}}>
              <span className="break-all font-medium">{key.label} · {channelName(key.interface)} {key.suffix}</span>
              <span>{k.scopes.map(s=>label[s.split(':')[0]]).join(' · ')}</span>
            </button>
            {edit===k.id && <fieldset className="space-y-2 text-sm" disabled={busy}>
              {allScopes.map(s=><label key={s} className="flex gap-2"><input type="checkbox" className="rounded text-orange-500" checked={scopes.includes(s)}
                disabled={s==='projects:read'} onChange={e=>setScopes(e.target.checked?[...scopes,s]:scopes.filter(a=>a!==s))}/>{scopeNames[s]}</label>)}
              <Button size="sm" onClick={()=>void run('permissions',k.id,scopes)}>Guardar permisos</Button>
            </fieldset>}
          </div>;
        })}
      </details>}
      <details className="border-t border-gray-200 pt-3 dark:border-gray-700">
        <summary className="cursor-pointer text-sm font-medium">Actividad reciente · {registry.activity.length} eventos</summary>
        <p className="my-2 flex items-center gap-1 text-xs text-gray-500"><Clock size={14}/>Últimos 50 eventos de la organización</p>
        <ol className="max-h-72 divide-y divide-gray-100 overflow-y-auto dark:divide-gray-800">
          {registry.activity.map(a=><li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
            <span className="min-w-0 break-words">{channelName(a.channel)} · {label[a.operation]??a.operation}
              <span className="block break-all text-gray-500">{a.account || 'Credencial técnica'} · {a.connection_id?.slice(0,8)} · {date(a.happened_at)}</span>
            </span><strong className={a.outcome==='ok'?'text-emerald-600':'text-amber-700'}>{label[a.outcome]??a.outcome}</strong>
          </li>)}
        </ol>
      </details>
      <div className="border-t border-gray-200 pt-3 dark:border-gray-700"><SecondFactor needs={registry.needs_mfa} reload={refresh}/></div>
      <p className="flex items-start gap-2 text-xs text-gray-500"><ShieldCheck size={15} className="shrink-0"/>Acceso de lectura por persona y organización. La revocación bloquea futuras consultas.</p>
    </>}
  </Card>;
}

type PersonalProps = { org: string; name: string; email: string; isAdmin: boolean };

export function PersonalConnections({ org, name, email, isAdmin }: PersonalProps) {
  const [registry, setRegistry] = useState<Registry>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState('');
  const sequence = useRef(0);
  const load = useCallback(async (id?: string, manual = false) => {
    const request = ++sequence.current;
    setBusy(true);
    setMessage('');
    try {
      const data = await connections(org, id ? 'revoke' : 'list', id);
      if (sequence.current !== request) return;
      if (!data.delegated && !isAdmin) throw Error('permission');
      // The delegated endpoint already returns only this member's connections.
      const mine = data.delegated ? data.connections : data.connections.filter(item =>
        email && item.account?.toLowerCase() === email.toLowerCase());
      setRegistry({ ...data, connections: mine });
      if (id) setMessage('Conexión revocada. ChatGPT ya no puede usarla para consultar datos nuevos.');
      else if (manual) setMessage('Estado actualizado según los permisos registrados en Rendix.');
    } catch {
      if (sequence.current !== request) return;
      setRegistry(undefined);
      setMessage(id ? 'No se pudo confirmar la revocación. Vuelve a consultar el estado.' :
        'No se pudo comprobar tu acceso. Revisa la organización seleccionada y verifica con su administrador que tu cuenta tenga permiso para conectar ChatGPT.');
    } finally {
      if (sequence.current === request) {
        setConfirm('');
        setBusy(false);
      }
    }
  }, [org, email, isAdmin]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (busy || confirm || !registry?.oauth_enabled || registry.paused) return;
    const refresh = () => { void load(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [busy, confirm, load, registry]);

  const connected = registry?.connections.some(item => item.status === 'active');
  const status = registry?.paused ? 'En pausa' : !registry?.oauth_enabled ? 'No disponible' :
    connected ? 'Conexión activa' : 'Sin conexión activa';

  return <Card className="mx-auto max-w-4xl space-y-4 p-4 text-gray-900 dark:text-gray-100 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-semibold"><Plug size={22} className="text-blue-600"/>Rendix en ChatGPT</h2>
        <p className={muted}>{name} · Solo lectura{registry && (registry.environment === 'production' ? ' · Producción' : ' · Staging')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {registry && <span role="status" className={connected && !registry.paused && registry.oauth_enabled
          ? 'rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-900'
          : 'rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-700'}>{status}</span>}
        <Button variant="secondary" size="sm" loading={busy} disabled={!!confirm} className="gap-2" onClick={() => void load(undefined, true)}>
          {!busy && <RefreshCw size={14}/>}Comprobar estado
        </Button>
      </div>
    </div>
    {message && <p className={muted} role="status">{message}</p>}
    {registry && <>
      {registry.paused ? <p role="status">La organización pausó las integraciones.</p> :
        !registry.oauth_enabled ? <p role="status">ChatGPT no está habilitado para esta organización.</p> :
        <>
          <p className="rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-100">
            {connected ? 'Ya autorizaste la lectura. Ve al paso 4 para probarla o revisa tus conexiones al final de esta página.' :
              'Usa tus propias cuentas de Rendix y ChatGPT. No necesitas generar ni compartir claves de API.'}
          </p>
          <ChatGPTGuide name={name} registry={registry}>
            <SecondFactor needs={registry.needs_mfa} reload={() => void load()} />
          </ChatGPTGuide>
        </>}
      {registry.connections.length > 0 && <h3 className="font-semibold">Mis conexiones con ChatGPT</h3>}
      {registry.connections.map(item => <div key={item.id} className="space-y-2 border-t pt-3 dark:border-gray-700">
        <p className="text-sm font-medium">{label[item.status]} · {date(item.created_at)}</p>
        {item.status === 'active' && <p className={muted}>Vence el {date(item.expires_at)} · {item.used_at ? 'Último uso el ' + date(item.used_at) : 'Sin consultas registradas'}</p>}
        <p className={muted}>{item.scopes.map(scope => scopeNames[scope]).join(' · ')}</p>
        {item.status !== 'revoked' && item.status !== 'expired' && (confirm === item.id ?
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">¿Detener las consultas de esta conexión?</span>
            <Button size="sm" variant="secondary" onClick={() => setConfirm('')}>Cancelar</Button>
            <Button size="sm" loading={busy} onClick={() => void load(item.id)}>Confirmar revocación</Button>
          </div> : <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm(item.id)}>Revocar conexión</Button>)}
      </div>)}
    </>}
  </Card>;
}

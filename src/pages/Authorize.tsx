import { useEffect, useState } from 'react';
import { ShieldCheck, ArrowRight, Building2, Lock } from 'lucide-react';
import { Button, Card } from '../components/ui';
import { allScopes, connections, scopeNames, authenticators, verifyFactor, type Authenticator, type Scope } from '../components/settings/connections';
import { useOrganizations } from '../hooks/useOrganizations';
import { useAuthStore } from '../store/authStore';
import { supabase } from '../lib/supabase';

const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const stage = 'https://staging.getrendix.com';
const production = 'https://app.getrendix.com';
const input = 'mt-1 block w-full rounded-lg border border-gray-300 bg-white p-3 text-sm dark:border-gray-700 dark:bg-gray-950';

export function Authorize({ path }: { path: string }) {
  const { organizations, loading } = useOrganizations();
  const { user, activeOrganizationId } = useAuthStore();
  const [delegated, setDelegated] = useState<string[]>([]);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let current = true;
    if (loading || !user?.id) return;
    setChecking(true);
    const members = organizations.filter(o => o.user_role === 'member');
    void Promise.all(members.map(async o => {
      try {
        const result = await connections(o.id);
        return result.oauth_enabled && result.delegated ? o.id : '';
      } catch { return ''; }
    })).then(ids => {
      if (current) { setDelegated(ids.filter(Boolean)); setChecking(false); }
    });
    return () => { current = false; };
  }, [loading, organizations, user?.id]);
  const eligible = organizations.filter(o => o.is_owner || o.user_role === 'admin'
    || (o.user_role === 'member' && delegated.includes(o.id)));
  const [selected, setSelected] = useState(activeOrganizationId ?? '');
  const org = eligible.find(o => o.id === selected);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [factors, setFactors] = useState<Authenticator[]>([]);
  const [factorId, setFactorId] = useState('');
  const [otp, setOtp] = useState('');
  const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  const params = Object.fromEntries(query);
  const requested = params.scope?.split(' ') ?? [];
  const available = allScopes.filter(key => requested.includes(key));
  const [allowed, setAllowed] = useState<Scope[]>(available);
  const issuer = location.origin === stage ? 'https://rendix-mcp-staging.vercel.app' : production;
  const valid = window.self === window.top && [stage,production].includes(location.origin)
    && params.client_id === 'https://chatgpt.com/oauth/client.json' && params.redirect_uri === callback
    && params.resource === issuer + '/api/mcp' && params.response_type === 'code'
    && params.code_challenge_method === 'S256' && /^[\w-]{43}$/.test(params.code_challenge ?? '')
    && params.state && params.state.length <= 1024 && available.includes('projects:read')
    && available.length === requested.length && Array.from(query).length === Object.keys(params).length;

  function finish(result: {code: string} | {error: string}) {
    if (!valid) return;
    const args = new URLSearchParams({ ...result, state: params.state, iss: issuer });
    location.replace(callback + '?' + args.toString());
  }

  async function approve() {
    if (!valid || !org || !user || busy) return;
    setBusy(true);
    setError('');
    try {
      if (factorId) {
        await verifyFactor(otp, factorId);
        setFactorId('');
        setFactors([]);
      }
      const registry = await connections(org.id);
      if (!registry.oauth_enabled) throw Error('ChatGPT no está habilitado para esta organización.');
      if (registry.paused) throw Error('Las integraciones están pausadas para esta organización.');
      if (registry.resource !== params.resource) throw Error('El entorno de la solicitud no coincide.');
      if (registry.needs_mfa) {
        const availableFactors = await authenticators();
        if (!availableFactors.length) throw Error('Configura un autenticador en Integraciones y API y vuelve a iniciar la conexión.');
        setFactors(availableFactors);
        setFactorId(availableFactors[0].id);
        return;
      }
      const {data:identity} = await supabase.auth.getUser();
      if (identity.user?.id !== user.id || location.hash !== '#' + path) throw Error('Cambió la sesión. Reinicia la conexión.');
      const { data, error: rpcError } = await supabase.rpc('rendix_connections_v1', {
        p_org:org.id, p_action:'consent', p_scopes:allowed,
        p_params:{ client_id:params.client_id, redirect_uri:callback, resource:registry.resource,
          code_challenge:params.code_challenge, code_challenge_method:'S256', response_type:'code', scope:params.scope },
      });
      if (rpcError || !/^[\w-]{43}$/.test(data?.code ?? '')) throw Error('No se pudo autorizar el acceso. Revisa tus permisos y vuelve a iniciar la conexión.');
      finish({code:data.code});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo autorizar el acceso.');
    } finally {
      setOtp('');
      setBusy(false);
    }
  }

  return <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4 py-10 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
    <Card padding="lg" className="w-full max-w-lg space-y-5">
      <div className="flex items-center gap-2 text-sm font-bold tracking-wide text-blue-700 dark:text-blue-300">
        <Building2 size={21} /> RENDIX <ArrowRight size={16} /> ChatGPT
        <span className="ml-auto text-xs font-medium">{location.origin === stage ? 'Staging' : 'Producción'}</span>
      </div>
      {!valid ? <p role="alert">Solicitud de autorización no válida. Inicia la conexión desde ChatGPT.</p>
      : loading || checking ? <p>Cargando organizaciones…</p> : <>
        <div><h1 className="text-2xl font-semibold">Conectar ChatGPT con Rendix</h1>
          <p className="mt-2 break-all text-sm text-gray-500">{user?.email}</p></div>
        <label className="block text-sm font-medium">Organización
          <select value={org?.id ?? ''} disabled={busy} className={input} onChange={e => {setSelected(e.target.value);setError('');setFactors([]);setFactorId('');setOtp('');}}>
            <option value="">Selecciona una organización</option>
            {eligible.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        {!eligible.length && <p role="alert">Tu cuenta necesita permiso para conectar ChatGPT con esta organización.</p>}
        {org?.user_role === 'member' && <p className="text-sm text-gray-600 dark:text-gray-300">
          Para verificar tu identidad, configura primero un autenticador en{' '}
          <a className="underline" href="/#/settings/integrations" target="_blank" rel="noreferrer">Integraciones y API</a>.
        </p>}
        <fieldset disabled={busy} className="space-y-3">
          <legend className="mb-2 flex items-center gap-2 text-sm font-semibold"><Lock size={15}/>Permisos de solo lectura</legend>
          {available.map(key => <label key={key} className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 rounded text-orange-500" disabled={key === 'projects:read'}
              checked={allowed.includes(key)} onChange={e => setAllowed(e.target.checked ? [...allowed,key] : allowed.filter(k => k!==key))}/>
            <span>{scopeNames[key]}{key === 'projects:read' ? ' (obligatorio)' : ''}</span>
          </label>)}
        </fieldset>
        <p className="flex gap-2 rounded-lg bg-blue-50 p-3 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-100">
          <ShieldCheck size={18} className="shrink-0"/>
          ChatGPT podrá consultar los datos seleccionados durante 30 días. Sin descargas ni modificaciones. Puedes revocar el acceso en Configuración → Integraciones y API. Las respuestas ya compartidas permanecen en ChatGPT.
        </p>
        {factors.length > 1 && <label className="block text-sm">Autenticador
          <select className={input} disabled={busy} value={factorId} onChange={e => {setFactorId(e.target.value);setOtp('');setError('');}}>
            {factors.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>}
        {factorId && <label className="block text-sm">Código del autenticador<input className={input} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} disabled={busy} onChange={e=>setOtp(e.target.value.replace(/\D/g,''))}/></label>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => finish({error:'access_denied'})}>Cancelar</Button>
          <Button loading={busy} disabled={!org || (!!factorId && otp.length!==6)} onClick={approve}>Autorizar lectura</Button>
        </div>
      </>}
    </Card>
  </main>;
}

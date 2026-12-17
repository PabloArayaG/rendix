import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle, ArrowUpRight, Check, CircleSlash, Code2, Copy, Eye, EyeOff,
  KeyRound, Lock, Pencil, Plug, Plus, RefreshCw, X,
} from 'lucide-react';
import { ConnectionsPanel } from './ConnectionsPanel';
import { Button, Card } from '../ui';
import { manageCredentials, type Action, type Channel, type Credential, type Registry } from './credentials';

type Editor = { mode: 'create' } | { mode: 'rename' | 'revoke'; key: Credential } | { mode: 'issued'; token: string };
const channels = {
  api: { title: 'API REST', icon: Code2, path: '/api/v1', description: 'Aplicaciones y automatizaciones' },
  mcp: { title: 'MCP', icon: Plug, path: '/api/mcp', description: 'Clientes y asistentes de IA' },
};
const statuses = {
  active: ['Activa', 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'],
  expired: ['Vencida', 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300'],
  revoked: ['Revocada', 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'],
  disabled: ['Inactiva', 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'],
};
const titles = { create: 'Nueva credencial', rename: 'Cambiar nombre', revoke: 'Revocar credencial', issued: 'Credencial generada' };
const date = (s: string) => new Date(s).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' });
const field = 'mt-1.5 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm font-normal text-gray-900 focus:border-orange-500 focus:ring-orange-500 dark:border-gray-700 dark:bg-gray-950 dark:text-white';
const muted = 'text-gray-500 dark:text-gray-400';

function CopyControl({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'done' | 'failed' | null>(null);
  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => setState(null), 3000);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button type="button" aria-label={label} title={label}
      onClick={async () => {
        try { await navigator.clipboard.writeText(value); setState('done'); }
        catch { setState('failed'); }
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-md p-2 text-sm text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800">
      {state === 'done' ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
      <span aria-live="polite">{state === 'done' ? 'Copiado' : state === 'failed' ? 'Copia manual' : ''}</span>
    </button>
  );
}

export function IntegrationsPanel({ orgId, orgName }: { orgId: string; orgName: string }) {
  const [registry, setRegistry] = useState<Registry>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [label, setLabel] = useState('');
  const [channel, setChannel] = useState<Channel>('api');
  const [days, setDays] = useState(90);
  const [visible, setVisible] = useState(false);
  const [history, setHistory] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const sequence = useRef(0);

  const apply = useCallback(async (action: Action) => {
    const request = ++sequence.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { registry: next, token } = await manageCredentials(orgId, action);
      if (request !== sequence.current) return;
      setRegistry(next);
      if (action.p_action === 'create') {
        if (!token) throw new Error('No se recibió la clave. Revisa la lista antes de crear otra.');
        setEditor({ mode: 'issued', token });
        setHistory(false);
      } else if (action.p_action !== 'list') {
        setEditor(null);
        setMessage(action.p_action === 'rename' ? 'Nombre actualizado.' : 'Credencial revocada. Ya no permite consultas.');
      }
    } catch (err) {
      if (request !== sequence.current) return;
      if (action.p_action === 'list') setRegistry(undefined);
      setError(err instanceof Error ? err.message : 'No se pudo completar la operación.');
    } finally {
      if (request === sequence.current) setBusy(false);
    }
  }, [orgId]);

  useEffect(() => {
    const requests = sequence;
    void apply({ p_action: 'list' });
    return () => { requests.current++; };
  }, [apply]);

  useEffect(() => {
    const modal = dialog.current;
    if (editor && modal && !modal.open) modal.showModal();
    if (!editor && modal?.open) modal.close();
  }, [editor]);

  function open(next: Editor) {
    setError('');
    setMessage('');
    setLabel('key' in next ? next.key.label : '');
    setChannel('key' in next ? next.key.interface : 'api');
    setDays(90);
    setVisible(false);
    setEditor(next);
  }

  function close() {
    if (busy) return;
    setEditor(null);
    setVisible(false);
    if (error) void apply({ p_action: 'list' });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!editor || busy) return;
    switch (editor.mode) {
      case 'create': return void apply({ p_action: 'create', p_label: label.trim(), p_days: days, p_interface: channel });
      case 'rename': return void apply({ p_action: 'rename', p_id: editor.key.id, p_label: label.trim() });
      case 'revoke': return void apply({ p_action: 'revoke', p_id: editor.key.id });
      case 'issued': return close();
    }
  }

  const origin = registry?.environment === 'production' ? 'https://app.getrendix.com' : 'https://staging.getrendix.com';
  const rows = registry?.credentials ?? [];
  const inactive = rows.filter(c => c.status !== 'active');
  const filtered = history ? inactive : rows.filter(c => c.status === 'active');
  const warning = error && <p role="alert" className="flex items-center gap-2 text-sm text-red-700 dark:text-red-300"><AlertCircle className="shrink-0" size={17} />{error}</p>;

  return (
    <section aria-label="Integraciones y API" className="space-y-5 text-gray-900 dark:text-gray-100">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold">Integraciones y API</h2>
            {registry && <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-medium text-blue-800 dark:bg-blue-950 dark:text-blue-200">
              {registry.environment === 'staging' ? 'Staging' : 'Producción'}
            </span>}
          </div>
          <p className={`mt-1 break-words text-sm ${muted}`}>Acceso de solo lectura a los datos de <strong>{orgName}</strong>.</p>
        </div>
        <Button className="gap-2" disabled={!registry || busy} onClick={() => open({ mode: 'create' })}>
          <Plus size={17} /> Nueva credencial
        </Button>
      </div>

      <a href="#/settings/complementos" className="block rounded-xl bg-blue-50 p-4 text-sm text-blue-900 hover:underline dark:bg-blue-950 dark:text-blue-100">
        <strong>¿Quieres usar ChatGPT?</strong> Ve a Complementos y sigue los pasos. No necesitas crear una clave de API. →
      </a>

      {registry && <div className="grid gap-4 lg:grid-cols-2">
        {Object.entries(channels).map(([key, { title, icon: Icon, path, description }]) => (
          <Card key={key} padding="sm" className="min-w-0">
            <div className="flex items-center gap-3">
              <span className="rounded-lg bg-orange-50 p-2.5 text-orange-600 dark:bg-orange-950/60 dark:text-orange-400"><Icon size={20} /></span>
              <div>
                <h3 className="font-semibold">{title}</h3>
                <p className={`text-sm ${muted}`}>{description}</p>
              </div>
            </div>
            <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 pl-3 pr-1 dark:bg-gray-950">
              <code className="select-all break-all py-2 text-xs">{origin + path}</code>
              <CopyControl value={origin + path} label={`Copiar URL de ${title}`} />
            </div>
          </Card>
        ))}
      </div>}

      {registry && <ConnectionsPanel key={orgId} org={orgId} name={orgName} credentials={registry.credentials} />}

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-800">
          <h3 className="flex items-center gap-2 font-semibold"><KeyRound size={18} /> Credenciales</h3>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg bg-gray-100 p-1 dark:bg-gray-950">
              {['Activas', 'Historial'].map((name, index) => (
                <button key={name} aria-pressed={history === !!index} onClick={() => setHistory(!!index)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium ${history === !!index ? 'bg-white shadow-sm dark:bg-gray-800' : muted}`}>
                  {name} {index ? inactive.length : rows.length - inactive.length}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => void apply({ p_action: 'list' })} disabled={busy}
              aria-label="Actualizar credenciales" title="Actualizar" className="rounded-md p-2 hover:bg-gray-100 dark:hover:bg-gray-800">
              <RefreshCw size={15} className={busy && !editor ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
        {!editor && error && <div className="p-5">{warning}</div>}
        {message && <p role="status" className="px-5 pt-4 text-sm text-emerald-700 dark:text-emerald-400">{message}</p>}
        {!registry && busy && <p role="status" className={`p-6 text-sm ${muted}`}>Cargando credenciales…</p>}
        {registry && !filtered.length && <div className="px-5 py-10 text-center">
          <KeyRound className="mx-auto mb-3 text-gray-400" size={26} />
          <p className="font-medium">{history ? 'Sin credenciales anteriores' : 'Sin credenciales activas'}</p>
          <p className={`mt-1 text-sm ${muted}`}>{history ? 'Aquí verás las credenciales revocadas, inactivas o vencidas.' : 'Crea una credencial para conectar tu primera integración.'}</p>
        </div>}

        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {filtered.map(c => {
            const { title, icon: Icon } = channels[c.interface];
            const [status, color] = statuses[c.status];
            const editable = c.status === 'active' || c.status === 'disabled';
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-0 flex-1 basis-52">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all text-sm font-semibold">{c.label}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${color}`}>{status}</span>
                  </div>
                  <p className={`mt-1 flex items-center gap-1.5 text-xs ${muted}`}>
                    <Icon size={14} /> {title}
                    {c.suffix ? <code>••••{c.suffix}</code> : ' · Inicial'}
                  </p>
                </div>
                <div className={`min-w-40 text-xs leading-5 ${muted}`}>
                  {c.created_at && <p>Creada el {date(c.created_at)}</p>}
                  <p>{c.revoked_at ? `Revocada el ${date(c.revoked_at)}` : c.expires_at ?
                    `${c.status === 'expired' ? 'Venció' : 'Vence'} el ${date(c.expires_at)}` : 'Sin vencimiento'}</p>
                </div>
                {editable && <div className="flex gap-1">
                  <Button variant="ghost" size="sm" disabled={busy} aria-label={`Renombrar ${c.label} (${title})`}
                    title="Cambiar nombre" onClick={() => open({ mode: 'rename', key: c })}><Pencil size={15} /></Button>
                  <Button variant="ghost" size="sm" disabled={busy} className="gap-1.5 text-red-600 dark:text-red-400"
                    onClick={() => open({ mode: 'revoke', key: c })}><CircleSlash size={15} />Revocar</Button>
                </div>}
              </li>
            );
          })}
        </ul>
      </Card>

      {registry && <div className={`space-y-2 text-sm ${muted}`}>
        <p className="flex items-start gap-2">
          <Lock size={15} className="mt-0.5 shrink-0" />
          <span>Usa una clave por integración en el encabezado <code className="break-all">Authorization: Bearer &lt;clave&gt;</code>.</span>
        </p>
        {registry.environment === 'staging' && <p>En staging, Vercel también puede solicitar acceso a la vista previa.</p>}
        <a className="inline-flex items-center gap-1 font-medium text-orange-700 hover:underline dark:text-orange-400"
          href={origin + '/api/v1/openapi'} target="_blank" rel="noreferrer">Especificación OpenAPI <ArrowUpRight size={15} /></a>
      </div>}

      <dialog ref={dialog} aria-labelledby="credential-title" onCancel={e => { e.preventDefault(); close(); }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-0 text-gray-900 shadow-xl backdrop:bg-gray-950/50 dark:bg-gray-900 dark:text-gray-100">
        {editor && <form onSubmit={submit} className="space-y-5 p-6">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 id="credential-title" className="text-lg font-semibold">{titles[editor.mode]}</h3>
              <p className={`mt-1 break-words text-sm ${muted}`}>{orgName} · Solo lectura</p>
            </div>
            <button type="button" disabled={busy} aria-label="Cerrar" className="rounded p-1" onClick={close}><X size={20} /></button>
          </div>
          {editor.mode === 'create' && <fieldset>
            <legend className="mb-2 text-sm font-medium">Tipo de acceso</legend>
            <div className="grid grid-cols-2 gap-2">
              {(['api', 'mcp'] as const).map(key => {
                const { title, icon: Icon } = channels[key];
                return <button key={key} type="button" aria-pressed={channel === key} disabled={busy}
                  onClick={() => setChannel(key)}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-2 py-3 text-sm font-medium ${channel === key
                    ? 'border-orange-500 bg-orange-50 text-orange-800 dark:bg-orange-950 dark:text-orange-300'
                    : 'border-gray-300 dark:border-gray-700'}`}>
                  <Icon size={17} />{title}
                </button>;
              })}
            </div>
          </fieldset>}
          {(editor.mode === 'create' || editor.mode === 'rename') &&
            <label className="block text-sm font-medium">Nombre de la credencial
              <input value={label} required maxLength={64} autoComplete="off" disabled={busy} className={field}
                placeholder="Ej. Informe mensual" onChange={event => setLabel(event.target.value)} />
            </label>}
          {editor.mode === 'create' && <label className="block text-sm font-medium">Vigencia
            <select value={days} disabled={busy} onChange={event => setDays(Number(event.target.value))} className={field}>
              {[30, 90, 180, 365, 0].map(n => <option key={n} value={n}>{n ? `${n} días` : 'Sin vencimiento'}</option>)}
            </select>
          </label>}
          {editor.mode === 'revoke' && <p className="break-words text-sm leading-relaxed">
            Las aplicaciones que usen <strong>{editor.key.label}</strong> ({channels[channel].title}
            {editor.key.suffix && ` ••••${editor.key.suffix}`}) perderán el acceso de inmediato. Esta acción es irreversible.
          </p>}
          {editor.mode === 'issued' && <>
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
              Guarda la clave de {channels[channel].title} en un lugar seguro. Solo podrás verla esta vez.
            </p>
            <div className="flex items-center rounded-lg border border-gray-300 px-1 dark:border-gray-700">
              <input aria-label="Clave generada" value={editor.token} type={visible ? 'text' : 'password'}
                readOnly autoComplete="off" className="min-w-0 flex-1 bg-transparent p-2 font-mono text-sm" onFocus={e => e.target.select()} />
              <button type="button" className="p-2" aria-label={visible ? 'Ocultar clave' : 'Mostrar clave'} onClick={() => setVisible(!visible)}>
                {visible ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
              <CopyControl value={editor.token} label="Copiar clave" />
            </div>
          </>}
          {warning}
          <div className="flex flex-wrap justify-end gap-2">
            {editor.mode !== 'issued' && <Button variant="secondary" type="button" disabled={busy} onClick={close}>Cancelar</Button>}
            <Button type="submit" loading={busy} variant={editor.mode === 'revoke' ? 'danger' : 'primary'}
              disabled={(editor.mode === 'create' || editor.mode === 'rename') && !label.trim()}>
              {{ create: 'Generar credencial', rename: 'Guardar nombre', revoke: 'Revocar credencial', issued: 'Listo' }[editor.mode]}
            </Button>
          </div>
        </form>}
      </dialog>
    </section>
  );
}

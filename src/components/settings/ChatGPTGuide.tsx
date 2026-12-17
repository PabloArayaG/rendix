import { useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { Button } from '../ui';
import type { Registry } from './connections';

function CopyField({ value, label }: { value: string; label: string }) {
  const [result, setResult] = useState<'idle' | 'copied' | 'manual'>('idle');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult('copied');
    } catch {
      setResult('manual');
    }
  }
  return <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 p-3 dark:border-gray-700 dark:bg-gray-950">
    <span className="min-w-0 flex-1 basis-56 select-all break-words [overflow-wrap:anywhere]">{value}</span>
    <Button size="sm" variant="secondary" className="gap-2" onClick={() => void copy()}>
      {result === 'copied' ? <Check size={15}/> : <Copy size={15}/>}
      <span aria-live="polite">{result === 'copied' ? 'Copiado' : label}</span>
    </Button>
    {result === 'manual' && <p role="status" className="w-full">Selecciona el texto y cópialo manualmente.</p>}
  </div>;
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return <li className="flex gap-3 py-5">
    <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-100 font-bold text-blue-800 dark:bg-blue-900 dark:text-blue-100">{number}</span>
    <div className="min-w-0 flex-1 space-y-3">
      <h3 className="text-base font-semibold leading-7">{title}</h3>
      {children}
    </div>
  </li>;
}

type GuideProps = {
  name: string;
  registry: Pick<Registry, 'environment' | 'resource' | 'needs_mfa'>;
  children: ReactNode;
};

export function ChatGPTGuide({ name, registry, children }: GuideProps) {
  const production = registry.environment === 'production';
  const plugin = production ? 'Rendix' : 'Rendix Staging';
  const question = 'Usa ' + plugin + '. Confirma la organización y el entorno. ¿Cuántos proyectos están en proceso? Revisa todas las páginas.';
  return <ol className="divide-y divide-gray-200 text-sm leading-6 dark:divide-gray-800">
    <Step number={1} title="Verifica tu cuenta de Rendix">
      {registry.needs_mfa
        ? <p>Si es tu primera vez, pulsa <strong>Configurar autenticador</strong> y escanea el QR con Google Authenticator o Microsoft Authenticator. Escribe el código de seis dígitos solo en Rendix y pulsa <strong>Verificar</strong>.</p>
        : <p>Tu cuenta está verificada. Puedes continuar al paso 2.</p>}
      {children}
    </Step>
    <Step number={2} title="Añade el complemento en ChatGPT">
      <p>Abre ChatGPT en el navegador con tu cuenta. Si ya ves el complemento <strong>{plugin}</strong> de tu organización, pulsa <strong>Conectar</strong> y sigue al paso 3.</p>
      <p>Si no aparece, elige <strong>+ → Añadir servidor MCP personalizado</strong>. Escribe <strong>{plugin}</strong> como nombre, pega esta URL en Conexión y elige <strong>OAuth</strong>.</p>
      <CopyField key={registry.resource} value={registry.resource} label="Copiar URL" />
      <p>Revisa el aviso de ChatGPT. Si estás de acuerdo, marca la casilla, pulsa <strong>Crear como complemento</strong> y elige <strong>Conectar</strong> si aparece.</p>
      <a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer"
        className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700">
        Abrir complementos de ChatGPT <ExternalLink className="shrink-0" size={16}/>
      </a>
      <details className="text-gray-600 dark:text-gray-300">
        <summary className="cursor-pointer font-medium">¿No aparece la opción para añadirlo?</summary>
        <p className="mt-2">Comprueba que estés en el espacio de trabajo correcto. Si tu cuenta no permite añadir servidores MCP, el administrador de ChatGPT puede habilitar o publicar el complemento. Consulta la <a className="underline" href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt" target="_blank" rel="noreferrer">ayuda de OpenAI</a>.</p>
      </details>
    </Step>
    <Step number={3} title="Autoriza la lectura en Rendix">
      <p>Cuando se abra Rendix, inicia sesión con tu cuenta y elige <strong>{name}</strong>. Proyectos es obligatorio. Marca Gastos o Documentos solo si los necesitas. Pulsa <strong>Autorizar lectura</strong> y confirma con tu autenticador si se solicita.</p>
      <p>El permiso dura 30 días. Puedes revocarlo aquí cuando quieras. Las respuestas anteriores se conservan en ChatGPT.</p>
    </Step>
    <Step number={4} title="Prueba la conexión">
      <p>Abre un chat nuevo, selecciona <strong>{plugin}</strong> en las herramientas y envía esta pregunta.</p>
      <CopyField value={question} label="Copiar pregunta" />
      <p>Comprueba que la respuesta corresponda a <strong>{name}</strong> en <strong>{production ? 'producción' : 'staging'}</strong> y compara el total con <a className="font-semibold text-blue-700 underline dark:text-blue-300" href="#/projects">Proyectos → En Proceso</a>.</p>
    </Step>
  </ol>;
}

import { supabase } from '../../lib/supabase';

export const scopeNames = {
  'projects:read': 'Proyectos, clientes, ventas, costos y márgenes',
  'expenses:read': 'Gastos, categorías, proveedores y estado de pago',
  'documents:read': 'Números y disponibilidad de OC, HES, facturas y comprobantes',
};
export type Scope = keyof typeof scopeNames;
export const allScopes = Object.keys(scopeNames) as Scope[];
export interface Connection {
  id: string;
  account: string;
  created_at: string;
  used_at: string | null;
  expires_at: string;
  scopes: Scope[];
  status: 'active' | 'expired' | 'disabled' | 'revoked';
}
export interface Registry {
  delegated?: boolean;
  oauth_enabled: boolean;
  connections: Connection[];
  credentials: { id: string; scopes: Scope[] }[];
  paused: boolean;
  needs_mfa: boolean;
  resource: string;
  environment: 'staging' | 'production';
  alerts: number;
  activity: {
    id: number;
    account: string | null;
    channel: string;
    operation: string;
    connection_id: string | null;
    outcome: string;
    happened_at: string;
  }[];
}
export type Command = 'list' | 'revoke' | 'pause' | 'resume' | 'permissions';
export async function connections(org: string, action: Command = 'list', id?: string, scopes?: Scope[]): Promise<Registry> {
  const {data,error}=await supabase.rpc('rendix_connections_v1',{p_org:org,p_action:action,p_target:id,p_scopes:scopes});
  if(error || !Array.isArray(data?.connections)) {
    if(error?.message==='mfa_required') throw Error('Verifica tu segundo factor antes de continuar.');
    throw Error('No se pudo confirmar el estado de las conexiones. Actualiza la vista antes de continuar.');
  }
  return data;
}
export type Authenticator = {id: string; label: string};
export async function authenticators(): Promise<Authenticator[]> {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw Error('No se pudieron consultar los autenticadores. Vuelve a iniciar sesión.');
  return data.totp.filter(f => f.status === 'verified').map(f => ({
    id: f.id, label: (f.friendly_name || 'Autenticador') + ' · ' + f.id.slice(0, 6),
  }));
}

export async function verifyFactor(code: string, factorId: string) {
  if (!factorId || !/^\d{6}$/.test(code)) throw Error('Selecciona tu autenticador e ingresa los seis dígitos.');
  const { error } = await supabase.auth.mfa.challengeAndVerify({factorId, code});
  if (error) throw Error('El código no se pudo validar. Revisa el autenticador seleccionado e intenta con un código nuevo.');
}

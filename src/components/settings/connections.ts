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
export async function verifyFactor(code: string) {
  const { data } = await supabase.auth.mfa.listFactors();
  const factor = data?.totp[0];
  if (!factor) throw Error('Primero configura un autenticador en Integraciones y API.');
  const { error } = await supabase.auth.mfa.challengeAndVerify({factorId:factor.id,code});
  if (error) throw Error('El código no se pudo validar. Revisa el autenticador.');
}

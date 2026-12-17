import { supabase } from '../../lib/supabase';

export type Channel = 'api' | 'mcp';
export interface Credential {
  id: string;
  label: string;
  interface: Channel;
  suffix: string | null;
  created_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  status: 'active' | 'revoked' | 'expired' | 'disabled';
  legacy: boolean;
}
export interface Registry {
  environment: 'staging' | 'production';
  credentials: Credential[];
}
export type Action =
  | { p_action: 'list' }
  | { p_action: 'create'; p_label: string; p_interface: Channel; p_days: number }
  | { p_action: 'rename'; p_id: string; p_label: string }
  | { p_action: 'revoke'; p_id: string };

export async function manageCredentials(orgId: string, action: Action) {
  const { data, error } = await supabase.rpc('rendix_credentials_v1', { p_org: orgId, ...action });
  if (error) {
    if (error.message === 'mfa_required') throw new Error('Verifica el segundo factor en Aplicaciones conectadas antes de crear una clave.');
    if (error.code === '42501') throw new Error('Tu cuenta no puede administrar estas credenciales.');
    if (error.code === '22023') throw new Error('Revisa el nombre, el tipo y la vigencia de la credencial.');
    if (error.code === 'P0002') throw new Error('La credencial ya no está disponible. Actualiza la lista.');
    throw new Error('No se pudo confirmar la operación. Actualiza la lista antes de volver a intentarlo.');
  }
  if (!data || !Array.isArray(data.credentials) || !['staging', 'production'].includes(data.environment)) {
    throw new Error('No se pudo verificar el entorno de la organización.');
  }
  // Never retain the token in the list or a global cache.
  const registry: Registry = { environment: data.environment, credentials: data.credentials };
  return { registry, token: action.p_action === 'create' ? data.token as string : null };
}

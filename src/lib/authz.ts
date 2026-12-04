// ============================================================
// Autorización por rol para rutas API (defensa en profundidad)
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import {
  getSessionFromRequest,
  refreshSession,
  SESSION_COOKIE,
  sessionCookieOptions,
  Rol,
  SessionPayload,
} from '@/lib/session';

export type AuthResult =
  | { ok: true; session: SessionPayload }
  | { ok: false; response: NextResponse };

/**
 * Verifica que exista una sesión válida y, opcionalmente, que el rol
 * esté dentro de los permitidos. Siempre falla cerrado.
 */
export async function authorize(request: NextRequest, roles?: Rol[]): Promise<AuthResult> {
  const session = await getSessionFromRequest(request);

  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }),
    };
  }

  if (roles && roles.length > 0 && !roles.includes(session.rol)) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Acceso denegado' }, { status: 403 }),
    };
  }

  return { ok: true, session };
}

/**
 * Reemite la cookie con la actividad actualizada (idle timeout de 15 min)
 * sin extender la vigencia absoluta de 60 min.
 */
export async function conSesionRefrescada(
  respuesta: NextResponse,
  session: SessionPayload
): Promise<NextResponse> {
  const token = await refreshSession(session);
  respuesta.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return respuesta;
}

export const ROLES_STAFF: Rol[] = ['encargado_administrativo', 'administrador'];

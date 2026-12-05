// ============================================================
// Sesión: JWT HS256 estándar (RFC 7519) con jose — Edge + Node
// ------------------------------------------------------------
// Formato: header.payload.signature (3 partes), cabecera
// { alg: 'HS256', typ: 'JWT' }. Firma HMAC-SHA256 sobre
// `${header}.${payload}` con SESSION_SECRET (>= 32 caracteres).
// Un cambio en cualquier parte del token rompe la verificación.
// ============================================================

import { SignJWT, jwtVerify } from 'jose';
import { randomUUID } from 'crypto';
import type { NextRequest } from 'next/server';

export type Rol = 'alumno' | 'docente' | 'encargado_administrativo' | 'administrador';

const ROLES_VALIDOS: Rol[] = ['alumno', 'docente', 'encargado_administrativo', 'administrador'];

export interface SessionPayload {
  rut: string;
  rol: Rol;
  iat: number;
  exp: number;
  jti: string;
  /** Última actividad (epoch segundos). Se actualiza en cada petición válida. */
  act: number;
}

export const SESSION_COOKIE = 'institucion_session';
/** Vigencia absoluta del token: 60 minutos desde el login. */
export const SESSION_TTL_SECONDS = 60 * 60; // 60 min
/** Inactividad: sin petición en 15 min se cierra la sesión. */
export const SESSION_IDLE_SECONDS = 15 * 60;
export const LEGACY_SESSION_COOKIES = [
  'inacap_session_rol',
  'inacap_session_rut',
  'inacap_session',
];

const JWT_ALG = 'HS256' as const;
const JWT_ISSUER = 'sistema-reservas-inacap';
const JWT_AUDIENCE = 'institucion-app';

function getSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('SESSION_SECRET no configurado o con menos de 32 caracteres.');
  }
  return new TextEncoder().encode(secret);
}

/** Emite un JWT HS256 firmado con el RUT y el rol del usuario. */
export async function signSession(input: { rut: string; rol: Rol }): Promise<string> {
  const ahora = Math.floor(Date.now() / 1000);

  return new SignJWT({ rut: input.rut, rol: input.rol, jti: randomUUID(), act: ahora })
    .setProtectedHeader({ alg: JWT_ALG, typ: 'JWT' })
    .setIssuedAt(ahora)
    .setExpirationTime(ahora + SESSION_TTL_SECONDS)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .sign(getSecretKey());
}

/**
 * Verifica cabecera (alg HS256), firma, issuer, audience, expiración y
 * coherencia de fechas. Devuelve null ante cualquier anomalía.
 */
export async function verifySession(token: string | null | undefined): Promise<SessionPayload | null> {
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getSecretKey(), {
      algorithms: [JWT_ALG],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (
      typeof payload.rut !== 'string' ||
      typeof payload.rol !== 'string' ||
      !ROLES_VALIDOS.includes(payload.rol as Rol) ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number' ||
      typeof payload.jti !== 'string' ||
      typeof payload.act !== 'number'
    ) {
      return null;
    }

    const ahora = Math.floor(Date.now() / 1000);
    // jwtVerify ya rechaza exp <= ahora; estas comprobaciones cubren tokens
    // con fechas incoherentes, emitidos en el futuro o inactivos > 15 min.
    if (
      payload.exp <= payload.iat ||
      payload.iat > ahora + 60 ||
      payload.act > ahora + 60 ||
      ahora - payload.act > SESSION_IDLE_SECONDS
    ) {
      return null;
    }

    return {
      rut: payload.rut,
      rol: payload.rol as Rol,
      iat: payload.iat,
      exp: payload.exp,
      jti: payload.jti,
      act: payload.act,
    };
  } catch {
    return null;
  }
}

export function getSessionCookie(request: NextRequest): string | undefined {
  return request.cookies.get(SESSION_COOKIE)?.value;
}

/**
 * Reemite el JWT con la actividad actualizada. Conserva jti, iat y exp
 * originales: la ventana absoluta de 60 min no se extiende, sólo se
 * refresca el sello de última actividad para el idle timeout.
 */
export async function refreshSession(payload: SessionPayload): Promise<string> {
  const ahora = Math.floor(Date.now() / 1000);
  return new SignJWT({
    rut: payload.rut,
    rol: payload.rol,
    jti: payload.jti,
    act: ahora,
  })
    .setProtectedHeader({ alg: JWT_ALG, typ: 'JWT' })
    .setIssuedAt(payload.iat)
    .setExpirationTime(payload.exp)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .sign(getSecretKey());
}

/** Registra el jti del token como revocado (logout real, FA1-015). */
export async function revocarSesion(token: string | null | undefined): Promise<void> {
  const payload = await verifySession(token);
  if (!payload) return;
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.NEXT_PUBLIC_SUPABASE_RESERVAS_URL;
  const key = process.env.SUPABASE_RESERVAS_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  await supabase.from('sesiones_revocadas').upsert(
    { jti: payload.jti, usuario_rut: payload.rut },
    { onConflict: 'jti', ignoreDuplicates: true }
  );
}

/** Verifica la sesión y que su jti no haya sido revocado en BD. */
export async function getSessionFromRequest(request: NextRequest): Promise<SessionPayload | null> {
  const payload = await verifySession(getSessionCookie(request));
  if (!payload) return null;

  try {
    const { createClient } = await import('@supabase/supabase-js');
    const url = process.env.NEXT_PUBLIC_SUPABASE_RESERVAS_URL;
    const key = process.env.SUPABASE_RESERVAS_SERVICE_ROLE_KEY;
    if (url && key) {
      const supabase = createClient(url, key, { auth: { persistSession: false } });
      const { data } = await supabase
        .from('sesiones_revocadas')
        .select('jti')
        .eq('jti', payload.jti)
        .maybeSingle();
      if (data) return null;
    }
  } catch (err) {
    console.warn('[sesión] No se pudo verificar revocación; se permite la sesión firmada:', err);
  }
  return payload;
}

/** Determina si la petición llegó por HTTPS (directa o detrás de un proxy). */
export function peticionEsHttps(request: NextRequest): boolean {
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto) return proto === 'https';
  return request.nextUrl.protocol === 'https:';
}

/** Opciones de cookie seguras para el token JWT de sesión. */
export function sessionCookieOptions(secure: boolean = process.env.NODE_ENV === 'production') {
  return {
    httpOnly: true,
    secure,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  };
}

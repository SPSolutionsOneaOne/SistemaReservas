import { NextResponse } from 'next/server';

// Debe evaluarse en cada petición: el estado del correo depende del entorno
// con el que se inició el proceso, no del entorno de build.
export const dynamic = 'force-dynamic';

/**
 * Estado operativo mínimo, sin datos sensibles.
 * `correo.configurado` permite al arnés de pruebas abortar antes de crear
 * reservas cuando el proveedor de correo está activo (evita envíos reales
 * a las direcciones ficticias de la suite).
 */
function correoConfigurado(): boolean {
  if (process.env.CORREO_DESHABILITADO === '1') return false;
  const brevo = Boolean(process.env.BREVO_API_KEY?.trim() && process.env.BREVO_SENDER_EMAIL?.trim());
  const smtp = Boolean(
    process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()
  );
  const resend = Boolean(process.env.RESEND_API_TOKEN?.trim());
  return brevo || smtp || resend;
}

export async function GET() {
  return NextResponse.json(
    { ok: true, correo: { configurado: correoConfigurado() } },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

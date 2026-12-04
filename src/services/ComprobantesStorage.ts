// ============================================================
// Repositorio de comprobantes .ics en Supabase Storage (no estructurado)
// RF-PER-08: persistencia y recuperación del evento de reserva.
// ============================================================

import { getSupabaseReservasAdmin } from '@/lib/supabaseReservasAdmin';

export const BUCKET_COMPROBANTES = 'comprobantes';

/** Nombre determinista: un .ics por reserva, sobreescribible de forma idempotente. */
export function rutaComprobante(codigoReserva: string): string {
  return `${codigoReserva}/reserva-${codigoReserva}.ics`;
}

/** Sube el .ics al bucket privado. No rompe la creación de la reserva si falla. */
export async function guardarComprobante(codigoReserva: string, ics: string): Promise<boolean> {
  try {
    const supabase = getSupabaseReservasAdmin();
    const { error } = await supabase.storage
      .from(BUCKET_COMPROBANTES)
      .upload(rutaComprobante(codigoReserva), ics, {
        contentType: 'text/calendar',
        upsert: true,
        cacheControl: '3600',
      });
    if (error) throw error;
    return true;
  } catch (err) {
    console.warn('[Storage] No se pudo guardar el comprobante:', err);
    return false;
  }
}

/** Devuelve una URL firmada de 10 minutos para recuperar el comprobante. */
export async function urlComprobante(codigoReserva: string): Promise<string | null> {
  try {
    const supabase = getSupabaseReservasAdmin();
    const { data, error } = await supabase.storage
      .from(BUCKET_COMPROBANTES)
      .createSignedUrl(rutaComprobante(codigoReserva), 600);
    if (error) throw error;
    return data?.signedUrl || null;
  } catch (err) {
    console.warn('[Storage] No se pudo firmar el comprobante:', err);
    return null;
  }
}

// ============================================================
// NotificadorEmailObserver — despacho real de correo
// RF-PER-08: confirmación por correo con adjunto .ics
// Prioridad: Brevo > SMTP_* (Gmail) > RESEND_API_TOKEN > pendiente
// Nunca finge un envío: cada intento se registra en DB-Reservas.
// ============================================================

import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { getSupabaseReservasAdmin } from '@/lib/supabaseReservasAdmin';
import { BLOQUES_HORARIOS } from '@/types/database';
import { GeneradorICS, EventoReservaPayload, ReservaObserver } from './GeneradorICS';
import { enviarConfirmacionReserva } from './emailService';

type EstadoNotificacion = 'pendiente' | 'enviado' | 'fallido';
type Proveedor = 'brevo' | 'smtp' | 'resend' | 'ninguno';

let transporterCache: Transporter | null = null;

interface ConfiguracionBrevo {
  apiKey: string;
  senderEmail: string;
  senderName: string;
}

function configuracionBrevo(): ConfiguracionBrevo | null {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
  if (!apiKey || !senderEmail) return null;
  return {
    apiKey,
    senderEmail,
    senderName: process.env.BREVO_SENDER_NAME?.trim() || 'Sistema de Reservas',
  };
}

function configuracionSmtp(): { host: string; port: number; user: string; pass: string; from: string } | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!host || !user || !pass) return null;
  return {
    host,
    port: Number(process.env.SMTP_PORT || 465),
    user,
    pass,
    from: process.env.SMTP_FROM || user,
  };
}

function transporter(): Transporter {
  if (!transporterCache) {
    const cfg = configuracionSmtp()!;
    transporterCache = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.port === 465,       // Gmail 465 → TLS directo; 587 → STARTTLS
      auth: { user: cfg.user, pass: cfg.pass },
    });
  }
  return transporterCache;
}

function clienteResend(): Resend | null {
  const token = process.env.RESEND_API_TOKEN?.trim();
  return token ? new Resend(token) : null;
}

function proveedorActivo(): Proveedor {
  // Interruptor de seguridad para la suite de pruebas: nunca envía correo.
  if (process.env.CORREO_DESHABILITADO === '1') return 'ninguno';
  if (configuracionBrevo()) return 'brevo';
  if (configuracionSmtp()) return 'smtp';
  if (clienteResend()) return 'resend';
  return 'ninguno';
}

async function registrar(
  payload: EventoReservaPayload,
  destinatario: string,
  asunto: string,
  estado: EstadoNotificacion,
  proveedor: Proveedor,
  error?: string
) {
  const supabase = getSupabaseReservasAdmin();
  const { error: err } = await supabase.from('notificaciones_correo').insert({
    id_reserva: payload.reserva.id_reserva,
    codigo_reserva: payload.reserva.codigo_reserva,
    destinatario,
    asunto,
    estado,
    proveedor,
    error_mensaje: error ?? null,
  });
  if (err) console.error('[NotificacionCorreo] No se pudo registrar evidencia:', err.message);
}

export class NotificadorEmailObserver implements ReservaObserver {
  async actualizar(payload: EventoReservaPayload): Promise<void> {
    const destinatarios = [payload.correoTitular, ...payload.correosAsistentes].filter(Boolean);
    const ics = GeneradorICS.generarContenidoICS(payload);
    const bloque = BLOQUES_HORARIOS[payload.reserva.bloque_horario];
    const hora = bloque
      ? `${bloque.inicio} - ${bloque.fin}`
      : `Bloque ${payload.reserva.bloque_horario}`;
    const sala = `${payload.sala.nombre_descriptivo} (${payload.sala.id_sala})`;
    const asunto = `Confirmación de reserva - ${payload.sala.nombre_descriptivo}`;

    const texto = `Estimado/a ${payload.nombreTitular}:\n\nSu reserva ha sido confirmada.\n\n` +
      `Sala: ${sala}\n` +
      `Fecha: ${payload.reserva.fecha}\n` +
      `Horario: ${hora}\n` +
      `Código: ${payload.reserva.codigo_reserva}\n\n` +
      `Adjunto encontrará el evento .ics para agregarlo a su calendario (recordatorio 15 min antes).\n` +
      `Recuerde realizar el check-in con QR dentro de los 10 minutos posteriores al inicio del bloque.\n`;

    const proveedor = proveedorActivo();

    if (proveedor === 'ninguno') {
      const motivo = 'Sin BREVO_API_KEY/BREVO_SENDER_EMAIL, SMTP_HOST/SMTP_PASS ni RESEND_API_TOKEN';
      for (const destinatario of destinatarios) {
        await registrar(payload, destinatario, asunto, 'pendiente', 'ninguno', motivo);
      }
      console.warn('[NotificacionCorreo] Sin proveedor configurado: envío pendiente registrado en BD');
      return;
    }

    await Promise.all(destinatarios.map(async (destinatario) => {
      try {
        if (proveedor === 'brevo') {
          const resultado = await enviarConfirmacionReserva({
            destinatario,
            nombreUsuario: payload.nombreTitular,
            sala,
            fecha: payload.reserva.fecha,
            hora,
            codigoReserva: payload.reserva.codigo_reserva,
            ics,
          });
          if (!resultado.ok) throw new Error(resultado.error || 'Brevo no confirmó el envío');
        } else if (proveedor === 'smtp') {
          const cfg = configuracionSmtp()!;
          await transporter().sendMail({
            from: cfg.from,
            to: destinatario,
            subject: asunto,
            text: texto,
            attachments: [{ filename: `reserva-${payload.reserva.codigo_reserva}.ics`, content: ics }],
          });
        } else {
          const resend = clienteResend()!;
          const { error } = await resend.emails.send({
            from: process.env.RESEND_FROM || 'Reserva de Salas <onboarding@resend.dev>',
            to: [destinatario],
            subject: asunto,
            text: texto,
            attachments: [{ filename: `reserva-${payload.reserva.codigo_reserva}.ics`, content: ics }],
          });
          if (error) throw new Error(error.message);
        }
        await registrar(payload, destinatario, asunto, 'enviado', proveedor);
      } catch (err) {
        const mensaje = err instanceof Error ? err.message : String(err);
        await registrar(payload, destinatario, asunto, 'fallido', proveedor, mensaje.slice(0, 500));
        console.error('[NotificacionCorreo] Fallo al enviar a', destinatario, ':', mensaje);
      }
    }));
  }
}

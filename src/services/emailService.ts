// ============================================================
// Servicio de correo transaccional con Brevo (API REST v3)
// ------------------------------------------------------------
// - Credenciales SOLO desde variables de entorno.
// - Si falta configuración o Brevo falla, devuelve { ok:false }
//   sin lanzar excepciones al flujo principal de reservas.
// - Pensado para ejecutarse en segundo plano desde el Observer.
// ============================================================

export const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

export interface DatosConfirmacionReserva {
  destinatario: string;
  nombreUsuario: string;
  sala: string;
  fecha: string;
  hora: string;
  codigoReserva?: string;
  ics?: string;
}

export interface ResultadoEnvioCorreo {
  ok: boolean;
  error?: string;
}

function escaparHtml(valor: string): string {
  return valor.replace(/[&<>"']/g, (caracter) => {
    switch (caracter) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return caracter;
    }
  });
}

/**
 * URL pública del logo para los correos.
 * Brevo no soporta imágenes incrustadas (CID), por lo que se usa una URL
 * absoluta. Se puede sobrescribir con EMAIL_LOGO_URL.
 */
function urlLogoCorreo(): string {
  const explicita = process.env.EMAIL_LOGO_URL?.trim();
  if (explicita) return explicita;

  const hostVercel =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  if (hostVercel) {
    const host = hostVercel.replace(/^https?:\/\//, '').replace(/\/$/, '');
    return `https://${host}/logo-cabecera.png`;
  }

  return 'https://sistema-reservas-lac.vercel.app/logo-cabecera.png';
}

function construirHtml(datos: DatosConfirmacionReserva): string {
  const nombre = escaparHtml(datos.nombreUsuario);
  const sala = escaparHtml(datos.sala);
  const fecha = escaparHtml(datos.fecha);
  const hora = escaparHtml(datos.hora);
  const codigo = datos.codigoReserva ? escaparHtml(datos.codigoReserva) : '';
  const logo = escaparHtml(urlLogoCorreo());

  return `<!DOCTYPE html>
<html lang="es">
  <body style="margin:0; padding:24px; background:#f4f6f8; font-family:Arial,Helvetica,sans-serif; color:#333; line-height:1.6;">
    <div style="max-width:600px; margin:0 auto; padding:24px; background:#ffffff; border:1px solid #e0e0e0; border-radius:8px;">
      <div style="text-align:center; margin-bottom:20px;">
        <img src="${logo}" alt="ÁGORA — Reserva de Espacios" width="220" style="display:inline-block; width:220px; max-width:100%; height:auto; border:0; outline:none; text-decoration:none;" />
      </div>
      <h2 style="margin-top:0; color:#2c3e50;">¡Reserva confirmada!</h2>
      <p>Hola <strong>${nombre}</strong>,</p>
      <p>Tu reserva se ha registrado correctamente con los siguientes detalles:</p>
      <ul style="background-color:#f9f9f9; padding:16px 16px 16px 32px; border-radius:6px;">
        <li><strong>Sala / Recurso:</strong> ${sala}</li>
        <li><strong>Fecha:</strong> ${fecha}</li>
        <li><strong>Horario:</strong> ${hora}</li>
        ${codigo ? `<li><strong>Código de reserva:</strong> ${codigo}</li>` : ''}
      </ul>
      <p>Por favor, preséntate a tiempo y realiza el check-in con el código QR de la sala.</p>
      <hr style="border:none; border-top:1px solid #eee; margin:20px 0;">
      <p style="font-size:12px; color:#888;">Este es un mensaje automático, por favor no responder.</p>
    </div>
  </body>
</html>`;
}

/**
 * Envía la confirmación de reserva usando Brevo.
 * No lanza excepciones: cualquier fallo se devuelve en `error`.
 */
export async function enviarConfirmacionReserva(
  datos: DatosConfirmacionReserva
): Promise<ResultadoEnvioCorreo> {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
  const senderName = process.env.BREVO_SENDER_NAME?.trim() || 'Sistema de Reservas';

  if (!apiKey || !senderEmail) {
    return {
      ok: false,
      error: 'Faltan BREVO_API_KEY o BREVO_SENDER_EMAIL; correo no enviado.',
    };
  }

  const payload: Record<string, unknown> = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: datos.destinatario, name: datos.nombreUsuario }],
    subject: `Confirmación de reserva - ${datos.sala}`,
    htmlContent: construirHtml(datos),
    textContent: [
      `Hola ${datos.nombreUsuario},`,
      '',
      'Tu reserva se ha registrado correctamente:',
      `Sala / Recurso: ${datos.sala}`,
      `Fecha: ${datos.fecha}`,
      `Horario: ${datos.hora}`,
      ...(datos.codigoReserva ? [`Código de reserva: ${datos.codigoReserva}`] : []),
      '',
      'Por favor, preséntate a tiempo y realiza el check-in con el código QR de la sala.',
      '',
      'Este es un mensaje automático, por favor no responder.',
    ].join('\n'),
  };

  if (datos.ics) {
    payload.attachment = [
      {
        name: `reserva-${datos.codigoReserva || 'confirmada'}.ics`,
        content: Buffer.from(datos.ics, 'utf8').toString('base64'),
      },
    ];
  }

  try {
    const respuesta = await fetch(BREVO_API_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (!respuesta.ok) {
      const detalle = await respuesta.text().catch(() => '');
      return {
        ok: false,
        error: `Brevo HTTP ${respuesta.status}: ${detalle.slice(0, 500)}`,
      };
    }

    return { ok: true };
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Error de conexión con Brevo: ${mensaje.slice(0, 500)}` };
  }
}

// ============================================================
// Patrón Observer: gestor de notificaciones de reserva
// Compone el generador .ics, el almacenamiento y el correo (Brevo).
// El despacho se encola en segundo plano para no bloquear el 201.
// ============================================================

import { NotificadorEmailObserver } from './NotificadorEmailObserver';
import { GeneradorICS, EventoReservaPayload, ReservaObserver, ReservaSubject } from './GeneradorICS';
import { guardarComprobante } from './ComprobantesStorage';

export { GeneradorICS } from './GeneradorICS';
export type { EventoReservaPayload, ReservaObserver, ReservaSubject } from './GeneradorICS';
export { NotificadorEmailObserver } from './NotificadorEmailObserver';

/** Observer Concreto 1: genera y registra el archivo .ics */
export class NotificadorICSObserver implements ReservaObserver {
  async actualizar(payload: EventoReservaPayload): Promise<void> {
    const icsContent = GeneradorICS.generarContenidoICS(payload);
    const guardado = await guardarComprobante(payload.reserva.codigo_reserva, icsContent);
    console.log(`[Observer - ICS] Generado .ics para reserva ${payload.reserva.codigo_reserva} (${icsContent.length} bytes) · persistido: ${guardado}`);
  }
}

/** Sujeto Concreto */
export class NotificadorReservasService implements ReservaSubject {
  private observers: ReservaObserver[] = [];

  constructor() {
    this.suscribir(new NotificadorICSObserver());
    this.suscribir(new NotificadorEmailObserver());
  }

  suscribir(observer: ReservaObserver): void {
    if (!this.observers.includes(observer)) this.observers.push(observer);
  }

  desuscribir(observer: ReservaObserver): void {
    this.observers = this.observers.filter((obs) => obs !== observer);
  }

  async notificar(payload: EventoReservaPayload): Promise<void> {
    const resultados = await Promise.allSettled(
      this.observers.map((observer) => observer.actualizar(payload))
    );
    for (const resultado of resultados) {
      if (resultado.status === 'rejected') {
        console.error('[Notificador] Observer falló:', resultado.reason);
      }
    }
  }
}

export const notificadorGlobal = new NotificadorReservasService();

/**
 * Encola el despacho de notificaciones sin bloquear la respuesta HTTP.
 * En Next.js no existe BackgroundTasks de FastAPI; se usa el siguiente
 * ciclo del event loop. Un fallo aquí nunca revierte la reserva.
 */
export function despacharNotificacionEnSegundoPlano(payload: EventoReservaPayload): void {
  setImmediate(() => {
    void notificadorGlobal.notificar(payload).catch((err) => {
      console.error('[Notificador] Error en despacho en segundo plano:', err);
    });
  });
}

'use client';

import React, { useEffect, useMemo, useState } from 'react';

type Rango = 7 | 30 | 90;

interface DashboardData {
  periodo: { dias: number; desde: string; hasta: string };
  actualizadoEn: string;
  resumen: {
    totalReservas: number;
    confirmadas: number;
    completadas: number;
    canceladas: number;
    noAsistio: number;
    reservasHoy: number;
    tasaOcupacion: number;
    tasaCancelacion: number;
  };
  ocupacion: {
    desde: string;
    hasta: string;
    porDia: { fecha: string; total: number; canceladas: number }[];
    topSalas: { id_sala: string; nombre: string; total: number }[];
    salasActivas: number;
    slotsOcupados: number;
    slotsDisponibles: number;
    tasaOcupacion: number;
    porBloque: {
      bloque: number;
      inicio: string;
      fin: string;
      total: number;
    }[];
    porTipo: {
      id: string;
      nombre: string;
      color: string;
      total: number;
      porcentaje: number;
    }[];
  };
  asistencia: {
    completadas: number;
    no_asistio: number;
    porcentaje: number;
    semaforo: 'verde' | 'amarillo' | 'rojo';
  };
  bloqueosActivos: {
    usuario_rut: string;
    ausencias_acumuladas: number;
    bloqueado_hasta: string;
  }[];
  proximasReservas: {
    id_reserva: string;
    codigo_reserva: string;
    id_sala: string;
    sala: string;
    fecha: string;
    bloque_horario: number;
    inicio: string;
    fin: string;
    proposito: string;
    cantidad_asistentes: number;
  }[];
  bitacora: {
    id: string;
    encargado_rut: string;
    accion: string;
    rut_estudiante_afectado: string;
    creado_en: string;
  }[];
}

function fechaCorta(fecha: string): string {
  return new Date(`${fecha}T12:00:00`).toLocaleDateString('es-CL', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function fechaHora(iso: string): string {
  return new Date(iso).toLocaleString('es-CL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatearPorcentaje(valor: number): string {
  return `${Number.isInteger(valor) ? valor : valor.toFixed(1)}%`;
}

function enmascararRut(rut: string): string {
  if (!rut) return '—';
  // La API ya entrega los RUT enmascarados; no volver a enmascararlos.
  if (String(rut).includes('*')) return String(rut);
  const limpio = String(rut).replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 2) return '***';
  const dv = limpio.slice(-1);
  const cuerpo = limpio.slice(0, -1);
  if (cuerpo.length <= 2) return `***-${dv}`;
  return `${cuerpo.slice(0, 2)}.***.***-${dv}`;
}

export default function AdminDashboard() {
  const [rango, setRango] = useState<Rango>(7);
  const [data, setData] = useState<DashboardData | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [reintento, setReintento] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setCargando(true);
    setError('');

    fetch(`/api/dashboard?dias=${rango}`, {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (resp) => {
        const body = await resp.json().catch(() => null);
        if (!resp.ok) {
          const mensaje =
            body && typeof body.error === 'string'
              ? body.error
              : `No se pudo cargar el panel (HTTP ${resp.status}).`;
          throw new Error(mensaje);
        }
        return body as DashboardData;
      })
      .then((body) => {
        if (!controller.signal.aborted) setData(body);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setData(null);
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar el panel de métricas.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setCargando(false);
      });

    return () => controller.abort();
  }, [rango, reintento]);

  const maxDia = useMemo(
    () =>
      data
        ? Math.max(...data.ocupacion.porDia.map((d) => d.total), 1)
        : 1,
    [data]
  );

  const maxSala = useMemo(
    () =>
      data && data.ocupacion.topSalas.length
        ? Math.max(...data.ocupacion.topSalas.map((s) => s.total), 1)
        : 1,
    [data]
  );

  const topBloques = useMemo(() => {
    if (!data) return [];
    return [...data.ocupacion.porBloque]
      .filter((b) => b.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);
  }, [data]);

  const totalAsistencia = data
    ? data.asistencia.completadas + data.asistencia.no_asistio
    : 0;

  return (
    <section className="metrics" aria-labelledby="metrics-title">
      <header className="metrics-head">
        <div>
          <h1 className="title metrics-title" id="metrics-title">
            Dashboard de métricas
          </h1>
          <p className="metrics-subtitle">
            Acceso exclusivo del rol administrador. Indicadores operativos
            del sistema de reservas.
          </p>
        </div>
        <div className="metrics-range" role="group" aria-label="Periodo de análisis">
          {([7, 30, 90] as const).map((dias) => (
            <button
              key={dias}
              type="button"
              className="metrics-range-btn"
              aria-pressed={rango === dias}
              onClick={() => setRango(dias)}
            >
              {dias} días
            </button>
          ))}
        </div>
      </header>

      {cargando && (
        <div className="metrics-state" role="status">
          <span className="metrics-spinner" aria-hidden="true" />
          Cargando métricas…
        </div>
      )}

      {!cargando && error && (
        <div className="metrics-state metrics-state-error" role="alert">
          <strong>No se pudieron cargar las métricas.</strong>
          <span>{error}</span>
          <button
            className="btn sm"
            type="button"
            onClick={() => setReintento((n) => n + 1)}
          >
            Reintentar
          </button>
        </div>
      )}

      {!cargando && !error && data && (
        <>
          <div className="metrics-kpis">
            <article className="metric-kpi">
              <span className="metric-kpi-label">Reservas</span>
              <strong className="metric-kpi-value num">
                {data.resumen.totalReservas}
              </strong>
              <span className="metric-kpi-meta">
                {data.resumen.confirmadas} confirmadas ·{' '}
                {data.resumen.completadas} completadas
              </span>
            </article>

            <article className="metric-kpi">
              <span className="metric-kpi-label">Ocupación de salas</span>
              <strong className="metric-kpi-value num">
                {formatearPorcentaje(data.resumen.tasaOcupacion)}
              </strong>
              <span className="metric-kpi-meta">
                {data.ocupacion.slotsOcupados} de{' '}
                {data.ocupacion.slotsDisponibles} bloques-sala
              </span>
            </article>

            <article className="metric-kpi">
              <span className="metric-kpi-label">Asistencia real</span>
              <strong
                className={`metric-kpi-value num ${
                  totalAsistencia ? data.asistencia.semaforo : ''
                }`}
              >
                {totalAsistencia
                  ? formatearPorcentaje(data.asistencia.porcentaje)
                  : '—'}
              </strong>
              <span className="metric-kpi-meta">
                {totalAsistencia
                  ? `${data.asistencia.completadas} asistieron · ${data.asistencia.no_asistio} no asistieron`
                  : 'Sin reservas finalizadas aún'}
              </span>
            </article>

            <article className="metric-kpi">
              <span className="metric-kpi-label">Bloqueos activos</span>
              <strong className="metric-kpi-value num">
                {data.bloqueosActivos.length}
              </strong>
              <span className="metric-kpi-meta">
                penalizaciones vigentes
              </span>
            </article>

            <article className="metric-kpi">
              <span className="metric-kpi-label">Salas activas</span>
              <strong className="metric-kpi-value num">
                {data.ocupacion.salasActivas}
              </strong>
              <span className="metric-kpi-meta">
                {data.resumen.reservasHoy} reservas hoy
              </span>
            </article>
          </div>

          <div className="metrics-grid">
            <section className="card metric-panel metric-span-2">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Ocupación por día</h2>
                  <p className="metric-panel-subtitle">
                    Reservas confirmadas y completadas ·{' '}
                    {data.periodo.desde} → {data.periodo.hasta}
                  </p>
                </div>
                <span className="metric-badge">
                  {formatearPorcentaje(data.resumen.tasaOcupacion)} ocupación
                </span>
              </div>

              {data.ocupacion.porDia.some((d) => d.total > 0) ? (
                <div className="metrics-bars">
                  {data.ocupacion.porDia.map((dia) => (
                    <div className="metrics-bar-row" key={dia.fecha}>
                      <span className="metrics-bar-label">
                        {fechaCorta(dia.fecha)}
                      </span>
                      <div
                        className="metrics-bar-track"
                        role="img"
                        aria-label={`${fechaCorta(dia.fecha)}: ${dia.total} reservas`}
                      >
                        <div
                          className="metrics-bar-fill"
                          style={{
                            width: `${Math.max(
                              (dia.total / maxDia) * 100,
                              dia.total > 0 ? 4 : 0
                            )}%`,
                          }}
                        />
                      </div>
                      <b className="num">{dia.total}</b>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="metrics-empty">
                  Sin reservas confirmadas en este periodo.
                </p>
              )}
            </section>

            <section className="card metric-panel">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Tasa de asistencia</h2>
                  <p className="metric-panel-subtitle">
                    Sobre reservas ya finalizadas
                  </p>
                </div>
              </div>

              <div className="metrics-donut-wrap">
                <div
                  className={`metrics-donut ${
                    totalAsistencia ? data.asistencia.semaforo : ''
                  }`}
                  style={
                    {
                      '--pct': `${
                        totalAsistencia
                          ? Math.min(Math.max(data.asistencia.porcentaje, 0), 100)
                          : 0
                      }%`,
                    } as React.CSSProperties
                  }
                  role="img"
                  aria-label={
                    totalAsistencia
                      ? `Asistencia: ${formatearPorcentaje(
                          data.asistencia.porcentaje
                        )}`
                      : 'Asistencia: sin datos'
                  }
                >
                  <span className="num">
                    {totalAsistencia
                      ? formatearPorcentaje(data.asistencia.porcentaje)
                      : '—'}
                  </span>
                </div>
                <ul className="metrics-legend">
                  <li>
                    <span className="metrics-dot metrics-dot-ok" />
                    Asistieron
                    <b className="num">{data.asistencia.completadas}</b>
                  </li>
                  <li>
                    <span className="metrics-dot metrics-dot-err" />
                    No asistieron
                    <b className="num">{data.asistencia.no_asistio}</b>
                  </li>
                </ul>
              </div>
              <p className="metrics-note">
                Verde ≥ 80 % · Amarillo 60–80 % · Rojo &lt; 60 %.
              </p>
            </section>

            <section className="card metric-panel">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Top 5 salas</h2>
                  <p className="metric-panel-subtitle">Por cantidad de reservas</p>
                </div>
              </div>

              {data.ocupacion.topSalas.length ? (
                <ul className="metrics-rank">
                  {data.ocupacion.topSalas.map((sala, indice) => (
                    <li key={sala.id_sala}>
                      <span className="metrics-rank-num">{indice + 1}</span>
                      <div className="metrics-rank-body">
                        <div className="metrics-rank-top">
                          <strong>{sala.nombre}</strong>
                          <span className="num">{sala.total}</span>
                        </div>
                        <span className="metrics-rank-meta">
                          {sala.id_sala}
                        </span>
                        <div className="metrics-bar-track metrics-bar-track-sm">
                          <div
                            className="metrics-bar-fill"
                            style={{
                              width: `${Math.max(
                                (sala.total / maxSala) * 100,
                                4
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="metrics-empty">Sin salas con reservas.</p>
              )}
            </section>

            <section className="card metric-panel">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Demanda por bloque</h2>
                  <p className="metric-panel-subtitle">
                    Bloques con más reservas
                  </p>
                </div>
              </div>

              {topBloques.length ? (
                <ul className="metrics-bars">
                  {topBloques.map((bloque) => (
                    <li className="metrics-bar-row" key={bloque.bloque}>
                      <span className="metrics-bar-label num">
                        {bloque.inicio}–{bloque.fin}
                      </span>
                      <div className="metrics-bar-track">
                        <div
                          className="metrics-bar-fill"
                          style={{
                            width: `${Math.max(
                              (bloque.total / topBloques[0].total) * 100,
                              4
                            )}%`,
                          }}
                        />
                      </div>
                      <b className="num">{bloque.total}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="metrics-empty">Sin demanda registrada.</p>
              )}
            </section>

            <section className="card metric-panel">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Distribución por tipo</h2>
                  <p className="metric-panel-subtitle">
                    Reservas según tipo de espacio
                  </p>
                </div>
              </div>

              {data.ocupacion.porTipo.length ? (
                <ul className="metrics-type-list">
                  {data.ocupacion.porTipo.map((tipo) => (
                    <li key={tipo.id}>
                      <span
                        className="metrics-dot"
                        style={{ background: tipo.color }}
                      />
                      <span className="metrics-type-name">{tipo.nombre}</span>
                      <b className="num">{tipo.total}</b>
                      <span className="metrics-type-pct num">
                        {formatearPorcentaje(tipo.porcentaje)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="metrics-empty">Sin datos por tipo.</p>
              )}
            </section>

            <section className="card metric-panel">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Bloqueos activos</h2>
                  <p className="metric-panel-subtitle">
                    Penalizaciones vigentes (RN05)
                  </p>
                </div>
              </div>

              {data.bloqueosActivos.length ? (
                <ul className="metrics-list">
                  {data.bloqueosActivos.map((bloqueo, indice) => (
                    <li key={`${bloqueo.usuario_rut}-${indice}`}>
                      <div>
                        <strong className="num">
                          {enmascararRut(bloqueo.usuario_rut)}
                        </strong>
                        <small className="metrics-item-meta">
                          {bloqueo.ausencias_acumuladas} faltas acumuladas
                        </small>
                      </div>
                      <span className="metrics-item-side num">
                        hasta{' '}
                        {new Date(bloqueo.bloqueado_hasta).toLocaleDateString(
                          'es-CL'
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="metrics-empty">No hay usuarios bloqueados.</p>
              )}
            </section>

            <section className="card metric-panel metric-span-2">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Próximas reservas</h2>
                  <p className="metric-panel-subtitle">
                    Confirmadas a partir de hoy
                  </p>
                </div>
              </div>

              {data.proximasReservas.length ? (
                <div className="metrics-table-wrap">
                  <table className="metrics-table">
                    <thead>
                      <tr>
                        <th>Código</th>
                        <th>Sala</th>
                        <th>Fecha</th>
                        <th>Bloque</th>
                        <th>Propósito</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.proximasReservas.map((reserva) => (
                        <tr key={reserva.id_reserva}>
                          <td className="num">{reserva.codigo_reserva}</td>
                          <td>
                            {reserva.sala}
                            <small className="metrics-table-sub">
                              {reserva.id_sala}
                            </small>
                          </td>
                          <td>{fechaCorta(reserva.fecha)}</td>
                          <td className="num">
                            {reserva.inicio}–{reserva.fin}
                          </td>
                          <td>{reserva.proposito}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="metrics-empty">
                  No hay reservas confirmadas próximas.
                </p>
              )}
            </section>

            <section className="card metric-panel metric-span-3">
              <div className="metric-panel-head">
                <div>
                  <h2 className="metric-panel-title">Actividad reciente</h2>
                  <p className="metric-panel-subtitle">
                    Últimas acciones administrativas · RUT enmascarado
                  </p>
                </div>
                <span className="metric-badge">
                  Actualizado{' '}
                  {new Date(data.actualizadoEn).toLocaleTimeString('es-CL', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>

              {data.bitacora.length ? (
                <ul className="metrics-activity">
                  {data.bitacora.map((entrada) => (
                    <li key={entrada.id}>
                      <span className="metrics-activity-date num">
                        {fechaHora(entrada.creado_en)}
                      </span>
                      <span className="metrics-activity-action">
                        {entrada.accion}
                      </span>
                      <span className="metrics-activity-rut num">
                        {enmascararRut(entrada.encargado_rut)} →{' '}
                        {enmascararRut(entrada.rut_estudiante_afectado)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="metrics-empty">Sin acciones registradas.</p>
              )}
            </section>
          </div>
        </>
      )}

      {!cargando && !error && !data && (
        <p className="metrics-empty">No hay datos disponibles.</p>
      )}
    </section>
  );
}

import { NextRequest, NextResponse } from 'next/server';
import { authorize } from '@/lib/authz';
import { getSupabaseReservasAdmin } from '@/lib/supabaseReservasAdmin';
import { ahoraSantiago } from '@/lib/horarios';
import { BLOQUES_HORARIOS } from '@/types/database';

export const dynamic = 'force-dynamic';

/**
 * GET /api/dashboard?dias=7|30|90
 *
 * Panel de métricas operativas del sistema de reservas.
 * Acceso exclusivo del rol `administrador` (el encargado administrativo
 * conserva sus funciones de reserva a terceros y bitácora, pero no ve
 * este panel).
 */

type EstadoReserva = 'confirmada' | 'cancelada' | 'completada' | 'no_asistio';

interface ReservaMetrica {
  id_sala: string;
  fecha: string;
  bloque_horario: number;
  estado: EstadoReserva;
  cantidad_asistentes: number;
  proposito: string;
}

interface SalaMetrica {
  id_sala: string;
  nombre_descriptivo: string;
  tipo: string;
  aforo: number;
  estado_habilitacion: string;
}

interface TipoMetrica {
  id: string;
  nombre: string;
  color: string;
}

const DIAS_PERMITIDOS = [7, 30, 90] as const;
type DiasPeriodo = (typeof DIAS_PERMITIDOS)[number];

function leerDias(valor: string | null): DiasPeriodo {
  const numero = Number(valor);
  return DIAS_PERMITIDOS.includes(numero as DiasPeriodo)
    ? (numero as DiasPeriodo)
    : 7;
}

function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function diaSemana(fecha: string): number {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay();
}

/** Bloques válidos: domingo 0, sábado 7 (0-6), lunes-viernes 18 (0-17). */
function bloquesDelDia(fecha: string): number {
  const dia = diaSemana(fecha);
  if (dia === 0) return 0;
  if (dia === 6) return 7;
  return 18;
}

function redondear(valor: number): number {
  return Math.round(valor * 10) / 10;
}

function semaforoAsistencia(porcentaje: number): 'verde' | 'amarillo' | 'rojo' {
  if (porcentaje >= 80) return 'verde';
  if (porcentaje >= 60) return 'amarillo';
  return 'rojo';
}

const TAMANO_PAGINA = 1000;
const MAX_RESERVAS = 50000;

/**
 * PostgREST puede aplicar un máximo de filas por respuesta. Se pagina de
 * forma explícita para que las métricas no subcuenten reservas en periodos
 * con alto volumen. El orden es estable (fecha + id_reserva).
 */
async function cargarReservasPeriodo(
  supabase: ReturnType<typeof getSupabaseReservasAdmin>,
  desde: string,
  hasta: string
) {
  const filas: ReservaMetrica[] = [];
  for (let offset = 0; offset < MAX_RESERVAS; offset += TAMANO_PAGINA) {
    const { data, error } = await supabase
      .from('reservas')
      .select(
        'id_sala, fecha, bloque_horario, estado, cantidad_asistentes, proposito'
      )
      .gte('fecha', desde)
      .lte('fecha', hasta)
      .order('fecha', { ascending: true })
      .order('id_reserva', { ascending: true })
      .range(offset, offset + TAMANO_PAGINA - 1);
    if (error) return { data: filas, error };
    const pagina = (data ?? []) as unknown as ReservaMetrica[];
    filas.push(...pagina);
    if (pagina.length < TAMANO_PAGINA) break;
  }
  return { data: filas, error: null };
}

/**
 * Minimiza PII en el panel: el administrador ve suficiente información
 * para operar, pero no el RUT completo de terceros en cada tarjeta.
 */
function enmascararRut(rut: string | null | undefined): string {
  if (!rut) return '—';
  const limpio = String(rut).replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 2) return '***';
  const dv = limpio.slice(-1);
  const cuerpo = limpio.slice(0, -1);
  if (cuerpo.length <= 2) return `***-${dv}`;
  return `${cuerpo.slice(0, 2)}.***.***-${dv}`;
}

export async function GET(request: NextRequest) {
  try {
    const auth = await authorize(request, ['administrador']);
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(request.url);
    const dias = leerDias(searchParams.get('dias'));
    const hoy = ahoraSantiago().fecha;
    const desde = sumarDias(hoy, -(dias - 1));
    const hasta = hoy;

    const supabase = getSupabaseReservasAdmin();

    const [reservasPeriodo, proximas, salas, tipos, historial, bitacora] =
      await Promise.all([
        cargarReservasPeriodo(supabase, desde, hasta),
        supabase
          .from('reservas')
          .select(
            'id_reserva, codigo_reserva, id_sala, fecha, bloque_horario, proposito, cantidad_asistentes'
          )
          .eq('estado', 'confirmada')
          .gte('fecha', hoy)
          .order('fecha', { ascending: true })
          .order('bloque_horario', { ascending: true })
          .limit(6),
        supabase
          .from('salas')
          .select('id_sala, nombre_descriptivo, tipo, aforo, estado_habilitacion')
          .limit(500),
        supabase.from('tipos_sala').select('id, nombre, color').limit(100),
        supabase
          .from('historial_penalizaciones')
          .select('usuario_rut, ausencias_acumuladas, bloqueado_hasta')
          .not('bloqueado_hasta', 'is', null)
          .gte('bloqueado_hasta', new Date().toISOString())
          .limit(200),
        supabase
          .from('bitacora_administrativa')
          .select(
            'id, encargado_rut, accion, rut_estudiante_afectado, creado_en'
          )
          .order('creado_en', { ascending: false })
          .limit(10),
      ]);

    if (
      reservasPeriodo.error ||
      proximas.error ||
      salas.error ||
      tipos.error ||
      historial.error ||
      bitacora.error
    ) {
      console.error('[dashboard] Error de BD', {
        reservas: reservasPeriodo.error?.message,
        proximas: proximas.error?.message,
        salas: salas.error?.message,
        tipos: tipos.error?.message,
        historial: historial.error?.message,
        bitacora: bitacora.error?.message,
      });
      return NextResponse.json(
        { error: 'Error interno al cargar el panel' },
        { status: 500 }
      );
    }

    const reservas = (reservasPeriodo.data ?? []) as unknown as ReservaMetrica[];
    const listaSalas = (salas.data ?? []) as unknown as SalaMetrica[];
    const listaTipos = (tipos.data ?? []) as unknown as TipoMetrica[];

    const salaPorId = new Map(listaSalas.map((s) => [s.id_sala, s]));
    const tipoPorId = new Map(listaTipos.map((t) => [t.id, t]));
    const salasActivas = listaSalas.filter(
      (s) => s.estado_habilitacion === 'activo'
    ).length;

    const activas = reservas.filter(
      (r) => r.estado === 'confirmada' || r.estado === 'completada'
    );
    const completadas = reservas.filter(
      (r) => r.estado === 'completada'
    ).length;
    const noAsistio = reservas.filter(
      (r) => r.estado === 'no_asistio'
    ).length;
    const canceladas = reservas.filter(
      (r) => r.estado === 'cancelada'
    ).length;
    const confirmadas = reservas.filter(
      (r) => r.estado === 'confirmada'
    ).length;

    const reservasHoy = activas.filter((r) => r.fecha === hoy).length;

    const slotsOcupados = new Set(
      activas.map((r) => `${r.fecha}|${r.id_sala}|${r.bloque_horario}`)
    ).size;

    let slotsDisponibles = 0;
    for (let i = 0; i < dias; i++) {
      const fecha = sumarDias(desde, i);
      slotsDisponibles += salasActivas * bloquesDelDia(fecha);
    }

    const tasaOcupacion = slotsDisponibles
      ? redondear((slotsOcupados / slotsDisponibles) * 100)
      : 0;

    const porDia = Array.from({ length: dias }, (_, i) => {
      const fecha = sumarDias(desde, i);
      return {
        fecha,
        total: activas.filter((r) => r.fecha === fecha).length,
        canceladas: reservas.filter(
          (r) => r.fecha === fecha && r.estado === 'cancelada'
        ).length,
      };
    });

    const conteoSala = new Map<string, number>();
    activas.forEach((r) => {
      conteoSala.set(r.id_sala, (conteoSala.get(r.id_sala) || 0) + 1);
    });
    const topSalas = Array.from(conteoSala.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id_sala, total]) => ({
        id_sala,
        nombre: salaPorId.get(id_sala)?.nombre_descriptivo || id_sala,
        total,
      }));

    const porBloque = Object.keys(BLOQUES_HORARIOS)
      .map(Number)
      .sort((a, b) => a - b)
      .map((bloque) => ({
        bloque,
        inicio: BLOQUES_HORARIOS[bloque].inicio,
        fin: BLOQUES_HORARIOS[bloque].fin,
        total: activas.filter((r) => r.bloque_horario === bloque).length,
      }));

    const conteoTipo = new Map<string, number>();
    activas.forEach((r) => {
      const tipo = salaPorId.get(r.id_sala)?.tipo || 'sin_tipo';
      conteoTipo.set(tipo, (conteoTipo.get(tipo) || 0) + 1);
    });
    const porTipo = Array.from(conteoTipo.entries())
      .map(([id, total]) => {
        const tipo = tipoPorId.get(id);
        return {
          id,
          nombre: tipo?.nombre || id,
          color: tipo?.color || '#94A3B8',
          total,
          porcentaje: activas.length
            ? redondear((total / activas.length) * 100)
            : 0,
        };
      })
      .sort((a, b) => b.total - a.total);

    const totalAsistencia = completadas + noAsistio;
    const porcentajeAsistencia = totalAsistencia
      ? redondear((completadas / totalAsistencia) * 100)
      : 0;

    const tasaCancelacion = reservas.length
      ? redondear((canceladas / reservas.length) * 100)
      : 0;

    const proximasReservas = (
      (proximas.data ?? []) as unknown as Array<{
        id_reserva: string;
        codigo_reserva: string;
        id_sala: string;
        fecha: string;
        bloque_horario: number;
        proposito: string;
        cantidad_asistentes: number;
      }>
    ).map((r) => {
      const bloque = BLOQUES_HORARIOS[r.bloque_horario];
      return {
        id_reserva: r.id_reserva,
        codigo_reserva: r.codigo_reserva,
        id_sala: r.id_sala,
        sala: salaPorId.get(r.id_sala)?.nombre_descriptivo || r.id_sala,
        fecha: r.fecha,
        bloque_horario: r.bloque_horario,
        inicio: bloque?.inicio || '',
        fin: bloque?.fin || '',
        proposito: r.proposito,
        cantidad_asistentes: r.cantidad_asistentes,
      };
    });

    return NextResponse.json(
      {
        periodo: { dias, desde, hasta },
        actualizadoEn: new Date().toISOString(),
        resumen: {
          totalReservas: reservas.length,
          confirmadas,
          completadas,
          canceladas,
          noAsistio,
          reservasHoy,
          tasaOcupacion,
          tasaCancelacion,
        },
        ocupacion: {
          desde,
          hasta,
          porDia,
          topSalas,
          salasActivas,
          slotsOcupados,
          slotsDisponibles,
          tasaOcupacion,
          porBloque,
          porTipo,
        },
        asistencia: {
          completadas,
          no_asistio: noAsistio,
          porcentaje: porcentajeAsistencia,
          semaforo: semaforoAsistencia(porcentajeAsistencia),
        },
        bloqueosActivos: (historial.data ?? []).map((h) => ({
          usuario_rut: enmascararRut(h.usuario_rut),
          ausencias_acumuladas: h.ausencias_acumuladas,
          bloqueado_hasta: h.bloqueado_hasta,
        })),
        proximasReservas,
        bitacora: (bitacora.data ?? []).map((b) => ({
          id: b.id,
          encargado_rut: enmascararRut(b.encargado_rut),
          accion: b.accion,
          rut_estudiante_afectado: enmascararRut(b.rut_estudiante_afectado),
          creado_en: b.creado_en,
        })),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    console.error('[dashboard] Error inesperado:', err);
    return NextResponse.json(
      { error: 'Error interno al cargar el panel' },
      { status: 500 }
    );
  }
}

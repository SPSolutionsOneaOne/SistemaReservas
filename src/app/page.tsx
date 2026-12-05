'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import {
  TipoSala,
  TipoSalaDef,
  EstadoHabilitacion,
  UsuarioInstitucion,
  BLOQUES_HORARIOS,
} from '@/types/database';
import { validarRutChileno, BLOQUE_MAXIMO, BLOQUE_MAXIMO_SABADO } from '@/lib/validators';
import { bloqueIniciado } from '@/lib/horarios';

// --- Catálogo de tipos de sala (dinámico, gestionado por el administrador) ---
// Los 5 tipos por defecto se listan como respaldo si la API aún no responde.
const TIPOS_DEFECTO: TipoSalaDef[] = [
  { id: 'lab', nombre: 'Laboratorio', prefijo: 'LAB', aforo_sugerido: 30, color: '#2563EB', orden: 1 },
  { id: 'sala', nombre: 'Sala de clases', prefijo: 'SAL', aforo_sugerido: 35, color: '#0D9488', orden: 2 },
  { id: 'aud', nombre: 'Auditorio', prefijo: 'AUD', aforo_sugerido: 100, color: '#C2410C', orden: 3 },
  { id: 'conf', nombre: 'Reuniones', prefijo: 'CON', aforo_sugerido: 12, color: '#7C3AED', orden: 4 },
  { id: 'bib', nombre: 'Biblioteca', prefijo: 'BIB', aforo_sugerido: 6, color: '#BE185D', orden: 5 },
];

interface SalaVisual {
  code: string;
  type: TipoSala;
  name: string;
  cap: number;
  floor: number;
  estado: EstadoHabilitacion;
  /** Solo presentes cuando la respuesta proviene del servidor con datos del QR */
  qrToken?: string;
  codigoManual?: string;
}

interface DashboardData {
  ocupacion: {
    desde: string;
    hasta: string;
    porDia: { fecha: string; total: number }[];
    topSalas: { id_sala: string; nombre: string; total: number }[];
    salasActivas: number;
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
  bitacora: {
    id: string;
    encargado_rut: string;
    accion: string;
    rut_estudiante_afectado: string;
    creado_en: string;
  }[];
}

/** Datos completos de un QR físico (solo administrador) */
interface SalaQR {
  id_sala: string;
  nombre_descriptivo: string;
  tipo: TipoSala;
  aforo: number;
  piso: number;
  estado_habilitacion?: EstadoHabilitacion;
  qr_token: string;
  codigo_manual: string;
  color?: string;
}

const SALAS_INICIALES: SalaVisual[] = [
  { code: 'LAB-01', type: 'lab', name: 'Lab Turing', cap: 30, floor: 1, estado: 'activo' },
  { code: 'LAB-02', type: 'lab', name: 'Lab Lovelace', cap: 25, floor: 1, estado: 'activo' },
  { code: 'LAB-03', type: 'lab', name: 'Lab Hopper', cap: 20, floor: 2, estado: 'activo' },
  { code: 'SAL-01', type: 'sala', name: 'Sala Mistral', cap: 40, floor: 2, estado: 'activo' },
  { code: 'SAL-02', type: 'sala', name: 'Sala Neruda', cap: 35, floor: 3, estado: 'activo' },
  { code: 'SAL-03', type: 'sala', name: 'Sala Parra', cap: 18, floor: 3, estado: 'activo' },
  { code: 'AUD-01', type: 'aud', name: 'Auditorio Atacama', cap: 120, floor: 1, estado: 'activo' },
  { code: 'CON-01', type: 'conf', name: 'Sala Cordillera', cap: 15, floor: 2, estado: 'activo' },
  { code: 'CON-02', type: 'conf', name: 'Sala Altiplano', cap: 8, floor: 2, estado: 'activo' },
  { code: 'BIB-01', type: 'bib', name: 'Estudio Maipo', cap: 6, floor: 1, estado: 'activo' },
  { code: 'BIB-02', type: 'bib', name: 'Estudio Loa', cap: 6, floor: 1, estado: 'activo' },
  { code: 'BIB-03', type: 'bib', name: 'Estudio Biobío', cap: 4, floor: 2, estado: 'activo' },
];

/**
 * Grupos de horario (bloques de 45 min).
 * Lunes a viernes: 08:30–22:00 (bloques 0-17).
 * Sábado: 08:30–13:45 (bloques 0-6).
 */
function gruposDelDia(esSabado: boolean): readonly (readonly [string, number, number])[] {
  if (esSabado) return [['Mañana', 0, 6]] as const;
  return [
    ['Mañana', 0, 7],
    ['Tarde', 8, 13],
    ['Noche', 14, 17],
  ] as const;
}

const PURPOSES = [
  'Estudio grupal',
  'Reunión de proyecto',
  'Práctica',
  'Clase o taller',
  'Otro',
];

interface ReservaVisual {
  id: string | number;
  code: string;
  room: string;
  dateStr: string;
  block: number;
  userRut: string;
  attendees: string[];
  purpose: string;
  attended: string | null;
  estado: string;
}

interface OcupacionItem {
  id_sala: string;
  bloque_horario: number;
}

function fmtRut(v: string) {
  const clean = v.replace(/[^0-9kK]/g, '').toUpperCase().slice(0, 9);
  if (clean.length < 2) return clean;
  return clean.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + '-' + clean.slice(-1);
}

/**
 * Formato automático de RUT en el login (puntos y guion).
 * El campo acepta “RUT o correo institucional”, por lo que:
 * - Si contiene '@', es correo: se deja intacto.
 * - Si contiene letras distintas de K (correo en edición), se deja intacto.
 * - Solo se formatea cuando el valor usa caracteres de RUT (dígitos, K, puntos, guion).
 */
function formatearIdentificadorLogin(v: string): string {
  // Correo (contiene '@'): no tocar.
  if (v.includes('@')) return v;
  // Letras que no son K (correo en edición): no tocar.
  if (!/^[0-9kK.\-\s]*$/.test(v)) return v;
  // Solo caracteres de RUT: formatear (fmtRut elimina los espacios).
  return fmtRut(v);
}

/**
 * Fecha local en formato YYYY-MM-DD.
 * No usar toISOString(): convierte a UTC y puede desplazar el día.
 */
function toLocalDateStr(date: Date): string {
  const anio = date.getFullYear();
  const mes = String(date.getMonth() + 1).padStart(2, '0');
  const dia = String(date.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
}

function claveOcupacion(fecha: string, idSala: string, bloque: number): string {
  return `${fecha}|${idSala}|${bloque}`;
}

/** Tarjeta gigante print-only: QR + datos de la sala para imprenta */
function PrintArea({ sala }: { sala: SalaQR }) {
  const [svg, setSvg] = React.useState('');

  useEffect(() => {
    let cancel = false;
    QRCode.toString(`RESERVA-SALAS|${sala.qr_token}`, {
      type: 'svg',
      margin: 2,
      width: 512,
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((s) => { if (!cancel) setSvg(s); })
      .catch(() => {});
    return () => { cancel = true; };
  }, [sala.qr_token]);

  return (
    <div className="print-area" aria-hidden="true">
      <div className="print-card">
        <div className="print-head">
          <span className="print-brand">Reserva de Salas</span>
          <span className="print-sala">{sala.id_sala}</span>
        </div>
        <h1 className="print-nombre">{sala.nombre_descriptivo}</h1>
        <div className="print-qr" dangerouslySetInnerHTML={{ __html: svg }} />
        <p className="print-foot">
          Escanea el código al ingresar para registrar tu asistencia.
          <br />
          ¿Sin cámara? Usa el código manual:
        </p>
        <div className="print-manual num">{sala.codigo_manual}</div>
      </div>
    </div>
  );
}

/** Tarjeta compacta de QR para el módulo "QR de Salas" */
function QrSalaCard({
  sala,
  onPng,
  onSvg,
  onPrint,
}: {
  sala: SalaQR;
  onPng: (s: SalaQR) => void;
  onSvg: (s: SalaQR) => void;
  onPrint: (s: SalaQR) => void;
}) {
  const [svg, setSvg] = React.useState('');

  useEffect(() => {
    let cancel = false;
    QRCode.toString(`RESERVA-SALAS|${sala.qr_token}`, {
      type: 'svg',
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    })
      .then((s) => { if (!cancel) setSvg(s); })
      .catch(() => {});
    return () => { cancel = true; };
  }, [sala.qr_token]);

  return (
    <div className="qr-card">
      <div className="qr-card-tag" style={{ '--c': sala.color ?? '#5B9BD5' } as React.CSSProperties}>
        {sala.id_sala}
      </div>
      <strong className="qr-card-name">{sala.nombre_descriptivo}</strong>
      <span className="qr-card-meta">Aforo {sala.aforo} · Piso {sala.piso}</span>

      <div className="qr-card-code" dangerouslySetInnerHTML={{ __html: svg }} />

      <span className="qr-card-label">Código manual</span>
      <span className="qr-card-manual num">{sala.codigo_manual}</span>

      <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
        <button className="btn sm" type="button" onClick={() => onPng(sala)}>PNG</button>
        <button className="btn sm" type="button" onClick={() => onSvg(sala)}>SVG</button>
        <button className="btn sm primary" type="button" onClick={() => onPrint(sala)}>Imprimir</button>
      </div>
    </div>
  );
}

export default function ReservaPage() {
  // Autenticación & Rol Real
  const [currentUser, setCurrentUser] = useState<Partial<UsuarioInstitucion> | null>(null);
  const [loginId, setLoginId] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);

  // Theme
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [view, setView] = useState<'reservar' | 'reserva-tercero' | 'mis' | 'asist' | 'admin' | 'bitacora'>('reservar');

  // Flujo de Reserva
  const [step, setStep] = useState<number>(0);
  const [selectedType, setSelectedType] = useState<TipoSala | null>(null);
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(0);
  const [weekStartIdx, setWeekStartIdx] = useState(0);
  const [selectedBlock, setSelectedBlock] = useState<number | null>(null);
  const [selectedRoomCode, setSelectedRoomCode] = useState<string | null>(null);
  const [rutInput, setRutInput] = useState<string>('');
  const [rutMsg, setRutMsg] = useState<string>('');
  const [validatingRut, setValidatingRut] = useState<boolean>(false);
  const [attendees, setAttendees] = useState<string[]>([]);
  // Nombre del asistente por RUT: solo se conoce si el servidor lo entrega
  // (personal administrativo). Para alumno/docente la API no expone PII.
  const [nombresAsistentes, setNombresAsistentes] = useState<Record<string, string>>({});
  const [selectedPurpose, setSelectedPurpose] = useState<string | null>(null);
  const [detail, setDetail] = useState<string>('');
  const [lastBooking, setLastBooking] = useState<ReservaVisual | null>(null);

  // Reserva Asistida a Tercero (RF-SEC-04 - Encargado Administrativo)
  const [estudianteRut, setEstudianteRut] = useState('');
  const [estudianteValido, setEstudianteValido] = useState<UsuarioInstitucion | null>(null);
  const [estudianteMsg, setEstudianteMsg] = useState('');

  // Salas & Reservas
  const [salas, setSalas] = useState<SalaVisual[]>(SALAS_INICIALES);
  const [tipos, setTipos] = useState<TipoSalaDef[]>(TIPOS_DEFECTO);
  const [reservas, setReservas] = useState<ReservaVisual[]>([]);
  const [ocupacion, setOcupacion] = useState<Record<string, true>>({});
  const [ocupacionCargando, setOcupacionCargando] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Asistencia (Check-in)
  const [asistenciaReserva, setAsistenciaReserva] = useState<ReservaVisual | null>(null);
  const [asistModo, setAsistModo] = useState<'scan' | 'manual' | 'ok'>('scan');
  const [scanning, setScanning] = useState(false);
  const [manualCodeInput, setManualCodeInput] = useState('');
  const [manualCodeError, setManualCodeError] = useState('');

  // Admin - Tipos de Sala (CRUD catálogo)
  const [tipoEditandoId, setTipoEditandoId] = useState<string | null>(null);
  const [tipoNombre, setTipoNombre] = useState('');
  const [tipoPrefijo, setTipoPrefijo] = useState('');
  const [tipoAforo, setTipoAforo] = useState(30);
  const [tipoColor, setTipoColor] = useState('#5B9BD5');
  const [tipoOrden, setTipoOrden] = useState(0);
  const [tipoMsg, setTipoMsg] = useState('');
  const [tipoGuardando, setTipoGuardando] = useState(false);
  const [tipoEliminandoId, setTipoEliminandoId] = useState<string | null>(null);

  // Admin - Nueva Sala (SalaFactory)
  const [adminType, setAdminType] = useState<TipoSala>('lab');
  // Tab activo del panel administrativo: 'crear' | 'gestionar' | 'tipos'
  const [adminTab, setAdminTab] = useState<'crear' | 'gestionar' | 'tipos' | 'qr' | 'dashboard'>('gestionar');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashboardCargando, setDashboardCargando] = useState(false);
  const [adminName, setAdminName] = useState('');
  const [adminCap, setAdminCap] = useState(30);
  const [adminFloor, setAdminFloor] = useState(1);
  const [adminMsg, setAdminMsg] = useState('');

  // Modal QR (descargar/imprimir la tarjeta de una sala)
  const [qrModalData, setQrModalData] = useState<{ room: SalaQR; qrSvg: string } | null>(null);
  // Módulo QR de Salas: catálogo completo para imprimir
  const [qrSalas, setQrSalas] = useState<SalaQR[]>([]);
  const [qrSalasCargando, setQrSalasCargando] = useState(false);
  const [qrSalasError, setQrSalasError] = useState('');
  const [printSala, setPrintSala] = useState<SalaQR | null>(null);

  // Edición / Eliminación de reserva (CRUD)
  const [editando, setEditando] = useState<ReservaVisual | null>(null);
  const [editFecha, setEditFecha] = useState('');
  const [editBloque, setEditBloque] = useState<number | null>(null);
  const [editProposito, setEditProposito] = useState('');
  const [editAsistentes, setEditAsistentes] = useState(1);
  const [editOcupacion, setEditOcupacion] = useState<Record<string, true>>({});
  const [editCargando, setEditCargando] = useState(false);
  const [editGuardando, setEditGuardando] = useState(false);
  const [editError, setEditError] = useState('');
  const [eliminandoId, setEliminandoId] = useState<string | number | null>(null);

  // Edición / Eliminación de sala (solo administrador)
  const [editSala, setEditSala] = useState<SalaVisual | null>(null);
  const [editSalaNombre, setEditSalaNombre] = useState('');
  const [editSalaCap, setEditSalaCap] = useState(30);
  const [editSalaPiso, setEditSalaPiso] = useState(1);
  const [editSalaEstado, setEditSalaEstado] = useState<EstadoHabilitacion>('activo');
  const [editSalaGuardando, setEditSalaGuardando] = useState(false);
  const [editSalaError, setEditSalaError] = useState('');
  const [eliminandoSalaCode, setEliminandoSalaCode] = useState<string | null>(null);
  // Expansión del catálogo de salas por tipo (true = desplegado; todo colapsado por defecto)
  const [tiposExpandidos, setTiposExpandidos] = useState<Record<string, true>>({});

  // Ventana móvil: hoy hasta hoy + 1 mes (ej. 30-nov → 30-dic).
  const days = useMemo(() => {
    const list: Date[] = [];
    const hoy = new Date();
    const limite = new Date(hoy.getFullYear(), hoy.getMonth() + 1, hoy.getDate());
    const total = Math.round((limite.getTime() - hoy.getTime()) / 86400000) + 1;
    for (let i = 0; i < total; i++) {
      list.push(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + i));
    }
    return list;
  }, []);
  const visibleDays = days.slice(weekStartIdx, weekStartIdx + 7);

  // Carga inicial
  useEffect(() => {
    const savedTheme = localStorage.getItem('rs-theme') as 'light' | 'dark' | null;
    const initialTheme = savedTheme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    setTheme(initialTheme);
    document.documentElement.setAttribute('data-theme', initialTheme);

    // Cargar salas desde Supabase
    fetch('/api/salas')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && Array.isArray(data) && data.length > 0) {
          const map = data.map((s: { id_sala: string; tipo: TipoSala; nombre_descriptivo: string; aforo: number; piso: number; estado_habilitacion?: EstadoHabilitacion }) => ({
            code: s.id_sala,
            type: s.tipo,
            name: s.nombre_descriptivo,
            cap: s.aforo,
            floor: s.piso,
            estado: s.estado_habilitacion || 'activo',
          }));
          setSalas(map);
        }
      })
      .catch(() => {});
  }, []);

  // Cargar el catálogo de tipos de sala una vez autenticado
  // (GET /api/tipos-sala requiere sesión; en el arranque anónimo devolvería 401).
  useEffect(() => {
    if (!currentUser) {
      setTipos(TIPOS_DEFECTO);
      return;
    }

    const controller = new AbortController();
    fetch('/api/tipos-sala', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) setTipos(data);
      })
      .catch(() => {});

    return () => controller.abort();
  }, [currentUser]);

  // Cargar las reservas del usuario autenticado (no solo las creadas en esta sesión).
  useEffect(() => {
    if (!currentUser) {
      setReservas([]);
      return;
    }

    const controller = new AbortController();

    fetch('/api/reservas', { signal: controller.signal })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((data) => {
        if (!Array.isArray(data)) return;
        const mapeadas: ReservaVisual[] = data.map(
          (r: {
            id_reserva?: string;
            codigo_reserva?: string;
            id_sala?: string;
            fecha?: string;
            bloque_horario?: number;
            usuario_rut?: string;
            proposito?: string;
            estado?: string;
            asistencia_registrada_en?: string | null;
          }) => ({
            id: r.id_reserva || `${r.id_sala}-${r.fecha}-${r.bloque_horario}`,
            code: r.codigo_reserva || '',
            room: r.id_sala || '',
            dateStr: r.fecha || '',
            block: r.bloque_horario ?? 0,
            userRut: r.usuario_rut || '',
            attendees: [],
            purpose: r.proposito || '',
            attended: r.asistencia_registrada_en || null,
            estado: r.estado || 'confirmada',
          })
        );
        setReservas(mapeadas);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Silencioso: la vista de reservas mostrará el estado vacío.
      });

    return () => controller.abort();
  }, [currentUser]);

  // Disponibilidad real: consulta la ocupación registrada para la fecha seleccionada.
  useEffect(() => {
    if (!currentUser) {
      setOcupacion({});
      return;
    }

    const day = days[selectedDayIdx];
    if (!day) return;

    const fecha = toLocalDateStr(day);
    const controller = new AbortController();
    setOcupacionCargando(true);

    fetch(`/api/reservas/ocupacion?fecha=${encodeURIComponent(fecha)}`, {
      signal: controller.signal,
    })
      .then((resp) => {
        if (!resp.ok) throw new Error('No fue posible cargar la disponibilidad');
        return resp.json() as Promise<{ ocupacion?: OcupacionItem[] }>;
      })
      .then((data) => {
        const next: Record<string, true> = {};
        for (const item of data.ocupacion ?? []) {
          if (item && typeof item.id_sala === 'string' && Number.isInteger(item.bloque_horario)) {
            next[claveOcupacion(fecha, item.id_sala, item.bloque_horario)] = true;
          }
        }
        setOcupacion(next);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Ante un error no se inventa ocupación: el servidor seguirá rechazando
        // cualquier solape real con un 409.
        setOcupacion({});
      })
      .finally(() => {
        if (!controller.signal.aborted) setOcupacionCargando(false);
      });

    return () => controller.abort();
  }, [currentUser, days, selectedDayIdx]);

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('rs-theme', next);
  };

  const showToast = (text: string) => {
    setToastMsg(text);
    setTimeout(() => setToastMsg(null), 3000);
  };



  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginLoading(true);
    setLoginError('');

    try {
      // Normaliza por si el valor llegó por autocompletado sin pasar por onChange.
      const identificador = formatearIdentificadorLogin(loginId.trim());
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identificador, password: loginPass }),
      });

      const data = await resp.json();
      if (!resp.ok) {
        setLoginError(data.error || 'Credenciales inválidas');
        setLoginLoading(false);
        return;
      }

      setCurrentUser(data.usuario);
      setView('reservar');
      setStep(0);
      // Sin toast de bienvenida: la interfaz ya cambia a estado autenticado.
    } catch {
      setLoginError('Error de conexión con el servidor');
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Si falla la llamada, igual limpiamos el estado local.
    }
    setCurrentUser(null);
    setLoginId('');
    setLoginPass('');
    setAttendees([]);
    setNombresAsistentes({});
  };

  // Verificar Estudiante Afectado para Encargado Administrativo
  const handleValidarEstudianteTercero = async () => {
    const clean = fmtRut(estudianteRut);
    if (!validarRutChileno(clean)) {
      setEstudianteMsg('RUT chileno inválido (dígito verificador incorrecto).');
      setEstudianteValido(null);
      return;
    }

    try {
      const resp = await fetch('/api/usuarios/validar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rut: clean }),
      });
      const data = await resp.json();

      if (!resp.ok) {
        setEstudianteMsg(data.error || 'Estudiante no encontrado en padrón institucional');
        setEstudianteValido(null);
        return;
      }

      if (data.bloqueado) {
        setEstudianteMsg(`⚠️ ${data.mensajeBloqueo}`);
        setEstudianteValido(null);
        return;
      }

      setEstudianteValido(data.usuario);
      setEstudianteMsg(`✅ Estudiante verificado: ${data.usuario.nombre_completo} (${data.usuario.carrera_o_departamento || 'Institución'})`);
    } catch {
      setEstudianteValido(null);
      setEstudianteMsg('No fue posible validar al estudiante. Intenta nuevamente.');
    }
  };

  const selectedRoom = useMemo(() => {
    return salas.find((r) => r.code === selectedRoomCode) || null;
  }, [salas, selectedRoomCode]);

  const isRoomFree = useCallback(
    (room: SalaVisual, day: Date, blk: number) => {
      // Los domingos no hay atención (regla institucional).
      if (day.getDay() === 0) return false;
      const dStr = toLocalDateStr(day);
      // Solo está ocupada si existe una reserva confirmada/completada real.
      return !ocupacion[claveOcupacion(dStr, room.code, blk)];
    },
    [ocupacion]
  );

  const freeRooms = useMemo(() => {
    if (!selectedType || selectedBlock === null) return [];
    const day = days[selectedDayIdx];
    return salas.filter((r) => r.type === selectedType && r.estado === 'activo' && isRoomFree(r, day, selectedBlock));
  }, [salas, selectedType, selectedDayIdx, selectedBlock, days, isRoomFree]);

  /**
   * Próximo bloque disponible HOY para el tipo seleccionado (mismo día, mismo tipo).
   * Cálculo local: usa ocupación y catálogo ya cargados; sin requests extra.
   * null si hoy no hay ninguno o no hay tipo elegido.
   */
  const proximoBloqueDisponible = useMemo(() => {
    if (!selectedType) return null;
    const day = days[selectedDayIdx];
    if (!day) return null;
    if (day.getDay() === 0) return null; // domingo cerrado
    const fechaLocal = toLocalDateStr(day);
    const maxBloque = day.getDay() === 6 ? BLOQUE_MAXIMO_SABADO : BLOQUE_MAXIMO;
    for (let b = 0; b <= maxBloque; b++) {
      if (bloqueIniciado(fechaLocal, b)) continue;
      const hayLibres = salas.some(
        (r) => r.type === selectedType && r.estado === 'activo' && isRoomFree(r, day, b)
      );
      if (hayLibres) return b;
    }
    return null;
  }, [selectedType, selectedDayIdx, days, salas, isRoomFree]);

  const handleSelectType = (tipo: TipoSala) => {
    setSelectedType(tipo);
    setSelectedBlock(null);
    setSelectedRoomCode(null);
    setTimeout(() => setStep(1), 150);
  };

  const handleSelectBlock = (blk: number) => {
    setSelectedBlock(blk);
    setSelectedRoomCode(null);
    setTimeout(() => setStep(2), 150);
  };

  const handleSelectRoom = (code: string) => {
    setSelectedRoomCode(code);
    setTimeout(() => setStep(3), 150);
  };

  // Validación estricta 100% Asistentes Institucionales (RN04)
  const handleAddRut = async () => {
    const clean = fmtRut(rutInput);
    if (!clean) {
      setRutMsg('Escribe un RUT.');
      return;
    }
    if (!validarRutChileno(clean)) {
      setRutMsg('RUT no válido (dígito verificador incorrecto).');
      return;
    }
    if (attendees.includes(clean)) {
      setRutMsg('Este RUT ya está en la lista.');
      return;
    }
    if (selectedRoom && attendees.length + 1 >= selectedRoom.cap) {
      setRutMsg(`Capacidad máxima alcanzada (${selectedRoom.cap} personas).`);
      return;
    }

    setValidatingRut(true);
    setRutMsg('');

    try {
      const resp = await fetch('/api/usuarios/validar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rut: clean }),
      });
      const data = await resp.json();

      if (!resp.ok) {
        setRutMsg(data.error || 'El asistente no pertenece al padrón institucional.');
        setValidatingRut(false);
        return;
      }

      setAttendees([...attendees, clean]);
      const nombreAsistente = data?.usuario?.nombre_completo;
      if (typeof nombreAsistente === 'string' && nombreAsistente) {
        setNombresAsistentes((prev) => ({ ...prev, [clean]: nombreAsistente }));
      }
      setRutInput('');
      setRutMsg('');
    } catch {
      setRutMsg('No fue posible validar el RUT. Intenta nuevamente.');
    } finally {
      setValidatingRut(false);
    }
  };

  const handleRemoveRut = (idx: number) => {
    const rutQuitado = attendees[idx];
    setAttendees(attendees.filter((_, i) => i !== idx));
    if (rutQuitado) {
      setNombresAsistentes((prev) => {
        const next = { ...prev };
        delete next[rutQuitado];
        return next;
      });
    }
  };

  // Confirmación de reserva
  const handleConfirmReserva = async () => {
    if (!selectedRoom || selectedBlock === null || !selectedPurpose || !currentUser) return;

    // Si es reserva a tercero, el titular es el estudiante
    const esTercero = view === 'reserva-tercero';
    if (esTercero && !estudianteValido) {
      showToast('⚠️ Debe verificar primero el RUT del estudiante beneficiario');
      return;
    }

    const rutTitular = esTercero && estudianteValido ? estudianteValido.rut : (currentUser.rut || '12.345.678-5');
    const day = days[selectedDayIdx];
    const dateStr = toLocalDateStr(day);
    const nextId = reservas.length + 1;
    const generatedCode = 'RES-' + Math.floor(1000 + Math.random() * 8999);

    const nuevaReserva: ReservaVisual = {
      id: nextId,
      code: generatedCode,
      room: selectedRoom.code,
      dateStr,
      block: selectedBlock,
      userRut: rutTitular,
      attendees: [...attendees],
      purpose: selectedPurpose + (detail ? ` - ${detail}` : ''),
      attended: null,
      estado: 'confirmada',
    };

    try {
      const resp = await fetch('/api/reservas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_sala: selectedRoom.code,
          usuario_rut: rutTitular,
          fecha: dateStr,
          bloque_horario: selectedBlock,
          cantidad_asistentes: attendees.length + 1,
          proposito: nuevaReserva.purpose,
          asistentes: attendees,
        }),
      });

      const data = (await resp.json().catch(() => null)) as
        | {
            error?: string;
            id_reserva?: string;
            id_sala?: string;
            codigo_reserva?: string;
            fecha?: string;
            bloque_horario?: number;
            usuario_rut?: string;
            proposito?: string;
          }
        | null;

      if (!resp.ok) {
        showToast(data?.error || 'No fue posible registrar la reserva');
        return;
      }

      // Usa los identificadores generados por el servidor (código real de reserva).
      const reservaConfirmada: ReservaVisual = {
        ...nuevaReserva,
        id: data?.id_reserva || nuevaReserva.id,
        code: data?.codigo_reserva || nuevaReserva.code,
        room: data?.id_sala || nuevaReserva.room,
        dateStr: data?.fecha || nuevaReserva.dateStr,
        block: data?.bloque_horario ?? nuevaReserva.block,
        userRut: data?.usuario_rut || nuevaReserva.userRut,
        purpose: data?.proposito || nuevaReserva.purpose,
      };

      // Refleja la ocupación de inmediato, sin esperar a recargar la fecha.
      setOcupacion((prev) => ({
        ...prev,
        [claveOcupacion(
          reservaConfirmada.dateStr,
          reservaConfirmada.room,
          reservaConfirmada.block
        )]: true,
      }));

      setReservas([reservaConfirmada, ...reservas]);
      setLastBooking(reservaConfirmada);
      setStep(4);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      // Sin toast en éxito: el panel de confirmación (paso 4) ya lo comunica.
    } catch {
      showToast('No fue posible conectar con el servidor. Intenta nuevamente.');
    }
  };

  const resetFlow = () => {
    setStep(0);
    setSelectedType(null);
    setSelectedBlock(null);
    setSelectedRoomCode(null);
    setAttendees([]);
    setNombresAsistentes({});
    setSelectedPurpose(null);
    setDetail('');
    setLastBooking(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Check-in con código real de la sala (QR o código manual)
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [cameraError, setCameraError] = useState<string>('');

  const openAsistencia = (res: ReservaVisual) => {
    setAsistenciaReserva(res);
    setAsistModo('scan');
    setScanning(false);
    setManualCodeInput('');
    setManualCodeError('');
    setCameraError('');
    setView('asist');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleManualCodeSubmit = () => {
    if (!asistenciaReserva) return;
    const codigo = manualCodeInput.replace(/\D/g, '').slice(0, 6);
    if (codigo.length !== 6) {
      setManualCodeError('Ingresa el código de 6 dígitos de la sala.');
      return;
    }
    completarAsistencia({ codigo_manual: codigo });
  };

  const completarAsistencia = async (prueba: { qr_token?: string; codigo_manual?: string }) => {
    if (!asistenciaReserva) return;
    setScanning(true);
    try {
      const resp = await fetch('/api/reservas/check-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo_reserva: asistenciaReserva.code, ...prueba }),
      });

      const data = (await resp.json().catch(() => null)) as { error?: string } | null;

      if (!resp.ok) {
        setManualCodeError(data?.error || 'No fue posible registrar la asistencia.');
        // Muestra el motivo en la vista manual (también si venía del escaneo).
        setAsistModo('manual');
        return;
      }

      const nowIso = new Date().toISOString();
      setReservas((prev) =>
        prev.map((r) =>
          r.id === asistenciaReserva.id ? { ...r, attended: nowIso } : r
        )
      );
      setAsistModo('ok');
    } catch {
      setManualCodeError('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setScanning(false);
    }
  };

  // Escáner QR real (cámara + jsQR). Solo activo en la vista de check-in.
  useEffect(() => {
    if (view !== 'asist' || asistModo !== 'scan' || !asistenciaReserva) return;

    let cancelado = false;
    let stream: MediaStream | null = null;
    let raf = 0;

    const tick = () => {
      if (cancelado) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const imagen = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const codigo = jsQR(imagen.data, imagen.width, imagen.height);
          if (codigo?.data) {
            completarAsistencia({ qr_token: codigo.data });
            return;
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };

    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((s) => {
        if (cancelado) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          videoRef.current.play().catch(() => {});
        }
        raf = requestAnimationFrame(tick);
      })
      .catch(() => {
        setCameraError('No se pudo acceder a la cámara. Puedes ingresar el código manual impreso en la tarjeta de la sala.');
      });

    return () => {
      cancelado = true;
      cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (videoRef.current) videoRef.current.srcObject = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, asistModo, asistenciaReserva?.id]);

  // ---- CRUD: Editar y Eliminar reserva ----

  const abrirEdicion = (res: ReservaVisual) => {
    setEditando(res);
    setEditFecha(res.dateStr);
    setEditBloque(res.block);
    setEditProposito(res.purpose);
    setEditAsistentes(Math.max(1, res.attendees.length || 1));
    setEditError('');
    setEditGuardando(false);
  };

  const cerrarEdicion = () => {
    setEditando(null);
    setEditOcupacion({});
    setEditError('');
  };

  // Ocupación de la fecha en edición (excluye el bloque actual de la reserva).
  useEffect(() => {
    if (!editando || !editFecha) return;
    const controller = new AbortController();
    setEditCargando(true);
    fetch(`/api/reservas/ocupacion?fecha=${encodeURIComponent(editFecha)}&id_sala=${encodeURIComponent(editando.room)}`, {
      signal: controller.signal,
    })
      .then((resp) => {
        if (!resp.ok) throw new Error('Ocupación no disponible');
        return resp.json() as Promise<{ ocupacion?: OcupacionItem[] }>;
      })
      .then((data) => {
        const esMismoBloque = (item: OcupacionItem) =>
          item.id_sala === editando.room &&
          editFecha === editando.dateStr &&
          item.bloque_horario === editando.block;
        const next: Record<string, true> = {};
        for (const item of data.ocupacion ?? []) {
          if (item && typeof item.id_sala === 'string' && Number.isInteger(item.bloque_horario) && !esMismoBloque(item)) {
            next[claveOcupacion(editFecha, item.id_sala, item.bloque_horario)] = true;
          }
        }
        setEditOcupacion(next);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setEditOcupacion({});
      })
      .finally(() => {
        if (!controller.signal.aborted) setEditCargando(false);
      });
    return () => controller.abort();
  }, [editando, editFecha, editando?.room, editando?.dateStr, editando?.block]);

  const guardarEdicion = async () => {
    if (!editando || editBloque === null) return;
    const hoy = new Date();
    const fechaMaxima = toLocalDateStr(new Date(hoy.getFullYear(), hoy.getMonth() + 1, hoy.getDate()));
    if (editFecha > fechaMaxima) {
      setEditError('Solo se puede agendar dentro de los próximos 30 días.');
      return;
    }
    const sala = salas.find((s) => s.code === editando.room);
    if (editAsistentes < 1 || (sala && editAsistentes >= sala.cap)) {
      setEditError(`La cantidad de asistentes debe estar entre 1 y ${sala ? sala.cap - 1 : 30}.`);
      return;
    }
    setEditGuardando(true);
    setEditError('');
    try {
      const resp = await fetch('/api/reservas', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_reserva: editando.id,
          fecha: editFecha,
          bloque_horario: editBloque,
          cantidad_asistentes: editAsistentes,
          proposito: editProposito.trim() || editando.purpose,
        }),
      });
      const data = (await resp.json().catch(() => null)) as
        | {
            error?: string;
            id_reserva?: string;
            id_sala?: string;
            fecha?: string;
            bloque_horario?: number;
            proposito?: string;
          }
        | null;
      if (!resp.ok) {
        setEditError(data?.error || 'No fue posible guardar los cambios. Intenta nuevamente.');
        return;
      }
      setReservas((prev) =>
        prev.map((r) =>
          r.id === editando.id
            ? {
                ...r,
                dateStr: data?.fecha || editFecha,
                block: data?.bloque_horario ?? editBloque,
                purpose: data?.proposito || editProposito.trim() || r.purpose,
                attendees: Array.from({ length: editAsistentes }, (_, i) => r.attendees[i] || ''),
              }
            : r
        )
      );
      // Refresca la ocupación local de ambas fechas.
      setOcupacion((prev) => {
        const next = { ...prev };
        delete next[claveOcupacion(editando.dateStr, editando.room, editando.block)];
        next[claveOcupacion(editFecha, editando.room, editBloque)] = true;
        return next;
      });
      cerrarEdicion();
      showToast('Reserva actualizada');
    } catch {
      setEditError('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setEditGuardando(false);
    }
  };

  const eliminarReserva = async (res: ReservaVisual) => {
    if (!window.confirm(`¿Cancelar la reserva ${res.code} (${res.room}, ${res.dateStr})? Esta acción no se puede deshacer.`)) {
      return;
    }
    setEliminandoId(res.id);
    try {
      const resp = await fetch(`/api/reservas?id_reserva=${encodeURIComponent(String(res.id))}`, {
        method: 'DELETE',
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        showToast(data?.error || 'No fue posible eliminar la reserva.');
        return;
      }
      setReservas((prev) => prev.filter((r) => r.id !== res.id));
      setOcupacion((prev) => {
        const next = { ...prev };
        delete next[claveOcupacion(res.dateStr, res.room, res.block)];
        return next;
      });
      showToast('Reserva cancelada');
    } catch {
      showToast('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setEliminandoId(null);
    }
  };

  // Crear Sala (Admin)
  const nextAdminCode = useMemo(() => {
    const prefijo =
      tipos.find((t) => t.id === adminType)?.prefijo ??
      adminType.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3).padEnd(3, 'X');
    const existingSame = salas.filter((s) => s.type === adminType);
    const nextNum = existingSame.length + 1;
    // Mismo esquema que SalaFactory en el servidor (AAA-00 secuencial).
    return `${prefijo}-${nextNum.toString().padStart(2, '0')}`;
  }, [adminType, salas, tipos]);

  const handleCrearSala = async () => {
    if (!adminName.trim()) {
      setAdminMsg('Escribe un nombre para la sala.');
      return;
    }
    if (salas.some((s) => s.name.toLowerCase() === adminName.trim().toLowerCase())) {
      setAdminMsg('Ya existe una sala con ese nombre.');
      return;
    }

    const nuevaSala: SalaVisual = {
      code: nextAdminCode,
      type: adminType,
      name: adminName.trim(),
      cap: Number(adminCap),
      floor: Number(adminFloor),
      estado: 'activo',
    };

    try {
      const resp = await fetch('/api/salas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre_descriptivo: nuevaSala.name,
          tipo: nuevaSala.type,
          aforo: nuevaSala.cap,
          piso: nuevaSala.floor,
        }),
      });

      const data = (await resp.json().catch(() => null)) as
        | {
            error?: string;
            id_sala?: string;
            nombre_descriptivo?: string;
            tipo?: TipoSala;
            aforo?: number;
            piso?: number;
            qr_token?: string;
            codigo_manual?: string;
          }
        | null;

      if (!resp.ok) {
        setAdminMsg(data?.error || 'No fue posible crear la sala.');
        return;
      }

      const salaCreada: SalaVisual = {
        ...nuevaSala,
        code: data?.id_sala || nuevaSala.code,
        name: data?.nombre_descriptivo || nuevaSala.name,
        type: data?.tipo || nuevaSala.type,
        cap: data?.aforo ?? nuevaSala.cap,
        floor: data?.piso ?? nuevaSala.floor,
        qrToken: data?.qr_token,
        codigoManual: data?.codigo_manual,
      };

      setSalas([...salas, salaCreada]);
      setAdminName('');
      setAdminMsg('');
      showToast(`Sala creada: ${salaCreada.code}`);
      // Refrescar el módulo QR (la nueva sala ya trae QR/código manual)
      recargarQrSalas();
      openQrModal(salaCreada);
    } catch {
      setAdminMsg('No fue posible conectar con el servidor. Intenta nuevamente.');
    }
  };

  const openQrModal = async (room: SalaVisual) => {
    if (!room.qrToken || !room.codigoManual) {
      // Lista de salas no trae el secreto: se pide bajo demanda al admin.
      try {
        const resp = await fetch(`/api/salas/qr?id_sala=${encodeURIComponent(room.code)}`);
        const data = (await resp.json().catch(() => null)) as (SalaQR & { error?: string }) | null;
        if (!resp.ok || !data || !data.qr_token) {
          showToast(data?.error || 'No fue posible obtener los datos del QR');
          return;
        }
        await mostrarQrSala({
          id_sala: data.id_sala,
          nombre_descriptivo: data.nombre_descriptivo,
          tipo: data.tipo,
          aforo: data.aforo,
          piso: data.piso,
          estado_habilitacion: data.estado_habilitacion,
          qr_token: data.qr_token,
          codigo_manual: data.codigo_manual,
        });
      } catch {
        showToast('No fue posible obtener los datos del QR');
      }
      return;
    }
    await mostrarQrSala({
      id_sala: room.code,
      nombre_descriptivo: room.name,
      tipo: room.type,
      aforo: room.cap,
      piso: room.floor,
      estado_habilitacion: room.estado,
      qr_token: room.qrToken,
      codigo_manual: room.codigoManual,
    });
  };

  // Renderiza el modal (o cambia printSala) con los datos reales del QR.
  const mostrarQrSala = async (sala: SalaQR) => {
    try {
      const svg = await QRCode.toString(`RESERVA-SALAS|${sala.qr_token}`, {
        type: 'svg',
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' },
      });
      setQrModalData({ room: sala, qrSvg: svg });
    } catch {
      showToast('Error generando QR');
    }
  };

  // Descarga/Impresión desde el modal o desde el módulo QR de salas.
  const descargarQrPng = async (sala: SalaQR) => {
    try {
      const dataUrl = await QRCode.toDataURL(`RESERVA-SALAS|${sala.qr_token}`, {
        width: 640,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' },
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `QR-${sala.id_sala}.png`;
      a.click();
    } catch {
      showToast('No fue posible generar el PNG');
    }
  };

  const descargarQrSvg = async (sala: SalaQR) => {
    try {
      const svg = await QRCode.toString(`RESERVA-SALAS|${sala.qr_token}`, {
        type: 'svg',
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' },
      });
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `QR-${sala.id_sala}.svg`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast('No fue posible generar el SVG');
    }
  };

  // Recarga el módulo QR (normalmente al entrar a la pestaña)
  const recargarQrSalas = async () => {
    setQrSalasCargando(true);
    setQrSalasError('');
    try {
      const resp = await fetch('/api/salas/qr');
      const data = (await resp.json().catch(() => null)) as (SalaQR[] & { error?: string }) | { error?: string } | null;
      if (!resp.ok) {
        setQrSalasError((data as { error?: string })?.error || 'No fue posible cargar los QR de salas');
        return;
      }
      setQrSalas(Array.isArray(data) ? (data as SalaQR[]) : []);
    } catch {
      setQrSalasError('No fue posible conectar con el servidor');
    } finally {
      setQrSalasCargando(false);
    }
  };

  // La pestaña QR carga sus datos al activarse
  useEffect(() => {
    if (adminTab === 'qr' && currentUser?.rol === 'administrador') {
      recargarQrSalas();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminTab, currentUser?.rol]);

  useEffect(() => {
    if (adminTab !== 'dashboard') return;
    let cancel = false;
    setDashboardCargando(true);
    fetch('/api/dashboard')
      .then(async (res) => (res.ok ? await res.json() : null))
      .then((data) => { if (!cancel) setDashboard(data); })
      .catch(() => { if (!cancel) setDashboard(null); })
      .finally(() => { if (!cancel) setDashboardCargando(false); });
    return () => { cancel = true; };
  }, [adminTab]);

  // Impresión de la tarjeta QR (área print-only en el DOM)
  useEffect(() => {
    if (!printSala) return;
    const onAfter = () => setPrintSala(null);
    window.addEventListener('afterprint', onAfter);
    const t = window.setTimeout(() => window.print(), 80);
    return () => {
      window.removeEventListener('afterprint', onAfter);
      window.clearTimeout(t);
    };
  }, [printSala]);

  // ---- Gestión de salas (solo administrador) ----

  const abrirEdicionSala = (sala: SalaVisual) => {
    setEditSala(sala);
    setEditSalaNombre(sala.name);
    setEditSalaCap(sala.cap);
    setEditSalaPiso(sala.floor);
    setEditSalaEstado(sala.estado);
    setEditSalaError('');
    setEditSalaGuardando(false);
  };

  const cerrarEdicionSala = () => {
    setEditSala(null);
    setEditSalaError('');
  };

  const guardarEdicionSala = async () => {
    if (!editSala) return;
    if (!editSalaNombre.trim()) {
      setEditSalaError('El nombre no puede estar vacío.');
      return;
    }
    if (!(editSalaCap > 0)) {
      setEditSalaError('La capacidad debe ser mayor a 0.');
      return;
    }
    if (!(editSalaPiso >= 1 && editSalaPiso <= 9)) {
      setEditSalaError('El piso debe estar entre 1 y 9.');
      return;
    }
    setEditSalaGuardando(true);
    setEditSalaError('');
    try {
      const resp = await fetch('/api/salas', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_sala: editSala.code,
          nombre_descriptivo: editSalaNombre.trim(),
          aforo: editSalaCap,
          piso: editSalaPiso,
          estado_habilitacion: editSalaEstado,
        }),
      });
      const data = (await resp.json().catch(() => null)) as
        | {
            error?: string;
            nombre_descriptivo?: string;
            aforo?: number;
            piso?: number;
            estado_habilitacion?: EstadoHabilitacion;
          }
        | null;
      if (!resp.ok) {
        setEditSalaError(data?.error || 'No fue posible guardar los cambios. Intenta nuevamente.');
        return;
      }
      setSalas((prev) =>
        prev.map((s) =>
          s.code === editSala.code
            ? {
                ...s,
                name: data?.nombre_descriptivo || editSalaNombre.trim(),
                cap: data?.aforo ?? editSalaCap,
                floor: data?.piso ?? editSalaPiso,
                estado: data?.estado_habilitacion || editSalaEstado,
              }
            : s
        )
      );
      cerrarEdicionSala();
      showToast('Sala actualizada');
    } catch {
      setEditSalaError('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setEditSalaGuardando(false);
    }
  };

  const eliminarSala = async (sala: SalaVisual) => {
    if (!window.confirm(`¿Eliminar la sala ${sala.code} - ${sala.name}? Esta acción no se puede deshacer.`)) {
      return;
    }
    setEliminandoSalaCode(sala.code);
    try {
      const resp = await fetch(`/api/salas?id_sala=${encodeURIComponent(sala.code)}`, {
        method: 'DELETE',
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        showToast(data?.error || 'No fue posible eliminar la sala.');
        return;
      }
      setSalas((prev) => prev.filter((s) => s.code !== sala.code));
      showToast('Sala eliminada');
    } catch {
      showToast('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setEliminandoSalaCode(null);
    }
  };

  // ---- Gestión de tipos de sala (solo administrador) ----

  const toggleTipoExpandir = (id: string) =>
    setTiposExpandidos((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });

  const recargarTipos = async () => {
    try {
      const resp = await fetch('/api/tipos-sala');
      if (!resp.ok) return;
      const data = await resp.json();
      if (Array.isArray(data) && data.length > 0) setTipos(data);
    } catch {
      // Silencioso: se mantiene el catálogo actual.
    }
  };

  const limpiarFormularioTipo = () => {
    setTipoEditandoId(null);
    setTipoNombre('');
    setTipoPrefijo('');
    setTipoAforo(30);
    setTipoColor('#5B9BD5');
    setTipoOrden(0);
    setTipoMsg('');
  };

  const editarTipo = (t: TipoSalaDef) => {
    setTipoEditandoId(t.id);
    setTipoNombre(t.nombre);
    setTipoPrefijo(t.prefijo);
    setTipoAforo(t.aforo_sugerido);
    setTipoColor(t.color);
    setTipoOrden(t.orden);
    setTipoMsg('');
  };

  const guardarTipo = async () => {
    const nombre = tipoNombre.trim();
    const prefijo = tipoPrefijo.trim().toUpperCase();
    if (!nombre) {
      setTipoMsg('Escribe un nombre para el tipo de sala.');
      return;
    }
    if (!/^[A-Za-z]{2,5}$/.test(prefijo)) {
      setTipoMsg('El prefijo debe tener entre 2 y 5 letras (ej: LAB).');
      return;
    }
    if (!(tipoAforo > 0)) {
      setTipoMsg('El aforo sugerido debe ser mayor a 0.');
      return;
    }

    setTipoGuardando(true);
    setTipoMsg('');
    const esEdicion = tipoEditandoId !== null;
    try {
      const resp = await fetch('/api/tipos-sala', {
        method: esEdicion ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          esEdicion
            ? {
                id: tipoEditandoId,
                nombre,
                prefijo,
                aforo_sugerido: tipoAforo,
                color: tipoColor,
                orden: tipoOrden,
              }
            : {
                nombre,
                prefijo,
                aforo_sugerido: tipoAforo,
                color: tipoColor,
                orden: tipoOrden,
              }
        ),
      });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        setTipoMsg(data?.error || 'No fue posible guardar el tipo de sala.');
        return;
      }
      showToast(esEdicion ? 'Tipo de sala actualizado' : 'Tipo de sala creado');
      limpiarFormularioTipo();
      await recargarTipos();
    } catch {
      setTipoMsg('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setTipoGuardando(false);
    }
  };

  const eliminarTipo = async (t: TipoSalaDef) => {
    if (!window.confirm(`¿Eliminar el tipo de sala '${t.nombre}' (${t.prefijo})? Esta acción no se puede deshacer.`)) {
      return;
    }
    setTipoEliminandoId(t.id);
    try {
      const resp = await fetch(`/api/tipos-sala?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      if (!resp.ok) {
        // El servidor explica por qué no se puede eliminar (reservas activas o salas asociadas).
        setTipoMsg(data?.error || 'No fue posible eliminar el tipo de sala.');
        return;
      }
      showToast('Tipo de sala eliminado');
      if (tipoEditandoId === t.id) limpiarFormularioTipo();
      await recargarTipos();
    } catch {
      setTipoMsg('No fue posible conectar con el servidor. Intenta nuevamente.');
    } finally {
      setTipoEliminandoId(null);
    }
  };

  // Permisos según Rol detectado
  const userRol = currentUser?.rol || 'alumno';
  const esAdmin = userRol === 'administrador';
  const esEncargado = userRol === 'encargado_administrativo';
  const esStaff = esAdmin || esEncargado;

  return (
    <main>
      {/* Barra Superior */}
      <header className="top">
        <div className="wrap">
          <div className="bar1">
            <div className="brand cursor-pointer" onClick={() => { setView('reservar'); setStep(0); }}>
              <span className="brand-logo-wrap">
                <Image
                  src="/logo-cabecera.png"
                  alt="ÁGORA — Reserva de Espacios"
                  width={502}
                  height={251}
                  className="brand-logo"
                  priority
                />
              </span>
            </div>

            <div className="tools">
              {currentUser ? (
                <div className="flex items-center gap-2">
                  <div className="text-right hidden sm:block">
                    <span className="block text-xs font-semibold leading-tight">{currentUser.nombre_completo}</span>
                    <span className="block text-[11px] text-gray-400 capitalize">
                      {currentUser.rol?.replace('_', ' ')}
                    </span>
                  </div>
                  <button
                    className="role text-xs"
                    type="button"
                    onClick={handleLogout}
                    title="Cerrar Sesión"
                  >
                    Salir ✕
                  </button>
                </div>
              ) : (
                <button className="role text-xs font-semibold text-red-600" type="button" onClick={() => setCurrentUser(null)}>
                  Iniciar Sesión
                </button>
              )}

              <button
                className="iconbtn"
                type="button"
                onClick={toggleTheme}
                aria-label="Cambiar tema"
              >
                {theme === 'dark' ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <circle cx="12" cy="12" r="4" />
                    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          {/* Navegación por Pestañas según Rol del Usuario */}
          {currentUser && (
            <nav className="tabs" aria-label="Secciones">
              <button
                type="button"
                onClick={() => { setView('reservar'); setStep(0); }}
                aria-current={view === 'reservar' ? 'page' : undefined}
              >
                Reservar
              </button>

              <button
                type="button"
                onClick={() => setView('mis')}
                aria-current={view === 'mis' || view === 'asist' ? 'page' : undefined}
              >
                Mis reservas
              </button>

              {/* Vista exclusiva Encargado Administrativo */}
              {esEncargado && (
                <button
                  type="button"
                  onClick={() => { setView('reserva-tercero'); setStep(0); }}
                  aria-current={view === 'reserva-tercero' ? 'page' : undefined}
                >
                  🛡️ Reserva para Estudiante
                </button>
              )}

              {/* Vista exclusiva Administrador */}
              {esAdmin && (
                <button
                  type="button"
                  onClick={() => setView('admin')}
                  aria-current={view === 'admin' ? 'page' : undefined}
                >
                  Gestión Salas
                </button>
              )}
            </nav>
          )}
        </div>
      </header>

      <div className="wrap">
        {/* ============================================================== */}
        {/* MODAL DE LOGIN SI NO HAY SESIÓN ACTIVA */}
        {/* ============================================================== */}
        {!currentUser && (
          <div className="min-h-[calc(100vh-140px)] flex items-center justify-center py-10 px-4">
            <div className="card shadow-lg w-full max-w-md p-8 border border-slate-200/80">
              <div className="text-center mb-6">
                <div className="login-logo-wrap">
                  <Image
                    src="/logo-portada.png"
                    alt="ÁGORA — Reserva de Espacios"
                    width={500}
                    height={500}
                    className="login-logo"
                    priority
                  />
                </div>
                <h1 className="title" style={{ margin: '4px 0 6px', fontSize: 28 }}>Acceso Institucional</h1>
                <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>
                  Portal de Reservas e Infraestructura
                </p>
              </div>

              <form onSubmit={handleLogin}>
                <label className="label" htmlFor="logId" style={{ marginTop: 0 }}>
                  RUT o Correo Institucional
                </label>
                <input
                  id="logId"
                  className="in"
                  value={loginId}
                  onChange={(e) => setLoginId(formatearIdentificadorLogin(e.target.value))}
                  placeholder="Ej: 12.345.678-5"
                  autoComplete="off"
                  name="rs-identifier"
                  inputMode="text"
                  spellCheck={false}
                  autoCapitalize="off"
                  required
                />
                <p className="hint" style={{ textAlign: 'left', marginTop: 8 }}>
                  También puedes ingresar con tu correo institucional
                </p>

                <label className="label" htmlFor="logPass">
                  Contraseña
                </label>
                <input
                  id="logPass"
                  type="password"
                  className="in"
                  value={loginPass}
                  onChange={(e) => setLoginPass(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  name="rs-credential"
                  spellCheck={false}
                  autoCapitalize="off"
                  required
                />

                {loginError && <p className="msg" role="alert">{loginError}</p>}

                <button
                  className="btn primary"
                  type="submit"
                  style={{ width: '100%', marginTop: 18, height: 48, fontSize: 16 }}
                  disabled={loginLoading}
                >
                  {loginLoading ? 'Ingresando...' : 'Ingresar al Sistema'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* VISTAS PARA USUARIO AUTENTICADO */}
        {/* ============================================================== */}
        {currentUser && (
          <>
            {/* ============================================================== */}
            {/* VISTA: RESERVA PARA ESTUDIANTES (ENCARGADO ADMINISTRATIVO) */}
            {/* ============================================================== */}
            {view === 'reserva-tercero' && esEncargado && (
              <div style={{ marginTop: 20 }}>
                <div className="card" style={{ marginBottom: 20, borderLeft: '4px solid var(--accent)' }}>
                  <h2 className="title" style={{ margin: 0 }}>🛡️ Reserva Asistida para Estudiante</h2>
                  <p style={{ color: 'var(--muted)', fontSize: 13, margin: '4px 0 14px' }}>
                    Módulo presencial para que el Encargado Administrativo (<b>{currentUser.nombre_completo}</b>) asigne una sala en nombre de un estudiante. El registro se almacenará en la bitácora administrativa de auditoría.
                  </p>

                  <label className="label" htmlFor="rut_tercero" style={{ marginTop: 0 }}>
                    RUT del Estudiante Beneficiario
                  </label>
                  <div className="field">
                    <input
                      id="rut_tercero"
                      className="in"
                      value={estudianteRut}
                      onChange={(e) => {
                        setEstudianteRut(fmtRut(e.target.value));
                        setEstudianteMsg('');
                      }}
                      placeholder="12.345.678-5"
                      maxLength={12}
                    />
                    <button className="btn primary" type="button" onClick={handleValidarEstudianteTercero}>
                      Verificar Estudiante
                    </button>
                  </div>
                  {estudianteMsg && (
                    <p style={{ fontSize: 13, marginTop: 6, fontWeight: 500, color: estudianteValido ? 'var(--ok)' : 'var(--err)' }}>
                      {estudianteMsg}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* WIZARD DE RESERVA (4 PASOS) */}
            {/* ============================================================== */}
            {(view === 'reservar' || view === 'reserva-tercero') && (
              <div>
                {step <= 3 && (
                  <ol className="steps" aria-label="Progreso">
                    {['Espacio', 'Horario', 'Sala', 'Asistentes'].map((label, idx) => {
                      const isDone = step > idx;
                      const isCur = step === idx;
                      return (
                        <li key={label} className={isDone ? 'done' : isCur ? 'cur' : ''}>
                          <button
                            type="button"
                            onClick={() => setStep(idx)}
                            disabled={idx > step}
                            aria-current={isCur ? 'step' : undefined}
                          >
                            <b>{idx + 1}</b>
                            {label}
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                )}

                <div className="main">
                  <div>
                    {/* Panel 0: Tipo de Espacio */}
                    {step === 0 && (
                      <section className="panel on">
                        <span className="label">Tipo de espacio</span>
                        <div className="types">
                          {tipos.map((x) => (
                            <button
                              key={x.id}
                              type="button"
                              className="type"
                              style={{ '--c': x.color } as React.CSSProperties}
                              aria-pressed={selectedType === x.id}
                              onClick={() => handleSelectType(x.id)}
                            >
                              <span className="tag">{x.prefijo}</span>
                              <strong>{x.nombre}</strong>
                            </button>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Panel 1: Horario (Días y Bloques 0-17) */}
                    {step === 1 && (
                      <section className="panel on">
                        <span className="label">Día</span>
                        <div className="days-nav">
                          <button type="button" className="week-nav" aria-label="Semana anterior" disabled={weekStartIdx === 0} onClick={() => setWeekStartIdx(Math.max(0, weekStartIdx - 7))}>‹</button>
                          <div className="days">
                          {visibleDays.map((d, visibleIdx) => {
                            const i = weekStartIdx + visibleIdx;
                            const domingo = d.getDay() === 0;
                            const diaSem = d
                              .toLocaleDateString('es-CL', { weekday: 'short' })
                              .replace('.', '');
                            return (
                              <button
                                key={i}
                                type="button"
                                className="day"
                                aria-pressed={selectedDayIdx === i}
                                disabled={domingo}
                                onClick={() => {
                                  setSelectedDayIdx(i);
                                  setSelectedBlock(null);
                                }}
                              >
                                <small>{diaSem}</small>
                                <b className="num">{d.getDate()}</b>
                              </button>
                            );
                          })}
                          </div>
                          <button type="button" className="week-nav" aria-label="Semana siguiente" disabled={weekStartIdx + 7 >= days.length} onClick={() => setWeekStartIdx(weekStartIdx + 7)}>›</button>
                        </div>

                        {ocupacionCargando && (
                          <p className="center" style={{ color: 'var(--muted)', margin: '0 0 12px' }}>
                            Cargando disponibilidad…
                          </p>
                        )}
                        {gruposDelDia(days[selectedDayIdx]?.getDay() === 6).map(([name, start, end]) => (
                          <div key={name} className="group">
                            <h3>{name}</h3>
                            <div className="blocks">
                              {Array.from({ length: end - start + 1 }, (_, k) => start + k).map(
                                (blk) => {
                                  const bInfo = BLOQUES_HORARIOS[blk];
                                  const day = days[selectedDayIdx];
                                  const bloquePasado = bloqueIniciado(toLocalDateStr(day), blk);
                                  const hayLibres = salas.some(
                                    (r) => r.type === selectedType && r.estado === 'activo' && isRoomFree(r, day, blk)
                                  );
                                  return (
                                    <button
                                      key={blk}
                                      type="button"
                                      className="blk"
                                      aria-pressed={selectedBlock === blk}
                                      disabled={ocupacionCargando || !hayLibres || bloquePasado}
                                      onClick={() => handleSelectBlock(blk)}
                                    >
                                      {bInfo.inicio} – {bInfo.fin}
                                    </button>
                                  );
                                }
                              )}
                            </div>
                          </div>
                        ))}

                        {/* Sugerencia: próximo bloque hoy disponible para este tipo */}
                        {proximoBloqueDisponible !== null ? (
                          <p className="hint-proximo">
                            Próximo disponible hoy: {BLOQUES_HORARIOS[proximoBloqueDisponible].inicio} – {BLOQUES_HORARIOS[proximoBloqueDisponible].fin}
                            {selectedBlock !== proximoBloqueDisponible && (
                              <>
                                {' '}
                                <button
                                  type="button"
                                  className="hint-proximo-btn"
                                  onClick={() => handleSelectBlock(proximoBloqueDisponible)}
                                >
                                  Ir al bloque →
                                </button>
                              </>
                            )}
                          </p>
                        ) : (
                          <p className="hint-proximo">
                            No hay salas de este tipo disponibles hoy. Prueba con otro día o tipo de sala.
                          </p>
                        )}
                      </section>
                    )}

                    {/* Panel 2: Salas Disponibles */}
                    {step === 2 && (
                      <section className="panel on">
                        <span className="label">Salas disponibles</span>
                        {freeRooms.length > 0 ? (
                          <div className="rooms">
                            {freeRooms.map((r) => {
                              const tDef = tipos.find((t) => t.id === r.type);
                              return (
                                <button
                                  key={r.code}
                                  type="button"
                                  className="room"
                                  style={{ '--c': tDef?.color } as React.CSSProperties}
                                  aria-pressed={selectedRoomCode === r.code}
                                  onClick={() => handleSelectRoom(r.code)}
                                >
                                  <span className="tag">{r.code}</span>
                                  <h3>{r.name}</h3>
                                  <p className="num">
                                    {r.cap} personas · Piso {r.floor}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="empty">
                            <p style={{ margin: '0 0 10px' }}>No quedan salas libres a esta hora.</p>
                            {proximoBloqueDisponible !== null ? (
                              <p className="hint" style={{ margin: 0 }}>
                                Próximo bloque disponible hoy: {BLOQUES_HORARIOS[proximoBloqueDisponible].inicio} – {BLOQUES_HORARIOS[proximoBloqueDisponible].fin}{' '}
                                <button
                                  type="button"
                                  className="hint-proximo-btn"
                                  onClick={() => {
                                    setSelectedBlock(proximoBloqueDisponible);
                                    setSelectedRoomCode(null);
                                    setStep(1);
                                  }}
                                >
                                  Volver y elegir →
                                </button>
                              </p>
                            ) : (
                              <p className="hint" style={{ margin: 0 }}>
                                Sin disponibilidad hoy para este tipo; prueba con otro día o tipo de sala.
                              </p>
                            )}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Panel 3: Asistentes y Motivo */}
                    {step === 3 && (
                      <section className="panel on">
                        <label className="label" htmlFor="rut_asistente" style={{ marginTop: 20 }}>
                          RUT de asistentes institucionales
                        </label>
                        <div className="field">
                          <input
                            id="rut_asistente"
                            value={rutInput}
                            onChange={(e) => {
                              setRutInput(fmtRut(e.target.value));
                              setRutMsg('');
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddRut();
                              }
                            }}
                            autoComplete="off"
                            placeholder="12.345.678-5"
                            maxLength={12}
                            className={`in ${rutMsg ? 'bad' : ''}`}
                            disabled={validatingRut}
                          />
                          <button className="btn" type="button" onClick={handleAddRut} disabled={validatingRut}>
                            {validatingRut ? 'Validando...' : 'Agregar'}
                          </button>
                        </div>
                        {rutMsg && <p className="msg" role="alert">{rutMsg}</p>}

                        <ul className="chips">
                          <li className="chip me">
                            {view === 'reserva-tercero' && estudianteValido
                              ? `Estudiante: ${estudianteValido.nombre_completo}`
                              : `Titular: ${currentUser.nombre_completo}`}
                          </li>
                          {attendees.map((rut, i) => (
                            <li key={i} className="chip">
                              {nombresAsistentes[rut] ? `${nombresAsistentes[rut]} (${rut})` : rut}
                              <button
                                type="button"
                                onClick={() => handleRemoveRut(i)}
                                aria-label={`Quitar ${rut}`}
                              >
                                ×
                              </button>
                            </li>
                          ))}
                        </ul>

                        {selectedRoom && (
                          <p className="count num">
                            {attendees.length + 1} / {selectedRoom.cap} personas permitidas
                          </p>
                        )}

                        <span className="label">Motivo de reserva</span>
                        <div className="row">
                          {PURPOSES.map((p) => (
                            <button
                              key={p}
                              type="button"
                              className="pill"
                              aria-pressed={selectedPurpose === p}
                              onClick={() => setSelectedPurpose(p)}
                            >
                              {p}
                            </button>
                          ))}
                        </div>

                        <label className="label" htmlFor="detail">
                          Detalle <small>Opcional</small>
                        </label>
                        <textarea
                          id="detail"
                          maxLength={100}
                          value={detail}
                          onChange={(e) => setDetail(e.target.value)}
                          placeholder="Ej: Preparación de proyecto de título / Taller práctico"
                        />
                      </section>
                    )}

                    {/* Panel 4: Reserva Confirmada */}
                    {step === 4 && lastBooking && (
                      <section className="panel on">
                        <div className="card" style={{ marginTop: 20 }}>
                          <div className="ticks">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M5 12.5l4.5 4.5L19 7.5" />
                            </svg>
                          </div>
                          <h2 className="title">Reserva confirmada</h2>
                          <dl className="facts">
                            <div>
                              <dt>Código</dt>
                              <dd className="num font-bold text-red-600">{lastBooking.code}</dd>
                            </div>
                            <div>
                              <dt>Titular</dt>
                              <dd>{lastBooking.userRut}</dd>
                            </div>
                            <div>
                              <dt>Sala</dt>
                              <dd>{salas.find((s) => s.code === lastBooking.room)?.name} · {lastBooking.room}</dd>
                            </div>
                            <div>
                              <dt>Horario</dt>
                              <dd className="num">
                                {lastBooking.dateStr} · {BLOQUES_HORARIOS[lastBooking.block].inicio} – {BLOQUES_HORARIOS[lastBooking.block].fin}
                              </dd>
                            </div>
                          </dl>

                          <div className="msgcard">
                            Tu reserva está lista. Al llegar a la sala, escanea el código QR o ingresa el código manual de 6 dígitos para registrar tu asistencia.
                          </div>

                          <div className="row">
                            <button
                              className="btn primary"
                              type="button"
                              onClick={() => openAsistencia(lastBooking)}
                            >
                              Confirmar asistencia (QR)
                            </button>
                            <button className="btn" type="button" onClick={resetFlow}>
                              Nueva reserva
                            </button>
                          </div>
                        </div>
                      </section>
                    )}

                    {/* Barra Inferior Sticky */}
                    {step >= 1 && step <= 3 && (
                      <div className="bar">
                        <div className="in2">
                          <button className="btn" type="button" onClick={() => setStep(step - 1)}>
                            Atrás
                          </button>
                          <p>
                            {step === 1 && selectedType && tipos.find((t) => t.id === selectedType)?.nombre}
                            {step === 2 && selectedBlock !== null && `${days[selectedDayIdx].toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' })} · ${BLOQUES_HORARIOS[selectedBlock].inicio}`}
                            {step === 3 && selectedRoom && `${selectedRoom.name} · ${BLOQUES_HORARIOS[selectedBlock!].inicio}`}
                          </p>
                          {step === 3 && (
                            <button
                              className="btn primary"
                              type="button"
                              disabled={!selectedPurpose}
                              onClick={handleConfirmReserva}
                            >
                              Confirmar
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Aside Resumen Lateral */}
                  <aside className="sum" aria-label="Resumen">
                    <dl>
                      {view === 'reserva-tercero' && (
                        <div>
                          <dt>Estudiante</dt>
                          <dd className={estudianteValido ? '' : 'e'}>
                            {estudianteValido ? estudianteValido.nombre_completo : 'Pendiente'}
                          </dd>
                        </div>
                      )}
                      <div>
                        <dt>Espacio</dt>
                        <dd className={selectedType ? '' : 'e'}>
                          {selectedType ? tipos.find((t) => t.id === selectedType)?.nombre : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt>Horario</dt>
                        <dd className={selectedBlock !== null ? '' : 'e'}>
                          {selectedBlock !== null
                            ? `${days[selectedDayIdx].toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' })} · ${BLOQUES_HORARIOS[selectedBlock].inicio} – ${BLOQUES_HORARIOS[selectedBlock].fin}`
                            : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt>Sala</dt>
                        <dd className={selectedRoom ? '' : 'e'}>
                          {selectedRoom ? `${selectedRoom.name} · ${selectedRoom.code}` : '—'}
                        </dd>
                      </div>
                    </dl>
                  </aside>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* VISTA: MIS RESERVAS */}
            {/* ============================================================== */}
            {view === 'mis' && (
              <div>
                <h1 className="title">Mis reservas</h1>
                <ul className="list" style={{ marginTop: 16, paddingBottom: 32 }}>
                  {reservas.length > 0 ? (
                    reservas.map((r) => {
                      const room = salas.find((s) => s.code === r.room);
                      const tDef = tipos.find((t) => t.id === room?.type);
                      return (
                        <li key={r.id} className="item">
                          <div>
                            <h3>
                              {room?.name || r.room}{' '}
                              <span className="tag" style={{ '--c': tDef?.color, marginLeft: 6 } as React.CSSProperties}>
                                {r.room}
                              </span>
                            </h3>
                            <p className="num">
                              {r.dateStr} · {BLOQUES_HORARIOS[r.block]?.inicio} – {BLOQUES_HORARIOS[r.block]?.fin} · Código: <b>{r.code}</b>
                            </p>
                            {r.estado === 'cancelada' ? (
                              <span className="state num">Cancelada</span>
                            ) : r.estado === 'no_asistio' ? (
                              <span className="state warn num">No asististe</span>
                            ) : r.attended ? (
                              <span className="state ok num">
                                Asistencia registrada {new Date(r.attended).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            ) : (
                              <span className="state">Por confirmar</span>
                            )}
                          </div>
                          {/* TEMPORALMENTE OCULTO a petición del cliente (2026-11-25).
                              El endpoint GET /api/reservas/ics sigue disponible.
                              Para reactivar, descomentar este bloque.
                          {r.estado !== 'cancelada' && (
                            <button
                              className="btn sm"
                              type="button"
                              title="Descargar evento .ics para tu calendario"
                              onClick={async () => {
                                try {
                                  const resp = await fetch(`/api/reservas/ics?id_reserva=${encodeURIComponent(r.id)}`);
                                  if (!resp.ok) {
                                    showToast('No se pudo generar el calendario');
                                    return;
                                  }
                                  const blob = await resp.blob();
                                  const url = URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = `reserva-${r.code}.ics`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                  showToast('Evento descargado — ábrelo para agregarlo a tu calendario');
                                } catch {
                                  showToast('No se pudo descargar el evento');
                                }
                              }}
                            >
                              Agregar a calendario
                            </button>
                          )}
                          */}
                          {r.estado === 'confirmada' && !r.attended && (
                            <div className="row" style={{ gap: 8 }}>
                              <button
                                className="btn sm primary"
                                type="button"
                                onClick={() => openAsistencia(r)}
                              >
                                Confirmar asistencia
                              </button>
                              <button
                                className="btn sm"
                                type="button"
                                onClick={() => abrirEdicion(r)}
                              >
                                Editar
                              </button>
                              <button
                                className="btn sm danger"
                                type="button"
                                disabled={eliminandoId === r.id}
                                onClick={() => eliminarReserva(r)}
                              >
                                {eliminandoId === r.id ? 'Cancelando…' : 'Cancelar reserva'}
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })
                  ) : (
                    <li className="empty">Aún no tienes reservas registradas.</li>
                  )}
                </ul>
              </div>
            )}

            {/* ============================================================== */}
            {/* VISTA: ASISTENCIA (CHECK-IN QR / MANUAL) */}
            {/* ============================================================== */}
            {view === 'asist' && asistenciaReserva && (
              <div>
                <button className="back" type="button" onClick={() => setView('mis')}>
                  ← Volver a Mis reservas
                </button>
                <div style={{ maxWidth: 420, margin: '0 auto', paddingBottom: 32 }}>
                  <h1 className="title center">
                    {salas.find((s) => s.code === asistenciaReserva.room)?.name || asistenciaReserva.room}
                  </h1>
                  <p className="center" style={{ margin: 0, color: 'var(--muted)' }}>
                    {asistenciaReserva.dateStr} · {BLOQUES_HORARIOS[asistenciaReserva.block]?.inicio} – {BLOQUES_HORARIOS[asistenciaReserva.block]?.fin}
                  </p>

                  {asistModo === 'scan' && (
                    <div>
                      <div className="qr-scanner">
                        <video ref={videoRef} playsInline muted autoPlay />
                        <canvas ref={canvasRef} hidden />
                        <div className="qr-reticle" aria-hidden="true" />
                        <p className="qr-scanner-hint">Apunta la cámara al QR de la sala</p>
                      </div>
                      {cameraError && (
                        <p className="msg" role="alert">{cameraError}</p>
                      )}
                      {scanning && !cameraError && <p className="hint center">Validando QR…</p>}
                      <p className="center" style={{ margin: '14px 0 0' }}>
                        <button
                          className="pill dash"
                          type="button"
                          onClick={() => setAsistModo('manual')}
                        >
                          No puedo usar la cámara
                        </button>
                      </p>
                    </div>
                  )}

                  {asistModo === 'manual' && (
                    <div>
                      <label className="label" htmlFor="mcode">
                        Código de 6 dígitos de la sala
                      </label>
                      <div className="field">
                        <input
                          id="mcode"
                          className="num"
                          inputMode="numeric"
                          maxLength={6}
                          placeholder="000000"
                          autoComplete="off"
                          value={manualCodeInput}
                          onChange={(e) => {
                            setManualCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                            setManualCodeError('');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleManualCodeSubmit();
                          }}
                        />
                        <button className="btn primary" type="button" onClick={handleManualCodeSubmit}>
                          Confirmar
                        </button>
                      </div>
                      {manualCodeError && (
                        <p className="msg" role="alert">
                          {manualCodeError}
                        </p>
                      )}
                      <p className="center" style={{ margin: '6px 0 0' }}>
                        <button
                          className="pill dash"
                          type="button"
                          onClick={() => setAsistModo('scan')}
                        >
                          Usar la cámara
                        </button>
                      </p>
                      <p className="hint">
                        El código impreso en la tarjeta de la sala (6 dígitos).
                      </p>
                    </div>
                  )}

                  {asistModo === 'ok' && (
                    <div className="card center">
                      <div className="ticks" style={{ margin: '0 auto 10px' }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M5 12.5l4.5 4.5L19 7.5" />
                        </svg>
                      </div>
                      <h2 className="title">Asistencia confirmada</h2>
                      <p style={{ margin: '0 0 16px', color: 'var(--muted)' }}>
                        Tu asistencia quedó registrada.
                      </p>
                      <button className="btn primary" type="button" onClick={() => setView('mis')}>
                        Listo
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* VISTA: ADMIN - GESTIÓN Y CREACIÓN DE SALAS */}
            {/* ============================================================== */}
            {view === 'admin' && esAdmin && (
              <div>
                <h1 className="title">Gestión de Salas e Infraestructura</h1>
                <div className="admin-tabs" role="tablist" aria-label="Secciones de administración">
                  <button
                    type="button"
                    role="tab"
                    id="tab-admin-crear"
                    aria-selected={adminTab === 'crear'}
                    aria-controls="panel-admin-crear"
                    className={adminTab === 'crear' ? 'on' : ''}
                    onClick={() => setAdminTab('crear')}
                  >
                    Crear sala
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-admin-gestionar"
                    aria-selected={adminTab === 'gestionar'}
                    aria-controls="panel-admin-gestionar"
                    className={adminTab === 'gestionar' ? 'on' : ''}
                    onClick={() => setAdminTab('gestionar')}
                  >
                    Gestionar salas
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-admin-qr"
                    aria-selected={adminTab === 'qr'}
                    aria-controls="panel-admin-qr"
                    className={adminTab === 'qr' ? 'on' : ''}
                    onClick={() => setAdminTab('qr')}
                  >
                    QR de salas
                  </button>
                  <button
                    type="button"
                    role="tab"
                    id="tab-admin-tipos"
                    aria-selected={adminTab === 'tipos'}
                    aria-controls="panel-admin-tipos"
                    className={adminTab === 'tipos' ? 'on' : ''}
                    onClick={() => setAdminTab('tipos')}
                  >
                    Tipos de sala
                  </button>
                  {esStaff && (
                    <button
                      type="button"
                      role="tab"
                      id="tab-admin-dashboard"
                      aria-selected={adminTab === 'dashboard'}
                      aria-controls="panel-admin-dashboard"
                      className={adminTab === 'dashboard' ? 'on' : ''}
                      onClick={() => setAdminTab('dashboard')}
                    >
                      Dashboard
                    </button>
                  )}
                </div>
                {adminTab === 'dashboard' && esStaff && (
                  <div id="panel-admin-dashboard" role="tabpanel" aria-labelledby="tab-admin-dashboard" className="admin dashboard" style={{ marginTop: 12 }}>
                    {dashboardCargando && <p className="hint">Cargando indicadores…</p>}
                    {!dashboardCargando && !dashboard && <p className="hint">No fue posible cargar los indicadores.</p>}
                    {!dashboardCargando && dashboard && (
                      <>
                        <section className="card">
                          <h2 className="subtitle">Ocupación de la semana</h2>
                          <p className="hint num">
                            {dashboard.ocupacion.desde} → {dashboard.ocupacion.hasta} · {dashboard.ocupacion.salasActivas} salas activas
                          </p>
                          <div className="dash-bars">
                            {dashboard.ocupacion.porDia.length ? dashboard.ocupacion.porDia.map((d) => {
                              const max = Math.max(...dashboard.ocupacion.porDia.map((x) => x.total), 1);
                              return (
                                <div key={d.fecha} className="dash-bar-row">
                                  <span className="num">{d.fecha.slice(5)}</span>
                                  <div className="dash-bar" style={{ width: `${(d.total / max) * 100}%` }} />
                                  <b className="num">{d.total}</b>
                                </div>
                              );
                            }) : <p className="hint">Sin reservas en la semana.</p>}
                          </div>
                          <p className="hint" style={{ marginTop: 10 }}>Top 5 salas</p>
                          <ul className="dash-list">
                            {dashboard.ocupacion.topSalas.map((s) => (
                              <li key={s.id_sala} className="num">
                                <span>{s.nombre} ({s.id_sala})</span><b>{s.total}</b>
                              </li>
                            ))}
                          </ul>
                        </section>

                        <section className="card">
                          <h2 className="subtitle">Tasa de asistencia real</h2>
                          <div className={`dash-kpi ${dashboard.asistencia.semaforo}`}>
                            <strong className="num">{dashboard.asistencia.porcentaje}%</strong>
                            <span className="hint">completadas {dashboard.asistencia.completadas} · no asistió {dashboard.asistencia.no_asistio}</span>
                          </div>
                          <p className="hint">Semáforo: verde ≥ 80% · amarillo 60–80% · rojo &lt; 60%.</p>
                        </section>

                        <section className="card">
                          <h2 className="subtitle">Bloqueos activos (RN05)</h2>
                          {dashboard.bloqueosActivos.length ? (
                            <ul className="dash-list">
                              {dashboard.bloqueosActivos.map((b) => (
                                <li key={b.usuario_rut} className="num">
                                  <span>{b.usuario_rut} · {b.ausencias_acumuladas} faltas</span>
                                  <span>hasta {new Date(b.bloqueado_hasta).toLocaleDateString('es-CL')}</span>
                                </li>
                              ))}
                            </ul>
                          ) : <p className="hint">No hay usuarios bloqueados.</p>}
                        </section>

                        <section className="card">
                          <h2 className="subtitle">Actividad de encargados</h2>
                          {dashboard.bitacora.length ? (
                            <ul className="dash-list">
                              {dashboard.bitacora.map((b) => (
                                <li key={b.id}>
                                  <span className="num">{new Date(b.creado_en).toLocaleString('es-CL')} · {b.accion}</span>
                                  <span className="hint num">{b.encargado_rut} → {b.rut_estudiante_afectado}</span>
                                </li>
                              ))}
                            </ul>
                          ) : <p className="hint">Sin acciones registradas.</p>}
                        </section>
                      </>
                    )}
                  </div>
                )}
                {adminTab === 'crear' && (
                <div className="admin" id="panel-admin-crear" role="tabpanel" aria-labelledby="tab-admin-crear" style={{ marginTop: 12, gridTemplateColumns: 'minmax(0, 480px)' }}>
                  <section className="card">
                    <label className="label" htmlFor="adType" style={{ marginTop: 0 }}>Tipo de Sala</label>
                    <select
                      id="adType"
                      className="in"
                      value={adminType}
                      onChange={(e) => {
                        const id = e.target.value;
                        const t = tipos.find((x) => x.id === id);
                        setAdminType(id);
                        if (t) setAdminCap(t.aforo_sugerido);
                      }}
                    >
                      {tipos.map((t) => (
                        <option key={t.id} value={t.id}>{t.nombre}</option>
                      ))}
                    </select>

                    <label className="label" htmlFor="adName">
                      Nombre descriptivo
                    </label>
                    <input
                      id="adName"
                      className="in"
                      value={adminName}
                      onChange={(e) => {
                        setAdminName(e.target.value);
                        setAdminMsg('');
                      }}
                      autoComplete="off"
                      maxLength={28}
                      placeholder="Ej: Sala Mistral"
                    />

                    <div className="fgrid">
                      <div>
                        <label className="label" htmlFor="adCap">
                          Capacidad
                        </label>
                        <input
                          id="adCap"
                          type="number"
                          min={1}
                          max={300}
                          inputMode="numeric"
                          value={adminCap}
                          onChange={(e) => setAdminCap(Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="adFloor">
                          Piso (1 - 9)
                        </label>
                        <input
                          id="adFloor"
                          type="number"
                          min={1}
                          max={9}
                          inputMode="numeric"
                          value={adminFloor}
                          onChange={(e) => setAdminFloor(Number(e.target.value))}
                        />
                      </div>
                    </div>

                    <p className="prev">
                      Sigla autogenerada: <b className="num">{nextAdminCode}</b>
                    </p>
                    {adminMsg && <p className="msg" role="alert" style={{ margin: '-6px 0 8px' }}>{adminMsg}</p>}

                    <button
                      className="btn primary"
                      type="button"
                      style={{ width: '100%' }}
                      onClick={handleCrearSala}
                    >
                      Crear sala
                    </button>
                  </section>

                </div>
                )}
                {adminTab === 'gestionar' && (
                <div className="admin" id="panel-admin-gestionar" role="tabpanel" aria-labelledby="tab-admin-gestionar" style={{ marginTop: 12, gridTemplateColumns: 'minmax(0, 760px)' }}>
                  {/* Catálogo de Salas */}
                  <section>
                    <div className="list">
                      {tipos.map((t) => {
                        const salasTipo = salas.filter((s) => s.type === t.id);
                        if (salasTipo.length === 0) return null;
                        const colapsado = !tiposExpandidos[t.id];
                        return (
                          <div key={t.id} style={{ marginBottom: 14 }}>
                            <button
                              type="button"
                              className="tipo-toggle"
                              onClick={() => toggleTipoExpandir(t.id)}
                              aria-expanded={!colapsado}
                              aria-controls={`grupo-${t.id}`}
                            >
                              <span className="tipo-toggle-label">{t.nombre}</span>
                              <span className="tipo-toggle-meta">
                                <span className="num">{salasTipo.length} sala(s)</span>
                                <svg className={`tipo-toggle-chevron${colapsado ? ' collapsed' : ''}`} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <polyline points="6 9 12 15 18 9" />
                                </svg>
                              </span>
                            </button>
                            {!colapsado && (
                            <div id={`grupo-${t.id}`}>
                            {salasTipo.map((r) => (
                              <div key={r.code} className="rrow" style={{ marginBottom: 8 }}>
                                <span className="tag" style={{ '--c': t.color } as React.CSSProperties}>
                                  {r.code}
                                </span>
                                <div>
                                  <strong>{r.name}</strong>
                                  <span className="num">
                                    {r.cap} personas · Piso {r.floor}
                                  </span>
                                  {r.estado === 'mantencion' && (
                                    <span className="state warn num">En mantención</span>
                                  )}
                                  {r.estado === 'inactivo' && (
                                    <span className="state num">Inactiva</span>
                                  )}
                                </div>
                                <div className="row" style={{ gap: 8 }}>
                                  <button
                                    className="btn sm"
                                    type="button"
                                    onClick={() => abrirEdicionSala(r)}
                                  >
                                    Editar
                                  </button>
                                  <button
                                    className="btn sm danger"
                                    type="button"
                                    disabled={eliminandoSalaCode === r.code}
                                    onClick={() => eliminarSala(r)}
                                  >
                                    {eliminandoSalaCode === r.code ? 'Eliminando…' : 'Eliminar'}
                                  </button>
                                  <button
                                    className="btn sm"
                                    type="button"
                                    onClick={() => openQrModal(r)}
                                  >
                                    QR
                                  </button>
                                </div>
                              </div>
                            ))}
                            </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                </div>
                )}
                {adminTab === 'tipos' && (
                <div className="admin admin-tipos" id="panel-admin-tipos" role="tabpanel" aria-labelledby="tab-admin-tipos" style={{ marginTop: 12, gridTemplateColumns: 'minmax(0, 760px)' }}>
                  {/* Gestión de Tipos de Sala (catálogo dinámico) */}
                  <section className="card" style={{ gridColumn: '1 / -1' }}>
                    <h2 className="title" style={{ fontSize: 20, margin: '0 0 4px' }}>Tipos de Sala</h2>
                    <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 14px' }}>
                      Catálogo gestionable: los tipos por defecto y los creados por ti conviven en la misma lista.
                      Un tipo no se puede eliminar si tiene salas asociadas con reservas confirmadas futuras.
                    </p>

                    {/* Formulario crear / editar */}
                    <div className="fgrid" style={{ marginBottom: 14 }}>
                      <div>
                        <label className="label" htmlFor="tipoNombre" style={{ marginTop: 0 }}>
                          Nombre
                        </label>
                        <input
                          id="tipoNombre"
                          className="in"
                          value={tipoNombre}
                          onChange={(e) => { setTipoNombre(e.target.value); setTipoMsg(''); }}
                          placeholder="Ej: Laboratorio, Casino, Bodega"
                          maxLength={60}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="tipoPrefijo" style={{ marginTop: 0 }}>
                          Prefijo (2-5 letras)
                        </label>
                        <input
                          id="tipoPrefijo"
                          className="in"
                          value={tipoPrefijo}
                          onChange={(e) => { setTipoPrefijo(e.target.value.toUpperCase()); setTipoMsg(''); }}
                          placeholder="Ej: LAB"
                          maxLength={5}
                          style={{ textTransform: 'uppercase' }}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="tipoAforo" style={{ marginTop: 0 }}>
                          Aforo sugerido
                        </label>
                        <input
                          id="tipoAforo"
                          type="number"
                          min={1}
                          inputMode="numeric"
                          value={tipoAforo}
                          onChange={(e) => setTipoAforo(Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="tipoColor" style={{ marginTop: 0 }}>
                          Color
                        </label>
                        <input
                          id="tipoColor"
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(tipoColor) ? tipoColor : '#5B9BD5'}
                          onChange={(e) => setTipoColor(e.target.value)}
                          style={{ height: 44, width: '100%', padding: 4 }}
                        />
                      </div>
                      <div>
                        <label className="label" htmlFor="tipoOrden" style={{ marginTop: 0 }}>
                          Orden
                        </label>
                        <input
                          id="tipoOrden"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          value={tipoOrden}
                          onChange={(e) => setTipoOrden(Number(e.target.value))}
                        />
                      </div>
                    </div>

                    {tipoMsg && <p className="msg" role="alert" style={{ margin: '0 0 10px' }}>{tipoMsg}</p>}

                    <div className="row" style={{ gap: 8, marginBottom: 16 }}>
                      <button
                        className="btn primary"
                        type="button"
                        disabled={tipoGuardando}
                        onClick={guardarTipo}
                      >
                        {tipoGuardando ? 'Guardando…' : tipoEditandoId ? 'Guardar cambios' : 'Crear tipo de sala'}
                      </button>
                      {tipoEditandoId && (
                        <button className="btn" type="button" onClick={limpiarFormularioTipo}>
                          Cancelar edición
                        </button>
                      )}
                    </div>

                    {/* Lista del catálogo (por defecto + creados por el admin) */}
                    <div className="list">
                      {tipos.map((t) => {
                        const salasAsociadas = salas.filter((s) => s.type === t.id).length;
                        return (
                          <div key={t.id} className="rrow" style={{ marginBottom: 8 }}>
                            <span className="tag" style={{ '--c': t.color } as React.CSSProperties}>
                              {t.prefijo}
                            </span>
                            <div>
                              <strong>{t.nombre}</strong>
                              <span className="num">
                                {salasAsociadas} sala(s) · Aforo sugerido {t.aforo_sugerido}
                              </span>
                            </div>
                            <div className="row" style={{ gap: 8 }}>
                              <button className="btn sm" type="button" onClick={() => editarTipo(t)}>
                                Editar
                              </button>
                              <button
                                className="btn sm danger"
                                type="button"
                                disabled={tipoEliminandoId === t.id}
                                onClick={() => eliminarTipo(t)}
                              >
                                {tipoEliminandoId === t.id ? 'Eliminando…' : 'Eliminar'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>
                )}
                {adminTab === 'qr' && (
                <div className="admin" id="panel-admin-qr" role="tabpanel" aria-labelledby="tab-admin-qr" style={{ marginTop: 12, gridTemplateColumns: 'minmax(0, 1fr)' }}>
                  {/* Módulo QR de Salas: tarjetas imprimibles */}
                  <section className="card">
                    <h2 className="title" style={{ fontSize: 20, margin: '0 0 4px' }}>QR de Salas</h2>
                    <p style={{ color: 'var(--muted)', fontSize: 13, margin: '0 0 14px' }}>
                      Tarjeta imprimible por sala: al escanearla se valida la asistencia. Si el teléfono no puede usar la cámara, se ingresa el código manual de 6 dígitos impreso. Descarga en PNG o SVG para imprenta.
                    </p>

                    {qrSalasCargando && <p className="hint">Cargando QR de salas…</p>}
                    {qrSalasError && <p className="msg" role="alert">{qrSalasError}</p>}

                    <div className="qr-grid">
                      {qrSalas.map((s) => (
                        <QrSalaCard
                          key={s.id_sala}
                          sala={s}
                          onPng={descargarQrPng}
                          onSvg={descargarQrSvg}
                          onPrint={setPrintSala}
                        />
                      ))}
                    </div>

                    {!qrSalasCargando && qrSalas.length === 0 && !qrSalasError && (
                      <p className="hint">No hay salas registradas. Crea una desde la pestaña “Crear sala”.</p>
                    )}
                  </section>
                </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Modal QR */}
      {qrModalData && (
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setQrModalData(null);
          }}
        >
          <div className="card">
            <h2 className="title" style={{ margin: 0 }}>
              {qrModalData.room.nombre_descriptivo}
            </h2>
            <span className="tag" style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {qrModalData.room.id_sala}
            </span>

            <div
              className="qr"
              dangerouslySetInnerHTML={{ __html: qrModalData.qrSvg }}
            />

            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
              Código manual de asistencia
            </p>
            <div className="code num">{qrModalData.room.codigo_manual}</div>

            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button
                className="btn sm"
                type="button"
                onClick={() => descargarQrPng(qrModalData.room)}
              >
                PNG
              </button>
              <button
                className="btn sm"
                type="button"
                onClick={() => descargarQrSvg(qrModalData.room)}
              >
                SVG
              </button>
              <button
                className="btn sm primary"
                type="button"
                onClick={() => setPrintSala(qrModalData.room)}
              >
                Imprimir
              </button>
            </div>
            <div style={{ marginTop: 10 }}>
              <button
                className="btn"
                type="button"
                style={{ width: '100%' }}
                onClick={() => setQrModalData(null)}
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Editar reserva */}
      {editando && (
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !editGuardando) cerrarEdicion();
          }}
        >
          <div className="card" style={{ maxWidth: 480, width: '100%' }}>
            <h2 className="title" style={{ margin: '0 0 4px' }}>
              Editar reserva {editando.code}
            </h2>
            <p style={{ margin: '0 0 16px', color: 'var(--muted)', fontSize: 13 }}>
              {salas.find((s) => s.code === editando.room)?.name || editando.room} · {editando.room}
            </p>

            <label className="label" htmlFor="editFecha">Fecha</label>
            <div className="field">
              <input
                id="editFecha"
                type="date"
                className="in"
                value={editFecha}
                min={toLocalDateStr(new Date())}
                max={toLocalDateStr(new Date(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()))}
                onChange={(e) => setEditFecha(e.target.value)}
              />
            </div>
            <p className="hint" style={{ margin: '2px 0 8px' }}>
              Puedes agendar desde hoy hasta un mes después (próximos 30 días).
            </p>

            <label className="label" htmlFor="editBloque">
              Horario {editCargando ? '(cargando disponibilidad…)' : ''}
            </label>
            <div className="field">
              <select
                id="editBloque"
                className="in"
                value={editBloque ?? ''}
                onChange={(e) => setEditBloque(e.target.value === '' ? null : Number(e.target.value))}
                disabled={editCargando}
              >
                {editBloque === null && <option value="">Selecciona un horario</option>}
                {Object.entries(BLOQUES_HORARIOS).map(([n, info]) => {
                  const blk = Number(n);
                  const ocupado = !!editOcupacion[claveOcupacion(editFecha, editando.room, blk)];
                  // Sábado: solo bloques 0-6 (08:30–13:45).
                  const fueraDeHorario = editFecha
                    ? new Date(`${editFecha}T12:00:00Z`).getUTCDay() === 6 && blk > 6
                    : false;
                  const disabled = ocupado || fueraDeHorario;
                  return (
                    <option key={n} value={blk} disabled={disabled}>
                      {info.inicio} – {info.fin}{ocupado ? ' (ocupado)' : fueraDeHorario ? ' (fuera de horario)' : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <label className="label" htmlFor="editAsistentes">Cantidad de asistentes</label>
            <div className="field">
              <input
                id="editAsistentes"
                type="number"
                className="in"
                min={1}
                max={(salas.find((s) => s.code === editando.room)?.cap ?? 31) - 1}
                value={editAsistentes}
                onChange={(e) => setEditAsistentes(Number(e.target.value))}
              />
            </div>

            <label className="label" htmlFor="editProposito">Propósito</label>
            <div className="field">
              <input
                id="editProposito"
                type="text"
                className="in"
                maxLength={100}
                value={editProposito}
                onChange={(e) => setEditProposito(e.target.value)}
              />
            </div>

            {editError && <p className="msg" role="alert">{editError}</p>}

            <div className="row" style={{ marginTop: 8 }}>
              <button
                className="btn primary"
                type="button"
                onClick={guardarEdicion}
                disabled={editGuardando || editCargando || editBloque === null || !editFecha}
              >
                {editGuardando ? 'Guardando…' : 'Guardar cambios'}
              </button>
              <button
                className="btn"
                type="button"
                onClick={cerrarEdicion}
                disabled={editGuardando}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Editar sala */}
      {editSala && (
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !editSalaGuardando) cerrarEdicionSala();
          }}
        >
          <div className="card" style={{ maxWidth: 480, width: '100%' }}>
            <h2 className="title" style={{ margin: '0 0 4px' }}>
              Editar sala {editSala.code}
            </h2>
            <p style={{ margin: '0 0 16px', color: 'var(--muted)', fontSize: 13 }}>
              {tipos.find((t) => t.id === editSala.type)?.nombre}
            </p>

            <label className="label" htmlFor="editSalaNombre" style={{ marginTop: 0 }}>
              Nombre descriptivo
            </label>
            <div className="field">
              <input
                id="editSalaNombre"
                type="text"
                className="in"
                maxLength={28}
                value={editSalaNombre}
                onChange={(e) => setEditSalaNombre(e.target.value)}
                autoComplete="off"
              />
            </div>

            <div className="fgrid">
              <div>
                <label className="label" htmlFor="editSalaCap">
                  Capacidad
                </label>
                <input
                  id="editSalaCap"
                  type="number"
                  className="in"
                  min={1}
                  max={300}
                  inputMode="numeric"
                  value={editSalaCap}
                  onChange={(e) => setEditSalaCap(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="label" htmlFor="editSalaPiso">
                  Piso (1 - 9)
                </label>
                <input
                  id="editSalaPiso"
                  type="number"
                  className="in"
                  min={1}
                  max={9}
                  inputMode="numeric"
                  value={editSalaPiso}
                  onChange={(e) => setEditSalaPiso(Number(e.target.value))}
                />
              </div>
            </div>

            <label className="label" htmlFor="editSalaEstado">
              Estado
            </label>
            <div className="field">
              <select
                id="editSalaEstado"
                className="in"
                value={editSalaEstado}
                onChange={(e) => setEditSalaEstado(e.target.value as EstadoHabilitacion)}
              >
                <option value="activo">Activa</option>
                <option value="mantencion">En mantención</option>
                <option value="inactivo">Inactiva</option>
              </select>
            </div>
            <p className="hint" style={{ textAlign: 'left', marginTop: 8 }}>
              Las salas en mantención o inactivas no aparecen como reservables.
            </p>

            {editSalaError && <p className="msg" role="alert">{editSalaError}</p>}

            <div className="row" style={{ marginTop: 8 }}>
              <button
                className="btn primary"
                type="button"
                onClick={guardarEdicionSala}
                disabled={editSalaGuardando || !editSalaNombre.trim()}
              >
                {editSalaGuardando ? 'Guardando…' : 'Guardar cambios'}
              </button>
              <button
                className="btn"
                type="button"
                onClick={cerrarEdicionSala}
                disabled={editSalaGuardando}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}

      {/* Área print-only: tarjeta QR gigante para imprimir */}
      {printSala && <PrintArea sala={printSala} />}
    </main>
  );
}

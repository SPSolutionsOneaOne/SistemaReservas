# Sistema de Reservas de Salas — INACAP La Granja

PWA para gestionar reservas de salas, laboratorios y auditorios con control de concurrencia,
check-in presencial (QR + código manual) y penalización automática por inasistencias.

**Producción:** https://sistema-reservas-lac.vercel.app
**Repositorio:** https://github.com/SPSolutionsOneaOne/SistemaReservas
**Equipo:** Allen Navarrete (frontend/QA) · Jorge Silva (backend/cloud)
**Product Owner:** Encargado de Operaciones INACAP La Granja

---

## 1. Stack

| Capa | Tecnologías |
|---|---|
| Frontend | Next.js 14 (App Router) · React 18 · TypeScript · Tailwind CSS · PWA (Service Worker + manifest) |
| Backend | Route Handlers de Next.js · Middleware Edge · Argon2id · JWT HS256 (`jose`) · `supabase-js` |
| Datos | PostgreSQL en Supabase (2 proyectos) · PostgREST · RLS · Supabase Storage |
| Correo | `nodemailer` (SMTP Gmail) con prioridad sobre `resend` |
| QR | `qrcode` (generación) · `jsQR` (escaneo con cámara) |
| Infra | Vercel (serverless + Edge) · cron-job.org (disparadores externos) |
| QA | Runner propio (`scripts/90`) · Lighthouse · PlantUML |

---

## 2. Requisitos previos

- Node.js (verificado en v24.15.0) y npm (11.12.1)
- Git y cuenta en GitHub
- Dos proyectos Supabase (DB-Institucional y DB-Reservas)
- Cuenta Vercel y cuenta cron-job.org
- Credenciales SMTP o Resend para el correo (opcional para desarrollo local)

---

## 3. Instalación y configuración

```bash
git clone https://github.com/SPSolutionsOneaOne/SistemaReservas.git
cd SistemaReservas
cp .env.example .env.local      # en Windows: copy .env.example .env.local
npm install
```

Completar `.env.local` con: `SESSION_SECRET`, las cuatro claves de Supabase (URL y service_role
por base), `CRON_SECRET`, `SMTP_*` y `RESEND_*`. **Nunca subir `.env.local`** (está en `.gitignore`).

### Orden de los scripts SQL

**DB-Institucional** (SQL Editor):
1. `docs/schema_base_db_institucional_y_seed.txt` — reemplazar los marcadores de hash por hashes
   Argon2id reales antes de insertar.

**DB-Reservas** (SQL Editor):
1. `docs/schema_base_db_reservas.txt`
2. `docs/migracion-tipos-sala.sql`
3. `docs/migracion-qr-salas.sql`
4. `docs/migracion-solape-personal.sql`
5. `docs/migracion-notificaciones-correo.sql`
6. `docs/migracion-sesiones-revocadas.sql`

**Storage:** crear el bucket privado `comprobantes` (límite 1 MiB, MIME `text/calendar`).

**Vercel:** registrar las mismas variables en Settings → Environment Variables y hacer un redeploy.

**cron-job.org:** dos jobs con `Authorization: Bearer <CRON_SECRET>`:
- `/api/cron/ausencias` cada 10 min
- `/api/cron/limpieza` diario
- Reactivar el job de inasistencias si figura como Inactivo.

---

## 4. Comandos de verificación

```bash
npx tsc --noEmit          # verificación de tipos → 0 errores
npm run build             # build de producción
npm run dev               # http://localhost:3000
node scripts/90/run.cjs   # 90 casos FA1-FA4 → evidencia en pruebas-ejecucion-90-casos/
```

Resultado final verificado: **70 PASS · 0 FAIL · 6 INFO · 15 NO_EXEC · 2 NO_IMPL**.
Lighthouse: **100/100/100/100** en móvil y escritorio.

---

## 5. Estructura del repositorio

| Ruta | Contenido |
|---|---|
| `src/app/page.tsx`, `layout.tsx`, `globals.css` | PWA: wizard, Mis reservas, panel admin, dashboard, estilos |
| `src/app/api/**/route.ts` | API REST: auth, reservas, check-in, ICS, salas, tipos, bitácora, crons, dashboard |
| `src/controllers/reservasController.ts` | Reglas de negocio y concurrencia |
| `src/lib/**` | Sesión JWT, autorización, validadores, horarios, rate limit, clientes Supabase |
| `src/models/SalaFactory.ts` | Factory Method de siglas `AAA-00` |
| `src/services/**` | Generador ICS, Observer de correo y Storage de comprobantes |
| `src/types/database.ts` | Tipos y constantes del dominio |
| `public/**` | manifest, service worker e iconos PWA |
| `docs/*.puml` y `*.png` | Seis diagramas PlantUML y sus imágenes |
| `docs/migracion-*.sql` | Migraciones incrementales de la BD |
| `docs/plan_de_pruebas_90_casos.xls`, `plan_casos_manuales.md` | Plan de pruebas |
| `scripts/90/*.cjs` | Runner por fases y generación de evidencia |
| `pruebas-ejecucion-90-casos/` | Un `.txt` por caso y `summary.json` |

---

## 6. Ramas y colaboración

- `master` → producción (Vercel despliega automáticamente)
- `develop` → integración
- `feature/frontend` y `feature/backend` → trabajo por rol
- `backup/antes-reescritura` → respaldo del histórico original

---

## 7. Limitaciones declaradas

- Sin entorno staging: `master` publica directamente en producción.
- Autenticación local con Argon2id y JWT propio; sin SSO/MFA.
- Anonimización de la Ley 21.719 y background sync del Service Worker quedan como evolución futura.
- El envío real de correo depende de las credenciales SMTP/Resend configuradas; la generación y
  persistencia del `.ics` sí están operativas.
- El despacho de los crons depende de cron-job.org (configuración externa al repositorio).

---

## 8. Documentación adicional

Los documentos de entrega (informe, guía de estilo, fichas de pruebas, plan de mantenimiento y
cronología de ceremonias) se entregan en la carpeta de entrega, fuera del repositorio.

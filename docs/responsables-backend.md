# Responsables por módulo — Backend

| Módulo | Responsable | Criterios / casos de prueba |
|---|---|---|
| Arquitectura cloud (Vercel + Supabase) | Jorge Silva | 3.1.4.7 entorno desplegado; HITO 3 MVP en producción |
| Base de datos (2 PostgreSQL, ERD, migraciones) | Jorge Silva | 3.1.2.3 / 3.1.2.4; FK/UK verificadas; 13 salas precargadas |
| Motor de reservas y concurrencia | Jorge Silva | CP-FA1-008, CP-FA2-021 (HTTP 409 por solape) |
| Autenticación Argon2id + JWT HS256 | Jorge Silva | CP-FA1-001/010/011/015/017/023 |
| RBAC y rate limiting | Jorge Silva | CP-FA1-021, FA4; 401/403 y 429 con Retry-After |
| Check-in QR/manual y penalización RN05 | Jorge Silva | CP-FA3-013/016/017/018 |
| Crons de ausencias y limpieza | Jorge Silva | CP-FA2-003, CP-FA3-017/018 |
| Bitácora administrativa y trazabilidad | Jorge Silva | RF-SEC-04; CP-FA4-014 |
| Notificaciones (.ics, Storage, SMTP) | Jorge Silva | CP-FA3-005/022/023; bucket comprobantes |

Registro de colaboración: los módulos listados fueron revisados y validados por Jorge Silva
(usuario GitHub `jorgesilva902`). El histórico anterior a la creación de estas ramas fue
generado bajo una cuenta compartida de trabajo y se conserva sin reescribir.

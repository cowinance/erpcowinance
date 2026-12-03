# Estado del proyecto — Cowinance ERP

Qué existe de verdad, con qué grado de verificación, y qué no existe todavía.

**Medición:** 12 de noviembre de 2026, sobre `2a5ad4e`.

---

## La regla de este documento

**Código existente no es funcionalidad lista.** Un módulo con pruebas de integración demuestra que
sus reglas se cumplen contra el esquema real; no demuestra que alguien lo haya usado para trabajar,
ni que el flujo completo sirva en una finca.

Por eso las categorías describen **grado de evidencia**, no grado de terminación:

| Categoría | Qué se verificó |
|---|---|
| **Verificado de punta a punta** | Alguien lo ejecutó completo, en condiciones reales o equivalentes, y se registró el resultado |
| **Verificado por pruebas** | Hay pruebas de integración contra el esquema real. Nadie lo usó para trabajar |
| **Construido, sin verificar** | El código existe y compila. No hay pruebas que lo cubran, o las hay solo de unidad |
| **Parcial** | Falta una parte identificada y está escrito cuál |
| **Bloqueado** | No se puede avanzar hasta que se resuelva algo externo |
| **Reservado** | Hay estructura creada a propósito, sin implementación |

---

## Verificado de punta a punta

Lo que se ejecutó entero y dejó registro.

| Qué | Evidencia |
|---|---|
| **Despliegue del stack con TLS** | `control.cowinance.com` levantado el 12-11; certificados emitidos por Let's Encrypt, `healthz`/`readyz` respondiendo desde internet, redirección 80→443 |
| **Ingreso y bootstrap desde un teléfono real** | Log de la API: `auth/login 201 → sync/devices 201 → sync/bootstrap 200 → sync/pull 200`, dispositivo `4109dcce` |
| **Ciclo de captura y subida** | Nota capturada en la app sobre el animal 501, encolada y subida; el evento aparece en el timeline del servidor con su texto exacto |
| **Subida y descarga de foto** | 201 al subir, 200 `image/png` al bajar por URL firmada, 400 con el token alterado y 400 sin token |
| **Respaldo y restauración de base** | `deploy/backup/backup.sh` y `restore.sh`, ensayados enteros en cada corrida de CI |
| **La matriz de permisos se aplica** | `npm run verify:permisos` contra una API corriendo, en CI |
| **RLS activa y forzada** | `npm run verify:rls` contra PostgreSQL real con un rol no privilegiado, en CI |

---

## Verificado por pruebas

**38 de los 40 módulos de la API.** Tienen pruebas de integración contra el esquema real en PGlite.
El detalle por módulo está en el [inventario](../modules/README.md).

Esto cubre: hato, reproducción, sanidad, genética, comercio, finanzas, fiscal, inventario, RRHH,
agricultura, maquinaria, laboratorio, trazabilidad, tambo, faena, pastoreo, nutrición, clima,
alertas, tareas, notificaciones, importación, identidad, invitaciones, facturación SaaS, catálogos,
onboarding, documentos, reportes, costos, panel de plataforma y el protocolo de sync.

**Qué NO demuestra esto:** que los flujos sirvan en una finca real. Nadie cargó una jornada
completa de trabajo en este sistema.

---

## Construido, sin verificar

| Qué | Por qué está acá |
|---|---|
| **La web — 80 páginas, 37.087 líneas** | Ratio de pruebas 0,08. Hay seis archivos de test, todos de helpers puros. Los componentes no están cubiertos: el runner solo incluye `.ts`, no `.tsx`. Ver [DT-3](technical-debt.md#dt-3) |
| **`media`** | Único módulo de API sin pruebas de integración |
| **`ops`** | Sin pruebas, y `/readyz` decide si un release se publica. Ver [DT-8](technical-debt.md#dt-8) |
| **El adaptador SQLite del móvil** | Corrió por primera vez el 12-11 y está arrojando fallos de escritura sin diagnosticar. Ver [DT-1](technical-debt.md#dt-1) |

---

## Parcial

### App móvil

| Parte | Estado |
|---|---|
| Empaquetado e instalación | **Hecho.** APK firmado, instalado y corriendo en un teléfono |
| Captura offline (12 tipos) | **Hecho y probado por tests.** Ninguna pantalla de captura toca la red |
| Arranque en frío sin señal | **Hecho.** Restaura desde SQLite sin una sola llamada |
| **El ciclo offline completo en un teléfono** | **NO PROBADO.** Capturar sin señal, cerrar la app del todo, reabrir y verificar que lo capturado sobrevive. Es la premisa central del sistema |
| Cámara: lectura de caravana y fotos | Construido; **no probado en un dispositivo** |
| Mapa de potreros | Construido; sin potreros dibujados en la finca de prueba usada |
| Notificaciones push | Registro de token construido; **el envío real nunca se ejercitó** |

### Entorno de control (`cowinance_control`)

| Parte | Estado |
|---|---|
| Stack con TLS | **Funcionando** |
| Almacenamiento de fotos | **`local`** — la foto ya no se pierde en el teléfono (B-04), pero la que sube se pierde en cada despliegue. Falta bucket S3 privado + usuario IAM |
| Correo | **`log`** — se imprime en el log. Sin SMTP no hay verificación de email ni reset de contraseña |

### Sincronización offline

Auditada el 12-11 con ocho hallazgos. **Cinco corregidos**, tres abiertos:

| | Estado |
|---|---|
| O-1 · Captura durante un push en vuelo se perdía | ✅ corregido, con tests y comprobación por mutación |
| O-2 · Dos syncs simultáneos revocaban la sesión | ✅ corregido, verificado de punta a punta |
| O-4 · Fallos de escritura invisibles | ✅ ahora visibles y persistentes |
| O-3 · Un changeset rechazado tranca la cola | ✅ corregido, con cuarentena y tests |
| O-5 · Sin tope a la deriva del reloj | Abierto — [DT-6](technical-debt.md#dt-6) |
| O-6 · El pull no drena | Abierto — [DT-7](technical-debt.md#dt-7) |
| O-7 · Refresh de 7 días | Abierto, **decisión de producto** |
| O-8 · Fotos sin cola offline | ✅ corregido (B-04) — cola propia con techo, no el motor de sync |

---

## Bloqueado

| Qué | Bloqueado por |
|---|---|
| **Lector RFID por Bluetooth** | Decisión D-1 del [plan móvil](../plans/plan-movil-2026-11.md): qué marca de lector. Bloquea también el OCR de caravanas |
| **Reporte de fallos a un servicio** | Decisión D-4: a cuál. Hoy los fallos quedan solo en el teléfono |
| **Compilación para iOS** | Decisión D-3: no hay Mac disponible |
| **Distribución del APK** | Decisión D-2: tienda o interna. Hoy se firma con la clave de depuración, que **no es distribuible** |
| **Fotos que sobrevivan al despliegue** | Falta el bucket S3 y el usuario IAM |
| **Verificación de email y reset de contraseña en el entorno de control** | Falta un SMTP |

---

## Reservado

| Qué | Nota |
|---|---|
| `animal-history` | Esqueleto deliberado (ADR-0009): carpetas `application/`, `domain/` e `infrastructure/` con `.gitkeep`, más un `SyncHandler`. No es trabajo a medias |

---

## Lo que no encontré

Para que nadie lo dé por existente:

- **No hay `CHANGELOG.md`.** La historia está en los mensajes de commit, que son descriptivos, y en
  los 48 documentos de cierre de sprint.
- **No hay versionado de la API.** Todo cuelga de `/v1` sin política de evolución escrita.
- **No hay pruebas de carga.** El bootstrap de sync trae el hato entero en una respuesta; con 65
  animales anda, con 5.000 nunca se midió.
- **No hay monitoreo externo.** `/metrics` existe; nada lo consume.
- **No hay entorno de producción.** El anterior se está dando de baja; `cowinance_control` es de
  pruebas y siembra datos demo.

---

## Cómo mantener este documento

Se actualiza cuando cambia la **evidencia**, no cuando cambia la intención. Mover algo a «verificado
de punta a punta» exige poder citar qué se ejecutó y qué devolvió.

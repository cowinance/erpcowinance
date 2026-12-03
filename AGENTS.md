# AGENTS.md — Cowinance ERP

Lo que hay que saber antes de tocar este repositorio. Para agentes de IA y para personas nuevas.

**Verificado contra el código el 12 de noviembre de 2026** (`2a5ad4e`); los números de tablas y de
aislamiento, remedidos el 2 de diciembre de 2026. Si un número de acá no coincide con lo que medís,
creele a la medición y corregí este archivo.

---

## Qué es

ERP de gestión ganadera. Monolito modular en TypeScript, pensado para que una finca opere desde la
web y desde un teléfono **sin señal**, sincronizando cuando la haya.

```
40 módulos de API · 490 rutas · 80 páginas web · 17 pantallas móviles
169 tablas (143 en el DDL canónico), 153 con `tenant_id` y todas clasificadas
13 tablas sincronizables offline · 35 migraciones
```

**No es un proyecto temprano.** Está construido. Lo que falta es validarlo con uso real: ver
[el estado del proyecto](docs/planning/project-status.md) antes de suponer que algo funciona.

---

## El stack REAL

Esto se desvía de lo que la gente suele asumir. Verificalo antes de escribir código basándote en
otra cosa:

| | Qué hay | Qué NO hay |
|---|---|---|
| Backend | NestJS + TypeScript | — |
| Base de datos | PostgreSQL con **SQL directo** vía `pg` | **No hay ORM. No hay Prisma** |
| Base en pruebas | PGlite en memoria, con el DDL canónico | — |
| Web | **Next.js 15** + React 19 | **No es Vite** |
| Móvil | Expo SDK 57 + React Native 0.86 | — |
| Node | **>= 22** (Expo 57 pide 22.13+) | — |

**Escribir SQL a mano es una decisión, no una carencia.** No propongas un ORM sin leer primero el
[ADR-0002](docs/adr/0002-pglite-postgresql.md).

---

## Mapa

```
apps/
  api/        NestJS · 40 módulos en src/modules/ · 490 rutas bajo /v1
  web/        Next.js 15 · 80 páginas
  mobile/     Expo · 17 pantallas · NO es workspace npm, tiene su propio lockfile
packages/
  domain/         Reglas de negocio puras, sin dependencias
  sync-core/      Relojes híbridos (HLC), merge por campo, convergencia
  design-tokens/  Fuente única de color, espaciado y tipografía
  db/             Esquema canónico SQL + 35 migraciones. Sin TypeScript, a propósito
scripts/      Gates de arquitectura y verificaciones (RLS, permisos, backup)
deploy/       Caddy, respaldo, init de PostgreSQL
docs/         Ver docs/README.md
```

**`apps/mobile` no es un workspace de npm.** Tiene `package-lock.json` propio y se instala aparte:
`npm ci --prefix apps/mobile`. Olvidarlo es la causa más común de que el móvil no compile.

---

## Comandos

Todos existen en `package.json`. Si uno falla, el archivo quedó viejo.

```bash
npm run api                 # API en desarrollo
npm run web                 # Web en desarrollo
npm run mobile              # Móvil en el navegador (harness)
npm test                    # Suite completa (vitest)
npm run audit:arch          # 17 invariantes + typecheck + tests + lint. LA puerta
npm run verify:rls          # RLS contra PostgreSQL real, rol no privilegiado
npm run verify:permisos     # Matriz de permisos contra una API corriendo
npm run verify:backup       # Respaldo y restauración, ciclo completo
npm run build               # Build de todos los workspaces
```

**`npm run audit:arch` es la puerta.** Corre typecheck de los cinco paquetes, la suite entera, el
linter del móvil y 17 invariantes. Si pasa, el cambio es defendible.

---

## Los 17 invariantes que bloquean

No son estilo. Cada uno existe porque algo se rompió antes:

| Invariante | Por qué |
|---|---|
| Tokens: fuente única | El color no se escribe a mano en ningún lado |
| Typecheck de los 5 paquetes | — |
| Suite de tests | — |
| Sin backticks en comentarios SQL | Rompían el parseo |
| Sin alto fijo en el móvil | El texto escala con el sistema; `minHeight`, no `height` |
| Todo lo tocable del móvil se anuncia | Accesibilidad |
| **Toda pantalla del móvil se puede desplazar** | En el navegador entra todo; en un teléfono no |
| El móvil pasa su linter en cero | React Compiler activado |
| Cero ciclos de dependencia | madge |
| Ningún servicio de API supera 1.000 líneas | — |
| Ningún archivo del móvil supera 800 líneas | — |
| **Toda tabla con `tenant_id` está clasificada en `rls.ts`** | Olvidarla es una fuga entre fincas, y no rompe nada visible |
| Toda exención de RLS tiene su motivo escrito | Una exención sin motivo es igual a un descuido |

Cuando un gate bloquea, **el arreglo es cortar por una costura real, no subir el techo.**

---

## Multi-tenancy: lo que no se negocia

El aislamiento entre fincas es RLS de PostgreSQL, **forzada**. Remedido el 2026-12-02: de las **153
tablas con `tenant_id`** (esquema canónico más las migraciones), 142 llevan la política estándar, 5
la de catálogo compartido, 2 una política bespoke con excepción de worker, y 4 están exentas con el
motivo escrito.

> **De dónde salen los números:** el 142 es `RLS_TABLES.length`, que es lo que la API escribe en su
> propio log al arrancar; el resto lo cuenta el gate `audit:arch` sobre el DDL y las 35 migraciones.
> El esquema canónico declara 143 tablas, y «143 tablas» y «142 con la política estándar» son
> ciertas las dos, de cosas distintas. Este archivo dijo «143 con RLS» durante dos semanas por un
> error de conteo —un nombre de tabla citado DENTRO de un comentario— y nadie lo notó. El gate
> descarta los comentarios antes de contar, precisamente por eso: la lección no fue el número, fue
> que hay que medirlo de forma reproducible y no contarlo a la vista.

- **La fuente única es `apps/api/src/db/rls.ts`.** No se duplica en ningún lado: la consumen el
  arranque de la app y `verify:rls`, y si divergieran la verificación pasaría sobre políticas
  distintas de las que corren.
- **Toda tabla con `tenant_id` tiene que estar CLASIFICADA ahí, y hay tres destinos** — el gate
  `audit:arch` falla con el nombre de la tabla si falta uno:
  - `RLS_TABLES` → política estándar `tenant_isolation`. Lo normal.
  - `SHARED_CATALOG_TABLES` → `tenant_id` **nullable** con base común (razas, diagnósticos). La
    estándar las escondería enteras: `tenant_id = NULL` no da true. Llevan
    `shared_catalog_read`/`shared_catalog_write`, que dejan ver la base común más lo propio y
    escribir solo lo propio.
  - `RLS_EXEMPT_TABLES` → sin política, **con el motivo escrito al lado** (plano de identidad:
    el login resuelve el tenant leyendo esas tablas, así que no puede filtrar por él).
- Los catálogos globales (especies, categorías, unidades) **no** tienen `tenant_id` a propósito.
- **Que una tabla no esté en ninguna lista no se distingue de un olvido**, y el olvido no rompe
  nada visible: en dev PGlite es superusuario y saltea toda RLS. Por eso es un gate y no una
  convención.

> Si tu cambio toca una tabla nueva, `npm run verify:rls` **tiene** que seguir pasando. Es la
> diferencia entre un bug y una fuga de datos entre clientes.

---

## Cambios de base de datos

1. **Esquema canónico:** `packages/db/cowinance_schema.sql`.
2. **Migraciones:** `packages/db/migrations/NNNN_nombre.sql`, numeradas y correlativas.
3. Se aplican solas al arrancar (`DbService`), con una tabla `schema_migrations` y checksum.
4. **Las migraciones ya aplicadas no se editan.** El checksum las fija; cambiar una rompe el
   arranque.
5. Una tabla nueva con `tenant_id` → agregarla a `RLS_TABLES`.
6. Nunca migraciones destructivas sin autorización explícita.

---

## Sincronización offline: las trampas

El móvil escribe **solo** contra su base local y converge después. Antes de tocar nada acá, leé la
[auditoría del ciclo sin señal](docs/audits/auditoria-offline-2026-11-12.md): tiene ocho hallazgos
y explica por qué cada pieza es como es.

Lo que hay que tener presente:

- **13 tablas participan del protocolo** (`apps/api/src/modules/sync/contracts/sync-table.ts`).
  Una tabla fuera de esa lista **no se sincroniza** y el push la rechaza entero.
- **El servidor no tiene reglas de dominio de sync.** Cada operación se despacha al `SyncHandler`
  del módulo dueño ([ADR-0008](docs/adr/0008-sync-handler-ownership.md)).
- **Dos semánticas distintas:** `put` (atributos, last-writer-wins por campo con HLC) y `event`
  (hechos inmutables, sin conflicto posible, dedupe por id). Elegir mal rompe la convergencia.
- **El store local es propiedad de `(userId, tenantId)`.** El backend rechaza con 404 un
  `device_id` de otro tenant.
- **Nunca descartes la cola local en silencio.** Es el trabajo del día de alguien.
- **El adaptador de SQLite solo corre en un dispositivo.** En el navegador corre el de
  AsyncStorage. Un cambio en `storage.native.ts` **no queda verificado** por correr el harness.

---

## Convenciones

**Comentarios y documentación en español.** Nombres de código, identificadores y términos técnicos
en su idioma original. La documentación también en español.

**Los comentarios explican el PORQUÉ, no el qué.** Este repositorio tiene comentarios de cabecera
largos que cuentan qué se rompió antes y por qué la solución es la que es. Es su mayor activo
para quien llega nuevo: mantené ese estándar. Un comentario que repite el nombre de la función
sobra; uno que dice «esto estaba al revés y pasaba X» vale oro.

**Mensajes de commit:** tipo y alcance (`fix(mobile):`), una línea de resumen, y un cuerpo que
explique el porqué y la evidencia. Mirá `git log` antes de escribir el primero.

---

## Antes de dar una tarea por terminada

1. `npm run audit:arch` en verde.
2. Si tocaste una tabla: `npm run verify:rls`.
3. Si tocaste permisos: `npm run verify:permisos`.
4. **Si el cambio es observable, verificalo corriendo**, no leyendo. Esta es la regla que más se
   incumple y la que más errores habría evitado.
5. Si agregaste comportamiento, hay una prueba que **falla sin el arreglo**. Comprobalo revirtiendo
   el cambio.
6. Si descubriste deuda, anotala en [technical-debt.md](docs/planning/technical-debt.md).
7. Si cerraste algo del backlog, actualizá su estado en [backlog.md](docs/planning/backlog.md).

---

## Lo que NO hay que hacer

- **No propongas microservicios.** Monolito modular, argumentado en el
  [ADR-0001](docs/adr/0001-modular-monolith.md), con cero ciclos verificados.
- **No agregues un ORM.**
- **No reescribas el móvil en nativo.** Evaluado y descartado con medidas en el
  [plan móvil](docs/plans/plan-movil-2026-11.md).
- **No subas el techo de un gate para que pase tu cambio.**
- **No commitees ni pushees sin autorización explícita.**
- **No toques `.env` con credenciales ni imprimas secretos.**
- **No agregues funcionalidad de dominio nueva** sin discutirlo: hay 40 módulos construidos y casi
  ninguno usado para trabajar. Ver el [roadmap](docs/planning/roadmap.md).

---

## Instrucciones específicas por carpeta

- **`apps/mobile/AGENTS.md`** — Expo cambió: hay que leer la documentación de la versión exacta
  (SDK 57) antes de escribir código. Ese archivo manda sobre este dentro de esa carpeta.

---

## Dónde está todo

| Qué buscás | Dónde |
|---|---|
| Índice de toda la documentación | [docs/README.md](docs/README.md) |
| Qué hace cada módulo | [docs/modules/README.md](docs/modules/README.md) |
| Qué existe de verdad y con qué evidencia | [docs/planning/project-status.md](docs/planning/project-status.md) |
| Qué hacer ahora | [docs/planning/backlog.md](docs/planning/backlog.md) |
| En qué orden | [docs/planning/roadmap.md](docs/planning/roadmap.md) |
| Qué está mal y lo sabemos | [docs/planning/technical-debt.md](docs/planning/technical-debt.md) |
| Por qué está construido así | [docs/adr/](docs/adr/) — 17 ADRs |
| Cómo se despliega | [docs/despliegue-staging.md](docs/despliegue-staging.md) |
| El ciclo offline en detalle | [docs/audits/auditoria-offline-2026-11-12.md](docs/audits/auditoria-offline-2026-11-12.md) |

---

## Si sos un agente y acabás de llegar

Leé en este orden y no te saltees el tercero:

1. Este archivo.
2. [docs/planning/project-status.md](docs/planning/project-status.md) — para no dar por funcionando
   lo que solo está construido.
3. [docs/planning/backlog.md](docs/planning/backlog.md) — qué es P0 y por qué.

Y una advertencia que vale más que todo lo anterior: **la cobertura de pruebas de este repositorio
es buena y aun así, el día que la app corrió por primera vez en un teléfono, aparecieron seis
defectos en una tarde.** Los tests prueban lo que alguien pensó en probar. Si tu cambio se puede
ejecutar, ejecutalo.

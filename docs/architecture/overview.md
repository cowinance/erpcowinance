# Arquitectura — Cowinance ERP

Cómo está construido y por qué. Verificado contra el código el 12 de noviembre de 2026 (`2a5ad4e`).

> Las **decisiones** viven en los [ADRs](../adr/). Este documento explica cómo encajan las piezas;
> no repite los argumentos que ya están allá.

---

## La idea en una frase

Un monolito modular en TypeScript con una base PostgreSQL aislada por fila, y una app móvil que
escribe **solo contra su propia base** y converge después.

Esa última parte es la que condiciona todo lo demás: si el teléfono tiene que funcionar sin señal,
el servidor no puede ser la única fuente de verdad en el momento de capturar.

---

## Piezas

```mermaid
graph TB
    subgraph clientes[" "]
        NAV[Navegador]
        TEL[Teléfono<br/>Expo · React Native]
    end

    subgraph servidor["Servidor"]
        CADDY[Caddy<br/>TLS · proxy inverso]
        WEB[Next.js 15<br/>80 páginas + proxy /api/cw]
        API[NestJS<br/>40 módulos · 490 rutas]
        PG[(PostgreSQL<br/>143 tablas · 142 con RLS forzada)]
    end

    SQLITE[(SQLite local<br/>en el teléfono)]
    S3[(Objetos<br/>fotos)]

    NAV -->|HTTPS| CADDY
    TEL -->|HTTPS| CADDY
    CADDY --> WEB
    CADDY -->|api.control.…| API
    WEB -->|red interna| API
    API --> PG
    API --> S3
    TEL <-->|lee y escribe SIEMPRE| SQLITE
    SQLITE -.->|sync: push / pull| API

    style SQLITE fill:#1f4e3d,color:#fff
    style PG fill:#1f4e3d,color:#fff
```

**Lo que importa de este dibujo:** la flecha gruesa del teléfono va a SQLite, no a la API. La línea
punteada es la sincronización, y es la única que necesita señal.

---

## Monorepo

```
apps/
  api/      NestJS. 40 módulos, 490 rutas bajo /v1
  web/      Next.js 15. 80 páginas + los route handlers que hacen de proxy
  mobile/   Expo SDK 57. 17 pantallas. NO es workspace npm
packages/
  domain/         Reglas de negocio PURAS. Sin dependencias, sin I/O
  sync-core/      HLC, merge por campo, convergencia. Compartido cliente/servidor
  design-tokens/  Fuente única de color, espaciado y tipografía
  db/             DDL canónico + 35 migraciones. Sin TypeScript
```

**Por qué `domain` está afuera de la API.** Las reglas que deben dar el mismo resultado en el
servidor y en el teléfono —validar una pesada, una caravana, un alta rápida— viven en un paquete
sin dependencias que importan los dos. Si vivieran en la API, el móvil tendría una segunda copia, y
dos copias de una regla se separan. Ver [ADR-0004](../adr/0004-domain-package.md).

**Por qué `sync-core` también.** El mismo motor de relojes y merge corre en el cliente y en el
servidor. Una divergencia ahí no da un error: da convergencia incorrecta, que es peor.

---

## El camino de una request

```mermaid
sequenceDiagram
    participant N as Navegador
    participant W as Next.js
    participant A as API (NestJS)
    participant D as PostgreSQL

    N->>W: GET /animals (página)
    Note over N,W: El navegador NUNCA llama a la API directo
    W->>A: GET /v1/animals (red interna)

    Note over A: 1 · observabilidad (request_id)
    Note over A: 2 · cabeceras de seguridad
    Note over A: 3 · RateLimitGuard
    Note over A: 4 · AuthInterceptor → contexto
    Note over A: 5 · PermissionsInterceptor → deniega por defecto

    A->>D: set_config('app.tenant_id', …)
    A->>D: SELECT … FROM animals
    Note over D: RLS filtra por tenant
    D-->>A: solo filas de esa finca
    A-->>W: JSON
    W-->>N: HTML
```

### El navegador nunca habla con la API

Todo pasa por un proxy en la propia web: `apps/web/src/app/api/cw/[...path]/route.ts`. Dos
consecuencias:

- **No hace falta CORS** para la web: mismo origen.
- **La topología interna no se publica.** `API_INTERNAL_URL` se lee en runtime en el servidor y
  nunca llega al bundle del navegador. Una variable `NEXT_PUBLIC_*` se inlinea en el build, y eso
  ya rompió el registro en producción dos veces al reconstruir sin pasarla.

El **teléfono sí** llama a la API directo, por un host propio (`api.control.…`), y por eso ese
host existe en el proxy.

### Deniega por defecto

`PermissionsInterceptor` aplica una matriz de capacidades sobre prefijos de ruta. Lo no declarado
**se deniega**. Se verifica contra una API corriendo con `npm run verify:permisos`, en CI.

---

## Multi-tenancy: aislamiento por fila

```mermaid
graph LR
    R[Request autenticada] --> AI[AuthInterceptor]
    AI -->|AsyncLocalStorage| CTX[requestContext<br/>userId · tenantId · role]
    CTX --> DB[DbService]
    DB -->|set_config app.tenant_id| PG[(PostgreSQL)]
    PG -->|policy tenant_isolation| F[Solo filas del tenant]

    style PG fill:#1f4e3d,color:#fff
```

- El contexto viaja por **AsyncLocalStorage**, no por parámetros: ningún servicio puede olvidarse
  de pasarlo.
- `DbService` fija `app.tenant_id` en la conexión; las policies `tenant_isolation` filtran.
- **La lista de tablas protegidas es `RLS_TABLES` en `apps/api/src/db/rls.ts`: 142 tablas.** Es la
  fuente única, consumida por el arranque y por la verificación. Si se duplicara, la verificación
  podría pasar sobre políticas distintas de las que corren.
- La RLS está **forzada** (`FORCE ROW LEVEL SECURITY`): aplica también al dueño de la tabla.
- `npm run verify:rls` lo comprueba contra PostgreSQL real con un rol no privilegiado, en CI.

> **Al crear una tabla con `tenant_id`, agregarla a `RLS_TABLES`.** Omitirlo no rompe nada visible:
> produce una fuga de datos entre clientes.

---

## Sincronización offline

La parte más particular del sistema. El detalle vive en la
[auditoría del ciclo sin señal](../audits/auditoria-offline-2026-11-12.md), que mide cómo funciona
de verdad; acá va la forma.

```mermaid
graph TB
    subgraph tel["Teléfono"]
        UI[Pantallas] -->|escriben| DEV[SyncDevice<br/>store en memoria]
        DEV -->|mutación| SQL[(SQLite<br/>escritura incremental)]
        DEV --> COLA[Cola de changesets]
    end

    COLA -->|push| SRV[API /sync/push]
    SRV -->|despacha por tabla| H[SyncHandler<br/>del módulo dueño]
    H --> PG[(PostgreSQL)]
    PG -->|pull desde cursor| DEV

    style SQL fill:#1f4e3d,color:#fff
    style PG fill:#1f4e3d,color:#fff
```

### Las reglas que lo hacen funcionar

**Dos semánticas, y elegir mal rompe la convergencia:**

| | Qué es | Cómo se resuelve un conflicto |
|---|---|---|
| `put` | Atributos de una entidad | Last-writer-wins **por campo**, con reloj híbrido |
| `event` | Un hecho inmutable: una pesada, un tratamiento | No hay conflicto posible. Dedupe por id |

**Relojes híbridos (HLC).** Ordenan eventos entre dispositivos sin depender de la hora del
sistema. Se codifican como texto ordenable, y dos HLC de nodos distintos nunca son iguales — orden
total determinista.

**El servidor no tiene reglas de dominio de sync.** `sync.service` orquesta; cada operación se
despacha al `SyncHandler` de su tabla, que vive en el módulo dueño
([ADR-0008](../adr/0008-sync-handler-ownership.md)). Sin esto, las reglas tendrían dos
implementaciones: la del REST y la del sync.

**Exactly-once por `(device, seq)`.** Reintentar es seguro: el servidor deduplica.

**13 tablas participan** (`sync-table.ts`). Una tabla fuera de esa lista hace que el push se
rechace **entero**.

**El store local es propiedad de `(userId, tenantId)`.** El backend rechaza con 404 un `device_id`
de otro tenant, así que una base ajena no solo sería inútil: expondría datos de otra cuenta.

### Lo que esta arquitectura NO resuelve todavía

Honestidad sobre los límites, con el detalle en la auditoría:

- Un changeset que el servidor rechaza **tranca la cola completa** (O-3).
- No hay tope a la deriva del reloj: un teléfono con la hora adelantada gana todo conflicto y
  contagia a los demás (O-5).
- El pull trae 500 changesets por vez y el cliente hace uno solo por sincronización (O-6).
- Las fotos **no participan** del protocolo: se suben por HTTP directo y sin señal se pierden
  (O-8).

---

## Base de datos

- **PostgreSQL** en producción; **PGlite** en memoria para las pruebas de integración, cargando el
  mismo DDL canónico. Ver [ADR-0002](../adr/0002-pglite-postgresql.md).
- **SQL directo con `pg`. No hay ORM.**
- **Esquema canónico:** `packages/db/cowinance_schema.sql`, 143 tablas.
- **Migraciones:** `packages/db/migrations/NNNN_*.sql`, 34, aplicadas al arrancar con una tabla
  `schema_migrations` y checksum. **Una migración aplicada no se edita**: el checksum la fija.

El móvil usa **SQLite** con escritura incremental por mutación —no serializa el estado completo—
para escalar a decenas de miles de registros. En el harness del navegador corre un adaptador de
AsyncStorage, que es otra implementación: **un cambio en el adaptador nativo no queda verificado
por correr el harness.**

---

## Qué verifica el CI

```mermaid
graph LR
    A[npm ci] --> B[audit:arch<br/>15 invariantes]
    B --> C[typecheck web]
    C --> D[build]
    D --> E[verify:permisos<br/>API corriendo]
    E --> F[verify:rls<br/>PostgreSQL real]
    F --> G[verify:backup<br/>respaldo + restauración]
```

Y el workflow de **Release** construye las imágenes, levanta el stack completo con ellas, usa
`/readyz` como puerta, comprueba que las migraciones se aplicaron, y recién entonces publica en
GHCR **etiquetadas por SHA**. No se despliega `latest`.

---

## Principios que sostienen esto

1. **Una regla, un lugar.** `domain` y `sync-core` existen para que el servidor y el teléfono no
   tengan dos copias de lo mismo.
2. **El servidor es autoridad sobre los valores derivados.** El cliente nunca manda un rendimiento
   de faena ni un retiro calculado ([ADR-0007](../adr/0007-server-authority-derived-values.md)).
3. **Deniega por defecto**, tanto en rutas como en el canal de sync.
4. **Nada se descarta en silencio.** Ni una captura local, ni un conflicto: van a una cola de
   revisión.
5. **Los invariantes los verifica una máquina.** 15 de ellos bloquean en cada corrida; las
   convenciones que dependen de que alguien se acuerde no sobreviven.

---

## Lo que esta arquitectura deliberadamente no es

- **No son microservicios.** Monolito modular, [ADR-0001](../adr/0001-modular-monolith.md), con
  cero ciclos de dependencia verificados por madge en cada corrida.
- **No hay ORM.** Decisión, no carencia.
- **No hay alta disponibilidad.** Una instancia de API; el rate limit cuenta en memoria.
- **No hay versionado de API más allá del prefijo `/v1`**, sin política de evolución escrita.

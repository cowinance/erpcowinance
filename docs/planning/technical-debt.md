# Deuda técnica — Cowinance ERP

Lo que sabemos que está mal o incompleto, con la evidencia que lo respalda.

**Medición:** 12 de noviembre de 2026, sobre `2a5ad4e`.

**Criterio de entrada.** Acá va lo que está **comprobado**, con la medición o el archivo que lo
demuestra. Las sospechas sin evidencia no entran; si algo se cree pero no se midió, se dice.

---

## Resumen

| | Deuda | Gravedad | Esfuerzo |
|---|---|---|---|
| [DT-1](#dt-1) | Fallos de escritura en SQLite sin diagnosticar | **Alta** | Desconocido |
| [DT-2](#dt-2) | Un changeset rechazado tranca la cola para siempre | **Alta** | Medio |
| [DT-3](#dt-3) | La web tiene 37.000 líneas y casi ninguna prueba | **Alta** | Grande |
| [DT-4](#dt-4) | `nodemailer` con vulnerabilidad alta en producción | Media | Chico |
| [DT-5](#dt-5) | Las fotos no tienen cola offline | Media | Medio |
| [DT-6](#dt-6) | Sin tope a la deriva del reloj | Media | Chico |
| [DT-7](#dt-7) | El pull no drena la cola remota | Media | Chico |
| [DT-8](#dt-8) | `ops` decide despliegues y no tiene pruebas | Media | Chico |
| [DT-9](#dt-9) | `herd` y `health` sin comentario de módulo | Baja | Chico |
| [DT-10](#dt-10) | El ajuste de arquitectura del APK se pierde en cada `prebuild` | Baja | Chico |
| [DT-11](#dt-11) | 48 documentos de sprint sin índice ni estado | Baja | Chico |
| [DT-12](#dt-12) | 14 especificaciones en `.docx` dentro del repositorio | Baja | Medio |
| [DT-13](#dt-13) | `vitest` crítico: arreglarlo es un salto mayor | Baja | Medio |
| [DT-14](#dt-14) | El DDL declara 9 columnas `geography` que nunca llegan a la base | Media | Medio |
| [DT-15](#dt-15) | ~~7 tablas con `tenant_id` fuera de `RLS_TABLES`, sin razón escrita~~ | **Resuelta** | — |
| [DT-16](#dt-16) | `roles` no se puede aislar sin tocar el login | Baja | Medio |
| [DT-17](#dt-17) | Borrar una organización publicaría su catálogo privado | Baja | Chico |

---

<a id="dt-1"></a>

## DT-1 · Fallos de escritura en SQLite sin diagnosticar

**Gravedad: alta.** No porque sepamos que es grave, sino porque **no sabemos qué es**, y toca la
promesa central del sistema.

**La evidencia.** El 12 de noviembre, con la app corriendo en un teléfono real, el contador de
escrituras fallidas llegó a 32, después a 90, y a 57 tras reinstalar. **Sube con cada recarga de
pantalla.**

**Lo que está descartado, con pruebas:**

- No es falta de espacio: un disco lleno no hace subir el contador con cada recarga.
- No es el SQL: el esquema y las cuatro sentencias de escritura se ejecutaron contra SQLite y pasan.
- No es el uso de la librería: `runAsync` con parámetros variádicos y `execAsync` con `PRAGMA` están
  documentados así para el SDK 57.

**Lo que lo hace sospechoso.** El adaptador `storage.native.ts` **nunca había corrido hasta ese
día**. Toda la verificación en navegador usa el adaptador de AsyncStorage; el de SQLite solo se
ejecuta en un dispositivo. Es un camino de código que se estrenó en producción de pruebas.

**Qué falta para cerrarlo.** El texto del error. Desde `1.0.1` la app lo muestra en la franja del
inicio y lo graba en el registro de fallos, que usa AsyncStorage y **no depende de SQLite** — el
diagnóstico de una base que no escribe no puede guardarse en esa base.

**Lo que decide la gravedad real:** la etiqueta del fallo. `queued` o `event:*` significa que se
está perdiendo trabajo capturado; `cursor` o `meta` significa que el próximo sync lo reescribe.

---

<a id="dt-2"></a>

## DT-2 · Un changeset rechazado tranca la cola para siempre

Hallazgo **O-3** de la [auditoría del ciclo sin señal](../audits/auditoria-offline-2026-11-12.md).

`assertPuedeEscribir` rechaza el push **completo** si una sola operación toca una tabla que el rol
no puede escribir, y `sync.unsupported_op` hace lo mismo con una tabla sin handler. El cliente hace
lo correcto —no borra la cola— y reintenta cada 60 segundos, para siempre, con el mismo resultado.

**La escena:** al operario le bajan el rol mientras está en el potrero. Ya había cargado un
servicio reproductivo y después 40 pesadas. Al volver la señal el push da 403 y **las 40 pesadas,
que sí tiene permiso de cargar, no suben nunca**.

La política del servidor es correcta y está bien argumentada en el código. El problema es que el
cliente **no tiene salida**: hoy la única es `resetLocal`, que borra todo lo que no subió.

**Arreglo propuesto:** cuarentena por changeset. El servidor dice cuál rechazó y por qué con un
código estable; el cliente lo aparta y sigue subiendo el resto; la pantalla de Sincronización lo
muestra con su motivo y permite descartarlo con un acto explícito.

---

<a id="dt-3"></a>

## DT-3 · La web tiene 37.000 líneas y casi ninguna prueba

```
apps/api       37.383 loc   ratio 0,64
apps/web       37.087 loc   ratio 0,08   ← mismo tamaño, ocho veces menos protección
packages/domain 10.461 loc  ratio 0,52
apps/mobile      9.386 loc  ratio 0,22
```

La web es hoy el mayor riesgo del repositorio: tiene el tamaño de la API y una fracción de su
cobertura. Son 80 páginas.

**Por qué está así, y no es descuido.** El runner de vitest solo incluye `.ts`, no `.tsx`. La
primera vuelta (noviembre) extrajo helpers puros a `.ts` y los cubrió —`routes`, `session`, `date`,
`format`, `task-buckets`—, pero los componentes quedan fuera por construcción.

**La decisión sigue abierta** y es de producto, no técnica: o se adopta un runner de componentes
(Testing Library con jsdom), o se apuesta a Playwright para los flujos críticos, o se acepta el
riesgo y se documenta. Hoy no está decidido, y por eso es deuda.

---

<a id="dt-4"></a>

## DT-4 · `nodemailer` con vulnerabilidad alta en producción

De las cuatro vulnerabilidades críticas/altas de la raíz, **esta es la única que viaja a
producción**: la API manda correo con `nodemailer`.

El arreglo es `nodemailer@10.5.0`, un salto mayor. Hay que leer su changelog antes de subir: el
servicio de correo tiene pruebas, así que la red está puesta.

---

<a id="dt-5"></a>

## DT-5 · Las fotos no tienen cola offline

Hallazgo **O-8**. `FotosDelAnimal.tsx` llama a `authFetch` directo. Sin señal, la foto falla y no
queda nada.

Es la **única captura que no cumple la promesa del resto de la app**, y la foto de una lesión en el
corral es justamente lo que no se puede volver a tomar al día siguiente.

El módulo `media` es además el único de la API sin pruebas de integración.

---

<a id="dt-6"></a>

## DT-6 · Sin tope a la deriva del reloj

Hallazgo **O-5**. `HlcClock.tick()` toma `Date.now()` y `lastMs` solo avanza; `receive()` adopta el
máximo entre el reloj local y el remoto.

Un teléfono con la hora adelantada —batería agotada, arranque sin red, hora puesta a mano— emite
HLC en el futuro, **gana todo conflicto LWW para siempre** y **contagia** a los demás dispositivos
por la regla de recepción.

Es comportamiento conocido de los relojes híbridos y la mitigación es estándar: un `MAX_DRIFT` en
`receive`, más validación en el servidor al aceptar el push, que sí tiene hora confiable.

---

<a id="dt-7"></a>

## DT-7 · El pull no drena la cola remota

Hallazgo **O-6**. El pull está limitado a 500 changesets y el cliente hace **uno solo** por
sincronización. El cursor avanza bien y no quedan huecos —eso está cuidado—, pero un teléfono que
estuvo tres semanas afuera necesita muchas sincronizaciones para ponerse al día, y mientras tanto
**muestra datos parciales sin decir que son parciales**.

---

<a id="dt-8"></a>

## DT-8 · `ops` decide despliegues y no tiene pruebas

El módulo `ops` son 77 líneas y tres rutas: `/healthz`, `/readyz`, `/metrics`.

`/readyz` **es la puerta que usa el workflow de Release** para decidir si una imagen candidata se
publica. Un falso positivo ahí publica una imagen rota; un falso negativo bloquea un release bueno.
Es el único módulo de la API sin un solo test, junto con `animal-history`, que es un esqueleto a
propósito.

---

<a id="dt-9"></a>

## DT-9 · `herd` y `health` sin comentario de módulo

Los dos módulos más grandes —2.910 y 2.615 líneas, seis y ocho servicios— son los únicos sin una
explicación de conjunto. Todo lo demás los referencia.

El resto del repositorio tiene comentarios de cabecera excelentes; estos dos son la excepción, y
probablemente porque son los más viejos.

---

<a id="dt-10"></a>

## DT-10 · El ajuste de arquitectura del APK se pierde en cada `prebuild`

Para compilar el APK se limita `reactNativeArchitectures=arm64-v8a` en
`apps/mobile/android/gradle.properties`. Eso acelera la compilación unas cuatro veces.

Pero `android/` es una carpeta **generada** y está en `.gitignore`: cada `expo prebuild` reescribe
ese archivo y hay que volver a aplicarlo a mano. Ya pasó.

**Arreglo:** un config plugin de Expo que lo inyecte, para que viva en el repositorio.

---

<a id="dt-11"></a>

## DT-11 · 48 documentos de sprint sin índice ni estado

`docs/sprints/` tiene 48 documentos de cierre, uno por módulo. No hay índice, no hay orden
cronológico visible y no se distingue lo vigente de lo histórico.

Es información valiosa —el porqué de cada módulo— que hoy solo encuentra quien ya sabe que existe.

---

<a id="dt-12"></a>

## DT-12 · 14 especificaciones en `.docx` dentro del repositorio

`docs/` contiene 14 archivos `.docx` (Arquitectura, Modelo de Datos, los módulos, APIs, Roadmap,
Sistema IA, Gemelo Digital) y un `.pdf`.

Son binarios en un repositorio de código: no se pueden diferenciar, no se revisan en un pull
request, y nada garantiza que coincidan con el código. Son además la fuente más probable de deriva
documental, porque nadie los actualiza al cambiar una función.

No propongo convertirlos sin más —hay que ver cuáles siguen siendo la fuente de verdad de algo— pero
hay que decidirlo.

---

<a id="dt-13"></a>

## DT-13 · `vitest` crítico: arreglarlo es un salto mayor

`vitest` y `tinypool` tienen vulnerabilidades **críticas**, y el arreglo es `vitest@5.1.0`, un salto
mayor que toca la configuración de todo el repositorio.

**Se deja último a propósito.** Son dependencias de desarrollo: no viajan a producción, y el vector
de ataque exige ejecutar el runner contra código hostil. La severidad nominal no refleja el riesgo
real en este proyecto.

Está anotado para que la decisión sea explícita y no un olvido.

---

<a id="dt-14"></a>

## DT-14 · El DDL declara 9 columnas `geography` que nunca llegan a la base

`packages/db/cowinance_schema.sql` declara `geography(Point,4326)` y `geography(Polygon,4326)` en
**9 columnas** —`farms.location`, `paddocks.boundary`, posiciones de dispositivos, zonas y otras— y
dos `CREATE EXTENSION`, incluido `postgis`.

**`loadSchemaSql()` descarta las extensiones y convierte todas esas columnas a `jsonb`. Siempre, no
solo en PGlite.** Comprobado contra la base del entorno de control: `boundary` es `jsonb` y la
única extensión instalada es `plpgsql`.

Consecuencias:

- El esquema canónico **afirma algo que nunca ocurre**. Quien lo lea para entender el modelo de
  datos va a creer que hay tipos espaciales.
- `docker-compose.prod.yml` usa `imresamu/postgis:17-3.5`, elegida explícitamente «porque el DDL
  canónico usa tipos geography», para sostener una afirmación que el código anula.

**No es urgente** —nada se rompe, y `jsonb` es suficiente para lo que el sistema hace— pero es una
divergencia entre lo declarado y lo real, que es exactamente la clase de cosa que hace perder una
tarde cuando alguien la descubre.

El [ADR-0018](../adr/0018-coordenadas-geograficas-reales.md) resolvió el caso de `paddocks` con una
decisión explícita. Las otras ocho columnas siguen sin decidir: o el DDL dice `jsonb`, o se activa
PostGIS de verdad.

---

<a id="dt-15"></a>

## DT-15 · 7 tablas con `tenant_id` fuera de `RLS_TABLES` — **RESUELTA**

**Resuelta el 2 de diciembre de 2026.** Se leyó cómo se consulta cada una de las siete y quedaron
clasificadas en `apps/api/src/db/rls.ts`, con el motivo al lado de la tabla:

- **Cinco son catálogos con base común** (`breeds`, `diagnoses`, `exchange_rates`, `market_prices`,
  `courses`): `tenant_id` nullable, donde NULL es la base de todas las fincas. No podían llevar la
  política estándar **ni quedarse sin ninguna**, y las dos cosas se midieron contra PostgreSQL real
  en vez de deducirse: sin política, el tenant A ve el catálogo propio del B y además puede borrar
  la base común de toda la plataforma; con la política estándar, la base común desaparece y
  `bootstrapCatalogs` falla con «new row violates row-level security policy», o sea que la API no
  arranca. Van en `SHARED_CATALOG_TABLES`, con dos políticas propias.
- **`user_role_assignments`** ya tenía su decisión escrita en la migración 0008 (plano de identidad).
- **`roles`** no puede llevar política de ninguna clase. Es el único residuo y queda como
  [DT-16](#dt-16).

La sospecha que motivaba la tarea era correcta en lo esencial: de las cinco sin explicación, una
—`breeds`— tenía además un **bug activo** por filtrar de más (`requireRef` de `semen.service`
rechazaba con 404 las 21 razas sembradas, que son todas las que ve una finca nueva).

Y se construyó la verificación que esta entrada pedía: `audit:arch` falla ahora si una tabla con
`tenant_id` no está en ninguna de las tres listas, si está en dos, o si una exención no tiene
motivo escrito. Corre sobre el DDL y las migraciones, descartando los comentarios antes de contar
—que es el error que produjo el «143»—. Los tres modos de fallo se comprobaron provocándolos.

---

<a id="dt-16"></a>

## DT-16 · `roles` no se puede aislar sin tocar el login

`roles` tiene `tenant_id` **nullable** —los 6 roles de sistema son globales y la columna existe para
permitir roles a medida por finca— y **no lleva ninguna política**. No puede llevarla:
`AuthService.assignmentsOf` y `assignmentOf` hacen `JOIN roles` durante el login, que es justo el
momento en que todavía no se sabe de qué finca es el usuario. Con cualquier política filtrante, un
rol a medida quedaría invisible en ese JOIN, la fila se caería y el usuario pasaría a «no tenés
acceso».

**Por qué es Baja y no Media.** Hoy *todos* los roles son globales, así que no hay nada que filtrar y
no hay fuga real. El problema es la forma: la tabla está abierta, y el día que alguien use los roles
a medida —la función para la que la columna es nullable— aparecen las dos caras a la vez, un rol de
una finca visible desde otra y un login que se rompería si se intentara cerrar.

**Qué lo resolvería:** resolver el tenant sin tocar `roles` (leer `user_role_assignments` primero y
el rol después, ya con contexto), y entonces `roles` entra en `SHARED_CATALOG_TABLES` como los demás
catálogos con base común. Es un cambio en el camino de login, que es el más delicado del sistema:
no se hace de paso.

El motivo está escrito en `RLS_EXEMPT_TABLES`, al lado de la tabla, no solo acá.

---

<a id="dt-17"></a>

## DT-17 · Borrar una organización publicaría su catálogo privado

Los seis catálogos con `tenant_id` nullable —`roles`, `breeds`, `diagnoses`, `courses`,
`exchange_rates`, `market_prices`— tienen la FK así:

```sql
FOREIGN KEY ("tenant_id") REFERENCES "organizations" ("id") ON DELETE SET NULL
```

En esas tablas `tenant_id IS NULL` no significa «huérfano»: significa **base común, visible por
todas las fincas**. O sea que borrar una organización no borra ni desvincula su catálogo privado:
lo **promueve** a la base común. Las razas y los diagnósticos que una finca escribió pasarían a
aparecer en el desplegable de todos los demás clientes.

**Hoy es latente, no activo:** nada en el código hace `DELETE FROM organizations` (comprobado con
grep sobre `apps`, `packages` y `scripts`); el panel de plataforma suspende y cancela, no borra. La
nueva política de catálogo compartido tampoco lo frena, porque el `SET NULL` lo hace el motor al
resolver la FK, no una consulta de la app.

**Qué lo resolvería:** `ON DELETE CASCADE` en esas seis FKs (si la finca se va, su catálogo propio
se va con ella), que es lo que la semántica de la columna pide. Es una migración chica; lo que no
es chico es decidir si borrar una organización debe existir como operación.

---

## Lo que NO es deuda, aunque lo parezca

- **`animal-history` sin pruebas ni rutas.** Es un esqueleto deliberado (ADR-0009), con las
  carpetas vacías y un `.gitkeep` reservando la forma.
- **`packages/db` sin TypeScript.** No es un paquete muerto: contiene el esquema canónico y 35
  migraciones SQL, que es exactamente lo que debe contener.
- **Que el módulo `commerce` incluya el CRM.** Está argumentado: comparte la tabla maestra
  `business_partners`, y separarlo haría que dos servicios escriban sobre ella.

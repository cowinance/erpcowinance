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
| [DT-2](#dt-2) | ~~Un changeset rechazado tranca la cola para siempre~~ | **Resuelta** | — |
| [DT-3](#dt-3) | La web tiene 37.000 líneas y casi ninguna prueba | **Alta** | Grande |
| [DT-4](#dt-4) | `nodemailer` con vulnerabilidad alta en producción | Media | Chico |
| ~~[DT-5](#dt-5)~~ | ~~Las fotos no tienen cola offline~~ — **resuelta** (B-04) | — | — |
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
| [DT-18](#dt-18) | Lo apartado sigue viéndose aplicado en el teléfono | Baja | Grande |
| [DT-19](#dt-19) | La foto de un animal que el servidor no conoce exige un toque | Baja | Chico |
| [DT-20](#dt-20) | La venta no deja elegir de qué galpón sale la mercadería | Media | Medio |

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

## DT-2 · Un changeset rechazado tranca la cola para siempre — **RESUELTA**

Hallazgo **O-3** de la [auditoría del ciclo sin señal](../audits/auditoria-offline-2026-11-12.md).
Cerrada con **[B-03](backlog.md)**: cuarentena por changeset.

**Lo que pasaba.** `assertPuedeEscribir` rechazaba el push **completo** si una sola operación
tocaba una tabla que el rol no puede escribir, y `sync.unsupported_op` hacía lo mismo con una tabla
sin handler. El cliente hacía lo correcto —no borrar la cola— y reintentaba cada 60 segundos, para
siempre, con el mismo resultado.

**La escena:** al operario le bajan el rol mientras está en el potrero. Ya había cargado un
servicio reproductivo y después 40 pesadas. Al volver la señal el push daba 403 y **las 40
pesadas, que sí tenía permiso de cargar, no subían nunca**. La única salida era `resetLocal`, que
borra la base local con todo lo que no había subido.

**Cómo quedó.** La política del servidor no cambió —sigue siendo changeset entero o nada—; lo que
cambió es el alcance del rechazo:

- `clasificarChangesets` separa el push en aplicables y rechazados **antes** de abrir transacción,
  y la respuesta trae `rejected: [{ seq, code, title, detail }]` con código estable.
- Un rechazo que solo aparece al aplicar (un handler que no acepta ese `kind`) se atrapa por
  changeset. Solo 400/403 **con código**: un 500 o un timeout se propagan, para que el cliente
  reintente en vez de que alguien descarte trabajo sano.
- El cliente lo mueve a una cuarentena que **sobrevive al reinicio** (tabla propia en SQLite) y
  sigue subiendo el resto. No cuenta como pendiente: contarlo prometería un drenaje que no llega.
- La pantalla de Sincronización lo muestra con su motivo, qué hacer, y dos salidas:
  **Reintentar** (la causa se arregló) o **Descartar**, que pide dos toques.
- El changeset apartado **no se registra** en `sync_changesets` (la transacción hace rollback
  entera), así que el mismo `seq` se acepta al reintentarlo. Hay test de eso.

**Lo que quedó afuera a propósito.** Apartar no deshace el efecto local: las operaciones ya se
aplicaron al store cuando se capturaron y no hay historial para revertirlas, así que el teléfono
muestra algo que el servidor no tiene. La pantalla lo dice con palabras en vez de fingir lo
contrario. Revertir un `put` exigiría guardar el valor anterior por campo — ver [DT-18](#dt-18).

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

## DT-5 · Las fotos no tienen cola offline — **RESUELTA** (B-04)

Hallazgo **O-8**. `FotosDelAnimal.tsx` llamaba a `authFetch` directo. Sin señal, la foto fallaba y
no quedaba nada: era la **única captura que no cumplía la promesa del resto de la app**.

**Cómo se resolvió.** Cola propia, no el motor de sincronización. Esa distinción es el fondo del
asunto y conviene que quede escrita: el motor mueve filas y hechos, cada operación con su HLC y su
`seq`, y resuelve conflictos campo por campo. Una foto no tiene nada de eso — no se fusiona, no
tiene conflicto, y pesa mil veces más que una pesada. Meterla en un changeset habría cambiado el
protocolo, el tamaño de la cola y el costo de cada push. Lo que faltaba no era meterlas al motor:
era darles la misma garantía por su propio camino.

- `apps/mobile/src/media/cola-de-fotos.ts` — todas las decisiones, módulo **puro**: qué entra, en
  qué orden sale, qué fallo se reintenta y cuál se aparta. 21 tests.
- Tabla `photo_queue` en SQLite, con la imagen en base64. **No** un archivo en el sistema de
  archivos: la foto sale del directorio de cache de la cámara, que el sistema operativo puede
  vaciar cuando le falta espacio, y entonces la fila apuntaría a una foto que ya no existe.
- Techo de 24 MB, consultado **antes** de abrir la cámara.

**La segunda mitad de esta deuda también se cerró:** `media` ya no es el único módulo de la API sin
pruebas de integración (`media.integration.test.ts`, 9 casos contra PostgreSQL real). El test
unitario que existía lo decía en su propio comentario — «subir y listar sí necesitan base y queda
para integración» — y eso quedó pendiente lo suficiente como para que la idempotencia del
vínculo pasara inadvertida todo este tiempo.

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

<a id="dt-18"></a>

## DT-18 · Lo apartado sigue viéndose aplicado en el teléfono

Descubierta al cerrar [DT-2](#dt-2). Un changeset en cuarentena **ya se aplicó al store local**: se
aplicó en el momento de capturarlo, que es cómo la app es instantánea sin señal. Apartarlo lo saca
de la cola de subida, no de la pantalla.

**Consecuencia real.** Si a un veterinario le rechazan un diagnóstico de preñez por permisos, la
ficha del animal en ESE teléfono sigue diciendo «preñada» aunque el servidor no lo sepa. Mientras
el changeset esté en cuarentena, ese teléfono y el resto de la finca no coinciden.

**Por qué no se arregló ahora.** Revertir una operación `put` exige guardar el valor anterior de
cada campo — un historial que hoy no existe y que es un cambio de fondo en el store. Revertir un
`event` es más simple (borrar la fila por id), pero arreglar la mitad fácil dejaría un
comportamiento inconsistente entre las dos semánticas, que es peor que uno parejo y explicado.

**Mitigación actual.** La pantalla de Sincronización lo dice en palabras: «en el teléfono lo seguís
viendo cargado, pero el servidor no lo tiene». Un `resetLocal` o un cambio de finca rehidratan
desde el servidor y la discrepancia desaparece.

**Gravedad baja** porque lo apartado es, por definición, algo que el rol no debería haber podido
capturar: la app ya oculta las capturas que el rol no permite usando las capacidades del bootstrap,
así que llegar acá exige un cambio de rol a mitad de jornada o una app desactualizada.

---

<a id="dt-19"></a>

## DT-19 · La foto de un animal que el servidor no conoce exige un toque

**Gravedad: baja.** No se pierde nada; hay que apretar un botón.

**La escena.** Alguien da de alta un animal en el corral sin señal y le saca una foto enseguida. El
animal existe con un id generado por el teléfono, pero el servidor todavía no lo conoce. Si la cola
de fotos intenta subir **antes** de que el alta del animal llegue, el servidor contesta 404
`animal.not_found`, que es un rechazo definitivo: la foto se aparta y queda esperando que la
persona toque **Reintentar**.

**Por qué casi nunca pasa.** La cola se drena justo *después* de un sync exitoso, así que para
cuando se intenta la foto, el alta del animal ya viajó en el mismo ciclo. Hace falta que el
changeset del alta haya quedado en cuarentena, o que se encienda la señal sin que llegue a
sincronizar, para que se cruce.

**Por qué no se reintenta solo.** Sería fácil reencolar automáticamente lo rechazado con
`animal.not_found` tras cada sync, y es tentador. Pero para un animal realmente borrado eso es un
reintento por sync para siempre — justo lo que la cuarentena de B-03 vino a eliminar. Entre un
bucle silencioso y un botón, el botón: la pantalla dice exactamente qué hacer
(«sincronizá primero y reintentá»).

**Cómo se arreglaría bien.** Reintentar una vez cuando el alta de **ese** animal se confirma
aplicada, no en cada sync. Exige que la cola de fotos sepa del resultado del push changeset por
changeset, que hoy no sabe y no debería tener que saber.

---

<a id="dt-20"></a>

## DT-20 · La venta no deja elegir de qué galpón sale la mercadería

**Gravedad: media.** No se pierde plata ni se descuadra el kardex, pero hay una decisión del
productor que el sistema toma por él y que no siempre puede acertar.

**La evidencia.** `sale_lines` no tiene `warehouse_id`. Al entregar, el depósito de salida lo elige
`InventoryService.resolveSourceWarehouseInTx`: el que tiene más saldo de ese ítem. Sanidad sí acepta
un depósito indicado (`opts.warehouseId`); ventas no tiene por dónde pasarlo.

**Por qué la elección automática alcanza casi siempre.** Como la salida no se parte entre
depósitos, «el que tenga saldo suficiente» y «el que tenga más saldo» son el mismo depósito. Con un
solo galpón con saldo —el caso normal— no hay nada que elegir.

**Dónde no alcanza.** Dos galpones con saldo de sobra y el camión cargado en el que NO tiene más
saldo. El sistema descuenta del otro y el kardex deja de coincidir con el piso, exactamente la
falla que la elección por saldo vino a arreglar, solo que ahora en un caso más angosto. No hay
forma de corregirlo desde la pantalla.

**Por qué quedó fuera.** Hasta que la elección automática fue correcta, un `warehouse_id` por línea
habría sido un campo **obligatorio** para poder entregar. Ahora es un *override*: «por defecto sale
del galpón con saldo, y podés cambiarlo». Es la diferencia entre un campo que estorba y uno que
sirve, y es la razón por la que este orden —primero la regla, después el override— fue el correcto.

**Qué exige.** Migración de `sale_lines`, el parámetro ya existente de
`resolveSourceWarehouseInTx` cableado desde ventas, y el selector en el formulario de web y de
móvil. Vertical propio; no es un agregado al arreglo de la elección.

---

## Lo que NO es deuda, aunque lo parezca

- **`animal-history` sin pruebas ni rutas.** Es un esqueleto deliberado (ADR-0009), con las
  carpetas vacías y un `.gitkeep` reservando la forma.
- **`packages/db` sin TypeScript.** No es un paquete muerto: contiene el esquema canónico y 35
  migraciones SQL, que es exactamente lo que debe contener.
- **Que el módulo `commerce` incluya el CRM.** Está argumentado: comparte la tabla maestra
  `business_partners`, y separarlo haría que dos servicios escriban sobre ella.

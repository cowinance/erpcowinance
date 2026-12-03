# Inventario de módulos — Cowinance ERP

Qué hace cada módulo de la API, qué expone, con qué cuenta de pruebas y qué le falta.

**Para qué existe este documento.** La API tiene 40 módulos y 490 rutas. Hasta ahora, saber qué
hacía cada uno exigía leerlos: no había índice, y los dos módulos más grandes —`herd` y `health`—
ni siquiera tienen comentario de cabecera. Esto es el mapa que faltaba.

**Cómo se construyó.** Los números salen de contar el código, no de recordarlo; los propósitos
salen de los comentarios que escribieron los autores en cada módulo, no de inferirlos de los
nombres. Donde no había comentario se dice explícitamente y la descripción se deriva de las rutas
y los servicios, que es evidencia pero más débil.

**Fecha de la medición:** 12 de noviembre de 2026, sobre `2a5ad4e`.

---

## Cómo leer el estado

El estado NO dice «esto funciona». Dice **qué evidencia hay de que funciona**, que es lo único
comprobable desde el repositorio:

| Estado | Qué significa |
|---|---|
| **Integración** | Tiene pruebas que corren contra el esquema real en PGlite. Es la evidencia más fuerte del repositorio |
| **Unidad** | Tiene pruebas, pero ninguna toca la base. Las reglas están cubiertas; la persistencia no |
| **Sin pruebas** | No hay nada que lo cubra |

Ningún módulo está marcado como «listo para producción». Eso no se puede afirmar desde el código,
y esta tabla no lo pretende.

---

## Resumen

```
40 módulos · 32.424 líneas de código · 22.078 de pruebas · 490 rutas · 13 tablas sincronizables
```

| Módulo | LOC | Rutas | Tests | Estado | Qué es |
|---|---:|---:|---:|---|---|
| [herd](#herd) | 2.910 | 26 | 19 | Integración | Animales, lotes, pesadas, identificadores |
| [repro](#repro) | 2.893 | 40 | 13 | Integración | Celos, servicios, preñeces, partos |
| [health](#health) | 2.615 | 37 | 10 | Integración | Casos clínicos, tratamientos, vacunas, retiros |
| [genetics](#genetics) | 2.335 | 46 | 9 | Integración | Criogenia, embriones, evaluación de toros |
| [platform](#platform) | 1.918 | 15 | 4 | Integración | Panel de administración de la plataforma |
| [alerts](#alerts) | 1.399 | 9 | 6 | Integración | Motor de reglas y agenda diaria |
| [commerce](#commerce) | 1.362 | 31 | 5 | Integración | Socios, compras, ventas, CRM |
| [tasks](#tasks) | 1.348 | 18 | 5 | Integración | Núcleo neutral de tareas |
| [finance](#finance) | 1.267 | 36 | 7 | Integración | Libro mayor, presupuestos, tesorería |
| [import](#import) | 1.182 | 8 | 4 | Integración | Importación de datos por CSV |
| [sync](#sync) | 940 | 9 | 3 | Integración | Protocolo de sincronización offline |
| [notifications](#notifications) | 936 | 3 | 8 | Integración | Despacho de notificaciones |
| [land](#land) | 868 | 10 | 6 | Integración | Potreros, geometría, movimientos |
| [tax](#tax) | 850 | 14 | 4 | Integración | Numeración fiscal venezolana, IVA |
| [costing](#costing) | 749 | 5 | 1 | Integración | Costos por centro, rentabilidad |
| [reports](#reports) | 645 | 8 | 3 | Integración | Reportes esenciales |
| [inventory](#inventory) | 637 | 21 | 4 | Integración | Insumos, depósitos, movimientos |
| [identity](#identity) | 626 | 8 | 3 | Integración | Alta de finca, verificación, recuperación |
| [invitations](#invitations) | 603 | 7 | 1 | Integración | Alta y baja de usuarios |
| [auth](#auth) | 600 | 6 | 2 | Integración | Tokens, rotación, cambio de finca |
| [hr](#hr) | 589 | 17 | 3 | Integración | Empleados, nómina, partes de trabajo |
| [dashboard](#dashboard) | 532 | 2 | 1 | Integración | Centro de control diario |
| [agriculture](#agriculture) | 449 | 11 | 2 | Integración | Cultivos, labores, cosechas |
| [lab](#lab) | 432 | 13 | 1 | Integración | Laboratorios, muestras, resultados |
| [machinery](#machinery) | 409 | 11 | 2 | Integración | Máquinas, mantenimiento, combustible |
| [weather](#weather) | 393 | 5 | 2 | Integración | Estaciones y mediciones |
| [grazing](#grazing) | 387 | 7 | 1 | Integración | Rotación de pastoreo |
| [nutrition](#nutrition) | 332 | 9 | 2 | Integración | Raciones y entregas de alimento |
| [config](#config) | 301 | 11 | 1 | Integración | Catálogos maestros, parámetros, flags |
| [onboarding](#onboarding) | 299 | 3 | 1 | Integración | Hato de muestra |
| [traceability](#traceability) | 270 | 10 | 2 | Integración | Guías de traslado, certificaciones |
| [dairy](#dairy) | 234 | 10 | 2 | Integración | Tambo: tanques, producción, calidad |
| [media](#media) | 200 | 5 | 1 | **Unidad** | Fotos del animal, URL firmada |
| [slaughter](#slaughter) | 193 | 5 | 1 | Integración | Faena y rendimiento |
| [billing](#billing) | 180 | 3 | 2 | Integración | Planes y suscripción SaaS |
| [documents](#documents) | 180 | 5 | 1 | Integración | Documentos con vigencia |
| [feedlot](#feedlot) | 107 | 2 | 1 | Integración | Engorde a corral (análisis) |
| [breeding](#breeding) | 103 | 1 | 1 | Integración | Cría y recría (análisis) |
| [ops](#ops) | 77 | 3 | 0 | **Sin pruebas** | Salud del proceso y métricas |
| [animal-history](#animal-history) | 74 | 0 | 0 | **Sin pruebas** | Contexto reservado (ADR-0009) |

**Lo que salta a la vista de esta tabla:** 38 de 40 módulos tienen pruebas de integración contra
el esquema real. Es una cobertura de backend inusualmente buena. Los dos que no, son chicos y uno
es deliberadamente un esqueleto.

---

## Núcleo ganadero

### herd

**Animales, lotes, pesadas e identificadores.** Es el módulo central: casi todo lo demás referencia
`animals`.

- **Rutas:** `/animals`, `/lots`, `/weighings`. Incluye `POST /animals/lookup` (la manga),
  `/animals/:id/timeline`, `/animals/:id/genealogy` y `/animals/:id/overview`.
- **Servicios:** 6 — escritura de animal, estado, calidad de datos, identificadores, lotes y el
  servicio principal.
- **Sincroniza:** `animals` y `animal_movements`.
- **Pruebas:** 19 archivos, 16 de integración. El mejor cubierto del repositorio.
- **Limitación conocida:** **no tiene comentario de cabecera** que explique el módulo. Con 2.910
  líneas y seis servicios, es el que más lo necesita.

### repro

**Ciclo reproductivo:** celos, servicios, diagnósticos de preñez, partos, abortos y sincronización.

Tiene la lógica de guardas más interesante del sistema: antes de registrar un servicio valida que
el animal no tenga un retiro sanitario activo, que no haya un caso clínico grave abierto y que el
toro no sea pariente cercano de la vaca. Cualquiera bloquea con 409 salvo `force=true`, y entonces
devuelve las advertencias que se saltearon. **No reimplementa sanidad: la consulta.**

- **Rutas:** 40, bajo `/reproduction` y `/animals/:id/{heats,services}`.
- **Sincroniza:** 5 tablas — `pregnancies`, `breeding_events`, `calvings`, `calving_offspring`.
- **Pruebas:** 13, todas de integración.

### health

**Sanidad:** casos clínicos, tratamientos, vacunaciones, mortalidades, hospitalización y retiros.

- **Rutas:** 37. `/clinical-cases`, `/products-veterinary`, `/health/reports/*` (incidencia,
  mortalidad, recurrentes, efectividad, anomalías).
- **Sincroniza:** `treatments`, `vaccinations`, `mortalities`.
- **Pruebas:** 10, todas de integración.
- **Limitación conocida:** igual que `herd`, **sin comentario de cabecera**. 2.615 líneas y ocho
  servicios sin una explicación de conjunto.

### genetics

**De la pajuela al kilo.** Empezó como depósito criogénico —qué pajuela hay, en qué termo, cuánto
nitrógeno queda— y la fase 2.3 lo unió con el desempeño: `semen_batches → breeding_events →
pregnancies → calvings`, para contestar qué semen conviene volver a comprar.

- **Rutas:** 46, el módulo con más superficie. `/genetics/cryo/*`, `/genetics/embryos`,
  `/genetics/evaluations`.
- **Pruebas:** 9, todas de integración.

### breeding

**Cría y recría.** Capa de análisis, **sin tablas propias**: compone reproducción, destetes,
estructura del rodeo y superficie. Una sola ruta, `GET /breeding/summary`.

### feedlot

**Engorde a corral.** También análisis sin tablas propias: un corral es un lote con
`purpose='fattening'`. Compone consumo de alimento, peso y GDP.

### dairy

**Tambo:** tanques y producción diaria por vaca. La producción de una vaca en un día es un hecho
único (`UNIQUE animal+fecha`): volver a registrarlo **corrige**, no da conflicto — lo natural para
una carga diaria que se ajusta.

### slaughter

**Faena.** Una res por animal. El rendimiento es derivado: `peso de res ÷ último peso vivo × 100`,
cruzando con la última pesada. **Nunca se acepta del cliente.**

### grazing

**Rotación de pastoreo.** Bounded context propio, distinto de `land`: `land` son los potreros
físicos, `grazing` es la gestión del recurso forrajero.

### land

**Potreros con geometría**, ocupación y lotes presentes. Alimenta el mapa de la web y del móvil.
Incluye rotación, fusión y división de lotes. Sincroniza `animal_movements`.

---

## Comercial, finanzas y fiscal

### commerce

**Socios, compras, ventas y CRM.** El CRM vive acá a propósito: comparte la tabla maestra
`business_partners` con compras y ventas, y separarlo obligaría a que dos servicios escriban sobre
la misma tabla.

### finance

**Libro mayor de partida doble** (plan de cuentas, períodos, centros de costo, asientos) más
asientos automáticos desde documentos. Depende de `commerce` de forma unidireccional: lee
compras/ventas y sella su `journal_entry_id`.

### tax

**Numeración fiscal venezolana e IVA.** El problema central está en `allocateInTx`: el correlativo
no puede tener huecos, lo que descarta una `sequence` de PostgreSQL —no vuelve atrás, así que una
emisión fallida deja el hueco igual— y un hueco en un correlativo fiscal hay que justificarlo ante
la administración.

### costing

**Costos por centro.** Capa de análisis: no crea tablas ni registra costos nuevos. Los costos
reales ya existen en las tablas de hecho de cada módulo, calculados al ocurrir con el costo
promedio real del inventario. Acá se acumulan y atribuyen.

### inventory

**Insumos, depósitos, movimientos, kardex y rotación.**

### billing

**Facturación SaaS:** planes, suscripción y uso contra límites. **No procesa pagos ni
credenciales** — eso es del proveedor. El enforcement de límites se aplica desde acá
(`assertWithinLimit`, usado por ejemplo al registrar un dispositivo).

---

## Plataforma, identidad y acceso

### auth

**Emisor de tokens** con el mismo shape que un IdP OIDC. Access corto + refresh con rotación y
**detección de reuso**. Pensado para reemplazarse por Keycloak/Auth0 cambiando solo la clave de
verificación del interceptor.

> El refresh dura 7 días y la detección de reuso revoca **todas** las sesiones del usuario. Las dos
> cosas importan para el móvil: ver O-2 y O-7 en la [auditoría del ciclo sin señal](../audits/auditoria-offline-2026-11-12.md).

### identity

**Alta self-service de finca** (ADR-0010): crea en una transacción atómica
`user → organization → company → farm → rol owner`. No emite tokens a propósito, para no invertir
la dependencia `identity → auth`. Incluye verificación de email y recuperación de contraseña.

### invitations

**Alta y baja de usuarios de la finca.** Dos rutas son públicas —las que abre quien recibe el
email y todavía no tiene cuenta—; lo que las protege es el token: 256 bits, guardado hasheado, de
un solo uso y con vencimiento.

### platform

**Panel de administración de la plataforma.** Lecturas de administración de cuentas: cuántas fincas,
en qué estado, cuánta gente, qué plan, cuánto almacenamiento. **Los contenidos de cada finca quedan
afuera**, y no por convención. Incluye suspender organizaciones, bloquear usuarios y suplantar.

### config

**Catálogos maestros.** Distingue los globales de solo lectura (especies, categorías, unidades: sin
`tenant_id`, compartidos) de los extensibles por tenant (razas, diagnósticos: `tenant_id` nullable,
donde NULL es la base común).

---

## Sincronización y movilidad

### sync

**El protocolo offline.** Registro de dispositivos, push, pull, bootstrap, estado de la flota y
resolución de conflictos. **No contiene reglas de dominio**: cada operación se despacha al
`SyncHandler` de su tabla, que vive en el módulo dueño (ADR-0008).

Las 13 tablas del contrato:

```
animals · animal_movements · mortalities · pregnancies · weighings · weanings
tasks · animal_events · vaccinations · treatments · breeding_events
calvings · calving_offspring
```

Ver la [auditoría del ciclo sin señal](../audits/auditoria-offline-2026-11-12.md) para el estado
real de la sincronización, con ocho hallazgos y cuáles siguen abiertos.

### animal-history

**Contexto reservado** para la línea de tiempo del animal (ADR-0009). Subdominio genérico, usado
transversalmente por cualquier módulo que registre un hecho sobre un animal.

Hoy son 74 líneas: un `SyncHandler` para `animal_events` y las carpetas `application/`, `domain/`
e `infrastructure/` **vacías a propósito**, reservando la forma. Sin rutas y sin pruebas.

> Es el único módulo que es deliberadamente un esqueleto. No confundir con trabajo a medias.

### tasks

**Núcleo neutral de tareas.** Fuente única del cómo se crea y cambia de estado una tarea,
reutilizada por todos los canales: REST, Sanidad (que decide **qué** tarea debe existir y delega el
**cómo**) y el `TaskSyncHandler`. Es una entidad mutable sincronizada por put + LWW, no un hecho
inmutable.

### notifications

**Despacho** desde el inbox `alerts` hacia el ledger `notifications`, sin reinventar reglas. En el
canal `in_app` la notificación se entrega por existir en el feed, así que nace `delivered`; el
estado de lectura es aparte.

### media

**Fotos del animal** y entrega por URL firmada. Techo por imagen como respaldo: la web achica la
foto en el navegador antes de subir, así que lo normal son ~300 KB; el límite existe para el
cliente que no achica.

> **Único módulo sin pruebas de integración.** Tiene un archivo de pruebas de unidad. Y es el
> módulo donde vive O-8 de la auditoría offline: las fotos **no tienen cola offline**.

---

## Operación y soporte

### alerts

**Motor de reglas y agenda diaria.** Expone `/agenda`, que es lo que consume el inicio del móvil, y
el ciclo de vida de la alerta (reconocer, resolver, descartar). Las reglas son configurables por
tenant vía `/alerts/rules/:code`.

### dashboard

**Centro de control diario.** `/dashboard/home` **compone** los servicios existentes —dashboard,
tasks, alerts, health, repro— en una respuesta. No duplica reglas: cada número viene de su dueño.

### reports

**Reportes esenciales.** El diferencial es el inventario del hato **a fecha**, reconstruido por el
ciclo de vida de cada animal y no por un contador mutable.

### import

**Importación por CSV** con mapeo de campos, vista previa y commit en dos fases.

### onboarding

**Hato de muestra.** Resuelve que una finca recién creada está vacía y una app vacía no muestra
para qué sirve. Se puede crear y borrar.

### documents

**El DMS del ERP:** documentos formales que envuelven un archivo y agregan tipo, emisor, vigencia y
vencimiento, con enlace polimórfico opcional a cualquier entidad.

### lab

**Laboratorios, muestras y resultados.** Desbloquea el `lab_sample_id` que quedó diferido en calidad
de leche, mortalidad, evaluaciones genéticas y análisis de suelo.

### traceability

**Guías de traslado y certificaciones.** Bounded context propio.

### hr

**Empleados, nómina y partes de trabajo.** `work_logs` cierra la captura de mano de obra que quedó
diferida en Maquinaria y Agricultura: las horas del empleado son de RRHH, no del recurso.

### agriculture

**Cultivos, labores y cosechas.** Depende de `inventory` de forma unidireccional: descuenta insumos
por consumo y suma el grano cosechado al stock.

### nutrition

**Raciones y entregas de alimento.** La única regla de la fórmula es que los porcentajes suman 100.
El `cost_per_kg` es derivado e indicativo.

### machinery

**Máquinas, mantenimiento y combustible**, con costo por hora o por kilómetro y cuánto del
mantenimiento fue por rotura.

### weather

**Estaciones y mediciones.** Una estación es un `device` de tipo `environmental` y cada medición una
fila de `sensor_readings`. Se activan **solo** esas dos tablas; la gestión de flota de dispositivos
queda fuera.

### ops

**Salud del proceso:** `/healthz`, `/readyz` y `/metrics`.

> **Sin pruebas.** Son 77 líneas, pero `/readyz` es la puerta que usa el workflow de Release para
> decidir si una imagen se publica. Ver [la deuda técnica](../planning/technical-debt.md).

---

## Cómo reproducir estos números

Los conteos de este documento salen de recorrer `apps/api/src/modules`, separar archivos de prueba
por el sufijo `.test.ts`/`.spec.ts`, y contar los decoradores `@Controller` y `@Get/@Post/@Put/
@Patch/@Delete`. Si vuelven a medirse y no coinciden, el documento quedó viejo: avisa la fecha del
encabezado.

## Qué NO cubre este inventario

- **La web** (80 páginas) y **el móvil** (17 pantallas) no están inventariados acá.
- **Las reglas de negocio** de cada módulo se mencionan solo cuando explican una decisión. El
  detalle vive en `packages/domain` y en los `.docx` de especificación.
- **El estado funcional real.** Que un módulo tenga pruebas de integración no significa que su
  funcionalidad esté completa ni validada con usuarios. Para eso, ver
  [el estado del proyecto](../planning/project-status.md).

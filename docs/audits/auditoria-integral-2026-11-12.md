# Auditoría integral — Cowinance ERP · 12 de noviembre de 2026

Estado del proyecto completo: arquitectura, backend, base de datos, sincronización, frontend,
seguridad y documentación.

**Alcance.** Todo el repositorio, sobre `2a5ad4e`. Complementa dos auditorías previas y una
específica del mismo día:

| | Qué miró | Resultado |
|---|---|---|
| [24 jul 2026](auditoria-2026-07-24.md) | Seguridad y preparación para producción | 6 hallazgos, los 6 corregidos |
| [11 nov 2026](auditoria-2026-11-11.md) | Arquitectura y cobertura | 6 hallazgos; 4 cerrados, 1 parcial |
| [12 nov 2026](auditoria-offline-2026-11-12.md) | El ciclo sin señal | 8 hallazgos; 3 corregidos, 5 abiertos |
| **Esta** | Integral: organización, documentación, seguridad, estado real | 9 hallazgos |

---

## Veredicto

**Cowinance ERP está mucho mejor construido de lo que su documentación permitía saber.**

40 módulos de API con 490 rutas, 38 de ellos con pruebas de integración contra el esquema real.
Aislamiento multi-tenant con RLS forzada sobre 143 tablas, verificado en CI contra PostgreSQL con
un rol no privilegiado. 15 invariantes de arquitectura que bloquean en cada corrida. Un protocolo
de sincronización offline con relojes híbridos y merge por campo que converge de verdad.

Eso no es un prototipo.

**El problema es otro: casi nada de eso se usó para trabajar.** El día que la app móvil corrió por
primera vez en un teléfono —el mismo día de esta auditoría— aparecieron seis defectos en una tarde
que ni los 253 tests ni dos auditorías previas habían visto. Uno de ellos, la pantalla de
Sincronización, llevaba meses siendo **inalcanzable desde la interfaz**: existía, se mantenía, y
no había forma de llegar a ella.

Esa es la brecha que define el estado del proyecto: **no entre lo construido y lo que falta
construir, sino entre lo construido y lo validado.**

---

## Hallazgos

| | Hallazgo | Gravedad |
|---|---|---|
| [A-1](#a-1) | Fallos de escritura en SQLite sin diagnosticar | **Alta** |
| [A-2](#a-2) | El ciclo offline completo nunca se probó en un teléfono | **Alta** |
| [A-3](#a-3) | La web tiene 37.000 líneas y ratio de pruebas 0,08 | **Alta** |
| [A-4](#a-4) | Un changeset rechazado tranca la cola para siempre | **Alta** |
| [A-5](#a-5) | `nodemailer` con vulnerabilidad alta en producción | Media |
| [A-6](#a-6) | Documentación abundante, fragmentada y sin entrada | Media |
| [A-7](#a-7) | Tres cifras distintas para el mismo dato en tres lugares | Media |
| [A-8](#a-8) | `ops` decide despliegues y no tiene pruebas | Media |
| [A-9](#a-9) | 14 especificaciones binarias sin garantía de vigencia | Baja |

---

<a id="a-1"></a>

### A-1 · Fallos de escritura en SQLite sin diagnosticar

**Gravedad: alta.** No porque sepamos que es grave, sino porque **no sabemos qué es** y toca la
premisa central del producto.

**Evidencia.** Con la app en un teléfono real, el contador de escrituras locales fallidas llegó a
32, después a 90, y a 57 tras reinstalar. **Sube con cada recarga de pantalla.**

**Descartado con pruebas:**

| Hipótesis | Cómo se descartó |
|---|---|
| Falta de espacio | Un disco lleno no hace subir el contador con cada recarga |
| El SQL está mal | El esquema y las cuatro sentencias de escritura se ejecutaron contra SQLite: pasan |
| Mal uso de la librería | `runAsync` variádico y `execAsync` con `PRAGMA` están documentados así para el SDK 57 |

**Lo que lo hace sospechoso.** `storage.native.ts` **nunca había corrido hasta ese día**: en el
navegador corre un adaptador distinto, el de AsyncStorage. Es un camino de código entero que se
estrenó en un teléfono.

**Recomendación.** Obtener el error exacto, que desde `1.0.1` la app muestra y **graba en un
registro que no depende de SQLite** — el diagnóstico de una base que no escribe no puede guardarse
en esa base. La etiqueta del fallo decide la gravedad: `queued` o `event:*` significa que se pierde
trabajo; `cursor` o `meta` significa que el siguiente sync lo reescribe.

---

<a id="a-2"></a>

### A-2 · El ciclo offline completo nunca se probó en un teléfono

**Evidencia.** No existe registro de haber ejecutado la secuencia completa: capturar sin señal,
**cerrar la app del todo**, reabrirla y verificar que lo capturado sobrevive.

**Por qué es alta.** Es la promesa central del producto. Todo lo verificado se verificó en
navegador o con tests, y el adaptador que guarda los datos en un teléfono real **no corre en el
navegador** (ver A-1).

**Recomendación.** Ejecutarla y registrar el resultado. Es la tarea B-02 del backlog y, junto con
A-1, lo único verdaderamente P0.

---

<a id="a-3"></a>

### A-3 · La web tiene 37.000 líneas y ratio de pruebas 0,08

```
apps/api       37.383 loc   ratio 0,64
apps/web       37.087 loc   ratio 0,08   ← mismo tamaño, ocho veces menos protección
packages/domain 10.461 loc  ratio 0,52
apps/mobile      9.386 loc  ratio 0,22
```

**Por qué está así, y no es descuido.** El runner solo incluye `.ts`, no `.tsx`. La primera vuelta
(noviembre) extrajo helpers puros y los cubrió; los componentes quedan fuera por construcción.

**Lo que agrava el riesgo:** son 80 páginas, y la web es la interfaz donde se hace el trabajo
administrativo real de la finca.

**Recomendación.** Decidir el criterio y escribirlo como ADR: runner de componentes, Playwright
sobre flujos críticos, o aceptar el riesgo documentado. Las tres son defendibles; **seguir sin
decidir no lo es**, porque cada página nueva agranda el problema.

---

<a id="a-4"></a>

### A-4 · Un changeset rechazado tranca la cola para siempre

Hallazgo O-3 de la [auditoría del ciclo sin señal](auditoria-offline-2026-11-12.md), repetido acá
por su gravedad.

Un push rechazado por permisos o por tabla desconocida se reintenta cada 60 segundos **para
siempre**, y la cola entera deja de drenar, incluida la parte que el rol sí puede escribir.

**La escena:** a un operario le bajan el rol mientras está en el potrero. Había cargado un servicio
reproductivo y después 40 pesadas. Al volver la señal, las 40 pesadas legítimas **no suben nunca**,
y la única salida es borrar la base local.

**Recomendación.** Cuarentena por changeset, preservando la garantía actual de que un changeset
rechazado no se aplica parcialmente.

---

<a id="a-5"></a>

### A-5 · `nodemailer` con vulnerabilidad alta en producción

**Evidencia.** `npm audit`: 19 vulnerabilidades en la raíz (2 críticas, 2 altas) y 14 en el móvil
(4 altas).

**La lectura correcta de esos números importa más que los números:**

| | Paquete | ¿Viaja a producción? |
|---|---|---|
| **Crítica** | `vitest`, `tinypool` | **No.** Dependencias de desarrollo |
| **Alta** | `nodemailer` | **Sí.** La API manda correo |
| **Alta** | `postcss` | No: compilación. Arreglarlo pide Next 16 |
| **Alta** | `expo-router` | **Sí**, dentro del APK |

Reportar «2 vulnerabilidades críticas» sin decir que son del runner de tests sería alarmismo. La
que exige acción es `nodemailer`.

**Recomendación.** Subir `nodemailer` a la 10.x (salto mayor, con pruebas que cubren el servicio).
`expo-router` depende del calendario de Expo. `vitest` 5 queda para cuando haya hueco.

---

<a id="a-6"></a>

### A-6 · Documentación abundante, fragmentada y sin entrada

**Evidencia al momento de auditar:**

```
48 documentos de sprint · 17 ADRs · 3 auditorías · 5 docs de producto
14 especificaciones .docx · README de 543 líneas
```

Y sin embargo: no existía `docs/README.md`, no existía `AGENTS.md` en la raíz, no existía
`CONTRIBUTING.md`, y **los 40 módulos de API no tenían inventario**. Saber qué hacía un módulo
exigía leerlo.

**El diagnóstico correcto no es «falta documentación» sino «falta entrada».** Es una distinción que
cambia la solución: crear un árbol nuevo habría añadido una cuarta ubicación paralela.

**Corregido en esta auditoría** — ver [el registro de cambios](#cambios).

**Hallazgo relacionado:** `herd` (2.910 líneas, 6 servicios) y `health` (2.615, 8 servicios) son
los **únicos dos módulos sin comentario de cabecera**, y son los más grandes y los que todo lo
demás referencia.

---

<a id="a-7"></a>

### A-7 · Tres cifras distintas para el mismo dato en tres lugares

El número de tablas con RLS aparecía como **142** en el README, **150** en la auditoría de
noviembre y **140** en comentarios del código.

La fuente única —`RLS_TABLES` en `apps/api/src/db/rls.ts`— tiene **142**.

> **Corrección del 2 de diciembre de 2026.** Esta auditoría dijo 143 y mandó a corregir el README
> de 142 a 143, es decir, REEMPLAZÓ el número correcto por uno equivocado. El conteo se hizo
> contando cadenas entre comillas y una de ellas —`'push_worker'`— está dentro de un comentario.
> Medido de nuevo de dos maneras independientes: `RLS_TABLES.length`, que es lo que la propia API
> escribe en su log al arrancar, da **142**; contar las líneas del arreglo, también. El esquema
> canónico declara **143 tablas**, que es un número distinto y de otra cosa: 131 tienen
> `tenant_id`, 12 son catálogos globales.
>
> El hallazgo se confirma a sí mismo de la peor manera: la corrección tenía el mismo defecto que
> lo que corregía —un número sin medición reproducible— y por eso duró dos semanas en cuatro
> documentos.

**Por qué importa más de lo que parece.** No es el número: es que tres documentos afirmaran con
seguridad algo que ninguno había contado. Un dato sin procedencia envejece sin avisar y, cuando
alguien lo usa para decidir, el error ya no es tipográfico.

> Yo mismo conté 150 en el primer intento, porque mi búsqueda sumaba los otros tres arreglos del
> archivo. Lo detecté al verificar por segunda vez. Es exactamente el mecanismo por el que estas
> cifras se propagan.

**Corregido** en el README. **Recomendación:** que todo número en documentación diga cómo
reproducirse.

---

<a id="a-8"></a>

### A-8 · `ops` decide despliegues y no tiene pruebas

77 líneas, tres rutas: `/healthz`, `/readyz`, `/metrics`.

`/readyz` **es la puerta que usa el workflow de Release** para decidir si una imagen candidata se
publica. Un falso positivo publica una imagen rota; un falso negativo bloquea un release bueno.

Es, junto con `animal-history` —que es un esqueleto deliberado (ADR-0009) y por lo tanto no
cuenta—, el único módulo de la API sin un solo test.

---

<a id="a-9"></a>

### A-9 · 14 especificaciones binarias sin garantía de vigencia

`docs/` contiene 14 `.docx` y un `.pdf`: Arquitectura, Modelo de Datos, APIs, Catálogo de Módulos,
Roadmap, Sistema IA, Gemelo Digital y seis módulos.

Son binarios en un repositorio de código: no se diferencian, no pasan por revisión, y nada
garantiza que coincidan con el código. Son la fuente más probable de deriva, porque nadie los
actualiza al cambiar una función.

**Recomendación.** Decidir cuáles siguen siendo fuente de verdad. Mientras tanto queda escrito en
el índice: **cuando un `.docx` y el código discrepan, manda el código.**

---

## Lo que está sólido

No todo hallazgo es un problema. Lo que esta auditoría encontró bien hecho, y conviene no romper:

- **Aislamiento multi-tenant.** RLS forzada sobre 143 tablas, con fuente única en `rls.ts`
  consumida tanto por el arranque como por la verificación, y comprobada en CI contra PostgreSQL
  real con un rol no privilegiado. Es la parte más seria del sistema.
- **Pruebas de integración contra el esquema real**, no contra mocks: 38 de 40 módulos.
- **15 invariantes verificados por máquina** en cada corrida. Las convenciones que dependen de que
  alguien se acuerde no sobreviven; estas sí.
- **El Release no publica una imagen que no levantó.** Construye, levanta el stack completo, usa
  `/readyz` como puerta, comprueba las migraciones, y recién entonces publica **por SHA**.
- **Cero ciclos de dependencia** entre 40 módulos, verificado con madge.
- **Los comentarios de cabecera.** Explican qué se rompió antes y por qué la solución es la que es.
  Es el mayor activo del repositorio para quien llega nuevo, y permitió construir el inventario de
  módulos sin inventar nada.
- **Respaldo y restauración ensayados enteros en cada corrida de CI**, no solo el respaldo.

---

## Validación ejecutada

Qué se corrió para esta auditoría, con su resultado. La distinción entre **comprobado**, **fallido**
y **no verificado** es deliberada.

| Verificación | Comando | Resultado |
|---|---|---|
| Invariantes de arquitectura | `npm run audit:arch` | ✅ **15/15**, incluye typecheck de 5 paquetes, suite completa y lint del móvil |
| Suite de pruebas | incluida en el gate | ✅ **253 tests** en verde |
| Typecheck del móvil | `npx tsc --noEmit` | ✅ limpio |
| Linter del móvil | `npx expo lint` | ✅ 0 errores, 0 advertencias |
| Compilación del APK | `./gradlew assembleRelease` | ✅ APK firmado y verificado |
| Dependencias | `npm audit` | ⚠️ 19 en raíz (2 críticas dev), 14 en móvil |
| Integridad del repositorio | `git fsck` | ✅ sano |
| Comandos documentados | verificados contra `package.json` | ✅ 9/9 existen |
| Enlaces de la documentación nueva | validados uno por uno | ✅ 48/48 resuelven |
| Stack desplegado con TLS | `curl` desde internet | ✅ web 200, `healthz`/`readyz` ok, 80→443 |
| Ciclo de captura y subida | app en teléfono real → timeline del servidor | ✅ el evento llegó con su texto exacto |
| Subida y descarga de foto | API del entorno de control | ✅ 201 / 200, y 400 con token alterado |

### No verificado

Lo que esta auditoría **no** comprobó, para que nadie lo dé por revisado:

- **`npm run verify:rls` y `verify:permisos` no se ejecutaron en esta pasada.** Corren en CI y
  estaban en verde en el último push, pero no se volvieron a correr localmente acá.
- **Las pruebas E2E de Playwright de la web** no se ejecutaron.
- **El rendimiento con volumen real.** El bootstrap de sync trae el hato entero en una respuesta;
  con 65 animales anda, con 5.000 nunca se midió.
- **El ciclo offline en un teléfono** (A-2).
- **Los envíos de correo y las notificaciones push reales**, bloqueados por falta de SMTP y por la
  decisión D-4.
- **Los 48 documentos de sprint y los 14 `.docx`** no se leyeron uno por uno; se inventariaron.

---

<a id="cambios"></a>

## Cambios realizados en esta auditoría

Solo documentación y organización. **Ningún cambio de código, ninguna migración, ningún commit.**

| Archivo | Qué es |
|---|---|
| `AGENTS.md` *(nuevo)* | Guía para agentes y personas nuevas: stack real, mapa, comandos, los 15 invariantes, trampas de multi-tenancy y sync, qué verificar antes de dar algo por terminado |
| `docs/README.md` *(nuevo)* | Índice único de los ~80 documentos existentes |
| `docs/modules/README.md` *(nuevo)* | Inventario de los 40 módulos con rutas, pruebas, dependencias y limitaciones |
| `docs/architecture/overview.md` *(nuevo)* | Cómo encajan las piezas, con diagramas |
| `docs/planning/project-status.md` *(nuevo)* | Estado por **grado de evidencia**, no de intención |
| `docs/planning/backlog.md` *(nuevo)* | 19 tareas con criterios de aceptación + 6 decisiones pendientes |
| `docs/planning/roadmap.md` *(nuevo)* | Seis etapas, sin fechas inventadas |
| `docs/planning/technical-debt.md` *(nuevo)* | 13 deudas con evidencia, y lo que parece deuda y no lo es |
| `docs/audits/auditoria-integral-2026-11-12.md` *(nuevo)* | Este documento |
| `README.md` *(modificado)* | Corrección de A-7: 142 → 143 tablas, en dos lugares — **revertida el 2-12-2026: el número correcto era 142** |

---

## Qué hacer ahora

El orden está en el [roadmap](../planning/roadmap.md). En una línea:

**Averiguar si se pierden datos** (A-1, A-2). Todo lo demás puede esperar a esa respuesta, y si
resulta mal, reordena el resto.

---

## Limitaciones de esta auditoría

- Se hizo **leyendo el código y ejecutando lo ejecutable**, no usando el sistema para gestionar una
  finca. Lo que no se puede ver así, no se vio — y la lección del día es precisamente que ese modo
  tiene un techo: seis defectos aparecieron al usar la app veinte minutos.
- **No se auditó el frontend página por página.** 80 páginas; se midió el volumen y la cobertura,
  no la calidad de cada una.
- **No se revisaron las reglas de negocio contra la realidad del dominio.** Que una regla esté bien
  implementada no dice que sea la regla correcta para una finca; eso lo valida un productor.
- **Las cifras tienen fecha.** Están medidas sobre `2a5ad4e` y envejecen; cada documento dice cómo
  reproducirlas.

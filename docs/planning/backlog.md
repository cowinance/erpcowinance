# Backlog — Cowinance ERP

Tareas pendientes, priorizadas, con criterios de aceptación verificables.

**Actualizado:** 12 de noviembre de 2026, sobre `2a5ad4e`.

---

## Prioridades

| | Qué significa | Cuántas hay |
|---|---|---|
| **P0** | Riesgo real de pérdida de datos o de dejar el sistema inusable. Se atiende antes que nada | 2 |
| **P1** | Rompe una promesa del producto o bloquea el avance | 4 abiertas (B-03 y B-04 cerradas) |
| **P2** | Mejora sustancial, sin urgencia | 7 |
| **P3** | Conviene, no apura | 4 |

**P0 está reservado de verdad.** Dos tareas. Si todo fuera P0, nada lo sería.

Las tareas que empiezan con **D-** son **decisiones**, no trabajo: no las puede tomar un agente ni
un desarrollador solo, y bloquean tareas que sí son trabajo.

---

## P0 — Riesgo de pérdida de datos

### B-01 · Diagnosticar y corregir los fallos de escritura en SQLite

**Descripción.** Con la app en un teléfono real, el contador de escrituras locales fallidas sube
con cada recarga de pantalla (se vieron 32, 90 y 57). La causa es desconocida.

**Justificación.** Toca la premisa central del sistema: que lo capturado sobrevive en el
dispositivo hasta que haya señal. Si falla la escritura de un changeset en cola, se pierde trabajo
del día al cerrar la app. Si falla solo el cursor, no se pierde nada. **No sabemos cuál de las
dos.**

**Dependencias.** Ninguna técnica. Necesita que alguien use la app y reporte la etiqueta del fallo,
que desde `1.0.1` aparece en la franja del inicio y queda grabada en Menú → Sincronización.

**Criterios de aceptación.**
1. Se conoce y documenta el error exacto que devuelve `expo-sqlite`.
2. Si la causa es del código, está corregida y hay una prueba que falla sin el arreglo.
3. Si la causa es del dispositivo, está documentada y la app lo informa con precisión.
4. Una jornada de capturas sobrevive a cerrar y reabrir la app sin señal.

**Riesgos.** El diagnóstico depende de reproducirlo; puede no aparecer en todos los teléfonos. Si
el contador deja de subir sin que hayamos cambiado nada, **no asumir que se arregló**.

**Estado:** abierto · **Deuda:** [DT-1](technical-debt.md#dt-1)

---

### B-02 · Probar el ciclo offline completo en un teléfono

**Descripción.** Activar modo avión, capturar varios registros, **cerrar la app del todo**,
reabrirla todavía sin señal, verificar que los pendientes siguen, reconectar y confirmar que suben.

**Justificación.** Es la promesa central del producto y **nunca se ejecutó**. Todo lo verificado se
verificó en navegador o con tests, y el adaptador de SQLite ni siquiera corre en el navegador.

**Dependencias.** APK instalado (hecho, `1.0.2`).

**Criterios de aceptación.**
1. Lo capturado sin señal sobrevive a cerrar la app por completo.
2. El contador de pendientes refleja lo real en todo momento.
3. Al reconectar, el contador baja a cero y los registros aparecen en la web.
4. Queda registrado qué se capturó, cuánto tardó y qué se observó.

**Riesgos.** Si falla, probablemente arrastre a B-01 y cambie la prioridad de todo lo demás.

**Estado:** abierto

---

## P1 — Rompe una promesa o bloquea

### B-03 · Cuarentena para el changeset que el servidor rechaza — **CERRADA**

**Descripción.** Un push rechazado por permisos o por tabla desconocida se reintentaba cada 60
segundos para siempre y **la cola entera dejaba de drenar**, incluida la parte sana.

**Justificación.** Un cambio de rol mientras alguien está en el potrero dejaba 40 pesadas
legítimas sin subir, sin más salida que borrar la base local.

**Criterios de aceptación — cómo se cumplieron.**
1. ✅ `rejected: [{ seq, code, title, detail }]` en la respuesta del push. Códigos estables:
   `sync.sin_permiso`, `sync.tabla_desconocida`, `sync.unsupported_op`.
2. ✅ `SyncDevice.sync` mueve el rechazado a cuarentena y la cola drena. Probado en
   `packages/sync-core/src/quarantine.test.ts` (el segundo push no manda nada).
3. ✅ Tarjeta «Apartado sin subir» en la pantalla de Sincronización, con el motivo, qué hacer y
   el contenido en palabras («Pesaje · 412 kg»), visible sin señal.
4. ✅ Descartar pide dos toques; nada en el motor llama a `discardQuarantined` solo. Además
   quedó **Reintentar**, para cuando la causa desaparece.
5. ✅ `apps/api/src/modules/sync/sync-cuarentena.integration.test.ts`: la escena de O-3 con tres
   pesadas y un servicio rechazado. Comprobado revirtiendo `sync.service.ts`: 3 de 5 tests fallan
   sin el arreglo.

**El riesgo se respetó.** La unidad de rechazo sigue siendo el changeset entero: nunca se aplica
parcialmente. Y un cliente que no declara `supports_quarantine` recibe el rechazo del push completo
igual que antes — sin eso, una app vieja borraría en silencio lo que el servidor apartó.

**Lo que no cubre:** lo apartado sigue viéndose aplicado en el teléfono. Anotado como
[DT-18](technical-debt.md#dt-18).

**Estado:** cerrada · **Deuda:** [DT-2](technical-debt.md#dt-2) resuelta

---

### B-04 · Cola offline para las fotos — **CERRADA**

**Descripción.** `FotosDelAnimal` subía por HTTP directo. Sin señal la foto fallaba y no quedaba
nada.

**Justificación.** Era la única captura que no cumplía la promesa del resto de la app, y la foto de
una lesión en el corral no se puede volver a tomar al día siguiente.

**Criterios de aceptación — cómo se cumplieron.**
1. ✅ La foto se encola y **se ve, con su imagen**, en la ficha del animal y en Sincronización,
   marcada «En espera». No un contador: la miniatura, que es cómo la persona reconoce lo que sacó.
2. ✅ Tabla propia `photo_queue` en SQLite. El `savePhoto` se **espera** antes de decir que quedó
   guardada, al revés que las mutaciones del motor: una foto que la persona cree a salvo y no lo
   está es el peor desenlace posible.
3. ✅ Se drena después de cada sync exitoso — `lastSyncAt` es la mejor evidencia de que hay red.
   De a una, la más vieja primero, y se detiene en el primer fallo pasajero para no gastar radio
   y batería cuando ya se sabe que no hay señal.
4. ✅ `TECHO_BYTES` = 24 MB (~80 fotos ya achicadas). Se avisa al 75% y **se consulta antes de
   abrir la cámara**: enterarse de que no hay lugar con la foto ya sacada es perderla igual.

**El riesgo se respetó.** El techo entró con la primera versión, no «más adelante». Lo rechazado
también cuenta para el techo: si no contara, tres fotos rechazadas y olvidadas lo dejarían sin
sentido.

**Más de lo que pedía.** Un rechazo definitivo del servidor (rol sin permiso, animal inexistente,
imagen inválida) **aparta** la foto con su motivo en vez de trancar la cola, con Reintentar y
Descartar — la misma regla que la cuarentena de [B-03](#b-03--cuarentena-para-el-changeset-que-el-servidor-rechaza--cerrada).
Y `POST /animals/:id/photos` pasó a ser **idempotente**: el vínculo con el animal ya no se duplica
si la respuesta se pierde y la cola reintenta, que con una cola automática deja de ser una rareza.

**Lo que NO cubre:** B-06 sigue abierto, así que la foto que **sí** sube termina en el disco del
contenedor y se pierde en el próximo despliegue. La cola cumple su parte; el destino final no es
suyo. Y una foto rechazada por `animal.not_found` necesita un toque de Reintentar
([DT-19](technical-debt.md#dt-19)).

**Estado:** cerrada · **Deuda:** [DT-5](technical-debt.md#dt-5) resuelta

---

### B-05 · Decidir cómo se prueba la web

**Descripción.** 37.087 líneas con ratio de pruebas 0,08. Decidir entre runner de componentes,
Playwright para flujos críticos, o aceptar y documentar el riesgo.

**Justificación.** Es el mayor riesgo del repositorio por volumen sin cobertura.

**Criterios de aceptación.**
1. La decisión está escrita como ADR, con alternativas y consecuencias.
2. Si se adopta un runner, hay al menos un flujo crítico cubierto y corriendo en CI.
3. El gate refleja el criterio elegido.

**Riesgos.** Adoptar un runner de componentes añade mantenimiento permanente. Decidir «no probar»
es legítimo si se escribe por qué.

**Estado:** abierto · **Deuda:** [DT-3](technical-debt.md#dt-3)

---

### B-06 · Bucket S3 privado y usuario IAM

**Descripción.** El entorno de control usa `STORAGE_DRIVER=local`: las fotos van al disco del
contenedor y se pierden en cada despliegue.

**Justificación.** Sin esto no se puede probar el ciclo de fotos de forma realista: B-04 ya
encola y sube, pero la foto que llega al servidor se pierde en el próximo despliegue.

**Dependencias.** **Requiere acción humana en AWS.**

**Criterios de aceptación.**
1. Bucket privado con acceso público bloqueado.
2. Usuario IAM con permiso **solo** sobre ese bucket; nunca credenciales de la cuenta raíz.
3. `S3_REGION` real y `S3_FORCE_PATH_STYLE=false` (en AWS; R2/MinIO exigen lo contrario).
4. Subida y descarga por URL firmada verificadas contra el servidor.

**Riesgos.** Las credenciales viven en texto plano en el `.env` del servidor. De ahí que el usuario
IAM deba estar acotado a ese bucket.

**Estado:** bloqueado por acción humana

---

### B-07 · SMTP en el entorno de control

**Descripción.** `EMAIL_PROVIDER=log`: el correo se imprime en el log.

**Justificación.** Sin SMTP no se puede probar el alta de usuario real, la verificación de email ni
el reset de contraseña — tres flujos construidos y nunca ejercitados de punta a punta.

**Criterios de aceptación.**
1. `APP_BASE_URL` apunta al dominio del entorno, no a localhost.
2. Un alta real recibe el correo y el enlace funciona.
3. Un reset de contraseña completo funciona.

**Riesgos.** El error clásico es que el correo llegue y el enlace no sirva, porque `APP_BASE_URL`
quedó en localhost. Es difícil de diagnosticar justamente porque el correo llegó.

**Estado:** bloqueado por acción humana

---

### B-08 · Actualizar `nodemailer`

**Descripción.** Vulnerabilidad alta en la única dependencia comprometida que **viaja a
producción**. El arreglo es un salto mayor.

**Criterios de aceptación.**
1. `nodemailer@10.x` instalado.
2. Las pruebas del servicio de correo pasan.
3. Un envío real verificado (depende de B-07).

**Riesgos.** Salto mayor: leer el changelog antes.

**Estado:** abierto · **Deuda:** [DT-4](technical-debt.md#dt-4)

---

## P2 — Mejora sustancial, sin urgencia

### B-09 · Tope a la deriva del reloj

`MAX_DRIFT` en `HlcClock.receive` y validación del HLC en el servidor al aceptar el push.

**Aceptación:** un HLC remoto absurdamente adelantado no mueve el reloj local y queda registrado;
hay prueba del contagio evitado. · **Deuda:** [DT-6](technical-debt.md#dt-6)

### B-10 · Que el pull drene

`sync()` sigue pidiendo mientras `changesets.length === limit`, y la respuesta informa cuánto falta
para que la pantalla lo diga.

**Aceptación:** un dispositivo con 1.200 changesets pendientes se pone al día en una sola
sincronización. · **Deuda:** [DT-7](technical-debt.md#dt-7)

### B-11 · Pruebas para `ops`

**Justificación:** `/readyz` decide si un release se publica y no tiene un solo test.

**Aceptación:** `/readyz` devuelve no-listo con la base caída y listo con la base arriba, cubierto
por integración. · **Deuda:** [DT-8](technical-debt.md#dt-8)

### B-12 · Config plugin para la arquitectura del APK

Que `reactNativeArchitectures` viva en el repositorio y no se pierda en cada `prebuild`.

**Aceptación:** tras `expo prebuild --clean`, `gradle.properties` conserva el valor sin
intervención. · **Deuda:** [DT-10](technical-debt.md#dt-10)

### B-13 · Comentario de módulo en `herd` y `health`

Los dos módulos más grandes, los únicos sin explicación de conjunto.

**Aceptación:** cada uno abre con qué resuelve, qué entidades gobierna y de qué depende.
· **Deuda:** [DT-9](technical-debt.md#dt-9)

### B-14 · Medir el bootstrap con volumen real

El bootstrap trae el hato entero en una respuesta. Con 65 animales anda; con 5.000 nunca se midió.

**Aceptación:** medición registrada con 1.000 y 5.000 animales — tamaño de respuesta, tiempo de
consulta y memoria del teléfono al hidratar.

### B-15 · Índice de los 48 documentos de sprint

**Aceptación:** `docs/sprints/README.md` con fecha, módulo y si sigue vigente.
· **Deuda:** [DT-11](technical-debt.md#dt-11)

---

## P3 — Conviene, no apura

### B-16 · Decidir qué pasa con las 14 especificaciones `.docx`

Cuáles siguen siendo fuente de verdad, cuáles son históricas y cuáles conviene pasar a Markdown.
· **Deuda:** [DT-12](technical-debt.md#dt-12)

### B-17 · Subir a `vitest` 5

Crítica nominal, riesgo real bajo: es dependencia de desarrollo. Salto mayor que toca la
configuración de todo el repositorio. · **Deuda:** [DT-13](technical-debt.md#dt-13)

### B-18 · `CHANGELOG.md`

Hoy la historia vive en los mensajes de commit, que son buenos, y en 48 documentos de cierre.

### B-19 · Política de versionado de la API

Todo cuelga de `/v1` sin política escrita de evolución ni de ruptura.

---

## Decisiones pendientes (bloquean trabajo)

| | Decisión | Qué bloquea |
|---|---|---|
| **D-1** | Marca del lector RFID por Bluetooth | El lector y el OCR de caravanas |
| **D-2** | Distribución del APK: tienda o interna | Hoy se firma con la clave de depuración, **no distribuible** |
| **D-3** | ¿Hay un Mac disponible? | Toda compilación para iOS |
| **D-4** | Servicio de reporte de fallos | Los fallos quedan solo en el teléfono |
| **D-5** | Duración del refresh para dispositivos de campo | Hoy 7 días; un teléfono que no ve red una semana queda inservible (O-7) |
| **D-6** | Paleta: tres decisiones abiertas | Fase 3 del plan móvil |

---

## Cómo usar este backlog

- Una tarea entra con **criterio de aceptación verificable**. «Mejorar X» no es criterio.
- Una tarea sale cuando los criterios se cumplen **y se registró la verificación**.
- Si una tarea se bloquea, se anota por qué y se sigue con otra.
- Las prioridades se revisan cuando llega evidencia nueva, no por antigüedad.

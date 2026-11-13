# Roadmap — Cowinance ERP

En qué orden conviene trabajar, y por qué ese orden.

**Actualizado:** 12 de noviembre de 2026, sobre `2a5ad4e`.

---

## Por qué no hay fechas

No hay suficiente información para estimar con honestidad: no se conoce la disponibilidad del
equipo, varias tareas dependen de decisiones humanas pendientes, y la etapa 1 depende de un
diagnóstico que todavía no tenemos.

**Lo que sí está determinado es el orden**, y eso vale más que una fecha inventada. Cada etapa
existe porque la siguiente no tiene sentido sin ella.

---

## Dónde está el proyecto

Vale situarse antes de planificar. Cowinance ERP **no es un proyecto temprano**:

```
40 módulos de API · 490 rutas · 38 con pruebas de integración
80 páginas web · 17 pantallas móviles · 142 tablas con RLS forzada
15 invariantes de arquitectura verificados en cada corrida
```

El problema no es construir funcionalidad. Es que **casi nada se usó para trabajar de verdad**, y
el día que la app corrió por primera vez en un teléfono aparecieron seis defectos en una tarde que
ni los tests ni la auditoría habían visto.

Eso define el roadmap: la prioridad no es agregar, es **convertir lo construido en algo
confiable**.

---

## Etapa 1 · Saber si se pierden datos

**Lo único que importa ahora.** Todo lo demás puede esperar a esta respuesta.

| | |
|---|---|
| [B-01](backlog.md) | Diagnosticar los fallos de escritura en SQLite |
| B-02 | Probar el ciclo offline completo en un teléfono |

**Por qué primero.** Un ERP ganadero cuya app de campo pierde capturas no tiene ningún otro
problema relevante. Y hoy **no sabemos** si las pierde: el contador de fallos sube con cada
recarga y nunca se probó cerrar la app sin señal y reabrirla.

**Qué desbloquea.** Si el resultado es malo, reordena todo el roadmap. Si es bueno, se puede
avanzar con confianza. En los dos casos, es información que cambia decisiones — por eso va primero.

**Cómo se sabe que terminó.** El error de SQLite está identificado y documentado; una jornada de
capturas sobrevive a cerrar y reabrir la app sin señal.

---

## Etapa 2 · Que la cola no se trabe y las fotos no se pierdan

| | |
|---|---|
| B-03 | Cuarentena para el changeset rechazado |
| B-06 | Bucket S3 privado + usuario IAM *(acción humana)* |
| B-04 | Cola offline para las fotos |
| B-07 | SMTP en el entorno de control *(acción humana)* |

**Por qué acá.** Son las dos promesas que el sistema hace y hoy no cumple del todo: que nada se
queda sin subir, y que una foto tomada en el corral llega.

**Orden interno.** B-06 antes que B-04: encolar fotos que después se pierden en el despliegue no
arregla nada. B-07 desbloquea tres flujos construidos y jamás ejercitados — alta real, verificación
de email, reset de contraseña.

**Dependencia externa.** B-06 y B-07 **no las puede hacer un agente**: requieren crear recursos en
AWS y contratar un SMTP.

---

## Etapa 3 · Decidir cómo se prueba la web

| | |
|---|---|
| B-05 | Decidir y empezar a aplicar el criterio de pruebas de la web |

**Por qué una etapa propia.** 37.000 líneas con ratio 0,08 es el mayor riesgo por volumen del
repositorio, y resolverlo no es una tarea sino una **decisión con consecuencias de mantenimiento
permanente**.

Hasta que esté decidida, cada página nueva agranda el problema.

**Lo que NO es.** No es «escribir tests de la web». Es elegir el criterio: runner de componentes,
Playwright sobre flujos críticos, o aceptar el riesgo por escrito. Las tres son defendibles; la que
no lo es, es seguir sin decidir.

---

## Etapa 4 · Robustez del sync bajo condiciones reales

| | |
|---|---|
| B-09 | Tope a la deriva del reloj |
| B-10 | Que el pull drene |
| B-11 | Pruebas para `ops` |
| B-14 | Medir el bootstrap con volumen real |

**Por qué después.** Son fallos que requieren condiciones poco frecuentes —un reloj mal puesto,
semanas sin señal, miles de animales— pero que cuando ocurren son difíciles de diagnosticar y
corrompen datos en silencio.

B-14 merece atención: el bootstrap trae el hato entero en una respuesta. Con 65 animales anda. El
día que una finca tenga 5.000, nadie sabe qué pasa.

---

## Etapa 5 · Que el APK sea distribuible

| | |
|---|---|
| **D-2** | Decidir: tienda o distribución interna |
| | Clave de firma propia y su custodia |
| B-12 | Config plugin para la arquitectura |

**Por qué no antes.** Hoy el APK se firma con la **clave de depuración**, que es pública. Sirve
para que una persona pruebe en su teléfono; no sirve para repartir, ni siquiera a dos personas de
la finca.

**La advertencia que hay que entender antes de decidir.** Una clave de firma propia hay que
guardarla para siempre: si se pierde, **no se puede volver a actualizar la app nunca más**, ni
Google puede reponerla. No es un trámite.

---

## Etapa 6 · Higiene y evolución

| | |
|---|---|
| B-08 | Actualizar `nodemailer` *(se puede adelantar: es chico)* |
| B-13 | Comentario de módulo en `herd` y `health` |
| B-15 | Índice de los documentos de sprint |
| B-16 | Decidir qué pasa con los `.docx` |
| B-17 | Subir a `vitest` 5 |
| B-18 | `CHANGELOG.md` |
| B-19 | Política de versionado de la API |

**B-08 es la excepción:** es la única vulnerabilidad alta que viaja a producción y el arreglo es
chico. Conviene adelantarla a cualquier etapa donde haya un hueco.

---

## Lo que deliberadamente NO está en el roadmap

Para que nadie lo busque:

- **Microservicios.** El monolito modular está argumentado en el ADR-0001 y funciona. 40 módulos
  con fronteras claras y cero ciclos de dependencia verificados en cada corrida.
- **Cambiar de ORM.** No hay ORM: SQL directo con `pg`. Es una decisión, no una carencia.
- **Reescribir la app móvil en nativo.** Evaluado y descartado con medidas en el
  [plan móvil](../plans/plan-movil-2026-11.md).
- **Funcionalidad nueva de dominio.** Hay 40 módulos construidos y casi ninguno usado para
  trabajar. Agregar el 41 antes de validar los 40 agrandaría el problema.

Esta última es la decisión más importante del roadmap, y la más fácil de romper por presión.

---

## Lo que cambiaría este orden

Honestidad sobre la fragilidad del plan:

- Si **B-01 revela pérdida de datos**, todo lo demás se detiene.
- Si aparece un **cliente real con una finca grande**, B-14 sube a P0: hoy nadie sabe qué hace el
  bootstrap con 5.000 animales.
- Si se decide **distribuir el APK ya**, la etapa 5 se adelanta y D-2 pasa a ser urgente.

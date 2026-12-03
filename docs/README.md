# Documentación — Cowinance ERP

Índice de todo lo que hay. **Empezá por acá**: la documentación de este proyecto es abundante y
estaba dispersa, no escasa.

> Si venís a trabajar en el código y no a leer, el atajo es [AGENTS.md](../AGENTS.md) en la raíz.

---

## Las cuatro preguntas frecuentes

| Quiero saber… | Leé |
|---|---|
| **Qué hace cada módulo** | [modules/README.md](modules/README.md) — los 40, con rutas, pruebas y limitaciones |
| **Qué funciona de verdad** | [planning/project-status.md](planning/project-status.md) — por grado de evidencia, no de intención |
| **Qué hago ahora** | [planning/backlog.md](planning/backlog.md) — 19 tareas priorizadas, 6 decisiones pendientes |
| **Por qué está hecho así** | [adr/](adr/) — 17 decisiones de arquitectura |

---

## Planificación

Lo que define el trabajo. Se mantiene al día; si no coincide con la realidad, es un error a
corregir.

| | |
|---|---|
| [project-status.md](planning/project-status.md) | Qué existe y con qué verificación. Distingue «probado de punta a punta» de «tiene tests» de «compila» |
| [backlog.md](planning/backlog.md) | Tareas con criterios de aceptación verificables. P0 reservado: solo dos |
| [roadmap.md](planning/roadmap.md) | Seis etapas, sin fechas inventadas. Explica el orden |
| [technical-debt.md](planning/technical-debt.md) | 13 deudas con evidencia, más lo que parece deuda y no lo es |

---

## Arquitectura y decisiones

| | |
|---|---|
| [architecture/overview.md](architecture/overview.md) | **Cómo encajan las piezas**, con diagramas: monorepo, camino de una request, aislamiento por fila, sincronización offline |
| [adr/](adr/) | **17 ADRs.** Monolito modular, PGlite, offline-first, paquete de dominio, outbox, autoridad del servidor sobre derivados, propiedad de los sync handlers, tokens de diseño, changesets de origen servidor |
| [golden/business-rules.md](golden/business-rules.md) | Reglas de negocio de referencia |
| [domain-language.md](domain-language.md) | El vocabulario del dominio |
| [Cowinance_Arquitectura.docx](Cowinance_Arquitectura.docx) | Especificación original. **Binario, sin garantía de estar al día** — ver [DT-12](planning/technical-debt.md#dt-12) |

### Los ADRs que más se consultan

- [0001 — Monolito modular](adr/0001-modular-monolith.md): por qué no microservicios.
- [0002 — PGlite y PostgreSQL](adr/0002-pglite-postgresql.md): por qué SQL directo y sin ORM.
- [0003 — Offline-first](adr/0003-offline-first.md): la premisa del móvil.
- [0008 — Propiedad de los sync handlers](adr/0008-sync-handler-ownership.md): por qué el módulo
  de sync no tiene reglas de dominio.
- [0016 — Changesets de origen servidor](adr/0016-server-origin-changesets.md).

---

## Auditorías

Cada una mide un momento y deja registro de lo que se corrigió.

| | Qué miró | Resultado |
|---|---|---|
| [24 jul 2026](audits/auditoria-2026-07-24.md) | Seguridad y preparación para producción | 6 hallazgos, los 6 corregidos |
| [11 nov 2026](audits/auditoria-2026-11-11.md) | Arquitectura y cobertura | 6 hallazgos; 4 cerrados, 1 parcial |
| [12 nov 2026](audits/auditoria-offline-2026-11-12.md) | **El ciclo sin señal** | 8 hallazgos; 3 corregidos, 5 abiertos |
| [12 nov 2026](audits/auditoria-integral-2026-11-12.md) | **Integral**: organización, documentación, seguridad, estado real | 9 hallazgos |

La última es la más importante si vas a tocar sincronización: explica cómo funciona de verdad y
dónde falla.

---

## Operación y despliegue

| | |
|---|---|
| [despliegue-staging.md](despliegue-staging.md) | Levantar el entorno de control de cero. Incluye los datos de la instancia actual y tres fallos que cuesta diagnosticar |
| [ops/s3-archivos.md](ops/s3-archivos.md) | Almacenamiento de objetos |
| [ops/medir-volumen.md](ops/medir-volumen.md) | Medición de volumen |
| [quality-baseline.md](quality-baseline.md) | Línea base de calidad |

---

## Producto

| | |
|---|---|
| [product/product-vision.md](product/product-vision.md) | Visión |
| [product/personas.md](product/personas.md) | Para quién |
| [product/product-roadmap-2026.md](product/product-roadmap-2026.md) | Roadmap de producto |
| [product/monetization-strategy.md](product/monetization-strategy.md) | Monetización |
| [product/design-partner-strategy.md](product/design-partner-strategy.md) | Socios de diseño |

> El roadmap de **producto** responde qué construir para el negocio. El
> [roadmap técnico](planning/roadmap.md) responde en qué orden hacerlo sin romper lo que hay. No
> son el mismo documento y pueden estar en tensión.

---

## Diseño

| | |
|---|---|
| [design-system/primitives.md](design-system/primitives.md) | Primitivas |
| [design-system/P1.4.2-design-system-spec.md](design-system/P1.4.2-design-system-spec.md) | Especificación |
| [design-system/P1.4.4-closure.md](design-system/P1.4.4-closure.md) | Cierre |

La fuente única de color, espaciado y tipografía es `packages/design-tokens`, y un gate verifica
que no haya deriva.

---

## Planes de trabajo

| | |
|---|---|
| [plans/plan-movil-2026-11.md](plans/plan-movil-2026-11.md) | **Plan del móvil.** Por qué no se reescribe en nativo, qué estaba mal medido, las cuatro decisiones pendientes y las cuatro fases |
| [plans/plan-utilidad-2026-07.md](plans/plan-utilidad-2026-07.md) | Plan de utilidad (julio) |

---

## Referencia

| | |
|---|---|
| [reference/push-payload-contract.md](reference/push-payload-contract.md) | Contrato del payload de push |
| [import.md](import.md) | Importación de datos |

---

## Historial

| | |
|---|---|
| [sprints/](sprints/) | **48 documentos de cierre**, uno por módulo. Explican el porqué de cada uno. Sin índice todavía — ver [DT-11](planning/technical-debt.md#dt-11) |
| [handoff/](handoff/) | Dos traspasos de sesión de julio de 2026 |

---

## Especificaciones en `.docx`

`docs/` contiene 14 documentos de Word y un PDF: Arquitectura, Modelo de Datos, APIs, Catálogo de
Módulos, Roadmap, Sistema IA, Gemelo Digital, Design System y los módulos de Animales,
Reproducción, Lechería, Finanzas, Inventarios y Agricultura.

**Tratalos como material histórico mientras no se verifique lo contrario.** Son binarios: no se
pueden diferenciar, no pasan por revisión y nada garantiza que coincidan con el código. Cuando un
`.docx` y el código discrepan, **el código manda**. Ver [DT-12](planning/technical-debt.md#dt-12).

---

## Cómo mantener esto

- **Un tema, un lugar.** Si algo ya está documentado, se actualiza ahí; no se escribe de nuevo en
  otro archivo. La fragmentación es el problema que este índice resuelve.
- **Cada documento dice cuándo se midió.** Un número sin fecha envejece sin avisar.
- **Las afirmaciones se verifican.** Si decís «142 tablas», que salga de contarlas. Este
  repositorio tuvo tres cifras distintas para lo mismo en tres documentos.
- **Un documento nuevo entra en este índice.** Si no está acá, no existe para quien llega.

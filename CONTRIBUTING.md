# Cómo trabajar en Cowinance ERP

Esto describe **cómo se trabaja de verdad en este repositorio**, no cómo se trabaja en general.
Salió de mirar los últimos 200 commits y la configuración real.

> Si sos un agente de IA, leé primero [AGENTS.md](AGENTS.md): tiene las restricciones y las
> trampas. Esto es el proceso.

---

## Antes de nada

```bash
npm ci                          # raíz y workspaces
npm ci --prefix apps/mobile     # el móvil va aparte: NO es workspace npm
```

Olvidarse del segundo es la causa más común de que el móvil no compile.

**Node 22 o superior.** Lo pide `engines` y Expo SDK 57 necesita 22.13+.

```bash
npm run api      # API en :3001
npm run web      # Web en :3000
npm run mobile   # Móvil en el navegador (harness)
```

---

## El ciclo de trabajo

### 1 · Entender antes de tocar

Este repositorio tiene **comentarios de cabecera largos** que explican qué se rompió antes y por
qué la solución es la que es. Leelos. La mayoría de los cambios que parecen obvios ya se
intentaron de otra forma y el comentario cuenta por qué no funcionó.

Si vas a tocar sincronización o multi-tenancy, la lectura previa no es opcional: están en
[AGENTS.md](AGENTS.md).

### 2 · Cambios chicos y verificables

Un cambio que toca veinte archivos es un cambio que nadie puede revisar. Si una tarea lo exige,
partila.

### 3 · La puerta

```bash
npm run audit:arch
```

Corre typecheck de los cinco paquetes, la suite completa, el linter del móvil y **15 invariantes**.
Si pasa, el cambio es defendible.

Según lo que tocaste:

```bash
npm run verify:rls         # si creaste o modificaste una tabla
npm run verify:permisos    # si tocaste rutas o la matriz de permisos
npm run verify:backup      # si tocaste el esquema o el respaldo
```

### 4 · Verificá ejecutando, no leyendo

**Es la regla que más se incumple y la que más errores habría evitado.**

Si el cambio es observable —una pantalla, un endpoint, un flujo— ejecutalo. El día que la app
móvil corrió por primera vez en un teléfono aparecieron seis defectos en una tarde que 253 tests
y dos auditorías no habían visto. Uno era una pantalla a la que **no se podía llegar desde la
interfaz**.

### 5 · Que la prueba muerda

Si agregaste comportamiento, tiene que haber una prueba que **falle sin el arreglo**.
Comprobalo revirtiendo el cambio y corriendo la prueba. Una prueba que pasa con y sin el código es
decoración.

---

## Cuando un gate bloquea

**El arreglo es cortar por una costura real, no subir el techo.**

Cuando `SyncContext.tsx` llegó a 799 de 800 líneas, la salida no fue mover el límite a 900: fue
sacar las cuatro funciones de sesión a su propio módulo, porque respondían todas a la misma
pregunta. El techo existe para forzar esa conversación.

Si de verdad creés que el invariante está mal, cambialo en un commit aparte que explique por qué.
Nunca en el mismo commit que lo necesita.

---

## Commits

Convención real del repositorio, medida sobre los últimos 200:

```
tipo(alcance): resumen en una línea, en minúscula

Cuerpo que explica POR QUÉ, qué se rompía antes, y qué evidencia
hay de que ahora funciona.
```

**Tipos en uso:** `feat`, `fix`, `docs`, `refactor`, `perf`, `chore`, `test`.

**El cuerpo importa más que el resumen.** La media de este repositorio son 24 líneas de cuerpo por
commit. No es verbosidad: es donde vive el porqué, y es lo que permite entender una decisión seis
meses después. Un commit que dice «arregla el bug» obliga a reconstruir el contexto leyendo el
diff.

Lo que un buen cuerpo contesta:

- Qué estaba mal, con la medición si la hay.
- Por qué la solución es esa y no la obvia.
- Qué evidencia hay de que funciona.
- Qué queda sin resolver.

**Nota sobre los alcances:** hoy conviven en español e inglés (`genetica` y `genetics`, `sanidad`
y `health`). No está unificado; usá el que ya exista para ese módulo.

---

## Ramas

**Se trabaja directo sobre `main`.** No hay flujo de ramas de funcionalidad ni plantilla de pull
request: los commits van a `main` y CI los verifica.

Eso funciona con un equipo chico y commits bien explicados, que es lo que hay. Si el equipo crece,
habrá que revisarlo — pero hoy esa es la realidad y conviene saberlo antes de abrir una rama que
nadie va a revisar.

**No commitees ni pushees sin autorización explícita** si estás trabajando por encargo.

---

## Documentación

**Un tema, un lugar.** Si algo ya está documentado, se actualiza ahí. La fragmentación es el
problema que el [índice](docs/README.md) resuelve; no lo recrees escribiendo lo mismo en otro
archivo.

Según lo que hiciste:

| Si… | Actualizá |
|---|---|
| Agregaste o cambiaste un módulo | [docs/modules/README.md](docs/modules/README.md) |
| Tomaste una decisión de arquitectura | Un ADR nuevo en [docs/adr/](docs/adr/) |
| Descubriste deuda | [docs/planning/technical-debt.md](docs/planning/technical-debt.md) |
| Cerraste o agregaste una tarea | [docs/planning/backlog.md](docs/planning/backlog.md) |
| Verificaste algo de punta a punta | [docs/planning/project-status.md](docs/planning/project-status.md) |
| Creaste un documento nuevo | [docs/README.md](docs/README.md), o no existe para quien llegue |

**Todo número lleva cómo reproducirse.** Este repositorio tuvo tres cifras distintas para el mismo
dato en tres documentos, y ninguno lo había contado. Si escribís «143 tablas», decí de dónde sale.

**En español**, con los nombres de código y términos técnicos en su idioma original.

---

## Base de datos

1. Esquema canónico: `packages/db/cowinance_schema.sql`.
2. Migración nueva: `packages/db/migrations/NNNN_nombre.sql`, numerada y correlativa.
3. **Una migración aplicada no se edita.** El checksum la fija; cambiarla rompe el arranque.
4. **Tabla nueva con `tenant_id` → agregarla a `RLS_TABLES`** en `apps/api/src/db/rls.ts`.
   Omitirlo no rompe nada visible: produce una fuga de datos entre clientes.
5. Después, `npm run verify:rls`.
6. Nunca migraciones destructivas sin autorización explícita.

---

## Qué no hacer

- No propongas microservicios ni un ORM sin leer los ADRs [0001](docs/adr/0001-modular-monolith.md)
  y [0002](docs/adr/0002-pglite-postgresql.md).
- No subas el techo de un gate para que pase tu cambio.
- No toques `.env` con credenciales ni imprimas secretos.
- No agregues funcionalidad de dominio nueva sin discutirlo: hay 40 módulos construidos y casi
  ninguno usado para trabajar. Ver el [roadmap](docs/planning/roadmap.md).
- No des por funcionando lo que solo compila. Para eso está
  [project-status.md](docs/planning/project-status.md).

---

## La lista antes de dar algo por terminado

1. `npm run audit:arch` en verde.
2. Las verificaciones que correspondan según lo que tocaste.
3. Si es observable, **lo ejecutaste**.
4. La prueba nueva falla sin el arreglo.
5. La documentación que corresponda, actualizada.
6. El commit explica el porqué, no solo el qué.

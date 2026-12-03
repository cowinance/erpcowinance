# 0018 — Coordenadas geográficas reales para los potreros

- **Estado:** propuesto
- **Fecha:** 27 de noviembre de 2026
- **Contexto relacionado:** [[0002-pglite-postgresql]] (paridad PGlite/PostgreSQL), [[0004-domain-package]] (la regla vive en el dominio)

## Contexto

`paddocks.boundary` guarda hoy **coordenadas de un lienzo abstracto**, no geográficas. El editor de
la web dibuja sobre un canvas esquemático de 1000×700 unidades sin mapa de fondo, y el dominio
deriva la superficie con la fórmula del cordón escalando por `METERS_PER_UNIT = 3`.

Hay además una divergencia entre lo declarado y lo real, comprobada contra la base del entorno de
control el 27-11-2026:

| | Lo que dice | Lo que hay |
|---|---|---|
| DDL canónico | `boundary geography(Polygon,4326)` | — |
| `loadSchemaSql()` | — | Convierte **siempre** `geography(...)` → `jsonb` y descarta los `CREATE EXTENSION` |
| Base del servidor | — | `boundary jsonb`; extensiones instaladas: solo `plpgsql` |
| Imagen de PostgreSQL | `imresamu/postgis:17-3.5`, elegida «porque el DDL usa tipos geography» | PostGIS **no está instalado ni se usa** |

Y **cero funciones PostGIS** (`ST_*`) en todo el repositorio.

Esto bloquea dos cosas que el producto necesita:

1. **Dibujar sobre una imagen satelital**, calcando el alambrado real en vez de aproximarlo.
2. **Caminar el perímetro con el teléfono.** Un GPS entrega latitud y longitud; el modelo actual no
   las puede representar. Es la única capacidad de mapas que el teléfono tiene y la web no.

## Decisión

**`boundary` pasa a contener GeoJSON con coordenadas WGS84 reales, en `[longitud, latitud]`, y se
sigue guardando como `jsonb`. No se activa PostGIS.**

### Por qué `jsonb` y no `geography`

PGlite no soporta PostGIS. Toda la estrategia de pruebas del proyecto —38 de 40 módulos con
integración contra el **mismo DDL canónico**— depende de que el esquema corra en los dos motores.
Activar PostGIS obligaría a mantener dos esquemas divergentes justo en la parte que hoy da más
confianza.

Y no compra nada: no hay una sola consulta espacial. Lo único que se calcula es el área, y eso vive
en `packages/domain`, donde además debe estar para que el servidor y el teléfono den el mismo
número ([[0004-domain-package]]).

El día que haga falta una consulta espacial real —«¿qué potrero contiene este punto?»— se activa
PostGIS con una migración y se convierte la columna. **Esta decisión no lo impide; lo pospone hasta
que haya una razón.**

### El área se mide con proyección equirrectangular local

La fórmula del cordón sobre grados no mide nada: da grados cuadrados. Se proyectan los vértices a
metros alrededor del **centroide del propio polígono** y se aplica el cordón sobre esos metros.

Los metros por grado son **funciones de la latitud**, con las series estándar de WGS84, no
constantes. Eso no era obvio y se decidió midiendo:

| | Error de superficie |
|---|---|
| La proyección equirrectangular en sí | **0,00000%** hasta los 70° de latitud |
| Con un valor FIJO de metros por grado de latitud | **0,48% sistemático**, en todas las latitudes |
| Con las series de WGS84 | metros por grado dentro de **0,5 m (0,0005%)** de los valores publicados |

La primera versión usaba constantes fijas. Para un potrero de 500 ha, ese 0,48% son 2,4 ha — y de
ahí salen la carga animal y los kg/ha con los que alguien decide cuántos animales mete. Las series
cuestan dos líneas y no traen dependencias.

**Por qué no una geodésica exacta.** Con las constantes correctas, el error de la aritmética queda
muy por debajo del error del dato de entrada: un dedo sobre una imagen satelital, o el GPS de un
teléfono. Una implementación geodésica completa traería una dependencia para ganar precisión que la
entrada no tiene.

> **Al verificar, cuidado con la referencia.** Comparar contra una fórmula ESFÉRICA da ~0,4% de
> diferencia a latitudes bajas, y no es error del cálculo: una esfera no es el elipsoide. PostGIS
> `ST_Area(geography)` usa el elipsoide, igual que esto.

### Validación nueva: rango geográfico

`normalizePolygonRing` rechaza coordenadas fuera de `[-180, 180]` × `[-90, 90]`.

Esto no es cosmético: es lo que impide que un vértice del modelo viejo —`[500, 300]`— entre como si
fuera geográfico y aparezca un potrero en medio del Atlántico.

### El modelo viejo no se migra: se descarta

Las 6 geometrías existentes son del seed demo. **No hay datos de usuario que convertir**, y
convertirlos sería inventar: un lienzo abstracto no tiene ubicación, así que no existe la
transformación correcta.

Una migración pone en `NULL` las geometrías cuyos vértices caen fuera del rango WGS84, conservando
el potrero y su `area_ha` declarada. Se pierde el dibujo, no el potrero.

### Mapa base: imagen satelital de un tercero

El editor pasa de un lienzo a un mapa real con tiles satelitales.

**Consecuencia de privacidad que hay que aceptar explícitamente:** el navegador le pide las imágenes
al proveedor, que por lo tanto ve **dónde está la finca**. No recibe datos del ERP —ni animales, ni
nombres— pero sí la ubicación y el momento de la consulta. Para un dato que de todos modos es
visible desde cualquier satélite comercial es un intercambio razonable, pero es una decisión, no un
detalle de implementación.

## Alternativas consideradas

**Activar PostGIS y usar `geography`.** Lo correcto si hubiera consultas espaciales. Hoy rompería la
paridad PGlite/PostgreSQL —el activo de pruebas más valioso del proyecto— a cambio de nada.

**Seguir en el lienzo abstracto y descartar el GPS.** Defendible si los potreros se dibujan una vez
y no cambian. Se descarta porque cierra para siempre la única capacidad de mapas propia del
teléfono.

**Alojar tiles propios.** Control total y sin terceros, pero caro en espacio y trabajo, y hay que
recortar la zona por finca. Desproporcionado hoy.

**Área geodésica exacta.** Precisión que el dato de entrada no tiene, a cambio de una dependencia.

## Alcance

**Dentro:** el modelo de coordenadas, el cálculo de superficie, la validación, el seed, el editor de
la web con mapa base, y el encuadre del móvil.

**Fuera:** caminar el perímetro con GPS (lo habilita esta decisión, no lo implementa); que
`paddocks` participe del protocolo de sincronización; cualquier consulta espacial.

## Consecuencias

- El área deja de depender de `METERS_PER_UNIT`, que desaparece.
- El editor de la web gana una dependencia de mapas y un proveedor de tiles.
- El móvil debe corregir el aspecto por `cos(latitud)`: sin eso los potreros se ven estirados en
  horizontal, y tanto más cuanto más lejos del ecuador.
- La copia de la fórmula del área que hoy vive en `FarmMap.tsx` —marcada como «espejo de
  `polygonAreaHa`»— se elimina: pasa a importar la del dominio. Dos copias de una regla que cambia
  es exactamente cómo se separan.
- Los dibujos del modelo viejo se pierden.

### Lo que queda abierto, con la medición

El DDL canónico declara **9 columnas `geography`** —no solo `paddocks.boundary`, también
`farms.location`, posiciones de dispositivos, zonas y otras— y dos `CREATE EXTENSION`, incluido
`postgis`. El cargador de esquema descarta las extensiones y convierte **todas** esas columnas a
`jsonb`, siempre. Así que:

- El DDL afirma algo que nunca llega a la base.
- El compose usa `imresamu/postgis:17-3.5` para sostener esa afirmación.

Esta decisión arregla el modelo de **potreros**, que es lo que el producto necesitaba. **No toca
las otras ocho columnas**, que pertenecen a tablas que no se revisaron. Dejar el DDL honesto —o
activar PostGIS de verdad— es una decisión aparte, y está anotada como deuda técnica.

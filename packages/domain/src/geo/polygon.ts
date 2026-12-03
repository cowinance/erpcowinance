/**
 * Geometría de potreros (D3 · Mapas y GPS). `paddocks.boundary` guarda **GeoJSON con coordenadas
 * WGS84 reales**, en el orden `[longitud, latitud]` que manda GeoJSON. Se persiste como `jsonb`:
 * no hay PostGIS, y no hace falta — no existe una sola consulta espacial, y lo único que se
 * calcula es la superficie, que vive acá para que el servidor y el teléfono den el mismo número.
 * Ver ADR-0018.
 *
 * **Antes esto eran unidades de un lienzo abstracto** (1000×700, con `METERS_PER_UNIT = 3`). Ese
 * modelo no podía representar lo que da un GPS ni dibujarse sobre una imagen satelital, que son
 * las dos cosas que el producto necesitaba. Las coordenadas viejas no se convierten: un lienzo sin
 * ubicación no tiene transformación correcta a la Tierra.
 */

const rad = (grados: number) => (grados * Math.PI) / 180;

/**
 * Cuánto mide un grado de LATITUD, en metros, a esta latitud.
 *
 * No es una constante, y por eso esto es una función: la Tierra está achatada, así que un grado de
 * latitud mide 110.574 m en el ecuador y 111.694 m en el polo — un 1% de diferencia.
 *
 * **Se intentó primero con un valor fijo y se midió el error: 0,48% sistemático** contra el cálculo
 * geodésico, en todas las latitudes. Para un potrero de 500 ha eso son casi 2,4 ha de diferencia, y
 * de ahí salen la carga animal y los kg/ha con los que alguien decide cuántos animales mete. La
 * serie estándar de WGS84 lo baja a menos de un metro por grado, y cuesta dos líneas.
 */
export function metrosPorGradoLat(latitud: number): number {
  const f = rad(latitud);
  return 111_132.92 - 559.82 * Math.cos(2 * f) + 1.175 * Math.cos(4 * f) - 0.0023 * Math.cos(6 * f);
}

/**
 * Cuánto mide un grado de LONGITUD, en metros, a esta latitud.
 *
 * Los meridianos convergen hacia los polos: en el ecuador un grado son 111 km, en Buenos Aires
 * unos 92 y en el polo cero. Lo exporta el dominio para que la web y el móvil **no reimplementen
 * la corrección**: sin ella los potreros se dibujan estirados en horizontal, y tanto más cuanto
 * más lejos del ecuador esté la finca.
 */
export function metrosPorGradoLon(latitud: number): number {
  const f = rad(latitud);
  return 111_412.84 * Math.cos(f) - 93.5 * Math.cos(3 * f) + 0.118 * Math.cos(5 * f);
}

export class InvalidPolygonError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'InvalidPolygonError';
  }
}

export type Ring = number[][];
export interface PolygonGeoJSON {
  type: 'Polygon';
  coordinates: Ring[];
}

const isPoint = (p: unknown): p is number[] =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]));

const enRangoWgs84 = (lon: number, lat: number) => lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;

/**
 * Normaliza la entrada (GeoJSON Polygon o un anillo `number[][]`) a un anillo ABIERTO de ≥3 vértices
 * distintos (sin el punto de cierre duplicado). Lanza `InvalidPolygonError` si no es un polígono válido.
 */
export function normalizePolygonRing(input: unknown): Ring {
  let ring: unknown;
  if (Array.isArray(input)) ring = input;
  else if (input && typeof input === 'object' && (input as PolygonGeoJSON).type === 'Polygon') {
    ring = (input as PolygonGeoJSON).coordinates?.[0];
  }
  if (!Array.isArray(ring)) throw new InvalidPolygonError('Se espera un polígono GeoJSON o un anillo de coordenadas');
  const pts = ring.filter(isPoint).map((p) => [Number(p[0]), Number(p[1])] as number[]);

  /**
   * Fuera del rango terrestre no es una coordenada.
   *
   * Es la guarda que separa el modelo nuevo del viejo: un vértice del lienzo abstracto como
   * `[500, 300]` pasaría todas las demás validaciones y aparecería como un potrero en medio del
   * Atlántico, con una superficie inventada. Mejor rechazarlo diciendo exactamente qué pasa.
   */
  for (const [lon, lat] of pts) {
    if (!enRangoWgs84(lon, lat))
      throw new InvalidPolygonError(
        `El punto (${lon}, ${lat}) no es una coordenada geográfica: se espera longitud entre -180 y 180, y latitud entre -90 y 90`,
      );
  }

  // Descarta el vértice de cierre si repite el primero (GeoJSON cerrado).
  if (pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) pts.pop();
  }
  // Cuenta vértices distintos.
  const distinct = new Set(pts.map((p) => `${p[0]},${p[1]}`));
  if (distinct.size < 3) throw new InvalidPolygonError('El potrero necesita al menos 3 vértices distintos');
  if (seCruza(pts))
    throw new InvalidPolygonError('Los lados del potrero se cruzan. Revisá el orden de los puntos: el contorno tiene que poder recorrerse sin pasar dos veces por el mismo lugar');
  return pts;
}

/** Signo del producto cruzado: de qué lado de `a→b` cae `c`. 0 = alineados. */
function orientacion(a: number[], b: number[], c: number[]): number {
  const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

/** Con `p` alineado con `a→b`, ¿cae DENTRO del segmento? */
function enElSegmento(a: number[], b: number[], p: number[]): boolean {
  return Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1]);
}

function seCortan(p1: number[], p2: number[], p3: number[], p4: number[]): boolean {
  const d1 = orientacion(p3, p4, p1);
  const d2 = orientacion(p3, p4, p2);
  const d3 = orientacion(p1, p2, p3);
  const d4 = orientacion(p1, p2, p4);
  if (d1 !== d2 && d3 !== d4) return true;
  // Casos alineados: un extremo apoyado sobre el otro segmento también es un cruce — el contorno se
  // pellizca y deja de encerrar una sola superficie.
  if (d1 === 0 && enElSegmento(p3, p4, p1)) return true;
  if (d2 === 0 && enElSegmento(p3, p4, p2)) return true;
  if (d3 === 0 && enElSegmento(p1, p2, p3)) return true;
  if (d4 === 0 && enElSegmento(p1, p2, p4)) return true;
  return false;
}

/**
 * ¿El contorno se cruza a sí mismo?
 *
 * Hace falta porque la fórmula del cordón NO se da cuenta: sobre un «moño» —los vértices tomados en
 * orden equivocado— las dos mitades tienen signo opuesto y se cancelan, así que devolvía 0 ha sin
 * una queja. Un potrero de 0 ha no tiene carga animal ni kg/ha calculables, y el productor no tenía
 * cómo saber que lo que estaba mal era el orden en que fue tocando los puntos.
 *
 * Se comparan los lados NO CONSECUTIVOS: los que comparten un vértice se tocan por definición, y el
 * primero con el último también, porque el contorno cierra. Es O(n²), y un potrero se dibuja con
 * unos pocos vértices.
 *
 * **Se evalúa sobre longitud/latitud sin proyectar, y está bien:** la proyección de `aMetros` es
 * afín —escala cada eje por una constante— y una transformación así no crea ni destruye cruces.
 */
function seCruza(ring: Ring): boolean {
  const n = ring.length;
  if (n < 4) return false; // un triángulo no puede cruzarse
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const adyacentes = j === i + 1 || (i === 0 && j === n - 1);
      if (adyacentes) continue;
      if (seCortan(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n])) return true;
    }
  }
  return false;
}

/**
 * Techo de superficie de UN potrero, en hectáreas.
 *
 * No es una preferencia: un potrero de un millón de hectáreas son 10.000 km², más que la superficie
 * agrícola de países enteros y varias veces la estancia más grande del mundo. Si el cálculo da algo
 * así, el contorno abarca media provincia — casi siempre un vértice tecleado con el signo cambiado
 * o un punto que quedó en el otro hemisferio.
 *
 * Hace falta porque el área DERIVADA iba directo a la base sin que nadie la mirara, y la columna es
 * `numeric(14,3)`: un polígono enorme devolvía un número que el endpoint no podía guardar y se caía
 * con un 500 crudo. Un error de carga tiene que contestar qué está mal, no romperse.
 */
export const MAX_PADDOCK_HA = 1_000_000;

/**
 * Valida una superficie declarada a mano (potrero todavía sin dibujar).
 *
 * `null` es válido: significa «no la sé todavía», que es distinto de cero. Lo que no se acepta es un
 * número que no puede ser una superficie — negativo, cero o no numérico. Se aceptaba `-50`, y de ahí
 * salía una carga animal negativa; y un texto se guardaba como `null` en silencio, perdiendo el dato
 * sin decir que estaba mal escrito.
 */
export function validateDeclaredAreaHa(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new InvalidPolygonError('La superficie tiene que ser un número en hectáreas');
  if (n <= 0) throw new InvalidPolygonError('La superficie tiene que ser mayor que cero');
  if (n > MAX_PADDOCK_HA) throw new InvalidPolygonError(`Una superficie de ${n} ha no es de un potrero: revisá la unidad`);
  return n;
}

/**
 * Proyecta el anillo a metros alrededor de su propio centroide (equirrectangular local).
 *
 * El cordón sobre grados no mide nada: daría grados cuadrados, que no son una superficie. Hay que
 * pasar a metros primero, y para eso se necesita una latitud de referencia porque **un grado de
 * longitud no mide lo mismo en Caracas que en Ushuaia**.
 *
 * Se toma el centroide DEL POLÍGONO y no un valor fijo: así la aproximación es buena para cualquier
 * finca del mundo sin configurar nada.
 *
 * **Cuánto error tiene, medido.** A escala de potrero la proyección en sí no aporta error
 * apreciable: comparada con el exceso esférico sobre la misma esfera da 0,00000% hasta los 70° de
 * latitud. Lo que sí importaba eran las constantes, y por eso son funciones de la latitud: con un
 * valor fijo el error era del 0,48% en todas partes.
 *
 * Con las series de WGS84, los metros por grado coinciden con los valores publicados dentro de
 * 0,5 m por grado (0,0005%). A partir de ahí, el error del área lo domina el dato de entrada —un
 * dedo sobre una imagen satelital, o el GPS de un teléfono— y no la aritmética.
 *
 * Cuidado al comparar contra una fórmula ESFÉRICA: una esfera no es el elipsoide, y entre las dos
 * hay un 0,4% a latitudes bajas. PostGIS `ST_Area(geography)` usa el elipsoide, igual que esto.
 */
function aMetros(ring: Ring): Ring {
  const latRef = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const lonRef = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const mLon = metrosPorGradoLon(latRef);
  const mLat = metrosPorGradoLat(latRef);
  return ring.map(([lon, lat]) => [(lon - lonRef) * mLon, (lat - latRef) * mLat]);
}

/** Superficie del polígono en hectáreas, a partir de coordenadas WGS84. */
export function polygonAreaHa(input: unknown): number {
  const ring = normalizePolygonRing(input);
  const metros = aMetros(ring);
  let acc = 0;
  for (let i = 0; i < metros.length; i++) {
    const [x1, y1] = metros[i];
    const [x2, y2] = metros[(i + 1) % metros.length];
    acc += x1 * y2 - x2 * y1;
  }
  const areaM2 = Math.abs(acc) / 2;
  const ha = Math.round((areaM2 / 10000) * 100) / 100;

  // El resultado se comprueba ACÁ y no en quien lo guarda: es el único lugar que sabe que el número
  // salió de una geometría, y por lo tanto el único que puede explicar que el problema es el dibujo.
  if (!Number.isFinite(ha) || ha > MAX_PADDOCK_HA)
    throw new InvalidPolygonError('El dibujo abarca una superficie imposible para un potrero: revisá los vértices, alguno parece estar muy lejos de los demás');

  // Superficie nula: los puntos están todos sobre una misma recta. No es un potrero, es una línea —
  // y guardarlo dejaba una carga animal y unos kg/ha que no se pueden calcular nunca.
  if (areaM2 <= 0) throw new InvalidPolygonError('El dibujo no encierra superficie: los puntos están alineados');

  /**
   * Encierra superficie, pero tan poca que se redondea a cero.
   *
   * Es un caso NUEVO del modelo geográfico: con el lienzo abstracto no existía, porque un polígono
   * de unas pocas unidades ya daba decenas de metros. Ahora un dedo tembloroso sobre el satélite, o
   * dos puntos de GPS tomados sin moverse, producen un contorno real de unos pocos metros
   * cuadrados. Merece su propio mensaje: decirle «los puntos están alineados» a alguien que dibujó
   * un cuadradito lo manda a buscar el problema donde no está.
   */
  if (ha <= 0)
    throw new InvalidPolygonError(
      `El dibujo encierra unos ${Math.round(areaM2)} m², demasiado poco para un potrero: ¿quedaron los puntos muy juntos?`,
    );

  return ha;
}

/** Construye el GeoJSON que se persiste en `boundary` (anillo abierto, como el resto del sistema). */
export function toPolygonGeoJSON(input: unknown): PolygonGeoJSON {
  return { type: 'Polygon', coordinates: [normalizePolygonRing(input)] };
}

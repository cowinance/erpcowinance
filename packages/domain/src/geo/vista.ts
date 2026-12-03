import { metrosPorGradoLat, metrosPorGradoLon } from './polygon';

/**
 * Encuadre del mapa: pasa de coordenadas WGS84 a coordenadas de un SVG, y vuelve.
 *
 * Existe porque los potreros ahora se guardan en longitud/latitud reales (ADR-0018) y el editor
 * dibuja sobre un SVG. Alguien tiene que hacer la conversión en los dos sentidos: al pintar
 * (lon/lat → píxeles) y al hacer clic (píxeles → lon/lat).
 *
 * **La corrección de aspecto no es cosmética.** Un grado de longitud mide menos que uno de latitud
 * en todas partes salvo el ecuador —en Venezuela un 1% menos, en la Patagonia un 40%— así que
 * repartir el ancho y el alto por igual achata o estira los potreros. Un potrero cuadrado tiene
 * que verse cuadrado, y uno alargado tiene que mostrar hacia dónde se alarga: de eso depende
 * reconocerlo contra el terreno.
 *
 * **Vive en el dominio y no en la web porque el teléfono dibuja los mismos potreros.** La primera
 * versión estaba dentro de `apps/web`, y la pantalla del móvil tenía su propio encuadre sobre el
 * lienzo abstracto. Dos encuadres distintos para la misma geometría son dos mapas: el día que uno
 * corrija el aspecto y el otro no, el mismo potrero se ve con dos formas y nadie sabe cuál creer.
 *
 * Es presentación, sí, pero lo que la hace correcta es geodesia —cuántos metros mide un grado acá—
 * y eso ya vive acá al lado, en `polygon.ts`. Separarlos obligaría a exportar las series y a
 * confiar en que las dos copias las usen igual.
 */

export interface Vista {
  /** Ancho del lienzo SVG, en unidades de viewBox. */
  readonly ancho: number;
  /** Alto del lienzo, derivado del aspecto REAL del terreno. */
  readonly alto: number;
  readonly viewBox: string;
  /** `false` cuando no hay ninguna geometría de la que partir. */
  readonly hayReferencia: boolean;
  /** Metros por unidad de viewBox. Sirve para dibujar una escala. */
  readonly metrosPorUnidad: number;
  aSvg(lonLat: readonly number[]): [number, number];
  aLonLat(x: number, y: number): [number, number];
}

const ANCHO_POR_DEFECTO = 1000;
/** Aire alrededor del contenido, como fracción del lado mayor. Sin esto los potreros del borde quedan pegados. */
const MARGEN = 0.06;
/**
 * Extensión mínima, en grados, cuando el contenido no tiene tamaño.
 *
 * Pasa con un solo potrero diminuto o con vértices casi iguales: sin un piso, la escala se va a
 * infinito y el SVG queda con un viewBox degenerado que el navegador no dibuja. Equivale a unos
 * 100 m, que es el potrero más chico razonable.
 */
const EXTENSION_MINIMA_GRADOS = 0.001;

/** Vista vacía: no hay de dónde partir, pero el componente tiene que poder renderizar igual. */
function vistaSinReferencia(ancho: number): Vista {
  const alto = Math.round(ancho * 0.7);
  return {
    ancho,
    alto,
    viewBox: `0 0 ${ancho} ${alto}`,
    hayReferencia: false,
    metrosPorUnidad: 0,
    aSvg: () => [ancho / 2, alto / 2],
    aLonLat: () => [0, 0],
  };
}

/**
 * Calcula el encuadre que contiene a todos los anillos.
 *
 * @param anillos Anillos en `[longitud, latitud]`. Los vacíos se ignoran.
 */
export function calcularVista(anillos: readonly (readonly number[][])[], ancho = ANCHO_POR_DEFECTO): Vista {
  const puntos = anillos.flat().filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (!puntos.length) return vistaSinReferencia(ancho);

  let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity;
  for (const [lon, lat] of puntos) {
    if (lon < lonMin) lonMin = lon;
    if (lon > lonMax) lonMax = lon;
    if (lat < latMin) latMin = lat;
    if (lat > latMax) latMax = lat;
  }

  const latRef = (latMin + latMax) / 2;
  const mLon = metrosPorGradoLon(latRef);
  const mLat = metrosPorGradoLat(latRef);

  // Tamaño del contenido EN METROS: es lo único que permite comparar los dos ejes.
  let anchoM = (lonMax - lonMin) * mLon;
  let altoM = (latMax - latMin) * mLat;
  const minimoM = EXTENSION_MINIMA_GRADOS * mLat;
  if (!(anchoM > minimoM)) anchoM = minimoM;
  if (!(altoM > minimoM)) altoM = minimoM;

  const margenM = Math.max(anchoM, altoM) * MARGEN;
  anchoM += margenM * 2;
  altoM += margenM * 2;

  // La escala es ÚNICA para los dos ejes: es lo que impide que el dibujo se deforme.
  const metrosPorUnidad = anchoM / ancho;
  const alto = Math.max(1, Math.round(altoM / metrosPorUnidad));

  // Centro geográfico del encuadre, ya con margen incluido.
  const lonCentro = (lonMin + lonMax) / 2;
  const latCentro = latRef;

  const aSvg = (lonLat: readonly number[]): [number, number] => {
    const dxM = (lonLat[0] - lonCentro) * mLon;
    const dyM = (lonLat[1] - latCentro) * mLat;
    return [
      ancho / 2 + dxM / metrosPorUnidad,
      // La latitud crece hacia el norte y la `y` del SVG hacia abajo: se invierte.
      alto / 2 - dyM / metrosPorUnidad,
    ];
  };

  const aLonLat = (x: number, y: number): [number, number] => {
    const dxM = (x - ancho / 2) * metrosPorUnidad;
    const dyM = (alto / 2 - y) * metrosPorUnidad;
    return [lonCentro + dxM / mLon, latCentro + dyM / mLat];
  };

  return { ancho, alto, viewBox: `0 0 ${ancho} ${alto}`, hayReferencia: true, metrosPorUnidad, aSvg, aLonLat };
}

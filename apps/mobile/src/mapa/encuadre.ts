/**
 * Encuadre del mapa de potreros en el teléfono.
 *
 * Los potreros llegan en coordenadas WGS84 reales (ADR-0018) y hay que dibujarlos en un SVG. El
 * cálculo del recorte NO está acá: está en `calcularVista` del dominio, compartido con el editor
 * de la web. Lo que queda en este módulo es lo propio de `react-native-svg`: pasar un anillo al
 * atributo `points` de un `<Polygon>` y ubicar la etiqueta del potrero.
 *
 * **Por qué se fue el lienzo abstracto.** Antes esto encuadraba sobre un lienzo de 1000×700
 * unidades, con un lado mínimo de 80 unidades. Con coordenadas reales, una finca entera mide
 * ~0,03 grados de lado: ese piso de 80 la habría encerrado en un recorte de 80 GRADOS —unos
 * 9.000 km— y el mapa habría quedado en blanco, sin ningún error que lo delatara. Era un piso
 * expresado en unidades de un espacio que ya no existe.
 *
 * Módulo puro, sin React ni Expo.
 */
import { calcularVista, type Vista } from '@cowinance/domain';

export type { Vista };

export interface Limites {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * `Number(null)` es 0 y `Number('')` también, así que un vértice a medias —`[40, null]`— pasaría
 * por un punto legítimo en el origen y estiraría la caja hasta ahí. Se descarta antes de convertir.
 */
function coordenada(valor: unknown): number {
  if (valor === null || valor === undefined || valor === '') return NaN;
  return Number(valor);
}

/** Caja que contiene a todos los anillos, en grados. `null` si no hay ni un vértice utilizable. */
export function limites(anillos: readonly (readonly number[][])[]): Limites | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const anillo of anillos) {
    for (const punto of anillo ?? []) {
      const x = coordenada(punto?.[0]);
      const y = coordenada(punto?.[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * La vista que encuadra los potreros dibujados.
 *
 * El alto sale de la FORMA DEL TERRENO, no de una proporción fija, así que la pantalla tiene que
 * tomar su relación de aspecto de `vista.ancho / vista.alto`. Fijarla en 1000/700 como antes
 * volvería a deformar lo que la vista corrigió.
 */
export function vistaDePotreros(anillos: readonly (readonly number[][])[]): Vista {
  return calcularVista(anillos);
}

/** Centro de un anillo EN COORDENADAS DEL SVG, para poner la etiqueta del potrero encima. */
export function centroide(anillo: readonly number[][], vista: Vista): { x: number; y: number } | null {
  const caja = limites([anillo]);
  if (!caja) return null;
  const [x, y] = vista.aSvg([(caja.minX + caja.maxX) / 2, (caja.minY + caja.maxY) / 2]);
  return { x, y };
}

/**
 * El anillo como atributo `points` de un `<Polygon>`, ya proyectado.
 *
 * Volcar los grados directamente —que es lo que pasaba al cambiar el modelo— dibuja la finca
 * reflejada de norte a sur, porque la latitud crece hacia arriba y la `y` del SVG hacia abajo.
 */
export function aPuntos(anillo: readonly number[][], vista: Vista): string {
  return anillo
    .filter((p) => Number.isFinite(coordenada(p?.[0])) && Number.isFinite(coordenada(p?.[1])))
    .map((p) => {
      const [x, y] = vista.aSvg([Number(p[0]), Number(p[1])]);
      return `${redondear(x)},${redondear(y)}`;
    })
    .join(' ');
}

/** Dos decimales alcanzan en un lienzo de 1000 unidades y acortan el atributo a la mitad. */
function redondear(n: number): number {
  return Math.round(n * 100) / 100;
}

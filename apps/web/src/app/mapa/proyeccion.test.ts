import { describe, it, expect } from 'vitest';
import { metrosPorGradoLat, metrosPorGradoLon } from '@cowinance/domain';
import { calcularVista } from './proyeccion';

const LON = -67.5;
const LAT = 8.5;

/** Rectángulo de `anchoM` × `altoM` metros, esquina suroeste en (lon, lat). */
function rect(anchoM: number, altoM: number, lon = LON, lat = LAT): number[][] {
  const dLat = altoM / metrosPorGradoLat(lat);
  const dLon = anchoM / metrosPorGradoLon(lat);
  return [
    [lon, lat],
    [lon + dLon, lat],
    [lon + dLon, lat + dLat],
    [lon, lat + dLat],
  ];
}

describe('ida y vuelta', () => {
  it('convertir a SVG y volver devuelve la misma coordenada', () => {
    const v = calcularVista([rect(800, 500)]);
    const original = [LON + 0.002, LAT + 0.001];
    const [x, y] = v.aSvg(original);
    const [lon, lat] = v.aLonLat(x, y);
    expect(lon).toBeCloseTo(original[0], 9);
    expect(lat).toBeCloseTo(original[1], 9);
  });

  it('el centro del lienzo es el centro geográfico del contenido', () => {
    const anillo = rect(600, 600);
    const v = calcularVista([anillo]);
    const lonCentro = (anillo[0][0] + anillo[1][0]) / 2;
    const latCentro = (anillo[0][1] + anillo[2][1]) / 2;
    const [x, y] = v.aSvg([lonCentro, latCentro]);
    expect(x).toBeCloseTo(v.ancho / 2, 6);
    expect(y).toBeCloseTo(v.alto / 2, 6);
  });
});

/**
 * Lo que de verdad importa de este módulo. Un grado de longitud mide menos que uno de latitud en
 * todas partes salvo el ecuador; sin corregirlo, un potrero cuadrado se dibuja achatado y uno
 * alargado apunta hacia donde no es.
 */
describe('un potrero cuadrado se ve cuadrado', () => {
  it.each([
    ['en el ecuador', 0],
    ['en Venezuela', 8.5],
    ['en la Pampa', -34.5],
    ['en la Patagonia', -52],
    ['en latitud alta', 70],
  ])('%s', (_caso, lat) => {
    const r = rect(500, 500, 0, lat);
    const v = calcularVista([r]);
    const [x0] = v.aSvg(r[0]);
    const [x1, y1] = v.aSvg(r[1]); // lado de abajo: 500 m hacia el este
    const [, y2] = v.aSvg(r[2]);   // lado derecho: 500 m hacia el norte

    const ladoHorizontal = Math.abs(x1 - x0);
    const ladoVertical = Math.abs(y2 - y1);

    /*
     * Se compara con tolerancia RELATIVA y no exacta, a propósito.
     *
     * El rectángulo de la prueba se construye con los metros por grado en su esquina sur, y la
     * vista encuadra con los del centro del contenido. Son valores distintos —los metros por
     * grado cambian con la latitud, que es justamente lo que este módulo modela— así que los dos
     * lados NO pueden dar idénticos. Medido: 0,01% en el peor caso, a 70° de latitud.
     *
     * Exigir igualdad exacta sería exigir que la Tierra fuera un cilindro.
     */
    expect(Math.abs(ladoVertical - ladoHorizontal) / ladoHorizontal).toBeLessThan(0.001);
  });

  it('un potrero el doble de ancho que de alto se dibuja el doble de ancho', () => {
    const r = rect(1000, 500);
    const v = calcularVista([r]);
    const [x0] = v.aSvg(r[0]);
    const [x1] = v.aSvg(r[1]);
    const [, y1] = v.aSvg(r[1]);
    const [, y2] = v.aSvg(r[2]);
    expect(Math.abs(x1 - x0) / Math.abs(y2 - y1)).toBeCloseTo(2, 2);
  });
});

describe('el norte queda arriba', () => {
  it('más latitud es menos y en el SVG', () => {
    const v = calcularVista([rect(400, 400)]);
    const [, ySur] = v.aSvg([LON, LAT]);
    const [, yNorte] = v.aSvg([LON, LAT + 0.002]);
    expect(yNorte).toBeLessThan(ySur);
  });

  it('más longitud es más x', () => {
    const v = calcularVista([rect(400, 400)]);
    const [xOeste] = v.aSvg([LON, LAT]);
    const [xEste] = v.aSvg([LON + 0.002, LAT]);
    expect(xEste).toBeGreaterThan(xOeste);
  });
});

describe('encuadre', () => {
  it('todo el contenido entra en el lienzo', () => {
    const anillos = [rect(500, 300), rect(400, 600, LON + 0.01, LAT + 0.005)];
    const v = calcularVista(anillos);
    for (const p of anillos.flat()) {
      const [x, y] = v.aSvg(p);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(v.ancho);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(v.alto);
    }
  });

  it('deja aire: nada toca el borde exacto', () => {
    const r = rect(500, 500);
    const v = calcularVista([r]);
    for (const p of r) {
      const [x, y] = v.aSvg(p);
      expect(x).toBeGreaterThan(1);
      expect(x).toBeLessThan(v.ancho - 1);
      expect(y).toBeGreaterThan(1);
      expect(y).toBeLessThan(v.alto - 1);
    }
  });

  it('el alto del lienzo sigue la forma del terreno, no una proporción fija', () => {
    const ancho = calcularVista([rect(2000, 400)]);
    const alto = calcularVista([rect(400, 2000)]);
    expect(ancho.alto).toBeLessThan(ancho.ancho);
    expect(alto.alto).toBeGreaterThan(alto.ancho);
  });

  it('metrosPorUnidad permite leer distancias del lienzo', () => {
    const v = calcularVista([rect(1000, 1000)]);
    const r = rect(1000, 1000);
    const [x0] = v.aSvg(r[0]);
    const [x1] = v.aSvg(r[1]);
    expect(Math.abs(x1 - x0) * v.metrosPorUnidad).toBeCloseTo(1000, 0);
  });
});

/**
 * Los casos degenerados no pueden producir un viewBox que el navegador no dibuje. Antes de poner
 * el piso, un potrero diminuto daba una escala infinita y el mapa quedaba en blanco sin error.
 */
describe('casos degenerados', () => {
  it('sin geometría avisa que no hay referencia, y no rompe', () => {
    const v = calcularVista([]);
    expect(v.hayReferencia).toBe(false);
    expect(v.ancho).toBeGreaterThan(0);
    expect(v.alto).toBeGreaterThan(0);
    expect(() => v.aSvg([0, 0])).not.toThrow();
  });

  it('anillos vacíos se ignoran', () => {
    expect(calcularVista([[], []]).hayReferencia).toBe(false);
  });

  it('descarta puntos con valores no numéricos', () => {
    const v = calcularVista([[[NaN, 8], [LON, LAT], [LON + 0.001, LAT], [LON, LAT + 0.001]]]);
    expect(v.hayReferencia).toBe(true);
    expect(Number.isFinite(v.aSvg([LON, LAT])[0])).toBe(true);
  });

  it('un único punto no produce una escala infinita', () => {
    const v = calcularVista([[[LON, LAT]]]);
    expect(Number.isFinite(v.metrosPorUnidad)).toBe(true);
    expect(v.metrosPorUnidad).toBeGreaterThan(0);
    const [x, y] = v.aSvg([LON, LAT]);
    expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
  });

  it('un potrero diminuto tampoco', () => {
    const v = calcularVista([rect(2, 2)]);
    expect(Number.isFinite(v.metrosPorUnidad)).toBe(true);
    expect(v.alto).toBeGreaterThan(0);
  });
});

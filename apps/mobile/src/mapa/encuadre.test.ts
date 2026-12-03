import { describe, it, expect } from 'vitest';
import { metrosPorGradoLat, metrosPorGradoLon } from '@cowinance/domain';
import { aPuntos, centroide, limites, vistaDePotreros } from './encuadre';

/** Un cuadrado de `ladoM` metros con la esquina suroeste en (lon, lat), como lo daría el servidor. */
const LON = -67.42;
const LAT = 8.6;
function cuadrado(ladoM: number, lon = LON, lat = LAT): number[][] {
  const dLat = ladoM / metrosPorGradoLat(lat);
  const dLon = ladoM / metrosPorGradoLon(lat);
  return [
    [lon, lat],
    [lon + dLon, lat],
    [lon + dLon, lat + dLat],
    [lon, lat + dLat],
  ];
}

describe('limites', () => {
  it('abarca todos los anillos, no solo el primero', () => {
    expect(limites([[[-67.4, 8.6], [-67.3, 8.6]], [[-67.5, 8.9], [-67.45, 8.7]]])).toEqual({
      minX: -67.5,
      minY: 8.6,
      maxX: -67.3,
      maxY: 8.9,
    });
  });

  it('sin vértices utilizables devuelve null en vez de una caja infinita', () => {
    expect(limites([])).toBeNull();
    expect(limites([[]])).toBeNull();
  });

  it('ignora los vértices rotos sin descartar el anillo entero', () => {
    const anillo = [[-67.4, 8.6], [NaN, 8.7], [-67.3, 8.8], [-67.2, null as unknown as number]];
    expect(limites([anillo])).toEqual({ minX: -67.4, minY: 8.6, maxX: -67.3, maxY: 8.8 });
  });
});

/**
 * Lo que este módulo tiene que garantizar en un teléfono. El defecto que motivó el cambio no era
 * sutil: con el encuadre viejo —pensado para un lienzo de 1000×700 unidades y con un lado mínimo
 * de 80— una finca de 0,03 grados de lado quedaba dentro de un recorte de 80 GRADOS. El mapa
 * aparecía vacío, sin un solo error en la consola.
 */
describe('un potrero cuadrado se ve cuadrado', () => {
  it.each([
    ['en los llanos', 8.6],
    ['en la Pampa', -34.5],
    ['en la Patagonia', -52],
  ])('%s', (_caso, lat) => {
    const anillo = cuadrado(500, LON, lat);
    const vista = vistaDePotreros([anillo]);
    const [[x0, y0], [x1, y1], [, y2]] = aPuntos(anillo, vista)
      .split(' ')
      .map((par) => par.split(',').map(Number));

    const horizontal = Math.abs(x1 - x0); // 500 m hacia el este
    const vertical = Math.abs(y2 - y1); // 500 m hacia el norte
    expect(y0).toBeCloseTo(y1, 1); // el lado de abajo es horizontal
    // Tolerancia RELATIVA: el cuadrado se construye con los metros por grado de su esquina sur y
    // la vista encuadra con los del centro, que no son los mismos valores. Exigir igualdad exacta
    // sería exigir que la Tierra fuera un cilindro.
    expect(Math.abs(vertical - horizontal) / horizontal).toBeLessThan(0.001);
  });

  it('la finca entera entra en el lienzo y el lienzo sigue su forma', () => {
    const ancha = vistaDePotreros([[[-67.5, 8.6], [-67.4, 8.6], [-67.4, 8.59], [-67.5, 8.59]]]);
    const alta = vistaDePotreros([[[-67.5, 8.7], [-67.49, 8.7], [-67.49, 8.6], [-67.5, 8.6]]]);
    expect(ancha.ancho / ancha.alto).toBeGreaterThan(1);
    expect(alta.ancho / alta.alto).toBeLessThan(1);
  });
});

describe('el norte queda arriba', () => {
  /**
   * Volcar los grados directamente en el `points` del polígono —que es lo que quedó al cambiar el
   * modelo de coordenadas— dibuja la finca REFLEJADA: la latitud crece hacia el norte y la `y` de
   * un SVG crece hacia abajo.
   */
  it('el vértice más al norte se dibuja más arriba', () => {
    const anillo = cuadrado(400);
    const vista = vistaDePotreros([anillo]);
    const ys = aPuntos(anillo, vista)
      .split(' ')
      .map((par) => Number(par.split(',')[1]));
    const [sur1, sur2, norte1, norte2] = ys; // el anillo empieza al sur y sube
    expect(Math.max(norte1, norte2)).toBeLessThan(Math.min(sur1, sur2));
  });
});

describe('aPuntos', () => {
  it('descarta vértices rotos sin perder el resto del anillo', () => {
    const vista = vistaDePotreros([cuadrado(500)]);
    const conRoto = aPuntos([[LON, LAT], [NaN, 8.7], [LON + 0.001, LAT]], vista);
    expect(conRoto.split(' ')).toHaveLength(2);
    expect(aPuntos([], vista)).toBe('');
  });

  it('todas las coordenadas salen finitas y dentro del lienzo', () => {
    const anillo = cuadrado(800);
    const vista = vistaDePotreros([anillo]);
    for (const par of aPuntos(anillo, vista).split(' ')) {
      const [x, y] = par.split(',').map(Number);
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(vista.ancho);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(vista.alto);
    }
  });
});

describe('centroide', () => {
  it('cae en el centro del lienzo cuando hay un solo potrero', () => {
    const anillo = cuadrado(600);
    const vista = vistaDePotreros([anillo]);
    const centro = centroide(anillo, vista)!;
    expect(centro.x).toBeCloseTo(vista.ancho / 2, 0);
    expect(centro.y).toBeCloseTo(vista.alto / 2, 0);
  });

  it('un anillo sin vértices utilizables no devuelve una etiqueta en el infinito', () => {
    const vista = vistaDePotreros([cuadrado(500)]);
    expect(centroide([], vista)).toBeNull();
  });
});

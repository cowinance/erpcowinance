import { describe, it, expect } from 'vitest';
import {
  InvalidPolygonError,
  normalizePolygonRing,
  polygonAreaHa,
  validateDeclaredAreaHa,
  MAX_PADDOCK_HA,
  toPolygonGeoJSON,
  metrosPorGradoLon,
  metrosPorGradoLat,
} from './polygon';

/**
 * Las coordenadas son WGS84 reales, en orden [longitud, latitud] (ADR-0018). Los ejemplos se sitúan
 * en los llanos venezolanos, que es donde están las fincas demo.
 */
const LON = -67.5;
const LAT = 8.5;

/** Un rectángulo de `anchoM` × `altoM` metros, con esquina suroeste en (LON, LAT). */
function rectangulo(anchoM: number, altoM: number, lon = LON, lat = LAT): number[][] {
  const dLat = altoM / metrosPorGradoLat(lat);
  const dLon = anchoM / metrosPorGradoLon(lat);
  return [
    [lon, lat],
    [lon + dLon, lat],
    [lon + dLon, lat + dLat],
    [lon, lat + dLat],
  ];
}

/**
 * Referencia INDEPENDIENTE del código: los valores publicados de WGS84 para cuánto mide un grado,
 * en kilómetros, a cada latitud.
 *
 * Este bloque existe porque el resto de las pruebas de superficie son circulares — construyen el
 * polígono con las mismas constantes con las que después lo miden, así que pasarían igual aunque
 * las constantes estuvieran mal. Se descubrió midiendo: la primera versión usaba un valor fijo
 * para la latitud y tenía un 0,48% de error sistemático contra el cálculo geodésico. Para un
 * potrero de 500 ha son 2,4 ha, y de ahí salen la carga animal y los kg/ha.
 */
describe('las constantes coinciden con WGS84', () => {
  it.each([
    [0, 110.574, 111.32],
    [15, 110.649, 107.55],
    [30, 110.852, 96.486],
    [45, 111.132, 78.847],
    [60, 111.412, 55.8],
    [75, 111.618, 28.902],
    [90, 111.694, 0],
  ])('a %i° de latitud: %f km por grado de latitud, %f de longitud', (lat, kmLat, kmLon) => {
    expect(metrosPorGradoLat(lat) / 1000).toBeCloseTo(kmLat, 2);
    expect(metrosPorGradoLon(lat) / 1000).toBeCloseTo(kmLon, 2);
  });

  it('en el polo un grado de longitud mide cero: los meridianos se juntan', () => {
    expect(metrosPorGradoLon(90)).toBeCloseTo(0, 1);
  });

  it('el hemisferio sur es simétrico', () => {
    expect(metrosPorGradoLat(-34.5)).toBeCloseTo(metrosPorGradoLat(34.5), 6);
    expect(metrosPorGradoLon(-34.5)).toBeCloseTo(metrosPorGradoLon(34.5), 6);
  });
});

describe('normalizePolygonRing', () => {
  it('acepta un anillo abierto y un GeoJSON Polygon', () => {
    const anillo = rectangulo(300, 300);
    expect(normalizePolygonRing(anillo)).toHaveLength(4);
    expect(normalizePolygonRing({ type: 'Polygon', coordinates: [anillo] })).toHaveLength(4);
  });

  it('descarta el vértice de cierre duplicado', () => {
    const anillo = rectangulo(300, 300);
    expect(normalizePolygonRing([...anillo, anillo[0]])).toHaveLength(4);
  });

  it('rechaza < 3 vértices distintos o entrada no poligonal', () => {
    expect(() => normalizePolygonRing([[LON, LAT], [LON + 0.001, LAT]])).toThrow(InvalidPolygonError);
    expect(() => normalizePolygonRing('no soy un polígono')).toThrow(InvalidPolygonError);
    expect(() => normalizePolygonRing(null)).toThrow(InvalidPolygonError);
  });
});

/**
 * La guarda que separa el modelo geográfico del lienzo abstracto que había antes. Sin esto, un
 * vértice viejo entra como coordenada y el potrero aparece en medio del océano.
 */
describe('fuera del rango terrestre no es una coordenada', () => {
  it('rechaza las coordenadas del lienzo viejo', () => {
    const lienzo = [
      [100, 100],
      [400, 100],
      [400, 300],
      [100, 300],
    ];
    expect(() => normalizePolygonRing(lienzo)).toThrow(/no es una coordenada geográfica/);
  });

  it('dice QUÉ punto está mal y cuáles son los rangos', () => {
    try {
      normalizePolygonRing([[LON, LAT], [LON + 0.01, LAT], [999, 8.6]]);
      throw new Error('tendría que haber lanzado');
    } catch (e) {
      expect((e as InvalidPolygonError).reason).toContain('(999, 8.6)');
      expect((e as InvalidPolygonError).reason).toContain('-180');
      expect((e as InvalidPolygonError).reason).toContain('-90');
    }
  });

  it.each([
    ['longitud', [[181, 8], [-67, 8], [-67, 9]]],
    ['latitud', [[-67, 91], [-67, 8], [-66, 8]]],
    ['longitud negativa', [[-181, 8], [-67, 8], [-67, 9]]],
    ['latitud negativa', [[-67, -91], [-67, 8], [-66, 8]]],
  ])('rechaza %s fuera de rango', (_caso, anillo) => {
    expect(() => normalizePolygonRing(anillo)).toThrow(InvalidPolygonError);
  });

  it('los extremos exactos SÍ valen: hay tierra en el meridiano y en los polos', () => {
    expect(() => normalizePolygonRing([[180, 89], [179, 89], [179, 88]])).not.toThrow();
    expect(() => normalizePolygonRing([[-180, -89], [-179, -89], [-179, -88]])).not.toThrow();
  });
});

describe('polygonAreaHa mide sobre la Tierra', () => {
  /**
   * 300 m × 300 m son 90.000 m² = 9 ha exactas. Es la prueba de que la proyección a metros está
   * bien escalada: con el cordón sobre grados daría un número sin sentido físico.
   */
  it('un rectángulo de 300×300 m da 9 ha', () => {
    expect(polygonAreaHa(rectangulo(300, 300))).toBeCloseTo(9, 1);
  });

  it('un rectángulo de 1000×500 m da 50 ha', () => {
    expect(polygonAreaHa(rectangulo(1000, 500))).toBeCloseTo(50, 1);
  });

  it('es invariante al sentido de giro', () => {
    const anillo = rectangulo(400, 250);
    expect(polygonAreaHa(anillo)).toBeCloseTo(polygonAreaHa([...anillo].reverse()), 2);
  });

  it('un triángulo mide la mitad del rectángulo que lo contiene', () => {
    const r = rectangulo(600, 400);
    expect(polygonAreaHa([r[0], r[1], r[2]])).toBeCloseTo(polygonAreaHa(r) / 2, 1);
  });

  /**
   * El mismo potrero, medido en el ecuador y cerca del polo, tiene que dar lo mismo. Es lo que
   * comprueba que la latitud de referencia sale del propio polígono y no de una constante: un
   * grado de longitud mide 111 km en el ecuador y 20 km a 80° de latitud.
   */
  it('mide igual a cualquier latitud', () => {
    const enElEcuador = polygonAreaHa(rectangulo(500, 500, 0, 0));
    const cercaDelPolo = polygonAreaHa(rectangulo(500, 500, 0, 70));
    expect(enElEcuador).toBeCloseTo(25, 1);
    expect(cercaDelPolo).toBeCloseTo(25, 1);
  });

  it('también funciona en el hemisferio norte y en longitudes positivas', () => {
    expect(polygonAreaHa(rectangulo(300, 300, 115.8, 40.2))).toBeCloseTo(9, 1);
  });
});

describe('toPolygonGeoJSON', () => {
  it('envuelve el anillo normalizado', () => {
    const anillo = rectangulo(200, 200);
    expect(toPolygonGeoJSON(anillo)).toEqual({ type: 'Polygon', coordinates: [anillo] });
  });
});

describe('una superficie tiene que poder ser una superficie', () => {
  it('rechaza negativa y cero: no existe un potrero de −50 ha', () => {
    expect(() => validateDeclaredAreaHa(-50)).toThrow(InvalidPolygonError);
    expect(() => validateDeclaredAreaHa(0)).toThrow(InvalidPolygonError);
  });

  it('un texto NO se guarda como «no sé»', () => {
    expect(() => validateDeclaredAreaHa('mucha')).toThrow(InvalidPolygonError);
  });

  it('null SÍ vale: es «todavía no la sé», que no es cero', () => {
    expect(validateDeclaredAreaHa(null)).toBeNull();
    expect(validateDeclaredAreaHa(undefined)).toBeNull();
  });

  it('acepta la superficie normal de un potrero', () => {
    expect(validateDeclaredAreaHa(42.5)).toBe(42.5);
    expect(validateDeclaredAreaHa('18')).toBe(18);
  });

  it('el techo está donde deja de ser un potrero', () => {
    expect(() => validateDeclaredAreaHa(MAX_PADDOCK_HA + 1)).toThrow(/revisá la unidad/);
  });
});

describe('un dibujo imposible se rechaza, no rompe', () => {
  /**
   * El área derivada va directo a una columna `numeric(14,3)`. Antes, un polígono descomunal
   * devolvía un número que la columna no podía guardar y el endpoint se caía con un 500 crudo.
   */
  it('un contorno que abarca medio planeta no llega a la base', () => {
    const enorme = [
      [-170, -80],
      [170, -80],
      [170, 80],
      [-170, 80],
    ];
    expect(() => polygonAreaHa(enorme)).toThrow(/superficie imposible para un potrero/);
  });

  it('un potrero grande de verdad sigue entrando', () => {
    // 3 km × 3 km = 900 ha. Grande, pero existe.
    expect(polygonAreaHa(rectangulo(3000, 3000))).toBeCloseTo(900, 0);
  });
});

/**
 * Caso NUEVO del modelo geográfico: con el lienzo abstracto no existía, porque unas pocas unidades
 * ya daban decenas de metros. Ahora un dedo tembloroso o dos puntos de GPS tomados sin moverse
 * producen un contorno real de unos pocos metros cuadrados.
 */
describe('un dibujo demasiado chico lo dice, y no culpa al orden de los puntos', () => {
  it('unos pocos metros cuadrados dan un mensaje propio', () => {
    const minusculo = rectangulo(5, 5); // 25 m²
    expect(() => polygonAreaHa(minusculo)).toThrow(/demasiado poco para un potrero/);
  });

  it('el mensaje dice cuántos metros cuadrados encierra', () => {
    try {
      polygonAreaHa(rectangulo(4, 4)); // ~16 m²
      throw new Error('tendría que haber lanzado');
    } catch (e) {
      expect((e as InvalidPolygonError).reason).toMatch(/1[0-9] m²/);
    }
  });

  it('NO se confunde con el caso de los puntos alineados', () => {
    try {
      polygonAreaHa(rectangulo(5, 5));
      throw new Error('tendría que haber lanzado');
    } catch (e) {
      expect((e as InvalidPolygonError).reason).not.toMatch(/alineados/);
    }
  });

  it('un corral chico pero real sigue valiendo', () => {
    expect(polygonAreaHa(rectangulo(20, 20))).toBeCloseTo(0.04, 2); // 400 m²
  });
});

describe('un contorno que se cruza no encierra un potrero', () => {
  const d = (m: number) => m / metrosPorGradoLat(LAT);

  it('el «moño» daba 0 ha en silencio', () => {
    const mono = [
      [LON, LAT],
      [LON + d(300), LAT + d(300)],
      [LON + d(300), LAT],
      [LON, LAT + d(300)],
    ];
    expect(() => polygonAreaHa(mono)).toThrow(/se cruzan/);
  });

  it('un vértice apoyado sobre otro lado también pellizca el contorno', () => {
    const pellizcado = [
      [LON, LAT],
      [LON + d(400), LAT],
      [LON + d(200), LAT],
      [LON + d(200), LAT + d(300)],
    ];
    expect(() => polygonAreaHa(pellizcado)).toThrow(InvalidPolygonError);
  });

  it('puntos alineados: no es un potrero, es una línea', () => {
    const linea = [
      [LON, LAT],
      [LON + d(100), LAT],
      [LON + d(200), LAT],
    ];
    expect(() => polygonAreaHa(linea)).toThrow(/alineados/);
  });

  it('UNA FORMA CÓNCAVA SIGUE SIENDO VÁLIDA', () => {
    // Una «L»: cóncava pero sin cruces. Un potrero real puede tener esta forma.
    const ele = [
      [LON, LAT],
      [LON + d(600), LAT],
      [LON + d(600), LAT + d(300)],
      [LON + d(300), LAT + d(300)],
      [LON + d(300), LAT + d(600)],
      [LON, LAT + d(600)],
    ];
    expect(polygonAreaHa(ele)).toBeGreaterThan(0);
  });

  it('un triángulo nunca puede cruzarse', () => {
    expect(() => polygonAreaHa([[LON, LAT], [LON + d(300), LAT], [LON, LAT + d(300)]])).not.toThrow();
  });

  it('el orden de recorrido no importa: horario y antihorario valen igual', () => {
    const anillo = rectangulo(300, 300);
    expect(() => polygonAreaHa(anillo)).not.toThrow();
    expect(() => polygonAreaHa([...anillo].reverse())).not.toThrow();
  });
});

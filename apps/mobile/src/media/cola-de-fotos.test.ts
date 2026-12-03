import { describe, it, expect } from 'vitest';
import {
  TECHO_BYTES,
  avisoDeEspacio,
  bytesEnCola,
  clasificarFallo,
  conFotoAgregada,
  conIntentoFallido,
  conRechazo,
  conReintento,
  cuentaPorEstado,
  describirBytes,
  fotosDe,
  motivoParaNoEncolar,
  siguienteParaSubir,
  sinFoto,
  type FotoEnCola,
} from './cola-de-fotos';

/**
 * B-04 · La cola de fotos (hallazgo O-8).
 *
 * Lo que estos tests fijan:
 *  - Una foto sacada sin señal **queda**. Era la única captura de la app que se perdía.
 *  - La cola tiene un TECHO y se avisa antes de llegar, no después.
 *  - Lo que el servidor rechaza para siempre sale del camino pero **no se borra**.
 *  - Lo que falla por falta de señal **no** se aparta: se reintenta.
 */

const MB = 1024 * 1024;

const foto = (id: string, over: Partial<FotoEnCola> = {}): FotoEnCola => ({
  id,
  animalId: 'a1',
  dataUrl: `data:image/jpeg;base64,${id}`,
  bytes: 300 * 1024,
  takenAt: '2026-12-02T14:00:00.000Z',
  estado: 'pendiente',
  intentos: 0,
  ...over,
});

/** Una jornada de corral: tres fotos de ~300 KB. */
const jornada = (): FotoEnCola[] => [foto('f1'), foto('f2'), foto('f3')];

describe('cola de fotos · el techo', () => {
  it('con la cola vacía entra cualquier foto que el servidor acepte', () => {
    expect(motivoParaNoEncolar([], 300 * 1024)).toBeNull();
    expect(motivoParaNoEncolar([], 12 * MB)).toBeNull();
  });

  it('no entra la foto que pasaría el techo, y el motivo dice cómo liberar', () => {
    const llena = [foto('g1', { bytes: TECHO_BYTES - 100 * 1024 })];
    const motivo = motivoParaNoEncolar(llena, 300 * 1024);
    expect(motivo).toContain('No hay lugar');
    // Sin rechazadas, lo único que libera es tener señal.
    expect(motivo).toContain('Conectate');
  });

  /**
   * Lo rechazado TAMBIÉN ocupa. Si no contara, tres fotos rechazadas y olvidadas dejarían el techo
   * sin sentido: la cola seguiría creciendo con el disco lleno.
   */
  it('lo rechazado ocupa lugar, y el motivo propone descartarlo', () => {
    const cola = [foto('r1', { bytes: TECHO_BYTES, estado: 'rechazada', code: 'media.size' })];
    const motivo = motivoParaNoEncolar(cola, 1024);
    expect(motivo).toContain('No hay lugar');
    expect(motivo).toContain('descartá');
  });

  it('avisa cuando se está llenando, todavía con lugar', () => {
    expect(avisoDeEspacio(jornada()), 'con 900 KB no hay nada que avisar').toBeNull();
    const casi = [foto('g1', { bytes: Math.round(TECHO_BYTES * 0.8) })];
    expect(avisoDeEspacio(casi)).toContain('de 24,0 MB');
    // Y que avise no significa que no entre: todavía hay lugar.
    expect(motivoParaNoEncolar(casi, 300 * 1024)).toBeNull();
  });

  it('cuenta los bytes de la imagen, no los del base64', () => {
    expect(bytesEnCola(jornada())).toBe(900 * 1024);
    expect(describirBytes(900 * 1024)).toBe('900 KB');
    expect(describirBytes(2.45 * MB)).toBe('2,5 MB');
  });
});

describe('cola de fotos · el orden y la vista', () => {
  /**
   * La más vieja primero: la foto de la mañana es la que alguien espera en el casco, y la que más
   * riesgo corre si el teléfono se queda sin batería.
   */
  it('sube la más vieja primero', () => {
    expect(siguienteParaSubir(jornada())?.id).toBe('f1');
  });

  it('una rechazada no tranca a las que vienen detrás', () => {
    const cola = conRechazo(jornada(), 'f1', { motivo: 'Tu rol no puede', code: 'auth.forbidden' });
    expect(siguienteParaSubir(cola)?.id, 'la f1 quedó al margen, no al frente').toBe('f2');
  });

  it('sin pendientes no hay nada que subir', () => {
    const todas = jornada().map((f) => ({ ...f, estado: 'rechazada' as const }));
    expect(siguienteParaSubir(todas)).toBeNull();
  });

  it('la ficha del animal ve solo sus fotos', () => {
    const cola = [...jornada(), foto('o1', { animalId: 'a2' })];
    expect(fotosDe(cola, 'a1').map((f) => f.id)).toEqual(['f1', 'f2', 'f3']);
    expect(fotosDe(cola, 'a2').map((f) => f.id)).toEqual(['o1']);
  });

  it('separa pendientes de rechazadas: no se suman', () => {
    const cola = conRechazo(jornada(), 'f2', { motivo: 'no' });
    expect(cuentaPorEstado(cola)).toEqual({ pendientes: 2, rechazadas: 1 });
  });
});

describe('cola de fotos · qué pasa con lo que falla', () => {
  /**
   * El corazón de O-8: sin señal la foto se queda. Antes, acá no quedaba nada.
   */
  it('un fallo sin señal deja la foto pendiente y suma un intento', () => {
    const cola = conIntentoFallido(jornada(), 'f1', 'No hay señal');
    const f1 = cola.find((f) => f.id === 'f1')!;
    expect(f1.estado, 'sigue pendiente: esto se arregla al volver la señal').toBe('pendiente');
    expect(f1.intentos).toBe(1);
    expect(siguienteParaSubir(cola)?.id, 'y se vuelve a intentar ella').toBe('f1');
  });

  /**
   * No hay tope de intentos que descarte una foto. Veinte intentos fallidos en un día sin señal
   * son normales; descartarla al décimo sería tirar el trabajo de alguien por un número inventado.
   */
  it('muchos intentos no descartan la foto', () => {
    let cola = jornada();
    for (let i = 0; i < 50; i++) cola = conIntentoFallido(cola, 'f1', 'No hay señal');
    const f1 = cola.find((f) => f.id === 'f1')!;
    expect(f1.intentos).toBe(50);
    expect(f1.estado).toBe('pendiente');
    expect(cola).toHaveLength(3);
  });

  it('un rechazo definitivo la aparta con su motivo, sin borrarla', () => {
    const cola = conRechazo(jornada(), 'f2', { motivo: 'Animal no encontrado', code: 'animal.not_found' });
    expect(cola, 'nada se borró').toHaveLength(3);
    const f2 = cola.find((f) => f.id === 'f2')!;
    expect(f2.estado).toBe('rechazada');
    expect(f2.code).toBe('animal.not_found');
    expect(f2.dataUrl, 'la imagen sigue entera: es lo único que no se puede volver a sacar').toBe(
      'data:image/jpeg;base64,f2',
    );
  });

  it('reintentar una rechazada la devuelve a la cola y le limpia el motivo', () => {
    const apartada = conRechazo(jornada(), 'f1', { motivo: 'Tu rol no puede', code: 'auth.forbidden' });
    const cola = conReintento(apartada, 'f1');
    const f1 = cola.find((f) => f.id === 'f1')!;
    expect(f1.estado).toBe('pendiente');
    expect(f1.motivo).toBeUndefined();
    expect(f1.code).toBeUndefined();
    expect(siguienteParaSubir(cola)?.id).toBe('f1');
  });

  it('descartar saca una sola foto y deja el resto', () => {
    const cola = sinFoto(jornada(), 'f2');
    expect(cola.map((f) => f.id)).toEqual(['f1', 'f3']);
  });

  it('subir una la saca de la cola y libera su lugar', () => {
    const cola = sinFoto(jornada(), 'f1');
    expect(bytesEnCola(cola)).toBe(600 * 1024);
  });

  it('agregar no toca las que ya estaban', () => {
    const cola = conFotoAgregada(jornada(), foto('f4'));
    expect(cola.map((f) => f.id)).toEqual(['f1', 'f2', 'f3', 'f4']);
  });
});

describe('cola de fotos · clasificar el fallo', () => {
  /**
   * La distinción que decide si una foto se pierde o no. Un 5xx tratado como definitivo apartaría
   * —y en la práctica perdería— una foto que el servidor habría aceptado diez minutos después.
   */
  it('la radio caída y el 5xx son pasajeros', () => {
    expect(clasificarFallo(0).definitivo, 'sin respuesta: no hubo servidor').toBe(false);
    // Y lo dice en palabras: «el servidor respondió 0» no le sirve a nadie parado en un potrero.
    expect(clasificarFallo(0).motivo).toBe('No hubo respuesta: probablemente no hay señal.');
    expect(clasificarFallo(500).definitivo).toBe(false);
    expect(clasificarFallo(502).definitivo).toBe(false);
    expect(clasificarFallo(408).definitivo).toBe(false);
    expect(clasificarFallo(429).definitivo, 'pidió esperar, no que no').toBe(false);
  });

  it('el 401 es pasajero: lo arregla la rotación del refresh, no la persona', () => {
    expect(clasificarFallo(401).definitivo).toBe(false);
  });

  it('el 4xx del dominio es definitivo y conserva su código', () => {
    const r = clasificarFallo(404, { code: 'animal.not_found', title: 'Animal no encontrado' });
    expect(r.definitivo).toBe(true);
    expect(r.code).toBe('animal.not_found');
    expect(r.motivo).toBe('Animal no encontrado');
  });

  it('un 4xx sin cuerpo útil todavía dice algo', () => {
    const r = clasificarFallo(403);
    expect(r.definitivo).toBe(true);
    expect(r.motivo).toContain('403');
    expect(r.code).toBeUndefined();
  });
});

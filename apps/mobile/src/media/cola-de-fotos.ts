/**
 * La cola de fotos: qué entra, en qué orden sale y qué se hace con lo que el servidor rechaza.
 *
 * **Por qué las fotos tienen una cola PROPIA y no viajan en el motor de sincronización.** El motor
 * mueve filas y hechos: cada operación lleva un HLC, un `seq` y entra en un changeset que se
 * resuelve por última-escritura-gana campo por campo. Una foto no tiene nada de eso —no se
 * fusiona, no tiene conflicto, no hay «campo» que ganar— y pesa mil veces más que una pesada.
 * Meterla en un changeset cambiaría el protocolo, el tamaño de la cola y el costo de cada push.
 * Esa decisión ya estaba tomada y escrita; lo que faltaba no era meterlas al motor, era darles la
 * misma garantía por su propio camino: que lo capturado sobreviva en el teléfono hasta que haya
 * señal.
 *
 * Hasta ahora `FotosDelAnimal` llamaba a `authFetch` directo. Sin señal la foto fallaba y **no
 * quedaba nada**: era la única captura de la app que no cumplía la promesa del resto, y la foto de
 * una lesión en el corral es justamente la que no se puede volver a sacar al día siguiente
 * (hallazgo O-8).
 *
 * Módulo PURO a propósito: sin React, sin red, sin cámara y sin disco. Decide; no actúa. Así la
 * parte que no se puede probar —SQLite en un teléfono— queda reducida a guardar y leer filas.
 */

/**
 * Estado de una foto en la cola.
 *
 * `rechazada` existe por la misma razón que la cuarentena de los changesets (B-03): hay fallos que
 * no se arreglan reintentando —el rol no puede escribir el hato, el animal se borró, la imagen es
 * inválida— y reintentarlos cada minuto para siempre trancaría la cola sin subir nunca nada. Sale
 * del camino, pero NO se borra: la decisión de descartarla es de la persona.
 */
export type EstadoDeFoto = 'pendiente' | 'rechazada';

export interface FotoEnCola {
  /**
   * Id del dispositivo, estable desde que se saca la foto.
   *
   * Es también la clave con la que se la reconoce en la pantalla y en el disco. No la genera el
   * servidor: cuando no hay señal, el servidor no existe todavía.
   */
  id: string;
  animalId: string;
  /** La imagen ya achicada, tal como la espera `POST /animals/:id/photos`. */
  dataUrl: string;
  /** Bytes reales de la imagen (no del base64, que pesa ~33% más). Para el techo y para el aviso. */
  bytes: number;
  /** Cuándo se sacó, fechado por el dispositivo. El servidor lo guarda como `taken_at`. */
  takenAt: string;
  estado: EstadoDeFoto;
  /** Cuántas veces se intentó subirla. Solo informativo: no hay un tope que la descarte. */
  intentos: number;
  /** Por qué la rechazó el servidor, en palabras, cuando `estado === 'rechazada'`. */
  motivo?: string;
  /** Código estable del rechazo (`media.size`, `animal.not_found`…), para decir qué hacer. */
  code?: string;
}

/**
 * Techo de la cola, en bytes de imagen.
 *
 * **El techo no es opcional.** Una foto de teléfono pesa entre 3 y 12 MB antes de achicarla, y una
 * cola sin límite llena la memoria del teléfono —que en el campo ya viene llena— hasta que no se
 * puede ni sacar otra foto ni guardar una pesada. El riesgo de encolar es ése, y es la razón por la
 * que esto existe desde el primer día y no «más adelante».
 *
 * 24 MB son unas 80 fotos ya achicadas (~300 KB cada una): bastante más que una jornada de corral,
 * y poco al lado de cualquier teléfono. En disco ocupan ~33% más, porque se guardan en base64; el
 * número que se le muestra a la persona es el de la imagen, que es el que entiende.
 */
export const TECHO_BYTES = 24 * 1024 * 1024;

/** A partir de acá se avisa, todavía con lugar. Avisar recién al llenarse es avisar tarde. */
export const UMBRAL_DE_AVISO = 0.75;

export function bytesEnCola(cola: FotoEnCola[]): number {
  return cola.reduce((t, f) => t + f.bytes, 0);
}

export function cuentaPorEstado(cola: FotoEnCola[]): { pendientes: number; rechazadas: number } {
  let pendientes = 0;
  let rechazadas = 0;
  for (const f of cola) {
    if (f.estado === 'rechazada') rechazadas++;
    else pendientes++;
  }
  return { pendientes, rechazadas };
}

/**
 * ¿Entra otra foto de `bytes`? Devuelve el motivo en palabras si no, `null` si sí.
 *
 * Se consulta **antes de abrir la cámara**, no después de sacar la foto. Es el mismo criterio que
 * ya usaba esta pantalla para el tamaño máximo: enterarse de que no hay lugar con la foto ya
 * sacada es perderla igual, solo más tarde y con más bronca.
 *
 * Lo rechazado también ocupa: son bytes en el disco. Si no contaran, tres fotos rechazadas y
 * olvidadas dejarían el techo sin sentido.
 */
export function motivoParaNoEncolar(cola: FotoEnCola[], bytes: number): string | null {
  const usados = bytesEnCola(cola);
  if (usados + bytes <= TECHO_BYTES) return null;
  const { rechazadas } = cuentaPorEstado(cola);
  const comoLiberar = rechazadas
    ? 'Subí las que están esperando, o descartá las que el servidor rechazó.'
    : 'Conectate para que suban las que están esperando.';
  return `No hay lugar para otra foto: la cola llegó a ${describirBytes(TECHO_BYTES)}. ${comoLiberar}`;
}

/** Aviso cuando la cola se está llenando pero todavía entra. `null` mientras sobre lugar. */
export function avisoDeEspacio(cola: FotoEnCola[]): string | null {
  const usados = bytesEnCola(cola);
  if (usados < TECHO_BYTES * UMBRAL_DE_AVISO) return null;
  return `La cola de fotos va en ${describirBytes(usados)} de ${describirBytes(TECHO_BYTES)}.`;
}

/** «2,4 MB», «812 KB». Mismo formato que `describirTamano` de `foto-reglas`, para no mezclar estilos. */
export function describirBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * La próxima que se intenta subir: la más vieja que esté pendiente.
 *
 * Orden de captura, no el inverso. La foto de la mañana es la que alguien está esperando en el
 * casco, y es además la que corre más riesgo de perderse si el teléfono se queda sin batería.
 */
export function siguienteParaSubir(cola: FotoEnCola[]): FotoEnCola | null {
  return cola.find((f) => f.estado === 'pendiente') ?? null;
}

/** Las de un animal, para mostrarlas en su ficha mientras esperan. */
export function fotosDe(cola: FotoEnCola[], animalId: string): FotoEnCola[] {
  return cola.filter((f) => f.animalId === animalId);
}

// ─── Transiciones ───────────────────────────────────────────────────────────────────────────────
// Puras: devuelven una cola nueva. La persistencia y el estado de React quedan afuera, así que lo
// que se prueba acá es exactamente lo que corre en el teléfono.

export function conFotoAgregada(cola: FotoEnCola[], foto: FotoEnCola): FotoEnCola[] {
  return [...cola, foto];
}

export function sinFoto(cola: FotoEnCola[], id: string): FotoEnCola[] {
  return cola.filter((f) => f.id !== id);
}

/** Un intento más, misma foto, sigue pendiente. Para el fallo pasajero: no hay señal y se vuelve. */
export function conIntentoFallido(cola: FotoEnCola[], id: string, motivo: string): FotoEnCola[] {
  return cola.map((f) => (f.id === id ? { ...f, intentos: f.intentos + 1, motivo } : f));
}

/** El servidor la rechazó por algo que no cambia al reintentar: sale del camino, no se borra. */
export function conRechazo(
  cola: FotoEnCola[],
  id: string,
  rechazo: { code?: string; motivo: string },
): FotoEnCola[] {
  return cola.map((f) =>
    f.id === id
      ? { ...f, estado: 'rechazada' as const, intentos: f.intentos + 1, motivo: rechazo.motivo, code: rechazo.code }
      : f,
  );
}

/**
 * Vuelve a poner una rechazada en la cola. Para cuando la causa desapareció: le devolvieron el
 * rol, o el animal volvió a existir. Acto explícito de la persona, igual que reintentar un
 * changeset apartado.
 */
export function conReintento(cola: FotoEnCola[], id: string): FotoEnCola[] {
  return cola.map((f) =>
    f.id === id ? { ...f, estado: 'pendiente' as const, motivo: undefined, code: undefined } : f,
  );
}

// ─── Clasificación del fallo ────────────────────────────────────────────────────────────────────

export interface Rechazo {
  /** `true` si reintentar no va a cambiar el resultado. */
  definitivo: boolean;
  motivo: string;
  code?: string;
}

/**
 * ¿Este fallo se arregla reintentando?
 *
 * La distinción es la misma que la del push (B-03) y por el mismo motivo. Un 4xx con código es una
 * respuesta del dominio: el rol no alcanza, el animal no existe, la imagen no es una imagen. Eso
 * no cambia en el próximo intento y reintentarlo cada minuto trancaría la cola para siempre.
 *
 * Un 5xx, un timeout o la radio caída **sí** se arreglan solos: ahí la foto se queda pendiente y
 * se reintenta. Tratarlos como definitivos sería apartar —y en la práctica perder— una foto que el
 * servidor habría aceptado diez minutos después.
 *
 * El 401 queda del lado pasajero a propósito: lo resuelve la rotación del refresh, no la persona.
 */
export function clasificarFallo(status: number, cuerpo?: { code?: string; title?: string }): Rechazo {
  const titulo = cuerpo?.title;
  // Sin respuesta no hubo servidor: decir «el servidor respondió 0» es filtrar un detalle de
  // implementación a alguien que lo único que necesita saber es que faltó señal.
  if (status === 0) return { definitivo: false, motivo: 'No hubo respuesta: probablemente no hay señal.' };
  if (status === 401 || status === 408 || status === 429 || status >= 500) {
    return { definitivo: false, motivo: titulo ?? `El servidor respondió ${status} y conviene reintentar.` };
  }
  if (status >= 400) {
    return { definitivo: true, motivo: titulo ?? `El servidor rechazó la foto (${status}).`, code: cuerpo?.code };
  }
  return { definitivo: false, motivo: titulo ?? 'No se pudo subir.' };
}

/** Qué puede hacer la persona con una foto rechazada, según el código del servidor. */
export const QUE_HACER_CON_LA_FOTO: Record<string, string> = {
  'animal.not_found': 'El animal no existe en el servidor. Si lo cargaste sin señal, sincronizá primero y reintentá.',
  'media.size': 'La foto es demasiado grande para el servidor. No hay forma de subir esta: descartala.',
  'media.not_image': 'El archivo no es una imagen. Descartala y sacá otra.',
  'media.invalid_data': 'La foto se guardó incompleta. Descartala y sacá otra.',
  'auth.forbidden': 'Tu rol no puede subir fotos del hato. Pedí el permiso y reintentala.',
};

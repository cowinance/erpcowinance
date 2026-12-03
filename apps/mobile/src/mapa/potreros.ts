/**
 * Los potreros en el teléfono.
 *
 * Vienen de `GET /paddocks` y se guardan tal cual: un mapa que necesita señal para dibujarse no
 * sirve en el campo, que es el único lugar donde alguien lo mira. Se refresca al abrir la pestaña
 * y, si no hay conexión, se muestra lo último que bajó con la fecha a la vista — un potrero
 * vacío dibujado como lleno es peor que un mapa que avisa que está viejo.
 *
 * No pasa por el motor de sincronización: es lectura derivada del servidor, sin edición desde el
 * móvil. Mismo criterio que la agenda y el feed de notificaciones.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface LoteEnPotrero {
  id: string;
  name: string;
  purpose: string | null;
  animal_count: number;
}

export interface Potrero {
  id: string;
  name: string;
  /** GeoJSON Polygon en coordenadas WGS84 reales, `[lon, lat]` (ADR-0018). `null` = sin dibujar. */
  boundary: { type: string; coordinates: number[][][] } | null;
  area_ha: number | null;
  pasture_type: string | null;
  animal_count: number;
  /** Animales por hectárea, derivado por el servidor. `null` sin superficie. */
  stocking_rate: number | null;
  lots: LoteEnPotrero[];
}

export interface CachePotreros {
  potreros: Potrero[];
  /** Cuándo bajaron, ISO. */
  en: string;
}

/**
 * `v2` porque el `v1` guardaba coordenadas de un lienzo abstracto (ADR-0018).
 *
 * Un teléfono que ya tenía potreros cacheados los tiene en el modelo viejo, y dibujarlos en el
 * marco geográfico nuevo no da un error: da una finca deformada en un lugar inventado del planeta,
 * con cara de dato bueno. Cambiar la clave hace que el caché viejo simplemente no se encuentre: el
 * mapa queda vacío hasta el primer refresco con señal, que es honesto.
 *
 * El `v1` queda huérfano en AsyncStorage —unos pocos KB— porque borrarlo exigiría conocer todas
 * las claves viejas desde acá para siempre.
 */
const CLAVE = 'cowinance.potreros.v2';

export async function leerPotreros(): Promise<CachePotreros | null> {
  try {
    const crudo = await AsyncStorage.getItem(CLAVE);
    if (!crudo) return null;
    const parsed = JSON.parse(crudo) as CachePotreros;
    return Array.isArray(parsed?.potreros) ? parsed : null;
  } catch {
    return null;
  }
}

export async function guardarPotreros(potreros: Potrero[], en = new Date().toISOString()): Promise<void> {
  try {
    await AsyncStorage.setItem(CLAVE, JSON.stringify({ potreros, en } satisfies CachePotreros));
  } catch {
    /* best-effort: sin caché el mapa sigue andando con señal */
  }
}

/**
 * El anillo exterior de un potrero, o `null` si no está dibujado O NO ES GEOGRÁFICO.
 *
 * La guarda de rango no es paranoia de tipos: un anillo del modelo viejo —vértices como
 * `[390, 20]`— se dibuja sin protestar y produce una finca con forma equivocada en un lugar que no
 * existe. Preferimos «este potrero no tiene contorno», que es visible y verdadero, a un dibujo
 * convincente y falso.
 *
 * No alcanza para detectarlos todos: un anillo viejo con todos sus vértices por debajo de 90 pasa
 * la guarda. Lo que de verdad saca del medio los datos viejos del teléfono es el cambio de clave
 * del caché; esto es la segunda línea, para un backup restaurado o una base sin migrar.
 *
 * Un vértice roto descarta el anillo ENTERO, al contrario de lo que hace el dibujado, que lo
 * saltea. Son dos decisiones distintas a propósito: saltear un vértice de un contorno de cuatro
 * convierte un rectángulo en un triángulo, y eso ya no es el potrero de nadie.
 */
export function anilloDe(p: Potrero): number[][] | null {
  const anillo = p.boundary?.coordinates?.[0];
  if (!Array.isArray(anillo) || anillo.length < 3) return null;
  const geografico = anillo.every((v) => Array.isArray(v) && grado(v[0], 180) && grado(v[1], 90));
  return geografico ? anillo : null;
}

/**
 * Un número que de verdad puede ser un grado.
 *
 * El chequeo de rango va sobre el valor CRUDO y no sobre `Number(v)`, porque `Number(null)` es 0 y
 * `Number('')` también: un vértice a medias —`[-67.4, null]`— pasaría por un punto perfectamente
 * válido en el ecuador. Es la misma trampa que el encuadre documenta en su propio conversor.
 */
function grado(valor: unknown, maximo: number): boolean {
  if (typeof valor !== 'number') return false;
  return Number.isFinite(valor) && Math.abs(valor) <= maximo;
}

/**
 * Cuánta presión tiene un potrero COMPARADO CON LOS DEMÁS DE ESTE CAMPO.
 *
 * La primera versión usaba cortes absolutos —menos de 1 an/ha holgado, más de 2 cargado— y con
 * los datos reales los seis potreros caían en la misma banda: el mapa quedaba de un solo color y
 * no informaba nada. El problema de fondo es que esos cortes eran agronomía inventada: la carga
 * razonable depende del sistema, del clima y de la pastura, y un número fijo en el código iba a
 * estar mal para casi todo el mundo.
 *
 * La escala relativa no afirma qué carga es «buena» —eso no le toca a la app— y sí contesta la
 * pregunta que se hace alguien con un lote para mover: cuál de MIS potreros está más aliviado. El
 * número exacto está igual en el detalle, para quien sí sepa qué significa.
 *
 * Con todos los potreros en el mismo valor devuelve `uniforme` para todos: pintar diferencias
 * donde no las hay sería inventarlas.
 */
export type Carga = 'sin-datos' | 'uniforme' | 'menos' | 'medio' | 'mas';

export function clasificarPorCarga(potreros: readonly Potrero[]): Record<string, Carga> {
  const valores = potreros.map((p) => p.stocking_rate).filter((v): v is number => v != null && Number.isFinite(v));
  const min = Math.min(...valores);
  const max = Math.max(...valores);
  const hayDiferencia = valores.length > 0 && max > min;
  const primerCorte = min + (max - min) / 3;
  const segundoCorte = min + ((max - min) * 2) / 3;

  const salida: Record<string, Carga> = {};
  for (const p of potreros) {
    if (p.stocking_rate == null || !Number.isFinite(p.stocking_rate)) salida[p.id] = 'sin-datos';
    else if (!hayDiferencia) salida[p.id] = 'uniforme';
    else if (p.stocking_rate <= primerCorte) salida[p.id] = 'menos';
    else if (p.stocking_rate <= segundoCorte) salida[p.id] = 'medio';
    else salida[p.id] = 'mas';
  }
  return salida;
}

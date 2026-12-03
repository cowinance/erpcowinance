/**
 * Adaptador WEB (react-native-web): AsyncStorage con snapshot debounced.
 * Es el harness de verificación en navegador; los dispositivos reales usan
 * el adaptador SQLite (storage.native.ts), que Metro resuelve automáticamente.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SerializedDevice, SyncDevice } from '@cowinance/sync-core';
import type { DeviceStorage, PersistedMeta } from './storage.types';
import type { FotoEnCola } from '@/media/cola-de-fotos';
import { crearColaDeEscritura } from './cola-de-escritura';

const DEVICE_KEY = 'cowinance.device.v1';
const META_KEY = 'cowinance.meta.v1';
const FOTOS_KEY = 'cowinance.fotos.v1';

export function createStorage(): DeviceStorage {
  let device: SyncDevice | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Misma cola que el adaptador nativo: acá el fallo es aún más probable, porque AsyncStorage en
  // navegador tiene cuota.
  const cola = crearColaDeEscritura();

  const flush = () => {
    if (!device) return;
    // Se serializa ACÁ y no dentro de la tarea encolada: si entretanto corre un `reset()`, la
    // tarea encontraría `device` en null y el error se contaría como fallo de disco, que es
    // mentira. El snapshot es el del momento del debounce, como siempre fue.
    const instantanea = JSON.stringify(device.serialize());
    cola.encolar(() => AsyncStorage.setItem(DEVICE_KEY, instantanea));
  };

  const almacen: DeviceStorage = {
    engine: 'AsyncStorage (web)',
    get fallosDeEscritura() {
      return cola.fallos;
    },
    alFallarEscritura: (aviso) => cola.alFallar(aviso),
    async init() {},
    async loadMeta() {
      const raw = await AsyncStorage.getItem(META_KEY);
      return raw ? (JSON.parse(raw) as PersistedMeta) : null;
    },
    async saveMeta(meta) {
      await AsyncStorage.setItem(META_KEY, JSON.stringify(meta));
    },
    async loadDevice() {
      const raw = await AsyncStorage.getItem(DEVICE_KEY);
      return raw ? (JSON.parse(raw) as SerializedDevice) : null;
    },
    // La cola de fotos entera en una clave: en el harness no hace falta nada más fino, y el
    // adaptador nativo —el que corre en un teléfono— sí guarda fila por fila.
    async loadPhotoQueue() {
      const raw = await AsyncStorage.getItem(FOTOS_KEY);
      return raw ? (JSON.parse(raw) as FotoEnCola[]) : [];
    },
    async savePhoto(foto) {
      const actuales = await almacen.loadPhotoQueue();
      const resto = actuales.filter((f) => f.id !== foto.id);
      // Reemplaza en su lugar para no alterar el orden de captura al actualizar un estado.
      const i = actuales.findIndex((f) => f.id === foto.id);
      const proximas = i < 0 ? [...resto, foto] : [...resto.slice(0, i), foto, ...resto.slice(i)];
      await AsyncStorage.setItem(FOTOS_KEY, JSON.stringify(proximas));
    },
    async deletePhoto(id) {
      const actuales = await almacen.loadPhotoQueue();
      await AsyncStorage.setItem(FOTOS_KEY, JSON.stringify(actuales.filter((f) => f.id !== id)));
    },
    attach(d) {
      device = d;
      d.listener = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, 400);
      };
    },
    async reset() {
      device = null;
      cola.reiniciar();
      await AsyncStorage.multiRemove([DEVICE_KEY, META_KEY, FOTOS_KEY]);
    },
  };
  return almacen;
}

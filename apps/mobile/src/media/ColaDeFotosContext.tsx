/**
 * La cola de fotos, enchufada: disco, red y el momento en que se drena.
 *
 * Vive aparte de `SyncContext` a propósito, y no solo por el tamaño de ese archivo. Una foto no
 * viaja por el motor de sincronización —no tiene HLC, ni `seq`, ni changeset— así que su cola
 * tiene su propio ciclo: se llena desde la cámara y se vacía contra `POST /animals/:id/photos`,
 * una por una. Lo único que comparte con el motor es **cuándo** conviene intentarlo: justo
 * después de un sync exitoso, que es la señal más confiable de que hay red.
 *
 * Las decisiones están todas en `cola-de-fotos.ts`, que es puro y se prueba. Acá solo se las
 * obedece: este archivo es el que no se puede probar sin un teléfono.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { useSync } from '@/sync/SyncContext';
import {
  avisoDeEspacio as avisoDeEspacioDe,
  bytesEnCola,
  clasificarFallo,
  conIntentoFallido,
  conRechazo,
  conReintento,
  cuentaPorEstado,
  motivoParaNoEncolar,
  siguienteParaSubir,
  sinFoto,
  type FotoEnCola,
} from './cola-de-fotos';

export interface ColaDeFotosCtx {
  /** La cola entera, en orden de captura. Sale del disco: se lee sin señal. */
  fotos: FotoEnCola[];
  pendientes: number;
  /** Las que el servidor rechazó por algo que no cambia al reintentar. Cero es lo normal. */
  rechazadas: number;
  bytesUsados: number;
  /** Aviso cuando la cola se está llenando, todavía con lugar. `null` mientras sobre. */
  aviso: string | null;
  /** `true` mientras se está subiendo alguna. */
  subiendo: boolean;
  /**
   * ¿Hay lugar para otra foto de este tamaño? `null` si sí, el motivo si no.
   *
   * Se consulta ANTES de abrir la cámara. Enterarse de que no hay lugar con la foto ya sacada es
   * perderla igual, solo más tarde.
   */
  motivoParaNoSacar: (bytes?: number) => string | null;
  /** Mete una foto en la cola y la guarda en el disco. Devuelve el motivo si no entró. */
  encolar: (animalId: string, dataUrl: string, bytes: number) => Promise<string | null>;
  /** Intenta drenar la cola ahora. Se llama solo tras cada sync exitoso. */
  drenar: () => Promise<void>;
  /** Devuelve una rechazada a la cola. Acto explícito de la persona. */
  reintentar: (id: string) => Promise<void>;
  /** Borra una foto. **Sin vuelta atrás, y nunca automático.** */
  descartar: (id: string) => Promise<void>;
}

const Ctx = createContext<ColaDeFotosCtx | null>(null);

export const useColaDeFotos = (): ColaDeFotosCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useColaDeFotos fuera de ColaDeFotosProvider');
  return c;
};

/** Tamaño típico de una foto ya achicada: para preguntar por el techo antes de tener la foto. */
const BYTES_ESTIMADOS = 400 * 1024;

export function ColaDeFotosProvider({ children }: { children: React.ReactNode }) {
  const sync = useSync();
  /**
   * Se toman los campos SUELTOS y no el objeto `sync` entero.
   *
   * La identidad de `sync` cambia en cada `bump()` del motor —o sea en cada captura y en cada
   * sync—, así que un `useCallback` que dependiera de él se recrearía constantemente y arrastraría
   * al efecto que drena. En un día de corral eso son cientos de disparos de un bucle de subida.
   * `authFetch` y `almacenDeFotos`, en cambio, son estables.
   */
  const { authFetch, almacenDeFotos: almacen, offlineSim, status, lastSyncAt } = sync;
  const [fotos, setFotos] = useState<FotoEnCola[]>([]);
  const [subiendo, setSubiendo] = useState(false);
  /**
   * La cola también en un ref: el bucle de subida es asíncrono y necesita el valor de AHORA, no el
   * que había cuando se creó la closure. Es el mismo motivo por el que el motor guarda el
   * dispositivo en un ref.
   */
  const fotosRef = useRef<FotoEnCola[]>([]);
  const drenandoRef = useRef(false);

  const aplicar = useCallback((proximas: FotoEnCola[]) => {
    fotosRef.current = proximas;
    setFotos(proximas);
  }, []);

  // Al arrancar, la cola sale del disco. Si la app se cerró con fotos esperando, acá vuelven.
  useEffect(() => {
    let vivo = true;
    almacen
      .loadPhotoQueue()
      .then((guardadas) => {
        if (vivo) aplicar(guardadas);
      })
      .catch(() => {
        /* sin cola legible no hay nada que mostrar; el motor ya avisa de fallos de disco */
      });
    return () => {
      vivo = false;
    };
  }, [almacen, aplicar]);

  const encolar = useCallback<ColaDeFotosCtx['encolar']>(
    async (animalId, dataUrl, bytes) => {
      const motivo = motivoParaNoEncolar(fotosRef.current, bytes);
      if (motivo) return motivo;
      const foto: FotoEnCola = {
        id: Crypto.randomUUID(),
        animalId,
        dataUrl,
        bytes,
        takenAt: new Date().toISOString(),
        estado: 'pendiente',
        intentos: 0,
      };
      // Primero el disco, después la pantalla: si el disco falla, la persona no se queda viendo
      // una foto «guardada» que no sobrevive a cerrar la app.
      await almacen.savePhoto(foto);
      aplicar([...fotosRef.current, foto]);
      return null;
    },
    [almacen, aplicar],
  );

  /**
   * Sube de a una, la más vieja primero, y **se detiene en el primer fallo pasajero**.
   *
   * Lo segundo es deliberado: si una foto no subió porque no hay señal, las que siguen tampoco van
   * a subir, y reintentarlas igual gasta radio y batería en un teléfono que lleva todo el día en
   * el campo. Un rechazo definitivo, en cambio, no detiene nada: esa foto sale del camino con su
   * motivo y la cola sigue drenando — la misma regla que la cuarentena de los changesets.
   */
  const drenar = useCallback(async () => {
    // Nada que hacer: se sale ANTES de tocar el estado, para no provocar un render por gusto.
    if (drenandoRef.current || offlineSim || !siguienteParaSubir(fotosRef.current)) return;
    drenandoRef.current = true;
    setSubiendo(true);
    try {
      for (;;) {
        const foto = siguienteParaSubir(fotosRef.current);
        if (!foto) break;
        let rechazo: { definitivo: boolean; motivo: string; code?: string } | null = null;
        try {
          const r = await authFetch(`/animals/${foto.animalId}/photos`, {
            method: 'POST',
            body: JSON.stringify({ data_url: foto.dataUrl, taken_at: foto.takenAt }),
          });
          if (r.ok) {
            // Subió: sale del disco y de la cola. El servidor deduplica por checksum y por
            // vínculo, así que si esta respuesta se hubiera perdido y la foto se reintentara, no
            // aparecería dos veces en la ficha.
            await almacen.deletePhoto(foto.id);
            aplicar(sinFoto(fotosRef.current, foto.id));
            continue;
          }
          const cuerpo = await r.json().catch(() => null);
          rechazo = clasificarFallo(r.status, cuerpo?.message ?? cuerpo);
        } catch {
          // Ni respuesta: la radio. Pasajero por definición.
          rechazo = clasificarFallo(0);
        }
        if (rechazo.definitivo) {
          const proximas = conRechazo(fotosRef.current, foto.id, rechazo);
          aplicar(proximas);
          const apartada = proximas.find((f) => f.id === foto.id);
          if (apartada) await almacen.savePhoto(apartada);
          continue;
        }
        const proximas = conIntentoFallido(fotosRef.current, foto.id, rechazo.motivo);
        aplicar(proximas);
        const reintentable = proximas.find((f) => f.id === foto.id);
        if (reintentable) await almacen.savePhoto(reintentable);
        break;
      }
    } finally {
      drenandoRef.current = false;
      setSubiendo(false);
    }
  }, [authFetch, offlineSim, almacen, aplicar]);

  /**
   * Se drena después de cada sync exitoso: `lastSyncAt` cambia justo cuando el motor acaba de
   * hablar con el servidor, que es la mejor evidencia de que hay red. Y al apagar la señal
   * simulada, para que el harness pueda ejercer el ciclo completo.
   */
  useEffect(() => {
    if (status !== 'ready' || offlineSim) return;
    drenar();
  }, [status, offlineSim, lastSyncAt, drenar]);

  const reintentar = useCallback<ColaDeFotosCtx['reintentar']>(
    async (id) => {
      const proximas = conReintento(fotosRef.current, id);
      aplicar(proximas);
      const vuelta = proximas.find((f) => f.id === id);
      if (vuelta) await almacen.savePhoto(vuelta);
      await drenar();
    },
    [almacen, aplicar, drenar],
  );

  const descartar = useCallback<ColaDeFotosCtx['descartar']>(
    async (id) => {
      await almacen.deletePhoto(id);
      aplicar(sinFoto(fotosRef.current, id));
    },
    [almacen, aplicar],
  );

  const value = useMemo<ColaDeFotosCtx>(() => {
    const { pendientes, rechazadas } = cuentaPorEstado(fotos);
    return {
      fotos,
      pendientes,
      rechazadas,
      bytesUsados: bytesEnCola(fotos),
      aviso: avisoDeEspacioDe(fotos),
      subiendo,
      motivoParaNoSacar: (bytes = BYTES_ESTIMADOS) => motivoParaNoEncolar(fotos, bytes),
      encolar,
      drenar,
      reintentar,
      descartar,
    };
  }, [fotos, subiendo, encolar, drenar, reintentar, descartar]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

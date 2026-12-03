import { describe, it, expect } from 'vitest';
import { SyncDevice } from './device';
import type { PullResult, PushResult, RejectedChangeset } from './types';

/**
 * B-03 · Cuarentena en el dispositivo (hallazgo O-3).
 *
 * El changeset que el servidor rechaza no se va a aceptar por reenviarlo igual: el motivo es el
 * rol, la tabla o la versión de la app, y ninguno cambia por reintentar. Mientras se quedaba al
 * frente de la cola, la trancaba PARA SIEMPRE — cada 60 segundos el mismo push, el mismo rechazo,
 * y ni la parte sana subía nunca.
 *
 * Las dos mitades que estos tests fijan, y que se contradicen si se las mira de a una:
 *  - **Sale de la cola**, porque si no, nada drena.
 *  - **No se borra**, porque es el trabajo de alguien. Solo sale de cuarentena por decisión
 *    explícita de una persona: reintentarlo o descartarlo.
 */

const sinPull = async (): Promise<PullResult> => ({ changesets: [], cursor: 0 });

/** Transporte que rechaza los `seq` indicados y cuenta cuántas veces lo llamaron. */
function transporteQueRechaza(seqs: number[], code = 'sync.sin_permiso') {
  const enviados: number[][] = [];
  return {
    enviados,
    push: async (changesets: { seq: number }[]): Promise<PushResult> => {
      enviados.push(changesets.map((c) => c.seq));
      const rejected: RejectedChangeset[] = changesets
        .filter((c) => seqs.includes(c.seq))
        .map((c) => ({
          seq: c.seq,
          code,
          title: 'Tu rol no puede sincronizar estos datos',
          detail: 'Escribir «breeding_events» requiere reproduccion.',
        }));
      return {
        accepted: changesets.length - rejected.length,
        deduped: 0,
        rejected,
        conflicts: [],
        serverCursor: 1,
      };
    },
    pull: sinPull,
  };
}

/** Un día de corral: dos pesadas, un servicio reproductivo en el medio, otra pesada. */
function unDiaDeTrabajo(now?: () => number) {
  const d = new SyncDevice('device-Q', now);
  d.addEvent('weighings', 'w1', { animal_id: 'a1', weight_kg: 380 });
  d.commit(); // seq 1
  d.addEvent('weighings', 'w2', { animal_id: 'a1', weight_kg: 412 });
  d.commit(); // seq 2
  d.addEvent('breeding_events', 'b1', { animal_id: 'a1', type: 'service_ai' });
  d.commit(); // seq 3 — el que el servidor va a rechazar
  d.addEvent('weighings', 'w3', { animal_id: 'a1', weight_kg: 455 });
  d.commit(); // seq 4
  return d;
}

describe('SyncDevice · el changeset rechazado se aparta y la cola drena', () => {
  it('sale de la cola, queda en cuarentena con su motivo, y el resto sube', async () => {
    const d = unDiaDeTrabajo(() => Date.parse('2026-12-02T14:30:00.000Z'));
    expect(d.pendingCount).toBe(4);

    const res = await d.sync(transporteQueRechaza([3]));

    expect(res.pushed, 'lo apartado no cuenta como subido').toBe(3);
    expect(d.pendingCount, 'la cola drenó: nada quedó trancándola').toBe(0);
    expect(d.quarantinedCount).toBe(1);

    const apartado = d.quarantinedChangesets[0];
    expect(apartado.changeset.seq).toBe(3);
    expect(apartado.changeset.ops[0].table, 'se conserva el changeset entero, no solo su seq').toBe('breeding_events');
    expect(apartado.code).toBe('sync.sin_permiso');
    expect(apartado.detail).toContain('breeding_events');
    expect(apartado.at).toBe('2026-12-02T14:30:00.000Z');
  });

  /**
   * El corazón del bug: antes el mismo lote volvía a salir cada 60 segundos. Ahora el segundo
   * push no tiene nada que mandar, y ésa es toda la diferencia entre una cola que drena y una que
   * no.
   */
  it('no se reenvía solo: el segundo sync no manda nada', async () => {
    const d = unDiaDeTrabajo();
    const t = transporteQueRechaza([3]);

    await d.sync(t);
    await d.sync(t);

    expect(t.enviados[0]).toEqual([1, 2, 3, 4]);
    expect(t.enviados.length, 'sin cola pendiente no hay segundo push').toBe(1);
    expect(d.quarantinedCount, 'y lo apartado sigue ahí, no se fue solo').toBe(1);
  });

  it('no se descarta sin un acto explícito de la persona', async () => {
    const d = unDiaDeTrabajo();
    const t = transporteQueRechaza([3]);
    await d.sync(t);

    // Capturar más y volver a sincronizar NO lo toca.
    d.addEvent('weighings', 'w4', { animal_id: 'a1', weight_kg: 470 });
    d.commit();
    await d.sync(t);
    expect(d.quarantinedCount).toBe(1);

    expect(d.discardQuarantined(3)).toBe(1);
    expect(d.quarantinedCount).toBe(0);
    // Descartar algo que ya no está no es un error, y no inventa mutaciones.
    expect(d.discardQuarantined(3)).toBe(0);
  });

  /**
   * La salida para cuando la causa se arregló: le devolvieron el rol, o actualizó la app. El
   * servidor no registró el changeset rechazado, así que reenviarlo es un alta normal.
   */
  it('reintentar lo devuelve a la cola, y la cola sigue ordenada por seq', async () => {
    const d = unDiaDeTrabajo();
    const t = transporteQueRechaza([3]);
    await d.sync(t);

    d.addEvent('weighings', 'w5', { animal_id: 'a1', weight_kg: 480 });
    d.commit(); // seq 5

    expect(d.retryQuarantined(3)).toBe(1);
    expect(d.quarantinedCount).toBe(0);
    expect(d.pendingChangesets.map((c) => c.seq), 'el 3 vuelve a su lugar, no al final').toEqual([3, 5]);

    // Y esta vez el servidor lo acepta.
    const libre = transporteQueRechaza([]);
    await d.sync(libre);
    expect(libre.enviados[0]).toEqual([3, 5]);
    expect(d.pendingCount).toBe(0);
    expect(d.quarantinedCount).toBe(0);
  });

  /**
   * Sobrevive a cerrar la app. Si no, lo apartado se descartaría en silencio por la puerta de
   * atrás: sin aviso, sin decisión de nadie, y justo lo que había que conservar.
   */
  it('sobrevive al reinicio con su motivo', async () => {
    const d = unDiaDeTrabajo(() => Date.parse('2026-12-02T14:30:00.000Z'));
    await d.sync(transporteQueRechaza([3]));

    const revivido = SyncDevice.restore(d.serialize());

    expect(revivido.quarantinedCount).toBe(1);
    expect(revivido.quarantinedChangesets[0]).toMatchObject({
      code: 'sync.sin_permiso',
      at: '2026-12-02T14:30:00.000Z',
    });
    expect(revivido.quarantinedChangesets[0].changeset.ops[0].table).toBe('breeding_events');
    expect(revivido.pendingCount).toBe(0);
  });

  /** Un snapshot guardado antes de que la cuarentena existiera no es un snapshot roto. */
  it('restaura un snapshot viejo, sin cuarentena, sin romperse', () => {
    const d = SyncDevice.restore({
      deviceId: 'device-viejo',
      seq: 2,
      csCounter: 2,
      cursor: 7,
      pending: [],
      rows: {},
      events: {},
    });
    expect(d.quarantinedCount).toBe(0);
    expect(d.quarantinedChangesets).toEqual([]);
  });

  /**
   * Un `seq` que no viajó en este push no se puede apartar: no hay changeset que guardar. Si se
   * fabricara uno vacío, la pantalla mostraría una captura que no existe y la persona tendría que
   * decidir sobre la nada.
   */
  it('un seq que no viajó no se inventa', async () => {
    const d = unDiaDeTrabajo();
    await d.sync(transporteQueRechaza([99]));
    expect(d.quarantinedCount).toBe(0);
    expect(d.pendingCount).toBe(0);
  });

  /** Un servidor que no informa rechazos (viejo, o un transporte de prueba) no aparta nada. */
  it('sin lista de rechazados, nada se aparta', async () => {
    const d = unDiaDeTrabajo();
    const sinCampo = {
      push: async (): Promise<PushResult> => ({ accepted: 4, deduped: 0, conflicts: [], serverCursor: 1 }),
      pull: sinPull,
    };
    await d.sync(sinCampo);
    expect(d.quarantinedCount).toBe(0);
    expect(d.pendingCount).toBe(0);
  });

  /** El mismo rechazo dos veces no duplica la cuarentena ni reescribe el motivo original. */
  it('no se aparta dos veces el mismo changeset', async () => {
    const d = unDiaDeTrabajo();
    await d.sync(transporteQueRechaza([3]));
    expect(d.retryQuarantined(3)).toBe(1);
    await d.sync(transporteQueRechaza([3], 'sync.unsupported_op'));
    expect(d.quarantinedCount).toBe(1);
    expect(d.quarantinedChangesets[0].code).toBe('sync.unsupported_op');
  });

  /** Descartar o reintentar TODO de una: la pantalla no lo usa hoy, el motor sí lo permite. */
  it('descartar sin seq descarta todo lo apartado', async () => {
    const d = unDiaDeTrabajo();
    await d.sync(transporteQueRechaza([2, 3]));
    expect(d.quarantinedCount).toBe(2);
    expect(d.discardQuarantined()).toBe(2);
    expect(d.quarantinedCount).toBe(0);
  });
});

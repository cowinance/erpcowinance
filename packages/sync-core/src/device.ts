import { HlcClock } from './hlc';
import { applyPut } from './merge';
import { MemStore } from './store';
import { Changeset, Op, PullResult, PushResult, QuarantinedChangeset } from './types';

export interface SyncTransport {
  push(changesets: Changeset[]): PushResult | Promise<PushResult>;
  pull(afterCursor: number, excludeDevice?: string): PullResult | Promise<PullResult>;
}

/**
 * Mutación observable del dispositivo — permite persistencia incremental
 * (SQLite escribe solo lo que cambió, sin serializar todo el estado).
 */
export type DeviceMutation =
  | { kind: 'row'; table: string; rowId: string; state: { fields: Record<string, unknown>; versions: Record<string, string> } }
  | { kind: 'event'; table: string; eventId: string; row: Record<string, unknown> }
  | { kind: 'queued'; changeset: Changeset; seq: number; csCounter: number }
  | { kind: 'flushed'; seqs: number[] }
  /** El servidor apartó estos changesets: hay que guardarlos fuera de la cola, no borrarlos. */
  | { kind: 'quarantined'; entries: QuarantinedChangeset[] }
  /** Salió de cuarentena por decisión de la persona: descartado (`requeued` vacío) o reencolado. */
  | { kind: 'unquarantined'; seqs: number[]; requeued: Changeset[] }
  | { kind: 'cursor'; cursor: number };

/** Snapshot serializable del dispositivo (persistencia local: AsyncStorage/SQLite). */
export interface SerializedDevice {
  deviceId: string;
  seq: number;
  csCounter: number;
  cursor: number;
  pending: Changeset[];
  /**
   * Lo apartado. Opcional: un snapshot guardado antes de que la cuarentena existiera no lo trae, y
   * eso no es un error — es un dispositivo que todavía no tuvo nada apartado.
   */
  quarantined?: QuarantinedChangeset[];
  rows: Record<string, Record<string, { fields: Record<string, unknown>; versions: Record<string, string> }>>;
  events: Record<string, Record<string, Record<string, unknown>>>;
}

/**
 * Motor de cliente offline (base del futuro cliente móvil).
 * La UI escribe SOLO contra el store local; commit() empaqueta las operaciones
 * en un changeset inmutable y sync() converge con el servidor.
 */
export class SyncDevice {
  readonly store = new MemStore();
  readonly clock: HlcClock;
  /** Observador de mutaciones (persistencia incremental). No se invoca en restore(). */
  listener?: (m: DeviceMutation) => void;
  private staged: Op[] = [];
  private pending: Changeset[] = [];
  private quarantined: QuarantinedChangeset[] = [];
  private seq = 0;
  private csCounter = 0;
  private cursor = 0;
  /** Reloj de pared, inyectable: el momento del rechazo se muestra en pantalla y se prueba. */
  private readonly ahora: () => number;

  constructor(
    public readonly deviceId: string,
    now?: () => number,
  ) {
    this.clock = new HlcClock(deviceId, now);
    this.ahora = now ?? (() => Date.now());
  }

  /** Escritura local de atributos (LWW por campo). */
  setFields(table: string, rowId: string, fields: Record<string, unknown>): void {
    const op: Op = { kind: 'put', table, rowId, fields, hlc: this.clock.tick() };
    this.applyLocal(op);
    this.staged.push(op);
  }

  /** Hecho inmutable (pesaje, tratamiento, evento). */
  addEvent(table: string, rowId: string, row: Record<string, unknown>): void {
    const op: Op = { kind: 'event', table, rowId, row, hlc: this.clock.tick() };
    this.applyLocal(op);
    this.staged.push(op);
  }

  /** Cierra la transacción local en un changeset inmutable. */
  commit(): Changeset | null {
    if (!this.staged.length) return null;
    const cs: Changeset = {
      id: `${this.deviceId}:${++this.csCounter}`,
      deviceId: this.deviceId,
      seq: ++this.seq,
      hlc: this.staged[this.staged.length - 1].hlc,
      schemaVersion: 1,
      ops: this.staged,
    };
    this.staged = [];
    this.pending.push(cs);
    this.listener?.({ kind: 'queued', changeset: cs, seq: this.seq, csCounter: this.csCounter });
    return cs;
  }

  get pendingCount(): number {
    return this.pending.length + (this.staged.length ? 1 : 0);
  }

  /** Cola pendiente de subir (solo lectura — para mostrar el detalle en la UI). */
  get pendingChangesets(): readonly Changeset[] {
    return this.pending;
  }

  /**
   * Lo apartado por el servidor, con su motivo. No cuenta como pendiente: no va a subir por
   * reintentarlo, y sumarlo al contador haría que la pantalla prometiera un drenaje que no llega.
   */
  get quarantinedChangesets(): readonly QuarantinedChangeset[] {
    return this.quarantined;
  }

  get quarantinedCount(): number {
    return this.quarantined.length;
  }

  /** Push de la cola pendiente + pull de lo remoto. Reanudable e idempotente. */
  async sync(transport: SyncTransport): Promise<{ pushed: number; pulled: number }> {
    if (this.staged.length) this.commit();

    let pushed = 0;
    if (this.pending.length) {
      /**
       * Se saca de la cola EXACTAMENTE lo que se envió, nunca la cola entera.
       *
       * El arreglo se serializa al armar la petición, o sea al principio del `await`. Todo lo que
       * se capture durante la ida al servidor entra a `this.pending` después de esa foto — y un
       * `this.pending = []` al volver lo borraba sin haberlo enviado nunca.
       *
       * En el campo eso es exactamente lo que pasa: el peón sigue pesando mientras la radio sube
       * lo anterior. El changeset sobrevivía en SQLite (el evento `flushed` solo borra los `seq`
       * que viajaron), así que reaparecía al reiniciar la app; hasta entonces el contador marcaba
       * cero y la pantalla decía «todo al día». Perder el dato habría sido grave; mentir sobre
       * haberlo subido es peor, porque nadie revisa una cola que el teléfono informa vacía.
       *
       * El `seq` alcanza como identidad: es monotónico y único por dispositivo.
       */
      const enviados = this.pending.slice();
      const flushedSeqs = enviados.map((c) => c.seq);
      const res = await transport.push(enviados);
      pushed = res.accepted + res.deduped;
      const subidos = new Set(flushedSeqs);
      this.pending = this.pending.filter((c) => !subidos.has(c.seq));
      this.listener?.({ kind: 'flushed', seqs: flushedSeqs });
      this.apartar(enviados, res);
    }

    const pull = await transport.pull(this.cursor, this.deviceId);
    for (const { changeset } of pull.changesets) {
      this.clock.receive(changeset.hlc);
      for (const op of changeset.ops) this.applyLocal(op);
    }
    this.cursor = pull.cursor;
    this.listener?.({ kind: 'cursor', cursor: this.cursor });
    return { pushed, pulled: pull.changesets.length };
  }

  /**
   * Mueve a cuarentena lo que el servidor rechazó en este push.
   *
   * Un changeset rechazado no se va a aceptar por mandarlo otra vez: el motivo es el rol, la tabla
   * o la versión de la app, y ninguno cambia por reintentar. Antes se quedaba al frente de la cola
   * y la trancaba PARA SIEMPRE — cada 60 segundos el mismo push, el mismo rechazo, y ni la parte
   * sana subía nunca. Sacarlo de la cola es lo que deja drenar al resto.
   *
   * Lo que NO se hace es borrarlo. Es el trabajo de alguien y queda a la vista con su motivo hasta
   * que una persona decida: reintentarlo (si la causa se arregló) o descartarlo.
   *
   * Tampoco se deshace su efecto local: las operaciones ya se aplicaron al store cuando se
   * capturaron, y no hay historial para revertirlas. Así que el teléfono muestra algo que el
   * servidor no tiene, y eso la pantalla de Sincronización lo dice con palabras.
   */
  private apartar(enviados: readonly Changeset[], res: PushResult): void {
    const rechazados = res.rejected ?? [];
    if (!rechazados.length) return;
    const porSeq = new Map(enviados.map((c) => [c.seq, c]));
    const yaApartados = new Set(this.quarantined.map((q) => q.changeset.seq));
    const entries: QuarantinedChangeset[] = [];
    for (const r of rechazados) {
      const changeset = porSeq.get(r.seq);
      // Un `seq` que no viajó en este push no se inventa: sería fabricar un changeset que no se
      // tiene. Lo mismo si ya estaba apartado — el motivo vigente es el primero que lo sacó.
      if (!changeset || yaApartados.has(r.seq)) continue;
      yaApartados.add(r.seq);
      entries.push({ changeset, code: r.code, title: r.title, detail: r.detail, at: new Date(this.ahora()).toISOString() });
    }
    if (!entries.length) return;
    this.quarantined.push(...entries);
    this.listener?.({ kind: 'quarantined', entries });
  }

  /**
   * Devuelve a la cola lo apartado, para volver a intentarlo. Decisión de la persona.
   *
   * Tiene sentido cuando la causa desapareció: le devolvieron el rol, o actualizó la app. El
   * servidor no registró el changeset rechazado (su transacción hizo rollback entera), así que
   * reenviarlo es un alta normal, no un duplicado.
   *
   * Se reordena por `seq` para que la cola siga saliendo en el orden en que se capturó.
   */
  retryQuarantined(seq?: number): number {
    const { salen, quedan } = this.separarCuarentena(seq);
    if (!salen.length) return 0;
    this.quarantined = quedan;
    const requeued = salen.map((q) => q.changeset);
    this.pending = [...this.pending, ...requeued].sort((a, b) => a.seq - b.seq);
    this.listener?.({ kind: 'unquarantined', seqs: requeued.map((c) => c.seq), requeued });
    return requeued.length;
  }

  /**
   * Descarta lo apartado. **Solo por decisión explícita de la persona**: nada en el motor llama a
   * esto solo, y esa es la regla — la cola local no se descarta en silencio nunca.
   */
  discardQuarantined(seq?: number): number {
    const { salen, quedan } = this.separarCuarentena(seq);
    if (!salen.length) return 0;
    this.quarantined = quedan;
    this.listener?.({ kind: 'unquarantined', seqs: salen.map((q) => q.changeset.seq), requeued: [] });
    return salen.length;
  }

  /** Parte la cuarentena en lo que sale (un `seq`, o todo si no se da) y lo que queda. */
  private separarCuarentena(seq?: number): { salen: QuarantinedChangeset[]; quedan: QuarantinedChangeset[] } {
    if (seq === undefined) return { salen: this.quarantined.slice(), quedan: [] };
    return {
      salen: this.quarantined.filter((q) => q.changeset.seq === seq),
      quedan: this.quarantined.filter((q) => q.changeset.seq !== seq),
    };
  }

  private applyLocal(op: Op): void {
    if (op.kind === 'put') {
      const { state } = applyPut(this.store.getRow(op.table, op.rowId), op);
      this.store.putRow(op.table, op.rowId, state);
      this.listener?.({ kind: 'row', table: op.table, rowId: op.rowId, state });
    } else if (!this.store.hasEvent(op.table, op.rowId)) {
      this.store.addEvent(op.table, op.rowId, op.row);
      this.listener?.({ kind: 'event', table: op.table, eventId: op.rowId, row: op.row });
    }
  }

  /** Hidratación inicial desde snapshot del servidor (suscripción parcial). */
  hydrate(rows: { table: string; rowId: string; state: { fields: Record<string, unknown>; versions: Record<string, string> } }[], cursor: number): void {
    for (const r of rows) {
      this.store.putRow(r.table, r.rowId, r.state);
      this.listener?.({ kind: 'row', table: r.table, rowId: r.rowId, state: r.state });
    }
    this.cursor = cursor;
    this.listener?.({ kind: 'cursor', cursor });
  }

  serialize(): SerializedDevice {
    const rows: SerializedDevice['rows'] = {};
    for (const [table, m] of this.store.rows) {
      rows[table] = {};
      for (const [id, st] of m) rows[table][id] = st;
    }
    const events: SerializedDevice['events'] = {};
    for (const [table, m] of this.store.events) {
      events[table] = {};
      for (const [id, row] of m) events[table][id] = row;
    }
    return {
      deviceId: this.deviceId,
      seq: this.seq,
      csCounter: this.csCounter,
      cursor: this.cursor,
      pending: this.pending,
      quarantined: this.quarantined,
      rows,
      events,
    };
  }

  static restore(data: SerializedDevice, now?: () => number): SyncDevice {
    const d = new SyncDevice(data.deviceId, now);
    d.seq = data.seq;
    d.csCounter = data.csCounter;
    d.cursor = data.cursor;
    d.pending = data.pending ?? [];
    d.quarantined = data.quarantined ?? [];
    for (const [table, m] of Object.entries(data.rows ?? {}))
      for (const [id, st] of Object.entries(m)) d.store.putRow(table, id, st);
    for (const [table, m] of Object.entries(data.events ?? {}))
      for (const [id, row] of Object.entries(m)) d.store.addEvent(table, id, row);
    return d;
  }
}

/**
 * Tipos del protocolo de sincronización — doc Arquitectura §12.2.
 * Dos clases de operación, con semántica de resolución distinta:
 *  - put:   atributos de entidad → last-writer-wins POR CAMPO usando HLC
 *  - event: hechos de dominio inmutables (pesajes, tratamientos) → nunca hay
 *           conflicto, solo merge del historial (dedupe por id)
 */

export interface PutOp {
  kind: 'put';
  table: string;
  rowId: string;
  /** Campos escritos por esta operación; todos versionan con el HLC de la op. */
  fields: Record<string, unknown>;
  hlc: string;
}

export interface EventOp {
  kind: 'event';
  table: string;
  rowId: string;
  row: Record<string, unknown>;
  hlc: string;
}

export type Op = PutOp | EventOp;

/** Paquete inmutable de operaciones locales de un dispositivo (unidad de sync). */
export interface Changeset {
  id: string;
  deviceId: string;
  /** Secuencia monotónica por dispositivo → dedupe exactly-once (device, seq). */
  seq: number;
  hlc: string;
  schemaVersion: number;
  ops: Op[];
}

/**
 * Changeset RECIBIDO por pull (contrato remoto). Derivado de `Changeset` para
 * evitar deriva: la ÚNICA diferencia es que la identidad de origen puede ser nula
 * (un changeset de origen servidor — ADR-0016 — viaja con `deviceId`/`seq` en
 * null). El merge del cliente opera sobre `id`/`hlc`/`ops` + `cursor`, no sobre
 * `deviceId`/`seq`. El `Changeset` de autoría/push permanece estricto (no-null).
 */
export type RemoteChangeset = Omit<Changeset, 'deviceId' | 'seq'> & {
  deviceId: string | null;
  seq: number | null;
};

/** Estado versionado de una fila: valor + HLC del último escritor por campo. */
export interface RowState {
  fields: Record<string, unknown>;
  versions: Record<string, string>;
}

export interface SyncConflict {
  type: 'semantic' | 'duplicate' | 'concurrent_update';
  table: string;
  rowId: string;
  detail: string;
  changesetId: string;
}

/**
 * Changeset que el servidor NO aplicó, con el motivo. Espejo del `RejectedChangesetDto` de la API.
 *
 * El `code` es estable y es con lo que decide la UI; el `title` es para mostrar. `seq` identifica
 * el changeset dentro del dispositivo.
 */
export interface RejectedChangeset {
  seq: number;
  code: string;
  title: string;
  detail?: string;
}

export interface PushResult {
  accepted: number;
  deduped: number;
  /**
   * Lo que el servidor apartó en lugar de aplicar. Opcional a propósito: un servidor viejo —o un
   * transporte de prueba— no lo manda, y la ausencia significa «no apartó nada», no «se perdió».
   */
  rejected?: RejectedChangeset[];
  conflicts: SyncConflict[];
  serverCursor: number;
}

/**
 * Changeset APARTADO en el dispositivo: el servidor lo rechazó con un motivo y no se va a aceptar
 * por reintentarlo igual, así que sale de la cola para que el resto pueda subir.
 *
 * Sigue estando: no se descarta sin un acto explícito de la persona. Es el trabajo de alguien.
 */
export interface QuarantinedChangeset {
  changeset: Changeset;
  code: string;
  title: string;
  detail?: string;
  /** Cuándo lo rechazó el servidor (ISO). */
  at: string;
}

export interface PullResult {
  changesets: { serverSeq: number; changeset: RemoteChangeset }[];
  cursor: number;
}

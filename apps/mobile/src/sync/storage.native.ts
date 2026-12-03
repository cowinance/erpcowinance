/**
 * Adaptador NATIVO (iOS/Android): SQLite con escrituras incrementales.
 * Cada mutación del dispositivo (fila, evento, changeset en cola, cursor)
 * se persiste en el momento — la base local escala a decenas de miles de
 * registros sin serializar snapshots completos.
 */
import * as SQLite from 'expo-sqlite';
import type { Changeset, DeviceMutation, QuarantinedChangeset, SerializedDevice } from '@cowinance/sync-core';
import type { FotoEnCola } from '@/media/cola-de-fotos';
import type { DeviceStorage, PersistedMeta } from './storage.types';
import { crearColaDeEscritura } from './cola-de-escritura';

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS rows (
    table_name TEXT NOT NULL, row_id TEXT NOT NULL,
    fields TEXT NOT NULL, versions TEXT NOT NULL,
    PRIMARY KEY (table_name, row_id)
  );
  CREATE TABLE IF NOT EXISTS events (
    table_name TEXT NOT NULL, event_id TEXT NOT NULL, row TEXT NOT NULL,
    PRIMARY KEY (table_name, event_id)
  );
  CREATE TABLE IF NOT EXISTS pending (seq INTEGER PRIMARY KEY, changeset TEXT NOT NULL);
  -- Apartados por el servidor: salieron de la cola para que el resto drene, pero NO se borran.
  -- Tabla propia y no una columna de la de pendientes a propósito: lo que está acá no se vuelve a
  -- enviar solo, y mezclarlos invitaba a que un SELECT distraído los reenviara para siempre.
  CREATE TABLE IF NOT EXISTS quarantine (
    seq INTEGER PRIMARY KEY, changeset TEXT NOT NULL,
    code TEXT NOT NULL, title TEXT NOT NULL, detail TEXT, at TEXT NOT NULL
  );
  -- Fotos esperando señal (B-04). La imagen va ACÁ, en base64, y no como archivo en el sistema de
  -- archivos: el directorio de cache del que sale la foto de la cámara lo puede vaciar el
  -- sistema operativo cuando le falta espacio, y entonces la fila apuntaría a una foto que ya
  -- no existe.
  -- Una foto de 300 KB son ~400 KB de texto, y el techo de la cola los acota.
  CREATE TABLE IF NOT EXISTS photo_queue (
    id TEXT PRIMARY KEY, animal_id TEXT NOT NULL, data_url TEXT NOT NULL,
    bytes INTEGER NOT NULL, taken_at TEXT NOT NULL, estado TEXT NOT NULL,
    intentos INTEGER NOT NULL, motivo TEXT, code TEXT
  );
`;

export function createStorage(): DeviceStorage {
  let db: SQLite.SQLiteDatabase | null = null;
  // Serializa las mutaciones y CUENTA las que no entran al disco. Ver `cola-de-escritura`.
  const cola = crearColaDeEscritura();
  const enqueue = (fn: () => Promise<unknown>, etiqueta?: string) => cola.encolar(fn, etiqueta);

  const setKv = (k: string, v: string) => db!.runAsync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, v);
  const getKv = async (k: string) => (await db!.getFirstAsync<{ v: string }>('SELECT v FROM kv WHERE k = ?', k))?.v ?? null;

  const write = async (m: DeviceMutation) => {
    if (!db) return;
    switch (m.kind) {
      case 'row':
        await db.runAsync(
          'INSERT OR REPLACE INTO rows (table_name, row_id, fields, versions) VALUES (?, ?, ?, ?)',
          m.table,
          m.rowId,
          JSON.stringify(m.state.fields),
          JSON.stringify(m.state.versions),
        );
        break;
      case 'event':
        await db.runAsync(
          'INSERT OR REPLACE INTO events (table_name, event_id, row) VALUES (?, ?, ?)',
          m.table,
          m.eventId,
          JSON.stringify(m.row),
        );
        break;
      case 'queued':
        await db.runAsync('INSERT OR REPLACE INTO pending (seq, changeset) VALUES (?, ?)', m.changeset.seq, JSON.stringify(m.changeset));
        await setKv('seq', String(m.seq));
        await setKv('cs_counter', String(m.csCounter));
        break;
      case 'flushed':
        if (m.seqs.length)
          await db.runAsync(`DELETE FROM pending WHERE seq IN (${m.seqs.map(() => '?').join(',')})`, ...m.seqs);
        break;
      case 'quarantined':
        for (const q of m.entries) {
          await db.runAsync(
            'INSERT OR REPLACE INTO quarantine (seq, changeset, code, title, detail, at) VALUES (?, ?, ?, ?, ?, ?)',
            q.changeset.seq,
            JSON.stringify(q.changeset),
            q.code,
            q.title,
            q.detail ?? null,
            q.at,
          );
        }
        break;
      case 'unquarantined':
        // Reencolar primero: si la app muere entre las dos escrituras, el changeset aparece en las
        // dos listas (se reenvía, el servidor deduplica por (device, seq)) en vez de en ninguna.
        for (const cs of m.requeued) {
          await db.runAsync('INSERT OR REPLACE INTO pending (seq, changeset) VALUES (?, ?)', cs.seq, JSON.stringify(cs));
        }
        if (m.seqs.length)
          await db.runAsync(`DELETE FROM quarantine WHERE seq IN (${m.seqs.map(() => '?').join(',')})`, ...m.seqs);
        break;
      case 'cursor':
        await setKv('cursor', String(m.cursor));
        break;
    }
  };

  const almacen: DeviceStorage = {
    engine: 'SQLite',
    get fallosDeEscritura() {
      return cola.fallos;
    },
    alFallarEscritura: (aviso) => cola.alFallar(aviso),
    async init() {
      db = await SQLite.openDatabaseAsync('cowinance.db');
      await db.execAsync(SCHEMA);
    },
    async loadMeta() {
      const raw = await getKv('meta');
      return raw ? (JSON.parse(raw) as PersistedMeta) : null;
    },
    async saveMeta(meta) {
      enqueue(() => setKv('meta', JSON.stringify(meta)), 'meta');
      await cola.vaciar();
    },
    async loadDevice() {
      const deviceId = await getKv('device_id');
      if (!deviceId) return null;
      const [rows, events, pending, apartados, seq, csCounter, cursor] = await Promise.all([
        db!.getAllAsync<{ table_name: string; row_id: string; fields: string; versions: string }>('SELECT * FROM rows'),
        db!.getAllAsync<{ table_name: string; event_id: string; row: string }>('SELECT * FROM events'),
        db!.getAllAsync<{ changeset: string }>('SELECT changeset FROM pending ORDER BY seq'),
        db!.getAllAsync<{ changeset: string; code: string; title: string; detail: string | null; at: string }>(
          'SELECT changeset, code, title, detail, at FROM quarantine ORDER BY seq',
        ),
        getKv('seq'),
        getKv('cs_counter'),
        getKv('cursor'),
      ]);
      const serialized: SerializedDevice = {
        deviceId,
        seq: Number(seq ?? 0),
        csCounter: Number(csCounter ?? 0),
        cursor: Number(cursor ?? 0),
        pending: pending.map((p) => JSON.parse(p.changeset) as Changeset),
        // Sobrevive al reinicio igual que la cola: lo apartado es trabajo de alguien esperando una
        // decisión, y perderlo al cerrar la app sería descartarlo en silencio por la puerta de atrás.
        quarantined: apartados.map(
          (q): QuarantinedChangeset => ({
            changeset: JSON.parse(q.changeset) as Changeset,
            code: q.code,
            title: q.title,
            detail: q.detail ?? undefined,
            at: q.at,
          }),
        ),
        rows: {},
        events: {},
      };
      for (const r of rows) {
        (serialized.rows[r.table_name] ??= {})[r.row_id] = { fields: JSON.parse(r.fields), versions: JSON.parse(r.versions) };
      }
      for (const e of events) {
        (serialized.events[e.table_name] ??= {})[e.event_id] = JSON.parse(e.row);
      }
      return serialized;
    },
    /**
     * ORDEN DE CAPTURA, y por eso NO se ordena por `rowid`.
     *
     * Las fotos se guardan con `INSERT OR REPLACE`, que borra y reinserta la fila: el `rowid`
     * cambia en cada actualización de estado, así que ordenar por él pondría la foto que acaba de
     * fallar al final de la cola. Con `taken_at` —ISO, donde el orden alfabético es el
     * cronológico— y el `id` para desempatar, el orden no depende de cuántas veces se intentó.
     */
    async loadPhotoQueue() {
      if (!db) return [];
      const filas = await db.getAllAsync<{
        id: string;
        animal_id: string;
        data_url: string;
        bytes: number;
        taken_at: string;
        estado: string;
        intentos: number;
        motivo: string | null;
        code: string | null;
      }>('SELECT * FROM photo_queue ORDER BY taken_at, id');
      return filas.map(
        (f): FotoEnCola => ({
          id: f.id,
          animalId: f.animal_id,
          dataUrl: f.data_url,
          bytes: f.bytes,
          takenAt: f.taken_at,
          estado: f.estado === 'rechazada' ? 'rechazada' : 'pendiente',
          intentos: f.intentos,
          motivo: f.motivo ?? undefined,
          code: f.code ?? undefined,
        }),
      );
    },
    async savePhoto(foto) {
      if (!db) return;
      // Pasa por la cola de escritura como todo lo demás —así un disco lleno se CUENTA en vez de
      // fallar en silencio— pero se espera el vaciado: quien saca la foto tiene que saber si quedó.
      enqueue(
        () =>
          db!.runAsync(
            'INSERT OR REPLACE INTO photo_queue (id, animal_id, data_url, bytes, taken_at, estado, intentos, motivo, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            foto.id,
            foto.animalId,
            foto.dataUrl,
            foto.bytes,
            foto.takenAt,
            foto.estado,
            foto.intentos,
            foto.motivo ?? null,
            foto.code ?? null,
          ),
        'foto',
      );
      await cola.vaciar();
    },
    async deletePhoto(id) {
      if (!db) return;
      enqueue(() => db!.runAsync('DELETE FROM photo_queue WHERE id = ?', id), 'foto:borrar');
      await cola.vaciar();
    },
    attach(device) {
      enqueue(() => setKv('device_id', device.deviceId), 'device_id');
      // La etiqueta dice QUÉ se estaba guardando: una fila del hato, un hecho capturado, un
      // changeset en cola o el cursor. Cambia por completo la gravedad del fallo.
      device.listener = (m) =>
        enqueue(() => write(m), m.kind === 'row' ? `row:${m.table}` : m.kind === 'event' ? `event:${m.table}` : m.kind);
    },
    async reset() {
      if (!db) return;
      await db.execAsync(
        'DELETE FROM kv; DELETE FROM rows; DELETE FROM events; DELETE FROM pending; DELETE FROM quarantine; DELETE FROM photo_queue;',
      );
      cola.reiniciar();
    },
  };
  return almacen;
}

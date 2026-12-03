import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { DbService } from '../../db/db.service';
import { requestContext } from '../../common/request-context';
import { SyncService } from './sync.service';
import { SyncHandlerRegistry } from './registry/sync-handler.registry';
import { BillingService } from '../billing/billing.service';
import { AnimalSyncHandler } from '../herd/sync/animal-sync.handler';
import { WeighingSyncHandler } from '../herd/sync/weighing-sync.handler';
import { SyncVersionStore } from './registry/sync-version.store';
import { ServerOriginChangesetWriter } from './registry/server-origin-changeset.writer';
import { SyncConflictWriter } from './registry/sync-conflict.writer';

/**
 * B-03 · Un changeset que el servidor rechaza NO tranca la cola (hallazgo O-3).
 *
 * El bug: `/sync/push` rechazaba el lote COMPLETO si una sola operación tocaba una tabla que el
 * rol no puede escribir. El cliente hacía lo correcto —no borrar su cola— y reintentaba el mismo
 * push cada 60 segundos, para siempre, con el mismo resultado. La cola no volvía a drenar nunca,
 * ni la parte sana, y la única salida era `resetLocal`: borrar la base local con todo lo que no
 * había subido.
 *
 * La escena que se prueba acá es la real: al operario le bajan el rol mientras está en el potrero.
 * Ya había cargado un servicio reproductivo y después 40 pesadas. Hoy el servicio se aparta con su
 * motivo y las pesadas suben.
 *
 * Lo que estos tests fijan y no se puede relajar:
 *  1. La unidad de rechazo sigue siendo el CHANGESET, entero o nada.
 *  2. Lo apartado NO queda registrado en `sync_changesets`, así que el mismo `seq` se acepta
 *     cuando la causa desaparece.
 *  3. Un cliente que no declara `supports_quarantine` recibe el rechazo del push completo, como
 *     antes. Si eso se pierde, una app vieja borra en silencio lo que el servidor apartó.
 */
describe('sync — un changeset rechazado no tranca la cola', () => {
  let db: DbService;
  let sync: SyncService;
  let originalCwd: string;
  let tmp: string;
  let tenantId: string;
  let animalId: string;
  let deviceId: string;
  let userId: string;

  const como = <T>(role: string, fn: () => Promise<T>): Promise<T> =>
    requestContext.run({ userId, tenantId, role }, fn);

  const hlc = () => `${new Date().toISOString()}-0000-test`;

  /** Una pesada: `weighings` es evento inmutable y el operario SÍ la puede escribir. */
  const pesada = (seq: number, id: string, kg: number) => {
    const h = hlc();
    return {
      id: randomUUID(),
      deviceId,
      seq,
      hlc: h,
      schemaVersion: 1,
      ops: [
        { kind: 'event' as const, table: 'weighings', rowId: id, row: { animal_id: animalId, weight_kg: kg }, hlc: h },
      ],
    };
  };

  /** Un servicio reproductivo: `breeding_events` exige `reproduccion`, que el operario NO tiene. */
  const servicio = (seq: number, rowId: string = randomUUID()) => {
    const h = hlc();
    return {
      id: randomUUID(),
      deviceId,
      seq,
      hlc: h,
      schemaVersion: 1,
      ops: [
        {
          kind: 'event' as const,
          table: 'breeding_events',
          rowId,
          row: { animal_id: animalId, type: 'service_ai' },
          hlc: h,
        },
      ],
    };
  };

  const existePesada = async (id: string): Promise<boolean> =>
    (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM weighings WHERE id = $1`, [id]))[0].n === 1;

  beforeAll(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'synccuar-'));
    process.chdir(tmp);
    process.env.SEED_DEMO = 'on';
    db = new DbService();
    await db.onModuleInit();
    tenantId = db.tenant;

    const versions = new SyncVersionStore(db);
    const registry = new SyncHandlerRegistry();
    new AnimalSyncHandler(db, versions, new SyncConflictWriter(db), registry).onModuleInit();
    new WeighingSyncHandler(db, registry).onModuleInit();
    // A propósito NO se registran los demás: `tasks` sin handler es el caso de la app vieja que
    // manda una tabla que este servidor no atiende, y hace falta un handler ausente para probarlo.
    void new ServerOriginChangesetWriter(db);
    sync = new SyncService(db, registry, new BillingService(db));

    userId = (await db.query<{ id: string }>(`SELECT id FROM users WHERE email = 'cowinance@gmail.com'`))[0].id;
    animalId = (await db.query<{ id: string }>(`SELECT id FROM animals WHERE tenant_id = $1 LIMIT 1`, [tenantId]))[0].id;
    const dev: any = await como('owner', () => sync.registerDevice({ platform: 'android', device_name: 'cuarentena' }));
    deviceId = dev.id;
  }, 120_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  /**
   * El test que falla sin el arreglo: antes esto lanzaba 403 y las tres pesadas quedaban sin subir.
   */
  it('la escena de O-3: el servicio que el rol no permite se aparta y las pesadas suben', async () => {
    const a = randomUUID();
    const b = randomUUID();
    const c = randomUUID();
    const servicioId = randomUUID();

    const res: any = await como('worker', () =>
      sync.push({
        device_id: deviceId,
        supports_quarantine: true,
        changesets: [pesada(1, a, 380), pesada(2, b, 412), servicio(3, servicioId), pesada(4, c, 455)],
      }),
    );

    expect(res.accepted, 'las tres pesadas tienen que entrar').toBe(3);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0]).toMatchObject({ seq: 3, code: 'sync.sin_permiso' });
    // El motivo dice QUÉ tabla faltó: sin eso, desde el campo no hay forma de saber qué pasó.
    expect(res.rejected[0].detail).toContain('breeding_events');

    expect(await existePesada(a)).toBe(true);
    expect(await existePesada(b)).toBe(true);
    expect(await existePesada(c)).toBe(true);
    // Y el servicio NO se aplicó: apartar no es aplicar a medias. Se pregunta por ESE hecho y no
    // por el total de la tabla — el seed demo trae 48 servicios, y contar el total hacía que el
    // test pasara por el motivo equivocado.
    const servicios = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM breeding_events WHERE id = $1`,
      [servicioId],
    );
    expect(servicios[0].n).toBe(0);
  }, 60_000);

  /**
   * Por qué importa: si el changeset apartado quedara registrado como recibido, el `seq` estaría
   * quemado y el reintento del cliente volvería como `deduped` — la captura se perdería sin que
   * nadie lo note. La transacción hace rollback entera justamente para que esto sea cierto.
   */
  it('lo apartado no queda registrado: el mismo seq se acepta cuando la causa se arregla', async () => {
    const registrado = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM sync_changesets WHERE sync_device_id = $1 AND seq = 3`,
      [deviceId],
    );
    expect(registrado[0].n, 'el changeset rechazado no se registra').toBe(0);

    const reintento = randomUUID();
    const res: any = await como('worker', () =>
      sync.push({ device_id: deviceId, supports_quarantine: true, changesets: [pesada(3, reintento, 500)] }),
    );
    expect(res.accepted, 'el seq 3 estaba libre').toBe(1);
    expect(res.deduped).toBe(0);
    expect(await existePesada(reintento)).toBe(true);
  }, 60_000);

  /**
   * La compatibilidad hacia atrás, que es una garantía de datos y no una cortesía: un cliente que
   * no sabe apartar saca de su cola todo lo que el servidor contestó con 2xx. Si este test deja de
   * pasar, una app vieja en el campo borra en silencio el changeset que el servidor no aplicó.
   */
  it('sin declarar cuarentena, el push entero cae y no se aplica nada', async () => {
    const d = randomUUID();
    await expect(
      como('worker', () => sync.push({ device_id: deviceId, changesets: [pesada(10, d, 390), servicio(11)] })),
    ).rejects.toMatchObject({ response: { code: 'sync.sin_permiso' } });
    expect(await existePesada(d), 'sin cuarentena no entra ni la parte sana').toBe(false);
  }, 60_000);

  /**
   * Una tabla del protocolo sin handler registrado: es la app vieja que manda algo que este
   * servidor ya no atiende. Antes también tumbaba el push entero.
   */
  it('una tabla sin handler se aparta, no tumba el push', async () => {
    const h = hlc();
    const res: any = await como('owner', () =>
      sync.push({
        device_id: deviceId,
        supports_quarantine: true,
        changesets: [
          {
            id: randomUUID(),
            deviceId,
            seq: 20,
            hlc: h,
            schemaVersion: 1,
            ops: [{ kind: 'put' as const, table: 'animals', rowId: animalId, fields: { name: 'Con handler' }, hlc: h }],
          },
          {
            id: randomUUID(),
            deviceId,
            seq: 21,
            hlc: h,
            schemaVersion: 1,
            ops: [
              { kind: 'put' as const, table: 'tasks', rowId: randomUUID(), fields: { title: 'sin handler' }, hlc: h },
            ],
          },
        ],
      }),
    );
    expect(res.accepted).toBe(1);
    expect(res.rejected).toMatchObject([{ seq: 21, code: 'sync.unsupported_op' }]);
    const animal = await db.query<{ name: string }>(`SELECT name FROM animals WHERE id = $1`, [animalId]);
    expect(animal[0].name).toBe('Con handler');
  }, 60_000);

  /**
   * El rechazo que NO se puede ver antes de aplicar: el handler de `weighings` solo acepta eventos,
   * y un `put` sobre esa tabla pasa la clasificación estática (tabla conocida, rol con permiso,
   * handler presente) y revienta recién adentro de la transacción.
   *
   * Es el caso que obliga a atrapar el rechazo deliberado del handler además de clasificar: sin
   * eso, un `put` mal armado por una app vieja trancaba la cola igual que el 403 de permisos.
   */
  it('un rechazo del handler al aplicar también se aparta', async () => {
    const e = randomUUID();
    const h = hlc();
    const res: any = await como('worker', () =>
      sync.push({
        device_id: deviceId,
        supports_quarantine: true,
        changesets: [
          pesada(30, e, 401),
          {
            id: randomUUID(),
            deviceId,
            seq: 31,
            hlc: h,
            schemaVersion: 1,
            ops: [
              { kind: 'put' as const, table: 'weighings', rowId: randomUUID(), fields: { weight_kg: 1 }, hlc: h },
            ],
          },
        ],
      }),
    );
    expect(res.accepted).toBe(1);
    expect(res.rejected).toMatchObject([{ seq: 31, code: 'sync.unsupported_op' }]);
    expect(await existePesada(e)).toBe(true);
  }, 60_000);
});

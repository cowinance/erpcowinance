import { BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { Changeset, Op } from '@cowinance/sync-core';
import { DbService } from '../../db/db.service';
import { requestContext } from '../../common/request-context';
import { SyncHandlerRegistry } from './registry/sync-handler.registry';
import { BillingService } from '../billing/billing.service';
import { actorPuede } from '../../common/permissions/actor-puede';
import { capacidadesDe } from '../../common/permissions/matrix';
import { CAPACIDAD_DE_ESCRITURA, CAPACIDAD_DE_LECTURA, SIN_FILTRAR_AL_ENVIAR, type SyncTable } from './contracts/sync-table';

/**
 * Resultado remoto de una fila de pull (contrato con el cliente). Un changeset de
 * origen servidor (ADR-0016) viaja con `device_id` y `seq` nulos; el resto de los
 * campos no cambian. El merge del cliente opera sobre `ops`/`hlc`/`id` + `cursor`,
 * no sobre `device_id`/`seq`.
 */
export interface PulledChangesetDto {
  server_seq: number;
  device_id: string | null;
  seq: number | null;
  hlc: string;
  id: string;
  schema_version: number;
  ops: Op[];
}

/**
 * Changeset que el servidor NO aplicó, con el motivo (contrato con el cliente).
 *
 * `seq` alcanza como identidad: es monotónico y único por dispositivo, y es con eso que el cliente
 * lo saca de su cola y lo pone en cuarentena. El `code` es ESTABLE — la pantalla de Sincronización
 * decide con el código que llega, no parseando el texto.
 */
export interface RejectedChangesetDto {
  seq: number;
  code: string;
  title: string;
  detail?: string;
}

/** Fila cruda de sync_changesets tal como la lee el pull. */
interface SyncChangesetRow {
  server_seq: number | string;
  sync_device_id: string | null;
  seq: number | string | null;
  hlc: string;
  operations: { client_id: string; schema_version?: number; ops?: Op[] };
}

/**
 * Servidor de sincronización v0 sobre Postgres — orquestación del protocolo
 * de sync (registro de dispositivos, push/pull, bootstrap, panel de flota,
 * resolución de conflictos). **No contiene reglas de dominio** (F6): cada
 * operación de un changeset se despacha al `SyncHandler` de su tabla, que
 * vive en el módulo dueño del bounded context (ADR-0008). La semántica de
 * merge (LWW por campo vía HLC) la aporta @cowinance/sync-core; la réplica
 * canónica son las tablas de dominio y las versiones por campo viven en
 * sync_row_state.
 */
@Injectable()
export class SyncService {
  constructor(
    private readonly db: DbService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly billing: BillingService,
  ) {}

  async registerDevice(body: { platform: string; device_name?: string; app_version?: string }) {
    if (!['ios', 'android', 'web'].includes(body?.platform))
      throw new BadRequestException({ code: 'sync.invalid_platform', title: 'platform debe ser ios|android|web' });
    await this.billing.assertWithinLimit('devices'); // B-2: límite de dispositivos del plan
    return this.db.one(
      `INSERT INTO sync_devices (tenant_id, user_id, platform, device_name, app_version)
       VALUES ($1,$2,$3,$4,$5) RETURNING id, platform, device_name, app_version, sync_cursor, status, created_at`,
      [this.db.tenant, this.db.user, body.platform, body.device_name ?? null, body.app_version ?? null],
    );
  }

  /**
   * Registra el push token de un device del usuario (P7-2.a). Idempotente; aislado por
   * tenant + usuario (no toca el device de otro). Un token pertenece a UN device: al
   * registrarlo se limpia de otras filas del mismo usuario (una reinstalación lo mueve). El
   * transporte push (fase posterior) lee `sync_devices.push_token` de los devices activos.
   */
  async setPushToken(deviceId: string, pushToken: string) {
    const t = this.db.tenant;
    if (!pushToken || typeof pushToken !== 'string')
      throw new BadRequestException({ code: 'sync.missing_push_token', title: 'push_token es obligatorio' });
    const device = await this.db.one<{ id: string }>(
      `SELECT id FROM sync_devices WHERE id = $1 AND tenant_id = $2 AND user_id = $3 AND deleted_at IS NULL`,
      [deviceId, t, this.db.user],
    );
    if (!device) throw new NotFoundException({ code: 'sync.device_not_found', title: 'Dispositivo no encontrado' });
    // Un token, un device: lo despega de cualquier otra fila del usuario antes de asignarlo.
    await this.db.query(
      `UPDATE sync_devices SET push_token = NULL, updated_at = now()
       WHERE tenant_id = $1 AND user_id = $2 AND push_token = $3 AND id <> $4`,
      [t, this.db.user, pushToken, deviceId],
    );
    await this.db.query(`UPDATE sync_devices SET push_token = $1, updated_at = now() WHERE id = $2 AND tenant_id = $3`, [pushToken, deviceId, t]);
    return { id: deviceId, push_token_registered: true };
  }

  /**
   * Recibe la cola de un dispositivo. Lo que no se puede aplicar se APARTA con su motivo; el resto
   * sube.
   *
   * Antes, un solo changeset inaceptable tumbaba el push COMPLETO. El cliente hacía lo correcto
   * —no borrar su cola— y reintentaba el mismo lote cada 60 segundos para siempre: la cola no
   * volvía a drenar nunca, ni la parte sana. La escena real (hallazgo O-3): al operario le bajan
   * el rol mientras está en el potrero, ya había cargado un servicio reproductivo y después 40
   * pesadas, y al volver la señal el 403 se llevaba también las 40 pesadas que sí podía cargar.
   * La única salida era `resetLocal`, que borra la base local entera, incluido lo que no se subió.
   *
   * Lo que NO cambió: la unidad es el changeset, entero o nada. Aceptar parte de uno dejaría al
   * dispositivo creyendo que subió todo, y eso es peor que no subir.
   */
  async push(body: { device_id: string; changesets: Changeset[]; supports_quarantine?: boolean }) {
    const device = await this.assertDevice(body?.device_id);
    if (!Array.isArray(body.changesets) || !body.changesets.length)
      throw new BadRequestException({ code: 'sync.empty_push', title: 'changesets vacío' });

    const { aplicables, rechazados } = this.clasificarChangesets(body.changesets);

    /**
     * Un cliente que NO declara cuarentena recibe el rechazo del push completo, igual que antes.
     *
     * No es cortesía con las versiones viejas: es la diferencia entre avisar y perder datos. El
     * cliente saca de su cola lo que el servidor contestó con 2xx, así que un 200 con la lista de
     * rechazados le haría borrar en silencio justo el changeset que hay que conservar. Mientras el
     * APK se reparta a mano no hay forma de saber qué versión hay en el campo, así que la
     * compatibilidad la DECLARA el cliente; el servidor no la supone.
     */
    if (rechazados.length && !body.supports_quarantine) throw this.excepcionDeRechazo(rechazados[0]);

    let accepted = 0;
    let deduped = 0;
    const conflicts: { type: string; entity_id: string; detail: string }[] = [];

    for (const cs of [...aplicables].sort((a, b) => a.seq - b.seq)) {
      const result = await this.aplicarChangeset(device.id, cs).catch((e) => {
        /**
         * Rechazo deliberado de un handler (400/403 con código), no un fallo de infraestructura.
         *
         * Hace falta además de la clasificación estática porque hay motivos que solo aparecen al
         * aplicar: un handler que no acepta ese `kind` de operación sobre su tabla, o una
         * validación de dominio. Antes cualquiera de los dos tumbaba el push entero y trancaba la
         * cola igual que el 403 de permisos.
         */
        const motivo = this.rechazoDe(e);
        if (!motivo || !body.supports_quarantine) throw e;
        rechazados.push({ seq: cs.seq, ...motivo });
        return null;
      });
      if (result === null) continue; // apartado: la transacción no dejó nada aplicado

      if (result.deduped) {
        deduped++; // reintento del cliente → exactly-once
      } else {
        accepted++;
        conflicts.push(...result.conflicts);
      }
    }

    await this.db.query(`UPDATE sync_devices SET last_sync_at = now(), updated_at = now() WHERE id = $1`, [device.id]);
    const cursor = await this.globalCursor();
    return { accepted, deduped, rejected: rechazados, conflicts, server_cursor: cursor };
  }

  /**
   * Registra y aplica UN changeset: entero o nada.
   *
   * `db.tx()` serializa la conexión y hace rollback si algo lanza, así que un changeset que falla
   * no deja mitades — ni su propia fila en `sync_changesets`. Eso es lo que hace segura la
   * cuarentena: lo apartado NO queda registrado como recibido, de modo que el mismo changeset se
   * acepta sin más si el cliente lo reintenta cuando la causa desaparece (le devolvieron el rol,
   * actualizó la app).
   */
  private aplicarChangeset(deviceId: string, cs: Changeset) {
    return this.db.tx(async (q) => {
      const inserted = await q.one<{ id: string }>(
        `INSERT INTO sync_changesets (tenant_id, sync_device_id, seq, hlc, operations, status, received_at, applied_at)
         VALUES ($1,$2,$3,$4,$5,'applied',now(),now())
         ON CONFLICT (sync_device_id, seq) DO NOTHING RETURNING id`,
        [this.db.tenant, deviceId, cs.seq, cs.hlc, JSON.stringify({ client_id: cs.id, schema_version: cs.schemaVersion, ops: cs.ops })],
      );
      const sinConflictos: { type: string; entity_id: string; detail: string }[] = [];
      if (!inserted) return { deduped: true as const, conflicts: sinConflictos };

      const csConflicts: { type: string; entity_id: string; detail: string }[] = [];
      for (const op of cs.ops ?? []) {
        // Cada tabla la aplica el SyncHandler de su módulo dueño (ADR-0008);
        // sync.service solo orquesta. Sin handler registrado → op no soportada.
        const handler = this.handlers.get(op.table);
        if (!handler) {
          throw new BadRequestException({
            code: 'sync.unsupported_op',
            title: `Operación no soportada en v0: ${op.kind} sobre ${(op as any).table}`,
          });
        }
        csConflicts.push(...(await handler.apply(q, op, inserted.id)));
      }
      return { deduped: false as const, conflicts: csConflicts };
    });
  }

  /** ¿El actor puede RECIBIR filas de esta tabla? Lo no declarado se filtra: la omisión deniega. */
  private puedeRecibir(table: string): boolean {
    if (SIN_FILTRAR_AL_ENVIAR.includes(table)) return true;
    const cap = CAPACIDAD_DE_LECTURA[table];
    return !!cap && actorPuede(cap, 'read');
  }

  /**
   * Saca de cada changeset las operaciones de tablas que el rol no puede leer, y descarta los que
   * quedan vacíos.
   *
   * **El cursor NO se toca.** Se filtra DESPUÉS de traer las filas y después de calcular
   * `nextCursor` sobre las crudas: el cliente recibe menos changesets pero su cursor sigue
   * avanzando igual, así que nunca queda un hueco ni un reintento infinito. Es la parte que había
   * que cuidar — filtrar antes del `LIMIT` habría hecho que un lote entero de operaciones ajenas
   * devolviera cero filas y el cliente se quedara pidiendo el mismo cursor para siempre.
   */
  private filtrarChangesets(rows: SyncChangesetRow[]): SyncChangesetRow[] {
    const salida: SyncChangesetRow[] = [];
    for (const r of rows) {
      const ops = ((r.operations as { ops?: Op[] })?.ops ?? []).filter((o) => this.puedeRecibir(o.table));
      if (!ops.length) continue; // nada que aplicar para este rol
      salida.push({ ...r, operations: { ...(r.operations as object), ops } } as SyncChangesetRow);
    }
    return salida;
  }

  /**
   * Separa el push en lo que se puede aplicar y lo que no, sin tocar la base.
   *
   * **Por qué la autorización vive acá y no alcanza con el interceptor.** El interceptor autoriza
   * rutas, y `/sync/push` es UNA ruta bajo la capacidad `sincronizacion`, que todos los roles
   * tienen porque sin ella el móvil no funciona. Adentro viajan escrituras a trece tablas
   * distintas. Sin este chequeo el canal esquivaba la matriz entera: un veterinario recibía 403 en
   * `PUT /animals/:id` y el MISMO cambio entraba por sync sin que nada lo mirara — verificado
   * antes de arreglarlo, el animal quedaba renombrado.
   *
   * **La unidad de rechazo es el CHANGESET, nunca la operación.** Un changeset con una sola
   * operación inaceptable se aparta completo: aceptar parte de él dejaría al dispositivo creyendo
   * que subió todo. Lo que cambió respecto de la versión anterior no es la política, es el
   * alcance — antes el rechazo se llevaba el push entero y con él la parte que sí se podía
   * aplicar.
   *
   * Todo lo que se mira acá es estático —la tabla, la capacidad del rol, la existencia del
   * handler—, así que se decide ANTES de abrir una transacción.
   */
  private clasificarChangesets(changesets: Changeset[]): { aplicables: Changeset[]; rechazados: RejectedChangesetDto[] } {
    const aplicables: Changeset[] = [];
    const rechazados: RejectedChangesetDto[] = [];
    for (const cs of changesets) {
      const motivo = this.motivoDeRechazo(cs);
      if (motivo) rechazados.push({ seq: cs.seq, ...motivo });
      else aplicables.push(cs);
    }
    return { aplicables, rechazados };
  }

  /**
   * Por qué este changeset no se puede aplicar, o `null` si se puede.
   *
   * El mensaje dice QUÉ tabla faltó y el código es estable. Un 403 mudo en el canal de sync es de
   * las cosas más difíciles de diagnosticar que existen: el trabajo del día ya está cargado en el
   * teléfono y la persona necesita saber qué parte quedó afuera.
   */
  private motivoDeRechazo(cs: Changeset): Omit<RejectedChangesetDto, 'seq'> | null {
    for (const op of cs.ops ?? []) {
      const cap = CAPACIDAD_DE_ESCRITURA[op.table as SyncTable];
      if (!cap)
        return {
          code: 'sync.tabla_desconocida',
          title: `La tabla «${op.table}» no participa del protocolo de sincronización`,
        };
      if (!actorPuede(cap, 'write'))
        return {
          code: 'sync.sin_permiso',
          title: 'Tu rol no puede sincronizar estos datos',
          detail: `Escribir «${op.table}» requiere ${cap}.`,
        };
      // Una tabla declarada en la matriz pero sin handler registrado no la aplica nadie (ADR-0008).
      // Se detecta con el resto de lo estático para que sea un changeset apartado y no un push
      // caído: es el caso de una app vieja que emite una tabla que el servidor ya no atiende.
      if (!this.handlers.get(op.table))
        return {
          code: 'sync.unsupported_op',
          title: `Operación no soportada en v0: ${op.kind} sobre ${op.table}`,
        };
    }
    return null;
  }

  /**
   * El rechazo deliberado que trae una excepción, o `null` si no lo es.
   *
   * Solo 400 y 403 CON código: son las respuestas que el servidor elige dar porque el changeset no
   * es aplicable, y volver a mandarlo igual daría el mismo resultado. Un 500, un timeout o una
   * base caída no entran — ésos se propagan para que el cliente reintente, porque apartar un
   * changeset sano por un problema del servidor sería pedirle a la persona que descarte trabajo
   * bueno.
   */
  private rechazoDe(e: unknown): Omit<RejectedChangesetDto, 'seq'> | null {
    if (!(e instanceof HttpException)) return null;
    const status = e.getStatus();
    if (status !== 400 && status !== 403) return null;
    const cuerpo = e.getResponse() as { code?: string; title?: string; detail?: string } | string;
    if (typeof cuerpo === 'string' || !cuerpo?.code) return null;
    return { code: cuerpo.code, title: cuerpo.title ?? e.message, ...(cuerpo.detail ? { detail: cuerpo.detail } : {}) };
  }

  /** El rechazo como excepción HTTP, para el cliente que todavía no sabe apartar changesets. */
  private excepcionDeRechazo(r: RejectedChangesetDto): HttpException {
    const cuerpo = { code: r.code, title: r.title, ...(r.detail ? { detail: r.detail } : {}) };
    return r.code === 'sync.sin_permiso' ? new ForbiddenException(cuerpo) : new BadRequestException(cuerpo);
  }

  async pull(deviceId: string, cursor: number, limit = 500): Promise<{ changesets: PulledChangesetDto[]; cursor: number }> {
    const device = await this.assertDevice(deviceId);
    // IS DISTINCT FROM (no !=): un changeset de origen servidor tiene
    // sync_device_id NULL y debe entregarse a TODOS los dispositivos; `!=` lo
    // excluiría (NULL != x → NULL, no true). Para filas de dispositivo el
    // comportamiento es idéntico a `!=` (ADR-0016).
    const rows = await this.db.query<SyncChangesetRow>(
      `SELECT server_seq, sync_device_id, seq, hlc, operations
       FROM sync_changesets
       WHERE tenant_id = $1 AND server_seq > $2 AND sync_device_id IS DISTINCT FROM $3 AND deleted_at IS NULL
       ORDER BY server_seq LIMIT $4`,
      [this.db.tenant, cursor, device.id, limit],
    );
    const nextCursor = rows.length === limit ? Number(rows[rows.length - 1].server_seq) : await this.globalCursor();
    await this.db.query(
      `UPDATE sync_devices SET sync_cursor = $2, last_sync_at = now(), updated_at = now() WHERE id = $1`,
      [device.id, nextCursor],
    );
    return {
      changesets: this.filtrarChangesets(rows).map((r) => ({
        server_seq: Number(r.server_seq),
        device_id: r.sync_device_id,
        seq: r.seq == null ? null : Number(r.seq),
        hlc: r.hlc,
        id: r.operations?.client_id,
        schema_version: r.operations?.schema_version ?? 1,
        ops: r.operations?.ops ?? [],
      })),
      cursor: nextCursor,
    };
  }

  /**
   * Snapshot inicial (suscripción parcial v0): hidrata la base local del
   * dispositivo con el estado actual + versiones HLC por campo. Después de
   * esto, el dispositivo solo intercambia changesets incrementales.
   */
  async bootstrap(deviceId: string) {
    await this.assertDevice(deviceId);
    const cursor = await this.globalCursor();
    const rows = await this.db.query<any>(
      `SELECT a.id, a.name, a.status, a.sex, a.birth_date, a.notes,
              c.code AS category_code, c.name AS category,
              a.current_lot_id, a.current_paddock_id, l.name AS lot_name,
              ai.value AS visual_tag,
              w.weight_kg::float AS last_weight_kg, w.weighed_at AS last_weighed_at,
              wd.meat_until::text AS meat_withdrawal_until, wd.milk_until::text AS milk_withdrawal_until,
              COALESCE(oc.n, 0) AS open_cases, oc.severity AS case_severity,
              rs.versions
       FROM animals a
       LEFT JOIN animal_categories c ON c.id = a.category_id
       LEFT JOIN lots l ON l.id = a.current_lot_id
       LEFT JOIN LATERAL (
         SELECT value FROM animal_identifiers x WHERE x.animal_id = a.id AND x.type='visual' AND x.deleted_at IS NULL
         ORDER BY x.created_at DESC LIMIT 1) ai ON true
       LEFT JOIN LATERAL (
         SELECT weight_kg, weighed_at FROM weighings w WHERE w.animal_id = a.id AND w.deleted_at IS NULL
         ORDER BY weighed_at DESC LIMIT 1) w ON true
       -- Retiros VIGENTES y casos clínicos abiertos: sin esto la tarjeta del móvil no puede avisar
       -- que el animal no va a faena ni que está enfermo. Es la diferencia entre la manga de la web
       -- y la del campo, que es justamente donde la decisión se toma.
       LEFT JOIN LATERAL (
         SELECT max(t.meat_withdrawal_until) AS meat_until, max(t.milk_withdrawal_until) AS milk_until
         FROM treatments t
         WHERE t.animal_id = a.id AND t.deleted_at IS NULL
           AND (t.meat_withdrawal_until >= CURRENT_DATE OR t.milk_withdrawal_until >= now())) wd ON true
       -- «Caso abierto» son TRES estados, no uno: abierto, en tratamiento y en observación. Misma
       -- definición que herd.lookup (la manga de la web); si acá contara solo 'open', el mismo
       -- animal mostraría alerta en la web y no en el móvil.
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS n, max(cc.severity) AS severity
         FROM clinical_cases cc
         WHERE cc.animal_id = a.id AND cc.deleted_at IS NULL
           AND cc.status IN ('open','in_treatment','observation')) oc ON true
       LEFT JOIN sync_row_state rs ON rs.tenant_id = a.tenant_id AND rs.table_name = 'animals' AND rs.row_id = a.id
       WHERE a.tenant_id = $1 AND a.deleted_at IS NULL AND a.status = 'active'`,
      [this.db.tenant],
    );
    // La ZONA de la finca viaja con el bootstrap, que es el momento en que el teléfono adopta esta
    // finca: queda persistida y por lo tanto disponible OFFLINE, que es cuando el móvil tiene que
    // servir. Sin ella el teléfono fechaba con su propia zona, y el día de trabajo pertenece a la
    // finca — un veterinario que carga desde otro país anota en el día de la finca, no en el suyo.
    //
    // Sale de `organizations` y no de `farms` porque ahí es donde vive (se deriva del país al
    // registrar). Es la MISMA columna que ya leen la web y el servidor: una sola fuente.
    const farm = await this.db.one<any>(
      `SELECT f.id, f.name, o.timezone
         FROM farms f
         JOIN organizations o ON o.id = f.tenant_id
        WHERE f.id = $1`,
      [await this.db.defaultFarm()],
    );

    const products = await this.db.query<any>(
      `SELECT id, name, type, withdrawal_meat_days, withdrawal_milk_hours, default_dose
       FROM products_veterinary WHERE tenant_id = $1 AND deleted_at IS NULL`,
      [this.db.tenant],
    );
    const pregnancies = await this.db.query<any>(
      `SELECT p.id, p.animal_id, p.diagnosis_date, p.method, p.expected_due_date, p.status, rs.versions
       FROM pregnancies p
       LEFT JOIN sync_row_state rs ON rs.tenant_id = p.tenant_id AND rs.table_name = 'pregnancies' AND rs.row_id = p.id
       WHERE p.tenant_id = $1 AND p.status = 'open' AND p.deleted_at IS NULL`,
      [this.db.tenant],
    );
    // Catálogo de lotes (P3 M-3.1): destino de movimientos offline en el móvil. Solo
    // transporte — el potrero deriva del lote; sin reglas de dominio aquí.
    const lots = await this.db.query<any>(
      `SELECT l.id, l.name, l.current_paddock_id, p.name AS paddock_name
       FROM lots l
       LEFT JOIN paddocks p ON p.id = l.current_paddock_id
       WHERE l.tenant_id = $1 AND l.deleted_at IS NULL AND l.is_active
       ORDER BY l.name`,
      [this.db.tenant],
    );
    // Tareas pendientes (P6-1.b): entidad mutable sincronizada (put/LWW). Incluye las de
    // Sanidad → permite completarlas offline. El potrero/regla no aplican; solo transporte.
    const tasks = await this.db.query<any>(
      `SELECT tk.id, tk.title, tk.description, tk.type, tk.status, tk.due_date, tk.priority, tk.related_type, tk.related_id, tk.completed_at, rs.versions
       FROM tasks tk
       LEFT JOIN sync_row_state rs ON rs.tenant_id = tk.tenant_id AND rs.table_name = 'tasks' AND rs.row_id = tk.id
       WHERE tk.tenant_id = $1 AND tk.status = 'pending' AND tk.deleted_at IS NULL`,
      [this.db.tenant],
    );

    const bootstrapRows = [
      ...rows.map((r) => ({
        table: 'animals',
        rowId: r.id,
        state: {
          fields: {
            visual_tag: r.visual_tag,
            name: r.name,
            status: r.status,
            sex: r.sex,
            birth_date: r.birth_date,
            notes: r.notes,
            category: r.category,
            category_code: r.category_code,
            current_lot_id: r.current_lot_id,
            current_paddock_id: r.current_paddock_id,
            lot_name: r.lot_name,
            last_weight_kg: r.last_weight_kg,
            last_weighed_at: r.last_weighed_at,
            // Derivados de solo lectura para la tarjeta de manga. El dispositivo NUNCA los pone en
            // un put: los recalcula el servidor y el móvil los combina con lo que capturó offline.
            meat_withdrawal_until: r.meat_withdrawal_until,
            milk_withdrawal_until: r.milk_withdrawal_until,
            open_cases: r.open_cases,
            case_severity: r.case_severity,
          },
          versions: r.versions ?? {},
        },
      })),
      ...pregnancies.map((p) => ({
        table: 'pregnancies',
        rowId: p.id,
        state: {
          fields: {
            animal_id: p.animal_id,
            status: p.status,
            diagnosis_date: p.diagnosis_date,
            method: p.method,
            expected_due_date: p.expected_due_date,
          },
          versions: p.versions ?? {},
        },
      })),
      // Catálogo (solo lectura en el cliente)
      ...products.map((p) => ({
        table: 'products_veterinary',
        rowId: p.id,
        state: {
          fields: {
            name: p.name,
            type: p.type,
            withdrawal_meat_days: p.withdrawal_meat_days,
            withdrawal_milk_hours: p.withdrawal_milk_hours,
            default_dose: p.default_dose,
          },
          versions: {},
        },
      })),
      ...lots.map((l) => ({
        table: 'lots',
        rowId: l.id,
        state: {
          fields: {
            name: l.name,
            current_paddock_id: l.current_paddock_id,
            paddock_name: l.paddock_name,
          },
          versions: {},
        },
      })),
      ...tasks.map((tk) => ({
        table: 'tasks',
        rowId: tk.id,
        state: {
          fields: {
            title: tk.title,
            description: tk.description,
            type: tk.type,
            status: tk.status,
            due_date: tk.due_date,
            priority: tk.priority,
            related_type: tk.related_type,
            related_id: tk.related_id,
            completed_at: tk.completed_at,
          },
          versions: tk.versions ?? {},
        },
      })),
    ];

    /**
     * El bootstrap manda CINCO tablas en una sola ruta, y el interceptor solo autorizó la ruta. Sin
     * este filtro, un contador —a quien `GET /animals` le devuelve 403— recibía acá los 65 animales
     * de la finca, más lotes, tareas y el catálogo veterinario.
     *
     * Se filtra al final y no en cada consulta a propósito: las cinco arman `bootstrapRows` con la
     * misma forma `{table, rowId, state}`, así que un único punto de corte no puede olvidarse de
     * una — y la próxima tabla que alguien sume queda filtrada por defecto, porque lo que no está
     * declarado en `CAPACIDAD_DE_LECTURA` no se envía.
     */
    /**
     * Las capacidades viajan con el bootstrap por el MISMO motivo que la zona horaria de la finca:
     * el teléfono tiene que poder decidir qué ofrecer parado en el potrero, sin señal. Sin esto la
     * app muestra los doce botones de captura a todo el mundo, y un operario que registra un
     * servicio reproductivo se entera del 403 recién al sincronizar — con el trabajo del día hecho.
     *
     * Va la matriz RESUELTA, no el nombre del rol: traducir rol → permisos en el cliente sería una
     * segunda copia de `matrix.ts`, y las dos copias se separan.
     */
    const capabilities = capacidadesDe(this.db.role ?? '');

    return { cursor, farm, capabilities, rows: bootstrapRows.filter((r) => this.puedeRecibir(r.table)) };
  }

  /** Panel de flota (doc Catálogo A4). */
  async state() {
    const [devices, cursor, openConflicts] = await Promise.all([
      this.db.query(
        `SELECT d.id, d.platform, d.device_name, d.app_version, d.last_sync_at, d.sync_cursor::int, d.status,
                (SELECT count(*)::int FROM sync_changesets c WHERE c.sync_device_id = d.id) AS changesets_pushed
         FROM sync_devices d WHERE d.tenant_id = $1 AND d.deleted_at IS NULL
         -- Los activos primero: es la lista desde la que se da de baja, y un revocado ya no ocupa
         -- lugar del plan. Se siguen mostrando para que se vea qué pasó con un teléfono viejo.
         ORDER BY (d.status = 'active') DESC, d.created_at`,
        [this.db.tenant],
      ),
      this.globalCursor(),
      this.db.one<any>(`SELECT count(*)::int AS n FROM sync_conflicts WHERE tenant_id = $1 AND resolved_at IS NULL`, [
        this.db.tenant,
      ]),
    ]);
    return { devices, server_cursor: cursor, open_conflicts: openConflicts?.n ?? 0 };
  }

  async conflicts() {
    return this.db.query(
      `SELECT c.id, c.conflict_type, c.entity_type, c.entity_id, c.detail, c.resolution, c.resolved_at, c.created_at,
              ai.value AS tag
       FROM sync_conflicts c
       LEFT JOIN LATERAL (
         SELECT value FROM animal_identifiers x WHERE x.animal_id = c.entity_id AND x.type='visual'
         ORDER BY x.created_at DESC LIMIT 1) ai ON true
       WHERE c.tenant_id = $1 AND c.deleted_at IS NULL
       ORDER BY (c.resolved_at IS NULL) DESC, c.created_at DESC LIMIT 100`,
      [this.db.tenant],
    );
  }

  async resolve(body: { conflict_id: string; resolution: string }) {
    if (!['server_wins', 'client_wins', 'merged', 'manual'].includes(body?.resolution))
      throw new BadRequestException({ code: 'sync.invalid_resolution', title: 'resolution inválida' });
    const row = await this.db.one(
      `UPDATE sync_conflicts SET resolution = $3, resolved_by = $4, resolved_at = now(), updated_at = now()
       WHERE id = $1 AND tenant_id = $2 AND resolved_at IS NULL RETURNING id, resolution, resolved_at`,
      [body.conflict_id, this.db.tenant, body.resolution, this.db.user],
    );
    if (!row) throw new NotFoundException({ code: 'sync.conflict_not_found', title: 'Conflicto no encontrado o ya resuelto' });
    return row;
  }

  private async globalCursor(): Promise<number> {
    const r = await this.db.one<any>(
      `SELECT COALESCE(max(server_seq), 0)::int AS c FROM sync_changesets WHERE tenant_id = $1`,
      [this.db.tenant],
    );
    return r?.c ?? 0;
  }

  /**
   * Da de baja un dispositivo y LIBERA su lugar del plan.
   *
   * Faltaba la puerta, no el mecanismo: `sync_devices.status` ya contemplaba `'revoked'`,
   * `assertDevice` ya rechaza push/pull/bootstrap de un revocado, y el consumo del plan ya cuenta
   * solo los `active`. Las tres piezas estaban construidas y no había forma de llegar a ellas.
   *
   * Sin esto, cada teléfono que se pierde, se cambia o reinstala la app quema un lugar PARA
   * SIEMPRE. Con el plan básico son tres: al tercer cambio de celular el productor se queda sin
   * poder usar la app en el campo, y la única salida es pagar un plan más caro por dispositivos
   * que ya no existen.
   *
   * QUIÉN PUEDE: cada quien da de baja los suyos; el dueño y el administrador, cualquiera de la
   * finca — el caso del empleado que se fue con la app instalada, que es cuando más urge. La
   * comprobación va acá y no en la matriz porque la ruta cae bajo `sincronizacion`, que todos los
   * roles tienen: sin ella un operario podría desconectarle el teléfono al veterinario.
   *
   * ES IDEMPOTENTE. Dar de baja algo ya dado de baja no es un error: es el estado que se pedía. Un
   * 409 acá solo obligaría a la pantalla a distinguir dos formas de éxito.
   */
  async revokeDevice(id: string) {
    const t = this.db.tenant;
    const actor = requestContext.getStore();

    const device = await this.db.one<{ id: string; user_id: string; status: string; platform: string }>(
      `SELECT id, user_id, status, platform FROM sync_devices
       WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      [id, t],
    );
    if (!device) throw new NotFoundException({ code: 'sync.device_not_found', title: 'Dispositivo no encontrado' });

    const esPropio = device.user_id === actor?.userId;
    const mandaEnLaFinca = actor?.role === 'owner' || actor?.role === 'admin';
    if (!esPropio && !mandaEnLaFinca)
      throw new ForbiddenException({
        code: 'sync.device_ajeno',
        title: 'Solo el propietario o el administrador pueden dar de baja el dispositivo de otra persona',
      });

    if (device.status !== 'active') return { revoked: true, already: true };

    // `push_token` se limpia junto con la baja: si quedara, el transporte push seguiría mandando
    // avisos de la finca a un teléfono que ya no pertenece a nadie.
    await this.db.query(
      `UPDATE sync_devices SET status = 'revoked', push_token = NULL, updated_at = now() WHERE id = $1`,
      [id],
    );
    return { revoked: true, already: false };
  }

  private async assertDevice(id: string) {
    if (!id) throw new BadRequestException({ code: 'sync.missing_device', title: 'device_id es obligatorio' });
    const device = await this.db.one<any>(
      `SELECT id, status FROM sync_devices WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL`,
      [id, this.db.tenant],
    );
    if (!device) throw new NotFoundException({ code: 'sync.device_not_found', title: 'Dispositivo no registrado' });
    if (device.status !== 'active')
      throw new BadRequestException({ code: 'sync.device_revoked', title: 'Dispositivo revocado' });
    return device;
  }
}

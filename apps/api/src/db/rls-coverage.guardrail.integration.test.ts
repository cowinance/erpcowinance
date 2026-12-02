import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DbService } from './db.service';
import { RLS_EXEMPT_TABLES, SHARED_CATALOG_TABLES } from './rls';

/**
 * GUARDARRAÍL DE RLS (auditoría, Fase 1). Cierra una clase entera de bug: una tabla con `tenant_id`
 * que se activa (o se crea nueva) SIN política de aislamiento por tenant → fuga cross-tenant en prod
 * (en dev el superusuario NO enforce RLS, así que el bug pasa desapercibido hasta producción).
 *
 * La regla: TODA tabla base con columna `tenant_id` tiene que estar CLASIFICADA en `rls.ts`. Si
 * este test falla al crear o activar una tabla, la decisión es explícita y hay TRES destinos
 * posibles, no dos — las tres listas viven en `rls.ts`, que es la fuente única. Antes este archivo
 * tenía su propia copia de las exclusiones, con sus propios motivos: dos verdades que podían
 * divergir, y el encabezado de `rls.ts` advierte contra exactamente eso.
 *
 * Señal fiable = existe la POLICY, leída de `pg_policies`. `relrowsecurity` no sirve: el schema
 * canónico habilita RLS en muchas tablas sin ninguna policy útil (su `tenant_isolation_<tabla>` va
 * sobre `app.current_tenant`, variable que la app nunca fija → deny-all, no aislamiento).
 *
 * El gate estático de `scripts/audit-arch.mjs` comprueba lo mismo sobre el TEXTO del SQL y corre en
 * milisegundos; éste comprueba que lo que quedó APLICADO en la base sea lo declarado. Hacen falta
 * los dos: el primero atrapa el olvido al escribir la migración, éste la deriva entre lista y motor.
 *
 *   • `RLS_TABLES`           → política estándar `tenant_isolation`. Lo normal.
 *   • `SHARED_CATALOG_TABLES`→ `tenant_id` NULLABLE con base común (NULL = de todas las fincas).
 *                              Llevan `shared_catalog_read`/`shared_catalog_write`: la estándar
 *                              escondería la base común, y no tener ninguna deja ver las filas
 *                              propias de las otras fincas.
 *   • `RLS_EXEMPT_TABLES`    → sin política alguna, con el motivo escrito al lado.
 */

describe('RLS · guardarraíl de cobertura', () => {
  let db: DbService;
  let originalCwd: string;
  let tmp: string;

  beforeAll(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'rls-guard-'));
    process.chdir(tmp);
    process.env.SEED_DEMO = 'off';
    db = new DbService();
    await db.onModuleInit();
  }, 120_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  /** Tablas que tienen la policy `policyname` puesta de verdad en la base. */
  const conPolicy = async (policyname: string) => {
    const rows = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = $1`,
      [policyname],
    );
    return new Set(rows.map((r) => r.tablename));
  };

  /** Toda tabla base con columna tenant_id, según el catálogo de PostgreSQL. */
  const tablasConTenant = async () => {
    const rows = await db.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
         AND a.attname = 'tenant_id' AND NOT a.attisdropped`,
    );
    return rows.map((r) => r.relname);
  };

  it('toda tabla base con tenant_id tiene RLS habilitada o está exenta a propósito', async () => {
    const rlsSet = await conPolicy('tenant_isolation');
    const catalogSet = await conPolicy('shared_catalog_read');

    const gaps = (await tablasConTenant())
      .filter((t) => !rlsSet.has(t) && !catalogSet.has(t) && !(t in RLS_EXEMPT_TABLES))
      .sort();
    // Si esto falla: una tabla con tenant_id no tiene política ni está exenta. Decisión consciente:
    //   → RLS_TABLES (lo normal), SHARED_CATALOG_TABLES (base común con tenant_id nullable),
    //     o RLS_EXEMPT_TABLES con el motivo escrito. Las tres están en rls.ts.
    expect(gaps).toEqual([]);
  });

  it('los catálogos con base común tienen SUS DOS políticas, no la estándar', async () => {
    const lectura = await conPolicy('shared_catalog_read');
    const escritura = await conPolicy('shared_catalog_write');
    const estandar = await conPolicy('tenant_isolation');

    // Sin la de lectura no se ve la base común; sin la de escritura una finca puede borrar filas
    // globales (la de lectura las hace alcanzables por un DELETE). Las dos o ninguna.
    expect(SHARED_CATALOG_TABLES.filter((t) => !lectura.has(t))).toEqual([]);
    expect(SHARED_CATALOG_TABLES.filter((t) => !escritura.has(t))).toEqual([]);
    // Y la estándar NO: convivir con ella dejaría el catálogo global visible por la permisiva de
    // lectura pero haría que la de escritura dependiera de cuál se evalúe. Es un error de lista.
    expect(SHARED_CATALOG_TABLES.filter((t) => estandar.has(t))).toEqual([]);
  });

  it('la política de lectura del catálogo CONSERVA la rama de la base común', async () => {
    // Se lee la expresión que quedó en la base, no el texto del generador: lo que importa es qué
    // está aplicado. PGlite es superusuario y saltea la RLS, así que el aislamiento real lo ejerce
    // `verify:rls`; lo que este guardarraíl impide es que alguien «unifique» esta política con la
    // estándar. Sin la rama `IS NULL` las 21 razas y los 12 diagnósticos base desaparecen de
    // TODAS las fincas, y el síntoma es un desplegable vacío que nadie asocia a la RLS.
    const pol = await db.query<{ tablename: string; qual: string }>(
      `SELECT tablename, qual FROM pg_policies
        WHERE schemaname = 'public' AND policyname = 'shared_catalog_read'`,
    );
    expect(pol.length).toBe(SHARED_CATALOG_TABLES.length);
    expect(pol.filter((p) => !/tenant_id IS NULL/i.test(p.qual)).map((p) => p.tablename)).toEqual([]);
    // Y la base común tiene que EXISTIR: si estuviera vacía, una política que la escondiera no
    // produciría ningún síntoma y esta comprobación no estaría protegiendo nada.
    const globales = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM breeds WHERE tenant_id IS NULL AND deleted_at IS NULL`,
    );
    expect(globales[0].n).toBeGreaterThan(0);
  });

  it('animal_movements (P3, tabla-fact activa) tiene la policy tenant_isolation', async () => {
    const rows = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'animal_movements' AND policyname = 'tenant_isolation'`,
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('las exenciones no incluyen tablas que YA tienen política (mantiene la lista honesta)', async () => {
    const rlsSet = await conPolicy('tenant_isolation');
    const catalogSet = await conPolicy('shared_catalog_read');
    const redundant = Object.keys(RLS_EXEMPT_TABLES).filter((t) => rlsSet.has(t) || catalogSet.has(t));
    // Una exenta que ya está protegida es una exención que sobra, y una exención que sobra enseña
    // a leer la lista como decorativa. Sacala de RLS_EXEMPT_TABLES.
    expect(redundant).toEqual([]);
  });

  it('cada exención tiene un motivo escrito, no solo el nombre de la tabla', async () => {
    // El motivo es el valor de la lista justamente para que esto se pueda comprobar: una entrada
    // sin explicación es indistinguible de un olvido, y el olvido acá no rompe nada visible —
    // produce una fuga entre fincas que aparece en producción y no en desarrollo.
    const sinMotivo = Object.entries(RLS_EXEMPT_TABLES)
      .filter(([, motivo]) => motivo.trim().length < 40)
      .map(([t]) => t);
    expect(sinMotivo).toEqual([]);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DbService } from './db.service';
import { resolveDbPath } from './migrations';

/**
 * La migración 0035 descarta las geometrías del modelo viejo (ADR-0018).
 *
 * Se prueba la migración CORRIENDO SU SQL, no reimplementando el criterio: lo que importa es que
 * el archivo que se va a aplicar en producción haga lo que dice. Si alguien lo edita y cambia el
 * criterio, esto se entera.
 *
 * Lo que de verdad se vigila acá es el falso positivo: que un potrero ya dibujado con coordenadas
 * reales **no se toque**. Borrar de más es peor que no borrar — el productor pierde un trabajo que
 * no puede rehacer sin volver al campo.
 */
describe('migración 0035 — los contornos del lienzo viejo se descartan', () => {
  let db: DbService;
  let originalCwd: string;
  let tmp: string;
  let farmId: string;

  /**
   * Aplica el SQL REAL del archivo de migración, sentencia por sentencia.
   *
   * El corredor usa `exec` del driver, que admite varias sentencias; `db.query` usa sentencias
   * preparadas y rechaza más de una. Se parte por `;` —el archivo no tiene ninguno dentro de un
   * literal— para poder ejercitar el archivo tal cual, sin reescribir el criterio en el test: si
   * alguien edita la migración y cambia la condición, esto se entera.
   */
  const aplicarMigracion = async () => {
    const sql = readFileSync(join(resolveDbPath('migrations'), '0035_boundaries_wgs84.sql'), 'utf8');
    for (const sentencia of sql.split(';')) {
      if (sentencia.replace(/--[^\n]*/g, '').trim()) await db.query(sentencia);
    }
  };

  /** Inserta un potrero directo por SQL: el servicio ya rechazaría el modelo viejo. */
  const insertar = async (name: string, boundary: unknown, areaHa: number | null) => {
    const [{ id }] = await db.query<{ id: string }>(
      `INSERT INTO paddocks (tenant_id, farm_id, name, boundary, area_ha)
       VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id`,
      [db.tenant, farmId, name, boundary === null ? null : JSON.stringify(boundary), areaHa],
    );
    return id;
  };

  const leer = async (id: string) =>
    (
      await db.query<{ boundary: unknown; area_ha: string | null; name: string }>(
        `SELECT name, boundary, area_ha FROM paddocks WHERE id = $1`,
        [id],
      )
    )[0];

  beforeAll(async () => {
    originalCwd = process.cwd();
    tmp = mkdtempSync(join(tmpdir(), 'boundaries-wgs84-'));
    process.chdir(tmp);
    process.env.SEED_DEMO = 'on';
    db = new DbService();
    await db.onModuleInit();
    farmId = (await db.query<{ id: string }>(`SELECT id FROM farms WHERE tenant_id=$1 LIMIT 1`, [db.tenant]))[0].id;
  }, 120_000);

  afterAll(() => {
    process.chdir(originalCwd);
    rmSync(tmp, { recursive: true, force: true });
  });

  it('borra el contorno con coordenadas de lienzo, y conserva el potrero', async () => {
    const id = await insertar(
      'Del lienzo viejo',
      { type: 'Polygon', coordinates: [[[25, 25], [390, 20], [405, 255], [35, 275]]] },
      80.35,
    );

    await aplicarMigracion();

    const p = await leer(id);
    expect(p.boundary, 'el contorno inventado se descarta').toBeNull();
    expect(p.name, 'el potrero sigue existiendo').toBe('Del lienzo viejo');
    expect(Number(p.area_ha), 'y conserva su superficie, ahora declarada').toBeCloseTo(80.35, 2);
  });

  it('NO toca un contorno que ya está en coordenadas reales', async () => {
    const real = { type: 'Polygon', coordinates: [[[-67.5, 8.5], [-67.497, 8.5], [-67.497, 8.503], [-67.5, 8.503]]] };
    const id = await insertar('Ya geográfico', real, 9);

    await aplicarMigracion();

    const p = await leer(id);
    expect(p.boundary, 'un potrero bien dibujado no se pierde').toEqual(real);
  });

  it.each([
    ['longitud > 180', [[181, 8], [-67, 8], [-67, 9]]],
    ['latitud > 90', [[-67, 91], [-67, 8], [-66, 8]]],
    ['longitud < -180', [[-181, 8], [-67, 8], [-67, 9]]],
    ['latitud < -90', [[-67, -91], [-67, 8], [-66, 8]]],
  ])('descarta el contorno con %s', async (caso, anillo) => {
    const id = await insertar(`Fuera de rango: ${caso}`, { type: 'Polygon', coordinates: [anillo] }, 10);
    await aplicarMigracion();
    expect((await leer(id)).boundary).toBeNull();
  });

  /**
   * Basta UN vértice fuera de rango: un contorno mitad real y mitad inventado no describe nada.
   */
  it('un solo vértice fuera de rango descarta el contorno entero', async () => {
    const id = await insertar(
      'Mezclado',
      { type: 'Polygon', coordinates: [[[-67.5, 8.5], [-67.49, 8.5], [500, 300]]] },
      12,
    );
    await aplicarMigracion();
    expect((await leer(id)).boundary).toBeNull();
  });

  it('un potrero sin contorno no se altera', async () => {
    const id = await insertar('Sin dibujo', null, 45.5);
    await aplicarMigracion();
    const p = await leer(id);
    expect(p.boundary).toBeNull();
    expect(Number(p.area_ha)).toBeCloseTo(45.5, 2);
  });

  /**
   * El corredor aplica cada migración una sola vez, pero una que no se pueda repetir es una
   * trampa: cualquier reproceso manual la rompería.
   */
  it('correrla dos veces da el mismo resultado', async () => {
    const real = { type: 'Polygon', coordinates: [[[-67.4, 8.6], [-67.397, 8.6], [-67.397, 8.603], [-67.4, 8.603]]] };
    const bueno = await insertar('Idempotencia buena', real, 9);
    const malo = await insertar('Idempotencia mala', { type: 'Polygon', coordinates: [[[1, 2], [900, 2], [900, 300]]] }, 9);

    await aplicarMigracion();
    await aplicarMigracion();

    expect((await leer(bueno)).boundary).toEqual(real);
    expect((await leer(malo)).boundary).toBeNull();
  });

  /**
   * Un jsonb con otra forma no puede abortar la migración: `jsonb_array_elements` sobre algo que
   * no es un arreglo lanza, y eso dejaría el esquema a medio aplicar en el arranque.
   */
  it('un contorno con forma inesperada no rompe la migración', async () => {
    const id = await insertar('Forma rara', { type: 'Polygon', coordinates: 'esto no es un anillo' }, 5);
    await expect(aplicarMigracion()).resolves.not.toThrow();
    expect((await leer(id)).name).toBe('Forma rara');
  });

  /**
   * Los potreros del seed ya vienen en coordenadas reales desde que se transpuso la finca demo.
   * Si alguien vuelve a poner coordenadas de lienzo ahí, esto lo detecta.
   */
  it('los potreros de la finca demo sobreviven: ya están en coordenadas reales', async () => {
    await aplicarMigracion();
    const conDibujo = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM paddocks WHERE tenant_id = $1 AND boundary IS NOT NULL AND name IN ('Potrero Norte','Potrero Laguna','Pradera Alfalfa','Loma Sur','Bajo Grande','Corral Central')`,
      [db.tenant],
    );
    expect(Number(conDibujo[0].n)).toBe(6);
  });
});

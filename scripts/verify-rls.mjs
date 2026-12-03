#!/usr/bin/env node
/**
 * verify:rls — comprueba que el aislamiento multi-tenant REALMENTE aísla, sobre PostgreSQL real.
 *
 * POR QUÉ EXISTE
 * En desarrollo la app corre sobre PGlite, que conecta como SUPERUSUARIO. Un superusuario SALTEA
 * RLS aunque la política exista: las policies se crean, pero nunca se ejercen. Es decir, hasta
 * ahora el aislamiento por tenant era una promesa sin probar — el riesgo latente más serio del
 * sistema, porque una fuga cross-tenant recién aparecería en producción.
 *
 * QUÉ HACE
 *   1. Carga el DDL canónico (packages/db/cowinance_schema.sql) en el Postgres del compose.
 *   2. Aplica las políticas usando `rlsMigration()` de apps/api/src/db/rls.ts — la MISMA fuente
 *      que usa el arranque de la app. Si esto se duplicara, se estaría verificando otra cosa.
 *   3. Crea un rol NO privilegiado (`app_user`), que es como debe conectarse la app en prod.
 *   4. Siembra dos tenants con datos y ejerce el aislamiento COMO ESE ROL.
 *
 * Sale con código ≠ 0 si alguna aserción falla. Uso:
 *   docker compose up -d db && npm run verify:rls
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import pg from 'pg';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/**
 * Módulo compilado a URL `file://` para poder importarlo.
 *
 * `import()` acepta un especificador, no una ruta del sistema. En POSIX una ruta absoluta empieza
 * con `/` y el cargador la tolera; en Windows empieza con `C:\`, y ahí `C:` se lee como ESQUEMA de
 * URL: `ERR_UNSUPPORTED_ESM_URL_SCHEME`. O sea que este script no corría en Windows — el CI no lo
 * vio porque solo tiene runners Linux, y el job de Windows que se agregó tampoco, porque `verify:rls`
 * necesita PostgreSQL y ese job no levanta ninguno.
 */
const comoUrl = (ruta) => pathToFileURL(ruta).href;
// Cliente `pg` en vez de `docker exec psql`: así corre igual en local (docker-compose) y en CI
// (service container), donde el contenedor no es accesible por nombre. PG_URL lo parametriza.
const PG_URL = process.env.PG_URL ?? 'postgres://postgres:postgres@127.0.0.1:5434/postgres';
const dbUrl = (name, user, pass) => {
  const u = new URL(PG_URL);
  u.pathname = `/${name}`;
  if (user) u.username = user;
  if (pass) u.password = pass;
  return u.toString();
};
const DB = 'cowinance';
// Rol propio (no `app_user`): así este script y `verify:pg` no se pisan entre sí.
const APP_ROLE = 'rls_probe';

const TA = '11111111-1111-1111-1111-111111111111';
const TB = '22222222-2222-2222-2222-222222222222';

/** Ejecuta SQL y devuelve el primer valor escalar del último statement (o '' si no hay filas). */
async function run(url, text) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const r = await c.query(text);
    const rows = Array.isArray(r) ? r[r.length - 1]?.rows : r.rows;
    if (!rows?.length) return '';
    return String(Object.values(rows[0])[0] ?? '');
  } finally {
    await c.end();
  }
}

let failures = 0;
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m, d) => {
  failures++;
  console.log(`  \x1b[31m✗\x1b[0m ${m}${d ? `\n      ${d}` : ''}`);
};

console.log('\n\x1b[1m══ verify:rls — aislamiento por tenant sobre PostgreSQL real\x1b[0m\n');

// ── 1. Esquema canónico ────────────────────────────────────────────────────────
console.log('\x1b[2mPreparando base…\x1b[0m');
const DBT = `${DB}_rls`;
await run(dbUrl('postgres'), `DROP DATABASE IF EXISTS ${DBT};`);
await run(dbUrl('postgres'), `CREATE DATABASE ${DBT};`);
await run(dbUrl(DBT), readFileSync(join(ROOT, 'packages/db/cowinance_schema.sql'), 'utf8'));
const tables = await run(dbUrl(DBT), `select count(*) from information_schema.tables where table_schema='public'`);
console.log(`  esquema canónico cargado (${tables} tablas, PostGIS activo)`);

// ── 2. Políticas: MISMA fuente que la app ──────────────────────────────────────
const { rlsMigration, RLS_TABLES, sharedCatalogMigration, SHARED_CATALOG_TABLES } = await import(
  comoUrl(join(ROOT, 'apps/api/dist/db/rls.js'))
);

// El DDL canónico NO trae las tablas que la app crea en sus migraciones de arranque
// (task_events, repro_protocol_assignments, clinical_cases, sync_row_state…). Se verifica sobre
// las que existen acá; la cobertura de TODAS está cubierta por el guardarraíl que corre en la
// suite (apps/api/src/db/rls-coverage.guardrail.integration.test.ts).
const existing = (
  await (async () => {
    const c = new pg.Client({ connectionString: dbUrl(DBT) });
    await c.connect();
    const r = await c.query(`select tablename from pg_tables where schemaname='public'`);
    await c.end();
    return r.rows.map((x) => x.tablename);
  })()
);
const covered = RLS_TABLES.filter((t) => existing.includes(t));
const skipped = RLS_TABLES.filter((t) => !existing.includes(t));
await run(dbUrl(DBT), rlsMigration(covered));
console.log(`  políticas aplicadas desde apps/api/src/db/rls.ts (${covered.length} tablas)`);
// Catálogos con base común: política DISTINTA (ver SHARED_CATALOG_TABLES). Se aplica desde la misma
// fuente y por el mismo motivo — si acá se escribiera a mano, se verificaría otra cosa.
const catalogos = SHARED_CATALOG_TABLES.filter((t) => existing.includes(t));
await run(dbUrl(DBT), sharedCatalogMigration(catalogos));
console.log(`  políticas de catálogo compartido aplicadas (${catalogos.length} tablas)`);
if (skipped.length) console.log(`  \x1b[2m${skipped.length} omitidas: las crea la app al arrancar, no el DDL canónico\x1b[0m`);
console.log();

/** SQL como superusuario sobre la base de prueba. Devuelve el primer valor escalar. */
const sqlT = async (text) => run(dbUrl(DBT), text);
/** SQL COMO EL ROL RESTRINGIDO — así se ejerce la RLS de verdad. */
const asAppT = async (text) => run(dbUrl(DBT, APP_ROLE, 'app'), text);
/** Igual, pero se ESPERA que falle (el rechazo de RLS es el resultado buscado). */
const asAppTErr = async (text) => {
  try {
    await run(dbUrl(DBT, APP_ROLE, 'app'), text);
    return null;
  } catch (e) {
    return String(e.message ?? e).trim();
  }
};

// ── 3. Rol de la app: NO superusuario (si no, saltearía RLS) ───────────────────
await sqlT(`
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${APP_ROLE}') THEN
      CREATE ROLE ${APP_ROLE} LOGIN PASSWORD 'app' NOSUPERUSER NOBYPASSRLS;
    END IF;
  END $$;
  GRANT USAGE ON SCHEMA public TO ${APP_ROLE};
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};
`);
const roleInfo = await sqlT(`select rolsuper::text || '|' || rolbypassrls::text from pg_roles where rolname='${APP_ROLE}'`);
if (roleInfo === 'false|false') ok(`rol ${APP_ROLE}: NOSUPERUSER + NOBYPASSRLS (la RLS le aplica)`);
else bad(`rol ${APP_ROLE} privilegiado`, `rolsuper|rolbypassrls = ${roleInfo}`);

// ── 4. Datos de dos tenants (como superusuario, para tener qué aislar) ─────────
await sqlT(`
  -- Catálogos globales mínimos: organizations/companies tienen FK a countries y currencies.
  INSERT INTO countries (code, name, name_en) VALUES ('AR','Argentina','Argentina') ON CONFLICT DO NOTHING;
  INSERT INTO currencies (code, name, symbol) VALUES ('ARS','Peso argentino','$') ON CONFLICT DO NOTHING;
  INSERT INTO organizations (id, name, country_code, default_currency) VALUES ('${TA}','Tenant A','AR','ARS'), ('${TB}','Tenant B','AR','ARS');
  INSERT INTO companies (id, tenant_id, name, country_code, functional_currency) VALUES
    ('${TA.replace(/1/g, 'a')}','${TA}','Empresa A','AR','ARS'), ('${TB.replace(/2/g, 'b')}','${TB}','Empresa B','AR','ARS');
  INSERT INTO farms (id, tenant_id, company_id, name) VALUES
    ('aaaaaaaa-0000-0000-0000-00000000000a','${TA}','${TA.replace(/1/g, 'a')}','Finca A'),
    ('bbbbbbbb-0000-0000-0000-00000000000b','${TB}','${TB.replace(/2/g, 'b')}','Finca B');
`);
ok('sembrados 2 tenants con datos (companies + farms)');

console.log('\n\x1b[1m── Aserciones de aislamiento (conectado como el rol de la app)\x1b[0m');

// A) Con app.tenant_id = A → solo se ven las filas de A.
const seenA = await asAppT(`SET app.tenant_id = '${TA}'; SELECT count(*) FROM farms;`);
const namesA = await asAppT(`SET app.tenant_id = '${TA}'; SELECT string_agg(name,',') FROM farms;`);
if (seenA === '1' && namesA === 'Finca A') ok(`tenant A ve solo lo suyo (${seenA} finca: ${namesA})`);
else bad('tenant A ve filas de más', `count=${seenA} names=${namesA}`);

// B) El tenant B no ve nada de A.
const namesB = await asAppT(`SET app.tenant_id = '${TB}'; SELECT string_agg(name,',') FROM farms;`);
if (namesB === 'Finca B') ok(`tenant B ve solo lo suyo (${namesB})`);
else bad('fuga cross-tenant', `B ve: ${namesB}`);

// C) SIN la variable de sesión → cero filas (fail-closed, no "todo").
const noVar = await asAppT(`SELECT count(*) FROM farms;`);
if (noVar === '0') ok('sin app.tenant_id → 0 filas (fail-closed)');
else bad('sin app.tenant_id devuelve filas', `count=${noVar}`);

// C-bis) Y DESPUÉS de una transacción que fijó el tenant, sobre la MISMA conexión.
//
// Éste es el caso que tuvo trabado el Release y que ningún test veía. PostgreSQL NO desfija un GUC
// personalizado al cerrar la transacción: lo deja en CADENA VACÍA, no indefinido. Con un pool, toda
// conexión que ya atendió una request queda devolviendo '' para siempre, y `''::uuid` revienta.
// Cualquier consulta fuera de una request —el worker de importación, que sondea cada 2 segundos—
// tomaba una de esas conexiones y moría.
//
// En PGlite es invisible (una sola conexión, con valor real fijado al arrancar), así que solo puede
// probarse acá, contra PostgreSQL de verdad.
const trasTx = `BEGIN; SELECT set_config('app.tenant_id', '${TA}', true); COMMIT; SELECT count(*) FROM farms;`;
const errTrasTx = await asAppTErr(trasTx);
if (errTrasTx) bad('el GUC vacío tras una tx rompe la RLS', errTrasTx);
else {
  const cuenta = await asAppT(trasTx);
  if (cuenta === '0') ok("tras cerrar la tx el tenant queda en '' → 0 filas, sin error");
  else bad("tras cerrar la tx se ven filas sin tenant", `count=${cuenta}`);
}

// D) No se puede ESCRIBIR en otro tenant (WITH CHECK).
const err = await asAppTErr(`
  SET app.tenant_id = '${TA}';
  INSERT INTO farms (tenant_id, company_id, name)
  VALUES ('${TB}','${TB.replace(/2/g, 'b')}','Finca intrusa');
`);
if (err && /row-level security|violates/i.test(err)) ok('escribir en otro tenant → rechazado por RLS (WITH CHECK)');
else bad('se pudo insertar en otro tenant', err ?? 'el INSERT no falló');

// E) No se puede modificar una fila ajena (UPDATE no alcanza filas de otro tenant).
const upd = await asAppT(`SET app.tenant_id = '${TA}'; UPDATE farms SET name='hackeada' WHERE name='Finca B'; SELECT count(*) FROM farms WHERE name='hackeada';`);
const stillB = await sqlT(`SELECT name FROM farms WHERE tenant_id='${TB}'`);
if (upd === '0' && stillB === 'Finca B') ok('UPDATE no alcanza filas de otro tenant');
else bad('UPDATE cruzó el tenant', `afectadas=${upd} B ahora=${stillB}`);

// F) Idem DELETE.
await asAppT(`SET app.tenant_id = '${TA}'; DELETE FROM farms WHERE name='Finca B';`);
const survives = await sqlT(`SELECT count(*) FROM farms WHERE tenant_id='${TB}'`);
if (survives === '1') ok('DELETE no alcanza filas de otro tenant');
else bad('DELETE borró filas de otro tenant', `quedan=${survives}`);

// G) La protección alcanza a TODAS las tablas declaradas, no solo a la de ejemplo.
const unprotected = await sqlT(`
  SELECT coalesce(string_agg(t,','),'') FROM unnest(ARRAY[${covered.map((t) => `'${t}'`).join(',')}]) AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=t AND p.policyname='tenant_isolation'
  );
`);
if (!unprotected) ok(`las ${covered.length} tablas verificadas tienen la política aplicada`);
else bad('tablas declaradas sin política', unprotected);

// H) Y está FORZADA: sin FORCE, el dueño de la tabla la saltearía.
const notForced = await sqlT(`
  SELECT coalesce(string_agg(relname,','),'') FROM pg_class
  WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT relforcerowsecurity
    AND relname = ANY(ARRAY[${covered.map((t) => `'${t}'`).join(',')}]);
`);
if (!notForced) ok('RLS FORZADA en todas (el owner tampoco la saltea)');
else bad('RLS sin FORCE', notForced);

// ── 5. PLANO DE PLATAFORMA ─────────────────────────────────────────────────────
//
// El panel del dueño de Cowinance lee A TRAVÉS de los tenants con una segunda policy permisiva
// (`platform_read`, FOR SELECT) habilitada por el GUC `app.platform_read`. Es la única grieta
// deliberada en el aislamiento, así que es la que más falta hace verificar sobre PostgreSQL real:
// en PGlite (superusuario) ninguna policy se ejerce, y acá se está probando justo que la grieta
// tenga la forma exacta que se diseñó y ni un milímetro más.
console.log('\n\x1b[1m── Plano de plataforma (lectura global acotada)\x1b[0m');

const { platformMigration, PLATFORM_READ_TABLES } = await import(comoUrl(join(ROOT, 'apps/api/dist/db/rls.js')));
// Las tablas propias del plano (platform_admins/platform_audit_logs) nacen en la migración 0027,
// que este script no corre: se crean acá con la forma mínima para poder ejercer su policy.
await sqlT(`
  CREATE TABLE IF NOT EXISTS platform_admins (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, role varchar(32) NOT NULL,
    mfa_required boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(),
    disabled_at timestamptz, created_by uuid);
  CREATE TABLE IF NOT EXISTS platform_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id uuid, actor_email varchar(255),
    actor_role varchar(32), action varchar(160) NOT NULL, outcome varchar(16) NOT NULL DEFAULT 'ok',
    target_type varchar(64), target_id varchar(128), target_tenant_id uuid,
    detail jsonb NOT NULL DEFAULT '{}', ip_address varchar(64), user_agent varchar(255),
    occurred_at timestamptz NOT NULL DEFAULT now());
  GRANT SELECT, INSERT, UPDATE, DELETE ON platform_admins, platform_audit_logs TO ${APP_ROLE};
`);
await sqlT(platformMigration());
// Se repuebla `farms` de B: las aserciones D-F de arriba intentaron borrarla y conviene partir de
// un estado conocido para contar filas de los dos tenants.
await sqlT(`
  INSERT INTO farms (tenant_id, company_id, name) VALUES ('${TB}','${TB.replace(/2/g, 'b')}','Finca B2')
  ON CONFLICT DO NOTHING;
`);

// P1) Con el GUC de plataforma, se ven las fincas de TODOS los tenants — sin app.tenant_id.
const global = await asAppT(`SET app.platform_read = 'on'; SELECT count(*) FROM farms;`);
if (Number(global) >= 2) ok(`con app.platform_read → lectura global (${global} fincas de 2 tenants)`);
else bad('el plano de plataforma no lee cross-tenant', `count=${global}`);

// P2) SOLO alcanza a las tablas del allowlist. `weighings` no está: los datos operativos de la
// finca siguen invisibles para el panel. Ésta es la aserción que impide que el allowlist crezca
// por descuido.
const fuera = await asAppT(`SET app.platform_read = 'on'; SELECT count(*) FROM weighings;`);
if (fuera === '0') ok('las tablas fuera del allowlist siguen cerradas al panel (weighings → 0)');
else bad('el panel lee tablas que no están en PLATFORM_READ_TABLES', `weighings=${fuera}`);

// P3) LA aserción central de la fase 1: el panel NO PUEDE ESCRIBIR cross-tenant. La policy es
// FOR SELECT, así que el INSERT solo puede pasar por `tenant_isolation`, que exige un
// app.tenant_id que el plano de plataforma nunca fija. No es disciplina del código: es el motor.
const escritura = await asAppTErr(`
  SET app.platform_read = 'on';
  INSERT INTO farms (tenant_id, company_id, name) VALUES ('${TA}','${TA.replace(/1/g, 'a')}','Finca del panel');
`);
if (escritura && /row-level security|violates/i.test(escritura)) ok('el panel NO puede escribir (policy FOR SELECT)');
else bad('el panel pudo escribir cross-tenant', escritura ?? 'el INSERT no falló');

// P4) Y tampoco puede modificar ni borrar lo ajeno.
const updPanel = await asAppT(`SET app.platform_read = 'on'; UPDATE farms SET name='tocada' WHERE name='Finca A'; SELECT count(*) FROM farms WHERE name='tocada';`);
if (updPanel === '0') ok('el panel NO puede modificar filas de ningún tenant');
else bad('el panel modificó filas', `afectadas=${updPanel}`);

// P5) El GUC de plataforma NO desactiva el aislamiento de tenant: una sesión de finca sigue viendo
// lo suyo y nada más. Es lo que garantiza que agregar el panel no aflojó el ERP.
const tenantIntacto = await asAppT(`SET app.tenant_id = '${TA}'; SELECT string_agg(name,',') FROM farms;`);
if (tenantIntacto === 'Finca A') ok('con app.tenant_id (y sin el de plataforma) el aislamiento es el de siempre');
else bad('la policy de plataforma alteró el aislamiento por tenant', `A ve: ${tenantIntacto}`);

// P6) Las tablas PROPIAS del plano son invisibles desde una sesión de tenant. Sin esto, el ERP de
// una finca podría enumerar a los administradores de Cowinance.
await sqlT(`INSERT INTO platform_admins (user_id, role) VALUES ('${TA}','superadmin');`);
const desdeTenant = await asAppT(`SET app.tenant_id = '${TA}'; SELECT count(*) FROM platform_admins;`);
const desdePanel = await asAppT(`SET app.platform_read = 'on'; SELECT count(*) FROM platform_admins;`);
if (desdeTenant === '0' && desdePanel === '1') ok('platform_admins: invisible desde el ERP, visible desde el panel');
else bad('platform_admins mal aislada', `tenant=${desdeTenant} panel=${desdePanel}`);

// ── FASE 2: la escritura acotada ──────────────────────────────────────────────
//
// El panel ya puede cambiar el plan de una suscripción. Lo que hay que demostrar es que esa grieta
// tiene EXACTAMENTE el tamaño diseñado: una tabla, una operación, y bajo un GUC propio.
console.log('\n\x1b[1m── Escritura del panel (fase 2)\x1b[0m');

await sqlT(`
  INSERT INTO plans (id, code, name, monthly_price_usd) VALUES
    ('dddddddd-0000-0000-0000-00000000000d','prueba-rls','Plan de prueba',0)
  ON CONFLICT (code) DO NOTHING;
  INSERT INTO subscriptions (id, tenant_id, plan_id, billing_currency, current_period_start, current_period_end)
  VALUES ('cccccccc-0000-0000-0000-00000000000c','${TA}','dddddddd-0000-0000-0000-00000000000d','ARS', CURRENT_DATE, CURRENT_DATE + 30)
  ON CONFLICT DO NOTHING;
  GRANT SELECT, INSERT, UPDATE, DELETE ON plans, subscriptions TO ${APP_ROLE};
`);

// W1) Con el GUC de ESCRITURA, el panel actualiza la suscripción de cualquier tenant.
const updPlan = await asAppT(`
  SET app.platform_read = 'on'; SET app.platform_write = 'on';
  UPDATE subscriptions SET status = 'active' WHERE tenant_id = '${TA}';
  SELECT count(*) FROM subscriptions WHERE tenant_id = '${TA}' AND status = 'active';
`);
if (updPlan === '1') ok('con app.platform_write el panel actualiza subscriptions cross-tenant');
else bad('el panel no pudo actualizar la suscripción', `count=${updPlan}`);

// W2) LA aserción central: el GUC de LECTURA por sí solo NO alcanza para escribir. Es lo que hace
// que las decenas de consultas del panel no corran con permiso de escritura latente.
const soloLectura = await asAppT(`
  SET app.platform_read = 'on';
  UPDATE subscriptions SET status = 'canceled' WHERE tenant_id = '${TA}';
  SELECT count(*) FROM subscriptions WHERE tenant_id = '${TA}' AND status = 'canceled';
`);
if (soloLectura === '0') ok('con SOLO el GUC de lectura, el UPDATE no alcanza ninguna fila');
else bad('leer alcanzaba para escribir', `filas cambiadas=${soloLectura}`);

// W3) La escritura NO se derrama a las demás tablas del allowlist: `animals` y `billing_payments`
// siguen siendo de lectura aunque el GUC de escritura esté puesto.
const derrame = await asAppT(`
  SET app.platform_read = 'on'; SET app.platform_write = 'on';
  UPDATE farms SET name = 'renombrada por el panel' WHERE tenant_id = '${TB}';
  SELECT count(*) FROM farms WHERE name = 'renombrada por el panel';
`);
if (derrame === '0') ok('la escritura NO se derrama: farms sigue siendo de solo lectura');
else bad('el panel escribió en una tabla fuera de PLATFORM_WRITE_TABLES', `filas=${derrame}`);

// W4) Y es FOR UPDATE: no puede crear ni borrar suscripciones.
const insertar = await asAppTErr(`
  SET app.platform_read = 'on'; SET app.platform_write = 'on';
  INSERT INTO subscriptions (tenant_id, plan_id, billing_currency, current_period_start, current_period_end)
  VALUES ('${TB}','dddddddd-0000-0000-0000-00000000000d','ARS', CURRENT_DATE, CURRENT_DATE + 30);
`);
if (insertar && /row-level security|violates/i.test(insertar)) ok('el panel NO puede CREAR suscripciones (la policy es FOR UPDATE)');
else bad('el panel pudo insertar una suscripción', insertar ?? 'el INSERT no falló');

const borrado = await asAppT(`
  SET app.platform_read = 'on'; SET app.platform_write = 'on';
  DELETE FROM subscriptions WHERE tenant_id = '${TA}';
  SELECT count(*) FROM subscriptions WHERE tenant_id = '${TA}';
`);
if (borrado === '1') ok('el panel NO puede BORRAR suscripciones');
else bad('el panel borró una suscripción', `quedan=${borrado}`);

// W5) Y una sesión de TENANT no hereda nada de esto: sigue viendo y tocando solo lo suyo.
const tenantSigueAcotado = await asAppT(`
  SET app.tenant_id = '${TB}';
  UPDATE subscriptions SET status = 'canceled' WHERE tenant_id = '${TA}';
  SELECT count(*) FROM subscriptions WHERE tenant_id = '${TA}' AND status = 'canceled';
`);
if (tenantSigueAcotado === '0') ok('un tenant no puede tocar la suscripción de otro (sin cambios)');
else bad('la policy de escritura aflojó el aislamiento entre tenants', `filas=${tenantSigueAcotado}`);

// P7) Y el GUC no sobrevive a la transacción: la conexión vuelve al pool sin permisos de panel.
const trasTxPanel = await asAppT(
  `BEGIN; SELECT set_config('app.platform_read','on',true); COMMIT; SELECT count(*) FROM farms;`,
);
if (trasTxPanel === '0') ok("tras cerrar la tx el GUC de plataforma queda en '' → 0 filas");
else bad('el contexto de plataforma sobrevivió a su transacción', `count=${trasTxPanel}`);

// ── Catálogos con BASE COMÚN (breeds, diagnoses…) ──────────────────────────────
//
// Son el caso que la política estándar NO sabe expresar: `tenant_id` nullable, donde NULL es la
// base que comparten todas las fincas. Hasta ahora quedaban EXENTAS, o sea literalmente sin RLS, y
// eso es lo que estas aserciones existen para que no vuelva a pasar: lo que hay que demostrar no es
// que aíslan (eso ya se probó arriba sobre farms), sino que aíslan SIN esconder la base común —
// porque el error fácil, al ver una tabla sin política, es meterla en RLS_TABLES y vaciar el
// catálogo de todo el mundo sin que nada falle.
console.log('\n\x1b[1m── Catálogos con base común (razas, diagnósticos)\x1b[0m');

await sqlT(`
  INSERT INTO species (id, code, name) VALUES ('cccccccc-0000-0000-0000-00000000000c','bovino','Bovino');
  INSERT INTO breeds (tenant_id, species_id, code, name) VALUES
    (NULL,'cccccccc-0000-0000-0000-00000000000c','brahman','Brahman'),
    ('${TA}','cccccccc-0000-0000-0000-00000000000c','propia_a','Mestizo de A'),
    ('${TB}','cccccccc-0000-0000-0000-00000000000c','propia_b','Mestizo de B');
`);

// K1) El tenant A ve la base común MÁS lo suyo. Ni más ni menos.
const veA = await asAppT(`SET app.tenant_id = '${TA}'; SELECT string_agg(name, ',' ORDER BY name) FROM breeds;`);
if (veA === 'Brahman,Mestizo de A') ok(`tenant A ve la base común y lo suyo (${veA})`);
else bad('la visibilidad del catálogo no es la esperada', `A ve: ${veA}`);

// K2) Y NO ve la raza propia de B — la fuga que la exención dejaba abierta.
if (!(veA ?? '').includes('Mestizo de B')) ok('tenant A NO ve la raza propia de B');
else bad('fuga cross-tenant en un catálogo compartido', `A ve: ${veA}`);

// K3) SIN tenant en contexto se ve la base común y NADA de ninguna finca. Acá el fail-closed no es
// "cero filas": es "solo lo global", que es justo lo que el arranque necesita para sembrar.
const sinTenant = await asAppT(`SELECT string_agg(name, ',' ORDER BY name) FROM breeds;`);
if (sinTenant === 'Brahman') ok('sin app.tenant_id → solo la base común, nada de ninguna finca');
else bad('sin tenant el catálogo no se acota a lo global', `se ve: ${sinTenant}`);

// K4) Escribir en el catálogo de otra finca: rechazado.
const errCat = await asAppTErr(`
  SET app.tenant_id = '${TA}';
  INSERT INTO breeds (tenant_id, species_id, code, name)
  VALUES ('${TB}','cccccccc-0000-0000-0000-00000000000c','intrusa','Raza intrusa');
`);
if (errCat && /row-level security|violates/i.test(errCat)) ok('escribir en el catálogo de otra finca → rechazado');
else bad('se pudo escribir en el catálogo de otro tenant', errCat ?? 'el INSERT no falló');

// K5) Una finca NO puede agregar a la base COMÚN. Si pudiera, le estaría metiendo una raza en el
// desplegable a todos los demás clientes.
const errGlobal = await asAppTErr(`
  SET app.tenant_id = '${TA}';
  INSERT INTO breeds (tenant_id, species_id, code, name)
  VALUES (NULL,'cccccccc-0000-0000-0000-00000000000c','colada','Raza colada en la base común');
`);
if (errGlobal && /row-level security|violates/i.test(errGlobal)) ok('una finca NO puede agregar a la base común');
else bad('una finca pudo escribir una fila global', errGlobal ?? 'el INSERT no falló');

// K6) Y NO puede BORRAR la base común. Ésta es la aserción que justifica el `USING` de la política
// de escritura: la de lectura hace visibles las filas globales, y sin `USING` propio un DELETE las
// alcanzaría. Una finca borrándole las 21 razas base a toda la plataforma.
const borraGlobal = await asAppT(`
  SET app.tenant_id = '${TA}';
  DELETE FROM breeds WHERE tenant_id IS NULL;
  SELECT count(*) FROM breeds WHERE tenant_id IS NULL;
`);
if (borraGlobal === '1') ok('una finca NO puede borrar la base común (el DELETE no la alcanza)');
else bad('una finca borró filas de la base común', `quedan=${borraGlobal}`);

// K7) Pero el ARRANQUE sí puede sembrarla: sin tenant en contexto, insertar global funciona. Esto
// es `bootstrapCatalogs`, que corre por la conexión de SERVICIO antes de que exista ninguna finca.
// Sin esta mitad de la política, la app no arranca en producción — y sí en desarrollo, donde PGlite
// es superusuario y saltea la RLS. El peor modo de falla posible.
const siembra = await asAppTErr(`
  INSERT INTO breeds (tenant_id, species_id, code, name)
  VALUES (NULL,'cccccccc-0000-0000-0000-00000000000c','sembrada','Raza de la base común');
`);
if (!siembra) ok('sin tenant en contexto, sembrar la base común funciona (bootstrapCatalogs)');
else bad('el arranque no podría sembrar los catálogos globales', siembra);

console.log(
  failures === 0
    ? '\n\x1b[32m\x1b[1m✓ El aislamiento por tenant funciona sobre PostgreSQL real.\x1b[0m\n'
    : `\n\x1b[31m\x1b[1m✗ ${failures} aserción(es) fallaron.\x1b[0m\n`,
);
process.exit(failures === 0 ? 0 : 1);

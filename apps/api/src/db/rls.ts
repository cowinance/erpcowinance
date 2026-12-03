/**
 * Aislamiento por tenant (RLS) — FUENTE ÚNICA de las tablas protegidas y de la política.
 *
 * Vive fuera de `DbService` porque lo consumen DOS caminos que deben aplicar EXACTAMENTE lo
 * mismo: el arranque de la app (PGlite en dev) y la verificación contra PostgreSQL real
 * (`npm run verify:rls`). Si esto se duplicara, la verificación podría pasar sobre políticas
 * distintas de las que corren en producción — justo lo que se quiere evitar.
 */

/** Tablas con la política estándar `tenant_isolation` sobre `app.tenant_id`. */
export const RLS_TABLES = [
  'companies',
  'farms',
  'animals',
  'animal_identifiers',
  'animal_breeds',
  'animal_events',
  // Movimientos de hacienda (P3): tabla-fact activa (recordMovement). Sin RLS quedaba fuera del
  // backstop tenant que tienen el resto de las tablas de hechos (aunque las queries ya filtran).
  'animal_movements',
  'weighings',
  'treatments',
  'vaccinations',
  'health_events',
  'health_plans',
  'mortalities',
  'breeding_events',
  'pregnancies',
  'calvings',
  'calving_offspring',
  'weanings',
  'repro_protocols',
  'repro_protocol_assignments',
  'repro_protocol_assignment_animals',
  'subscriptions',
  'inventory_categories',
  'inventory_items',
  'warehouses',
  'stock_movements',
  'stock_levels',
  'inventory_batches',
  // Comercial (C-1): maestro de socios + compras/ventas (tablas dormidas activadas).
  'business_partners',
  'partner_interactions',
  'opportunities',
  'opportunity_stage_events',
  'suppliers',
  'customers',
  'contacts',
  'price_lists',
  'purchases',
  'purchase_lines',
  'sales',
  'sale_lines',
  // Finanzas (F-1): libro mayor core (tablas dormidas activadas).
  'chart_of_accounts',
  'fiscal_periods',
  'cost_centers',
  'journal_entries',
  'journal_lines',
  // F-2: mapa de cuentas de posteo (k/v por company).
  'system_settings',
  // A3 (Configuración): banderas de funcionalidad por tenant (tabla dormida activada).
  'feature_flags',
  // F-3a: facturas (documento fiscal ligado a venta/compra).
  'invoices',
  // F-3b: pagos + imputaciones + cuentas bancarias.
  'payments',
  'payment_allocations',
  'bank_accounts',
  // N-1: raciones (fórmula + ingredientes de inventario).
  'rations',
  'ration_ingredients',
  // N-2: entregas de alimento a lote (consumo de stock).
  'feed_deliveries',
  // H-1: empleados (maestro de RRHH).
  'employees',
  // H-2: liquidaciones de sueldos.
  'payroll_runs',
  'payroll_items',
  // AG-1: cultivos (sobre paddocks).
  'crops',
  // AG-2: labores (consumo de insumos) + cosechas.
  'crop_operations',
  'harvests',
  // MQ-1: maquinaria (maestro).
  'machinery',
  // MQ-2: mantenimiento + combustible.
  'maintenance_records',
  'fuel_logs',
  // G-1: partidas de semen (pajuelas).
  'semen_batches',
  // G-2b: embriones + evaluaciones genéticas.
  'embryos',
  'genetic_evaluations',
  // T-1: guías de traslado de hacienda.
  'movement_guides',
  // T-2: certificaciones (polimórficas).
  'certifications',
  // BG-1: presupuestos (extensión de Finanzas).
  'budgets',
  'budget_lines',
  // FA-1: faena (res por animal).
  'carcass_records',
  // PG-1: pastoreo (rotación de lotes por potrero).
  'grazing_records',
  // TB-1: tambo — tanques + producción diaria por vaca.
  'milk_tanks',
  'milk_production_daily',
  // TB-2: entregas de leche + tests de calidad.
  'milk_deliveries',
  'milk_quality_tests',
  // WL-1: partes de trabajo (horas de empleado). El esquema traía su policy
  // dispersa sobre app.current_tenant; acá recibe la estándar sobre app.tenant_id.
  'work_logs',
  // LAB-1: laboratorio — maestro + muestras + resultados (tablas dormidas activadas).
  'labs',
  'lab_samples',
  'lab_results',
  'lots',
  'paddocks',
  'products_veterinary',
  // Sanidad E2: casos clínicos + su timeline.
  'clinical_cases',
  'clinical_case_events',
  // Sanidad E6: internaciones hospital/cuarentena.
  'health_admissions',
  'alerts',
  'alert_rules',
  'notifications',
  // notification_deliveries NO va acá: tiene política bespoke (tenant + excepción
  // app.job_scope='push_worker'), definida en la migración junto a la tabla (P7-3.b).
  'files',
  'attachments',
  'documents',
  'tasks',
  'task_events',
  'task_recurrences',
  'calendar_events',
  // user_role_assignments queda SIN RLS: el login resuelve el tenant del
  // usuario ANTES de tener contexto de tenant (plano de identidad). Su motivo, y el de TODA otra
  // tabla con `tenant_id` que no está en esta lista, se escribe abajo: en SHARED_CATALOG_TABLES
  // (catálogos con base común) o en RLS_EXEMPT_TABLES (sin política alguna).
  'sync_devices',
  'sync_changesets',
  'sync_conflicts',
  'sync_row_state',
  // import_rows: política estándar por tenant. import_batches NO va aquí: lleva
  // una política bespoke (tenant + excepción app.job_scope) en IMPORT_MIGRATION.
  'import_rows',

  // ── Dormidas: ningún servicio las escribe TODAVÍA (fases futuras) ──────────────────────
  // Se les da la política estándar igual. Motivo: el DDL canónico las deja con una policy sobre
  // `app.current_tenant` (deny-all para el rol de servicio), así que al activar el módulo el
  // síntoma sería un "no devuelve nada" desconcertante… o peor, alguien la desactiva sin
  // reemplazarla y quedan SIN aislamiento. Protegidas desde el día uno, activarlas no requiere
  // acordarse de nada. Si alguna necesitara acceso cross-tenant de un worker, será una excepción
  // explícita y documentada (como import_batches), no un descuido.
  'ai_conversations',
  'ai_messages',
  'image_analyses',
  'predictions',
  'blockchain_anchors',
  'verifiable_credentials',
  'api_keys',
  'webhooks',
  'webhook_deliveries',
  'integrations',
  'marketplace_listings',
  'marketplace_inquiries',
  'marketplace_media',
  'marketplace_transactions',
  'course_enrollments',
  'course_modules',
  'sensor_readings',
  'gps_positions',
  'geofences',
  'soil_analyses',
  'shearing_records',
  'storage_tanks',
  'cryo_canisters',
  'cryo_goblets',
  'cryo_straws',
  'repro_service_plans',
  'cryo_nitrogen_readings',
  'cryo_nitrogen_refills',
  'fiscal_series',
  'compliance_reports',
  'contracts',
  'audit_logs',
  'invitations',
  'devices',
  'assets',
  'billing_payments',
  'subscription_usage',
  'notification_preferences',
  'trace_events',
  // O-3: el registro de qué filas creó el hato de ejemplo. Aislada como todas — el borrado se
  // apoya en ella, y una fuga acá dejaría a un tenant borrando filas anotadas por otro.
  'onboarding_sample_rows',
  // Pruebas de calidad de semen: el resultado decide si una partida se puede usar, así que un
  // tenant no puede ver ni tocar las del otro.
  'semen_quality_checks',
];

/**
 * RLS activa y FORZADA (PGlite conecta como owner de las tablas; sin FORCE
 * el owner la saltea). La política compara tenant_id con la variable de
 * sesión app.tenant_id, que el interceptor de auth fija por request con
 * SET LOCAL dentro de la transacción. Sin variable → cero filas.
 *
 * Cada tabla recibe además un DROP de la policy `tenant_isolation_<tabla>` que trae el DDL
 * canónico: usa `current_setting('app.current_tenant')`, variable que la app NUNCA fija (usa
 * `app.tenant_id`), así que para un rol NO privilegiado equivale a DENY-ALL. Antes se borraba a
 * mano, tabla por tabla, al activar cada módulo (33 líneas sueltas acumuladas, y una trampa
 * esperando al siguiente); ahora va en el mismo template que crea la policy correcta, así no hay
 * nada que recordar. Las policies BESPOKE (import_batches, notification_deliveries) se llaman
 * `tenant_isolation` SIN sufijo y no están en esta lista → no se tocan.
 *
 * `only` acota a un subconjunto (mismo template, sin duplicarlo): lo usa `verify:rls`, que corre
 * sobre el DDL canónico y por eso no tiene las tablas que la app crea en migraciones de arranque.
 */
/**
 * El tenant de la sesión, como expresión SQL para las policies.
 *
 * **El `NULLIF` no es cosmético: sin él la app se cae en producción y no en desarrollo.**
 *
 * PostgreSQL NO "desfija" un GUC personalizado al terminar la transacción: después de un
 * `SET LOCAL app.tenant_id = …`, al cerrar la tx el parámetro vuelve a **cadena vacía**, no a
 * indefinido. Comprobado contra PostgreSQL 17:
 *
 *   antes de cualquier SET      → current_setting('app.tenant_id', true) = NULL   → NULL::uuid, OK
 *   después de un SET LOCAL     → current_setting('app.tenant_id', true) = ''     → ''::uuid, ERROR
 *
 * Con PGlite eso nunca se ve: hay UNA sola conexión y el arranque le fija un valor real. Con
 * PostgreSQL real hay un POOL, así que toda conexión que ya atendió una request autenticada queda
 * devolviendo `''` para siempre. Cualquier consulta posterior FUERA de una request —el worker de
 * importación, que sondea cada 2 segundos— toma una de esas conexiones y muere con
 * «invalid input syntax for type uuid: ""».
 *
 * Es exactamente el fallo que tenía trabado el workflow de Release: la API no terminaba de
 * levantar y `readyz` nunca respondía.
 *
 * `NULLIF(…, '')` devuelve NULL para la cadena vacía, y comparar contra NULL no da filas: sin
 * tenant no se ve nada, que es el fail-closed que se busca.
 */
const TENANT_GUC = `NULLIF(current_setting('app.tenant_id', true), '')::uuid`;

export function rlsMigration(only?: readonly string[]): string {
  const targets = only ? RLS_TABLES.filter((t) => only.includes(t)) : RLS_TABLES;
  return targets.map(
  (t) => `
      ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS tenant_isolation_${t} ON "${t}";
      DROP POLICY IF EXISTS tenant_isolation ON "${t}";
      CREATE POLICY tenant_isolation ON "${t}"
        USING (tenant_id = ${TENANT_GUC})
        WITH CHECK (tenant_id = ${TENANT_GUC});`,
  ).join('\n');
}

// ───────────────────────────────────────────────────────────────────────────────────────────────
// CATÁLOGOS CON BASE COMÚN — la política estándar no sirve, y no tener ninguna tampoco.
// ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Catálogos con `tenant_id` NULLABLE: NULL es la base común que siembra `bootstrapCatalogs`, y
 * cada finca puede agregar las suyas encima.
 *
 * **Por qué NO entran en RLS_TABLES.** La política estándar compara `tenant_id = app.tenant_id`, y
 * contra una fila con `tenant_id IS NULL` eso no da false: da NULL, que tampoco deja pasar la fila.
 * Aplicarla acá esconde la base común a TODO el mundo — 21 razas, 12 diagnósticos — y el síntoma
 * sería un desplegable vacío, no un error que alguien pueda buscar.
 *
 * **Por qué tampoco quedan SIN política, que es como estaban.** «Exenta» significaba literalmente
 * sin RLS. Una finca que agrega la raza «Mestizo Llanero» o el diagnóstico «Mal de cadera» la
 * escribe con su `tenant_id`, y cualquier consulta que se olvide del
 * `(tenant_id IS NULL OR tenant_id = $1)` devuelve también las de las otras fincas. El filtro
 * estaba puesto en casi todos los lugares que leen estas tablas, pero era convención, no motor: al
 * siguiente que las lea no lo frena nada. Y ya había uno que se lo olvidó — `requireRef` de
 * `semen.service`, que por filtrar de más rechazaba las 21 razas base con un 404.
 *
 * Comprobado sobre PostgreSQL real (`npm run verify:rls`), no deducido: sin política, el tenant A
 * ve la raza propia del tenant B y además puede BORRAR la base común de toda la plataforma. Con la
 * política estándar en su lugar, la base común desaparece y `bootstrapCatalogs` falla con
 * «new row violates row-level security policy»: la API no arranca.
 *
 * La forma que sí sirve son DOS políticas, y la separación es el punto:
 *
 *  · `shared_catalog_read` (FOR SELECT) deja ver la base común MÁS lo propio. Nunca lo de otra
 *    finca — que es lo único que cambia respecto de no tener política.
 *  · `shared_catalog_write` (FOR ALL) deja escribir SOLO filas propias, o filas globales cuando no
 *    hay tenant en contexto. Esa segunda mitad no es un agujero: es `bootstrapCatalogs`, que
 *    siembra la base común con `tenant_id` NULL por la conexión de SERVICIO en el arranque, antes
 *    de que exista contexto de ninguna finca. Sin esa cláusula el arranque se cae en producción y
 *    NO en desarrollo (PGlite conecta como superusuario y saltea la RLS), que es la peor forma de
 *    romperse. Y al revés: una sesión CON tenant no puede crear ni borrar filas globales, así que
 *    una finca no puede tocarle el catálogo a las demás.
 *
 * El `USING` de la de escritura no es redundante con su `WITH CHECK`: `USING` decide qué filas
 * puede ALCANZAR un UPDATE o un DELETE. Sin él, un `DELETE FROM breeds WHERE id = …` sobre una raza
 * global pasaría —la de lectura ya la hace visible— y una finca podría borrarle el catálogo a todas.
 *
 * `roles` tiene base común igual y NO está acá: se lee en el login, antes de que haya tenant. Ver
 * `RLS_EXEMPT_TABLES`.
 */
export const SHARED_CATALOG_TABLES = [
  // Extensibles por tenant y EN USO: `catalogs.service` las lista y deja agregar/borrar las
  // propias; `herd`, `health`, `lab` y `genetics` las leen con el filtro a mano.
  'breeds',
  'diagnoses',
  // Dormidas, con política desde el día uno por el mismo motivo que las dormidas de RLS_TABLES:
  // el día que alguien las use, el aislamiento ya está puesto y no depende de que se acuerde.
  // El propio DDL declara la intención: exchange_rates es «fuente central + overrides por tenant»
  // y market_prices son «precios de referencia» — base común con agregados de cada finca.
  'exchange_rates',
  'market_prices',
  // courses: capacitación publicada por Cowinance (global) más los cursos propios de cada finca.
  // `course_modules` y `course_enrollments` YA llevan la política estándar (su tenant_id no es
  // nullable), así que sin esto el curso era la única pieza del módulo sin aislar.
  'courses',
];

/**
 * Lo que una sesión puede ESCRIBIR en un catálogo compartido: lo propio, o lo global cuando no hay
 * tenant en contexto (el arranque). Ver el comentario de `SHARED_CATALOG_TABLES` para el porqué de
 * la segunda mitad.
 */
const CATALOG_WRITABLE = `(tenant_id = ${TENANT_GUC} OR (tenant_id IS NULL AND ${TENANT_GUC} IS NULL))`;

/**
 * Políticas de los catálogos compartidos. Convergente y con la misma firma que `rlsMigration()`
 * —incluido el `only` que usa `verify:rls`— porque se aplica en el mismo momento del arranque.
 */
export function sharedCatalogMigration(only?: readonly string[]): string {
  const targets = only ? SHARED_CATALOG_TABLES.filter((t) => only.includes(t)) : SHARED_CATALOG_TABLES;
  return targets
    .map(
      (t) => `
      ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS tenant_isolation_${t} ON "${t}";
      DROP POLICY IF EXISTS tenant_isolation ON "${t}";
      DROP POLICY IF EXISTS shared_catalog_read ON "${t}";
      CREATE POLICY shared_catalog_read ON "${t}" FOR SELECT
        USING (tenant_id IS NULL OR tenant_id = ${TENANT_GUC});
      DROP POLICY IF EXISTS shared_catalog_write ON "${t}";
      CREATE POLICY shared_catalog_write ON "${t}"
        USING ${CATALOG_WRITABLE}
        WITH CHECK ${CATALOG_WRITABLE};`,
    )
    .join('\n');
}

/**
 * Tablas con `tenant_id` que a propósito NO llevan NINGUNA política — ni la estándar ni la de
 * catálogo compartido.
 *
 * El motivo va acá, como dato y no como comentario, por dos razones: es lo que se mira al agregar
 * una tabla, y es lo que imprime el gate de cobertura (`scripts/audit-arch.mjs`) cuando una tabla
 * nueva con `tenant_id` no está clasificada. Antes esta lista vivía duplicada en el guardarraíl de
 * la suite, que es justo el error que el encabezado de este archivo advierte: dos copias de la
 * misma verdad, verificando cosas distintas.
 *
 * La lista es corta a propósito. «No la usa nadie todavía» NO es un motivo: las tablas dormidas
 * llevan política igual (ver el bloque de dormidas en `RLS_TABLES`).
 */
export const RLS_EXEMPT_TABLES: Record<string, string> = {
  user_role_assignments:
    'Plano de IDENTIDAD. El login lee esta tabla para resolver a qué finca pertenece el usuario, ' +
    'o sea ANTES de que exista un tenant con el que filtrar. La migración 0008 apaga la RLS que ' +
    'traía el DDL canónico justamente por esto: habilitada sin política también deniega todo, y ' +
    'en producción (rol no privilegiado) eso dejaba el login roto mientras en dev funcionaba.',
  roles:
    'Plano de IDENTIDAD, y además con base común (los 6 roles de sistema tienen tenant_id NULL). ' +
    'No va ni a RLS_TABLES ni a SHARED_CATALOG_TABLES: `assignmentsOf`/`assignmentOf` hacen JOIN ' +
    'con roles durante el login, sin tenant en contexto. Con cualquier política filtrante, un rol ' +
    'A MEDIDA (tenant_id del cliente, que es para lo que la columna es nullable) quedaría ' +
    'invisible en ese JOIN y la fila se caería: el usuario pasaría a «no tenés acceso». Hoy todos ' +
    'los roles son globales, así que la política no rompería nada HOY y explotaría el día que ' +
    'alguien use la función. Una mina así es peor que la exención.',
  auth_refresh_tokens:
    'Plano de IDENTIDAD, misma razón que user_role_assignments: el refresh se valida por `jti` ' +
    'antes de saber de qué finca es la sesión.',
  event_outbox:
    'La procesa un worker cross-tenant DESPUÉS del commit: no hay request ni tenant fijado, así ' +
    'que una política por tenant le devolvería cero filas y la bandeja no se drenaría nunca.',
};

// ───────────────────────────────────────────────────────────────────────────────────────────────
// PLANO DE PLATAFORMA — lectura cross-tenant para el panel del dueño de Cowinance.
// ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * El GUC que habilita la lectura global. Lo fija SOLO `PlatformDb` (módulo `platform`), con
 * `SET LOCAL` dentro de su propia transacción.
 *
 * Fail-closed en los dos estados posibles fuera de esa transacción, que es lo que lo hace seguro
 * en un POOL: antes de cualquier `SET` vale NULL (`NULL = 'on'` → NULL, no da filas) y después de
 * una transacción que lo fijó vuelve a cadena vacía (`'' = 'on'` → false). Es el mismo residuo que
 * obligó al `NULLIF` de `app.tenant_id` (ver TENANT_GUC), pero acá no hace falta: comparar contra
 * un literal ya descarta ambos casos sin castear nada.
 */
const PLATFORM_GUC = `current_setting('app.platform_read', true) = 'on'`;

/**
 * El GUC de ESCRITURA, separado del de lectura a propósito (fase 2).
 *
 * Podría haberse reusado `app.platform_read` para las policies de UPDATE y habría funcionado. No se
 * hizo porque entonces CUALQUIER consulta del panel —las decenas de lecturas del dashboard, los
 * listados, el detalle— correría con permiso de escritura latente, y un `UPDATE` escrito por error
 * en una ruta de lectura pasaría sin que nada lo frene.
 *
 * Con dos GUCs, escribir es una decisión explícita por transacción: solo `PlatformDb.write()` lo
 * fija, y solo lo usa el servicio de acciones. El resto del panel sigue sin poder escribir ni por
 * accidente.
 */
const PLATFORM_WRITE_GUC = `current_setting('app.platform_write', true) = 'on'`;

/**
 * Tablas de tenant que el panel de plataforma puede leer A TRAVÉS de los tenants.
 *
 * **Es una lista corta a propósito, y ese es el diseño.** La alternativa obvia —dejar leer las
 * ~150 de `RLS_TABLES`— convertiría al panel en una ventana a los datos operativos de cada finca:
 * historia sanitaria, precios de venta, sueldos. Nada de eso hace falta para administrar cuentas.
 *
 * El criterio para entrar acá es «¿lo necesita el negocio de Cowinance para operar la plataforma?»:
 * cuántas fincas hay, cuántos animales/usuarios/dispositivos tiene cada una (que es lo que se
 * factura), qué plan tiene y cuánto almacenamiento consume. Los CONTENIDOS quedan afuera.
 *
 * Consecuencia deliberada: la «actividad reciente» del detalle de organización se deriva de estas
 * tablas (últimas altas de animales, última subida de archivo, último sync, último login) y NO de
 * `animal_events`/`health_events`/`sales`. Es señal de si la cuenta está viva, no un espejo de la
 * finca. Agregar una tabla acá tiene que ser una decisión, no un descuido.
 */
export const PLATFORM_READ_TABLES = [
  'companies',
  'farms',
  'animals',
  'subscriptions',
  'subscription_usage',
  'billing_payments',
  'files',
  'sync_devices',
];

/**
 * Tablas de tenant que el panel puede MODIFICAR (fase 2). **Una sola, y con motivo.**
 *
 * Cambiar de plan es lo único que el panel necesita escribir dentro del plano de tenant. Las otras
 * dos acciones de la fase 2 —suspender una organización y bloquear a un usuario— no aparecen acá
 * porque `organizations` y `users` viven en el plano de IDENTIDAD: no tienen `tenant_id` y por eso
 * nunca tuvieron policy de aislamiento. Se escriben sin abrir nada.
 *
 * Todo lo demás sigue en `FOR SELECT`: `animals`, `files`, `farms`, `companies`,
 * `subscription_usage` y sobre todo `billing_payments` — el panel no toca dinero, y no por
 * convención sino porque el motor lo deniega.
 */
export const PLATFORM_WRITE_TABLES = ['subscriptions'];

/** Tablas del plano de plataforma: no son de tenant, y solo se ven con el GUC puesto. */
export const PLATFORM_TABLES = ['platform_admins', 'platform_audit_logs'];

/**
 * Policies del plano de plataforma. CONVERGENTE como `rlsMigration()`: se re-aplica en cada
 * arranque y se genera desde las listas de arriba, así agregar una tabla a `PLATFORM_READ_TABLES`
 * crea su policy sola.
 *
 * Dos formas distintas, y la diferencia importa:
 *
 *  · Sobre las tablas de TENANT se agrega una policy PERMISIVA `FOR SELECT`. Las permisivas se
 *    OR-ean, así que `tenant_isolation` queda intacta: una sesión de tenant sigue viendo lo suyo y
 *    nada más. Y al ser `FOR SELECT`, el panel **no puede escribir cross-tenant aunque el código
 *    lo intente** — `INSERT`/`UPDATE`/`DELETE` siguen pasando solo por `tenant_isolation`, que
 *    exige un `app.tenant_id` que el plano de plataforma nunca fija. La fase 1 es de solo lectura
 *    porque el motor no permite otra cosa, no porque los servicios se porten bien.
 *
 *  · Sobre las tablas PROPIAS del plano la policy es total (sin `FOR`), porque la bitácora sí se
 *    escribe. Ahí el aislamiento va al revés: sin el GUC no se ve ni se escribe nada, de modo que
 *    desde el ERP `platform_admins` y `platform_audit_logs` no existen.
 */
export function platformMigration(): string {
  const readOnly = PLATFORM_READ_TABLES.map(
    (t) => `
      DROP POLICY IF EXISTS platform_read ON "${t}";
      CREATE POLICY platform_read ON "${t}" FOR SELECT
        USING (${PLATFORM_GUC});`,
  );
  // Escritura: `FOR UPDATE` y nada más. Ni INSERT ni DELETE — el panel cambia el plan de una
  // suscripción existente; crear o borrar suscripciones es del flujo de facturación, no de acá.
  // La cláusula va en USING y en WITH CHECK: la primera decide qué fila puede tocar, la segunda
  // impide que la deje en un estado que no podría volver a ver.
  const writable = PLATFORM_WRITE_TABLES.map(
    (t) => `
      DROP POLICY IF EXISTS platform_write ON "${t}";
      CREATE POLICY platform_write ON "${t}" FOR UPDATE
        USING (${PLATFORM_WRITE_GUC})
        WITH CHECK (${PLATFORM_WRITE_GUC});`,
  );
  const own = PLATFORM_TABLES.map(
    (t) => `
      ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;
      ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;
      DROP POLICY IF EXISTS platform_only ON "${t}";
      CREATE POLICY platform_only ON "${t}"
        USING (${PLATFORM_GUC})
        WITH CHECK (${PLATFORM_GUC});`,
  );
  return [...readOnly, ...writable, ...own].join('\n');
}

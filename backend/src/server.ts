import { fileURLToPath } from 'node:url';
import { logEvent } from './http/diagnostics.ts';
import { createApp } from './app.ts';
import { ConfigurationError, readConfig } from './config.ts';
import { academicMode, academicTarget, verifyAcademicDatabase, verifyRuntimeRole } from './remote-config.ts';
import { readDatabaseConfig } from './db/config.ts';
import { verifyMigrations } from './db/migrations.ts';
import { createDatabasePool } from './db/pool.ts';
import type { Pool } from 'pg';
import { readAuthConfig } from './auth/config.ts';
import { AuthService } from './auth/service.ts';
import { createAuthRoutes } from './auth/http.ts';
import { createRoutes } from './http/routes.ts';
import { createCashierRoutes } from './cashiers/http.ts';
import { createProductRoutes } from './products/http.ts';
import { createStockRoutes } from './stock/http.ts';
import { createSaleRoutes } from './sales/http.ts';
import { createExpenseRoutes } from './expenses/http.ts';
import { createSummaryRoutes } from './summary/http.ts';
import { createListener, createWebRoutes, readListenerConfig } from './http/listener.ts';

let pool: Pool | undefined;
let databaseClosing: Promise<void> | undefined;
let stopQr = async () => {};
let rehearsalUntil: number | undefined;
let runQr: (() => void) | undefined;
function schedulePolling(tick:()=>Promise<{status:string}[]>,event:string,until=Infinity){
  let stopped=false,timer:ReturnType<typeof setTimeout>,running=Promise.resolve();
  const schedule=()=>{
    if(stopped || Date.now()>=until) return;
    timer=setTimeout(()=>{
      const start=performance.now();
      running=tick().then(results=>{
        for(const result of results) logEvent({event,result:result.status,durationMs:Math.round(performance.now()-start)});
      },()=>logEvent({event,result:'failed',durationMs:Math.round(performance.now()-start)})).finally(schedule);
    },1000);
    timer.unref();
  };
  runQr=schedule;
  stopQr=async()=>{stopped=true;clearTimeout(timer);await running;};
}
const closeDatabase = () => databaseClosing ??= stopQr().then(() => pool?.end());
try {
  const academic = process.argv[2] === '--academico-remoto';
  if (process.argv.slice(3).includes('--academico-remoto') || (academic && process.argv.length !== 3)) {
    throw new ConfigurationError(['ACADEMICO_REMOTO']);
  }
  if(!academic && process.env.SGCI_ACADEMIC_PAYMENTS!==undefined) throw new ConfigurationError(['MEDIOS']);
  const mode=academicMode(process.env);
  const academicHost = academic ? academicTarget(process.env, 'sgci_app') : null;
  const config = readConfig(process.env);
  const listenerConfig = readListenerConfig(process.env);
  pool = createDatabasePool(readDatabaseConfig(process.env));
  const recovery = await pool.query("SELECT current_setting('sgci.restore_quarantine',true) = 'on' AS held");
  if (recovery.rows[0].held) throw new ConfigurationError(['RESTORE_QUARANTINE']);
  await verifyMigrations(pool);
  const authConfig = readAuthConfig(process.env);
  const database = pool;
  const routes = createRoutes(() => database.query('SELECT 1'));
  const auth = new AuthService(pool, authConfig);
  routes.use(createAuthRoutes(auth));
  routes.use(createCashierRoutes(auth));
  routes.use(createProductRoutes(auth));
  routes.use(createStockRoutes(auth));
  if (academicHost && mode==='cash') {
    await verifyRuntimeRole(pool);
    await verifyAcademicDatabase(pool, academicHost);
  }
  const assisted = academic || process.argv[2] === '--fiscal-asistida';
  const combinedQr = assisted && process.argv[3] === '--qr-local' && process.argv.length === 5;
  if (assisted && process.argv.length !== 3 && !combinedQr) throw new ConfigurationError(['MEDIOS']);
  if (!assisted && process.argv.slice(3).includes('--fiscal-asistida')) throw new ConfigurationError(['MEDIOS']);
  const installation = await pool.query("SELECT to_regclass('sgci.assisted_installation') IS NOT NULL AS assisted");
  if (assisted !== installation.rows[0].assisted) throw new ConfigurationError(['FISCAL_ASISTIDA']);
  const unified = process.argv[2] === '--demo-unificada';
  const demoDb = process.env.PGDATABASE==='sgci_demo_unificada_test' || process.env.PGUSER==='sgci_demo_runtime';
  if(unified!==demoDb || unified && (listenerConfig.webDirectory || process.env.SGCI_TEST_ALLOW_RESET ||
      process.env.AUTH_TRUSTED_PROXY || process.env.PGSSLMODE!=='disable')) throw new ConfigurationError(['DEMO_UNIFICADA']);
  const fiscalMode = unified || process.argv[2] === '--fiscal-local';
  let fiscal;
  if (fiscalMode) {
    if (config.environment !== 'test' || config.host !== '127.0.0.1' || process.env.PGHOST !== '127.0.0.1' ||
        process.env.PGDATABASE !== (unified?'sgci_demo_unificada_test':'sgci_fiscal_local_test') ||
        process.env.PGUSER !== (unified?'sgci_demo_runtime':'sgci_fiscal_runtime') ||
        authConfig.trustedProxy || authConfig.webOrigin !== 'http://127.0.0.1:' + config.port) throw new ConfigurationError(['FISCAL_LOCAL']);
    await pool.query('SELECT sgci.fiscal_guard()');
    const { FiscalLocal, fiscalRoutes } = await import('./fiscal/local.ts');
    fiscal = new FiscalLocal(pool,undefined,unified);
    if(unified){
      const {unifiedDemo}=await import('./payments/demo-unified.ts');
      const demo=await unifiedDemo(auth,fiscal);
      routes.use(demo.router);
      schedulePolling(demo.tick,'demo_poll');
    }
    routes.use(fiscalRoutes(auth,fiscal));
  } else if (process.env.PGUSER === 'sgci_fiscal_runtime' || process.env.PGDATABASE === 'sgci_fiscal_local_test') {
    throw new ConfigurationError(['FISCAL_LOCAL']);
  }
  const trainingFiscalDb=process.env.PGDATABASE==='sgci_fiscal_asistida_test' || process.env.PGUSER==='sgci_asistida_runtime';
  if(trainingFiscalDb && !assisted) throw new ConfigurationError(['FISCAL_ASISTIDA']);
  let assistedReader;
  if (assisted) {
    const guard=await pool.query(`SELECT to_regclass('sgci.fiscal_sources') IS NULL AS separate, training,
      to_jsonb(i)->>'academic_host' AS endpoint,
      EXISTS(SELECT FROM pg_constraint WHERE conname='assisted_document_origin' AND contype='f' AND convalidated
        AND conrelid='sgci.assisted_documents'::regclass AND confrelid='sgci.assisted_installation'::regclass) AS origin_checked
      FROM sgci.assisted_installation i`);
    if(guard.rowCount!==1 || guard.rows[0].endpoint !== academicHost || (academic && !guard.rows[0].training) ||
       !guard.rows[0].separate || !guard.rows[0].origin_checked || ((trainingFiscalDb || combinedQr) && !guard.rows[0].training) ||
       guard.rows[0].training && !academic && (config.environment!=='test' || config.host!=='127.0.0.1' || process.env.PGHOST!=='127.0.0.1' ||
       process.env.AUTH_TRUSTED_PROXY || process.env.SGCI_TEST_ALLOW_RESET ||
       process.env.PGDATABASE!==(combinedQr?'sgci_qr_local_test':'sgci_fiscal_asistida_test') ||
       process.env.PGUSER!==(combinedQr?'sgci_qr_runtime':'sgci_asistida_runtime'))) throw new ConfigurationError(['FISCAL_ASISTIDA']);
    const {assistedRoutes,assistedSaleReader}=await import('./fiscal/assisted.ts');
    routes.use(assistedRoutes(auth));
    assistedReader=assistedSaleReader(pool,mode);
    if(academicHost && mode!=='cash'){
      const {academicPayments}=await import('./payments/local-scope.ts');
      const demo=await academicPayments(auth,academicHost,mode);
      routes.use(demo.router);
      schedulePolling(demo.tick,'demo_poll');
    }
    routes.get('/fiscal/environment', (_req, res) => res.json({
      training: guard.rows[0].training, simulatedQr: combinedQr || mode!=='cash',
      ...(mode!=='cash' && {simulatedPoint:true,academicPayments:mode}), ...(academic && { academicRemote: true }),
    }));
    listenerConfig.webDirectory ??= fileURLToPath(new URL('../../web/dist/fiscal-asistida/',import.meta.url));
  }
  const simulated = combinedQr || process.argv[2] === '--qr-local';
  const qrLocal = simulated || process.argv[2] === '--qr-preview' || process.argv[2] === '--qr-sandbox';
  if (qrLocal && (config.host !== '127.0.0.1' || config.environment !== 'test' ||
      process.env.PGDATABASE !== (simulated ? 'sgci_qr_local_test' : 'sgci_qr_acceptance_test') || process.env.PGHOST !== '127.0.0.1' ||
      process.env.PGUSER !== 'sgci_qr_runtime' || process.env.SGCI_TEST_ALLOW_RESET || process.env.AUTH_TRUSTED_PROXY ||
      authConfig.webOrigin !== 'http://127.0.0.1:' + config.port)) {
    throw new ConfigurationError(['QR_SANDBOX']);
  }
  if (simulated || process.argv[2] === '--qr-sandbox') {
    const { openQrSandbox } = await import('./payments/qr-sandbox.ts');
    const { createQrSales } = await import('./payments/qr-sales.ts');
    const sandbox = simulated ? await (await import('./payments/qr-local.ts')).openQrLocal(pool,process.argv[combinedQr ? 4 : 3] ?? '') : await openQrSandbox(pool, process.argv[3] ?? '', process.argv[4] ?? '');
    const qr = await createQrSales(auth, sandbox, Date.now, simulated, assistedReader);
    routes.use(qr.router);
    if (simulated && !combinedQr) rehearsalUntil = qr.until;
    schedulePolling(qr.tick,'qr_poll',qr.until);
  }
  routes.use(createSaleRoutes(auth,fiscal??assistedReader));
  routes.use(createExpenseRoutes(auth));
  routes.use(createSummaryRoutes(auth));
  const web = assisted ? listenerConfig.webDirectory : unified ? fileURLToPath(new URL('../../web/dist/demo-unificada/',import.meta.url)) : simulated ? fileURLToPath(new URL('../../web/dist/qr-local/',import.meta.url)) : fiscalMode ? fileURLToPath(new URL('../../web/dist/fiscal-local/',import.meta.url)) : qrLocal ? fileURLToPath(new URL('../../web/dist/', import.meta.url)) : listenerConfig.webDirectory;
  const app = createApp(routes, undefined, await createWebRoutes(web), authConfig, true);
  app.set('env', config.environment);
  const server = (await createListener(app, listenerConfig)).listen(config.port, config.host);
  server.once('listening', () => {
    runQr?.();
    console.info('Servidor HTTP iniciado.');
  });
  server.once('error', () => {
    console.error('No se pudo iniciar el servidor HTTP.');
    process.exitCode = 1;
    void closeDatabase();
  });
  const expiry = rehearsalUntil === undefined ? undefined : setTimeout(() => server.close(), Math.max(0,rehearsalUntil-Date.now()));
  expiry?.unref();
  server.once('close', () => { clearTimeout(expiry); void closeDatabase(); });
  const stop = () => {
    server.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error: unknown) {
  console.error(error instanceof ConfigurationError ? error.message : 'No se pudo iniciar el servidor HTTP.');
  process.exitCode = 1;
  await closeDatabase();
}

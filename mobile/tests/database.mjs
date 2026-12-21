// Native E2E fixture only; never imported by the application.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { applyMigrations } from '../../backend/src/db/migrations.ts';
import { hashPassword } from '../../backend/src/auth/password.ts';
const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url));
const { Pool } = requireBackend('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  const appUser = process.env.PGUSER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  assert.notEqual(appUser, process.env.SGCI_E2E_DB_USER);
  pool = new Pool({ user: process.env.SGCI_E2E_DB_USER, password: process.env.SGCI_E2E_DB_PASSWORD });
  const action = process.argv[2];
  if (action === 'prepare') {
    await applyMigrations(pool);
    await pool.query('TRUNCATE sgci.external_incident_resolutions,sgci.external_refund_evidence,sgci.external_reconciliation,sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,sgci.external_poll_accounts,sgci.external_incidents,sgci.external_checks,sgci.external_occupancy,sgci.external_dispatch,sgci.external_orders,sgci.expenses, sgci.refunds, sgci.payments, sgci.sale_lines, sgci.sale_revisions, sgci.sales, sgci.stock_movements, sgci.stock_adjustments, sgci.products');
    await pool.query('DELETE FROM sgci.sessions');
    await pool.query('DELETE FROM sgci.login_limits');
    await pool.query('DELETE FROM sgci.users');
    const password = randomBytes(20).toString('hex');
    const hash = await hashPassword(password);
    await pool.query(`INSERT INTO sgci.users(id,username,display_name,password_hash,role) VALUES
      ($1,'mobile.admin','Administrador de prueba',$3,'ADMINISTRADOR'),
      ($2,'mobile.cajero','Cajero de prueba',$3,'CAJERO')`, [randomUUID(), randomUUID(), hash]);
    await pool.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
    await pool.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.products, sgci.stock_adjustments, sgci.stock_movements TO "${appUser}"`);
    await pool.query(`GRANT INSERT(id,code,name,description,price,minimum_stock), UPDATE(code,name,description,price,minimum_stock,active) ON sgci.products TO "${appUser}"`);
    await pool.query(`GRANT INSERT(id,product_id,responsible_id,product_code,product_name,username,display_name,previous_stock,expected_version,counted_stock,reason) ON sgci.stock_adjustments TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.confirm_stock_adjustment(uuid,uuid) TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.expenses TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric),sgci.record_expense(uuid,uuid,date,text,numeric,text),sgci.void_expense(uuid,uuid,boolean) TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid),
      sgci.start_cash_payment(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),
      sgci.consolidate_cash_sale(uuid,uuid),sgci.record_cash_consolidation_failure(uuid,uuid,uuid),
      sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean),sgci.resolve_cash_sale(uuid,uuid,uuid),
      sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text),
      sgci.cancel_refunded_sale(uuid,uuid,uuid,uuid,uuid,boolean) TO "${appUser}"`);
    process.stdout.write(JSON.stringify({ password }));
  } else if (action === 'products') {
    // Deterministic ordering lets the native suite traverse a full 100-row page.
    await pool.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active)
      SELECT ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
        'P' || lpad(n::text,3,'0'), 'Producto ' || lpad(n::text,3,'0'),
        CASE WHEN n=1 THEN 'Descripción de prueba compartida entre Web y Mobile.' ELSE '' END,
        1234.56, CASE WHEN n=2 THEN 5 ELSE 0 END,
        CASE WHEN n=1 THEN 0 WHEN n=2 THEN 5 ELSE 10 END, n<>3
      FROM generate_series(1,102) n`);
  } else if (action === 'empty') {
    await pool.query('TRUNCATE sgci.external_incident_resolutions,sgci.external_refund_evidence,sgci.external_reconciliation,sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,sgci.external_poll_accounts,sgci.external_incidents,sgci.external_checks,sgci.external_occupancy,sgci.external_dispatch,sgci.external_orders,sgci.refunds, sgci.payments, sgci.sale_lines, sgci.sale_revisions, sgci.sales, sgci.stock_movements, sgci.stock_adjustments, sgci.products');
  } else if (action === 'balances') {
    const result = await pool.query(`SELECT code,stock,active,
      (SELECT count(*)::int FROM sgci.stock_movements) AS movements,
      (SELECT count(*)::int FROM sgci.stock_adjustments) AS adjustments FROM sgci.products ORDER BY id`);
    process.stdout.write(JSON.stringify(result.rows));
  } else if (action === 'expire') {
    await pool.query("UPDATE sgci.sessions SET created_at=clock_timestamp()-interval '31 minutes', last_seen_at=clock_timestamp()-interval '30 minutes'");
  } else if (action === 'deactivate' || action === 'activate') {
    await pool.query("UPDATE sgci.users SET active=$1 WHERE username='mobile.cajero'", [action === 'activate']);
  } else if (action === 'inspect') {
    const result = await pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked,
      count(*) FILTER (WHERE channel <> 'MOBILE')::int AS other_channels FROM sgci.sessions`);
    process.stdout.write(JSON.stringify(result.rows[0]));
  } else throw new Error('Unknown fixture action');
} catch { console.error('No se pudo preparar la base desechable Mobile.'); process.exitCode = 1; }
finally { await pool?.end(); }

// Runs only against an explicitly disposable database, outside the browser bundle.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { applyMigrations } from '../../../backend/src/db/migrations.ts';
import { hashPassword } from '../../../backend/src/auth/password.ts';
import { StockService } from '../../../backend/src/stock/service.ts';
import { SaleService } from '../../../backend/src/sales/service.ts';

const requireBackend = createRequire(new URL('../../../backend/package.json', import.meta.url));
const { Pool } = requireBackend('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  assert.notEqual(process.env.SGCI_E2E_DB_USER, process.env.PGUSER);
  const appUser = process.env.PGUSER ?? '';
  assert.match(appUser, /^sgci_[a-z0-9_]+$/);
  pool = new Pool({ user: process.env.SGCI_E2E_DB_USER, password: process.env.SGCI_E2E_DB_PASSWORD, max: 1 });
  const action = process.argv[2];
  if (action === 'prepare') {
    await applyMigrations(pool);
    // Disposable fixture reset only; product deletion remains forbidden in the application.
    await pool.query('TRUNCATE sgci.expenses, sgci.refunds, sgci.payments, sgci.sale_lines, sgci.sale_revisions, sgci.sales, sgci.stock_movements, sgci.stock_adjustments, sgci.products');
    await pool.query('DELETE FROM sgci.sessions');
    await pool.query('DELETE FROM sgci.login_limits');
    await pool.query('DELETE FROM sgci.users');
    const password = randomBytes(24).toString('base64url');
    const hash = await hashPassword(password);
    await pool.query(`INSERT INTO sgci.users (id, username, display_name, password_hash, role) VALUES
      ($1, 'e2e.admin', 'Administrador de prueba', $3, 'ADMINISTRADOR'),
      ($2, 'e2e.cajero', 'Cajero de prueba', $3, 'CAJERO')`, [randomUUID(), randomUUID(), hash]);
    await pool.query(`GRANT USAGE ON SCHEMA sgci TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.users, sgci.schema_migrations TO "${appUser}"`);
    await pool.query(`GRANT UPDATE(id) ON sgci.users TO "${appUser}"`);
    await pool.query(`GRANT INSERT(id,username,display_name,password_hash), UPDATE(username,display_name,active,password_hash) ON sgci.users TO "${appUser}"`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE ON sgci.sessions, sgci.login_limits TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.products TO "${appUser}"`);
    await pool.query(`GRANT INSERT(id,code,name,description,price,minimum_stock,barcode), UPDATE(code,name,description,price,minimum_stock,active,barcode) ON sgci.products TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.stock_adjustments, sgci.stock_movements TO "${appUser}"`);
    await pool.query(`GRANT INSERT(id,product_id,responsible_id,product_code,product_name,username,display_name,previous_stock,expected_version,counted_stock,reason) ON sgci.stock_adjustments TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.confirm_stock_adjustment(uuid,uuid) TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid),
      sgci.start_cash_payment(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),
      sgci.consolidate_cash_sale(uuid,uuid),sgci.record_cash_consolidation_failure(uuid,uuid,uuid),
      sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean),sgci.resolve_cash_sale(uuid,uuid,uuid),
      sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text),
      sgci.cancel_refunded_sale(uuid,uuid,uuid,uuid,uuid,boolean) TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.expenses TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric),sgci.void_expense(uuid,uuid,boolean) TO "${appUser}"`);
    process.stdout.write(JSON.stringify({ password }));
  } else if (action === 'expenses-pages') {
    const actor = (await pool.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id;
    for (let n = 1; n <= 101; n++) {
      await pool.query('SELECT sgci.record_expense($1,$2,$3,$4,$5)', [actor,
        `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`, '2024-02-29', `Gasto ${n}`, '0.10']);
    }
  } else if (action === 'expenses-total') {
    const result = await pool.query('SELECT count(*)::integer count, coalesce(sum(amount) FILTER (WHERE voided_at IS NULL),0.00)::text total FROM sgci.expenses');
    process.stdout.write(JSON.stringify(result.rows[0]));
  } else if (action === 'products') {
    await pool.query(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock,stock,active) VALUES
      ('00000000-0000-0000-0000-000000000001','ACT-01','Producto activo','Descripción de prueba',1234.50,3,7,true),
      ('00000000-0000-0000-0000-000000000002','INA-01','Producto inactivo','Historia conservada',15.20,0,5,false)`);
  } else if (action === 'products-pages') {
    await pool.query(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock)
      SELECT ('10000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,
      'P-' || lpad(n::text,3,'0'), 'Producto ' || n, '', 1.25, 0 FROM generate_series(1,101) n`);
  } else if (action === 'stock-history') {
    const actor = (await pool.query("SELECT id,username,display_name FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0];
    const principal = { userId: actor.id, username: actor.username, displayName: actor.display_name, role: 'ADMINISTRADOR', channel: 'WEB', expiresAt: new Date(Date.now() + 60000) };
    const stock = new StockService(pool);
    for (let n = 1; n <= 101; n++) {
      const review = await stock.review(principal, '00000000-0000-0000-0000-000000000001', { count: 7 + n, reason: `Conteo histórico ${n}` });
      await stock.confirm(principal, review.id, { confirmed: true });
    }
  } else if (action === 'sales-pages' || action === 'sale-lines') {
    const actor = (await pool.query("SELECT id,username,display_name FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0];
    const principal = { userId: actor.id, username: actor.username, displayName: actor.display_name, role: 'ADMINISTRADOR', channel: 'WEB', expiresAt: new Date(Date.now() + 60000) };
    const sales = new SaleService(pool);
    if (action === 'sales-pages') {
      for (let n = 0; n < 101; n++) await sales.create(principal, { id: randomUUID(), items: [{ productId: '00000000-0000-0000-0000-000000000001', quantity: 1 }] });
    } else {
      const products = (await pool.query(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock,stock)
        SELECT ('10000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid, 'L-' || lpad(n::text,3,'0'), 'Renglón ' || n, '', 1.25, 0, 3
        FROM generate_series(1,101) n RETURNING id`)).rows;
      const sale = await sales.create(principal, { id: randomUUID(), items: products.map(p => ({ productId: p.id, quantity: 1 })) });
      process.stdout.write(JSON.stringify({ id: sale.id }));
    }
  } else if (action === 'hide-product') {
    await pool.query("UPDATE sgci.products SET active=false WHERE code='ACT-01'");
  } else if (action === 'deactivate') {
    await pool.query("UPDATE sgci.users SET active = false WHERE username = 'e2e.cajero'");
  } else if (action === 'expire-idle') {
    await pool.query("UPDATE sgci.sessions SET created_at = clock_timestamp() - interval '31 minutes', last_seen_at = clock_timestamp() - interval '30 minutes'");
  } else if (action === 'expire-absolute') {
    await pool.query("UPDATE sgci.sessions SET created_at = clock_timestamp() - interval '8 hours', expires_at = clock_timestamp() - interval '1 second'");
  } else throw new Error('Unsupported fixture action');
} catch {
  // Never print connection details, generated credentials or SQL values.
  process.stderr.write('No se pudo preparar/modificar la base desechable E2E. Revisar la configuración documentada.\n');
  process.exitCode = 1;
} finally { await pool?.end(); }

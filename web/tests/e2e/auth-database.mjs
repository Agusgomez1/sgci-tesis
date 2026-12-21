// Runs only against an explicitly disposable database, outside the browser bundle.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { applyMigrations } from '../../../backend/src/db/migrations.ts';
import { hashPassword } from '../../../backend/src/auth/password.ts';
import { StockService } from '../../../backend/src/stock/service.ts';
import { SaleService } from '../../../backend/src/sales/service.ts';
import { CashService } from '../../../backend/src/sales/cash.ts';
import { CashierService } from '../../../backend/src/cashiers/service.ts';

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
    const qrInstalled = (await pool.query("SELECT to_regclass('sgci.qr_campaign_orders') IS NOT NULL AS installed")).rows[0].installed;
    const qrTables = qrInstalled ? 'sgci.qr_campaign_orders,sgci.qr_campaigns,' : '';
    await pool.query('TRUNCATE '+qrTables+'sgci.external_incident_resolutions,sgci.external_refund_evidence,sgci.external_reconciliation,sgci.external_adapter_state,sgci.external_command_attempts,sgci.external_poll_schedule,sgci.external_poll_accounts,sgci.external_incidents,sgci.external_checks,sgci.external_occupancy,sgci.external_dispatch,sgci.external_orders,sgci.expenses, sgci.refunds, sgci.payments, sgci.sale_lines, sgci.sale_revisions, sgci.sales, sgci.stock_movements, sgci.stock_adjustments, sgci.products');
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
    await pool.query(`GRANT SELECT ON sgci.sales,sgci.sale_revisions,sgci.sale_lines,sgci.payments,sgci.refunds,sgci.external_orders,sgci.external_checks,sgci.external_dispatch,sgci.external_occupancy,sgci.external_incidents,sgci.external_poll_schedule TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.prepare_sale(uuid,uuid,uuid,jsonb),sgci.fix_sale_for_collection(uuid,uuid,uuid),
      sgci.start_cash_payment(uuid,uuid,uuid),sgci.receive_cash_payment(uuid,uuid,uuid,boolean),
      sgci.consolidate_cash_sale(uuid,uuid),sgci.record_cash_consolidation_failure(uuid,uuid,uuid),
      sgci.cancel_sale(uuid,uuid,uuid,uuid,boolean),sgci.resolve_cash_sale(uuid,uuid,uuid),
      sgci.record_refund(uuid,uuid,uuid,numeric,date,text,boolean,text,text),
      sgci.cancel_refunded_sale(uuid,uuid,uuid,uuid,uuid,boolean) TO "${appUser}"`);
    await pool.query(`GRANT SELECT ON sgci.expenses TO "${appUser}"`);
    await pool.query(`GRANT EXECUTE ON FUNCTION sgci.record_expense(uuid,uuid,date,text,numeric),sgci.record_expense(uuid,uuid,date,text,numeric,text),sgci.void_expense(uuid,uuid,boolean) TO "${appUser}"`);
    process.stdout.write(JSON.stringify({ password }));
  } else if (action === 'external-payments') {
    const { seedExternalSales } = await import('../../../backend/tests/fixtures/external-sales.mjs');
    const actor = (await pool.query("SELECT id FROM sgci.users WHERE username='e2e.admin'")).rows[0].id;
    process.stdout.write(JSON.stringify(await seedExternalSales(pool,actor)));
  } else if (action === 'expenses-pages') {
    const actor = (await pool.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id;
    for (let n = 1; n <= 101; n++) {
      await pool.query('SELECT sgci.record_expense($1,$2,$3,$4,$5)', [actor,
        `10000000-0000-0000-0000-${String(n).padStart(12, '0')}`, '2024-02-29', `Gasto ${n}`, '0.10']);
    }
  } else if (action === 'expense-tables') {
    const actor=(await pool.query("SELECT id FROM sgci.users WHERE role='ADMINISTRADOR'")).rows[0].id;
    for(let n=1;n<=451;n++) {
      const id=`10000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
      await pool.query('SELECT sgci.record_expense($1,$2,$3,$4,$5)',[actor,id,n<=250?'2024-02-29':'2024-03-01',
        n<=250?`${n%2?'Café':'Cafe\u0301'} insumo ${String(n).padStart(3,'0')}`:`Otros insumos ${n}`,'1.25']);
      if(n<=125)await pool.query('SELECT sgci.void_expense($1,$2,true)',[actor,id]);
    }
  } else if (action === 'expenses-total') {
    const result = await pool.query('SELECT count(*)::integer count, coalesce(sum(amount) FILTER (WHERE voided_at IS NULL),0.00)::text total FROM sgci.expenses');
    process.stdout.write(JSON.stringify(result.rows[0]));
  } else if (action === 'products') {
    await pool.query(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock,stock,active) VALUES
      ('00000000-0000-0000-0000-000000000001','ACT-01','Producto activo','Descripción de prueba',1234.50,3,7,true),
      ('00000000-0000-0000-0000-000000000002','INA-01','Producto inactivo','Historia conservada',15.20,0,5,false)`);
  } else if (action === 'products-pages' || action === 'products-search') {
    await pool.query(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock)
      SELECT ('10000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,
      'P-' || lpad(n::text,$2::integer,'0'), 'Producto ' || n, '', 1.25, 0 FROM generate_series(1,$1::integer) n`, [action === 'products-search' ? 1201 : 101, action === 'products-search' ? 4 : 3]);
  } else if (action === 'products-tables') {
    await pool.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock,active,barcode)
      SELECT ('10000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,
        'TAB-' || lpad(n::text,3,'0'),'Artículo ' || n,
        CASE WHEN n%2=0 THEN 'Café especial' ELSE $1 END,1.25,2,CASE WHEN n<=107 THEN 2 ELSE 3 END,n<=120,
        '00AbC' || lpad(n::text,3,'0') FROM generate_series(1,125) n`, ['Cafe\u0301 especial']);
    await pool.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      SELECT ('00000000-0000-0000-0000-' || lpad(n::text,12,'0'))::uuid,
        'BASE-' || lpad(n::text,3,'0'),'Producto ' || n,'Sin selección',1.25,0,3 FROM generate_series(1,201) n`);
  } else if (action === 'stock-tables') {
    const cashierId=(await pool.query("SELECT id FROM sgci.users WHERE role='CAJERO'")).rows[0].id;
    const cashiers=new CashierService(pool);await cashiers.edit(cashierId,{username:'e2e.cajero',displayName:'José Ñandú'});
    const users=(await pool.query('SELECT id,username,display_name,role FROM sgci.users')).rows;
    const actor=role=>{const u=users.find(u=>u.role===role);return {userId:u.id,username:u.username,displayName:u.display_name,role,
      channel:'WEB',expiresAt:new Date(Date.now()+60000)};};
    const admin=actor('ADMINISTRADOR'),cashier=actor('CAJERO');const stock=new StockService(pool),sales=new SaleService(pool),cash=new CashService(pool);
    const productId='00000000-0000-0000-0000-000000000001';
    const adjust=async(count,reason,id=productId)=>{const r=await stock.review(admin,id,{count,reason});await stock.confirm(admin,r.id,{confirmed:true});};
    await adjust(500,'Saldo inicial');
    for(let n=0;n<125;n++){
      const sale=await sales.create(cashier,{id:randomUUID(),items:[{productId,quantity:1}]});
      const started=await cash.start(cashier,sale.id,{revisionId:sale.revisionId,accepted:true});
      const paid=await cash.receive(cashier,sale.id,{paymentId:started.payment.id,received:true});assert.equal(paid.state,'CONFIRMADA');
    }
    for(let n=0;n<125;n++)await adjust(n%2?375:376,`${n%2?'Cafe\u0301':'Café'} contado ${String(n+1).padStart(3,'0')}`);
    await adjust(11,'Otro producto','00000000-0000-0000-0000-000000000002');
    await cashiers.edit(cashierId,{username:'e2e.nueva',displayName:'Responsable actual'});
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
  } else if (action === 'cash-approved-only') {
    // Model the durable receipt before consolidation, using the real SQL operation.
    const payment = (await pool.query('SELECT id,sale_id,responsible_id FROM sgci.payments WHERE state=\'PENDIENTE\'')).rows;
    assert.equal(payment.length, 1);
    await pool.query('SELECT sgci.receive_cash_payment($1,$2,$3,true)', [payment[0].responsible_id, payment[0].sale_id, payment[0].id]);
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

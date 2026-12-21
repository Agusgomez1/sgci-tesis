import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { hashPassword } from '../../src/auth/password.ts';

// A newly allocated test database is required. Never drop or reset an existing schema.
export async function prepare(pool, users, products, sales, expenses, password, appRole) {
  assert.equal((await pool.query("SELECT to_regnamespace('sgci') AS existing")).rows[0].existing, null);
  await applyMigrations(pool);
  assert.match(appRole, /^sgci_[a-z0-9_]+$/);
  await pool.query((await readFile(new URL('../../permissions.sql',import.meta.url),'utf8')).replaceAll(':"app_role"', '"'+appRole+'"'));
  await createInitialAdministrator(pool, 'cp18.admin', 'CP18 Administración', password);
  const admin = (await pool.query("SELECT id FROM sgci.users WHERE username='cp18.admin'")).rows[0].id;
  await pool.query("INSERT INTO sgci.users(id,username,display_name,password_hash) SELECT gen_random_uuid(),'cp18.caja'||n,'Caja '||n,$2 FROM generate_series(1,$1::int) n", [users-1,await hashPassword(password)]);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='180s'");
    await client.query("INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) SELECT gen_random_uuid(),'CP-'||n,'Producto '||n,'',0.10,0,1000 FROM generate_series(1,$1::int) n",[products]);
    await client.query(`CREATE TEMP TABLE fixture ON COMMIT DROP AS SELECT n,gen_random_uuid() id,gen_random_uuid() revision
      FROM generate_series(1,$1::int) n`,[sales]);
    await client.query(`INSERT INTO sgci.sales(id,responsible_id,username,display_name,current_revision_id)
      SELECT f.id,u.id,u.username,u.display_name,f.revision FROM fixture f CROSS JOIN sgci.users u WHERE u.id=$1`,[admin]);
    await client.query('INSERT INTO sgci.sale_revisions(id,sale_id,total,reviewed_at) SELECT revision,id,0.50,now() FROM fixture');
    await client.query(`INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
      SELECT f.revision,p.id,p.code,p.name,'',1,p.price,p.price FROM fixture f CROSS JOIN generate_series(0,4) k
      JOIN sgci.products p ON true WHERE p.code='CP-'||(1+(((f.n-1)*5+k)%$1::int))`,[products]);
    // Exercise summary over positive and pending sales with actual cash/stock invariants.
    await client.query(`DO $$ DECLARE s record; actor uuid; pay uuid; BEGIN
      SELECT id INTO actor FROM sgci.users WHERE username='cp18.admin';
      FOR s IN SELECT * FROM fixture WHERE n%100=0 LOOP
        PERFORM sgci.start_cash_payment(actor,s.id,s.revision);
        SELECT id INTO pay FROM sgci.payments WHERE sale_id=s.id;
        PERFORM sgci.receive_cash_payment(actor,s.id,pay,true);
        PERFORM sgci.consolidate_cash_sale(actor,s.id);
      END LOOP;
    END $$`);
    await client.query("SELECT sgci.record_expense($1,gen_random_uuid(),(now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,'Gasto ficticio '||n,1.25) FROM generate_series(1,$2::int) n",[admin,expenses]);
    await client.query('COMMIT');
  } catch(error) { await client.query('ROLLBACK'); throw error; } finally {client.release();}
  for (const table of ['products','sales','sale_revisions','sale_lines','expenses','payments','stock_movements']) await pool.query('ANALYZE sgci.'+table);
  assert.equal((await pool.query('SELECT count(*)::int n FROM sgci.sale_lines')).rows[0].n,sales*5);
}

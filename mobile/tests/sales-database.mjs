// Disposable native-test fixtures only; never included in the application bundle.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { Pool } = createRequire(new URL('../../backend/package.json', import.meta.url))('pg');
let pool;
try {
  assert.equal(process.env.NODE_ENV, 'test'); assert.equal(process.env.SGCI_TEST_ALLOW_RESET, 'yes');
  assert.match(process.env.PGDATABASE ?? '', /^sgci_[a-z0-9_]*test$/);
  assert.ok(process.env.SGCI_E2E_DB_USER && process.env.SGCI_E2E_DB_PASSWORD);
  assert.notEqual(process.env.SGCI_E2E_DB_USER, process.env.PGUSER);
  pool = new Pool({ user: process.env.SGCI_E2E_DB_USER, password: process.env.SGCI_E2E_DB_PASSWORD });
  const action = process.argv[2];
  if (action === 'seed') {
    await pool.query(`INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'P'||lpad(n::text,3,'0'),
        'Producto '||lpad(n::text,3,'0'),'Descripción histórica',CASE WHEN n=1 THEN 1234.56 ELSE 0.10 END,0,10
      FROM generate_series(1,102) n`);
  } else if (action === 'pages') {
    // Current-day synthetic registration instants; immutable existing sales are not rewritten.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const actor = (await client.query("SELECT * FROM sgci.users WHERE username='mobile.admin'")).rows[0];
      for (let n = 1; n <= 102; n++) {
        const id = randomUUID(); const revision = randomUUID();
        await client.query(`INSERT INTO sgci.sales(id,responsible_id,username,display_name,current_revision_id,created_at)
          VALUES($1,$2,$3,$4,$5,((clock_timestamp() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::timestamp
            AT TIME ZONE 'America/Argentina/Buenos_Aires') + $6::integer * interval '1 millisecond')`,
        [id, actor.id, actor.username, actor.display_name, revision, n]);
        await client.query('INSERT INTO sgci.sale_revisions(id,sale_id,total) VALUES($1,$2,0.10)', [revision, id]);
        await client.query(`INSERT INTO sgci.sale_lines(revision_id,product_id,product_code,product_name,product_description,quantity,unit_price,subtotal)
          SELECT $1,id,code,name,description,1,price,price FROM sgci.products WHERE code='P002'`, [revision]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } else if (action === 'history') {
    await pool.query("UPDATE sgci.products SET name='Nombre posterior',code='POSTERIOR',description='Nueva descripción',price=9.99,active=false WHERE code='P001'");
    await pool.query("UPDATE sgci.users SET username='cajero.posterior',display_name='Nombre posterior',active=false WHERE username='mobile.cajero'");
  } else if (action === 'block' || action === 'unblock') {
    await pool.query("UPDATE sgci.products SET active=$1 WHERE code='P002'", [action === 'unblock']);
  } else if (action === 'commercial') {
    const hash = createHash('sha256');
    for (const table of ['sales','sale_revisions','sale_lines','payments','products','stock_movements']) {
      const { rows } = await pool.query(`SELECT to_jsonb(row) value FROM sgci.${table} row ORDER BY to_jsonb(row)::text`);
      hash.update(JSON.stringify(rows));
    }
    process.stdout.write(JSON.stringify({ digest: hash.digest('hex') }));
  } else throw new Error('Unknown fixture action');
} catch { console.error('No se pudo preparar el escenario desechable de ventas Mobile.'); process.exitCode = 1; }
finally { await pool?.end(); }

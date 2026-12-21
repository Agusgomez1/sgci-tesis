import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { mkdir, readdir, copyFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import ExcelJS from 'exceljs';
import { installAssistedSchema } from '../../src/db/assisted-schema.ts';
import { applyMigrations } from '../../src/db/migrations.ts';
import { createInitialAdministrator } from '../../src/auth/service.ts';
import { CashierService } from '../../src/cashiers/service.ts';
import { assistedOrigin, validExternalHistory, validAssistedSale } from '../../src/shared/assisted-fiscal.ts';
import { confirmTestSale } from '../../../tools/demo/assisted-fixtures.mjs';

const sql = (file) => readFile(new URL('../../' + file, import.meta.url), 'utf8');
export async function verifyExternal(config, { ownerPass, password }, directory) {
  // Exclusive disposable cluster provisioned by fiscal-local.mjs probar --fiscal-asistida.
  assert.equal(config.database, 'sgci_fiscal_asistida_test');
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 55659);
  const database = 'sgci_external_review_test',
    role = 'sgci_external_review_runtime';
  const bootstrap = new pg.Pool({ ...config, user: 'sgci_asistida_owner', password: ownerPass });
  const owner = new pg.Pool({ ...config, database, user: 'sgci_asistida_owner', password: ownerPass });
  const runtime = new pg.Pool({ ...config, database, user: role, password });
  const permissions = (await sql('permissions.sql')).replaceAll(':"app_role"', role);
  let server, exited;
  try {
    // password comes from the fixture's random bytes, never from an environment credential.
    assert.match(password, /^[0-9a-f]{48}$/);
    await bootstrap.query('CREATE ROLE ' + role + " LOGIN PASSWORD '" + password + "'");
    await bootstrap.query('CREATE DATABASE ' + database);
    await bootstrap.query('REVOKE ALL ON DATABASE ' + database + ' FROM PUBLIC');
    await bootstrap.query('GRANT CONNECT ON DATABASE ' + database + ' TO ' + role);
    // Recreate the published schema level in the disposable cluster, never the remote data.
    const oldSchema = join(directory, 'schema-22');
    await mkdir(oldSchema);
    const migrations = new URL('../../migrations/', import.meta.url);
    const baseline = (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort().slice(0, 22);
    for (const name of baseline) await copyFile(new URL(name, migrations), join(oldSchema, name));
    assert.equal((await applyMigrations(owner, pathToFileURL(oldSchema + '/'))).length, 22);
    // This historical fixture predates the six-argument overload in 0025.
    await owner.query(permissions.split('\n').filter(line=>!line.includes('record_expense(uuid, uuid, date, text, numeric, text)')).join('\n'));
    const keys = Object.fromEntries(
      (await readFile(join(directory, 'accesos.txt'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => line.split(' ')),
    );
    await createInitialAdministrator(owner, 'fiscal.admin', 'Admin de la prueba', keys['fiscal.admin']);
    await new CashierService(owner).create({
      username: 'fiscal.caja',
      displayName: 'Cajero de la prueba',
      password: keys['fiscal.caja'],
    });
    const actor = (await owner.query("SELECT id FROM sgci.users WHERE username='fiscal.caja'")).rows[0].id;
    const product = (
      await owner.query(
        "INSERT INTO sgci.products(id,code,name,description,price,minimum_stock,stock) VALUES(gen_random_uuid(),'EXT-121','Artículo histórico','',121,0,10) RETURNING id",
      )
    ).rows[0].id;
    const old = await confirmTestSale(owner, actor, product, 1);
    const backup = (command, ...args) => JSON.parse(execFileSync(process.execPath,
      ['backend/operations/backup.mjs', command, join(directory, 'backups'), ...args], {
        windowsHide: true, encoding: 'utf8',
        env: { ...process.env, PGHOST: config.host, PGPORT: String(config.port), PGUSER: 'sgci_asistida_owner',
          PGDATABASE: database, PGPASSWORD: ownerPass, SGCI_PG_BIN: process.env.SGCI_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin' },
      }));
    const prior = backup('prechange');
    const { verifyRemoteUpgrade } = await import('./remote-academic.mjs');
    await verifyRemoteUpgrade(config, bootstrap, password, pathToFileURL(oldSchema + '/'));
    assert.ok(backup('verify', prior.name).verified);
    const applied = await applyMigrations(owner);
    assert.deepEqual(applied, ['0023_qr_presentation.sql', '0024_point_cancel_response.sql', '0025_expense_observations.sql']);
    await owner.query(permissions);
    assert.deepEqual(await applyMigrations(owner), []);
    assert.equal(await installAssistedSchema(owner, role, 'EXTERNO'), true);
    const recovered = backup('restore', prior.name);
    assert.ok(recovered.quarantined && recovered.sessions === 0);
    console.log('Respaldo de 22 migraciones · restauración independiente en cuarentena · tablas comparadas:', recovered.comparedTables);
    assert.equal(await installAssistedSchema(owner, role, 'EXTERNO'), false);
    await assert.rejects(installAssistedSchema(owner, role, 'ENSAYO'), /incompatible/);
    const origin = 'http://127.0.0.1:3501';
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        ['path', 'systemroot', 'windir', 'temp', 'tmp'].includes(k.toLowerCase()),
      ),
    );
    server = spawn(
      process.execPath,
      ['--env-file=' + join(directory, 'backend.env'), 'src/server.ts', '--fiscal-asistida'],
      {
        cwd: 'backend',
        env: { ...env, PGUSER: role, PGDATABASE: database },
        stdio: ['ignore', 'pipe', 'inherit'],
        windowsHide: true,
      },
    );
    exited = once(server, 'exit');
    await Promise.race([
      once(server.stdout, 'data'),
      exited.then(() => {
        throw Error('Arranque EXTERNO');
      }),
    ]);
    async function request(headers, path, body, status = 200) {
      const res = await fetch(origin + '/api' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, status, path);
      return res;
    }
    async function login(name, channel) {
      const response = await request({}, '/auth/' + channel + '/login', {
        username: name,
        password: keys[name],
      });
      return channel === 'web'
        ? { Cookie: response.headers.getSetCookie()[0].split(';')[0] }
        : { Authorization: 'Bearer ' + (await response.json()).sessionToken };
    }
    const admin = await login('fiscal.admin', 'web'),
      clerk = await login('fiscal.caja', 'web'),
      mobile = await login('fiscal.admin', 'mobile');
    await request(
      admin,
      '/fiscal/issuer',
      { name: 'Emisor de prueba posterior', identity: '00000000000', condition: 'RI' },
      204,
    );
    await owner.query("UPDATE sgci.products SET name='Nombre actual' WHERE id=$1", [product]);
    const current = await confirmTestSale(owner, actor, product, 1);
    const fiscal = (id) => '/fiscal/sales/' + id;
    const detail = async (id) => (await request(admin, fiscal(id))).json();
    const historical = await detail(old.id);
    assert.equal(historical.issuer, null);
    assert.equal(historical.recipient, null);
    assert.equal(historical.training, false);
    assert.equal(historical.lines[0].name, 'Artículo histórico');
    assert.deepEqual(
      [historical.amounts.base, historical.amounts.vat, historical.total],
      ['100.00', '21.00', '121.00'],
    );
    assert.ok(validAssistedSale(historical));
    const mobileHistory = await (await request(mobile, fiscal(old.id))).json();
    assert.ok(validAssistedSale(mobileHistory));
    assert.deepEqual(mobileHistory, historical);
    const recipient = { name: 'Receptor del ensayo', identity: '00000004', condition: 'CF' };
    await request(clerk, fiscal(old.id) + '/recipient', recipient, 409);
    await request(clerk, fiscal(current.id) + '/recipient', recipient, 204);
    const date = (
      await owner.query("SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::text AS day")
    ).rows[0].day;
    // Fixed lexical input transcribed by the test only. No generation, external issuance or ARCA attribution.
    const testField = '00000000000000';
    const doc = {
      kind: 'FACTURA',
      class: 'B',
      point: 1,
      number: 1,
      date,
      cae: testField,
      currency: 'ARS',
      amount: '121.00',
      issuer: '00000000000',
      recipient: recipient.identity,
      revision: current.revision,
      original: null,
      previous: null,
      reason: null,
      confirmed: true,
    };
    const register = (headers, id, body, status) => request(headers, fiscal(id) + '/documents', body, status);
    for (const cae of [undefined, null, '', 'ENSAYO', '1234567890123'])
      await register(admin, current.id, { ...doc, cae }, 400);
    await register(admin, current.id, { ...doc, training: true }, 400);
    await register(admin, old.id, { ...doc, revision: old.revision }, 400);
    await request(admin, fiscal(old.id) + '/annul', { confirmed: true }, 409);
    for (const identity of [clerk, mobile]) {
      await register(identity, current.id, doc, 403);
      await request(identity, fiscal(current.id) + '/annul', { confirmed: true }, 403);
      await request(identity, '/fiscal/export?from=' + date + '&through=' + date, undefined, 403);
    }
    const invoice = await (await register(admin, current.id, doc)).json();
    const note = { ...doc, kind: 'NC', original: invoice.id };
    await register(admin, current.id, { ...note, cae: null }, 400);
    await register(admin, current.id, note);
    const h = await (await request(mobile, fiscal(current.id) + '/history')).json();
    assert.ok(validExternalHistory(h));
    assert.equal(h.documents.length, 2);
    assert.equal(h.documents[1].original, invoice.id);
    for (const d of h.documents) {
      assert.equal(d.training, false);
      assert.equal(d.cae, testField);
      assert.equal(d.actor, 'Admin de la prueba');
      assert.equal(assistedOrigin(d.training), 'Comprobante externo registrado por el Administrador');
    }
    await assert.rejects(runtime.query('UPDATE sgci.assisted_installation SET training=true'), {
      code: '42501',
    });
    await assert.rejects(runtime.query('UPDATE sgci.assisted_documents SET training=true'), {
      code: '42501',
    });
    // Import attempt from a synthetic origin by an owner, independent of API/runtime permission checks.
    await assert.rejects(
      owner.query(
        `INSERT INTO sgci.assisted_documents(sale_id,kind,class,point,number,issued_on,amount,previous_id,reason,actor,snapshot,training)
   SELECT sale_id,kind,class,point,number,issued_on,amount,id,'Prueba aislada',actor,snapshot,true FROM sgci.assisted_documents WHERE id=$1`,
        [invoice.id],
      ),
      { code: '23503', constraint: 'assisted_document_origin' },
    );
    const search = '?from=' + date + '&through=' + date;
    const journal = await (await request(admin, '/fiscal' + search + '&status=POR_FACTURAR')).json();
    assert.deepEqual(
      journal.rows.map((r) => r.id),
      [old.id],
    );
    assert.equal(journal.indicators.pending, 1);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await (await request(admin, '/fiscal/export' + search)).arrayBuffer()));
    const row = book
      .getWorksheet('Ventas')
      .getRows(2, 2)
      .find((r) => r.getCell(1).value === old.id);
    for (const col of [5, 6, 7, 8]) assert.equal(row.getCell(col).value, null);
    assert.equal(row.getCell(14).value, 'Sí');
    if (process.env.SGCI_FISCAL_BROWSER) {
      const { chromium } = await import('../../../web/node_modules/playwright/index.mjs');
      const browser = await chromium.launch({ channel: process.env.SGCI_FISCAL_BROWSER });
      try {
        const page = await browser.newPage();
        await page.goto(origin + '/#/fiscal');
        await page.getByLabel('Usuario', { exact: true }).fill('fiscal.admin');
        await page.getByLabel('Contraseña', { exact: true }).fill(keys['fiscal.admin']);
        await page.getByRole('button', { name: 'Ingresar' }).click();
        const search = page.getByLabel('Buscar venta o comprobante');
        const download = page.getByRole('link', { name: 'Exportar Excel por período' });
        await download.waitFor();
        const queries = [];
        page.on('request', (request) => {
          const url = new URL(request.url());
          if (url.pathname === '/api/fiscal') queries.push(url.searchParams);
        });
        await page.clock.install();
        await page.clock.pauseAt(new Date(Date.now() + 1000));
        await search.pressSequentially('123456');
        await page.getByLabel('Estado fiscal').selectOption('POR_FACTURAR');
        assert.equal(await search.inputValue(), '123456');
        await page.clock.runFor(149);
        assert.equal(queries.length, 0);
        await page.clock.runFor(1);
        await download.waitFor();
        assert.deepEqual(queries.map((q) => [q.get('search'), q.get('status'), q.get('page')]),
          [['123456', 'POR_FACTURAR', '1']]);
        await page.clock.resume();
        await search.fill(old.id);
        await page.getByRole('button', { name: 'Ver detalle' }).click();
        await page.getByText(/Falta el emisor histórico/).waitFor();
        assert.equal(await page.getByText('Preparar receptor', { exact: true }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Registrar factura' }).count(), 0);
        await page.getByText(/Artículo histórico/).waitFor();
        await search.clear();
        await download.waitFor();
        assert.equal(queries.at(-1).get('search'), '');
        assert.equal(await page.getByText(/Artículo histórico/).count(), 0);
        console.log(
          'Chrome · venta previa al esquema · pendiente visible, sin alta de receptor ni registro de factura.',
        );
      } finally {
        await browser.close();
      }
    }
    assert.equal((await detail(old.id)).documents.length, 0);
    assert.equal(
      (
        await owner.query(
          "SELECT count(*)::int AS n FROM sgci.stock_movements WHERE sale_id=$1 AND type='ANULACION'",
          [old.id],
        )
      ).rows[0].n,
      0,
    );
    const copy = backup('prechange');
    const restored = backup('restore', copy.name);
    assert.ok(restored.quarantined && restored.comparedTables > recovered.comparedTables);
    console.log('Respaldo con comprobantes · tablas comparadas:', restored.comparedTables);
    console.log(
      'EXTERNO aislado: CAE de factura y NC, procedencia, permisos, exclusión de origen sintético y venta preexistente conformes.',
    );
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      server.kill();
      await exited;
    }
    await Promise.all([owner.end(), runtime.end(), bootstrap.end()]);
  }
}

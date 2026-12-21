import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { parseSaleSummary } from '../../../mobile/src/sales.ts';
import { validExternalHistory, validAssistedSale } from '../../src/shared/assisted-fiscal.ts';

export async function verifyAssistedChannels({ owner, sales, admin, product, directory, today, qr }) {
  const android = !qr && process.env.SGCI_FISCAL_ANDROID_PYTHON;
  const tls = process.env.SGCI_FISCAL_ANDROID_TLS;
  if (android) assert.ok(tls && process.env.ANDROID_SERIAL?.startsWith('emulator-'));
  const origin = (android ? 'https' : 'http') + '://127.0.0.1:' + (qr ? 3503 : 3501),
    base = origin + '/api';
  const server = spawn(
    process.execPath,
    ['--env-file=' + join(directory, 'backend.env'), 'src/server.ts', '--fiscal-asistida',
      ...(qr ? ['--qr-local', join(directory, 'campana.json')] : [])],
    {
      cwd: 'backend',
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) =>
          ['path', 'systemroot', 'windir', 'temp', 'tmp'].includes(k.toLowerCase()),
        )),
        ...(android && {
          AUTH_WEB_ORIGIN: origin,
          HTTPS_CERT_FILE: join(tls, 'server.crt'),
          HTTPS_KEY_FILE: join(tls, 'server.key'),
        }),
      },
    },
  );
  const exited = once(server, 'exit');
  try {
    await Promise.race([
      once(server.stdout, 'data'),
      exited.then(() => {
        throw Error('Arranque fiscal asistido');
      }),
    ]);
    const keys = Object.fromEntries(
      (await readFile(join(directory, 'accesos.txt'), 'utf8'))
        .trim()
        .split('\n')
        .map((l) => l.split(' ')),
    );
    const request = async (headers, path, body, status = 200) => {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, status, path + ' ' + response.status);
      return response;
    };
    const login = async (name, channel) => {
      const r = await request({}, '/auth/' + channel + '/login', { username: name, password: keys[name] });
      return channel === 'web'
        ? { Cookie: r.headers.getSetCookie()[0].split(';')[0] }
        : { Authorization: 'Bearer ' + (await r.json()).sessionToken };
    };
    const clerk = await login('fiscal.caja', 'web'),
      manager = await login('fiscal.admin', 'web');
    const mobiles = await Promise.all(['fiscal.caja', 'fiscal.admin'].map((n) => login(n, 'mobile')));
    assert.deepEqual(await (await request({}, '/fiscal/environment')).json(), { training: true, simulatedQr: qr });
    const [a, b, c] = sales,
      selected = '/fiscal/sales/' + c.id;
    const period = '?from=' + today + '&through=' + today;
    const party = { name: '=SUM(1,9)', identity: '00000005', condition: 'CF' };
    await request(clerk, '/fiscal/sales/00000000-0000-0000-0000-000000000000/recipient', party, 404);
    await request(clerk, '/fiscal/sales/' + b.id + '/recipient', party, 403);
    await request(clerk, selected + '/recipient', party, 204);
    for (const headers of [clerk, ...mobiles]) {
      await request(headers, '/fiscal' + period, undefined, 403);
      await request(headers, '/fiscal/export' + period, undefined, 403);
      for (const action of ['documents', 'annul']) await request(headers, selected + '/' + action, {}, 403);
    }
    for (const headers of mobiles) {
      await request(headers, selected + '/recipient', party, 403);
      const { sale } = await (await request(headers, '/sales/' + a.id)).json();
      assert.equal(parseSaleSummary(sale)?.state, 'ANULADA');
      assert.deepEqual(sale.assistedFiscal, { registered: true, training: true });
      const h = await (await request(headers, '/fiscal/sales/' + a.id + '/history')).json();
      assert.ok(validExternalHistory(h));
      assert.equal(h.documents.length, 3);
      assert.equal(h.documents[2].original, h.documents[1].id);
      const d = await (await request(headers, selected)).json();
      assert.ok(validAssistedSale(d));
      assert.equal(d.lines[0].name, 'Cuaderno de ensayo');
      assert.equal(d.recipient.name, party.name);
    }
    const journal = async (q = '') => (await request(manager, '/fiscal' + period + q)).json();
    assert.deepEqual((await journal()).indicators, { pending: 1, invoices: 2, credits: 0 });
    assert.equal((await journal('&status=NC_REGISTRADA&search=' + a.id)).total, 1);
    const info = await (await request(manager, selected)).json();
    const document = {
      kind: 'FACTURA',
      class: 'B',
      date: today,
      point: 7,
      number: 10,
      cae: null,
      currency: 'ARS',
      amount: c.amount,
      issuer: info.issuer.identity,
      recipient: party.identity,
      revision: c.revision,
      original: null,
      previous: null,
      reason: null,
      confirmed: true,
    };
    const invoice = await (await request(manager, selected + '/documents', document)).json();
    await request(manager, '/sales/' + c.id + '/refund', {
      paymentId: c.payment,
      amount: c.amount,
      refundedOn: today,
      returned: true,
      reason: 'Devolución de ensayo',
      receiptReference: null,
      missingReceiptReason: null,
    });
    const pending = await journal();
    assert.deepEqual(pending.indicators, { pending: 0, invoices: 3, credits: 1 });
    assert.equal(pending.total, 3);
    assert.deepEqual(await journal('&search=%20%20'), pending);
    assert.equal((await journal('&search=' + c.id)).total, 1);
    assert.equal((await journal('&status=NC_PENDIENTE')).total, 1);
    await request(manager, selected + '/documents', { ...document, kind: 'NC', original: invoice.id });
    const before = (await (await request(manager, '/summary' + period)).json()).summary;
    await request(manager, selected + '/annul', { confirmed: true }, 204);
    const after = (await (await request(manager, '/summary' + period)).json()).summary;
    assert.equal(BigInt(before.salesCount) - BigInt(after.salesCount), 1n);
    if (android) {
      const args = ['-B', 'mobile/tests/fiscal_android.py', join(directory, 'accesos.txt'), c.id, '3501', 'asistida'];
      const device = spawn(android, args, { stdio: 'inherit', windowsHide: true });
      assert.equal((await once(device, 'exit'))[0], 0);
    }
    if (qr) {
      const { verifyAcademic } = await import('./academic.mjs');
      await verifyAcademic({ request, manager, clerk, mobile: mobiles[0], period, today, owner, product, document });
      return;
    }
    await request(manager, '/sales/' + a.id + '/qr/start', {}, 404);
    // More than an Excel cursor batch; the register still serves only one UI page.
    await owner.query('UPDATE sgci.products SET stock=stock+255 WHERE id=$1', [product]);
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('sgci.fixture_actor',$1,true),set_config('sgci.fixture_product',$2,true)",
        [admin, product],
      );
      await client.query(`DO $$ DECLARE actor uuid:=current_setting('sgci.fixture_actor')::uuid; item uuid:=current_setting('sgci.fixture_product')::uuid; s uuid; rev uuid; pay uuid;
    BEGIN FOR n IN 1..250 LOOP s:=gen_random_uuid(); rev:=sgci.prepare_sale(actor,s,NULL,jsonb_build_array(jsonb_build_object('productId',item,'quantity',1)));
    PERFORM sgci.start_cash_payment(actor,s,rev);SELECT id INTO pay FROM sgci.payments WHERE sale_id=s;
    PERFORM sgci.receive_cash_payment(actor,s,pay,true);PERFORM sgci.consolidate_cash_sale(actor,s);END LOOP;END $$`);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const empty = await (await request(manager, '/fiscal?from=2000-01-01&through=2000-01-01')).json();
    assert.equal(empty.total, 0);
    const first = await journal('&size=10');
    const second = await journal('&size=10&page=2');
    assert.equal(first.total, 253);
    assert.equal(second.total, first.total);
    assert.equal(new Set([...first.rows, ...second.rows].map((r) => r.id)).size, 20);
    const download = async (range) => {
      const r = await request(manager, '/fiscal/export' + range);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(await r.arrayBuffer()));
      return book;
    };
    const book = await download(period);
    const sheet = book.getWorksheet('Ventas');
    assert.equal(sheet.rowCount, 254);
    const rows = sheet.getRows(2, 253);
    assert.equal(new Set(rows.map((row) => row.getCell(1).value)).size, 253);
    assert.deepEqual(rows.find((row) => row.getCell(1).value === c.id).getCell(7).value, party.name);
    assert.equal(book.getWorksheet('Comprobantes vigentes').rowCount, 6);
    assert.equal((await download('?from=2000-01-01&through=2000-01-01')).getWorksheet('Ventas').rowCount, 1);
    console.log(
      'Asistida: API Web/Mobile ambos roles, resumen, registro y XLSX de 253 ventas y período vacío conformes.',
    );
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await exited;
    }
  }
}

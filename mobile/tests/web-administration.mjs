// Existing Web UI and real API, sharing only the native suite's disposable database.
import { createRequire } from 'node:module';
const { chromium, expect } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test');
let input = ''; for await (const chunk of process.stdin) input += chunk;
const { password, id, action, from, through } = JSON.parse(input);
const price = value => { const [whole, fraction] = value.split('.'); return `ARS ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`; };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let stage = 'ingreso';
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.goto(`http://127.0.0.1:5173/${action === 'summary' ? '#/resumen' : '#/gastos/' + (action === 'create' ? 'nuevo/' : '') + id}`);
  await page.getByLabel('Usuario', { exact: true }).fill('mobile.admin');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
  let result;
  stage = action;
  if (action === 'create') {
    await page.getByLabel('Fecha del gasto', { exact: true }).fill(through);
    await page.getByLabel('Concepto', { exact: true }).fill('Insumos compartidos');
    await page.getByLabel('Importe (ARS)', { exact: true }).fill('0.30');
    await page.getByRole('button', { name: 'Registrar gasto', exact: true }).click();
    await expect(page.getByText('Gasto registrado.', { exact: true })).toBeVisible();
  } else if (action === 'void') {
    await page.getByRole('button', { name: 'Revisar baja', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Confirmo la baja definitiva de este gasto.', exact: true }).check();
    await page.getByRole('button', { name: 'Confirmar baja', exact: true }).click();
    await expect(page.getByText(/^Baja registrada\./)).toBeVisible();
  } else if (action !== 'summary') throw new Error('Unknown action');
  if (action === 'summary') {
    await page.getByLabel('Desde', { exact: true }).fill(from);
    await page.getByLabel('Hasta', { exact: true }).fill(through);
    await page.getByRole('button', { name: 'Consultar resumen', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Resultados del período', exact: true })).toBeVisible();
    stage = 'cotejo de resumen';
    const response = await page.request.get(`http://127.0.0.1:5173/api/summary?${new URLSearchParams({ from, through })}`);
    if (!response.ok()) throw new Error('Summary unavailable');
    result = (await response.json()).summary;
    await expect(page.locator('.summary-values dd')).toHaveText([result.salesCount, price(result.salesTotal), price(result.expensesTotal), price(result.difference)]);
  } else {
    stage = 'cotejo de gasto';
    const response = await page.request.get(`http://127.0.0.1:5173/api/expenses/${id}`);
    if (!response.ok()) throw new Error('Expense unavailable');
    result = (await response.json()).expense;
    await expect(page.getByRole('region', { name: 'Gasto registrado' }).getByText(price(result.amount), { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: `test-results/web-administration-${action}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  process.stdout.write(JSON.stringify(result));
} catch { console.error('Falló el recorrido Web administrativo en: ' + stage + '.'); process.exitCode = 1; }
finally { await browser.close(); }

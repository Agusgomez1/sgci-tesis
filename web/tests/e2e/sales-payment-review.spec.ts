import { addProduct } from './sale-helpers.ts';
import type { Page } from '@playwright/test';
import { test, expect, authData, submitLogin } from './fixtures.ts';
const productId = '00000000-0000-0000-0000-000000000001';
const headers = { Origin: 'http://127.0.0.1:5179' };
async function enter(page: Page, password: string, username = 'e2e.admin') {
  authData('products'); await page.goto('/#/ventas');
  await submitLogin(page, username, password);
  await expect(page.getByLabel('Código de barras',{exact:true})).toBeEnabled();
}
async function add(page: Page, quantity='1') {
  await addProduct(page, productId, quantity);
}
async function stored(page: Page) { return (await (await page.request.get('/api/sales/'+page.url().split('/').at(-1))).json()).sale; }
async function price(page: Page, value: string) {
  const result = await page.request.post(`/api/products/${productId}/details`,{headers,data:{code:'ACT-01',name:'Producto activo',description:'',price:value,minimumStock:0}}); expect(result.ok()).toBe(true);
}
test.beforeEach(async ({backend})=>{void backend;});
for(const username of ['e2e.admin','e2e.cajero']) test(`T70 Ir a pagar conserva aceptación y recepción separadas: ${username}`,async({page,credentials},info)=>{
  await enter(page,credentials.password,username); await expect(page.getByRole('button',{name:'Ir a pagar',exact:true})).toBeDisabled();
  await add(page); await expect(page.getByRole('button',{name:'Guardar y revisar'})).toBeEnabled();
  await page.getByRole('button',{name:'Ir a pagar',exact:true}).press('Enter');
  await expect(page.getByRole('heading',{name:'Revisión y medio de pago'})).toBeFocused();
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked(); await expect(page.getByRole('button',{name:'Iniciar cobro en efectivo'})).toBeDisabled();
  expect((await stored(page)).payment).toBeNull();
  await page.getByRole('button',{name:'Editar productos y cantidades'}).click(); await page.getByRole('button',{name:'Sumar una unidad de ACT-01'}).click();
  await page.getByRole('button',{name:'Ir a pagar',exact:true}).click(); await expect(page.getByRole('heading',{name:'Revisión y medio de pago'})).toBeFocused();
  expect((await stored(page)).items[0].quantity).toBe(2);
  await page.getByLabel(/^Acepto este detalle/).check(); await page.getByRole('button',{name:'Iniciar cobro en efectivo'}).click();
  await expect(page.getByLabel(/^Declaro que recibí/)).not.toBeChecked(); await expect(page.getByRole('button',{name:'Confirmar recepción del efectivo'})).toBeDisabled();
  expect((await stored(page)).payment.state).toBe('PENDIENTE');
  await page.getByLabel(/^Declaro que recibí/).check(); await page.getByRole('button',{name:'Confirmar recepción del efectivo'}).click();
  await expect(page.getByText(/^Venta confirmada/)).toBeVisible(); expect((await stored(page)).state).toBe('CONFIRMADA');
  await page.screenshot({path:info.outputPath('pago-explicito.png'),fullPage:true});
});
test('T70 revalidar un precio exige nueva aceptación y conserva Guardar y revisar',async({page,credentials})=>{
  await enter(page,credentials.password); await add(page); await page.getByRole('button',{name:'Guardar y revisar'}).click();
  await expect(page.getByLabel(/^Acepto este detalle/)).toBeVisible(); await page.getByLabel(/^Acepto este detalle/).check();
  await price(page,'9.37'); await page.getByRole('button',{name:'Ir a pagar',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Revisión y medio de pago'})).toBeFocused();
  await expect(page.getByLabel('Acepto este detalle y el total de ARS 9,37.')).not.toBeChecked();
  expect((await stored(page)).total).toBe('9.37'); expect((await stored(page)).payment).toBeNull();
  await page.getByLabel(/^Acepto este detalle/).check(); await price(page,'10.00'); await page.getByRole('button',{name:'Iniciar cobro en efectivo'}).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible();
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked(); expect((await stored(page)).payment).toBeNull();
});
test('T70 incorporaciones pendientes bloquean ambos accesos sin perder cantidades',async({page,credentials})=>{
  await enter(page,credentials.password); await add(page); await page.getByLabel('Código de barras',{exact:true}).fill('7791234567890');
  for(const name of ['Ir a pagar','Guardar y revisar']) await expect(page.getByRole('button',{name,exact:true})).toBeDisabled();
  await page.getByLabel('Código de barras',{exact:true}).fill(''); await expect(page.getByRole('button',{name:'Ir a pagar',exact:true})).toBeEnabled();
  await expect(page.getByLabel('Cantidad de ACT-01', { exact: true })).toHaveValue('1');
});
for(const unavailable of ['stock','inactive']) test(`T70 revalidación rechaza ${unavailable} sin cobrar ni perder detalle`,async({page,credentials})=>{
  await enter(page,credentials.password); await add(page,unavailable==='stock'?'8':'1');
  if(unavailable==='inactive') authData('hide-product');
  const id=page.url().split('/').at(-1); await page.getByRole('button',{name:'Ir a pagar',exact:true}).click();
  await expect(page.getByText('Revisá estos productos antes de continuar', { exact: true })).toBeVisible();
  await expect(page.getByRole('button',{name:'Quitar ACT-01'})).toBeVisible(); expect((await page.request.get(`/api/sales/${id}`)).status()).toBe(404);
});
test('T70 doble clic y respuesta perdida recuperan la misma preparación, sin pago',async({page,credentials})=>{
  await enter(page,credentials.password); await add(page); const id=page.url().split('/').at(-1); let writes=0;
  await page.route('**/api/sales',async route=>{writes++;const response=await route.fetch();expect(response.ok()).toBe(true);await route.abort('failed');});
  await page.getByRole('button',{name:'Ir a pagar',exact:true}).evaluate((button:HTMLButtonElement)=>{button.click();button.click();});
  await expect(page.getByText(/^Resultado sin confirmar/)).toBeVisible(); expect(writes).toBe(1);
  await expect(page.getByRole('heading',{name:'Revisión y medio de pago'})).toHaveCount(0);
  await page.unrouteAll(); await page.getByRole('button',{name:'Consultar resultado',exact:true}).click();
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked(); const sale=await stored(page); expect(sale.id).toBe(id); expect(sale.payment).toBeNull();
});

test('Ir a pagar espera el fin de una revalidación lenta antes de enfocar la revisión', async ({ page, credentials }) => {
  await enter(page, credentials.password);
  await add(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/auth/session', async route => { await gate; await route.continue(); });
  try {
    await page.getByRole('button', { name: 'Ir a pagar', exact: true }).click();
    await expect(page.locator('.app-shell')).toHaveAttribute('inert', '');
    await expect(page.locator('.review-actions h3')).toBeAttached();
  } finally { release(); }
  await expect(page.getByRole('heading', { name: 'Revisión y medio de pago' })).toBeFocused();
  await expect(page.getByLabel(/^Acepto este detalle/)).not.toBeChecked();
  expect((await stored(page)).payment).toBeNull();
});

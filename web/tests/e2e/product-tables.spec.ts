import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';

const contexts = [
  { route: '/#/productos', path: '/api/products', total: 125, overall: 326, kind: 'catalog' },
  { route: '/#/stock', path: '/api/products', total: 125, overall: 326, kind: 'all' },
  { route: '/#/stock/bajo', path: '/api/products/low-stock', total: 107, overall: 107, kind: 'low' },
] as const;
const query = (page: Page) => page.getByLabel('Buscar en esta tabla', { exact: true });
const size = (page: Page) => page.getByLabel('Registros por página', { exact: true });
async function login(page: Page, password: string, route: string, username='e2e.admin') {
  await page.goto(route); await page.getByLabel('Usuario',{exact:true}).fill(username);
  await page.getByLabel('Contraseña',{exact:true}).fill(password); await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await expect(query(page)).toBeVisible();
}
test.beforeEach(async({backend})=>{void backend; authData('products-tables');});
for(const context of contexts) test(`T78 ${context.kind}: búsqueda completa, tamaños, contador y regreso al detalle`,async({page,credentials},info)=>{
  await login(page,credentials.password,context.route);
  await expect(size(page)).toHaveValue('25'); await expect(page.locator('tbody tr')).toHaveCount(25);
  await expect(page.getByText(`Mostrando 1–25 de ${context.overall} resultados`,{exact:true})).toBeVisible();
  await query(page).fill(' CAFE '); await expect(page.getByText(`Mostrando 1–25 de ${context.total} resultados`,{exact:true})).toBeVisible();
  await expect(page.getByRole('cell',{name:'TAB-001',exact:true})).toBeVisible();
  for(const limit of [10,25,50,100]) {
    await size(page).selectOption(String(limit)); await expect(page.locator('tbody tr')).toHaveCount(limit);
    await expect(page.getByText(`Mostrando 1–${limit} de ${context.total} resultados`,{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Primera página',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'Siguiente página',exact:true}).click();
    await expect(page.getByText(`Mostrando ${limit+1}–${Math.min(limit*2,context.total)} de ${context.total} resultados`,{exact:true})).toBeVisible();
  }
  await expect(page.getByRole('button',{name:'Siguiente página',exact:true})).toBeDisabled();
  const codes = await page.locator('tbody tr td:first-child').allTextContents();
  expect(codes).toEqual(Array.from({length:context.total-100},(_v,n)=>`TAB-${String(n+101).padStart(3,'0')}`));
  if(context.kind==='catalog') {
    await page.getByRole('button',{name:'Ver detalle de TAB-101',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Artículo 101',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Volver al catálogo',exact:true}).click();
  } else {
    await page.getByRole('link',{name:'Gestionar stock de TAB-101',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Artículo 101',exact:true})).toBeVisible();
    await page.getByRole('link',{name:context.kind==='low'?'Bajo stock':'Todos los productos',exact:true}).click();
  }
  await expect(query(page)).toHaveValue(' CAFE '); await expect(size(page)).toHaveValue('100');
  await expect(page.getByText(`Mostrando 101–${context.total} de ${context.total} resultados`,{exact:true})).toBeVisible();
  await query(page).fill('00abc107'); await expect(page.getByRole('cell',{name:'TAB-107',exact:true})).toBeVisible();
  await expect(page.getByText('Mostrando 1–1 de 1 resultados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Borrar búsqueda',exact:true}).click();
  await expect(size(page)).toHaveValue('100'); await expect(page.getByText(`Mostrando 1–100 de ${context.overall} resultados`,{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('tabla-filtrable.png'),fullPage:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
for(const context of contexts) test(`T78 ${context.kind}: respuestas demoradas, error, vacío y recuperación`,async({page,credentials})=>{
  await login(page,credentials.password,context.route); await expect(page.locator('tbody tr')).toHaveCount(25);
  let release!:()=>void; let arrived=false; const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route(`**${context.path}?*`,async route=>{
    if(new URL(route.request().url()).searchParams.get('q')!=='TAB-001') return route.continue();
    const response=await route.fetch(); arrived=true; await gate; await route.fulfill({response}).catch(()=>{});
  });
  await query(page).fill('TAB-001'); await expect.poll(()=>arrived).toBe(true);
  await expect(page.getByRole('table')).toHaveCount(0); await expect(page.getByText(/^Mostrando /)).toHaveCount(0);
  await expect(query(page)).toBeEnabled(); await query(page).fill('TAB-107');
  await expect(page.getByRole('cell',{name:'TAB-107',exact:true})).toBeVisible();
  release(); await page.unrouteAll({behavior:'wait'});
  await expect(page.getByRole('cell',{name:'TAB-001',exact:true})).toHaveCount(0);
  await page.route(`**${context.path}?*`,route=>route.abort('failed')); await query(page).fill('TAB-002');
  await expect(page.getByRole('alert')).toContainText('No pudimos consultar'); await expect(page.getByRole('table')).toHaveCount(0);
  await page.unrouteAll(); await page.getByRole('button',{name:context.kind==='catalog'?'Volver a consultar':'Reintentar',exact:true}).click();
  await expect(page.getByRole('cell',{name:'TAB-002',exact:true})).toBeVisible();
  await query(page).fill('no existe selección'); await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await query(page).fill('a'.repeat(121)); await expect(page.getByRole('alert')).toContainText('Usá hasta 120 caracteres');
  await expect(page.getByRole('table')).toHaveCount(0); await expect(page.getByText(/^Mostrando /)).toHaveCount(0);
});
test('T78 contextos y sesión aislados; Cajero filtra solo activos',async({page,credentials})=>{
  await login(page,credentials.password,'/#/productos'); await query(page).fill('cafe'); await size(page).selectOption('10');
  await expect(page.getByText('Mostrando 1–10 de 125 resultados',{exact:true})).toBeVisible();
  await page.getByRole('navigation',{name:'Navegación principal'}).getByRole('link',{name:'Stock',exact:true}).click();
  await expect(query(page)).toHaveValue(''); await expect(size(page)).toHaveValue('25');
  await query(page).fill('TAB-001'); await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('link',{name:'Bajo stock',exact:true}).click(); await expect(query(page)).toHaveValue('');
  await page.getByRole('navigation',{name:'Navegación principal'}).getByRole('link',{name:'Productos',exact:true}).click();
  await expect(query(page)).toHaveValue('cafe'); await expect(size(page)).toHaveValue('10');
  let release!:()=>void; let arrived=false; const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/products?*',async route=>{const response=await route.fetch();arrived=true;await gate;await route.fulfill({response}).catch(()=>{});});
  await query(page).fill('TAB-125'); await expect.poll(()=>arrived).toBe(true);
  await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
  release(); await page.unrouteAll({behavior:'wait'});
  await page.getByLabel('Usuario',{exact:true}).fill('e2e.cajero'); await page.getByLabel('Contraseña',{exact:true}).fill(credentials.password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('navigation',{name:'Navegación principal'}).getByRole('link',{name:'Productos',exact:true}).click();
  await expect(query(page)).toHaveValue(''); await expect(size(page)).toHaveValue('25');
  await query(page).fill('cafe'); await expect(page.getByText('Mostrando 1–25 de 120 resultados',{exact:true})).toBeVisible();
  await query(page).fill('TAB-125'); await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();
});
test('T78 debounce corto, teclado, edición que deja de coincidir y ancho reducido',async({page,credentials},info)=>{
  await login(page,credentials.password,'/#/productos'); await expect(page.locator('tbody tr')).toHaveCount(25);
  const terms:string[]=[];page.on('request',r=>{const url=new URL(r.url());if(url.pathname==='/api/products') terms.push(url.searchParams.get('q')??'');});
  await query(page).pressSequentially('TAB-001',{delay:20});
  await expect(page.getByRole('cell',{name:'TAB-001',exact:true})).toBeVisible(); expect(terms).toEqual(['TAB-001']);
  await size(page).focus(); await page.keyboard.press('Home'); await page.keyboard.press('Enter'); await expect(size(page)).toHaveValue('10');
  await expect(page.getByText('Mostrando 1–1 de 1 resultados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Ver detalle de TAB-001',exact:true}).click();
  await page.getByRole('button',{name:'Editar producto',exact:true}).click(); await page.getByLabel('Código del producto',{exact:true}).fill('CAMBIO');
  await page.getByRole('button',{name:'Guardar producto',exact:true}).click(); await expect(page.getByText('Datos del producto actualizados.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Volver al catálogo',exact:true}).click(); await expect(query(page)).toHaveValue('TAB-001');
  await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();
  await page.setViewportSize({width:390,height:844}); await query(page).fill('cafe');
  await expect(page.locator('tbody tr')).toHaveCount(10);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const scroll=page.getByRole('region',{name:'Filas del catálogo',exact:true});
  expect(await scroll.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  await scroll.focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(()=>scroll.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('tabla-angosta.png'),fullPage:true});
});

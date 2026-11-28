import type { Page } from '@playwright/test';
import { test, expect, authData } from './fixtures.ts';

const query=(page:Page)=>page.getByLabel('Buscar en esta tabla',{exact:true});
const size=(page:Page)=>page.getByLabel('Registros por página',{exact:true});
async function login(page:Page,password:string) {
  await page.goto('/#/gastos');await page.getByLabel('Usuario',{exact:true}).fill('e2e.admin');
  await page.getByLabel('Contraseña',{exact:true}).fill(password);await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Gastos',exact:true})).toBeVisible();
}
async function period(page:Page) {
  await page.getByLabel('Desde',{exact:true}).fill('2024-01-01');await page.getByLabel('Hasta',{exact:true}).fill('2024-03-01');
  await expect(page.getByText('Mostrando 1–25 de 451 resultados',{exact:true})).toBeVisible();
}
test.beforeEach(async({backend})=>{void backend;authData('expense-tables');});

test('T82 concepto posterior a201, tamaños y regreso del detalle conservan filtros y página',async({page,credentials},info)=>{
  await login(page,credentials.password);await period(page);await expect(size(page)).toHaveValue('25');
  await query(page).fill('CAFE');await page.getByLabel('Estado',{exact:true}).selectOption('VIGENTE');
  await expect(page.getByText('Mostrando 1–25 de 125 resultados',{exact:true})).toBeVisible();
  for(const limit of [10,25,50,100]) {
    await size(page).selectOption(String(limit));await expect(page.locator('tbody tr')).toHaveCount(limit);
    await expect(page.getByRole('button',{name:'Primera página',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'Siguiente página',exact:true}).click();
    await expect(page.getByText(`Mostrando ${limit+1}–${Math.min(limit*2,125)} de 125 resultados`,{exact:true})).toBeVisible();
  }
  await expect(page.locator('tbody tr')).toHaveCount(25);await expect(page.getByRole('button',{name:'Siguiente página',exact:true})).toBeDisabled();
  await page.getByRole('link',{name:/Ver gasto/}).first().click();await expect(page.getByRole('region',{name:'Gasto registrado',exact:true})).toBeVisible();
  await expect(page.getByText('Administrador de prueba (e2e.admin)',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Volver a gastos',exact:true}).click();
  await expect(query(page)).toHaveValue('CAFE');await expect(size(page)).toHaveValue('100');await expect(page.getByLabel('Estado',{exact:true})).toHaveValue('VIGENTE');
  await expect(page.getByLabel('Desde',{exact:true})).toHaveValue('2024-01-01');
  await expect(page.getByText('Mostrando 101–125 de 125 resultados',{exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath('gastos-filtrados.png'),fullPage:true});
});

test('T82 responsable, fechas, estado y borrar texto mantienen significado y total',async({page,credentials})=>{
  await login(page,credentials.password);await period(page);
  const original=JSON.parse(authData('expenses-total'));
  for(const term of ['administrador de PRUEBA','E2E.ADM']) {
    await query(page).fill(term);await expect(page.getByText('Mostrando 1–25 de 451 resultados',{exact:true})).toBeVisible();
  }
  await query(page).fill('cafe');await page.getByLabel('Estado',{exact:true}).selectOption('BAJA');await size(page).selectOption('100');
  await expect(page.getByText('Mostrando 1–100 de 125 resultados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Siguiente página',exact:true}).click();await expect(page.getByText('Mostrando 101–125 de 125 resultados',{exact:true})).toBeVisible();
  await page.getByLabel('Desde',{exact:true}).fill('2024-03-01');await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Borrar búsqueda',exact:true}).click();
  await expect(size(page)).toHaveValue('100');await expect(page.getByLabel('Estado',{exact:true})).toHaveValue('BAJA');
  await expect(page.getByLabel('Desde',{exact:true})).toHaveValue('2024-03-01');
  await page.getByLabel('Estado',{exact:true}).selectOption('VIGENTE');await expect(page.getByText('Mostrando 1–100 de 201 resultados',{exact:true})).toBeVisible();
  for(const term of ['1.25','2024-03-01','%','_']) {await query(page).fill(term);await expect(page.getByText('Mostrando 0–0 de 0 resultados',{exact:true})).toBeVisible();}
  await query(page).fill('');await expect(page.locator('tbody tr')).toHaveCount(100);
  await page.getByLabel('Desde',{exact:true}).fill('2024-03-02');await expect(page.getByRole('alert')).toContainText('Revisá el período');
  await expect(page.locator('tbody tr')).toHaveCount(0);await expect(page.getByText(/^Mostrando /)).toHaveCount(0);
  expect(JSON.parse(authData('expenses-total'))).toEqual(original);
});

test('T82 respuesta demorada no reemplaza filtros nuevos; error se recupera sin resultados antiguos',async({page,credentials})=>{
  await login(page,credentials.password);await period(page);let release!:()=>void;let arrived=false;const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/expenses?*',async route=>{
    if(new URL(route.request().url()).searchParams.get('q')!=='cafe')return route.continue();
    const response=await route.fetch();arrived=true;await gate;await route.fulfill({response}).catch(()=>{});
  });
  await query(page).fill('cafe');await expect.poll(()=>arrived).toBe(true);await expect(page.locator('tbody tr')).toHaveCount(0);
  await query(page).fill('otros');await expect(page.getByText('Mostrando 1–25 de 201 resultados',{exact:true})).toBeVisible();
  release();await page.unrouteAll({behavior:'wait'});await expect(page.locator('tbody')).not.toContainText('Café');
  await page.route('**/api/expenses?*',route=>route.abort('failed'));await query(page).fill('cafe');
  await expect(page.getByRole('alert')).toContainText('No pudimos actualizar los gastos');await expect(page.locator('tbody tr')).toHaveCount(0);
  await page.unrouteAll();await page.getByRole('button',{name:'Consultar gastos',exact:true}).click();
  await expect(page.getByText('Mostrando 1–25 de 250 resultados',{exact:true})).toBeVisible();
  await query(page).fill('x'.repeat(121));await expect(page.getByRole('alert')).toContainText('Usá hasta 120 caracteres');await expect(page.locator('tbody tr')).toHaveCount(0);
});

test('T82 baja actualiza el filtro al volver; tabla angosta accesible y sesión nueva limpia criterios',async({page,credentials},info)=>{
  await login(page,credentials.password);await period(page);await query(page).fill('cafe');await size(page).selectOption('10');
  await page.getByLabel('Estado',{exact:true}).selectOption('VIGENTE');await expect(page.getByText('Mostrando 1–10 de 125 resultados',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:/Ver gasto/}).first().click();await page.getByRole('button',{name:'Revisar baja',exact:true}).click();
  await page.getByLabel('Confirmo la baja definitiva de este gasto.').check();await page.getByRole('button',{name:'Confirmar baja',exact:true}).click();
  await expect(page.getByText('Dado de baja',{exact:true})).toBeVisible();await page.getByRole('link',{name:'Volver a gastos',exact:true}).click();
  await expect(page.getByText('Mostrando 1–10 de 124 resultados',{exact:true})).toBeVisible();
  await page.setViewportSize({width:390,height:844});const scroll=page.getByRole('region',{name:'Filas de gastos',exact:true});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await scroll.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);await scroll.focus();await page.keyboard.press('ArrowRight');
  await expect.poll(()=>scroll.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('gastos-angostos.png'),fullPage:true});
  await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();await page.getByLabel('Usuario',{exact:true}).fill('e2e.admin');
  await page.getByLabel('Contraseña',{exact:true}).fill(credentials.password);await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await page.getByRole('link',{name:'Gastos',exact:true}).click();await expect(query(page)).toHaveValue('');await expect(size(page)).toHaveValue('25');
  await expect(page.getByLabel('Estado',{exact:true})).toHaveValue('');
});

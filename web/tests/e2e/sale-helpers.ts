import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Set up a cart using the real secondary search UI. API read only identifies
// the fixture's label; adding and editing still go through operator controls.
export async function addProduct(page: Page, id: string, quantity = '1') {
  const response = await page.request.get(`/api/products/${id}`); expect(response.ok()).toBe(true);
  const { product } = await response.json() as { product: { code: string; name: string } };
  const field = page.getByLabel(`Cantidad de ${product.code}`, { exact: true });
  const before = await field.count() ? Number(await field.inputValue()) : 0;
  await page.getByRole('button', { name: 'Buscar producto', exact: true }).click();
  await page.getByLabel('Nombre o código interno, código de barras o descripción', { exact: true }).fill(product.code);
  await page.getByRole('button', { name: `Seleccionar ${product.code} · ${product.name}`, exact: true }).click();
  await expect(field).toHaveValue(String(before + 1));
  if (quantity !== '1') { await field.fill(String(before + Number(quantity))); await field.press('Enter'); await expect(field).toHaveValue(String(before + Number(quantity))); }
}

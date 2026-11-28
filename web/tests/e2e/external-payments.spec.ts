import { test, expect, authData } from './fixtures.ts';

test('núcleo externo: historial, lectura, ticket y devolución sin habilitar cobros ni declaración de efectivo', async ({page,backend,credentials}) => {
  void backend;
  const ids = JSON.parse(authData('external-payments')) as Record<'qr'|'debit'|'credit'|'pending'|'incident',string>;
  await page.goto('/#/ventas/historial');
  await page.getByLabel('Usuario',{exact:true}).fill('e2e.admin');
  await page.getByLabel('Contraseña',{exact:true}).fill(credentials.password);
  await page.getByRole('button',{name:'Ingresar',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Ventas',exact:true})).toBeVisible();
  for (const label of ['Mercado Pago · QR','Mercado Pago · Point · Débito','Mercado Pago · Point · Crédito']) {
    await expect(page.getByRole('table').getByText(label,{exact:false}).first()).toBeVisible();
  }
  await page.goto('/#/ventas/'+ids.pending);
  await expect(page.getByRole('heading',{name:'Consulta del pago externo'})).toBeVisible();
  await expect(page.getByText(/Preparado, sin envío/)).toBeVisible();
  await expect(page.getByText('Consultas en pausa. Se conserva la operación; no vuelvas a cobrar.')).toBeVisible();
  await expect(page.getByRole('button',{name:/Confirmar recepción|Reiterar declaración|Iniciar cobro|Cancelar venta/})).toHaveCount(0);
  await page.goto('/#/ventas/'+ids.incident);
  await expect(page.getByRole('status').filter({hasText:'aprobación tardía contradictoria'})).toBeVisible();
  await expect(page.getByRole('button',{name:/Confirmar recepción|Confirmar venta|Cancelar venta/})).toHaveCount(0);
  await page.goto('/#/ventas/'+ids.credit);
  await page.getByRole('button',{name:'Imprimir ticket',exact:true}).click();
  const ticket=page.getByRole('dialog');
  await expect(ticket.getByText('Comprobante no fiscal',{exact:true})).toBeVisible();
  await expect(ticket.getByText(/Pago: Mercado Pago · Point · Crédito/)).toBeVisible();
  await expect(ticket.getByText(/Aprobación verificada/)).toBeVisible();
  await expect(ticket.getByText(/No reemplaza una factura autorizada ni un comprobante del proveedor/)).toBeVisible();
  await page.getByRole('button',{name:'Cerrar ticket',exact:true}).click();
  await page.getByRole('button',{name:'Registrar devolución',exact:true}).click();
  await page.getByLabel('Motivo de devolución',{exact:true}).fill('Ensayo sintético, sin devolución oficial');
  await page.getByLabel(/^Declaro que el total/).check();
  await expect(page.getByRole('button',{name:'Registrar devolución realizada'})).toBeDisabled();
  await page.getByLabel('Justificación si no hay constancia').fill('Constancia sintética no disponible');
  await page.getByLabel(/^Declaro que el total/).check();
  await page.getByRole('button',{name:'Registrar devolución realizada'}).click();
  await expect(page.getByRole('heading',{name:'Devolución registrada',exact:true})).toBeVisible();
  await expect(page.getByText('Constancia sintética no disponible',{exact:true})).toBeVisible();
  const response=await page.request.get('/api/sales/'+ids.credit); expect(response.status()).toBe(200);
  const {sale}=await response.json(); expect(sale.refund.method).toBe('POS'); expect(sale.state).toBe('CONFIRMADA');
  expect(sale.payment.instrument).toBe('CREDITO'); expect(sale.refund.receiptReference).toBeNull();
});

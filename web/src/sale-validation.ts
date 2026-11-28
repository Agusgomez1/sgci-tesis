import { displayPrice } from './api/products.ts';
import type { SaleIssue } from '../../backend/src/shared/sale-validation.ts';

export function saleIssueMessage(issue: SaleIssue): string {
  switch (issue.reason) {
    case 'INSUFFICIENT_STOCK': return `Solicitaste ${issue.requested} ${issue.requested === 1 ? 'unidad' : 'unidades'}; disponibles al validar: ${issue.available}.`;
    case 'PRICE_CHANGED': return `Precio cambiado: anterior ${displayPrice(issue.previous)}; vigente al validar ${displayPrice(issue.current)}. Revisá y aceptá nuevamente antes de cobrar.`;
    case 'PRODUCT_INACTIVE': return 'Producto inactivo al validar.';
    case 'PRODUCT_UNAVAILABLE': return 'Producto no disponible al validar.';
    case 'CATALOG_CHANGED': return 'Los datos del producto cambiaron. Revisá el detalle vigente antes de aceptarlo.';
    case 'INVALID_QUANTITY': return 'Cantidad inválida: ingresá un entero entre 1 y 2147483647.';
    case 'REVISION_CHANGED': return 'Esta revisión quedó desactualizada. Consultá la venta vigente antes de continuar.';
    case 'DETAIL_FIXED': return 'El detalle ya está fijado por un cobro iniciado. Consultá esta misma operación.';
    case 'STATE_CHANGED': return 'El estado de la venta cambió. Consultá esta misma operación antes de continuar.';
    case 'DETAIL_INCONSISTENT': return 'No se pudo validar la coherencia del detalle. Consultá esta misma venta con el Administrador.';
    case 'CONSOLIDATION_FAILED': return 'No se pudo completar la confirmación comercial. Se conserva el pago recibido; requiere resolución del Administrador.';
  }
}

export function saleRejectionMessage(code?: string): string {
  switch (code) {
    case 'SALE_CHANGED': return 'La preparación cambió. Consultá y revisá el detalle vigente antes de aceptarlo.';
    case 'SALE_FIXED': return 'El detalle ya está fijado por un cobro iniciado. Consultá esta misma operación.';
    case 'SALE_UNAVAILABLE': return 'No se aceptó la operación por una condición de productos o stock. No hay detalle verificado por producto en esta respuesta.';
    case 'PAYMENT_CONFLICT': return 'La operación no es compatible con el cobro o estado conservado. Consultá esta misma venta.';
    case 'CASH_NOT_RECEIVED': return 'Todavía no se declaró la recepción del efectivo. Consultá esta misma operación.';
    case 'SALE_REFUNDED': return 'La venta tiene una devolución registrada y no puede confirmarse. Consultá su resolución.';
    case 'REFUND_CONFLICT': return 'Ya existe una devolución registrada con otros datos. Consultá el registro conservado.';
    default: return 'No se aceptó la operación. Revisá los datos y consultá esta misma venta antes de continuar; el detalle ingresado se conserva.';
  }
}

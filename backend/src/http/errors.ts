import { DatabaseError } from 'pg';
import type { ErrorRequestHandler } from 'express';
import { parseSaleValidation } from '../shared/sale-validation.ts';
import type { SaleValidation } from '../shared/sale-validation.ts';

const errors = {
  INVALID_INPUT: { status: 400, message: 'Los datos ingresados no son válidos.' },
  EXPENSE_CONFLICT: { status: 409, message: 'La identidad del gasto ya está utilizada con otros datos. Consultá el registro conservado.' },
  USERNAME_TAKEN: { status: 409, message: 'El nombre de usuario ya está en uso.' },
  PRODUCT_CODE_TAKEN: { status: 409, message: 'El código de producto ya está en uso.' },
  PRODUCT_BARCODE_TAKEN: { status: 409, message: 'El código de barras ya está asignado a un producto, incluso si está inactivo.' },
  PRODUCT_BARCODE_CHANGED: { status: 409, message: 'El código de barras cambió. Consultá y revisá el producto antes de guardar nuevamente.' },
  PRODUCT_BARCODE_AMBIGUOUS: { status: 409, message: 'El código de barras coincide con más de un producto. No se puede seleccionar.' },
  PRODUCT_BARCODE_INACTIVE: { status: 404, message: 'Ese código corresponde a un producto inactivo.' },
  PRODUCT_BARCODE_UNAVAILABLE: { status: 404, message: 'No hay un producto activo con ese código de barras.' },
  STOCK_CHANGED: { status: 409, message: 'El stock cambió desde la revisión. Revisá nuevamente el conteo y la diferencia antes de confirmar.' },
  SALE_CHANGED: { status: 409, message: 'La preparación cambió. Consultá y revisá el detalle vigente antes de aceptarlo.' },
  SALE_FIXED: { status: 409, message: 'El detalle asociado al inicio del cobro ya está fijado.' },
  SALE_UNAVAILABLE: { status: 409, message: 'Hay productos no disponibles o stock insuficiente. Revisá la preparación.' },
  CASH_NOT_RECEIVED: { status: 409, message: 'Todavía no se declaró la recepción del efectivo.' },
  PAYMENT_CONFLICT: { status: 409, message: 'La operación no es compatible con el cobro conservado.' },
  REFUND_CONFLICT: { status: 409, message: 'Ya existe una devolución registrada con otros datos. Consultá el registro conservado.' },
  SALE_REFUNDED: { status: 409, message: 'La venta pendiente tiene una devolución total registrada y no puede confirmarse.' },
  AUTH_FAILED: { status: 401, message: 'No se pudo iniciar sesión con las credenciales ingresadas.' },
  UNAUTHENTICATED: { status: 401, message: 'Se requiere una sesión vigente.' },
  FORBIDDEN: { status: 403, message: 'Acceso no autorizado.' },
  AUTH_THROTTLED: { status: 429, message: 'Acceso temporalmente limitado. Intentá nuevamente más tarde.' },
  AUTH_BUSY: { status: 503, message: 'Autenticación temporalmente no disponible.' },
  INVALID_JSON: { status: 400, message: 'El cuerpo debe contener un objeto o arreglo JSON válido.' },
  NOT_FOUND: { status: 404, message: 'Recurso no encontrado.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'El cuerpo supera el tamaño permitido.' },
  UNSUPPORTED_ENCODING: { status: 415, message: 'La codificación del cuerpo no está admitida.' },
  INTERNAL_ERROR: { status: 500, message: 'Ocurrió un error interno.' },
} as const;

type ErrorCode = keyof typeof errors;
export type ErrorReporter = (requestId: string) => void;

export class HttpError extends Error {
  readonly code: ErrorCode;
  readonly validation: SaleValidation | undefined;

  constructor(code: ErrorCode, validation?: SaleValidation) {
    super(errors[code].message);
    this.name = 'HttpError';
    this.code = code;
    this.validation = validation;
  }
}

function classifyError(error: unknown): ErrorCode {
  if (error instanceof HttpError) return error.code;
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'entity.parse.failed') return 'INVALID_JSON';
    if (error.type === 'entity.too.large') return 'PAYLOAD_TOO_LARGE';
    if (error.type === 'encoding.unsupported' || error.type === 'charset.unsupported') {
      return 'UNSUPPORTED_ENCODING';
    }
  }
  return 'INTERNAL_ERROR';
}

function reportUnexpectedError(requestId: string): void {
  console.error(JSON.stringify({ level: 'error', code: 'INTERNAL_ERROR', requestId }));
}

export function errorHandler(report: ErrorReporter = reportUnexpectedError): ErrorRequestHandler {
  return (error: unknown, _req, res, _next) => {
    const code = classifyError(error);
    const requestId = String(res.getHeader('X-Request-Id'));
    res.locals.diagnosticCode = code === 'INTERNAL_ERROR' && error instanceof DatabaseError
      ? 'PERSISTENCE_ERROR' : code;
    if (code === 'INTERNAL_ERROR') report(requestId);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const { status, message } = errors[code];
    const validation = error instanceof HttpError &&
      ['INVALID_INPUT', 'SALE_CHANGED', 'SALE_FIXED', 'SALE_UNAVAILABLE', 'PAYMENT_CONFLICT'].includes(code)
      ? parseSaleValidation(error.validation) : undefined;
    res.status(status).json({ error: { code, message, requestId, ...(validation ? { validation } : {}) } });
  };
}

import { HttpError } from '../http/errors.ts';

export function barcodeValue(value: unknown): string {
  // Reject rather than trim, normalize case, coerce numbers or remove reader controls.
  if (typeof value !== 'string' || value.length < 1 || value.length > 64 || /[^A-Za-z0-9._-]/.test(value)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value;
}

export function barcodeVersion(value: unknown): string {
  if (typeof value !== 'string' || /[^0-9]/.test(value) || !/^(0|[1-9][0-9]{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw new HttpError('INVALID_INPUT');
  }
  return value;
}

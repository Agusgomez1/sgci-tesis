export const BUSINESS_TIME_ZONE = 'America/Argentina/Buenos_Aires';

export function validateDate(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new Error('Fecha inválida: se requiere YYYY-MM-DD.');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error('Fecha de calendario inválida.');
  }
}

export function validateDateRange(from: unknown, through: unknown): void {
  validateDate(from);
  validateDate(through);
  if (from > through) throw new Error('El inicio del período es posterior al fin.');
}

export const businessCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

export function businessDate(instant: Date): string {
  if (!Number.isFinite(instant.getTime())) throw new Error('Instante inválido.');
  const parts = businessCalendar.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value;
  const value = `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
  validateDate(value);
  return value;
}

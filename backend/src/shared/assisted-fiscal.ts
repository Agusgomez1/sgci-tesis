export interface FiscalParty {
  name: string;
  identity: string;
  condition: 'RI' | 'CF';
}
export interface ExternalDocument {
  id: string;
  kind: 'FACTURA' | 'NC';
  class: 'A' | 'B';
  number: number;
  point: number;
  amount: string;
  date: string;
  cae: string | null;
  original: string | null;
  previous: string | null;
  reason: string | null;
  actor: string;
  registeredAt: string;
  training: boolean;
  issuer: FiscalParty;
  recipient: FiscalParty;
}
export interface ExternalHistory {
  documents: ExternalDocument[];
  next: string | null;
}
export interface AssistedFlag {
  training: boolean;
  registered: boolean;
}
export interface AssistedSale {
  id: string;
  revision: string;
  state: string;
  total: string;
  issuer: FiscalParty | null;
  recipient: FiscalParty | null;
  documents: ExternalDocument[];
  training: boolean;
  refunded: boolean;
  next: string | null;
  count: number;
  amounts: { base: string; vat: string; gross: string };
  lines: {
    product: string;
    code: string;
    name: string;
    quantity: number;
    price: string;
    base: string;
    vat: string;
    gross: string;
  }[];
}
export const assistedOrigin = (training: boolean) =>
  training ? 'Ensayo sintético sin validez fiscal' : 'Comprobante externo registrado por el Administrador';
export function validExternalHistory(p: ExternalHistory) {
  return (
    !!p &&
    Array.isArray(p.documents) &&
    p.documents.length <= 100 &&
    (p.next === null || /^\d+$/.test(p.next)) &&
    p.documents.every(
      (d) =>
        d &&
        ['FACTURA', 'NC'].includes(d.kind) &&
        ['A', 'B'].includes(d.class) &&
        typeof d.id === 'string' &&
        typeof d.actor === 'string' &&
        typeof d.registeredAt === 'string' &&
        typeof d.date === 'string' &&
        typeof d.amount === 'string' &&
        Number.isInteger(d.number) &&
        Number.isInteger(d.point) &&
        typeof d.issuer?.name === 'string' &&
        typeof d.recipient?.name === 'string' &&
        (d.training === true
          ? d.cae === null
          : d.training === false && typeof d.cae === 'string' && /^\d{14}$/.test(d.cae)),
    )
  );
}
export function validAssistedFlag(f: AssistedFlag) {
  return !!f && typeof f.training === 'boolean' && typeof f.registered === 'boolean';
}
export function validAssistedSale(s: AssistedSale) {
  const decimal = (v: unknown) => typeof v === 'string' && /^\d+\.\d{2}$/.test(v);
  const party = (p: FiscalParty | null) =>
    p === null ||
    (!!p &&
      typeof p.name === 'string' &&
      typeof p.identity === 'string' &&
      ['RI', 'CF'].includes(p.condition));
  return (
    !!s &&
    typeof s.id === 'string' &&
    typeof s.training === 'boolean' &&
    ['CONFIRMADA', 'ANULADA'].includes(s.state) &&
    party(s.issuer) &&
    party(s.recipient) &&
    decimal(s.amounts?.base) &&
    decimal(s.amounts.vat) &&
    decimal(s.total) &&
    Number.isSafeInteger(s.count) &&
    s.count > 0 &&
    (s.next === null || /^[1-9]\d*$/.test(s.next)) &&
    Array.isArray(s.lines) &&
    s.lines.length <= 100 &&
    s.lines.every(
      (l) =>
        l &&
        typeof l.product === 'string' &&
        typeof l.name === 'string' &&
        Number.isSafeInteger(l.quantity) &&
        l.quantity > 0 &&
        [l.price, l.base, l.vat, l.gross].every(decimal),
    )
  );
}

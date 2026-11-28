import { formatArs, parseArs } from './money.ts';

export type SaleIssue =
  | { reason: 'INSUFFICIENT_STOCK'; productId: string; requested: number; available: number }
  | { reason: 'PRICE_CHANGED'; productId: string; previous: string; current: string }
  | { reason: 'PRODUCT_INACTIVE' | 'PRODUCT_UNAVAILABLE' | 'CATALOG_CHANGED' | 'INVALID_QUANTITY'; productId: string }
  | { reason: 'REVISION_CHANGED' | 'DETAIL_FIXED' | 'STATE_CHANGED' | 'DETAIL_INCONSISTENT' | 'CONSOLIDATION_FAILED' };
export interface SaleValidation {
  phase: 'INPUT' | 'PREPARE' | 'COLLECTION' | 'CONSOLIDATION';
  observedAt: string;
  revisionId: string | null;
  issues: SaleIssue[];
}
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d*)(\.\d{1,2})?$/.test(v);

/** Project only verified protocol fields. Never forward SQL/provider text, even on a known status. */
export function parseSaleValidation(value: unknown): SaleValidation | undefined {
  if (!record(value) || typeof value.phase !== 'string' || !['INPUT', 'PREPARE', 'COLLECTION', 'CONSOLIDATION'].includes(value.phase) ||
      typeof value.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value.observedAt) || !Number.isFinite(Date.parse(value.observedAt)) ||
      (value.revisionId !== null && !uuid(value.revisionId)) || !Array.isArray(value.issues) || !value.issues.length) return;
  const issues: SaleIssue[] = [];
  for (const row of value.issues) {
    if (!record(row)) return;
    const { reason } = row;
    if (reason === 'REVISION_CHANGED' || reason === 'DETAIL_FIXED' || reason === 'STATE_CHANGED' ||
        reason === 'DETAIL_INCONSISTENT' || reason === 'CONSOLIDATION_FAILED') {
      if (row.productId !== undefined) return;
      issues.push({ reason });
      continue;
    }
    if (!uuid(row.productId)) return;
    const productId = row.productId.toLowerCase();
    if (reason === 'INSUFFICIENT_STOCK' && integer(row.requested) && row.requested > 0 && integer(row.available) && row.requested > row.available) {
      issues.push({ reason, productId, requested: row.requested, available: row.available });
    } else if (reason === 'PRICE_CHANGED' && amount(row.previous) && amount(row.current) &&
        parseArs(row.previous) > 0n && parseArs(row.current) > 0n && parseArs(row.previous) !== parseArs(row.current)) {
      issues.push({ reason, productId, previous: formatArs(parseArs(row.previous)), current: formatArs(parseArs(row.current)) });
    } else if (reason === 'PRODUCT_INACTIVE' || reason === 'PRODUCT_UNAVAILABLE' || reason === 'CATALOG_CHANGED' || reason === 'INVALID_QUANTITY') {
      issues.push({ reason, productId });
    } else return;
  }
  return { phase: value.phase as SaleValidation['phase'], observedAt: new Date(value.observedAt).toISOString(),
    revisionId: value.revisionId === null ? null : (value.revisionId as string).toLowerCase(), issues };
}

/** Persisted evidence may have been produced by an administrator; redact again for each reader. */
export function visibleSaleValidation(value: unknown, administrator: boolean): SaleValidation | undefined {
  const validation = parseSaleValidation(value);
  if (!validation || administrator) return validation;
  const hidden = new Set(validation.issues.filter(i => i.reason === 'PRODUCT_INACTIVE').map(i => 'productId' in i ? i.productId : ''));
  return { ...validation, issues: validation.issues.flatMap((issue): SaleIssue[] => {
    if (issue.reason === 'PRODUCT_INACTIVE') return [{ reason: 'PRODUCT_UNAVAILABLE', productId: issue.productId }];
    return 'productId' in issue && hidden.has(issue.productId) ? [] : [issue];
  }) };
}

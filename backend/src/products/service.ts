import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { formatArs, parseArs } from '../shared/money.ts';
import { barcodeValue, barcodeVersion } from './barcode.ts';
import { productSearch, productSearchCursor } from './search.ts';
import { descriptiveText, tableCursor, tablePosition, tableQuery } from '../shared/table-query.ts';

const columns = 'id, code, name, description, price, minimum_stock AS "minimumStock", stock, active, barcode, barcode_version AS "barcodeVersion"';
interface Product {
  id: string; code: string; name: string; description: string;
  price: string; minimumStock: number; stock: number; active: boolean;
  barcode: string | null; barcodeVersion: string;
}

function exactFields(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      keys.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !keys.includes(key) && !optional.includes(key))) throw new HttpError('INVALID_INPUT');
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number, multiline = false): string {
  if (typeof value !== 'string' || [...value.trim()].length > max || value.includes('\0') ||
      (!multiline && (!value.trim() || /[\r\n]/.test(value)))) throw new HttpError('INVALID_INPUT');
  return value.trim();
}
export function productId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError('INVALID_INPUT');
  }
  return value;
}
function details(body: unknown, editing = false) {
  const input = exactFields(body, ['code', 'name', 'description', 'price', 'minimumStock'],
    editing ? ['barcode', 'expectedBarcodeVersion'] : ['barcode']);
  const hasBarcode = Object.hasOwn(input, 'barcode');
  if (editing && hasBarcode !== Object.hasOwn(input, 'expectedBarcodeVersion')) throw new HttpError('INVALID_INPUT');
  const barcode = hasBarcode ? (input.barcode === null ? null : barcodeValue(input.barcode)) : undefined;
  const expected = editing && hasBarcode ? barcodeVersion(input.expectedBarcodeVersion) : undefined;
  const code = text(input.code, 64);
  const name = text(input.name, 120);
  const description = text(input.description, 2000, true);
  let price: string;
  try {
    const cents = parseArs(input.price);
    if (cents <= 0n) throw new Error('Precio no positivo');
    price = formatArs(cents);
  } catch { throw new HttpError('INVALID_INPUT'); }
  const minimumStock = input.minimumStock;
  if (typeof minimumStock !== 'number' || !Number.isInteger(minimumStock) || minimumStock < 0 || minimumStock > 2147483647) {
    throw new HttpError('INVALID_INPUT');
  }
  return { values: [code, name, description, price, minimumStock], barcode, expected };
}
function present(row: Product): Product {
  return { ...row, price: formatArs(parseArs(row.price)) };
}
async function unique<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505' && 'constraint' in error) {
      if (error.constraint === 'products_code_key') throw new HttpError('PRODUCT_CODE_TAKEN');
      if (error.constraint === 'products_barcode_key') throw new HttpError('PRODUCT_BARCODE_TAKEN');
    }
    throw error;
  }
}

export class ProductService {
  private pool: Pool;
  constructor(pool: Pool) { this.pool = pool; }

  async list(principal: Principal, after: unknown, lowStock = false) {
    authorize(principal, lowStock ? 'stock.low' : 'products.read');
    const cursor = after === undefined ? null : productId(after);
    // Immutable ordering; codes, names and stock may change without moving the UUID.
    const { rows } = await this.pool.query<Product>(`SELECT ${columns} FROM sgci.products
      WHERE ($1::uuid IS NULL OR id > $1) AND ($2::boolean OR active)
        AND (NOT $3::boolean OR (active AND stock <= minimum_stock))
      ORDER BY id LIMIT 101`, [cursor, principal.role === 'ADMINISTRADOR', lowStock]);
    const products = rows.slice(0, 100).map(present);
    return { products, next: rows.length > 100 ? products.at(-1)!.id : null };
  }
  async get(principal: Principal, value: unknown) {
    authorize(principal, 'products.read');
    const { rows } = await this.pool.query<Product>(`SELECT ${columns} FROM sgci.products
      WHERE id=$1 AND ($2::boolean OR active)`, [productId(value), principal.role === 'ADMINISTRADOR']);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return present(rows[0]);
  }
  async listPage(principal: Principal, query: Record<string, unknown>, lowStock = false) {
    authorize(principal, lowStock ? 'stock.low' : 'products.read');
    if (Object.keys(query).some(key => !['after', 'q', 'limit'].includes(key))) throw new HttpError('INVALID_INPUT');
    if (query.q === undefined && query.limit === undefined) return this.list(principal, query.after, lowStock);
    const { term, limit } = tableQuery(query);
    const all = principal.role === 'ADMINISTRADOR';
    const scope = ['products', lowStock, all, term, limit];
    const position = tablePosition(query.after, scope);
    if (position && position.length !== 1) throw new HttpError('INVALID_INPUT');
    const after = position ? productId(position[0]).toLowerCase() : null;
    // Count, position and rows share one PostgreSQL statement snapshot. The cursor
    // restricts only the page, never the total authorized result.
    const { rows } = await this.pool.query<Product & { filtered_total: string; page_offset: string }>(`
      WITH filtered AS MATERIALIZED (
        SELECT id FROM sgci.products WHERE ($1::boolean OR active)
          AND (NOT $2::boolean OR (active AND stock <= minimum_stock))
          AND ($3::text = '' OR strpos(${descriptiveText('name')}, ${descriptiveText('$3::text')}) > 0
            OR strpos(${descriptiveText('description')}, ${descriptiveText('$3::text')}) > 0
            OR strpos(lower(code), lower($3)) > 0 OR strpos(lower(barcode), lower($3)) > 0)
      ), meta AS (
        SELECT count(*)::text filtered_total, count(*) FILTER (WHERE id <= $4::uuid)::text page_offset FROM filtered
      ), page AS (
        SELECT id FROM filtered WHERE ($4::uuid IS NULL OR id > $4) ORDER BY id LIMIT $5
      ), details AS (SELECT ${columns} FROM sgci.products JOIN page USING (id))
      SELECT details.*, meta.* FROM meta LEFT JOIN details ON true ORDER BY details.id`, [all, lowStock, term, after, limit + 1]);
    const products = rows.filter(row => row.id !== null).slice(0, limit).map(row => {
      const { filtered_total, page_offset, ...product } = row;
      void filtered_total; void page_offset;
      return present(product);
    });
    return { products, next: rows.length > limit ? tableCursor(scope, [products.at(-1)!.id]) : null,
      total: rows[0]!.filtered_total, offset: rows[0]!.page_offset, limit, query: term };
  }
  async search(principal: Principal, query: Record<string, unknown>) {
    authorize(principal, 'products.read');
    const { term, after } = productSearch(query);
    // Literal substring, not SQL wildcards. UUID order survives editable names/codes.
    const { rows } = await this.pool.query<Product>(`SELECT ${columns} FROM sgci.products
      WHERE active AND ($1::uuid IS NULL OR id > $1)
        AND (strpos(lower(name),lower($2)) > 0 OR strpos(lower(code),lower($2)) > 0)
      ORDER BY id LIMIT 101`, [after, term]);
    const products = rows.slice(0, 100).map(present);
    return { products, query: term, next: rows.length > 100 ? productSearchCursor(term, products.at(-1)!.id) : null };
  }
  async create(principal: Principal, body: unknown) {
    authorize(principal, 'products.manage');
    const { values, barcode } = details(body);
    return unique(async () => {
      const supplied = barcode !== undefined;
      const { rows } = await this.pool.query<Product>(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock${supplied ? ',barcode' : ''})
        VALUES ($1,$2,$3,$4,$5,$6${supplied ? ',$7' : ''}) RETURNING ${columns}`,
      [randomUUID(), ...values, ...(supplied ? [barcode] : [])]);
      return present(rows[0]!);
    });
  }
  async edit(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'products.manage');
    const id = productId(value);
    const { values, barcode, expected } = details(body, true);
    const assignment = 'code=$2, name=$3, description=$4, price=$5, minimum_stock=$6';
    if (barcode === undefined) return unique(() => this.update(id, assignment, values));
    return unique(async () => {
      // PostgreSQL rechecks the version after waiting for a concurrent row writer.
      const { rows } = await this.pool.query<Product>(`UPDATE sgci.products SET ${assignment}, barcode=$7
        WHERE id=$1 AND barcode_version=$8::bigint RETURNING ${columns}`, [id, ...values, barcode, expected]);
      if (rows[0]) return present(rows[0]);
      const exists = await this.pool.query('SELECT id FROM sgci.products WHERE id=$1', [id]);
      throw new HttpError(exists.rowCount ? 'PRODUCT_BARCODE_CHANGED' : 'NOT_FOUND');
    });
  }
  async lookupBarcode(principal: Principal, value: unknown) {
    authorize(principal, 'products.lookupBarcode');
    const barcode = barcodeValue(value);
    // Query all matches before checking activity; never silently pick an ambiguous row.
    const { rows } = await this.pool.query<Product>(`SELECT ${columns} FROM sgci.products WHERE barcode=$1 LIMIT 2`, [barcode]);
    if (rows.length > 1) throw new HttpError('PRODUCT_BARCODE_AMBIGUOUS');
    if (!rows[0]?.active) throw new HttpError('PRODUCT_BARCODE_UNAVAILABLE');
    return present(rows[0]);
  }
  async setActive(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'products.manage');
    const id = productId(value);
    const input = exactFields(body, ['active']);
    if (typeof input.active !== 'boolean') throw new HttpError('INVALID_INPUT');
    return this.update(id, 'active=$2', [input.active]);
  }
  private async update(id: string, assignment: string, values: unknown[]) {
    // One atomic statement changes only catalog columns; never read/write a stock snapshot.
    const { rows } = await this.pool.query<Product>(`UPDATE sgci.products SET ${assignment} WHERE id=$1 RETURNING ${columns}`, [id, ...values]);
    if (!rows[0]) throw new HttpError('NOT_FOUND');
    return present(rows[0]);
  }
}

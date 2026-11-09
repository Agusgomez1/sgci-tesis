import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { authorize } from '../auth/identity.ts';
import type { Principal } from '../auth/identity.ts';
import { HttpError } from '../http/errors.ts';
import { formatArs, parseArs } from '../shared/money.ts';

const columns = 'id, code, name, description, price, minimum_stock AS "minimumStock", stock, active';
interface Product {
  id: string; code: string; name: string; description: string;
  price: string; minimumStock: number; stock: number; active: boolean;
}

function exactFields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== keys.sort().join(',')) throw new HttpError('INVALID_INPUT');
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
function details(body: unknown) {
  const input = exactFields(body, ['code', 'name', 'description', 'price', 'minimumStock']);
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
  return [code, name, description, price, minimumStock];
}
function present(row: Product): Product {
  return { ...row, price: formatArs(parseArs(row.price)) };
}
async function unique<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505' &&
        'constraint' in error && error.constraint === 'products_code_key') throw new HttpError('PRODUCT_CODE_TAKEN');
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
  async create(principal: Principal, body: unknown) {
    authorize(principal, 'products.manage');
    const values = details(body);
    return unique(async () => {
      const { rows } = await this.pool.query<Product>(`INSERT INTO sgci.products (id,code,name,description,price,minimum_stock)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`, [randomUUID(), ...values]);
      return present(rows[0]!);
    });
  }
  async edit(principal: Principal, value: unknown, body: unknown) {
    authorize(principal, 'products.manage');
    const id = productId(value);
    const values = details(body);
    return unique(() => this.update(id, 'code=$2, name=$3, description=$4, price=$5, minimum_stock=$6', values));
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

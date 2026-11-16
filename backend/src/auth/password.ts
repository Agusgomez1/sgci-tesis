import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../http/errors.ts';

// Stable Node primitive; OWASP scrypt profile N=2^17, r=8, p=1 (128 MiB).
const prefix = 'scrypt$131072$8$1';
let running = 0;
const waiting: Array<() => void> = [];

async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (running >= 2) {
    if (waiting.length >= 20) throw new HttpError('AUTH_BUSY');
    await new Promise<void>(resolve => waiting.push(resolve));
  } else running++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
        (error, key) => error ? reject(error) : resolve(key));
    });
  } finally {
    const next = waiting.shift();
    if (next) next(); else running--;
  }
}

export function validPassword(value: unknown): value is string {
  return typeof value === 'string' && [...value].length >= 12 && [...value].length <= 128 &&
    !value.includes('\0');
}

export async function hashPassword(password: string): Promise<string> {
  if (!validPassword(password)) throw new HttpError('INVALID_INPUT');
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return `${prefix}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const match = /^scrypt\$131072\$8\$1\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(encoded);
  if (!match) throw new Error('Formato de credencial no admitido.');
  const actual = await derive(password, Buffer.from(match[1]!, 'hex'));
  return timingSafeEqual(actual, Buffer.from(match[2]!, 'hex'));
}

// Unknown accounts perform the same derivation, without storing a usable default credential.
export const dummyPasswordHash = `${prefix}$${'00'.repeat(16)}$${'00'.repeat(64)}`;

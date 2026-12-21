export function readApiBase(value: unknown, development: boolean): string {
  if (typeof value !== 'string' || !value || value.length > 500 || value !== value.trim()) throw new Error('API sin configurar.');
  const url = new URL(value);
  const localHttp = development && url.protocol === 'http:' && ['10.0.2.2', '127.0.0.1', 'localhost'].includes(url.hostname);
  if ((!localHttp && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash ||
      !/^\/api\/?$/.test(url.pathname)) throw new Error('API sin configurar.');
  return `${url.origin}/api`;
}

export { isAcademicProfile } from '../../backend/src/shared/payments.ts';

// Separate credentials per API, with an injective encoding using SecureStore's allowed characters.
export const sessionKey = (base: string) => 'sgci.session.' + base.replace(/[^a-zA-Z0-9.-]/g, char => `_${char.charCodeAt(0).toString(16)}_`);

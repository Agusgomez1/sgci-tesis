export function readApiBase(value: unknown): string {
  const invalid = () => new Error('Configuración de conexión inválida. Revisá VITE_API_BASE_URL.');
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\s\\]/.test(value)) throw invalid();
  const relative = value.startsWith('/') && !value.startsWith('//');
  let url: URL;
  try { url = new URL(value, relative ? 'https://sgci.invalid' : undefined); }
  catch { throw invalid(); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw invalid();
  return (relative ? url.pathname : url.origin + url.pathname).replace(/\/$/, '');
}

export function readProxyTarget(value: unknown): string {
  const base = readApiBase(value);
  const url = new URL(base);
  if (url.pathname !== '/') throw new Error('SGCI_API_PROXY_TARGET debe contener solo el origen del backend.');
  return url.origin;
}

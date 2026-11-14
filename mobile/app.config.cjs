const { X509Certificate } = require('node:crypto');
const { readFileSync } = require('node:fs');

module.exports = ({ config }) => {
  const caFile = process.env.SGCI_DEMO_CA_FILE;
  if (!caFile) return config;
  // This distinct local package trusts one supplied public CA for loopback only.
  // It does not alter Expo Go or the system-wide Android trust store.
  try {
    const pem = readFileSync(caFile, 'utf8');
    const cert = new X509Certificate(pem);
    if (!cert.ca || pem.includes('PRIVATE KEY') || Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()) throw new Error();
    const api = new URL(process.env.EXPO_PUBLIC_API_URL ?? '');
    if (api.protocol !== 'https:' || !['localhost', '127.0.0.1', '10.0.2.2'].includes(api.hostname) ||
        api.username || api.password || api.search || api.hash || api.pathname !== '/api') throw new Error();
  } catch { throw new Error('Configuración de demostración inválida: SGCI_DEMO_CA_FILE o EXPO_PUBLIC_API_URL.'); }
  return { ...config, name: 'SGCI Demo local', android: { ...config.android, package: 'ar.edu.davinci.sgci.demo', usesCleartextTraffic: false },
    plugins: [...(config.plugins ?? []), ['./plugins/local-demo-tls.cjs', { caFile }]] };
};

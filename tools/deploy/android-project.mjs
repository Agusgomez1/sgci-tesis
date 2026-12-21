import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';

export function remoteApi(env) {
  if (Object.keys(env).some(key => (key.startsWith('SGCI_DEMO_') || key === 'EXPO_PUBLIC_DEMO_UNIFICADA') && env[key])) throw new Error('No se admite configuración de demo local.');
  const value = env.EXPO_PUBLIC_API_URL;
  const url = new URL(value ?? '');
  if (value !== `${url.origin}/api` || url.protocol !== 'https:' || url.username || url.password ||
      isIP(url.hostname.replace(/^\[|\]$/g, '')) || !url.hostname.includes('.') || url.hostname.endsWith('.') ||
      /(^|\.)(localhost|local|internal)$/.test(url.hostname)) {
    throw new Error('EXPO_PUBLIC_API_URL debe ser un backend público HTTPS terminado en /api.');
  }
  return value;
}

export async function prepareAndroid(destination, env = process.env) {
  const api = remoteApi(env);
  const source = fileURLToPath(new URL('../../mobile/', import.meta.url));
  const target = resolve(destination);
  await mkdir(target); // Never overwrite an installation or previously generated native project.
  for (const name of ['App.tsx', 'index.ts', 'app.json', 'assets', 'sgci-start.cjs', 'metro.config.cjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'src']) {
    await cp(join(source, name), join(target, name), { recursive: true, errorOnExist: true, force: false });
  }
  await mkdir(join(target, 'shared'));
  for (const contract of ['payments.ts', 'fiscal-history.ts', 'assisted-fiscal.ts', 'expense-observations.ts']) {
    await cp(new URL('../../backend/src/shared/' + contract, import.meta.url), join(target, 'shared', contract));
  }
  for (const name of ['config.ts', 'sales.ts', 'SalesScreen.tsx', 'FiscalPage.tsx', 'administration.ts']) {
    const path = join(target, 'src', name);
    await writeFile(path, (await readFile(path, 'utf8')).replaceAll('../../backend/src/shared/', '../shared/'));
  }
  const metro = join(target, 'metro.config.cjs');
  await writeFile(metro, (await readFile(metro, 'utf8')).replace('../backend/src/shared', './shared'));
  await cp(new URL('./remote-android.cjs', import.meta.url), join(target, 'remote-android.cjs'));
  await writeFile(join(target, 'app.config.cjs'), `module.exports = ({ config }) => {
    if (process.env.EXPO_PUBLIC_API_URL !== ${JSON.stringify(api)} ||
        Object.keys(process.env).some(k => (k.startsWith('SGCI_DEMO_') || k === 'EXPO_PUBLIC_DEMO_UNIFICADA') && process.env[k]))
      throw new Error('La URL de compilación cambió o hay configuración local. Generar una copia nueva.');
    return { ...config, name: 'SGCI Académico', version: '0.2.3', android: { ...config.android, versionCode: 5,
      package: 'ar.edu.davinci.sgci.academico', usesCleartextTraffic: false },
      plugins: [...(config.plugins || []), './remote-android.cjs'] };
  };\n`);
  // Install from the copied lockfile under this short path (native CMake paths cannot use a deep junction).
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error();
    await prepareAndroid(process.argv[2]);
    console.info('Copia Android preparada. Ejecutar npm ci --include=dev en destino antes del prebuild.');
  } catch { console.error('No se pudo preparar Android remoto: usar HTTPS público, sin demo y un directorio nuevo.'); process.exitCode = 1; }
}

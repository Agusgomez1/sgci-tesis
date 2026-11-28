import { cp, mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';

export function remoteApi(env) {
  if (Object.keys(env).some(key => key.startsWith('SGCI_DEMO_') && env[key])) throw new Error('No se admite configuración de demo local.');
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
  for (const name of ['App.tsx', 'index.ts', 'app.json', 'metro.config.cjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'src']) {
    await cp(join(source, name), join(target, name), { recursive: true, errorOnExist: true, force: false });
  }
  await mkdir(join(target, 'shared'));
  await cp(fileURLToPath(new URL('../../backend/src/shared/payments.ts', import.meta.url)), join(target, 'shared/payments.ts'));
  for (const name of ['sales.ts', 'SalesScreen.tsx']) {
    const path = join(target, 'src', name);
    await writeFile(path, (await readFile(path, 'utf8')).replaceAll('../../backend/src/shared/payments.ts', '../shared/payments.ts'));
  }
  const metro = join(target, 'metro.config.cjs');
  await writeFile(metro, (await readFile(metro, 'utf8')).replace('../backend/src/shared', './shared'));
  await cp(new URL('./remote-android.cjs', import.meta.url), join(target, 'remote-android.cjs'));
  await writeFile(join(target, 'app.config.cjs'), `module.exports = ({ config }) => {
    if (process.env.EXPO_PUBLIC_API_URL !== ${JSON.stringify(api)} ||
        Object.keys(process.env).some(k => k.startsWith('SGCI_DEMO_') && process.env[k]))
      throw new Error('La URL de compilación cambió o hay configuración local. Generar una copia nueva.');
    return { ...config, name: 'SGCI Académico', android: { ...config.android,
      package: 'ar.edu.davinci.sgci.academico', usesCleartextTraffic: false },
      plugins: [...(config.plugins || []), './remote-android.cjs'] };
  };\n`);
  // Build-time dependencies only; the APK contains its bundle and needs no Metro/ADB reverse.
  await symlink(join(source, 'node_modules'), join(target, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error();
    await prepareAndroid(process.argv[2]);
    console.info('Copia Android remota preparada; compilar release ARM64 y firmar fuera del repositorio.');
  } catch { console.error('No se pudo preparar Android remoto: usar HTTPS público, sin demo y un directorio nuevo.'); process.exitCode = 1; }
}

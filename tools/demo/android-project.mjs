import { cp, mkdir, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Generate native files in a disposable copy, preserving the development checkout.
const source = fileURLToPath(new URL('../../mobile/', import.meta.url));
try {
  if (process.argv.length !== 3 || !process.env.SGCI_DEMO_CA_FILE || !process.env.EXPO_PUBLIC_API_URL) throw new Error();
  const destination = resolve(process.argv[2]);
  await mkdir(destination); // Existing projects are never overwritten.
  for (const name of ['App.tsx', 'index.ts', 'app.json', 'app.config.cjs', 'metro.config.cjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'src', 'plugins']) {
    await cp(join(source, name), join(destination, name), { recursive: true, errorOnExist: true, force: false });
  }
  await symlink(join(source, 'node_modules'), join(destination, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  console.log('Copia Android preparada. Ejecutar prebuild desde la raíz del repositorio y Gradle desde la copia, con las variables de demostración.');
} catch { console.error('No se pudo preparar Android. Se requiere un directorio nuevo, dependencias instaladas y configuración de demostración.'); process.exitCode = 1; }

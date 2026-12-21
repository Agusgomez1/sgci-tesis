import { cp, mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Generate native files in a disposable copy, preserving the development checkout.
const source = fileURLToPath(new URL('../../mobile/', import.meta.url));
try {
  if (process.argv.length !== 3 || !process.env.SGCI_DEMO_CA_FILE || !process.env.EXPO_PUBLIC_API_URL) throw new Error();
  const destination = resolve(process.argv[2]);
  await mkdir(destination); // Existing projects are never overwritten.
  for (const name of ['App.tsx', 'index.ts', 'app.json', 'assets', 'sgci-start.cjs', 'app.config.cjs', 'metro.config.cjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'src', 'plugins']) {
    await cp(join(source, name), join(destination, name), { recursive: true, errorOnExist: true, force: false });
  }
  // Keep the client-only shared contract inside the disposable copy, with no dependency on its parent layout.
  await mkdir(join(destination, 'shared'));
  for (const contract of ['payments.ts', 'fiscal-history.ts', 'assisted-fiscal.ts']) {
    await cp(fileURLToPath(new URL('../../backend/src/shared/'+contract, import.meta.url)), join(destination, 'shared',contract), {errorOnExist:true,force:false});
  }
  for (const name of ['sales.ts','SalesScreen.tsx','FiscalPage.tsx']) {
    const path = join(destination, 'src', name);
    await writeFile(path, (await readFile(path, 'utf8')).replaceAll('../../backend/src/shared/', '../shared/'));
  }
  const metro = join(destination, 'metro.config.cjs');
  await writeFile(metro, (await readFile(metro, 'utf8')).replace('../backend/src/shared', './shared'));
  await symlink(join(source, 'node_modules'), join(destination, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  console.log('Copia Android preparada. Ejecutar prebuild desde la raíz del repositorio y Gradle desde la copia, con las variables de demostración.');
} catch { console.error('No se pudo preparar Android. Se requiere un directorio nuevo, dependencias instaladas y configuración de demostración.'); process.exitCode = 1; }

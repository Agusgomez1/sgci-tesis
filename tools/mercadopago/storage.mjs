import { lstat, mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { privateDirectory } from '../demo/private-directory.mjs';
import { isValid, validateConfig, validateSeparation } from './config.mjs';

const folder = fileURLToPath(new URL('.', import.meta.url));
export const defaultRoot = () => join(process.env.LOCALAPPDATA ?? '', 'SGCI', 'mercadopago-test');
const within = (path, parent) => { const part = relative(parent, path); return part === '' || (!part.startsWith(`..${sep}`) && part !== '..' && !isAbsolute(part)); };
const exists = async path => { try { await access(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw new Error(); } };

export async function safeRoot(path) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !isAbsolute(path)) throw new Error();
  const root = resolve(path), local = resolve(process.env.LOCALAPPDATA);
  if (root === local || !within(root, local)) throw new Error();
  for (const cloud of [process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial].filter(Boolean)) {
    if (within(root, resolve(cloud))) throw new Error();
  }
  // Reject existing symlinks/junctions and every enclosing Git checkout.
  for (let ancestor = root;; ancestor = dirname(ancestor)) {
    if (/(^|[\\/])(onedrive[^\\/]*|dropbox|google drive|icloudrive|iclouddrive)([\\/]|$)/i.test(ancestor)) throw new Error();
    if (await exists(join(ancestor, '.git'))) throw new Error();
    try { if ((await lstat(ancestor)).isSymbolicLink()) throw new Error(); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error(); }
    if (dirname(ancestor) === ancestor) break;
  }
  return root;
}

export function restrictedPermissions(root, directoryOnly = false, fileNames) {
  try {
    const args = ['-NoProfile', '-NonInteractive', '-File', join(folder, 'permissions.ps1'), '-Root', root];
    if (directoryOnly) args.push('-DirectoryOnly');
    if (fileNames !== undefined) args.push('-FileNamesJson', JSON.stringify(fileNames));
    // Windows PowerShell cannot load PowerShell 7's inherited module search path.
    const childEnvironment = { ...process.env };
    delete childEnvironment.PSModulePath;
    const result = execFileSync('powershell.exe', args, { encoding: 'utf8', env: childEnvironment, windowsHide: true, stdio: 'pipe', timeout: 10_000 });
    return JSON.parse(result).restricted === true;
  } catch { return false; }
}

export async function prepare(root) {
  root = await safeRoot(root);
  if (await exists(root)) throw new Error(); // Never overwrite or repair an existing setup.
  await mkdir(dirname(root), { recursive: true });
  await privateDirectory(root);
  if (!restrictedPermissions(root, true)) throw new Error();
  for (const integration of ['qr', 'point']) {
    const blank = await readFile(join(folder, `${integration}.example.json`), 'utf8');
    await writeFile(join(root, `${integration}.json`), blank, { flag: 'wx', mode: 0o600 });
  }
  if (!restrictedPermissions(root)) throw new Error();
}

export async function loadPrivate(root) {
  const report = { ubicacion: 'inconsistente', permisos: 'NO VERIFICADO' };
  try { root = await safeRoot(root); report.ubicacion = 'válido'; } catch { return { report }; }
  if (!restrictedPermissions(root)) { report.permisos = 'inconsistente'; return { report }; }
  report.permisos = 'válido';
  const configs = {};
  for (const integration of ['qr', 'point']) {
    try {
      const path = join(root, `${integration}.json`);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16_384) throw new Error();
      const config = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
      report[integration] = validateConfig(config, integration);
      if (isValid(report[integration])) configs[integration] = config;
    } catch { report[integration] = { formato: 'inconsistente' }; }
  }
  if (configs.qr && configs.point) {
    report.separacion = validateSeparation(configs.qr, configs.point);
    if (isValid(report.separacion)) return { report, configs };
  }
  return { report };
}

import { mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

export async function privateDirectory(path) {
  await mkdir(path, { mode: 0o700 }); // Never reuse another installation.
  if (process.platform === 'win32') {
    const account = execFileSync('whoami', { encoding: 'utf8', windowsHide: true }).trim();
    execFileSync('icacls', [path, '/inheritance:r', '/grant:r', `${account}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'],
      { windowsHide: true, stdio: 'pipe' });
  }
}

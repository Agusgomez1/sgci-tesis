import * as SecureStore from 'expo-secure-store';
import { validToken } from './api.ts';
import { sessionKey } from './config.ts';
import type { CredentialStorage } from './session.ts';

export function createCredentialStorage(base: string): CredentialStorage {
  const key = sessionKey(base);
  return {
    async read() {
      const raw = await SecureStore.getItemAsync(key);
      if (raw === null) return null;
      const value = JSON.parse(raw) as { token?: unknown; closing?: unknown } | null;
      if (!value || !validToken(value.token) || typeof value.closing !== 'boolean') throw new Error('Sesión guardada inválida.');
      return { token: value.token, closing: value.closing };
    },
    write: value => SecureStore.setItemAsync(key, JSON.stringify(value)),
    clear: () => SecureStore.deleteItemAsync(key),
  };
}

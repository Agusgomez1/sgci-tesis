import { validToken } from './api.ts';
import type { SessionApi, User } from './api.ts';

export interface Credential { token: string; closing: boolean }
export interface CredentialStorage {
  read(): Promise<Credential | null>;
  write(value: Credential): Promise<void>;
  clear(): Promise<void>;
}
export type State =
  | { kind: 'checking' | 'submitting' | 'closing' | 'hidden' }
  | { kind: 'anonymous'; message: string }
  | { kind: 'authenticated'; user: User }
  | { kind: 'uncertain'; message: string; closing: boolean };
const connectionMessage = 'No pudimos comprobar la sesión. Revisá la conexión y volvé a verificar.';
const closingMessage = 'No pudimos confirmar el cierre. La sesión podría seguir activa; reintentá cerrarla.';

export class SessionStore {
  private api: SessionApi;
  private storage: CredentialStorage;
  private state: State = { kind: 'checking' };
  private listeners = new Set<() => void>();
  private credential: Credential | null = null;
  private loaded = false;
  private queue = Promise.resolve();
  private generation = 0;
  private visible = true;
  private disposed = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(api: SessionApi, storage: CredentialStorage) { this.api = api; this.storage = storage; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: State) {
    clearTimeout(this.timer);
    if (this.disposed) return;
    this.state = this.visible ? state : { kind: 'hidden' };
    if (this.state.kind === 'authenticated') {
      const delay = Math.max(0, Math.min(30 * 60_000, Date.parse(this.state.user.expiresAt) - Date.now()));
      // Hide expired views locally; never poll to keep a session alive.
      this.timer = setTimeout(() => this.set({ kind: 'uncertain', closing: false, message: 'Volvé a verificar tu sesión para continuar.' }), delay);
    }
    for (const listener of this.listeners) listener();
  }
  private run(action: 'verify' | 'login' | 'logout', username = '', password = '') {
    const generation = ++this.generation;
    this.set({ kind: action === 'login' ? 'submitting' : action === 'logout' ? 'closing' : 'checking' });
    const publish = (state: State) => { if (generation === this.generation) this.set(state); };
    // Serialize storage and network effects: a slow login cannot overwrite a later logout.
    this.queue = this.queue.then(async () => {
      try {
        if (!this.loaded) { this.credential = await this.storage.read(); this.loaded = true; }
        if (action === 'logout' || this.credential?.closing) {
          if (this.credential) {
            this.credential = { ...this.credential, closing: true };
            await this.storage.write(this.credential); // Intent survives process restart/offline.
            const result = await this.api.logout(this.credential.token);
            if (result.kind !== 'empty' && !(result.kind === 'http' && result.status === 401)) {
              publish({ kind: 'uncertain', closing: true, message: closingMessage }); return;
            }
          }
          await this.storage.clear(); this.credential = null;
          publish({ kind: 'anonymous', message: 'Sesión cerrada.' }); return;
        }
        if (action === 'login') {
          // The UI offers login only after absence of a session is known.
          if (this.credential) { publish({ kind: 'uncertain', closing: false, message: connectionMessage }); return; }
          const result = await this.api.login(username, password);
          if (result.kind === 'session' && validToken(result.token)) {
            this.credential = { token: result.token, closing: false };
            try { await this.storage.write(this.credential); }
            catch {
              // Never grant access if the token could not be stored. Retain it only to revoke it.
              this.credential.closing = true;
              await this.api.logout(this.credential.token);
              publish({ kind: 'uncertain', closing: true, message: 'No pudimos guardar la sesión de forma segura. Reintentá cerrarla.' }); return;
            }
            publish({ kind: 'authenticated', user: result.user });
          } else {
            const messages: Record<number, string> = {
              400: 'Revisá el usuario y la contraseña.',
              401: 'No se pudo ingresar. Revisá las credenciales; la cuenta debe estar habilitada.',
              403: 'El acceso no está permitido. Consultá al responsable de la configuración.',
              429: 'Acceso bloqueado temporalmente. Esperá 15 minutos antes de volver a intentar.',
              503: 'El servicio está ocupado. Volvé a intentar más tarde.',
            };
            publish({ kind: 'anonymous', message: result.kind === 'http' ? messages[result.status] ?? connectionMessage :
              'No pudimos confirmar el ingreso. Revisá la conexión antes de intentar nuevamente.' });
          }
          return;
        }
        if (!this.credential) { publish({ kind: 'anonymous', message: 'Ingresá con tu cuenta de SGCI.' }); return; }
        const result = await this.api.verify(this.credential.token);
        if (result.kind === 'session') publish({ kind: 'authenticated', user: result.user });
        else if (result.kind === 'http' && result.status === 401) {
          await this.storage.clear(); this.credential = null;
          publish({ kind: 'anonymous', message: 'La sesión venció o fue revocada. Ingresá nuevamente.' });
        } else publish({ kind: 'uncertain', closing: false, message: connectionMessage });
      } catch {
        publish({ kind: 'uncertain', closing: this.credential?.closing ?? false,
          message: this.credential?.closing ? closingMessage : 'No pudimos acceder a la sesión guardada. Volvé a verificar.' });
      }
    });
    return this.queue;
  }
  verify = () => this.run('verify');
  login = (username: string, password: string) => {
    if (this.state.kind !== 'anonymous') return this.queue;
    return this.run('login', username, password);
  };
  logout = () => this.run('logout');
  // Keep the credential out of public state and discard reads from an old session.
  read = async <T extends { kind: string; status?: number }>(request: (token: string) => Promise<T>): Promise<T | { kind: 'discarded' }> => {
    if (this.disposed || !this.visible || this.state.kind !== 'authenticated' || !this.credential || this.credential.closing) return { kind: 'discarded' };
    const generation = this.generation;
    const credential = this.credential;
    const result = await request(credential.token);
    if (this.disposed || !this.visible || generation !== this.generation || this.state.kind !== 'authenticated' || credential !== this.credential) return { kind: 'discarded' };
    if (result.kind === 'http' && result.status === 401) {
      await this.verify();
      return { kind: 'discarded' };
    }
    return result;
  };
  background = () => { this.visible = false; this.generation++; this.set({ kind: 'hidden' }); };
  resume = () => { this.visible = true; return this.verify(); };
  dispose = () => { this.disposed = true; this.generation++; clearTimeout(this.timer); };
}

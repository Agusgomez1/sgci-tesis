import type { SessionApi, SessionResult, SessionUser } from './api/session.ts';

export type SessionState =
  | { kind: 'checking' | 'submitting' | 'closing' }
  | { kind: 'anonymous'; message: string }
  | { kind: 'authenticated'; user: SessionUser }
  | { kind: 'uncertain'; message: string; closing: boolean };

const uncertainMessage = 'No pudimos comprobar la sesión. Revisá la conexión y volvé a verificar antes de continuar.';
const closingMessage = 'No pudimos confirmar el cierre. La sesión podría seguir activa; volvé a intentar cerrarla.';

// No tokens or credentials in state/storage. The backend remains the authority.
export class SessionStore {
  private state: SessionState = { kind: 'checking' };
  private listeners = new Set<() => void>();
  private request?: AbortController;
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private api: SessionApi;

  constructor(api: SessionApi) { this.api = api; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: SessionState) {
    clearTimeout(this.timer);
    this.state = state;
    if (state.kind === 'authenticated') {
      // A timer hides stale data; it never sends keepalive requests or extends a session.
      const delay = Math.min(30 * 60_000, Date.parse(state.user.expiresAt) - Date.now());
      this.timer = setTimeout(() => this.suspend('Volvé a verificar tu sesión para continuar.'), Math.max(0, delay));
    }
    for (const listener of this.listeners) listener();
  }
  suspend = (message = uncertainMessage) => {
    const closing = this.state.kind === 'closing' || (this.state.kind === 'uncertain' && this.state.closing);
    this.generation++;
    this.request?.abort();
    this.set({ kind: 'uncertain', closing, message: closing ? closingMessage : message });
  };
  dispose = () => { this.generation++; this.request?.abort(); clearTimeout(this.timer); };
  private async run(action: 'verify' | 'login' | 'logout', username = '', password = '') {
    const generation = ++this.generation;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.set({ kind: action === 'verify' ? 'checking' : action === 'login' ? 'submitting' : 'closing' });
    let result: SessionResult;
    try {
      result = await (action === 'login' ? this.api.login(username, password, request.signal) : this.api[action](request.signal));
    } catch { result = { kind: 'offline' }; }
    if (generation !== this.generation) return;
    if (action === 'logout') {
      if (result.kind === 'empty' || (result.kind === 'http-error' && result.status === 401)) {
        this.set({ kind: 'anonymous', message: 'Sesión cerrada.' });
      } else this.set({ kind: 'uncertain', closing: true, message: closingMessage });
    } else if (result.kind === 'authenticated') this.set(result);
    else if (result.kind === 'http-error' && result.status === 401) {
      this.set({ kind: 'anonymous', message: action === 'login'
        ? 'No se pudo ingresar. Revisá el usuario y la contraseña; la cuenta debe estar habilitada.'
        : 'Ingresá con tu cuenta. La sesión anterior puede haber vencido o sido revocada.' });
    } else if (action === 'login' && result.kind === 'http-error' && [400, 403, 429, 503].includes(result.status)) {
      const messages: Record<number, string> = {
        400: 'Revisá los datos de ingreso.',
        403: 'El acceso no está permitido desde este origen. Consultá al responsable de la configuración.',
        429: 'Acceso bloqueado temporalmente por intentos fallidos. Esperá 15 minutos antes de volver a intentar.',
        503: 'El servicio está ocupado. Volvé a intentar más tarde.',
      };
      this.set({ kind: 'anonymous', message: messages[result.status]! });
    } else this.set({ kind: 'uncertain', closing: false, message: uncertainMessage });
  }
  verify = () => this.state.kind === 'uncertain' && this.state.closing ? this.logout() : this.run('verify');
  login = (username: string, password: string) => this.run('login', username, password);
  logout = () => this.run('logout');
  refresh = () => { if (this.state.kind === 'authenticated') void this.verify(); };
}

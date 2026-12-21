import type { SessionApi, SessionResult, SessionUser } from './api/session.ts';

export type SessionState =
  | { kind: 'checking' | 'submitting' | 'closing' }
  | { kind: 'anonymous'; message: string }
  | { kind: 'authenticated'; user: SessionUser; verifying?: true }
  | { kind: 'uncertain'; message: string; closing: boolean };

const uncertainMessage = 'No pudimos comprobar la sesión. Revisá la conexión y volvé a verificar antes de continuar.';
const closingMessage = 'No pudimos confirmar el cierre. La sesión podría seguir activa; volvé a intentar cerrarla.';

// No tokens or credentials in state/storage. The backend remains the authority.
export class SessionStore {
  private state: SessionState = { kind: 'checking' };
  private listeners = new Set<() => void>();
  private request?: AbortController;
  // Sólo borradores de edición. Una verificación interrumpida no equivale a
  // un cambio de cuenta. Separar el mapa también aísla callbacks anteriores.
  drafts = new Map<string, unknown>();
  private owner = '';
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private api: SessionApi;

  constructor(api: SessionApi) { this.api = api; }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(state: SessionState) {
    // A background check must not reset the existing inactivity deadline.
    const verifying = state.kind === 'authenticated' && state.verifying;
    if (!verifying) clearTimeout(this.timer);
    if (state.kind === 'authenticated') {
      const owner = JSON.stringify([state.user.userId, state.user.role, state.user.expiresAt]);
      if (owner !== this.owner) this.drafts = new Map();
      this.owner = owner;
    } else if (['closing', 'anonymous', 'submitting'].includes(state.kind)) {
      this.drafts = new Map();
      this.owner = '';
    }
    this.state = state;
    if (state.kind === 'authenticated' && !verifying) {
      // A timer hides stale data; it never sends keepalive requests or extends a session.
      const delay = Math.min(30 * 60_000, Date.parse(state.user.expiresAt) - Date.now());
      this.timer = setTimeout(() => this.suspend('Volvé a verificar tu sesión para continuar.'), Math.max(0, delay));
    }
    for (const listener of this.listeners) listener();
  }
  suspend = (message?: string) => {
    // A supplied access failure or expiry invalidates the editor, unlike offline.
    if (message !== undefined) this.drafts = new Map();
    const closing = this.state.kind === 'closing' || (this.state.kind === 'uncertain' && this.state.closing);
    this.generation++;
    this.request?.abort();
    this.set({ kind: 'uncertain', closing, message: closing ? closingMessage : message ?? uncertainMessage });
  };
  dispose = () => { this.generation++; this.request?.abort(); clearTimeout(this.timer); };
  private async run(action: 'verify' | 'login' | 'logout', username = '', password = '') {
    this.needsFreshRead = false;
    const generation = ++this.generation;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    if (action === 'verify' && this.state.kind === 'authenticated') {
      this.set({ ...this.state, verifying: true });
    } else this.set({ kind: action === 'verify' ? 'checking' : action === 'login' ? 'submitting' : 'closing' });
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
    } else if (action === 'verify' && result.kind === 'http-error' && result.status === 403) {
      this.suspend('Volvé a verificar tu acceso.');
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
  isVerifying = () => this.state.kind === 'authenticated' && !!this.state.verifying;
  refresh = () => {
    if (this.state.kind === 'authenticated' && !this.state.verifying) void this.verify();
  };
  // A request that predates another visit to a background tab cannot authorize its return.
  onHidden = () => {
    if (this.state.kind === 'authenticated' && this.state.verifying) {
      this.generation++;
      this.request?.abort();
      this.needsFreshRead = true;
    }
  };
  private needsFreshRead = false;
  onVisible = () => {
    if (this.needsFreshRead && this.state.kind === 'authenticated') {
      this.needsFreshRead = false;
      void this.verify();
    } else this.refresh();
  };
}

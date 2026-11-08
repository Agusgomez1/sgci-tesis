import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { HttpError } from '../http/errors.ts';
import type { AuthConfig } from './config.ts';
import { authorize } from './identity.ts';
import type { Permission, Principal } from './identity.ts';
import type { AuthService } from './service.ts';

const cookieName = (config: AuthConfig) => config.secureCookies ? '__Host-sgci_session' : 'sgci_session';
const cookieOptions = (config: AuthConfig) => ({ httpOnly: true, secure: config.secureCookies, sameSite: 'strict' as const, path: '/' });

function checkWebOrigin(req: Request, config: AuthConfig): void {
  if (req.get('Origin') !== config.webOrigin) throw new HttpError('FORBIDDEN');
}

function credentials(req: Request, config: AuthConfig) {
  if (config.secureCookies && !req.secure) throw new HttpError('FORBIDDEN');
  const name = cookieName(config);
  const cookies = (req.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${name}=`));
  const authorization = req.get('Authorization');
  if (cookies.length > 1 || (cookies.length && authorization)) throw new HttpError('UNAUTHENTICATED');
  if (cookies.length === 1) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) checkWebOrigin(req, config);
    return { token: cookies[0]!.slice(name.length + 1), channel: 'WEB' as const };
  }
  if (!authorization?.startsWith('Bearer ')) throw new HttpError('UNAUTHENTICATED');
  return { token: authorization.slice(7), channel: 'MOBILE' as const };
}

export function requireSession(service: AuthService, permission?: Permission,
  loadOwner?: (req: Request) => Promise<string | undefined>): RequestHandler {
  return async (req, res, next) => {
    const { token, channel } = credentials(req, service.config);
    const identity = await service.authenticate(token, channel);
    if (permission) authorize(identity, permission, await loadOwner?.(req));
    res.locals.principal = identity;
    next();
  };
}

export function createAuthRoutes(service: AuthService): Router {
  const router = Router();
  router.use((req, _res, next) => {
    if (service.config.secureCookies && !req.secure) throw new HttpError('FORBIDDEN');
    next();
  });
  for (const [route, channel] of [['web', 'WEB'], ['mobile', 'MOBILE']] as const) {
    router.post(`/auth/${route}/login`, async (req, res) => {
      if (channel === 'WEB') checkWebOrigin(req, service.config);
      if (!req.is('application/json') || !req.body || Array.isArray(req.body) ||
          Object.keys(req.body).sort().join(',') !== 'password,username') throw new HttpError('INVALID_INPUT');
      const result = await service.login(req.body.username, req.body.password, req.ip ?? '', channel);
      if (channel === 'WEB') {
        res.cookie(cookieName(service.config), result.token, cookieOptions(service.config));
        res.json({ user: result.principal });
      } else res.json({ user: result.principal, sessionToken: result.token });
    });
  }
  router.get('/auth/session', requireSession(service), (_req, res) => {
    res.json({ user: res.locals.principal as Principal });
  });
  router.post('/auth/logout', async (req, res) => {
    const { token, channel } = credentials(req, service.config);
    await service.authenticate(token, channel, true);
    if (channel === 'WEB') res.clearCookie(cookieName(service.config), cookieOptions(service.config));
    res.status(204).end();
  });
  return router;
}

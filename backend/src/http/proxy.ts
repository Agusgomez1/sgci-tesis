import { isIP, BlockList } from 'node:net';
import type { Express } from 'express';
import type { AuthConfig } from '../auth/config.ts';
import { HttpError } from './errors.ts';

/** Trust one explicitly controlled immediate peer, never a client-supplied chain. */
export function configureProxy(app: Express, config: AuthConfig): void {
  const peers = new BlockList();
  if (config.trustedProxy) peers.addAddress(config.trustedProxy, isIP(config.trustedProxy) === 6 ? 'ipv6' : 'ipv4');
  const trusted = (address: string, hop: number) => hop === 0 &&
    peers.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
  app.set('trust proxy', config.trustedProxy ? trusted : false);
  if (!config.trustedProxy || !config.secureCookies) return;
  const host = new URL(config.webOrigin).host;
  app.use((req, _res, next) => {
    // Provider health probes are unauthenticated and carry no application data.
    if (req.method === 'GET' && req.url === '/api/health') return next();
    const forwarded = req.get('X-Forwarded-For')?.split(',').map(value => value.trim());
    if (!trusted(req.socket.remoteAddress ?? '', 0) || req.get('Host') !== host ||
        req.get('X-Forwarded-Proto') !== 'https' || !forwarded?.length ||
        forwarded.length > 16 || forwarded.some(value => isIP(value) === 0)) {
      return next(new HttpError('FORBIDDEN'));
    }
    if (config.proxyMode === 'render-free') {
      // Render Free: public ingress traverses Cloudflare; the listener is not
      // public and Free has no incoming private-network traffic. The measured
      // immediate peer is loopback. Never extend this profile to another plan.
      const client = req.get('CF-Connecting-IP');
      // XFF contains an untrusted prefix, then client + two provider hops.
      // Cross-check the observed shape, but derive identity only from the edge
      // header. A topology/header change must fail closed, not select another IP.
      if (!client || !isIP(client) || forwarded.length < 3 || forwarded.at(-3) !== client) {
        return next(new HttpError('FORBIDDEN'));
      }
      // Keep Express trusting ONLY the explicit immediate peer. Normalize the
      // chain before auth/rate limiting so internal rotating IPs cannot be keys.
      req.headers['x-forwarded-for'] = client;
    }
    // Forwarded/Host overrides have no role in origin validation or URL generation.
    delete req.headers.forwarded;
    delete req.headers['x-forwarded-host'];
    delete req.headers['x-real-ip'];
    delete req.headers['true-client-ip'];
    next();
  });
}

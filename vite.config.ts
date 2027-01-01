import { type IncomingMessage, type ServerResponse } from 'node:http';
import { type Plugin, defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import {
  type FeedQueryScope,
  type ProviderChainEntry,
  type RailFeedQuery,
  buildProviderChainFromEnv,
  queryProvidersInOrder,
} from './src/services/railProviderChain';

const PROXY_CACHE_TTL_MS = 15 * 60 * 1000;

function parseRailFeedQuery(rawUrl: string): RailFeedQuery | null {
  const parsed = new URL(rawUrl, 'http://localhost');
  if (parsed.pathname !== '/api/rail-feed') {
    return null;
  }

  const scopeParam = parsed.searchParams.get('scope') ?? 'corridor';
  const scope: FeedQueryScope =
    scopeParam === 'train' || scopeParam === 'station' || scopeParam === 'route'
      ? scopeParam
      : 'corridor';

  return {
    scope,
    corridorId: parsed.searchParams.get('corridor') || 'SBC-MAS',
    trainNumber: parsed.searchParams.get('train') || undefined,
    stationCode: parsed.searchParams.get('station') || undefined,
    fromCode: parsed.searchParams.get('from') || undefined,
    toCode: parsed.searchParams.get('to') || undefined,
  };
}

function createRailFeedMiddleware(providerChain: ProviderChainEntry[]) {
  const serverCache = new Map<string, { expiresAtMs: number; json: string }>();

  return async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): Promise<void> => {
    const query = req.url ? parseRailFeedQuery(req.url) : null;
    if (!query) {
      next();
      return;
    }

    const cacheKey = `${query.scope}:${query.corridorId}:${query.trainNumber ?? ''}:${query.stationCode ?? ''}:${query.fromCode ?? ''}:${query.toCode ?? ''}`;
    const nowMs = Date.now();
    const cached = serverCache.get(cacheKey);
    if (cached && nowMs < cached.expiresAtMs) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-BharatRail-Feed-Cache', 'HIT');
      res.end(cached.json);
      return;
    }

    const resolution = await queryProvidersInOrder({
      providers: providerChain,
      query,
    });

    const payload = resolution.ok
      ? {
          source: 'LIVE CACHE',
          provider: resolution.provider,
          syncedAtIso: new Date(nowMs).toISOString(),
          trainOverrides: resolution.trainOverrides,
          attempts: resolution.attempts,
        }
      : {
          source: 'SIMULATION',
          provider: null,
          reason: resolution.reason ?? 'NETWORK_ERROR',
          ...(resolution.httpStatus !== undefined ? { httpStatus: resolution.httpStatus } : {}),
          ...(resolution.notFoundInLiveFeed ? { notFoundInLiveFeed: true } : {}),
          trainOverrides: {},
          attempts: resolution.attempts,
        };

    const json = JSON.stringify(payload);
    if (resolution.ok) {
      serverCache.set(cacheKey, { expiresAtMs: nowMs + PROXY_CACHE_TTL_MS, json });
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-BharatRail-Feed-Cache', 'MISS');
    res.end(json);
  };
}

function railFeedProxyPlugin(providerChain: ProviderChainEntry[]): Plugin {
  const middleware = createRailFeedMiddleware(providerChain);
  return {
    name: 'bharatrail-live-feed-proxy',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const providerChain = buildProviderChainFromEnv(env);

  return {
    server: {
      host: true,
    },
    // Keep server-side VITE_RAILRADAR/RAILCORE/RAILKIT keys out of browser bundles;
    // only PUBLIC_* and explicit browser-only VITE_RAILWAY_API_* slots reach import.meta.env.
    envPrefix: ['PUBLIC_', 'VITE_RAILWAY_API_'],
    define: {
      __RAIL_LIVE_CONFIGURED__: JSON.stringify(providerChain.length > 0),
    },
    plugins: [react(), railFeedProxyPlugin(providerChain)],
  };
});

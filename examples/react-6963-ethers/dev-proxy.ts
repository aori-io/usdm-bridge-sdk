import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

/**
 * Vite plugin that adds the same server-side proxying the `privy-next-serverless`
 * example gets from Next.js Route Handlers — but running inside Vite's own
 * dev/preview server (which is a real Node process).
 *
 *   - `/api/aori/*`        → forwards to https://api.aori.io with `x-api-key`
 *                            injected from the server-only `AORI_API_KEY` env var.
 *   - `/api/rpc/{chainId}` → forwards JSON-RPC to that chain's server-only
 *                            `<CHAIN>_RPC_URL` env var.
 *
 * Because these handlers run server-side, the API key and RPC URLs are read
 * from NON-`VITE_`-prefixed env vars and are therefore NEVER inlined into the
 * client bundle. The browser only ever talks to `/api/aori` and `/api/rpc/*`.
 *
 * IMPORTANT: this middleware only exists while the Vite Node server is running
 * (`vite dev` and `vite preview`). A plain `vite build` emits static assets
 * with no server, so a static-only deploy would have no proxy. For a real
 * production deployment, host these two routes on your platform's
 * functions/edge (or use the Next.js example, which deploys them natively).
 */

const AORI_UPSTREAM = 'https://api.aori.io';

// chain id → server-only env var holding that chain's RPC URL.
const RPC_ENV_BY_CHAIN: Record<string, string> = {
  '1': 'ETHEREUM_RPC_URL',
  '10': 'OPTIMISM_RPC_URL',
  '56': 'BSC_RPC_URL',
  '143': 'MONAD_RPC_URL',
  '4326': 'MEGAETH_RPC_URL',
  '8453': 'BASE_RPC_URL',
  '9745': 'PLASMA_RPC_URL',
  '42161': 'ARBITRUM_RPC_URL',
};

// Returns the raw request body as a UTF-8 string. All Aori API and JSON-RPC
// payloads are JSON text, and a string is a valid `fetch` BodyInit (a Node
// Buffer is not, under the DOM lib types Vite/TS use here).
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

/**
 * @param env Result of Vite's `loadEnv(mode, cwd, '')` — includes non-prefixed
 *            vars like `AORI_API_KEY` that are never exposed to the client.
 */
export function aoriDevProxy(env: Record<string, string>): Plugin {
  const apiKey = env.AORI_API_KEY;

  const middleware = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: (err?: unknown) => void,
  ): Promise<void> => {
    const url = req.url ?? '';

    try {
      // ── Aori API proxy ──────────────────────────────────────────────────
      if (url.startsWith('/api/aori/')) {
        if (!apiKey) {
          sendJson(res, 500, { error: 'AORI_API_KEY is not set on the server (.env).' });
          return;
        }
        const path = url.slice('/api/aori/'.length);
        const method = req.method ?? 'GET';
        const hasBody = method !== 'GET' && method !== 'HEAD';
        const upstream = await fetch(`${AORI_UPSTREAM}/${path}`, {
          method,
          headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
          body: hasBody ? await readBody(req) : undefined,
        });
        const text = await upstream.text();
        res.statusCode = upstream.status;
        res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json');
        res.end(text);
        return;
      }

      // ── Per-chain JSON-RPC proxy ────────────────────────────────────────
      if (url.startsWith('/api/rpc/')) {
        const chain = url.slice('/api/rpc/'.length).split(/[/?]/)[0] ?? '';
        const target = env[RPC_ENV_BY_CHAIN[chain] ?? ''];
        if (!target) {
          sendJson(res, 501, { error: `No RPC upstream configured for chain ${chain}.` });
          return;
        }
        const upstream = await fetch(target, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: await readBody(req),
        });
        const text = await upstream.text();
        res.statusCode = upstream.status;
        res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json');
        res.end(text);
        return;
      }

      next();
    } catch (err) {
      sendJson(res, 502, {
        error: 'proxy error',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
    name: 'aori-dev-proxy',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

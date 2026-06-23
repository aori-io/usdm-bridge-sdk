import { NextResponse, type NextRequest } from 'next/server';

/**
 * Server-side JSON-RPC proxy, one path segment per chain id.
 *
 * The SDK does read-side RPC work in the browser (ERC20 allowance reads +
 * `waitForTransactionReceipt`). Pointing `rpcOverrides` at `/api/rpc/{chainId}`
 * (see `app/aori.config.ts`) keeps your private RPC URLs off the client: the
 * browser POSTs JSON-RPC here, and this route forwards it to the real upstream
 * endpoint read from a *server-only* env var. Anything without a configured
 * upstream returns 501 and the SDK falls back to nothing (so only proxy the
 * chains you actually support).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// chain id → server-only env var holding that chain's RPC URL.
const RPC_ENV_BY_CHAIN: Record<string, string | undefined> = {
  '1':     process.env.ETHEREUM_RPC_URL,
  '10':    process.env.OPTIMISM_RPC_URL,
  '56':    process.env.BSC_RPC_URL,
  '143':   process.env.MONAD_RPC_URL,
  '4326':  process.env.MEGAETH_RPC_URL,
  '8453':  process.env.BASE_RPC_URL,
  '9745':  process.env.PLASMA_RPC_URL,
  '42161': process.env.ARBITRUM_RPC_URL,
};

interface RouteContext {
  params: Promise<{ chain: string }>;
}

async function handler(req: NextRequest, ctx: RouteContext): Promise<Response> {
  const { chain } = await ctx.params;
  const upstream = RPC_ENV_BY_CHAIN[chain];
  if (!upstream) {
    return NextResponse.json(
      { error: `No RPC upstream configured for chain ${chain}. Set the matching *_RPC_URL env var.` },
      { status: 501 },
    );
  }

  let res: Response;
  try {
    res = await fetch(upstream, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: await req.text(),
    });
  } catch (err) {
    return NextResponse.json(
      { error: 'Failed to reach RPC upstream', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }

  return new Response(res.body, {
    status: res.status,
    headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' },
  });
}

export const POST = handler;

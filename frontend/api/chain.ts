// The hosted web app's chain access: a Blockfrost-compatible API behind a
// server-side key. The browser calls /api/chain/<path>; this forwards the
// request to CHAIN_API_URL (a full endpoint, or a bare Demeter key), or to
// Blockfrost with BLOCKFROST_PROJECT_ID, so the
// key never reaches the page. (vercel.json rewrites /api/chain/<path> to this
// function with the path in `p`.) Only the endpoints the app uses are passed on,
// and answers are cached at the edge to spare the provider's rate limit.

export const config = { runtime: "edge" };

const READS = [
  /^addresses\/[0-9a-z_]+\/utxos(\/[0-9a-f]+)?$/,
  /^txs\/[0-9a-f]{64}(\/utxos|\/redeemers)?$/,
  /^assets\/[0-9a-f]+(\/transactions|\/history|\/addresses)?$/,
  /^assets\/policy\/[0-9a-f]{56}$/,
  /^blocks\/(latest|[0-9a-f]{64})$/,
  /^epochs\/(latest|\d+)\/parameters$/,
  /^scripts\/[0-9a-f]{56}(\/(cbor|json))?$/,
  /^scripts\/datum\/[0-9a-f]{64}(\/cbor)?$/,
  /^genesis$/,
];
const WRITES = [/^tx\/submit$/, /^utils\/txs\/evaluate(\/utxos)?$/];

/** How long the edge may reuse an answer: a confirmed transaction never changes. */
function cacheFor(path: string): string {
  if (/^txs\/[0-9a-f]{64}/.test(path)) return "public, s-maxage=86400";
  if (path === "genesis" || path.startsWith("scripts/")) return "public, s-maxage=86400";
  if (path.startsWith("epochs/")) return "public, s-maxage=3600";
  return "public, s-maxage=5, stale-while-revalidate=15";
}

function upstream(): { base: string; headers: Record<string, string> } | null {
  const url = (process.env.CHAIN_API_URL ?? "").trim().replace(/^["']|["']$/g, "").replace(/\/+$/, "");
  if (url) {
    // A bare Demeter key is taken as its Blockfrost-compatible endpoint, as the CLI does.
    const network = (process.env.CHAIN_NETWORK ?? "preprod").trim();
    const base = /^https?:\/\//.test(url) ? url : `https://${url}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;
    return { base, headers: {} };
  }
  const id = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  if (!id) return null;
  const net = id.startsWith("mainnet") ? "mainnet" : id.startsWith("preview") ? "preview" : "preprod";
  return { base: `https://cardano-${net}.blockfrost.io/api/v0`, headers: { project_id: id } };
}

export default async function handler(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const path = (searchParams.get("p") ?? "").replace(/^\/+/, "");
  const write = request.method === "POST";
  const allowed = (write ? WRITES : READS).some((r) => r.test(path));
  if (!allowed || (request.method !== "GET" && !write)) {
    return Response.json({ status_code: 403, message: "Not an endpoint this app uses" }, { status: 403 });
  }
  const target = upstream();
  if (!target) {
    return Response.json(
      { status_code: 503, message: "The site's chain API is not configured (CHAIN_API_URL)" },
      { status: 503 },
    );
  }
  const kept = new URLSearchParams();
  for (const key of ["page", "count", "order"]) {
    const value = searchParams.get(key);
    if (value !== null) kept.set(key, value);
  }
  const qs = kept.toString();
  let answer: Response;
  try {
    answer = await fetch(`${target.base}/${path}${qs ? `?${qs}` : ""}`, {
      method: request.method,
      headers: {
        ...target.headers,
        ...(write ? { "content-type": request.headers.get("content-type") ?? "application/cbor" } : {}),
      },
      body: write ? await request.arrayBuffer() : undefined,
    });
  } catch {
    // The upstream URL embeds the key, so the error itself is not passed on.
    return Response.json(
      { status_code: 502, message: "The site's chain API could not be reached (check CHAIN_API_URL)" },
      { status: 502 },
    );
  }
  const headers = new Headers({ "content-type": answer.headers.get("content-type") ?? "application/json" });
  if (!write && answer.ok) headers.set("cache-control", cacheFor(path));
  const retryAfter = answer.headers.get("retry-after");
  if (retryAfter) headers.set("retry-after", retryAfter);
  return new Response(answer.body, { status: answer.status, headers });
}

import type { IFetcher } from "@meshsdk/core";

import { decodeGrantDatum, type GrantAsset, type GrantDatum, grantTotal } from "./data.js";

// Every grant's history, rebuilt from the chain: each grant is a thread token
// under the grant policy, so the token's transactions are the grant's life.
// Reads Blockfrost-shaped endpoints (Blockfrost, Demeter, Yaci Store) through
// the provider's `get`. Nothing here is trusted on-chain: it is for people.

export type GrantEventKind = "created" | "evidence" | "approved" | "completed" | "clawed back";

export type GrantEvent = {
  kind: GrantEventKind;
  txHash: string;
  /** POSIX ms. */
  time: number;
  /** Funded (created), released (approved, completed) or returned (clawed back). */
  amount?: bigint;
  /** The evidence submitted (hex), for "evidence". */
  evidence?: string;
};

export type GrantRecord = {
  grantId: string;
  asset: GrantAsset;
  status: "open" | "completed" | "clawed back";
  events: GrantEvent[];
  funded: bigint;
  released: bigint;
  returned: bigint;
  /** Still locked in the grant (0 once closed). */
  locked: bigint;
  /** The grant's datum as it stands (open) or stood before closing. */
  datum: GrantDatum;
};

/** One side of a transaction, as `txs/{hash}/utxos` lists it. */
export type TxSide = {
  address: string;
  amount: { unit: string; quantity: string }[];
  inline_datum?: string | null;
  collateral?: boolean;
  reference?: boolean;
};
export type TxUtxos = { hash: string; inputs: TxSide[]; outputs: TxSide[] };

/**
 * What one transaction of a grant's thread token did, from the grant datum
 * it spent (`before`) and the one it left (`after`): pure, for tests.
 */
export function classify(
  before: GrantDatum | null,
  after: GrantDatum | null,
  paysAStream: boolean,
): { kind: GrantEventKind; amount?: bigint; evidence?: string } | null {
  if (before === null && after !== null) return { kind: "created", amount: grantTotal(after.milestones) };
  if (before === null) return null;
  const current = before.milestones[0];
  if (after === null) {
    // Burned: the last approval (its tranche to a stream) or a clawback.
    return paysAStream && current
      ? { kind: "completed", amount: current.amount }
      : { kind: "clawed back", amount: grantTotal(before.milestones) };
  }
  if (after.approved > before.approved) return { kind: "approved", amount: current?.amount ?? 0n };
  if (after.evidence !== null && after.evidence !== before.evidence) {
    return { kind: "evidence", evidence: after.evidence };
  }
  return null;
}

// A transaction's inputs and outputs never change: read each once.
const txCache = new Map<string, TxUtxos>();

const isNotFound = (err: unknown) => /"status":\s*404|status_code":\s*404|\b404\b/.test(String(err instanceof Error ? err.message : JSON.stringify(err)));

/** One read. Rate limits are retried by the provider (`retryingProvider`). */
const get = (fetcher: IFetcher, path: string): Promise<unknown> => fetcher.get(path);

async function all<T>(fetcher: IFetcher, path: string): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 20; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const items = (await get(fetcher, `${path}${sep}page=${page}`)) as T[];
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

/** The history of every grant minted under `policyId`, newest first. */
export async function grantHistory(input: {
  fetcher: IFetcher;
  policyId: string;
  networkId: number;
  streamAddress: string;
}): Promise<GrantRecord[]> {
  const { fetcher, policyId, networkId, streamAddress } = input;
  let assets: { asset: string }[];
  try {
    assets = await all(fetcher, `assets/policy/${policyId}`);
  } catch (err) {
    if (isNotFound(err)) return []; // No grant minted yet.
    throw err;
  }
  const records: GrantRecord[] = [];
  for (const { asset: unit } of assets) {
    const txs = await all<{ tx_hash: string; block_time: number }>(
      fetcher,
      `assets/${unit}/transactions?order=asc`,
    );
    const events: GrantEvent[] = [];
    let datum: GrantDatum | null = null;
    let status: GrantRecord["status"] = "open";
    for (const { tx_hash, block_time } of txs) {
      const utxos = txCache.get(tx_hash) ?? ((await get(fetcher, `txs/${tx_hash}/utxos`)) as TxUtxos);
      txCache.set(tx_hash, utxos);
      const holds = (s: TxSide) =>
        !s.collateral && !s.reference && s.amount.some((a) => a.unit === unit);
      const decode = (s: TxSide | undefined) =>
        s?.inline_datum ? decodeGrantDatum(s.inline_datum, networkId) : null;
      const before = decode(utxos.inputs.find(holds));
      const after = decode(utxos.outputs.find(holds));
      const paysAStream = utxos.outputs.some((o) => o.address === streamAddress);
      const event = classify(before, after, paysAStream);
      if (event) events.push({ ...event, txHash: tx_hash, time: block_time * 1000 });
      if (event?.kind === "completed") status = "completed";
      if (event?.kind === "clawed back") status = "clawed back";
      datum = after ?? before ?? datum;
    }
    if (!datum) continue;
    const sum = (kinds: GrantEventKind[]) =>
      events.filter((e) => kinds.includes(e.kind)).reduce((n, e) => n + (e.amount ?? 0n), 0n);
    records.push({
      grantId: unit.slice(policyId.length),
      asset: datum.asset,
      status,
      events,
      funded: sum(["created"]),
      released: sum(["approved", "completed"]),
      returned: sum(["clawed back"]),
      locked: status === "open" ? grantTotal(datum.milestones) : 0n,
      datum,
    });
  }
  return records.sort((a, b) => (b.events[0]?.time ?? 0) - (a.events[0]?.time ?? 0));
}

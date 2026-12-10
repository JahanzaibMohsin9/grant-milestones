import type { BlockfrostProvider } from "@meshsdk/core";
import { useEffect, useState } from "react";
import {
  type GrantContract,
  type GrantEvent,
  type GrantRecord,
  grantHistory,
  type StreamState,
} from "grant-milestones-off-chain";

import { amount, infoOf, unitOf } from "./assets";
import { explorerTx } from "./chain";

// The public view: every grant this deployment ever held, read from the chain
// (no wallet needed): what was funded, released, streaming and returned, and
// each grant's history with its evidence.

const short = (hex: string, n = 6) => (hex.length > 2 * n ? `${hex.slice(0, n)}…${hex.slice(-4)}` : hex);
const date = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const LABEL: Record<GrantEvent["kind"], string> = {
  created: "Funded",
  evidence: "Evidence submitted",
  approved: "Milestone approved",
  completed: "Last milestone approved",
  "clawed back": "Clawed back to the funder",
};

/** Evidence bytes as people can follow them: an IPFS link, a URL, or a hash. */
function Evidence({ hex }: { hex: string }) {
  const text = hex.match(/../g)?.map((h) => String.fromCharCode(parseInt(h, 16))).join("") ?? "";
  if (/^(bafy|Qm)[0-9A-Za-z]+$/.test(text)) {
    return <a href={`https://ipfs.io/ipfs/${text}`} target="_blank" rel="noreferrer">ipfs://{short(text, 10)}</a>;
  }
  if (/^https?:\/\/\S+$/.test(text)) {
    return <a href={text} target="_blank" rel="noreferrer">{text}</a>;
  }
  return <code title={hex}>hash {short(hex, 8)}</code>;
}

type Totals = { funded: bigint; locked: bigint; released: bigint; streaming: bigint; returned: bigint };

export function Dashboard({ reader, provider }: { reader: GrantContract; provider: BlockfrostProvider }) {
  const [records, setRecords] = useState<GrantRecord[] | null>(null);
  const [streams, setStreams] = useState<StreamState[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const [history, all] = await Promise.all([
        grantHistory({
          fetcher: provider,
          policyId: reader.policyId,
          networkId: reader.networkId,
          streamAddress: reader.streamAddress,
        }),
        reader.listStreams(),
      ]);
      setRecords(history);
      setStreams(all);
    } catch (err) {
      const text = err instanceof Error ? err.message : JSON.stringify(err);
      setError(/429/.test(text) ? "the chain API is rate-limiting this key; try again in a minute." : text);
    }
  }
  useEffect(() => {
    load();
  }, []);

  if (error) return <div className="card warn">Could not read the chain: {error} <button className="ghost" onClick={load}>Retry</button></div>;
  if (!records) return <div className="card muted">Reading every grant from the chain…</div>;
  if (records.length === 0) return <div className="card muted">No grants on this deployment yet.</div>;

  // Totals per asset. The vesting address is shared by every user of the
  // library, so only streams paying one of these grants' grantees count.
  const grantees = new Set(records.map((r) => r.datum.grantee.hash));
  const totals = new Map<string, { asset: GrantRecord["asset"]; t: Totals }>();
  const of = (asset: GrantRecord["asset"]) => {
    const key = unitOf(asset);
    if (!totals.has(key)) totals.set(key, { asset, t: { funded: 0n, locked: 0n, released: 0n, streaming: 0n, returned: 0n } });
    return totals.get(key)!.t;
  };
  for (const r of records) {
    const t = of(r.asset);
    t.funded += r.funded;
    t.locked += r.locked;
    t.released += r.released;
    t.returned += r.returned;
  }
  for (const s of streams) {
    if (!grantees.has(s.datum.beneficiary.hash)) continue;
    for (const v of s.datum.vesting) {
      const key = unitOf(v);
      if (!totals.has(key)) continue;
      const held = s.utxo.output.amount.find((a) => a.unit === key)?.quantity ?? "0";
      totals.get(key)!.t.streaming += BigInt(held);
    }
  }
  const count = (status: GrantRecord["status"]) => records.filter((r) => r.status === status).length;

  return (
    <>
      <div className="stats">
        <Stat label="Grants" value={String(records.length)} note={`${count("open")} open · ${count("completed")} completed · ${count("clawed back")} clawed back`} />
        <Stat
          label="Milestones approved"
          value={String(records.reduce((n, r) => n + r.events.filter((e) => e.kind === "approved" || e.kind === "completed").length, 0))}
          note={`of ${records.reduce((n, r) => n + milestoneCount(r), 0)} milestones in all`}
        />
      </div>
      {[...totals.values()].map(({ asset, t }) => (
        <div className="card" key={unitOf(asset)}>
          <h3>In {infoOf(asset).symbol}</h3>
          <div className="stats">
            <Stat label="Funded" value={amount(asset, t.funded)} />
            <Stat label="Locked in grants" value={amount(asset, t.locked)} note="awaiting milestones" />
            <Stat label="Released" value={amount(asset, t.released)} note="approved into streams" />
            <Stat label="Unclaimed in streams" value={amount(asset, t.streaming)} note="vesting or vested" />
            <Stat label="Returned" value={amount(asset, t.returned)} note="clawed back" />
          </div>
        </div>
      ))}
      <div className="card">
        <div className="row between">
          <h3>Every grant</h3>
          <button className="ghost" onClick={load}>Refresh</button>
        </div>
        <table className="ledger">
          <thead>
            <tr>
              <th>Grant</th>
              <th>Status</th>
              <th>Funded</th>
              <th>Released</th>
              <th>Returned</th>
              <th>Milestones</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r) => {
              const approved = r.events.filter((e) => e.kind === "approved" || e.kind === "completed").length;
              const all = milestoneCount(r);
              return [
                <tr key={r.grantId} className="clickable" onClick={() => setOpen(open === r.grantId ? null : r.grantId)}>
                  <td><code>{short(r.grantId)}</code></td>
                  <td><span className={`status ${r.status.replace(" ", "-")}`}>{r.status}</span></td>
                  <td>{amount(r.asset, r.funded)}</td>
                  <td>{amount(r.asset, r.released)}</td>
                  <td>{amount(r.asset, r.returned)}</td>
                  <td>{approved}/{all}</td>
                  <td>{r.events[0] ? date(r.events[0].time) : ""}</td>
                </tr>,
                open === r.grantId && (
                  <tr key={`${r.grantId}-h`}>
                    <td colSpan={7}>
                      <ol className="timeline">
                        {r.events.map((e) => (
                          <li key={e.txHash}>
                            <span className="when">{date(e.time)}</span>
                            <span>
                              {LABEL[e.kind]}
                              {e.amount !== undefined && ` · ${amount(r.asset, e.amount)}`}
                              {e.evidence && <> · <Evidence hex={e.evidence} /></>}
                            </span>
                            <a href={explorerTx(e.txHash)} target="_blank" rel="noreferrer">{short(e.txHash, 8)}</a>
                          </li>
                        ))}
                      </ol>
                      <div className="meta">
                        <span>Grantee {r.datum.grantee.kind} {short(r.datum.grantee.hash)}</span>
                        <span>Approver {r.datum.approver.kind === "key" ? "key" : "script (committee or DAO)"} {short(r.datum.approver.hash)}</span>
                        <span>Refunds to {short(r.datum.refundAddress, 12)}</span>
                      </div>
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
        <p className="muted small">Click a grant for its history. Everything here is read from the chain: each grant is a thread token under the grant policy, and its transactions are its history.</p>
      </div>
    </>
  );
}

/** Every milestone of a grant: its last datum (before any burn) counts them all. */
const milestoneCount = (r: GrantRecord) => r.datum.approved + r.datum.milestones.length;

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {note && <div className="stat-note">{note}</div>}
    </div>
  );
}

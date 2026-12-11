import { useState } from "react";
import {
  type DaoProposalState,
  type GrantContract,
  type GrantEvent,
  type GrantRecord,
  matchGrantStream,
  type StreamState,
} from "grant-milestones-off-chain";

import { amount, infoOf, unitOf } from "./assets";
import { explorerToken, explorerTx } from "./chain";
import {
  ApproverBadge,
  AssetBadge,
  classifyApprover,
  DaoProposalBanner,
  date,
  duration,
  Evidence,
  short,
  TermsVerifier,
} from "./ui";

// The public view: every grant this deployment ever held, read from the chain
// (no wallet needed): what was funded, released, streaming and returned, and
// each grant's history with its evidence.

const LABEL: Record<GrantEvent["kind"], string> = {
  created: "Funded",
  evidence: "Evidence submitted",
  approved: "Milestone approved",
  completed: "Last milestone approved",
  "clawed back": "Clawed back to the funder",
};

type Totals = { funded: bigint; locked: bigint; released: bigint; streaming: bigint; returned: bigint };
type Filter = "all" | "open" | "completed" | "clawed back" | "dao" | "committee" | "token";

export function Dashboard({
  reader,
  records,
  streams,
  proposals,
  error,
  loading,
  onRefresh,
}: {
  reader: GrantContract;
  records: GrantRecord[] | null;
  streams: StreamState[];
  proposals: DaoProposalState[];
  error: string | null;
  loading: boolean;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");

  if (error) return <div className="card warn">Could not read the chain: {error} <button className="ghost" onClick={onRefresh}>Retry</button></div>;
  if (!records) return <div className="card muted">Reading every grant from the chain…</div>;
  if (records.length === 0) return <div className="card muted">No grants on this deployment yet.</div>;

  // Totals per asset. The vesting address is shared by every user of the
  // library, so matchGrantStream verifies beneficiary, locker (approver),
  // asset, durations, and an approval event before counting a stream.
  const totals = new Map<string, { asset: GrantRecord["asset"]; t: Totals }>();
  const streamsByGrant = new Map<string, StreamState[]>();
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
    const matched = matchGrantStream(s, records);
    if (!matched) continue;
    const list = streamsByGrant.get(matched.grantId) ?? [];
    list.push(s);
    streamsByGrant.set(matched.grantId, list);
    for (const v of s.datum.vesting) {
      const key = unitOf(v);
      if (!totals.has(key)) continue;
      const held = s.utxo.output.amount.find((a) => a.unit === key)?.quantity ?? "0";
      totals.get(key)!.t.streaming += BigInt(held);
    }
  }

  const approverKind = (r: GrantRecord) => classifyApprover(r.datum.approver, r.grantId, reader.policyId).kind;
  const count = (status: GrantRecord["status"]) => records.filter((r) => r.status === status).length;
  const matchesFilter = (r: GrantRecord) => {
    if (filter === "all") return true;
    if (filter === "open" || filter === "completed" || filter === "clawed back") return r.status === filter;
    if (filter === "dao") return approverKind(r) === "dao";
    if (filter === "committee") return approverKind(r) === "committee";
    return r.asset.policyId !== "";
  };
  const visible = records.filter(matchesFilter);
  const filters: { id: Filter; label: string; n: number }[] = [
    { id: "all", label: "All", n: records.length },
    { id: "open", label: "Open", n: count("open") },
    { id: "completed", label: "Completed", n: count("completed") },
    { id: "clawed back", label: "Clawed back", n: count("clawed back") },
    { id: "dao", label: "DAO Vote", n: records.filter((r) => approverKind(r) === "dao").length },
    { id: "committee", label: "Committee", n: records.filter((r) => approverKind(r) === "committee").length },
    { id: "token", label: "Stablecoin / Token", n: records.filter((r) => r.asset.policyId !== "").length },
  ];
  const now = Date.now();

  return (
    <>
      <div className="stats">
        <Stat label="Grants" value={String(records.length)} note={`${count("open")} open · ${count("completed")} completed · ${count("clawed back")} clawed back`} />
        <Stat
          label="Milestones approved"
          value={String(records.reduce((n, r) => n + r.events.filter((e) => e.kind === "approved" || e.kind === "completed").length, 0))}
          note={`of ${records.reduce((n, r) => n + milestoneCount(r), 0)} milestones in all`}
        />
        <Stat
          label="Governance paths live"
          value="Key · 2-of-3 · DAO"
          note={`${records.filter((r) => approverKind(r) === "dao").length} DAO · ${records.filter((r) => approverKind(r) === "committee").length} committee · ${records.filter((r) => approverKind(r) === "key").length} key`}
        />
      </div>
      {[...totals.values()].map(({ asset, t }) => (
        <div className="card" key={unitOf(asset)}>
          <h3>In {infoOf(asset).symbol}</h3>
          <div className="stats">
            <Stat label="Funded" value={amount(asset, t.funded)} />
            <Stat label="Locked in grants" value={amount(asset, t.locked)} note="awaiting milestones" />
            <Stat label="Released" value={amount(asset, t.released)} note="approved into streams" />
            <Stat label="Unclaimed in streams" value={amount(asset, t.streaming)} note="verified grant streams" />
            <Stat label="Returned" value={amount(asset, t.returned)} note="clawed back" />
          </div>
        </div>
      ))}
      <div className="card">
        <div className="row between">
          <h3>Every grant</h3>
          <button className="ghost" disabled={loading} onClick={onRefresh}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        <div className="filters">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              className={filter === f.id ? "chip on" : "chip"}
              onClick={() => setFilter(f.id)}
            >
              {f.label} ({f.n})
            </button>
          ))}
        </div>
        <table className="ledger">
          <thead>
            <tr>
              <th>Grant</th>
              <th>Governance</th>
              <th>Status</th>
              <th>Funded</th>
              <th>Released</th>
              <th>Returned</th>
              <th>Milestones</th>
              <th>Started</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const approved = r.events.filter((e) => e.kind === "approved" || e.kind === "completed").length;
              const all = milestoneCount(r);
              const grantStreams = streamsByGrant.get(r.grantId) ?? [];
              const gov = classifyApprover(r.datum.approver, r.grantId, reader.policyId);
              return [
                <tr key={r.grantId} className="clickable" onClick={() => setOpen(open === r.grantId ? null : r.grantId)}>
                  <td>
                    <code>{short(r.grantId)}</code> <AssetBadge asset={r.asset} />
                  </td>
                  <td>
                    <ApproverBadge approver={r.datum.approver} grantId={r.grantId} grantPolicyId={reader.policyId} />
                  </td>
                  <td><span className={`status ${r.status.replace(" ", "-")}`}>{r.status}</span></td>
                  <td>{amount(r.asset, r.funded)}</td>
                  <td>{amount(r.asset, r.released)}</td>
                  <td>{amount(r.asset, r.returned)}</td>
                  <td>{approved}/{all}</td>
                  <td>{r.events[0] ? date(r.events[0].time) : ""}</td>
                </tr>,
                open === r.grantId && (
                  <tr key={`${r.grantId}-h`}>
                    <td colSpan={8}>
                      <div className="detail-panel">
                        <div className="meta">
                          <span>
                            Grant token:{" "}
                            <a href={explorerToken(reader.policyId + r.grantId)} target="_blank" rel="noreferrer">
                              <code>{short(r.grantId, 10)}</code>
                            </a>
                          </span>
                          <span>
                            Schedule: vests {duration(r.datum.vestingDuration)} · review {duration(r.datum.reviewPeriod)} · claim {duration(r.datum.claimWindow)}
                          </span>
                        </div>
                        {gov.kind === "dao" && (
                          <DaoProposalBanner proposals={proposals} approverHash={r.datum.approver.hash} />
                        )}
                        {gov.kind === "committee" && (
                          <div className="note">
                            Committee-governed grant: requires {gov.label} signatures via <code>committee_approval</code> withdraw-0.
                          </div>
                        )}
                        {r.datum.milestones[0] && (
                          <div className="meta">
                            <span>Current milestone terms: <code>{short(r.datum.milestones[0].termsHash, 8)}</code></span>
                            <TermsVerifier termsHash={r.datum.milestones[0].termsHash} />
                          </div>
                        )}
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
                        {grantStreams.length > 0 && (
                          <div className="note">
                            Active vesting stream{grantStreams.length > 1 ? "s" : ""}:{" "}
                            {grantStreams.map((gs) => {
                              const v = gs.datum.vesting[0]!;
                              const key = unitOf(v);
                              const held = BigInt(gs.utxo.output.amount.find((a) => a.unit === key)?.quantity ?? "0");
                              const span = gs.datum.endTime - gs.datum.startTime;
                              const pct = span > 0 ? Math.max(0, Math.min(100, ((now - gs.datum.startTime) / span) * 100)) : 100;
                              return `${amount(r.asset, held)} / ${amount(r.asset, v.total)} remaining (${pct.toFixed(0)}% vested)`;
                            }).join(" · ")}
                          </div>
                        )}
                        <div className="meta">
                          <span>Grantee {r.datum.grantee.kind} {short(r.datum.grantee.hash)}</span>
                          <span>Approver {gov.label}{gov.detail ? ` (${gov.detail})` : ""} · {short(r.datum.approver.hash)}</span>
                          <span>Refunds to {short(r.datum.refundAddress, 12)}</span>
                        </div>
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

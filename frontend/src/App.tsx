import { BrowserWallet, type BuiltTx, deserializeAddress, stringToHex } from "@meshsdk/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type GrantState,
  grantFee,
  grantTotal,
  type Milestone,
  type ProtocolConfig,
  type StreamState,
} from "grant-milestones-off-chain";

import {
  type Connected,
  connect,
  explorerTx,
  NETWORK,
  readContract,
  readSettings,
  setup,
} from "./chain";
import { ADA_INFO, amount, infoOf, knownAssets, toQuantity, unitOf } from "./assets";
import { Dashboard } from "./Dashboard";

const DAY = 86_400_000;
const ADA = 1_000_000n;
const s = setup();

const short = (hex: string, n = 6) => (hex.length > 2 * n ? `${hex.slice(0, n)}…${hex.slice(-4)}` : hex);
const ada = (lovelace: bigint) =>
  `${(Number(lovelace) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 6 })} ₳`;
const duration = (ms: number) =>
  ms >= DAY ? `${Math.round(ms / DAY)}d` : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)}h` : `${Math.round(ms / 60_000)}min`;
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function keyOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address.trim());
  if (!pubKeyHash) throw new Error(`${short(address, 12)} has no payment key`);
  return pubKeyHash;
}

type Toast = { kind: "ok" | "err"; text: string; tx?: string };

export function App() {
  if (!s.ok) {
    return (
      <Shell>
        <div className="card warn">
          <h2>Setup needed</h2>
          <p>{s.problem}</p>
        </div>
      </Shell>
    );
  }
  return <Dapp />;
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="page">
      <header>
        <div className="brand">
          <span className="logo">◆</span> GrantMilestones
          <span className="pill">{NETWORK}</span>
        </div>
        {right}
      </header>
      <main>{children}</main>
      <footer>
        Funds move only when a milestone is approved, then stream to the grantee through the
        contracts-library vesting validator. Unmet milestones return to the funder.
      </footer>
    </div>
  );
}

function Dapp() {
  if (!s.ok) throw new Error("unreachable");
  const { provider, deployment } = s;
  const reader = useMemo(() => readContract(provider, deployment), []);
  const settings = useMemo(() => readSettings(provider, deployment), []);
  const [config, setConfig] = useState<ProtocolConfig | null>(null);
  const [grants, setGrants] = useState<GrantState[]>([]);
  const [streams, setStreams] = useState<StreamState[]>([]);
  const [me, setMe] = useState<Connected | null>(null);
  const [tab, setTab] = useState<"dashboard" | "grants" | "new" | "streams" | "protocol">("dashboard");
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [state, gs] = await Promise.all([settings.read(), reader.listGrants()]);
      setConfig(state.config);
      setGrants(gs);
      if (me) setStreams(await reader.listStreams({ kind: "key", hash: me.keyHash }));
    } catch (err) {
      setToast({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    }
  }, [me]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 20_000);
    return () => clearInterval(id);
  }, [refresh]);

  async function run(label: string, build: () => Promise<BuiltTx>) {
    setBusy(true);
    setToast({ kind: "ok", text: `${label}: building…` });
    try {
      const built = await build();
      setToast({ kind: "ok", text: `${label}: sign in your wallet…` });
      await built.sign();
      await built.submit();
      setToast({ kind: "ok", text: `${label}: submitted. It shows here once in a block.`, tx: built.txHash });
      setTimeout(refresh, 25_000);
    } catch (err) {
      setToast({ kind: "err", text: `${label} failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setBusy(false);
    }
  }

  const wallets = BrowserWallet.getInstalledWallets();
  const walletPicker = me ? (
    <div className="wallet">
      <span className="dot" /> {me.name} · {short(me.address, 10)}
    </div>
  ) : (
    <div className="wallet">
      {wallets.length === 0 && <span className="muted">No CIP-30 wallet found</span>}
      {wallets.map((w) => (
        <button
          key={w.id}
          className="ghost"
          onClick={async () => {
            try {
              setMe(await connect(w.id, provider, deployment));
            } catch (err) {
              setToast({ kind: "err", text: err instanceof Error ? err.message : String(err) });
            }
          }}
        >
          {w.icon && <img src={w.icon} alt="" />} {w.name}
        </button>
      ))}
    </div>
  );

  return (
    <Shell right={walletPicker}>
      {config && (
        <div className={`banner ${config.paused ? "warn" : ""}`}>
          {config.paused
            ? "Protocol paused: no new grants or approvals until it is unpaused."
            : `Protocol live · fee ${(config.feeBps / 100).toFixed(2)}% of each grant's total`}
        </div>
      )}
      <nav>
        {(
          [
            ["dashboard", "Dashboard"],
            ["grants", `Open grants (${grants.length})`],
            ["new", "Fund a grant"],
            ["streams", "My streams"],
            ["protocol", "Protocol"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={tab === id ? "tab on" : "tab"} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      {toast && (
        <div className={`toast ${toast.kind}`}>
          {toast.text}{" "}
          {toast.tx && (
            <a href={explorerTx(toast.tx)} target="_blank" rel="noreferrer">
              {short(toast.tx, 8)}
            </a>
          )}
          <button className="x" onClick={() => setToast(null)}>
            ×
          </button>
        </div>
      )}
      {tab === "dashboard" && <Dashboard reader={reader} provider={provider} />}
      {tab === "grants" && <GrantList grants={grants} me={me} busy={busy} run={run} />}
      {tab === "new" && <NewGrant me={me} config={config} busy={busy} run={run} />}
      {tab === "streams" && <Streams streams={streams} me={me} busy={busy} run={run} />}
      {tab === "protocol" && <Protocol reader={reader} settingsRef={settings.ref} config={config} />}
    </Shell>
  );
}

type Run = (label: string, build: () => Promise<BuiltTx>) => Promise<void>;

function GrantList(props: { grants: GrantState[]; me: Connected | null; busy: boolean; run: Run }) {
  if (props.grants.length === 0) {
    return <div className="card muted">No open grants yet. Fund one from “Fund a grant”.</div>;
  }
  return (
    <div className="grid">
      {props.grants.map((g) => (
        <GrantCard key={g.grantId} grant={g} {...props} />
      ))}
    </div>
  );
}

function GrantCard({ grant, me, busy, run }: { grant: GrantState; me: Connected | null; busy: boolean; run: Run }) {
  const { datum } = grant;
  const [evidence, setEvidence] = useState("");
  const now = Date.now();
  const current = datum.milestones[0];
  const isGrantee = me && datum.grantee.kind === "key" && datum.grantee.hash === me.keyHash;
  const isApprover = me && datum.approver.kind === "key" && datum.approver.hash === me.keyHash;
  const grace = datum.evidence ? datum.reviewPeriod : 0;
  const expired = current ? now > current.deadline + grace : false;
  const windowOpen = current ? now < current.deadline + datum.reviewPeriod : false;
  const fmt = (q: bigint) => amount(datum.asset, q);
  const total = datum.approved + datum.milestones.length;

  return (
    <div className="card grant">
      <div className="row between">
        <h3>Grant {short(grant.grantId)}</h3>
        <span className="pill">{fmt(grantTotal(datum.milestones))} left</span>
      </div>
      <div className="meta">
        <span>Grantee {datum.grantee.kind === "key" ? short(datum.grantee.hash) : `script ${short(datum.grantee.hash)}`}</span>
        <span>Approver {datum.approver.kind === "key" ? short(datum.approver.hash) : `script ${short(datum.approver.hash)}`}</span>
      </div>
      <ol className="milestones">
        {Array.from({ length: datum.approved }, (_, i) => (
          <li key={`a${i}`} className="done">
            Milestone {i + 1} <span>approved · streaming</span>
          </li>
        ))}
        {datum.milestones.map((m: Milestone, i) => (
          <li key={i} className={i === 0 ? "current" : ""}>
            Milestone {datum.approved + i + 1} · {fmt(m.amount)}
            <span>due {date(m.deadline)}</span>
          </li>
        ))}
      </ol>
      <div className="meta">
        <span>
          {datum.approved}/{total} approved · each tranche vests over {duration(datum.vestingDuration)}
        </span>
        <span>Evidence: {datum.evidence ? short(datum.evidence, 10) : "none yet"}</span>
      </div>
      {isGrantee && current && now < current.deadline && (
        <div className="row">
          <input
            placeholder="Evidence: IPFS CID or report URL"
            value={evidence}
            onChange={(e) => setEvidence(e.target.value)}
          />
          <button
            disabled={busy || !evidence}
            onClick={() =>
              run("Submit evidence", async () => {
                const bytes = stringToHex(evidence.trim());
                // Long URLs are committed by hash; CIDs fit as they are.
                const hex = bytes.length <= 128 ? bytes : await sha256Hex(evidence.trim());
                return me!.contract.submitEvidence(grant, hex);
              })
            }
          >
            Submit
          </button>
        </div>
      )}
      {current && (
        <div className="meta">
          <span>
            {expired
              ? "Expired: anyone can return the funds to the refund address."
              : `Approver decides by ${date(current.deadline + datum.reviewPeriod)}`}
          </span>
        </div>
      )}
      {me && (isApprover || expired) && (
        <div className="row">
          {isApprover && (
            <button
              disabled={busy || !datum.evidence || !windowOpen}
              title={windowOpen ? "" : "The decision window has closed"}
              onClick={() => run("Approve milestone", () => me!.contract.approveMilestone(grant))}
            >
              Approve & stream {current ? fmt(current.amount) : ""}
            </button>
          )}
          <button
            className="danger"
            disabled={busy || !expired}
            title={expired ? "Returns everything left to the refund address" : "Possible after the deadline (plus review period)"}
            onClick={() => run("Return funds", () => me!.contract.clawback(grant))}
          >
            Return funds (clawback)
          </button>
        </div>
      )}
    </div>
  );
}

type Row = { amount: string; days: string; terms: string };

function NewGrant({ me, config, busy, run }: { me: Connected | null; config: ProtocolConfig | null; busy: boolean; run: Run }) {
  const [grantee, setGrantee] = useState("");
  const [approver, setApprover] = useState("");
  const [rows, setRows] = useState<Row[]>([
    { amount: "100", days: "30", terms: "Prototype on preprod" },
    { amount: "200", days: "60", terms: "Audit report published" },
    { amount: "300", days: "90", terms: "Mainnet launch" },
  ]);
  const [vestDays, setVestDays] = useState("30");
  const [claimDays, setClaimDays] = useState("90");
  const [reviewDays, setReviewDays] = useState("7");
  const assets = knownAssets();
  const [assetUnit, setAssetUnit] = useState(unitOf(ADA_INFO));
  const asset = assets.find((a) => unitOf(a) === assetUnit) ?? ADA_INFO;

  const total = rows.reduce((acc, r) => acc + toQuantity(asset, r.amount), 0n);
  const fee = config ? grantFee(total, config.feeBps) : 0n;
  const set = (i: number, k: keyof Row, v: string) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  async function build() {
    const now = Date.now();
    const milestones: Milestone[] = await Promise.all(
      rows.map(async (r) => ({
        amount: toQuantity(asset, r.amount),
        deadline: now + Number(r.days) * DAY,
        termsHash: await sha256Hex(r.terms),
      })),
    );
    const { built } = await me!.contract.createGrant({
      grantee: { kind: "key", hash: keyOf(grantee) },
      approver: { kind: "key", hash: keyOf(approver || me!.address) },
      asset: { policyId: asset.policyId, assetName: asset.assetName },
      milestones,
      vestingDuration: Number(vestDays) * DAY,
      claimWindow: Number(claimDays) * DAY,
      reviewPeriod: Number(reviewDays) * DAY,
    });
    return built;
  }

  return (
    <div className="card form">
      <h2>Fund a grant</h2>
      <p className="muted">
        The full amount is locked now. Each milestone pays out only after the approver accepts the
        grantee's evidence, as a stream that vests over the vesting period. Missed milestones can be
        clawed back to you.
      </p>
      {assets.length > 1 && (
        <label>
          Paid in
          <select value={assetUnit} onChange={(e) => setAssetUnit(e.target.value)}>
            {assets.map((a) => (
              <option key={unitOf(a)} value={unitOf(a)}>
                {a.policyId === "" ? "ada (₳)" : `${a.symbol} · ${short(a.policyId)}`}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Grantee address
        <input value={grantee} onChange={(e) => setGrantee(e.target.value)} placeholder="addr_test1…" />
      </label>
      <label>
        Approver address <span className="muted">(blank: you)</span>
        <input value={approver} onChange={(e) => setApprover(e.target.value)} placeholder="addr_test1…" />
      </label>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Amount ({infoOf(asset).symbol})</th>
            <th>Deadline (days)</th>
            <th>Deliverable</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td><input value={r.amount} onChange={(e) => set(i, "amount", e.target.value)} /></td>
              <td><input value={r.days} onChange={(e) => set(i, "days", e.target.value)} /></td>
              <td><input value={r.terms} onChange={(e) => set(i, "terms", e.target.value)} /></td>
              <td>
                {rows.length > 1 && (
                  <button className="x" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                    ×
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length < 16 && (
        <button className="ghost" onClick={() => setRows([...rows, { amount: "100", days: String(30 * (rows.length + 1)), terms: "" }])}>
          + Add milestone
        </button>
      )}
      <div className="row">
        <label>Vesting (days)<input value={vestDays} onChange={(e) => setVestDays(e.target.value)} /></label>
        <label>Claim window (days)<input value={claimDays} onChange={(e) => setClaimDays(e.target.value)} /></label>
        <label>Review period (days)<input value={reviewDays} onChange={(e) => setReviewDays(e.target.value)} /></label>
      </div>
      <div className="summary">
        Locks {amount(asset, total)}
        {asset.policyId === "" && ` (+ ${ada(2n * ADA)} refundable deposit)`} · protocol fee {amount(asset, fee)}
        {asset.policyId !== "" && " · token outputs also carry the ledger's min-ada (about 1.5 ₳ each), paid by whoever builds the transaction"}
      </div>
      <button disabled={busy || !me || !grantee} onClick={() => run("Fund grant", build)}>
        {me ? "Lock funds & create grant" : "Connect a wallet first"}
      </button>
    </div>
  );
}

function Streams({ streams, me, busy, run }: { streams: StreamState[]; me: Connected | null; busy: boolean; run: Run }) {
  if (!me) return <div className="card muted">Connect the grantee's wallet to see its streams.</div>;
  if (streams.length === 0) return <div className="card muted">No tranche streams for this wallet yet.</div>;
  const now = Date.now();
  return (
    <div className="grid">
      {streams.map((st) => {
        const a = st.datum.vesting[0]!;
        const span = st.datum.endTime - st.datum.startTime;
        const pct = Math.max(0, Math.min(100, ((now - st.datum.startTime) / span) * 100));
        return (
          <div className="card" key={`${st.utxo.input.txHash}#${st.utxo.input.outputIndex}`}>
            <div className="row between">
              <h3>{amount(a, a.total)}</h3>
              <span className="pill">{pct.toFixed(0)}% vested</span>
            </div>
            <div className="bar"><div style={{ width: `${pct}%` }} /></div>
            <div className="meta">
              <span>{date(st.datum.startTime)} → {date(st.datum.endTime)}</span>
              <span>claim by {date(st.datum.recoveryTime)}</span>
            </div>
            <button disabled={busy || pct === 0} onClick={() => run("Claim", () => me.contract.claimStream(st))}>
              Claim vested
            </button>
          </div>
        );
      })}
    </div>
  );
}

function Protocol({ reader, settingsRef, config }: {
  reader: ReturnType<typeof readContract>;
  settingsRef: { policyId: string; address: string };
  config: ProtocolConfig | null;
}) {
  const rows: [string, string][] = [
    ["Grant script hash / policy id", reader.policyId],
    ["Grant address", reader.address],
    ["Vesting (stream) address", reader.streamAddress],
    ["Settings policy id", settingsRef.policyId],
    ["Settings address", settingsRef.address],
    ["Fee", config ? `${config.feeBps} bps → ${config.feeAddress}` : "…"],
  ];
  return (
    <div className="card">
      <h2>Deployment on {NETWORK}</h2>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd><code>{v}</code></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

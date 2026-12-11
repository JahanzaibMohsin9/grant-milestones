import { type BlockfrostProvider, BrowserWallet, type BuiltTx, type BuiltTxJSON, deserializeAddress, stringToHex } from "@meshsdk/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  committeeAuthorization,
  committeeCredential,
  type CommitteeDeployment,
  type Credential,
  type DaoProposalState,
  effectiveGrantFee,
  grantFee,
  grantHistory,
  type GrantRecord,
  type GrantState,
  grantTotal,
  listDaoProposals,
  matchGrantStream,
  type Milestone,
  MIN_ADA_TRANCHE,
  MIN_FEE_OUTPUT,
  type ProtocolConfig,
  readCommitteeConfig,
  type StreamState,
  type WalletConfig,
} from "grant-milestones-off-chain";

import { ADA_INFO, amount, infoOf, knownAssets, toQuantity, unitOf } from "./assets";
import {
  deploymentFile,
  connect,
  type Connected,
  explorerAddress,
  explorerPolicy,
  explorerToken,
  explorerTx,
  NETWORK,
  NETWORK_ID,
  readContract,
  readSettings,
  setup,
} from "./chain";
import { Dashboard } from "./Dashboard";
import {
  ApproverBadge,
  AssetBadge,
  classifyApprover,
  DaoProposalBanner,
  date,
  DEMO_VIDEO_URL,
  duration,
  Evidence,
  PITCH_URL,
  REPO_URL,
  SECURITY_URL,
  sha256Hex,
  short,
  SPEC_URL,
  TermsVerifier,
} from "./ui";

const DAY = 86_400_000;
const ADA = 1_000_000n;
const s = setup();

function credentialOf(input: string, defaultKind: "key" | "script" = "key"): Credential {
  const trimmed = input.trim();
  if (/^[0-9a-f]{56}$/i.test(trimmed)) {
    return { kind: defaultKind, hash: trimmed.toLowerCase() };
  }
  const { pubKeyHash, scriptHash } = deserializeAddress(trimmed);
  if (pubKeyHash) return { kind: "key", hash: pubKeyHash };
  if (scriptHash) return { kind: "script", hash: scriptHash };
  throw new Error(`${short(trimmed, 12)} has no payment or script credential`);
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
        <div>
          Funds move only when a milestone is approved, then stream to the grantee through the
          contracts-library vesting validator. Unmet milestones return to the funder.
        </div>
        <div className="proof-links">
          <a href={REPO_URL} target="_blank" rel="noreferrer">GitHub</a>
          <span>·</span>
          <a href={DEMO_VIDEO_URL} target="_blank" rel="noreferrer">Demo Video</a>
          <span>·</span>
          <a href={PITCH_URL} target="_blank" rel="noreferrer">Pitch Deck</a>
          <span>·</span>
          <a href={SPEC_URL} target="_blank" rel="noreferrer">Spec</a>
          <span>·</span>
          <a href={SECURITY_URL} target="_blank" rel="noreferrer">Security (117+48 tests)</a>
        </div>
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
  const [records, setRecords] = useState<GrantRecord[] | null>(null);
  const [allStreams, setAllStreams] = useState<StreamState[]>([]);
  const [proposals, setProposals] = useState<DaoProposalState[]>([]);
  const [committeeConfigs, setCommitteeConfigs] = useState<Record<string, WalletConfig>>({});
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [me, setMe] = useState<Connected | null>(null);
  const [tab, setTab] = useState<"dashboard" | "grants" | "new" | "streams" | "protocol">("dashboard");
  const [toast, setToast] = useState<Toast | null>(null);
  const [busy, setBusy] = useState(false);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    const df = deploymentFile();
    try {
      const [history, all, props, committeeEntries] = await Promise.all([
        grantHistory({
          fetcher: provider,
          policyId: reader.policyId,
          networkId: reader.networkId,
          streamAddress: reader.streamAddress,
        }),
        reader.listStreams(),
        df?.dao?.proposalValidator
          ? listDaoProposals(provider, df.dao.proposalValidator, NETWORK_ID).catch(() => [])
          : Promise.resolve([]),
        df?.committees
          ? Promise.all(
              Object.entries(df.committees).map(async ([name, c]) => {
                try {
                  return [name, await readCommitteeConfig(provider, c, NETWORK_ID)] as const;
                } catch {
                  return [name, { members: c.members, threshold: c.threshold }] as const;
                }
              }),
            )
          : Promise.resolve([]),
      ]);
      setRecords(history);
      setAllStreams(all);
      setProposals(props);
      if (committeeEntries.length > 0) {
        setCommitteeConfigs(Object.fromEntries(committeeEntries));
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : JSON.stringify(err);
      setHistoryError(/429/.test(text) ? "the chain API is rate-limiting this key; try again in a minute." : text);
    } finally {
      setHistoryLoading(false);
    }
  }, [provider, reader]);

  const refresh = useCallback(async () => {
    try {
      const [state, gs] = await Promise.all([settings.read(), reader.listGrants()]);
      setConfig(state.config);
      setGrants(gs);
      if (me) setStreams(await reader.listStreams({ kind: "key", hash: me.keyHash }));
    } catch (err) {
      setToast({ kind: "err", text: err instanceof Error ? err.message : String(err) });
    }
  }, [me, reader, settings]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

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
      setTimeout(() => {
        refresh();
        loadHistory();
      }, 25_000);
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
      <button
        type="button"
        className="x"
        title="Disconnect or switch wallet"
        onClick={() => {
          setMe(null);
          setStreams([]);
        }}
      >
        ×
      </button>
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
            ? "Protocol paused: no new grants until unpaused (submissions, approvals, clawbacks and claims keep working)."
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
      {tab === "dashboard" && (
        <Dashboard
          reader={reader}
          records={records}
          streams={allStreams}
          proposals={proposals}
          error={historyError}
          loading={historyLoading}
          onRefresh={loadHistory}
        />
      )}
      {tab === "grants" && (
        <GrantList
          grants={grants}
          policyId={reader.policyId}
          proposals={proposals}
          committeeConfigs={committeeConfigs}
          provider={provider}
          me={me}
          busy={busy}
          run={run}
          onToast={setToast}
          onConfirmed={() => {
            refresh();
            loadHistory();
          }}
        />
      )}
      {tab === "new" && <NewGrant me={me} config={config} busy={busy} run={run} />}
      {tab === "streams" && <Streams streams={streams} records={records} me={me} busy={busy} run={run} />}
      {tab === "protocol" && <Protocol reader={reader} settingsRef={settings.ref} config={config} />}
    </Shell>
  );
}

type Run = (label: string, build: () => Promise<BuiltTx>) => Promise<void>;
type GrantFilter = "all" | "submit" | "approve" | "expired" | "mine";

function GrantList(props: {
  grants: GrantState[];
  policyId: string;
  proposals: DaoProposalState[];
  committeeConfigs: Record<string, WalletConfig>;
  provider: BlockfrostProvider;
  me: Connected | null;
  busy: boolean;
  run: Run;
  onToast: (t: Toast | null) => void;
  onConfirmed: () => void;
}) {
  const [filter, setFilter] = useState<GrantFilter>("all");
  if (props.grants.length === 0) {
    return <div className="card muted">No open grants yet. Fund one from “Fund a grant”.</div>;
  }
  const now = Date.now();
  const stateOf = (g: GrantState) => {
    const current = g.datum.milestones[0];
    const grace = g.datum.evidence ? g.datum.reviewPeriod : 0;
    const expired = current ? now > current.deadline + grace : false;
    const gov = classifyApprover(g.datum.approver, g.grantId, props.policyId);
    const committeeMembers = gov.detail ? (props.committeeConfigs[gov.detail]?.members ?? gov.committee?.members ?? []) : [];
    const mine =
      props.me !== null &&
      ((g.datum.grantee.kind === "key" && g.datum.grantee.hash === props.me.keyHash) ||
        (g.datum.approver.kind === "key" && g.datum.approver.hash === props.me.keyHash) ||
        committeeMembers.includes(props.me.keyHash));
    const canSubmit = !expired && g.datum.evidence === null;
    const canApprove = !expired && g.datum.evidence !== null;
    return { expired, mine, canSubmit, canApprove };
  };
  const visible = props.grants.filter((g) => {
    const st = stateOf(g);
    if (filter === "submit") return st.canSubmit;
    if (filter === "approve") return st.canApprove;
    if (filter === "expired") return st.expired;
    if (filter === "mine") return st.mine;
    return true;
  });

  return (
    <>
      <div className="filters">
        {(
          [
            ["all", "All", props.grants.length],
            ["submit", "Awaiting evidence", props.grants.filter((g) => stateOf(g).canSubmit).length],
            ["approve", "Ready for approval", props.grants.filter((g) => stateOf(g).canApprove).length],
            ["expired", "Expired (clawback)", props.grants.filter((g) => stateOf(g).expired).length],
            ...(props.me ? [["mine", "My wallet", props.grants.filter((g) => stateOf(g).mine).length] as const] : []),
          ] as const
        ).map(([id, label, n]) => (
          <button
            key={id}
            type="button"
            className={filter === id ? "chip on" : "chip"}
            onClick={() => setFilter(id)}
          >
            {label} ({n})
          </button>
        ))}
      </div>
      {visible.length === 0 ? (
        <div className="card muted">No open grants match this filter.</div>
      ) : (
        <div className="grid">
          {visible.map((g) => (
            <GrantCard
              key={g.grantId}
              grant={g}
              policyId={props.policyId}
              proposals={props.proposals}
              committeeConfigs={props.committeeConfigs}
              provider={props.provider}
              me={props.me}
              busy={props.busy}
              run={props.run}
              onToast={props.onToast}
              onConfirmed={props.onConfirmed}
            />
          ))}
        </div>
      )}
    </>
  );
}

function GrantCard({
  grant,
  policyId,
  proposals,
  committeeConfigs,
  provider,
  me,
  busy,
  run,
  onToast,
  onConfirmed,
}: {
  grant: GrantState;
  policyId: string;
  proposals: DaoProposalState[];
  committeeConfigs: Record<string, WalletConfig>;
  provider: BlockfrostProvider;
  me: Connected | null;
  busy: boolean;
  run: Run;
  onToast: (t: Toast | null) => void;
  onConfirmed: () => void;
}) {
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
  const gov = classifyApprover(datum.approver, grant.grantId, policyId);

  return (
    <div className="card grant">
      <div className="row between">
        <div className="row">
          <h3>
            <a href={explorerToken(policyId + grant.grantId)} target="_blank" rel="noreferrer" className="plain-link">
              Grant {short(grant.grantId)}
            </a>
          </h3>
          <AssetBadge asset={datum.asset} />
        </div>
        <span className="pill">{fmt(grantTotal(datum.milestones))} left</span>
      </div>
      <div className="meta">
        <span>Grantee {datum.grantee.kind === "key" ? short(datum.grantee.hash) : `script ${short(datum.grantee.hash)}`}</span>
        <ApproverBadge approver={datum.approver} grantId={grant.grantId} grantPolicyId={policyId} />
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
          {datum.approved}/{total} approved · vests {duration(datum.vestingDuration)} · review {duration(datum.reviewPeriod)}
        </span>
        {current && (
          <span title={current.termsHash}>
            Terms <code>{short(current.termsHash, 6)}</code> <TermsVerifier termsHash={current.termsHash} />
          </span>
        )}
      </div>
      <div className="meta">
        <span>
          Evidence: {datum.evidence ? <Evidence hex={datum.evidence} /> : "none yet"}
        </span>
      </div>
      {gov.kind === "dao" && (
        <DaoProposalBanner proposals={proposals} approverHash={datum.approver.hash} />
      )}
      {gov.kind === "committee" && gov.committee && (
        <CommitteeCosign
          grant={grant}
          committeeName={gov.detail ?? "committee"}
          committee={gov.committee}
          liveConfig={committeeConfigs[gov.detail ?? ""]}
          provider={provider}
          me={me}
          busy={busy}
          windowOpen={windowOpen}
          onToast={onToast}
          onConfirmed={onConfirmed}
        />
      )}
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

function CommitteeCosign({
  grant,
  committeeName,
  committee,
  liveConfig,
  provider,
  me,
  busy,
  windowOpen,
  onToast,
  onConfirmed,
}: {
  grant: GrantState;
  committeeName: string;
  committee: CommitteeDeployment;
  liveConfig?: WalletConfig;
  provider: BlockfrostProvider;
  me: Connected | null;
  busy: boolean;
  windowOpen: boolean;
  onToast: (t: Toast | null) => void;
  onConfirmed: () => void;
}) {
  const cfg = liveConfig ?? { members: committee.members, threshold: committee.threshold };
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(() => cfg.members.slice(0, cfg.threshold));
  const [bundleText, setBundleText] = useState("");
  const [missingKeys, setMissingKeys] = useState<string[] | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!me || !cfg.members.includes(me.keyHash)) return;
    setSelected((prev) => {
      if (prev.includes(me.keyHash)) return prev;
      return [me.keyHash, ...cfg.members.filter((m) => m !== me.keyHash)].slice(0, cfg.threshold);
    });
  }, [me?.keyHash, cfg.members, cfg.threshold]);

  const parsedBundle = useMemo(() => {
    if (!bundleText.trim()) return null;
    try {
      const obj = JSON.parse(bundleText) as BuiltTxJSON;
      if (obj?.kind === "BuiltTx" && typeof obj.txHash === "string") return obj;
    } catch {
      // Ignore incomplete paste until valid JSON.
    }
    return null;
  }, [bundleText]);

  const toggleMember = (hash: string) =>
    setSelected((prev) => (prev.includes(hash) ? prev.filter((x) => x !== hash) : [...prev, hash]));

  async function buildAndSign() {
    if (!me) return;
    setWorking(true);
    onToast({ kind: "ok", text: "Committee approval: building & signing…" });
    try {
      const auth = await committeeAuthorization(provider, committee, NETWORK_ID, selected);
      const built = await me.contract.approveMilestone(grant, auth);
      await built.sign();
      const missing = built.missing.map((m) => m.keyHash);
      if (missing.length === 0) {
        await built.submit();
        onToast({
          kind: "ok",
          text: "Committee approval submitted. It shows here once in a block.",
          tx: built.txHash,
        });
        setTimeout(onConfirmed, 25_000);
      } else {
        setBundleText(JSON.stringify(built.toJSON()));
        setMissingKeys(missing);
        onToast({
          kind: "ok",
          text: `Signed (${selected.length - missing.length}/${selected.length}). Copy the co-sign package to ${missing.length} remaining member(s).`,
        });
      }
    } catch (err) {
      onToast({ kind: "err", text: `Committee sign failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setWorking(false);
    }
  }

  async function cosignAndMaybeSubmit() {
    if (!me || !parsedBundle) return;
    setWorking(true);
    onToast({ kind: "ok", text: "Co-signing transaction…" });
    try {
      const restored = await me.contract.restoreTx(parsedBundle);
      await restored.sign({ signers: [me.wallet], partial: true });
      const missing = restored.missing.map((m) => m.keyHash);
      if (missing.length === 0) {
        await restored.submit();
        setBundleText("");
        setMissingKeys(null);
        onToast({
          kind: "ok",
          text: "Committee approval co-signed & submitted!",
          tx: restored.txHash,
        });
        setTimeout(onConfirmed, 25_000);
      } else {
        setBundleText(JSON.stringify(restored.toJSON()));
        setMissingKeys(missing);
        onToast({
          kind: "ok",
          text: `Witness added. Still waiting on ${missing.length} signature(s).`,
        });
      }
    } catch (err) {
      onToast({ kind: "err", text: `Co-sign failed: ${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setWorking(false);
    }
  }

  const isMember = Boolean(me && cfg.members.includes(me.keyHash));

  return (
    <div className="cosign-panel">
      <div className="row between">
        <span className="small muted">
          Committee "{committeeName}" ({cfg.threshold}-of-{cfg.members.length})
          {isMember ? " · your wallet is a member" : ""}
        </span>
        <button type="button" className="link-btn" onClick={() => setOpen((v) => !v)}>
          {open ? "Hide co-sign" : "Co-sign approval"}
        </button>
      </div>
      {open && (
        <div className="cosign-body">
          <div className="small muted">1. Choose at least {cfg.threshold} signing members and build:</div>
          <div className="filters">
            {cfg.members.map((m, i) => (
              <button
                key={m}
                type="button"
                className={selected.includes(m) ? "chip on" : "chip"}
                onClick={() => toggleMember(m)}
                title={m}
              >
                M{i + 1} {short(m, 4)}
                {me?.keyHash === m ? " (you)" : ""}
              </button>
            ))}
          </div>
          <div className="row">
            <button
              type="button"
              disabled={busy || working || !me || !grant.datum.evidence || !windowOpen || selected.length < cfg.threshold}
              onClick={buildAndSign}
            >
              {!me
                ? "Connect member wallet"
                : !grant.datum.evidence
                  ? "Waiting on evidence"
                  : !windowOpen
                    ? "Window closed"
                    : `Build & sign (${selected.length} chosen)`}
            </button>
            {bundleText && (
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(bundleText);
                  onToast({ kind: "ok", text: "Copied co-sign JSON to clipboard." });
                }}
              >
                Copy package
              </button>
            )}
          </div>
          <div className="small muted">2. Or paste a co-sign package from another member to add your signature &amp; submit:</div>
          <textarea
            rows={3}
            value={bundleText}
            onChange={(e) => {
              setBundleText(e.target.value);
              setMissingKeys(null);
            }}
            placeholder='Paste BuiltTx JSON ({"kind":"BuiltTx",...})…'
          />
          {parsedBundle && (
            <div className="row between">
              <span className="small muted">
                Tx <code>{short(parsedBundle.txHash, 8)}</code>
                {missingKeys ? ` · waiting on ${missingKeys.map((k) => short(k, 4)).join(", ")}` : ""}
              </span>
              <button
                type="button"
                disabled={busy || working || !me}
                onClick={cosignAndMaybeSubmit}
              >
                {me ? "Co-sign & submit" : "Connect wallet to co-sign"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type Row = { amount: string; days: string; terms: string };
type ApproverMode = "key" | "committee" | "script";

function NewGrant({ me, config, busy, run }: { me: Connected | null; config: ProtocolConfig | null; busy: boolean; run: Run }) {
  const committees = Object.entries(deploymentFile()?.committees ?? {});
  const [grantee, setGrantee] = useState("");
  const [approverMode, setApproverMode] = useState<ApproverMode>("key");
  const [approver, setApprover] = useState("");
  const [selectedCommittee, setSelectedCommittee] = useState(committees[0]?.[0] ?? "");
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
  const isAda = asset.policyId === "";

  const total = rows.reduce((acc, r) => acc + toQuantity(asset, r.amount), 0n);
  const rawFee = config ? grantFee(total, config.feeBps) : 0n;
  const fee = config ? effectiveGrantFee(total, config.feeBps, asset) : 0n;
  const feeFloored = isAda && rawFee > 0n && rawFee < MIN_FEE_OUTPUT;
  const set = (i: number, k: keyof Row, v: string) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));

  const resolveApprover = (): Credential => {
    if (approverMode === "committee") {
      const found = committees.find(([name]) => name === selectedCommittee)?.[1];
      if (!found) throw new Error("Select a committee");
      return committeeCredential(found, NETWORK_ID);
    }
    if (approverMode === "script") {
      return credentialOf(approver, "script");
    }
    return credentialOf(approver || me!.address, "key");
  };

  const validationError = useMemo(() => {
    if (!grantee.trim()) return null;
    try {
      credentialOf(grantee, "key");
    } catch (e) {
      return `Grantee: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (approverMode === "script") {
      try {
        credentialOf(approver, "script");
      } catch (e) {
        return `Approver script: ${e instanceof Error ? e.message : String(e)}`;
      }
    } else if (approverMode === "key" && approver.trim()) {
      try {
        credentialOf(approver, "key");
      } catch (e) {
        return `Approver: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const review = Number(reviewDays);
    const vest = Number(vestDays);
    const claim = Number(claimDays);
    if (!(vest > 0)) return "Vesting duration must be positive.";
    if (!(claim > 0)) return "Claim window must be positive.";
    if (!(review >= 0) || Number.isNaN(review)) return "Review period must be 0 or more.";
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const q = toQuantity(asset, r.amount);
      const d = Number(r.days);
      if (q <= 0n) return `Milestone ${i + 1}: amount must be positive.`;
      if (isAda && q < MIN_ADA_TRANCHE) return `Milestone ${i + 1}: ADA tranches must be at least 2 ₳.`;
      if (!(d > 0)) return `Milestone ${i + 1}: deadline must be positive.`;
      if (i > 0 && d <= Number(rows[i - 1]!.days) + review) {
        return `Milestone ${i + 1}: deadline must be more than ${review} days (the review period) after milestone ${i}.`;
      }
      if (!r.terms.trim()) return `Milestone ${i + 1}: add a short deliverable description.`;
    }
    return null;
  }, [grantee, approverMode, approver, rows, vestDays, claimDays, reviewDays, asset, isAda]);

  async function build() {
    const now = Date.now();
    const milestones: Milestone[] = await Promise.all(
      rows.map(async (r) => ({
        amount: toQuantity(asset, r.amount),
        deadline: now + Number(r.days) * DAY,
        termsHash: await sha256Hex(r.terms.trim()),
      })),
    );
    const { built } = await me!.contract.createGrant({
      grantee: credentialOf(grantee, "key"),
      approver: resolveApprover(),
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
      <div className="field-group">
        <span className="field-label">Approver</span>
        <div className="filters">
          <button
            type="button"
            className={approverMode === "key" ? "chip on" : "chip"}
            onClick={() => setApproverMode("key")}
          >
            Key / Address
          </button>
          {committees.length > 0 && (
            <button
              type="button"
              className={approverMode === "committee" ? "chip on" : "chip"}
              onClick={() => setApproverMode("committee")}
            >
              Committee
            </button>
          )}
          <button
            type="button"
            className={approverMode === "script" ? "chip on" : "chip"}
            onClick={() => setApproverMode("script")}
          >
            Script / Hash
          </button>
        </div>
        {approverMode === "committee" ? (
          <div className="filters">
            {committees.map(([name, c]) => (
              <button
                key={name}
                type="button"
                className={selectedCommittee === name ? "chip on" : "chip"}
                onClick={() => setSelectedCommittee(name)}
              >
                {name} ({c.threshold}-of-{c.members.length})
              </button>
            ))}
          </div>
        ) : (
          <input
            value={approver}
            onChange={(e) => setApprover(e.target.value)}
            placeholder={
              approverMode === "script"
                ? "56-hex script hash or script addr_test1…"
                : "Blank = your wallet, or addr_test1…"
            }
          />
        )}
      </div>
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
        {isAda && ` (+ ${amount(ADA_INFO, 2n * ADA)} refundable deposit)`} · protocol fee {amount(asset, fee)}
        {feeFloored && " (1 ₳ min output)"}
        {!isAda && " · token outputs also carry the ledger's min-ada (about 1.5 ₳ each), paid by whoever builds the transaction"}
      </div>
      {validationError && <div className="toast err">{validationError}</div>}
      <button
        disabled={busy || !me || !grantee.trim() || Boolean(config?.paused) || Boolean(validationError)}
        onClick={() => run("Fund grant", build)}
      >
        {config?.paused ? "Protocol paused" : me ? "Lock funds & create grant" : "Connect a wallet first"}
      </button>
    </div>
  );
}

function Streams({
  streams,
  records,
  me,
  busy,
  run,
}: {
  streams: StreamState[];
  records: GrantRecord[] | null;
  me: Connected | null;
  busy: boolean;
  run: Run;
}) {
  if (!me) return <div className="card muted">Connect the grantee's wallet to see its streams.</div>;
  if (streams.length === 0) return <div className="card muted">No tranche streams for this wallet yet.</div>;
  const now = Date.now();
  return (
    <div className="grid">
      {streams.map((st) => {
        const a = st.datum.vesting[0]!;
        const unit = unitOf(a);
        const held = BigInt(st.utxo.output.amount.find((x) => x.unit === unit)?.quantity ?? "0");
        const span = st.datum.endTime - st.datum.startTime;
        const pct = span > 0 ? Math.max(0, Math.min(100, ((now - st.datum.startTime) / span) * 100)) : 100;
        const claimed = a.total > held ? a.total - held : 0n;
        const expired = now > st.datum.recoveryTime;
        const matched = records ? matchGrantStream(st, records) : undefined;
        return (
          <div className="card" key={`${st.utxo.input.txHash}#${st.utxo.input.outputIndex}`}>
            <div className="row between">
              <h3>{amount(a, held)} left</h3>
              <span className="pill">{pct.toFixed(0)}% vested</span>
            </div>
            {records && (
              <div className="meta">
                <span>
                  {matched ? (
                    <>Verified grant <code>{short(matched.grantId)}</code></>
                  ) : (
                    <span className="warn-text">External vesting UTxO (not from this deployment)</span>
                  )}
                </span>
              </div>
            )}
            <div className="bar"><div style={{ width: `${pct}%` }} /></div>
            <div className="meta">
              <span>Total tranche: {amount(a, a.total)}{claimed > 0n ? ` (${amount(a, claimed)} claimed)` : ""}</span>
            </div>
            <div className="meta">
              <span>{date(st.datum.startTime)} → {date(st.datum.endTime)}</span>
              <span className={expired ? "warn-text" : ""}>
                {expired ? "Recovery window open" : `claim by ${date(st.datum.recoveryTime)}`}
              </span>
            </div>
            <button disabled={busy || pct === 0 || held === 0n} onClick={() => run("Claim", () => me.contract.claimStream(st))}>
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
  const df = deploymentFile();
  const rows: { label: string; value: string; href?: string }[] = [
    { label: "Grant script hash / policy id", value: reader.policyId, href: explorerPolicy(reader.policyId) },
    { label: "Grant address", value: reader.address, href: explorerAddress(reader.address) },
    { label: "Vesting (stream) address", value: reader.streamAddress, href: explorerAddress(reader.streamAddress) },
    { label: "Settings policy id", value: settingsRef.policyId, href: explorerPolicy(settingsRef.policyId) },
    { label: "Settings address", value: settingsRef.address, href: explorerAddress(settingsRef.address) },
    { label: "Fee", value: config ? `${config.feeBps} bps → ${config.feeAddress}` : "…" },
  ];

  for (const [name, c] of Object.entries(df?.committees ?? {})) {
    const cred = committeeCredential(c, NETWORK_ID);
    rows.push({
      label: `Committee "${name}" (${c.threshold}-of-${c.members.length} script hash)`,
      value: cred.hash,
    });
  }
  if (df?.dao) {
    rows.push(
      { label: "Demo DAO governance token", value: df.dao.governanceToken, href: explorerToken(df.dao.governanceToken) },
      { label: "Demo DAO proposal / stake / vote", value: `${df.dao.proposalValidator} / ${df.dao.stakeValidator} / ${df.dao.voteValidator}` },
    );
  }
  for (const [symbol, a] of Object.entries(df?.assets ?? {})) {
    rows.push({
      label: `Asset ${symbol} (${a.decimals} decimals)`,
      value: `${a.policyId}.${a.assetName}`,
      href: explorerToken(a.policyId + a.assetName),
    });
  }

  return (
    <div className="card">
      <h2>Deployment on {NETWORK}</h2>
      <dl>
        {rows.map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>
              {r.href ? (
                <a href={r.href} target="_blank" rel="noreferrer"><code>{r.value}</code></a>
              ) : (
                <code>{r.value}</code>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

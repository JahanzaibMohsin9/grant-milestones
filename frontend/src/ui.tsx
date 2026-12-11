import { useEffect, useState } from "react";
import {
  committeeCredential,
  type CommitteeDeployment,
  type Credential,
  daoCredential,
  type DaoProposalState,
  decodeEvidence,
  type GrantAsset,
} from "grant-milestones-off-chain";

import { infoOf } from "./assets";
import { deploymentFile, NETWORK_ID } from "./chain";

export const REPO_URL = "https://github.com/JahanzaibMohsin9/grant-milestones";
export const DEMO_VIDEO_URL = "https://youtu.be/qo3oYXt8Y78";
export const PITCH_URL = `${REPO_URL}/blob/master/docs/pitch.pdf`;
export const SPEC_URL = `${REPO_URL}/blob/master/spec/grants.md`;
export const SECURITY_URL = `${REPO_URL}/blob/master/SECURITY.md`;

const DAY = 86_400_000;

export const short = (hex: string, n = 6) =>
  hex.length > 2 * n ? `${hex.slice(0, n)}…${hex.slice(-4)}` : hex;

export const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export const duration = (ms: number) =>
  ms >= DAY
    ? `${Math.round(ms / DAY)}d`
    : ms >= 3_600_000
      ? `${Math.round(ms / 3_600_000)}h`
      : `${Math.round(ms / 60_000)}min`;

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Evidence bytes as people can follow them: an IPFS link, a URL, or a hash. */
export function Evidence({ hex }: { hex: string }) {
  const decoded = decodeEvidence(hex);
  if (decoded.kind === "ipfs") {
    return (
      <a href={decoded.href} target="_blank" rel="noreferrer" title={decoded.text}>
        ipfs://{short(decoded.text, 10)}
      </a>
    );
  }
  if (decoded.kind === "url") {
    return (
      <a href={decoded.href} target="_blank" rel="noreferrer">
        {decoded.text}
      </a>
    );
  }
  return <code title={decoded.hex}>hash {short(decoded.hex, 8)}</code>;
}

export type ApproverKind = "dao" | "committee" | "key" | "script";
export type ApproverMeta = {
  kind: ApproverKind;
  label: string;
  detail?: string;
  committee?: CommitteeDeployment;
};

const approverCache = new Map<string, ApproverMeta>();

/** Identify whether a grant's approver is a known DAO vote, M-of-N committee, key, or custom script. */
export function classifyApprover(
  approver: Credential,
  grantId: string,
  grantPolicyId: string,
): ApproverMeta {
  const cacheKey = `${grantPolicyId}:${grantId}:${approver.kind}:${approver.hash}`;
  const cached = approverCache.get(cacheKey);
  if (cached) return cached;

  let meta: ApproverMeta;
  if (approver.kind === "key") {
    meta = { kind: "key", label: "Key" };
  } else {
    const d = deploymentFile();
    let found: ApproverMeta | undefined;

    for (const [name, c] of Object.entries(d?.committees ?? {})) {
      try {
        if (committeeCredential(c, NETWORK_ID).hash === approver.hash) {
          found = {
            kind: "committee",
            label: `${c.threshold}-of-${c.members.length} Committee`,
            detail: name,
            committee: c,
          };
          break;
        }
      } catch {
        // Ignore invalid deployment entries in UI.
      }
    }

    if (!found && d?.dao) {
      if (d.dao.demoGrant === grantId && d.dao.demoApprover === approver.hash) {
        found = { kind: "dao", label: "DAO Vote" };
      } else if (d.dao.proposalValidator) {
        try {
          if (daoCredential(d.dao.proposalValidator, grantPolicyId, grantId).hash === approver.hash) {
            found = { kind: "dao", label: "DAO Vote" };
          }
        } catch {
          // Ignore if blueprint is absent.
        }
      }
    }

    meta = found ?? { kind: "script", label: "Script" };
  }

  approverCache.set(cacheKey, meta);
  return meta;
}

export function ApproverBadge({
  approver,
  grantId,
  grantPolicyId,
}: {
  approver: Credential;
  grantId: string;
  grantPolicyId: string;
}) {
  const meta = classifyApprover(approver, grantId, grantPolicyId);
  return (
    <span className={`badge badge-${meta.kind}`} title={`${approver.kind}: ${approver.hash}`}>
      {meta.label}
      {meta.detail ? ` (${meta.detail})` : ""}
    </span>
  );
}

export function AssetBadge({ asset }: { asset: GrantAsset }) {
  const { symbol } = infoOf(asset);
  const isToken = asset.policyId !== "";
  return (
    <span className={`badge ${isToken ? "badge-token" : "badge-ada"}`}>
      {asset.policyId === "" ? "ADA" : symbol}
    </span>
  );
}

/** Live status of any open contracts-library DAO proposal targeting this grant's approver script. */
export function DaoProposalBanner({
  proposals,
  approverHash,
}: {
  proposals: DaoProposalState[];
  approverHash: string;
}) {
  const match = proposals.find((p) => p.datum.results.includes(approverHash));
  if (!match) {
    return (
      <div className="note small">
        DAO-governed grant: no active proposal open on-chain right now. Closing a winning proposal executes{" "}
        <code>Approve</code> in the same transaction so votes cannot be reused or thrown away.
      </div>
    );
  }
  const { datum, proposalId } = match;
  const idx = datum.results.indexOf(approverHash);
  const { draftLength, votingLength, tallyLength } = datum.timingConfig;
  const draftEnd = datum.startTime + draftLength;
  const votingEnd = draftEnd + votingLength;
  const tallyEnd = votingEnd + tallyLength;

  let statusText: string;
  if (datum.status.kind === "Draft") {
    statusText = `Draft (${datum.status.cosigningStake}/${datum.thresholds.accept} stake to accept · ends ${date(draftEnd)})`;
  } else if (datum.status.kind === "Voting") {
    statusText = `Voting live (ends ${date(votingEnd)})`;
  } else {
    const votes = datum.status.votes;
    const myVotes = votes[idx] ?? 0n;
    const maxOther = votes.reduce((m, v, i) => (i === idx ? m : v > m ? v : m), 0n);
    const won = myVotes >= datum.thresholds.execute && myVotes > maxOther;
    statusText = `Tally (${myVotes} approve vs ${maxOther} other · threshold ${datum.thresholds.execute}${won ? " · ready to execute" : ""} · closes ${date(tallyEnd)})`;
  }

  return (
    <div className="note small">
      Live DAO proposal <code>{short(proposalId, 6)}</code>: {statusText}
    </div>
  );
}

/** In-browser SHA-256 check so anyone can verify milestone deliverable text against on-chain `termsHash`. */
export function TermsVerifier({ termsHash }: { termsHash: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [digest, setDigest] = useState("");

  useEffect(() => {
    if (!open || !text.trim()) {
      setDigest("");
      return;
    }
    let active = true;
    sha256Hex(text.trim()).then((h) => {
      if (active) setDigest(h);
    });
    return () => {
      active = false;
    };
  }, [open, text]);

  if (!open) {
    return (
      <button type="button" className="link-btn" onClick={() => setOpen(true)}>
        Verify terms
      </button>
    );
  }

  const matched = digest !== "" && digest === termsHash;
  return (
    <div className="verify-box">
      <div className="row">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste deliverable text to check SHA-256…"
        />
        <button type="button" className="x" onClick={() => setOpen(false)} title="Close">
          ×
        </button>
      </div>
      {digest ? (
        <div className={matched ? "ok-text small" : "warn-text small"}>
          {matched
            ? `✓ Matches on-chain termsHash (${short(termsHash, 8)})`
            : `✗ SHA-256 ${short(digest, 8)} ≠ ${short(termsHash, 8)}`}
        </div>
      ) : (
        <div className="muted small">Expected SHA-256: <code>{short(termsHash, 10)}</code></div>
      )}
    </div>
  );
}

// A live walk-through of the grant lifecycle on the configured network
// (preprod by default), with short timings so it finishes in minutes. One
// wallet (MNEMONIC) plays funder, grantee and approver, so this proves the
// scripts on a public chain, not the separation of roles (the devnet test
// covers that with separate wallets and a 2-of-3 committee).
//
//   npx tsx scripts/demo.ts
//
// Grant A: create (fee paid) → submit evidence → approve milestone 1 (a
// 3-minute vesting stream) → claim it → milestone 2 stays open.
// Grant B: create with a 2-minute deadline → no evidence → clawback.

import { createHash } from "node:crypto";

import { deserializeAddress, stringToHex } from "@meshsdk/core";

import type { GrantState } from "../src/contract.js";
import type { Milestone } from "../src/data.js";
import {
  createGrantContractFromEnv,
  loadDeployment,
  loadEnv,
  waitForTx,
  waitUntil,
} from "../src/node.js";
import { chainTime } from "../src/settings.js";

const ADA = 1_000_000n;
const MIN = 60_000;
const terms = (text: string) => createHash("sha256").update(text).digest("hex");

const env = loadEnv();
if (!env.ok) throw new Error(`Missing: ${env.missing.join(", ")}`);
const deployment = loadDeployment();
if (!deployment) throw new Error("No deployment: run `just settings-init` first");
const { contract, wallet, provider } = await createGrantContractFromEnv({
  env: env.env,
  deployment: deployment.settings,
});
const address = await wallet.getChangeAddress();
const me = { kind: "key", hash: deserializeAddress(address).pubKeyHash } as const;

async function send(label: string, built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }) {
  await built.sign();
  await built.submit();
  console.log(`${label.padEnd(28)} ${built.txHash}`);
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function fresh(grantId: string, ok: (g: GrantState) => boolean): Promise<GrantState> {
  for (let i = 0; i < 90; i++) {
    const g = await contract.getGrant(grantId);
    if (g && ok(g)) return g;
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error("grant state did not update in time");
}

console.log(`Network ${env.env.network}, grant address ${contract.address}\n`);

// Grant A ------------------------------------------------------------------
let now = await chainTime(provider);
const milestonesA: Milestone[] = [
  { amount: 20n * ADA, deadline: now + 60 * MIN, termsHash: terms("Prototype deployed to preprod") },
  { amount: 30n * ADA, deadline: now + 7 * 24 * 60 * MIN, termsHash: terms("Audit report published") },
];
const a = await contract.createGrant({
  grantee: me,
  approver: me,
  milestones: milestonesA,
  vestingDuration: 3 * MIN,
  claimWindow: 30 * 24 * 60 * MIN,
  reviewPeriod: 24 * 60 * MIN,
});
await send("A create (1% fee)", a.built);
let grantA = await fresh(a.grantId, () => true);
const cid = stringToHex("bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi");
await send("A submit evidence", await contract.submitEvidence(grantA, cid));
grantA = await fresh(a.grantId, (g) => g.datum.evidence !== null);
await send("A approve milestone 1", await contract.approveMilestone(grantA));
grantA = await fresh(a.grantId, (g) => g.datum.approved === 1);
const [stream] = (await contract.listStreams(me)).filter(
  (s) => s.datum.vesting[0]?.total === 20n * ADA,
);
if (!stream) throw new Error("stream not found");
await waitUntil(provider, stream.datum.endTime + 30_000);
await send("A claim stream (20 ada)", await contract.claimStream(stream));
console.log(`Grant A ${a.grantId}: milestone 2 (30 ada) open for evidence.\n`);

// Grant B ------------------------------------------------------------------
now = await chainTime(provider);
const b = await contract.createGrant({
  grantee: me,
  approver: me,
  milestones: [{ amount: 10n * ADA, deadline: now + 2 * MIN, termsHash: terms("Missed milestone") }],
  vestingDuration: 3 * MIN,
  claimWindow: 30 * 24 * 60 * MIN,
  reviewPeriod: 0,
});
await send("B create", b.built);
const grantB = await fresh(b.grantId, () => true);
await waitUntil(provider, grantB.datum.milestones[0]!.deadline + 60_000);
await send("B clawback (expired)", await contract.clawback(grantB));
console.log(`Grant B ${b.grantId}: clawed back to the refund address.`);

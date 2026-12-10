// Live on the configured network (preprod): a grant approved by a 2-of-3
// committee, with every role in its own wallet.
//
//   npx tsx scripts/demo-committee.ts        (or: just demo-committee)
//
// 1. The operator launches committee "board" (2-of-3; its members are three
//    demo wallets), unless the deployment already has it.
// 2. The operator funds a grant: grantee = a demo wallet, approver = the
//    committee, 15 + 25 ada.
// 3. The grantee submits evidence for milestone 1 from its own wallet.
// 4. One member alone tries to approve: the committee script refuses it.
// 5. Members 1 and 3 approve: 15 ada streams to the grantee.
// 6. The grantee claims the stream once it has vested.
// Milestone 2 stays open (due in 7 days).

import { stringToHex } from "@meshsdk/core";

import { committeeAuthorization, committeeCredential, launchCommittee } from "../src/committee.js";
import { loadDeployment, saveDeployment, waitUntil } from "../src/node.js";
import { chainTime } from "../src/settings.js";
import { ADA, DAY, MIN, fund, grantWhere, keyOf, send, setup, sha256, until } from "./demo-kit.js";

const ctx = await setup();
const { provider, operator, networkId } = ctx;
const members = [await ctx.role("member-1"), await ctx.role("member-2"), await ctx.role("member-3")];
const memberKeys = await Promise.all(members.map(async (m) => (await keyOf(m)).hash));
const grantee = await ctx.role("grantee");
const granteeCred = await keyOf(grantee);
const granteeAddress = await grantee.getChangeAddress();
const operatorAddress = await operator.getChangeAddress();

console.log(`Committee members: ${memberKeys.map((k) => k.slice(0, 10)).join(", ")}`);
console.log(`Grantee: ${granteeAddress}\n`);

// 1. The committee.
let committee = ctx.deployment.committees?.board;
if (!committee) {
  const launched = await launchCommittee({
    provider,
    wallet: operator,
    network: ctx.contract.network,
    members: memberKeys,
    threshold: 2,
  });
  await send(provider, "launch committee board (2-of-3)", launched.built, [], operatorAddress);
  committee = launched.deployment;
  const latest = loadDeployment() ?? ctx.deployment;
  saveDeployment({ ...latest, committees: { ...latest.committees, board: committee } });
}
const approver = committeeCredential(committee, networkId);
console.log(`Committee approver script: ${approver.hash}`);

// 2. The grant.
await fund(ctx, grantee, 10n * ADA);
const now = await chainTime(provider);
const { built, grantId } = await ctx.contract.createGrant({
  grantee: granteeCred,
  approver,
  milestones: [
    { amount: 15n * ADA, deadline: now + 2 * 60 * MIN, termsHash: sha256("Committee demo: MVP shipped") },
    { amount: 25n * ADA, deadline: now + 7 * DAY, termsHash: sha256("Committee demo: mainnet launch") },
  ],
  vestingDuration: 3 * MIN,
  claimWindow: 30 * DAY,
  reviewPeriod: DAY,
});
await send(provider, "create grant (committee approver)", built, [], operatorAddress);
let grant = await grantWhere(ctx.contract, grantId, () => true);

// 3. Evidence, from the grantee's own wallet.
const asGrantee = ctx.contractFor(grantee);
const cid = stringToHex("bafybeihkoviema7g3gxyt6la7vd5ho32ictqbilu3wnlo3rs7ewhnp7lly");
await send(provider, "grantee submits evidence", await asGrantee.submitEvidence(grant, cid), [], granteeAddress);
grant = await grantWhere(ctx.contract, grantId, (g) => g.datum.evidence !== null);

// 4. One signature is not enough.
const one = await committeeAuthorization(provider, committee, networkId, [memberKeys[0]!]);
try {
  await ctx.contract.approveMilestone(grant, one);
  throw new Error("a single member was able to approve");
} catch (e) {
  if (String(e).includes("single member")) throw e;
  console.log(`${"one member alone".padEnd(36)} refused by committee_approval`);
}

// 5. Two of three sign.
const two = await committeeAuthorization(provider, committee, networkId, [memberKeys[0]!, memberKeys[2]!]);
await send(
  provider,
  "members 1 + 3 approve milestone 1",
  await ctx.contract.approveMilestone(grant, two),
  [operator, members[0]!, members[2]!],
  operatorAddress,
);
await grantWhere(ctx.contract, grantId, (g) => g.datum.approved === 1);

// 6. The grantee claims.
const stream = await until(
  async () => (await asGrantee.listStreams(granteeCred)).find((s) => s.datum.vesting[0]?.total === 15n * ADA),
  (s) => s !== undefined,
);
await waitUntil(provider, stream!.datum.endTime + 30_000);
await send(provider, "grantee claims 15 ada stream", await asGrantee.claimStream(stream!), [], granteeAddress);
console.log(`\nGrant ${grantId}: milestone 2 (25 ada) is open for evidence.`);

// Live on the configured network (preprod): a grant paid in a stablecoin.
//
//   npx tsx scripts/demo-stablecoin.ts        (or: just demo-stablecoin)
//
// Preprod has no canonical stablecoin, so the operator mints a test one,
// tUSD (6 decimals, a native-script token it controls), once. The grant
// itself is ordinary: 250 + 500 tUSD, the 1% protocol fee paid in tUSD,
// milestone 1 approved into a contracts-library vesting stream of tUSD, which
// the grantee claims. Milestone 2 stays open.

import {
  deserializeAddress,
  guard,
  mint,
  type NativeScript,
  output,
  resolveNativeScriptHash,
  stringToHex,
  TxBuilder,
} from "@meshsdk/core";

import type { GrantAsset } from "../src/data.js";
import { loadDeployment, saveDeployment, waitUntil } from "../src/node.js";
import { chainTime } from "../src/settings.js";
import { ADA, DAY, MIN, fund, grantWhere, keyOf, send, setup, sha256, until } from "./demo-kit.js";

const USD = 1_000_000n; // 6 decimals

const ctx = await setup();
const { provider, operator, contract } = ctx;
const operatorAddress = await operator.getChangeAddress();
const operatorKey = deserializeAddress(operatorAddress).pubKeyHash;
const grantee = await ctx.role("grantee");
const granteeCred = await keyOf(grantee);
const granteeAddress = await grantee.getChangeAddress();

// The test stablecoin: a native policy signed by the operator.
const policy: NativeScript = { type: "sig", keyHash: operatorKey };
const tUSD: GrantAsset = { policyId: resolveNativeScriptHash(policy), assetName: stringToHex("tUSD") };
const unit = tUSD.policyId + tUSD.assetName;
console.log(`tUSD unit: ${unit}`);

const held = async () =>
  (await provider.fetchAddressUTxOs(operatorAddress)).reduce(
    (n, u) => n + BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0"),
    0n,
  );
if ((await held()) < 1_000n * USD) {
  const builder = new TxBuilder({ network: contract.network, provider });
  await send(
    provider,
    "mint 100,000 tUSD (test stablecoin)",
    await builder.build(
      [
        mint.native({ script: policy, assets: { [tUSD.assetName]: 100_000n * USD } }),
        guard.pubKey({ keyHash: operatorKey }),
        output({ address: operatorAddress, value: { lovelace: 2n * ADA, [unit]: 100_000n * USD } }),
      ],
      { payer: operator },
    ),
    [],
    operatorAddress,
  );
}
{
  const deployment = loadDeployment() ?? ctx.deployment;
  saveDeployment({ ...deployment, assets: { ...deployment.assets, tUSD: { ...tUSD, decimals: 6 } } });
}
await fund(ctx, grantee, 10n * ADA);

const now = await chainTime(provider);
const { built, grantId } = await contract.createGrant({
  grantee: granteeCred,
  approver: await keyOf(operator),
  asset: tUSD,
  milestones: [
    { amount: 250n * USD, deadline: now + 2 * 60 * MIN, termsHash: sha256("Stablecoin demo: design system") },
    { amount: 500n * USD, deadline: now + 14 * DAY, termsHash: sha256("Stablecoin demo: accessibility audit") },
  ],
  vestingDuration: 3 * MIN,
  claimWindow: 30 * DAY,
  reviewPeriod: 2 * DAY,
});
await send(provider, "create grant: 750 tUSD, fee 7.5 tUSD", built, [], operatorAddress);
let grant = await grantWhere(contract, grantId, () => true);

const asGrantee = ctx.contractFor(grantee);
const cid = stringToHex("bafybeidskjjd4zmr7oh6ku6wp72vvbxyibcli2r6if3ocdcy7jjjusvl2u");
await send(provider, "grantee submits evidence", await asGrantee.submitEvidence(grant, cid), [], granteeAddress);
grant = await grantWhere(contract, grantId, (g) => g.datum.evidence !== null);

await send(provider, "approve: 250 tUSD into a stream", await contract.approveMilestone(grant), [], operatorAddress);
await grantWhere(contract, grantId, (g) => g.datum.approved === 1);

const stream = await until(
  async () =>
    (await asGrantee.listStreams(granteeCred)).find(
      (s) => s.datum.vesting[0]?.policyId === tUSD.policyId && s.datum.vesting[0]?.total === 250n * USD,
    ),
  (s) => s !== undefined,
);
await waitUntil(provider, stream!.datum.endTime + 30_000);
await send(provider, "grantee claims 250 tUSD", await asGrantee.claimStream(stream!), [], granteeAddress);
console.log(`\nGrant ${grantId}: milestone 2 (500 tUSD) is open for evidence.`);

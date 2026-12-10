// Live on the configured network (preprod): a grant whose approver is a DAO
// vote, run end to end on contracts-library's DAO (stake, proposal, vote).
//
//   npx tsx scripts/demo-dao.ts        (or: just demo-dao)
//
//  1. The operator mints a governance token (GOV, a native-script token): 10
//     to a proposer, 45 to each of two voters.
//  2. The operator launches the DAO's Settings (thresholds and short phase
//     lengths for the demo), and each holder opens a stake position.
//  3. The operator funds a grant whose approver is `dao_approval` for this
//     grant, and registers that script's stake credential.
//  4. The grantee submits evidence.
//  5. The proposer proposes "approve" (option 0) or "reject" (option 1). Its
//     stake meets the accept threshold, so the draft moves straight to voting.
//  6. Both voters vote "approve" (90 of 100 GOV; 60 needed). Voting ends; the
//     votes are tallied.
//  7. The grantee closes the proposal. Closing is permissionless, but the
//     winning effect is `dao_approval`, which only runs if the same
//     transaction approves this grant: closing the vote *is* the approval.

import {
  deserializeAddress,
  guard,
  mint,
  type NativeScript,
  output,
  type PartEntry,
  resolveNativeScriptHash,
  resolveScriptHash,
  stringToHex,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  acceptDraftParts,
  createProposalParts,
  createStakePositionParts,
  type DaoSettings,
  daoSettingsToData,
  endProposalParts,
  endVotingStageParts,
  launchParts,
  nftNameFromRef,
  pollEffectScript,
  type ProposalDatum,
  proposalScript,
  proposalScriptAddress,
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  stakeScript,
  type StakePositionDatum,
  stakeScriptAddress,
  tallyParts,
  voteParts,
  voteScript,
} from "@contracts-library/meshjs";

import { daoApprovalScript } from "../src/committee.js";
import { loadDeployment, saveDeployment, waitUntil } from "../src/node.js";
import { chainTime } from "../src/settings.js";
import { ADA, DAY, MIN, fund, grantWhere, keyOf, send, setup, sha256 } from "./demo-kit.js";

const ctx = await setup();
const { provider, operator, contract } = ctx;
const builder = new TxBuilder({ network: contract.network, provider });
const operatorAddress = await operator.getChangeAddress();
const operatorKey = deserializeAddress(operatorAddress).pubKeyHash;
// Three GOV holders: one proposes, two vote. (A position that proposed holds
// a lock for the proposal, and the stake validator refuses a vote from a
// position already locked for it.)
const names = ["proposer", "voter 1", "voter 2"];
const holdings = [10n, 45n, 45n];
const members = [await ctx.role("proposer"), await ctx.role("voter-1"), await ctx.role("voter-2")];
const memberAddresses = await Promise.all(members.map((v) => v.getChangeAddress()));
const memberKeys = memberAddresses.map((a) => deserializeAddress(a).pubKeyHash);
const grantee = await ctx.role("grantee");
const granteeAddress = await grantee.getChangeAddress();

/** Slot-aligned chain time, `plus` ms from now (validity bounds must be slot starts). */
async function slotTime(plus = 0): Promise<number> {
  return builder.timeAt(builder.slotAt((await chainTime(provider)) + plus, "down"));
}
/** The output of `txHash` at `address` (holding `unit`, if given). */
async function outputOf(txHash: string, address: string, unit?: string): Promise<UTxO> {
  for (let i = 0; i < 30; i++) {
    const found = (await provider.fetchUTxOs(txHash)).find(
      (u) => u.output.address === address && (!unit || u.output.amount.some((a) => a.unit === unit)),
    );
    if (found) return found;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`no output of ${txHash} at ${address}`);
}

// 1. Governance token ------------------------------------------------------
const govScript: NativeScript = { type: "sig", keyHash: operatorKey };
const govPolicy = resolveNativeScriptHash(govScript);
const govName = stringToHex("GOV");
const govUnit = govPolicy + govName;
for (const member of members) await fund(ctx, member, 12n * ADA);
await fund(ctx, grantee, 10n * ADA);
const govTx = await send(
  provider,
  "mint 100 GOV: 10 to the proposer, 45 to each voter",
  await builder.build(
    [
      mint.native({ script: govScript, assets: { [govName]: 100n } }),
      guard.pubKey({ keyHash: operatorKey }),
      ...memberAddresses.map((address, i) =>
        output({ address, value: { lovelace: 2n * ADA, [govUnit]: holdings[i]! } }),
      ),
    ],
    { payer: operator },
  ),
  [],
  operatorAddress,
);

// 2. DAO settings and stake positions ---------------------------------------
const { utxos: opUtxos } = await builder.readPayer(operator);
const seed = opUtxos[0]!;
const settingsParams = {
  seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
  proposeAuth: { kind: "key", hash: operatorKey } as const,
  applyAuth: { kind: "key", hash: operatorKey } as const,
  applyDelay: 0,
  settingsTokenName: SETTINGS_TOKEN_NAME,
};
const daoSettingsScript = settingsScript(settingsParams);
const daoSettingsPolicy = resolveScriptHash(daoSettingsScript.code, daoSettingsScript.version);
const daoParams = {
  stakeTokenPolicy: govPolicy,
  stakeTokenName: govName,
  settingsPolicy: daoSettingsPolicy,
  settingsTokenName: SETTINGS_TOKEN_NAME,
};
const stake = stakeScript(daoParams);
const proposal = proposalScript(daoParams);
const vote = voteScript(daoParams);
const hash = (s: { code: string; version: never } | { code: string; version: string }) =>
  resolveScriptHash(s.code, s.version as never);
const proposalPolicy = hash(proposal);
const daoSettings: DaoSettings = {
  thresholds: { create: 10n, cosign: 10n, accept: 10n, vote: 1n, execute: 60n },
  timings: { draftLength: 3 * MIN, votingLength: 5 * MIN, tallyLength: 6 * MIN },
  stakeValidator: hash(stake),
  proposalValidator: proposalPolicy,
  voteValidator: hash(vote),
};
const settingsAddress = settingsScriptAddress(daoSettingsScript, 0);
const settingsTx = await send(
  provider,
  "launch DAO settings",
  await builder.build(
    [
      launchParts({
        script: daoSettingsScript,
        seedUtxo: toMeshUtxo(seed),
        datum: { current: daoSettingsToData(daoSettings), next: null, nextApply: null },
        applyAuth: settingsParams.applyAuth,
        networkId: 0,
        minUtxoLovelace: 3n * ADA,
      }),
    ],
    { payer: operator },
  ),
  [],
  operatorAddress,
);
const settingsUtxo = await outputOf(settingsTx, settingsAddress, daoSettingsPolicy + SETTINGS_TOKEN_NAME);

const positions: { utxo: UTxO; datum: StakePositionDatum }[] = [];
for (const [i, member] of members.entries()) {
  const owner = { kind: "key", hash: memberKeys[i]! } as const;
  const govUtxo = await outputOf(govTx, memberAddresses[i]!, govUnit);
  const datum: StakePositionDatum = { owner, delegatee: null, locks: [] };
  const tx = await send(
    provider,
    `${names[i]} stakes ${holdings[i]} GOV`,
    await new TxBuilder({ network: contract.network, provider }).build(
      createStakePositionParts({
        script: stake,
        seedUtxo: govUtxo,
        owner: { keyHash: owner.hash },
        datum,
        stakedTokens: [{ unit: govUnit, quantity: String(holdings[i]) }],
        networkId: 0,
      }),
      { payer: member },
    ),
    [],
    memberAddresses[i],
  );
  positions.push({ utxo: await outputOf(tx, stakeScriptAddress(stake, 0)), datum });
}

// 3. The grant, approved by this DAO ----------------------------------------
let now = await chainTime(provider);
const dao = (grantId: string) => daoApprovalScript(proposalPolicy, contract.policyId, grantId);
const { built, grantId } = await contract.createGrant({
  grantee: await keyOf(grantee),
  approver: (id) => ({ kind: "script", hash: hash(dao(id)) }),
  milestones: [
    { amount: 20n * ADA, deadline: now + 10 * MIN, termsHash: sha256("DAO demo: public beta") },
    { amount: 30n * ADA, deadline: now + 7 * DAY, termsHash: sha256("DAO demo: v1 release") },
  ],
  vestingDuration: 3 * MIN,
  claimWindow: 30 * DAY,
  reviewPeriod: 60 * MIN,
});
await send(provider, "create grant (DAO approver)", built, [], operatorAddress);
const daoScript = dao(grantId);
const daoHash = hash(daoScript);
console.log(`dao_approval for this grant: ${daoHash}`);
await send(
  provider,
  "register dao_approval (withdraw-0)",
  await builder.build([registerWithdrawalScript(daoScript)], { payer: operator }),
  [],
  operatorAddress,
);

// 4. Evidence ----------------------------------------------------------------
let grant = await grantWhere(contract, grantId, () => true);
const asGrantee = ctx.contractFor(grantee);
const cid = stringToHex("bafybeicr6gwgmi7v5qrcx3s27ve4ccjqlzyqdkt3i3tkhjqcaav7ahwchu");
await send(provider, "grantee submits evidence", await asGrantee.submitEvidence(grant, cid), [], granteeAddress);
grant = await grantWhere(contract, grantId, (g) => g.datum.evidence !== null);

// 5. Proposal: option 0 approves the milestone, option 1 rejects ------------
const reject = hash(pollEffectScript({ proposalPolicy }));
const proposer = positions[0]!;
const proposalId = nftNameFromRef(proposer.utxo.input);
const validFrom = await slotTime();
const validUntil = await slotTime(2 * MIN);
const proposerDatum: StakePositionDatum = {
  ...proposer.datum,
  locks: [{ proposalId, unlockTime: validUntil + daoSettings.timings.draftLength, stake: holdings[0]! }],
};
let proposalDatum: ProposalDatum = {
  thresholds: daoSettings.thresholds,
  timingConfig: daoSettings.timings,
  startTime: validUntil,
  status: { kind: "Draft", cosigningStake: holdings[0]! },
  results: [daoHash, reject],
};
const proposalAddress = proposalScriptAddress(proposal, 0);
const proposalUnit = proposalPolicy + proposalId;
const createTx = await send(
  provider,
  "proposer proposes: approve milestone 1",
  await new TxBuilder({ network: contract.network, provider }).build(
    createProposalParts({
      proposalScript: proposal,
      stakeScript: stake,
      stakeUtxo: proposer.utxo,
      stakeDatum: proposerDatum,
      settingsUtxo,
      proposalDatum,
      validFrom,
      validUntil,
      networkId: 0,
    }),
    { payer: members[0]! },
  ),
  [],
  memberAddresses[0],
);
let proposalUtxo = await outputOf(createTx, proposalAddress, proposalUnit);
positions[0] = { utxo: await outputOf(createTx, stakeScriptAddress(stake, 0)), datum: proposerDatum };

const accepted: ProposalDatum = { ...proposalDatum, status: { kind: "Voting" } };
const acceptTx = await send(
  provider,
  "accept draft (proposer's stake)",
  await builder.build(
    acceptDraftParts({ script: proposal, proposalUtxo, datum: proposalDatum, continuationDatum: accepted }),
    { payer: operator },
  ),
  [],
  operatorAddress,
);
proposalDatum = accepted;
proposalUtxo = await outputOf(acceptTx, proposalAddress, proposalUnit);

// 6. Votes, end of voting, tally --------------------------------------------
const votingEnd =
  proposalDatum.startTime + proposalDatum.timingConfig.draftLength + proposalDatum.timingConfig.votingLength;
const tallyEnd = votingEnd + proposalDatum.timingConfig.tallyLength;
const voteUtxos: { voteUtxo: UTxO; ownerAddress: string }[] = [];
for (const i of [1, 2]) {
  const position = positions[i]!;
  const staked = holdings[i]!;
  const from = await slotTime();
  const datum: StakePositionDatum = {
    ...position.datum,
    locks: [
      ...position.datum.locks.filter((l) => l.unlockTime > from),
      { proposalId, unlockTime: votingEnd, stake: staked },
    ],
  };
  const tx = await send(
    provider,
    `${names[i]} votes approve (${staked} GOV)`,
    await new TxBuilder({ network: contract.network, provider }).build(
      voteParts({
        voteScript: vote,
        stakeScript: stake,
        stakeUtxo: position.utxo,
        stakeDatum: datum,
        proposalUtxo,
        proposalDatum,
        settingsUtxo,
        voteDatum: { stakeOwner: datum.owner, proposal: proposalId, votedOption: 0, stake: staked },
        validFrom: from,
        networkId: 0,
      }),
      { payer: members[i]! },
    ),
    [],
    memberAddresses[i],
  );
  const voteAddress = (await provider.fetchUTxOs(tx)).find((u) =>
    u.output.amount.some((a) => a.unit.startsWith(hash(vote))),
  )!;
  voteUtxos.push({ voteUtxo: voteAddress, ownerAddress: memberAddresses[i]! });
}

console.log(`waiting for voting to end (${new Date(votingEnd).toISOString()})`);
await waitUntil(provider, votingEnd + 20_000);
const tallying: ProposalDatum = { ...proposalDatum, status: { kind: "Tally", votes: [0n, 0n] } };
const endVotingTx = await send(
  provider,
  "end voting stage",
  await builder.build(
    endVotingStageParts({
      script: proposal,
      proposalUtxo,
      datum: proposalDatum,
      continuationDatum: tallying,
      validFrom: await slotTime(),
    }),
    { payer: operator },
  ),
  [],
  operatorAddress,
);
proposalDatum = tallying;
proposalUtxo = await outputOf(endVotingTx, proposalAddress, proposalUnit);

const tallied: ProposalDatum = { ...proposalDatum, status: { kind: "Tally", votes: [90n, 0n] } };
const tallyTx = await send(
  provider,
  "tally votes: 90 approve, 0 reject",
  await builder.build(
    tallyParts({
      script: proposal,
      proposalUtxo,
      settingsUtxo,
      datum: proposalDatum,
      continuationDatum: tallied,
      voteScript: vote,
      votes: voteUtxos,
    }),
    { payer: operator },
  ),
  [],
  operatorAddress,
);
proposalDatum = tallied;
proposalUtxo = await outputOf(tallyTx, proposalAddress, proposalUnit);

// 7. Closing the proposal approves the milestone ---------------------------
console.log(`waiting for the tally phase to end (${new Date(tallyEnd).toISOString()})`);
await waitUntil(provider, tallyEnd + 20_000);
now = await slotTime();
const close = endProposalParts({
  script: proposal,
  proposalUtxo,
  datum: proposalDatum,
  validFrom: now,
  winnerEffect: { script: daoScript },
});
// Keep the proposal spend and burn; the grant's own approval adds the winner's
// withdraw-0 (dao_approval) and the validity range.
const closeParts = [close[0]] as PartEntry[];
await send(
  provider,
  "grantee closes the vote = approval",
  await asGrantee.approveMilestone(grant, {
    authorizer: { scriptCbor: daoScript.code, version: daoScript.version },
    parts: closeParts,
    now,
  }),
  [],
  granteeAddress,
);
await grantWhere(contract, grantId, (g) => g.datum.approved === 1);

const deployment = loadDeployment() ?? ctx.deployment;
saveDeployment({
  ...deployment,
  dao: {
    governanceToken: govUnit,
    settingsPolicy: daoSettingsPolicy,
    stakeValidator: daoSettings.stakeValidator,
    proposalValidator: proposalPolicy,
    voteValidator: daoSettings.voteValidator,
    demoGrant: grantId,
    demoApprover: daoHash,
  },
});
console.log(`\nGrant ${grantId}: milestone 1 approved by DAO vote; 20 ada is streaming to the grantee.`);

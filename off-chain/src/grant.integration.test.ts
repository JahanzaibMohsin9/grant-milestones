import { inspect } from "node:util";
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  deserializeAddress,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./chain.js";
import { committeeAuthorization, launchCommittee } from "./committee.js";
import { GrantContract, type GrantState } from "./contract.js";
import type { Milestone } from "./data.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime, launchSettings, ProtocolSettings } from "./settings.js";

// End-to-end test against a real local devnet (Yaci DevKit): every grant
// transaction is built, its scripts are evaluated, and it is submitted to a
// running node. Two grants:
//
//   1. a key approver, ada: create (fee paid) → submit evidence → approve →
//      the grantee claims the vested stream → submit → approve the last
//      milestone (the grant ends, its thread token is burned);
//   2. a 2-of-3 committee approver: create → submit → the committee approves
//      milestone 1 → milestone 2 expires → an unrelated wallet claws it back
//      to the refund address (clawback is permissionless, and the refund is
//      tagged with the grant id).
//
// Gated like the scaffold's test: it runs only when a devnet is up
// (INDEXER_URL, set by `just -f devnet/Justfile dev` or the devnet's
// ephemeral `just test`) and the blueprint has been built; otherwise it skips.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Milestone grants on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component first.");
    });
  });
}

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

function newWallet(provider: YaciProvider): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
}

async function keyHashOf(wallet: MeshWallet): Promise<string> {
  return deserializeAddress(await wallet.getChangeAddress()).pubKeyHash;
}

async function lovelaceAt(provider: YaciProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce(
    (acc, u) => acc + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );
}

const terms = (n: number) => n.toString(16).padStart(2, "0").repeat(32);

(canRun ? describe : describe.skip)("Milestone grants on a Yaci devnet", () => {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  let network: NetworkInput;
  // The funder runs the protocol (Settings) and funds the grants.
  const funder = newWallet(provider);
  const grantee = newWallet(provider);
  const approver = newWallet(provider);
  const members = [newWallet(provider), newWallet(provider), newWallet(provider)];
  let settings: ProtocolSettings;
  const contractFor = (wallet: MeshWallet) =>
    // A fresh devnet converts slots to times only ~5 min ahead (its safe zone).
    new GrantContract({ provider, network, wallet, settings: settings.ref, ttl: 240_000 });

  /** Sign with the payer (and any extra signers), submit, wait for inclusion. */
  async function send(built: BuiltTx, signers: MeshWallet[] = []): Promise<string> {
    if (signers.length > 0) await built.sign({ signers });
    else await built.sign();
    try {
      await built.submit();
    } catch (err) {
      // Show the ledger's reason, which the error's message leaves out.
      const e = err as { details?: unknown; cause?: unknown };
      console.error("submit refused:", inspect(e.cause ?? e.details, { depth: 8 }));
      throw err;
    }
    await waitForTx(provider, built.txHash);
    return built.txHash;
  }

  async function grantOf(contract: GrantContract, grantId: string): Promise<GrantState> {
    return poll(
      () => contract.getGrant(grantId),
      (g) => g !== undefined,
    ) as Promise<GrantState>;
  }

  beforeAll(async () => {
    for (const w of [funder, grantee, approver, ...members]) await w.init();
    for (const w of [funder, grantee, approver]) {
      const address = await w.getChangeAddress();
      await provider.addressTopup(address, "10"); // collateral
      await provider.addressTopup(address, "10000");
      await poll(
        () => provider.fetchAddressUTxOs(address),
        (u) => u.length >= 2,
      );
    }
    network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
      provider,
    );
    // Launch the protocol Settings: not paused, 1% fee to the funder.
    const launch = await launchSettings({
      provider,
      wallet: funder,
      network,
      config: { feeBps: 100, feeAddress: await funder.getChangeAddress() },
    });
    await send(launch.built);
    settings = new ProtocolSettings({ provider, wallet: funder, network, deployment: launch.deployment });
    const state = await settings.read();
    expect(state.config.feeBps).toBe(100);
    expect(state.config.paused).toBe(false);
  }, 300_000);

  it("streams each approved milestone to the grantee and ends the grant", async () => {
    const now = await chainTime(provider);
    const milestones: Milestone[] = [
      { amount: 10n * ADA, deadline: now + 600_000, termsHash: terms(1) },
      { amount: 20n * ADA, deadline: now + 1_200_000, termsHash: terms(2) },
    ];
    const feeAddress = (await settings.read()).config.feeAddress;
    const funderContract = contractFor(funder);

    // Create: thread token minted, 30 ada (+ deposit) locked, 1% fee paid.
    const { built, grantId } = await funderContract.createGrant({
      grantee: { kind: "key", hash: await keyHashOf(grantee) },
      approver: { kind: "key", hash: await keyHashOf(approver) },
      milestones,
      vestingDuration: 20_000,
      claimWindow: 600_000,
      reviewPeriod: 60_000,
    });
    expect(built.outputs.find((o) => o.label === "fee")?.address).toBe(feeAddress);
    await send(built);
    let grant = await grantOf(funderContract, grantId);
    expect(grant.datum.approved).toBe(0);
    expect(grant.datum.evidence).toBeNull();

    // Approve needs evidence first.
    const approverContract = contractFor(approver);
    await expect(approverContract.approveMilestone(grant)).rejects.toThrow(/No evidence/);

    // Submit: the grantee attaches an IPFS CID.
    const granteeContract = contractFor(grantee);
    const cid = Buffer.from("bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi").toString("hex");
    await send(await granteeContract.submitEvidence(grant, cid));
    grant = await poll(
      () => grantOf(funderContract, grantId),
      (g) => g.datum.evidence === cid,
    );

    // Approve milestone 1: a library vesting stream for the grantee.
    await send(await approverContract.approveMilestone(grant));
    grant = await poll(
      () => grantOf(funderContract, grantId),
      (g) => g.datum.approved === 1,
    );
    expect(grant.datum.milestones).toHaveLength(1);
    expect(grant.datum.evidence).toBeNull();
    const granteeCred = { kind: "key", hash: await keyHashOf(grantee) } as const;
    const [stream] = await poll(
      () => granteeContract.listStreams(granteeCred),
      (s) => s.length === 1,
    );
    expect(stream!.datum.vesting[0]!.total).toBe(10n * ADA);

    // Claim once the stream has fully vested.
    await waitUntil(provider, stream!.datum.endTime + 1000);
    const before = await lovelaceAt(provider, await grantee.getChangeAddress());
    await send(await granteeContract.claimStream(stream!));
    const after = await lovelaceAt(provider, await grantee.getChangeAddress());
    expect(after - before).toBeGreaterThan(9n * ADA); // 10 ada less the fee

    // Last milestone: submit, approve; the grant ends.
    await send(await granteeContract.submitEvidence(grant, cid));
    grant = await poll(
      () => grantOf(funderContract, grantId),
      (g) => g.datum.evidence === cid,
    );
    await send(await approverContract.approveMilestone(grant));
    await poll(
      () => funderContract.getGrant(grantId),
      (g) => g === undefined,
    );
    const streams = await granteeContract.listStreams(granteeCred);
    expect(streams.map((s) => s.datum.vesting[0]!.total)).toEqual([20n * ADA]);
  }, 600_000);

  it("lets a 2-of-3 committee approve, then claw back an expired milestone", async () => {
    const memberKeys = await Promise.all(members.map(keyHashOf));
    const launched = await launchCommittee({
      provider,
      wallet: funder,
      network,
      members: memberKeys,
      threshold: 2,
    });
    await send(launched.built);

    const now = await chainTime(provider);
    const milestones: Milestone[] = [
      { amount: 15n * ADA, deadline: now + 150_000, termsHash: terms(1) },
      { amount: 25n * ADA, deadline: now + 210_000, termsHash: terms(2) },
    ];

    const funderContract = contractFor(funder);
    const refundAddress = await funder.getChangeAddress();
    const { built, grantId } = await funderContract.createGrant({
      grantee: { kind: "key", hash: await keyHashOf(grantee) },
      approver: launched.approver,
      refundAddress,
      milestones,
      vestingDuration: 60_000,
      claimWindow: 600_000,
      reviewPeriod: 0,
    });
    await send(built);
    let grant = await grantOf(funderContract, grantId);
    expect(grant.datum.approver).toEqual(launched.approver);

    await send(await contractFor(grantee).submitEvidence(grant, "aa".repeat(32)));
    grant = await poll(
      () => grantOf(funderContract, grantId),
      (g) => g.datum.evidence !== null,
    );

    // One member alone is not enough: the committee script refuses it.
    const networkId = 0;
    const one = await committeeAuthorization(provider, launched.deployment, networkId, [memberKeys[0]!]);
    await expect(funderContract.approveMilestone(grant, one)).rejects.toThrow();

    // Two members sign: approved, by the committee's withdraw-0.
    const two = await committeeAuthorization(provider, launched.deployment, networkId, [
      memberKeys[0]!,
      memberKeys[2]!,
    ]);
    await send(await funderContract.approveMilestone(grant, two), [funder, members[0]!, members[2]!]);
    grant = await poll(
      () => grantOf(funderContract, grantId),
      (g) => g.datum.approved === 1,
    );

    // Milestone 2 gets no evidence. Once its deadline passes, anyone may
    // return what is left: here a wallet with no role in this grant, paying
    // the fee, with no committee signature at all.
    const bystander = contractFor(approver);
    await expect(bystander.clawback(grant)).rejects.toThrow(/Not expired/);
    await waitUntil(provider, grant.datum.milestones[0]!.deadline + 2000);
    const before = await lovelaceAt(provider, refundAddress);
    const refundTx = await send(await bystander.clawback(grant));
    await poll(
      () => funderContract.getGrant(grantId),
      (g) => g === undefined,
    );
    const after = await lovelaceAt(provider, refundAddress);
    // The whole refund (25 ada + the 2-ada deposit) arrives: the bystander paid the fee.
    expect(after - before).toBe(27n * ADA);
    const refund = (await provider.fetchUTxOs(refundTx)).find((u) => u.output.address === refundAddress);
    expect(refund?.output.plutusData).toBeDefined();
  }, 600_000);
});

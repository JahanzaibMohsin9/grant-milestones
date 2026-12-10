import { createHash } from "node:crypto";

import { deserializeAddress, networkConfig, stringToHex } from "@meshsdk/core";
import type { Credential } from "@contracts-library/meshjs";

import { getBundledValidators, hasBundledBlueprint } from "./chain.js";
import { committeeCredential, launchCommittee } from "./committee.js";
import { grantTotal, type Milestone } from "./data.js";
import {
  createGrantContractFromEnv,
  createWalletFromEnv,
  deploymentFile,
  type GrantEnv,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { launchSettings } from "./settings.js";

// Command line for the grant protocol. It submits real transactions when the
// blueprint is bundled and the environment is set, and prints guidance
// otherwise. Run through `just` (see ../Justfile) or `npx tsx src/cli.ts`.
//
//   status                                     blueprint, env, settings, grants
//   settings-init [feeBps] [applyDelayMs]      launch the protocol Settings
//   pause | unpause                            propose + apply the pause flag
//   set-fee <bps> [feeAddress]                 propose + apply the fee
//   committee-init <name> <threshold> <keyHash...>
//   create <grantee> <approver> <ada,ada,...> [daysBetweenDeadlines]
//   grants                                     list open grants
//   submit <grantId> <evidence>                grantee: attach evidence
//   approve <grantId>                          approver: release a tranche
//   clawback <grantId>                         approver: refund an expired grant
//   streams [grantee]                          list tranche streams
//   claim <txHash#index>                       grantee: claim a stream

const DAY = 86_400_000;
const ADA = 1_000_000n;

function requireEnv(): GrantEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }
  return env.env;
}

function requireDeployment() {
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(`No deployment (${deploymentFile()} missing). Launch one first: just settings-init`);
  }
  return deployment;
}

async function connect() {
  const env = requireEnv();
  const deployment = requireDeployment();
  const parts = await createGrantContractFromEnv({ env, deployment: deployment.settings });
  return { ...parts, env, deployment };
}

/** Sign with the wallet, submit, wait until the wallet sees it. */
async function send(
  built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string },
  provider: Parameters<typeof waitForTx>[0],
  address: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

/** A bech32 address's payment key, or `committee:<name>` from the deployment. */
function credentialOf(arg: string, networkId: number): Credential {
  if (arg.startsWith("committee:")) {
    const name = arg.slice("committee:".length);
    const committee = requireDeployment().committees?.[name];
    if (!committee) throw new Error(`No committee "${name}" in ${deploymentFile()}`);
    return committeeCredential(committee, networkId);
  }
  if (/^[0-9a-f]{56}$/.test(arg)) return { kind: "key", hash: arg };
  const { pubKeyHash, scriptHash } = deserializeAddress(arg);
  if (pubKeyHash) return { kind: "key", hash: pubKeyHash };
  if (scriptHash) return { kind: "script", hash: scriptHash };
  throw new Error(`Cannot read a credential from ${arg}`);
}

/** Evidence as hex: kept if it is hex already, else the UTF-8 bytes (e.g. an IPFS CID). */
function evidenceHex(arg: string): string {
  return /^([0-9a-f]{2})+$/.test(arg) ? arg : stringToHex(arg);
}

function describe(datum: Awaited<ReturnType<typeof listGrantsFor>>[number]["datum"]): string {
  const next = datum.milestones[0];
  const left = grantTotal(datum.milestones);
  const unit = datum.asset.policyId === "" ? "lovelace" : `${datum.asset.policyId}.${datum.asset.assetName}`;
  return [
    `  approved ${datum.approved}, ${datum.milestones.length} left (${left} ${unit})`,
    next ? `  next: ${next.amount} due ${new Date(next.deadline).toISOString()}` : "",
    `  evidence: ${datum.evidence ?? "none yet"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function listGrantsFor(contract: Awaited<ReturnType<typeof connect>>["contract"]) {
  return contract.listGrants();
}

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build the on-chain component first: just build");
    return;
  }
  const { grant, committee, dao } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  grant (mint + spend): ${grant.length / 2} bytes`);
  console.log(`  committee_approval:   ${committee.length / 2} bytes`);
  console.log(`  dao_approval:         ${dao.length / 2} bytes`);

  const env = loadEnv();
  if (!env.ok) {
    console.log("\nTo submit transactions, set (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }
  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("\nEnvironment ready. No deployment yet; launch one with: just settings-init");
    return;
  }
  const { contract, settings } = await createGrantContractFromEnv({
    env: env.env,
    deployment: deployment.settings,
  });
  console.log(`\nNetwork: ${env.env.network}${env.env.provider.kind === "yaci" ? " (local devnet)" : ""}`);
  console.log(`Grant policy id / script hash: ${contract.policyId}`);
  console.log(`Grant address:                 ${contract.address}`);
  console.log(`Settings policy id:            ${settings.ref.policyId}`);
  console.log(`Settings address:              ${settings.ref.address}`);
  console.log(`Vesting (stream) address:      ${contract.streamAddress}`);
  try {
    const state = await settings.read();
    const c = state.config;
    console.log(`Settings: paused=${c.paused} fee=${c.feeBps} bps -> ${c.feeAddress}`);
    if (state.pending) {
      console.log(`  pending change, apply after ${new Date(state.pending.applyAfter).toISOString()}`);
    }
    for (const g of await contract.listGrants()) {
      console.log(`Grant ${g.grantId}\n${describe(g.datum)}`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
}

async function settingsInit(feeBps: number, applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }
  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
    config: { feeBps, feeAddress: address },
  });
  const txHash = await send(built, provider, address);
  saveDeployment({ settings: deployment });
  console.log(`Settings launched: not paused, fee ${feeBps} bps to your address.`);
  console.log(`  tx: ${txHash}`);
  console.log(`  saved to ${deploymentFile()}`);
}

async function changeSettings(change: { paused?: boolean; feeBps?: number; feeAddress?: string }) {
  const { settings, provider, wallet } = await connect();
  const address = await wallet.getChangeAddress();
  const proposal = await settings.propose(change);
  const proposeTx = await send(proposal.built, provider, address);
  console.log(`Proposed ${JSON.stringify(change)}.\n  tx: ${proposeTx}`);
  console.log(`Waiting until ${new Date(proposal.applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, proposal.applyAfter);
  const applyTx = await send(await settings.apply(), provider, address);
  console.log(`Applied.\n  tx: ${applyTx}`);
}

async function committeeInit(name: string, threshold: number, members: string[]): Promise<void> {
  const env = requireEnv();
  const deployment = requireDeployment();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  const network = await resolveNetwork(env, provider);
  const launched = await launchCommittee({
    provider,
    wallet,
    network,
    members: members.map((m) => credentialOf(m, networkConfig(network).networkId).hash),
    threshold,
  });
  const txHash = await send(launched.built, provider, address);
  saveDeployment({
    ...deployment,
    committees: { ...deployment.committees, [name]: launched.deployment },
  });
  console.log(`Committee "${name}" launched (${threshold}-of-${members.length}).`);
  console.log(`  approver script hash: ${launched.approver.hash}`);
  console.log(`  tx: ${txHash}`);
  console.log(`Use it as an approver with: committee:${name}`);
}

async function create(grantee: string, approver: string, amounts: string, days: number) {
  const { contract, wallet, provider, env } = await connect();
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }
  const now = Date.now();
  const milestones: Milestone[] = amounts.split(",").map((ada, i) => ({
    amount: BigInt(Math.round(Number(ada) * 1_000_000)),
    deadline: now + (i + 1) * days * DAY,
    termsHash: createHash("sha256").update(`Milestone ${i + 1}`).digest("hex"),
  }));
  const { built, grantId } = await contract.createGrant({
    grantee: credentialOf(grantee, env.networkId),
    approver: credentialOf(approver, env.networkId),
    milestones,
    vestingDuration: 30 * DAY,
    claimWindow: 90 * DAY,
    reviewPeriod: 7 * DAY,
  });
  const txHash = await send(built, provider, address);
  console.log(`Grant ${grantId} created: ${grantTotal(milestones) / ADA} ada over ${milestones.length} milestones.`);
  console.log(`  tx: ${txHash}`);
}

async function withGrant(grantId: string) {
  const ctx = await connect();
  const grant = await ctx.contract.getGrant(grantId);
  if (!grant) throw new Error(`No open grant ${grantId}`);
  return { ...ctx, grant, address: await ctx.wallet.getChangeAddress() };
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return printStatus();
    case "settings-init":
      return settingsInit(Number(args[0] ?? "0"), Number(args[1] ?? "0"));
    case "pause":
      return changeSettings({ paused: true });
    case "unpause":
      return changeSettings({ paused: false });
    case "set-fee":
      if (!args[0]) throw new Error("usage: set-fee <bps> [feeAddress]");
      return changeSettings({ feeBps: Number(args[0]), ...(args[1] ? { feeAddress: args[1] } : {}) });
    case "committee-init":
      if (args.length < 3) throw new Error("usage: committee-init <name> <threshold> <keyHash|address>...");
      return committeeInit(args[0]!, Number(args[1]), args.slice(2));
    case "create":
      if (args.length < 3) {
        throw new Error("usage: create <grantee> <approver|committee:name> <ada,ada,...> [daysBetweenDeadlines]");
      }
      return create(args[0]!, args[1]!, args[2]!, Number(args[3] ?? "30"));
    case "grants": {
      const { contract } = await connect();
      for (const g of await contract.listGrants()) console.log(`Grant ${g.grantId}\n${describe(g.datum)}`);
      return;
    }
    case "submit": {
      if (args.length < 2) throw new Error("usage: submit <grantId> <evidence>");
      const { contract, grant, provider, address } = await withGrant(args[0]!);
      const txHash = await send(await contract.submitEvidence(grant, evidenceHex(args[1]!)), provider, address);
      console.log(`Evidence submitted.\n  tx: ${txHash}`);
      return;
    }
    case "approve": {
      if (args.length < 1) throw new Error("usage: approve <grantId>");
      const { contract, grant, provider, address } = await withGrant(args[0]!);
      const txHash = await send(await contract.approveMilestone(grant), provider, address);
      console.log(`Milestone ${grant.datum.approved + 1} approved; its tranche is streaming.\n  tx: ${txHash}`);
      return;
    }
    case "clawback": {
      if (args.length < 1) throw new Error("usage: clawback <grantId>");
      const { contract, grant, provider, address } = await withGrant(args[0]!);
      const txHash = await send(await contract.clawback(grant), provider, address);
      console.log(`Grant clawed back to ${grant.datum.refundAddress}.\n  tx: ${txHash}`);
      return;
    }
    case "streams": {
      const { contract, env } = await connect();
      const who = args[0] ? credentialOf(args[0], env.networkId) : undefined;
      for (const s of await contract.listStreams(who)) {
        const [a] = s.datum.vesting;
        console.log(
          `${s.utxo.input.txHash}#${s.utxo.input.outputIndex}: ${a?.total} ` +
            `${new Date(s.datum.startTime).toISOString()} -> ${new Date(s.datum.endTime).toISOString()}`,
        );
      }
      return;
    }
    case "claim": {
      const [txHash, ix] = (args[0] ?? "").split("#");
      if (!txHash || ix === undefined) throw new Error("usage: claim <txHash#index>");
      const { contract, provider, wallet } = await connect();
      const stream = (await contract.listStreams()).find(
        (s) => s.utxo.input.txHash === txHash && s.utxo.input.outputIndex === Number(ix),
      );
      if (!stream) throw new Error(`No stream at ${args[0]}`);
      const claimTx = await send(await contract.claimStream(stream), provider, await wallet.getChangeAddress());
      console.log(`Claimed the vested part.\n  tx: ${claimTx}`);
      return;
    }
    default:
      throw new Error(`Unknown command "${command}". See the header of src/cli.ts.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

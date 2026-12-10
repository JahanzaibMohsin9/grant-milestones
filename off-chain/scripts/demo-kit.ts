// Shared helpers for the live preprod demos (scripts/demo-*.ts).
//
// The operator wallet (MNEMONIC in .env.local) runs the protocol and funds
// grants. The other roles (grantee, committee members, DAO voters) get their
// own throwaway wallets, generated once and kept in `.demo-wallets.json`
// (gitignored), so every demo transaction is signed by the party the spec
// says must sign it.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { type BuiltTx, deserializeAddress, MeshWallet, output, TxBuilder } from "@meshsdk/core";

import { GrantContract, type GrantState } from "../src/contract.js";
import {
  type ChainProvider,
  createGrantContractFromEnv,
  loadDeployment,
  loadEnv,
  waitForTx,
} from "../src/node.js";

export const ADA = 1_000_000n;
export const MIN = 60_000;
export const DAY = 24 * 60 * MIN;
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const WALLETS_FILE = ".demo-wallets.json";

export async function setup() {
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing: ${env.missing.join(", ")}`);
  const deployment = loadDeployment();
  if (!deployment) throw new Error("No deployment: run `just settings-init` first");
  const { contract, settings, wallet: operator, provider } = await createGrantContractFromEnv({
    env: env.env,
    deployment: deployment.settings,
  });
  const network = env.env.network;
  const networkId = env.env.networkId;

  const stored: Record<string, string[]> = existsSync(WALLETS_FILE)
    ? JSON.parse(readFileSync(WALLETS_FILE, "utf-8"))
    : {};
  /** A named demo wallet: created on first use and remembered. */
  async function role(name: string): Promise<MeshWallet> {
    if (!stored[name]) {
      const brewed = MeshWallet.brew();
      stored[name] = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      writeFileSync(WALLETS_FILE, JSON.stringify(stored, null, 2));
    }
    const w = new MeshWallet({
      networkId,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: stored[name]! },
    });
    await w.init();
    return w;
  }

  const contractFor = (wallet: MeshWallet) =>
    new GrantContract({ provider, network: contract.network, wallet, settings: settings.ref });

  return { env: env.env, deployment, contract, settings, operator, provider, network, networkId, role, contractFor };
}

export const keyOf = async (w: MeshWallet) =>
  ({ kind: "key", hash: deserializeAddress(await w.getChangeAddress()).pubKeyHash }) as const;

export async function lovelaceOf(provider: ChainProvider, address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce(
    (a, u) => a + BigInt(u.output.amount.find((x) => x.unit === "lovelace")?.quantity ?? "0"),
    0n,
  );
}

/** Sign with the payer and any extra signers, submit, wait for inclusion. */
export async function send(
  provider: ChainProvider,
  label: string,
  built: BuiltTx,
  signers: MeshWallet[] = [],
  watch?: string,
): Promise<string> {
  if (signers.length > 0) await built.sign({ signers });
  else await built.sign();
  await built.submit();
  console.log(`${label.padEnd(36)} ${built.txHash}`);
  await waitForTx(provider, built.txHash, watch);
  return built.txHash;
}

/** Top a wallet up to `min` ada from the operator. */
export async function fund(
  ctx: Awaited<ReturnType<typeof setup>>,
  wallet: MeshWallet,
  min: bigint,
): Promise<void> {
  const address = await wallet.getChangeAddress();
  const have = await lovelaceOf(ctx.provider, address);
  if (have >= min) return;
  const builder = new TxBuilder({ network: ctx.contract.network, provider: ctx.provider });
  const built = await builder.build([output({ address, value: { lovelace: min - have + 2n * ADA } })], {
    payer: ctx.operator,
  });
  await send(ctx.provider, "fund demo wallet", built, [], address);
}

export async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 90): Promise<T> {
  for (let i = 0; i < tries; i++) {
    try {
      const v = await fn();
      if (ok(v)) return v;
    } catch {
      // indexer lag or rate limit: retry
    }
    await wait(4000);
  }
  throw new Error("state did not update in time");
}

export const grantWhere = async (
  contract: GrantContract,
  id: string,
  ok: (g: GrantState) => boolean,
): Promise<GrantState> =>
  (await until(() => contract.getGrant(id), (g) => g !== undefined && ok(g))) as GrantState;

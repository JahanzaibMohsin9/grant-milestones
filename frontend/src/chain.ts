import { BlockfrostProvider, BrowserWallet, deserializeAddress } from "@meshsdk/core";
import {
  type CommitteeDeployment,
  GrantContract,
  hasBundledBlueprint,
  ProtocolSettings,
  retryingProvider,
  type SettingsDeployment,
  settingsRefFor,
} from "grant-milestones-off-chain";

// Browser wiring: a Blockfrost-compatible provider from the .env key, the
// deployment recorded by the off-chain CLI, and a CIP-30 wallet.

export type Network = "preview" | "preprod" | "mainnet";

export const NETWORK = (import.meta.env.VITE_CARDANO_NETWORK ?? "preprod") as Network;
export const NETWORK_ID = NETWORK === "mainnet" ? 1 : 0;

/** What the off-chain CLI and demos record per network. */
export type DeploymentFile = {
  settings: SettingsDeployment;
  committees?: Record<string, CommitteeDeployment>;
  /** Tokens grants may be paid in, by symbol (e.g. the preprod test stablecoin). */
  assets?: Record<string, { policyId: string; assetName: string; decimals: number }>;
  dao?: {
    governanceToken: string;
    settingsPolicy: string;
    stakeValidator: string;
    proposalValidator: string;
    voteValidator: string;
    demoGrant?: string;
    demoApprover?: string;
  };
};

// Every deployment the CLI recorded; the one for this network is used.
const deployments = import.meta.glob<DeploymentFile>("../../off-chain/deployments/*.json", {
  eager: true,
  import: "default",
});

export function deploymentFile(): DeploymentFile | null {
  const entry = Object.entries(deployments).find(([path]) => path.endsWith(`/${NETWORK}.json`));
  return entry ? entry[1] : null;
}

export function deployment(): SettingsDeployment | null {
  return deploymentFile()?.settings ?? null;
}

export type Setup =
  | { ok: true; provider: BlockfrostProvider; deployment: SettingsDeployment }
  | { ok: false; problem: string };

export function setup(): Setup {
  if (!hasBundledBlueprint()) {
    return { ok: false, problem: "No blueprint bundled. Run `just build` at the project root." };
  }
  const demeter = (import.meta.env.VITE_DEMETER_API_KEY ?? "").trim();
  const blockfrost = (import.meta.env.VITE_BLOCKFROST_PROJECT_ID ?? "").trim();
  const url = (import.meta.env.VITE_BLOCKFROST_URL ?? "").trim().replace(/\/+$/, "");
  let provider: BlockfrostProvider;
  if (url) {
    // A path ("/api/chain") is the hosted site's own proxy, which keeps the
    // key on the server. A bare Demeter key pasted here is taken as one.
    provider = new BlockfrostProvider(
      url.startsWith("/")
        ? `${window.location.origin}${url}`
        : /^https?:\/\//.test(url)
          ? url
          : `https://${url}.cardano-${NETWORK}.blockfrost-m1.demeter.run/api/v0`,
    );
  } else if (demeter) {
    provider = new BlockfrostProvider(
      `https://${demeter}.cardano-${NETWORK}.blockfrost-m1.demeter.run/api/v0`,
    );
  } else if (blockfrost) {
    provider = new BlockfrostProvider(blockfrost);
  } else {
    return {
      ok: false,
      problem:
        "No provider key. Copy frontend/.env.example to frontend/.env and set " +
        "VITE_BLOCKFROST_URL, VITE_DEMETER_API_KEY or VITE_BLOCKFROST_PROJECT_ID.",
    };
  }
  const d = deployment();
  if (!d) {
    return {
      ok: false,
      problem: `No deployment for ${NETWORK}: off-chain/deployments/${NETWORK}.json is missing.`,
    };
  }
  // Public indexers rate-limit: retry instead of reading a busy answer as "empty".
  return { ok: true, provider: retryingProvider(provider), deployment: d };
}

/** A read-only contract (no wallet): addresses, grants, streams. */
export function readContract(provider: BlockfrostProvider, d: SettingsDeployment): GrantContract {
  return new GrantContract({
    provider,
    network: NETWORK,
    wallet: undefined as never,
    settings: settingsRefFor(d, NETWORK_ID),
  });
}

export function readSettings(provider: BlockfrostProvider, d: SettingsDeployment): ProtocolSettings {
  return new ProtocolSettings({ provider, network: NETWORK, wallet: undefined as never, deployment: d });
}

export type Connected = {
  name: string;
  wallet: BrowserWallet;
  address: string;
  keyHash: string;
  contract: GrantContract;
};

export async function connect(
  name: string,
  provider: BlockfrostProvider,
  d: SettingsDeployment,
): Promise<Connected> {
  const wallet = await BrowserWallet.enable(name);
  const networkId = await wallet.getNetworkId();
  if (networkId !== NETWORK_ID) {
    throw new Error(`Switch the wallet to ${NETWORK} (it is on network id ${networkId}).`);
  }
  const address = await wallet.getChangeAddress();
  const keyHash = deserializeAddress(address).pubKeyHash;
  const contract = new GrantContract({
    provider,
    network: NETWORK,
    wallet,
    settings: settingsRefFor(d, NETWORK_ID),
  });
  return { name, wallet, address, keyHash, contract };
}

const EXPLORER = NETWORK === "mainnet" ? "https://cardanoscan.io" : `https://${NETWORK}.cardanoscan.io`;

export function explorerTx(hash: string): string {
  return `${EXPLORER}/transaction/${hash}`;
}

export function explorerToken(unit: string): string {
  return `${EXPLORER}/token/${unit}`;
}

export function explorerAddress(address: string): string {
  return `${EXPLORER}/address/${address}`;
}

export function explorerPolicy(policyId: string): string {
  return `${EXPLORER}/tokenPolicy/${policyId}`;
}

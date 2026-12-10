import type { IFetcher, ISubmitter, UTxO } from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// What every module shares: the blueprint lookup, the provider type and the
// Settings reference. No Node-only dependencies.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The compiled (unparameterised) validators this project ships. */
export type GrantValidators = {
  /** `grant.grant`: the grant mint policy and spend validator (one script). */
  grant: string;
  /** `authorizers.committee_approval`: an M-of-N approver (withdraw-0). */
  committee: string;
  /** `authorizers.dao_approval`: an approver driven by a DAO vote (withdraw-0). */
  dao: string;
};

// Aiken prefixes validator titles with their module name, e.g.
// "grant.grant.mint". Match on the "<validator>.<purpose>" suffix.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

export function getGrantValidators(blueprint: Blueprint): GrantValidators {
  return {
    grant: findValidator(blueprint, "grant.spend"),
    committee: findValidator(blueprint, "committee_approval.withdraw"),
    dao: findValidator(blueprint, "dao_approval.withdraw"),
  };
}

export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The validators bundled at build time. Throws if none was bundled: build the
 * on-chain component, then run the off-chain `just build`.
 */
export function getBundledValidators(): GrantValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getGrantValidators(bundledBlueprint);
}

/**
 * Where the contracts read the chain and send transactions. Every Mesh
 * provider (BlockfrostProvider, YaciProvider, ...) is both. Give a MeshWallet
 * the same provider object: its UTxO reads are cached for 10 s, and a submit
 * clears that cache.
 */
export type GrantProvider = IFetcher & ISubmitter;

/** A Settings instance: its NFT (policy id + hex name) and its address. */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** The UTxO holding a Settings NFT, or undefined if it isn't on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

type RetryConfig = { __tries?: number; [key: string]: unknown };
type HttpClient = {
  request(config: RetryConfig): Promise<unknown>;
  interceptors: {
    response: {
      use(ok: undefined, fail: (error: {
        config?: RetryConfig;
        response?: { status: number; headers?: Record<string, string> };
      }) => Promise<unknown>): unknown;
    };
  };
};

/**
 * Retries a Blockfrost-style provider's rate-limited (429), failed (5xx) and
 * dropped requests with backoff, about 30 s in all. Needed because Mesh's
 * `fetchAddressUTxOs` turns any error into an empty list: under a public
 * indexer's rate limit, a funded wallet or a live Settings UTxO would read as
 * missing. Works on the provider's HTTP client, so it covers every call.
 */
export function retryingProvider<P extends object>(provider: P, tries = 5): P {
  const http = (provider as { _axiosInstance?: HttpClient })._axiosInstance;
  if (!http?.interceptors) return provider;
  http.interceptors.response.use(undefined, async (error) => {
    const config = error.config;
    const status = error.response?.status;
    const retryable = status === undefined || status === 429 || status >= 500;
    if (!config || !retryable || (config.__tries ?? 0) >= tries) throw error;
    config.__tries = (config.__tries ?? 0) + 1;
    const after = Number(error.response?.headers?.["retry-after"]);
    const delay = Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** (config.__tries - 1);
    await new Promise((r) => setTimeout(r, Math.min(delay, 16_000)));
    return http.request(config);
  });
  return provider;
}

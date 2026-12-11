import {
  applyParamsToScript,
  type BuiltTx,
  deserializeAddress,
  guard,
  type IFetcher,
  networkConfig,
  type NetworkInput,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  type Credential,
  launchParts,
  type ProposalDatum,
  registerWithdrawalScript,
  type ScriptAuthorizer,
  SETTINGS_TOKEN_NAME,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  type WalletConfig,
  walletConfigToData,
} from "@contracts-library/meshjs";

import {
  findSettingsUtxo,
  getBundledValidators,
  type GrantProvider,
  LANGUAGE_VERSION,
  type SettingsRef,
} from "./chain.js";
import { decodeCommitteeSettings, decodeProposalDatum } from "./data.js";

// A grant committee: an M-of-N approver. Its members and threshold are a
// smart-wallet `WalletConfig` held by its own contracts-library Settings
// instance (the plain `settings` validator: the value is not single-field),
// and the `committee_approval` withdraw-0 script checks the transaction is
// signed by at least `threshold` of them (smart_wallet `signed_m_of_n`). A
// grant whose approver is that script's credential is approved, or clawed
// back, by the committee. Changing the members is a Settings propose/apply,
// with no change to any grant.
//
// No Node-only dependencies.

export type CommitteeDeployment = {
  /** The UTxO spent to make the committee's Settings NFT unique. */
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply membership changes. */
  authKeyHash: string;
  applyDelay: number;
  /** As launched (the chain holds the current value). */
  members: string[];
  threshold: number;
};

function committeeParams(d: CommitteeDeployment): SettingsParams {
  const auth = { kind: "key", hash: d.authKeyHash } as const;
  return {
    seedUtxo: d.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: d.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** The committee's Settings instance (holds the `WalletConfig`). */
export function committeeSettingsRef(d: CommitteeDeployment, networkId: number): SettingsRef {
  const script = settingsScript(committeeParams(d));
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/** The `committee_approval` script bound to a committee Settings instance. */
export function committeeApprovalScript(settings: SettingsRef): PlutusScript {
  const code = applyParamsToScript(
    getBundledValidators().committee,
    [settings.policyId, settings.tokenName],
    "Mesh",
  );
  return { code, version: LANGUAGE_VERSION };
}

/** The approver credential to put in a grant's datum. */
export function committeeCredential(d: CommitteeDeployment, networkId: number): Credential {
  const script = committeeApprovalScript(committeeSettingsRef(d, networkId));
  return { kind: "script", hash: resolveScriptHash(script.code, script.version) };
}

function assertMembers(members: string[], threshold: number): void {
  if (members.length === 0) throw new Error("A committee needs at least one member");
  if (new Set(members).size !== members.length) throw new Error("Duplicate committee member");
  for (const m of members) {
    if (!/^[0-9a-f]{56}$/.test(m)) throw new Error(`Not a key hash: ${m}`);
  }
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > members.length) {
    throw new Error(`Threshold must be in 1..${members.length}`);
  }
}

/**
 * Build the transaction that launches a committee: it mints the committee's
 * Settings NFT holding `WalletConfig { members, threshold }`, and registers
 * the `committee_approval` script's stake credential so it can run as a
 * withdraw-0 (CIP-69 `publish`). The wallet's key may later change members.
 */
export async function launchCommittee(input: {
  provider: GrantProvider;
  wallet: TxWallet;
  network: NetworkInput;
  members: string[];
  threshold: number;
  applyDelay?: number;
}): Promise<{ built: BuiltTx; deployment: CommitteeDeployment; approver: Credential }> {
  assertMembers(input.members, input.threshold);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");
  const { pubKeyHash } = deserializeAddress(changeAddress);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");

  const deployment: CommitteeDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash: pubKeyHash,
    // Membership changes wait a day by default, so members and grantees can see
    // them coming before they take effect (the admin key is trusted; see spec).
    applyDelay: input.applyDelay ?? 86_400_000,
    members: input.members,
    threshold: input.threshold,
  };
  const networkId = networkConfig(input.network).networkId;
  const settings = settingsScript(committeeParams(deployment));
  const approval = committeeApprovalScript(committeeSettingsRef(deployment, networkId));

  const parts: PartEntry[] = [
    launchParts({
      script: settings,
      seedUtxo: toMeshUtxo(seed),
      datum: {
        current: walletConfigToData({ members: input.members, threshold: input.threshold }),
        next: null,
        nextApply: null,
      },
      applyAuth: { kind: "key", hash: pubKeyHash },
      networkId: networkId === 1 ? 1 : 0,
      // A WalletConfig with many members outgrows the library's 1.5 ada default.
      minUtxoLovelace: 2_000_000n + 50_000n * BigInt(input.members.length),
    }),
    registerWithdrawalScript(approval),
  ];
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment, approver: committeeCredential(deployment, networkId) };
}

/**
 * How a committee authorizes an action on a grant: the withdraw-0 of its
 * approval script (`authorizer`, for `authorizationParts`), plus `parts` to
 * add to the transaction: the committee Settings UTxO as a reference input
 * and a required signer per signing member. Every listed member must then
 * sign the built transaction (`built.sign({ signers: [...] })`).
 */
export async function committeeAuthorization(
  fetcher: IFetcher,
  deployment: CommitteeDeployment,
  networkId: number,
  signers: string[],
): Promise<{ authorizer: ScriptAuthorizer; parts: PartEntry[] }> {
  const ref = committeeSettingsRef(deployment, networkId);
  const settingsUtxo = await findSettingsUtxo(fetcher, ref);
  if (settingsUtxo === undefined) {
    throw new Error(`Committee Settings UTxO not found at ${ref.address}`);
  }
  const script = committeeApprovalScript(ref);
  return {
    authorizer: { scriptCbor: script.code, version: script.version },
    parts: [
      referenceInput({ utxo: settingsUtxo, label: "committee" }),
      ...signers.map((keyHash) => guard.pubKey({ keyHash })),
    ],
  };
}

/** The `dao_approval` script for one grant, driven by a DAO proposal policy. */
export function daoApprovalScript(
  proposalPolicy: string,
  grantPolicy: string,
  grantId: string,
): PlutusScript {
  const code = applyParamsToScript(
    getBundledValidators().dao,
    [proposalPolicy, grantPolicy, grantId],
    "Mesh",
  );
  return { code, version: LANGUAGE_VERSION };
}

/** The `dao_approval` approver credential bound to one grant. */
export function daoCredential(
  proposalPolicy: string,
  grantPolicy: string,
  grantId: string,
): Credential {
  const script = daoApprovalScript(proposalPolicy, grantPolicy, grantId);
  return { kind: "script", hash: resolveScriptHash(script.code, script.version) };
}

/** Read the committee's live `WalletConfig` (members & threshold) from chain. */
export async function readCommitteeConfig(
  fetcher: IFetcher,
  deployment: CommitteeDeployment,
  networkId: number,
): Promise<WalletConfig> {
  const ref = committeeSettingsRef(deployment, networkId);
  const utxo = await findSettingsUtxo(fetcher, ref);
  if (utxo === undefined || !utxo.output.plutusData) {
    throw new Error(`Committee Settings UTxO not found at ${ref.address}`);
  }
  return decodeCommitteeSettings(utxo.output.plutusData);
}

export type DaoProposalState = {
  proposalId: string;
  utxo: UTxO;
  datum: ProposalDatum;
};

/** Open proposals at a contracts-library DAO proposal validator. */
export async function listDaoProposals(
  fetcher: IFetcher,
  proposalPolicy: string,
  networkId: number,
): Promise<DaoProposalState[]> {
  const address = serializeAddressObj(scriptAddress(proposalPolicy), networkId);
  const utxos = await fetcher.fetchAddressUTxOs(address);
  const proposals: DaoProposalState[] = [];
  for (const utxo of utxos) {
    const token = utxo.output.amount.find((a) => a.unit.startsWith(proposalPolicy));
    if (!token || !utxo.output.plutusData) continue;
    try {
      proposals.push({
        proposalId: token.unit.slice(proposalPolicy.length),
        utxo,
        datum: decodeProposalDatum(utxo.output.plutusData),
      });
    } catch {
      // Ignore non-proposal UTxOs at the script address.
    }
  }
  return proposals;
}

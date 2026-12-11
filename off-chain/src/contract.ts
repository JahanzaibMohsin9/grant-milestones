import {
  applyParamsToScript,
  type Asset,
  type BuiltTx,
  type BuiltTxJSON,
  minCoin,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  authorizationParts,
  claimParts,
  type Credential,
  nftNameFromRef,
  type ScriptAuthorizer,
  type VestingDatum,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";

import {
  findSettingsUtxo,
  getBundledValidators,
  type GrantProvider,
  LANGUAGE_VERSION,
  type SettingsRef,
} from "./chain.js";
import {
  ADA_ASSET,
  approveRedeemer,
  assetUnit,
  burnRedeemer,
  clawbackRedeemer,
  createRedeemer,
  decodeGrantDatum,
  decodeVestingDatum,
  effectiveGrantFee,
  type GrantAsset,
  type GrantDatum,
  grantDatumToData,
  grantFee,
  grantTotal,
  type Milestone,
  MIN_FEE_OUTPUT,
  type ProtocolConfig,
  submitRedeemer,
} from "./data.js";
import { chainTime, decodeSettings } from "./settings.js";

// The milestone grant contract (see spec/grants.md). One parameterised script,
// `grant`, is both the mint policy of each grant's thread token and the spend
// validator holding the grant's funds. Approved milestones are paid into the
// contracts-library linear vesting validator, so the grantee claims them with
// the library's own `claimParts`.
//
// Every builder returns the built, UNSIGNED transaction: `await built.sign()`
// then `await built.submit()` (the payer wallet signs), or pass more signers
// with `built.sign({ signers: [...] })` (a committee).
//
// No Node-only dependencies: safe to import in a browser.

/** At most this many milestones per grant (the validator's `max_milestones`). */
export const MAX_MILESTONES = 16;

/** Evidence is a pointer (an IPFS CID, a hash): 1..64 bytes. */
export const MAX_EVIDENCE_BYTES = 64;

/**
 * Smallest ada tranche the builders accept, so each tranche's vesting output
 * holds at least the ledger's minimum ada.
 */
export const MIN_ADA_TRANCHE = 2_000_000n;

/**
 * Extra lovelace locked in an ada grant on top of its total, so the grant's
 * continuation always holds the minimum ada. Returned to whoever closes it.
 */
export const ADA_GRANT_DEPOSIT = 2_000_000n;

/** How long submit and approve transactions stay valid (well under a day). */
export const TX_TTL_MS = 10 * 60 * 1000;

export { MIN_FEE_OUTPUT };

/** Parameters of a new grant. Times are milliseconds. */
export type CreateGrantParams = {
  grantee: Credential;
  /**
   * The approver, or a function of the new grant's id for an approver script
   * bound to one grant (a `dao_approval`).
   */
  approver: Credential | ((grantId: string) => Credential);
  /** Where a clawback sends the funds; default the payer's change address. */
  refundAddress?: string;
  /** Default ada. */
  asset?: GrantAsset;
  milestones: Milestone[];
  vestingDuration: number;
  claimWindow: number;
  reviewPeriod: number;
};

/** A grant on chain: its UTxO, id (thread token name) and decoded datum. */
export type GrantState = {
  utxo: UTxO;
  grantId: string;
  datum: GrantDatum;
};

/** A tranche's vesting stream on chain. */
export type StreamState = {
  utxo: UTxO;
  datum: VestingDatum;
};

/** How a script credential authorizes an action, and the parts it needs. */
export type Authorization = {
  /** For a script grantee/approver: how to run its withdraw-0. */
  authorizer?: ScriptAuthorizer;
  /** Extra parts, e.g. a committee's reference input and required signers. */
  parts?: PartEntry[];
  /** The chain's "now" (POSIX ms); default the latest block's time. */
  now?: number;
};

export type GrantContractInput = {
  provider: GrantProvider;
  /** "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** The wallet that pays, gets the change and signs. */
  wallet: TxWallet;
  /** The protocol's Settings instance (pause flag and fee). */
  settings: SettingsRef;
  /**
   * How long submit and approve transactions stay valid, ms (default
   * `TX_TTL_MS`). A fresh devnet only converts slots a few minutes ahead.
   */
  ttl?: number;
};

/**
 * The contracts-library linear vesting validator every tranche is paid into
 * (`@contracts-library/meshjs` 0.2.0). Pinned: a library upgrade that changed
 * it would silently move every grant to a new script address, so it fails
 * loudly instead.
 */
export const VESTING_HASH = "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1";

/** The grant script for a Settings instance (protocol-wide, one per deployment). */
export function grantScript(settings: SettingsRef): PlutusScript {
  const vesting = vestingScript();
  const vestingHash = resolveScriptHash(vesting.code, vesting.version);
  if (vestingHash !== VESTING_HASH) {
    throw new Error(
      `contracts-library vesting hash changed (${vestingHash}); grants are bound to ${VESTING_HASH}`,
    );
  }
  const code = applyParamsToScript(
    getBundledValidators().grant,
    [settings.policyId, settings.tokenName, vestingHash],
    "Mesh",
  );
  return { code, version: LANGUAGE_VERSION };
}

/** Throws unless `p` is a grant the validator accepts (W1–W9) and the builders can build. */
export function assertGrantParams(p: CreateGrantParams): void {
  const n = p.milestones.length;
  if (n < 1 || n > MAX_MILESTONES) {
    throw new Error(`A grant has 1..${MAX_MILESTONES} milestones`);
  }
  const isAda = (p.asset ?? ADA_ASSET).policyId === "";
  p.milestones.forEach((m, i) => {
    if (m.amount <= 0n) throw new Error(`Milestone ${i + 1}: amount must be positive`);
    if (isAda && m.amount < MIN_ADA_TRANCHE) {
      throw new Error(`Milestone ${i + 1}: an ada tranche must be at least 2 ada`);
    }
    if (!/^[0-9a-f]{64}$/.test(m.termsHash)) {
      throw new Error(`Milestone ${i + 1}: terms hash must be 32 bytes of hex`);
    }
    if (i > 0 && m.deadline <= p.milestones[i - 1]!.deadline + p.reviewPeriod) {
      throw new Error(
        `Milestone ${i + 1}: its deadline must be more than the review period after the previous one`,
      );
    }
  });
  if (!(p.vestingDuration > 0)) throw new Error("vestingDuration must be positive");
  if (!(p.claimWindow > 0)) throw new Error("claimWindow must be positive");
  if (!(p.reviewPeriod >= 0)) throw new Error("reviewPeriod must not be negative");
  const asset = p.asset ?? ADA_ASSET;
  if (asset.policyId === "" ? asset.assetName !== "" : !/^[0-9a-f]{56}$/.test(asset.policyId)) {
    throw new Error("The grant asset is ada (empty policy and name) or a 28-byte policy");
  }
}

/** An output's assets as a map from unit to quantity. */
/** Lovelace per byte of a UTxO (`coinsPerUTxOByte`): the same on every public network. */
const COINS_PER_UTXO_BYTE = 4310;

/** The least lovelace a grant output holding `value` with `datum` needs. */
function grantMinLovelace(address: string, value: Record<string, bigint>, datum: GrantDatum): bigint {
  return minCoin(
    output({ address, value, datum: { type: "inline", data: grantDatumToData(datum) } }),
    { coinsPerUtxoSize: COINS_PER_UTXO_BYTE },
  );
}

function toValue(amount: Asset[]): Record<string, bigint> {
  const value: Record<string, bigint> = {};
  for (const a of amount) value[a.unit] = (value[a.unit] ?? 0n) + BigInt(a.quantity);
  return value;
}

function hexByteLength(hex: string): number {
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error("Evidence must be hex bytes");
  return hex.length / 2;
}

export class GrantContract {
  readonly script: PlutusScript;
  /** The grant policy id (= the grant script hash). */
  readonly policyId: string;
  /** Where every grant lives. */
  readonly address: string;
  readonly networkId: number;
  readonly network: NetworkInput;
  private readonly provider: GrantProvider;
  private readonly wallet: TxWallet;
  private readonly settings: SettingsRef;
  private readonly builder: TxBuilder;
  private readonly ttl: number;

  constructor(input: GrantContractInput) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.ttl = input.ttl ?? TX_TTL_MS;
    this.network = input.network;
    this.networkId = networkConfig(input.network).networkId;
    this.script = grantScript(input.settings);
    this.policyId = resolveScriptHash(this.script.code, this.script.version);
    this.address = serializePlutusScript(this.script, undefined, this.networkId).address;
  }

  /** Where tranche streams live (the library's linear vesting validator). */
  get streamAddress(): string {
    return vestingScriptAddress(this.networkId);
  }

  private async settingsUtxo(): Promise<{ utxo: UTxO; config: ProtocolConfig }> {
    const utxo = await findSettingsUtxo(this.provider, this.settings);
    if (utxo === undefined) {
      throw new Error(`Settings UTxO not found at ${this.settings.address}`);
    }
    const { state } = decodeSettings(utxo.output.plutusData!, this.networkId);
    return { utxo, config: state.config };
  }

  /** The protocol configuration the grant validator reads. */
  async config(): Promise<ProtocolConfig> {
    return (await this.settingsUtxo()).config;
  }

  /** Restore a partially-signed transaction from JSON (`BuiltTx.toJSON()`). */
  restoreTx(json: BuiltTxJSON): Promise<BuiltTx> {
    return this.builder.restore(json);
  }

  private async now(auth?: Authorization): Promise<number> {
    return auth?.now ?? (await chainTime(this.provider));
  }

  // ------------------------------------------------------------- reads

  /** Every grant at the script address (UTxOs that hold a thread token). */
  async listGrants(): Promise<GrantState[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.address);
    const grants: GrantState[] = [];
    for (const utxo of utxos) {
      const token = utxo.output.amount.find((a) => a.unit.startsWith(this.policyId));
      if (!token || !utxo.output.plutusData) continue;
      try {
        grants.push({
          utxo,
          grantId: token.unit.slice(this.policyId.length),
          datum: decodeGrantDatum(utxo.output.plutusData, this.networkId),
        });
      } catch {
        // Not a grant datum: anyone can send junk to a script address.
      }
    }
    return grants;
  }

  /** The grant with this id, or undefined once it has ended. */
  async getGrant(grantId: string): Promise<GrantState | undefined> {
    const utxos = await this.provider.fetchAddressUTxOs(this.address, this.policyId + grantId);
    const utxo = utxos.find((u) => u.output.plutusData !== undefined);
    if (!utxo) return undefined;
    return { utxo, grantId, datum: decodeGrantDatum(utxo.output.plutusData!, this.networkId) };
  }

  /** Tranche streams, optionally filtered by beneficiary and/or locker. */
  async listStreams(beneficiary?: Credential, locker?: Credential): Promise<StreamState[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.streamAddress);
    const streams: StreamState[] = [];
    for (const utxo of utxos) {
      if (!utxo.output.plutusData) continue;
      try {
        const datum = decodeVestingDatum(utxo.output.plutusData);
        const matchesBeneficiary =
          beneficiary === undefined ||
          (datum.beneficiary.kind === beneficiary.kind &&
            datum.beneficiary.hash === beneficiary.hash);
        const matchesLocker =
          locker === undefined ||
          (datum.locker.kind === locker.kind && datum.locker.hash === locker.hash);
        if (matchesBeneficiary && matchesLocker) {
          streams.push({ utxo, datum });
        }
      } catch {
        // Not a vesting datum.
      }
    }
    return streams;
  }

  // ------------------------------------------------------------- create

  /**
   * Build the transaction that opens a grant: it mints the grant's thread
   * token (one-shot, from a payer UTxO), locks the grant total at the script
   * with the grant datum, and pays the protocol fee. Returns the built tx and
   * the grant id.
   */
  async createGrant(p: CreateGrantParams): Promise<{ built: BuiltTx; grantId: string }> {
    assertGrantParams(p);
    const { utxos, changeAddress } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (seed === undefined) throw new Error("No UTxOs found in wallet");
    const grantId = nftNameFromRef({ txHash: seed.txHash, outputIndex: seed.outputIndex });

    const { utxo: settingsUtxo, config } = await this.settingsUtxo();
    if (config.paused) throw new Error("The protocol is paused: no new grants");

    const asset = p.asset ?? ADA_ASSET;
    const datum: GrantDatum = {
      grantee: p.grantee,
      approver: typeof p.approver === "function" ? p.approver(grantId) : p.approver,
      refundAddress: p.refundAddress ?? changeAddress,
      asset,
      milestones: p.milestones,
      approved: 0,
      evidence: null,
      vestingDuration: p.vestingDuration,
      claimWindow: p.claimWindow,
      reviewPeriod: p.reviewPeriod,
    };
    const total = grantTotal(p.milestones);
    const fee = grantFee(total, config.feeBps);
    const thread = { [this.policyId + grantId]: 1n };
    const isAda = asset.policyId === "";

    const parts: PartEntry[] = [
      spend.pubKey({ utxo: seed, label: "seed" }),
      mint.plutus({
        script: this.script,
        redeemer: {
          data: (tx) => createRedeemer(seed, tx.output("grant"), fee > 0n ? tx.output("fee") : 0),
        },
        assets: { [grantId]: 1n },
      }),
      output({
        address: this.address,
        value: isAda
          ? { lovelace: total + ADA_GRANT_DEPOSIT, ...thread }
          : {
              // Enough ada for the datum at its largest (with evidence), so
              // later outputs of the grant never need more than it holds.
              lovelace: grantMinLovelace(
                this.address,
                { [assetUnit(asset)]: total, ...thread },
                { ...datum, evidence: "00".repeat(MAX_EVIDENCE_BYTES) },
              ),
              [assetUnit(asset)]: total,
              ...thread,
            },
        datum: { type: "inline", data: grantDatumToData(datum) },
        label: "grant",
      }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
    ];
    if (fee > 0n) {
      parts.push(
        output({
          address: config.feeAddress,
          value: isAda
            ? { lovelace: effectiveGrantFee(total, config.feeBps, asset) }
            : { [assetUnit(asset)]: fee },
          label: "fee",
        }),
      );
    }
    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, grantId };
  }

  // ------------------------------------------------------------- submit

  /**
   * Build the grantee's transaction attaching `evidence` (hex: an IPFS CID
   * or a report hash, 1..64 bytes) to the current milestone. Valid only up
   * to the milestone's deadline. A new submission replaces the last one.
   */
  async submitEvidence(grant: GrantState, evidence: string, auth?: Authorization): Promise<BuiltTx> {
    const len = hexByteLength(evidence);
    if (len < 1 || len > MAX_EVIDENCE_BYTES) {
      throw new Error(`Evidence must be 1..${MAX_EVIDENCE_BYTES} bytes`);
    }
    const current = grant.datum.milestones[0];
    if (!current) throw new Error("The grant has no milestone left");
    const now = await this.now(auth);
    // The validity range's upper bound (a slot start) must not pass the deadline.
    const lastSlot = this.builder.slotAt(Math.min(current.deadline, now + this.ttl), "down");
    if (this.builder.timeAt(lastSlot) <= now) {
      throw new Error("The current milestone's deadline has passed");
    }
    const next: GrantDatum = { ...grant.datum, evidence };
    // Evidence grows the datum: top the ada up if the grant no longer covers it
    // (the validator allows more ada, never less).
    const value = toValue(grant.utxo.output.amount);
    const needed = grantMinLovelace(grant.utxo.output.address, value, next);
    if ((value.lovelace ?? 0n) < needed) value.lovelace = needed;
    return this.builder.build(
      [
        spend.plutus({
          utxo: grant.utxo,
          script: this.script,
          redeemer: { data: (tx) => submitRedeemer(evidence, tx.output("grant")) },
          label: "grant-in",
        }),
        output({
          address: grant.utxo.output.address,
          value,
          datum: { type: "inline", data: grantDatumToData(next) },
          label: "grant",
        }),
        authorizationParts(grant.datum.grantee, auth?.authorizer),
        ...(auth?.parts ?? []),
        validity({ invalidHereafter: lastSlot }),
      ],
      { payer: this.wallet },
    );
  }

  // ------------------------------------------------------------- approve

  /**
   * Build the approver's transaction releasing the current milestone: its
   * tranche goes into a library vesting stream for the grantee, starting
   * now and ending `vestingDuration` later. The last approval burns the
   * thread token and ends the grant. Possible until the deadline plus the
   * review period; the protocol's pause flag does not affect it.
   */
  async approveMilestone(grant: GrantState, auth?: Authorization): Promise<BuiltTx> {
    const { datum } = grant;
    const [current, ...rest] = datum.milestones;
    if (!current) throw new Error("The grant has no milestone left");
    if (datum.evidence === null) throw new Error("No evidence submitted for this milestone");

    const now = await this.now(auth);
    const firstSlot = this.builder.slotAt(now, "down");
    const start = this.builder.timeAt(firstSlot);
    const closes = current.deadline + datum.reviewPeriod;
    if (start >= closes) {
      throw new Error(
        `The decision window closed at ${new Date(closes).toISOString()}: the milestone can only be clawed back`,
      );
    }
    const lastSlot = this.builder.slotAt(Math.min(start + this.ttl, closes), "down");

    const stream: VestingDatum = {
      beneficiary: datum.grantee,
      locker: datum.approver,
      vesting: [
        { policyId: datum.asset.policyId, assetName: datum.asset.assetName, total: current.amount },
      ],
      startTime: start,
      endTime: start + datum.vestingDuration,
      recoveryTime: start + datum.vestingDuration + datum.claimWindow,
    };
    const unit = assetUnit(datum.asset);

    const parts: PartEntry[] = [
      spend.plutus({
        utxo: grant.utxo,
        script: this.script,
        redeemer: {
          data: (tx) =>
            approveRedeemer(tx.output("stream"), rest.length > 0 ? tx.output("grant") : 0),
        },
        label: "grant-in",
      }),
      output({
        address: this.streamAddress,
        value: { [unit]: current.amount },
        datum: { type: "inline", data: vestingDatumToData(stream) },
        label: "stream",
      }),
      authorizationParts(datum.approver, auth?.authorizer),
      ...(auth?.parts ?? []),
      validity({ invalidBefore: firstSlot, invalidHereafter: lastSlot }),
    ];

    if (rest.length > 0) {
      const value = toValue(grant.utxo.output.amount);
      value[unit] = (value[unit] ?? 0n) - current.amount;
      const next: GrantDatum = {
        ...datum,
        milestones: rest,
        approved: datum.approved + 1,
        evidence: null,
      };
      parts.push(
        output({
          address: grant.utxo.output.address,
          value,
          datum: { type: "inline", data: grantDatumToData(next) },
          label: "grant",
        }),
      );
    } else {
      parts.push(
        mint.plutus({
          script: this.script,
          redeemer: { data: burnRedeemer() },
          assets: { [grant.grantId]: -1n },
        }),
      );
    }
    return this.builder.build(parts, { payer: this.wallet });
  }

  // ------------------------------------------------------------- clawback

  /**
   * Build a transaction ending an expired grant: everything it holds goes to
   * the refund address fixed at creation, tagged with the grant id, and the
   * thread token is burned. Anyone may build it, once the current deadline has
   * passed (plus the review period when evidence was submitted).
   */
  async clawback(grant: GrantState, auth?: Pick<Authorization, "now">): Promise<BuiltTx> {
    const { datum } = grant;
    const current = datum.milestones[0];
    if (!current) throw new Error("The grant has no milestone left");
    const grace = datum.evidence === null ? 0 : datum.reviewPeriod;
    const now = await this.now(auth);
    const firstSlot = this.builder.slotAt(now, "down");
    if (this.builder.timeAt(firstSlot) <= current.deadline + grace) {
      throw new Error(
        `Not expired yet: clawback opens after ${new Date(current.deadline + grace).toISOString()}`,
      );
    }
    const refund = toValue(grant.utxo.output.amount);
    delete refund[this.policyId + grant.grantId];
    return this.builder.build(
      [
        spend.plutus({
          utxo: grant.utxo,
          script: this.script,
          redeemer: { data: (tx) => clawbackRedeemer(tx.output("refund")) },
          label: "grant-in",
        }),
        output({
          address: datum.refundAddress,
          value: refund,
          // The grant id as inline datum: required on-chain (see the spec).
          datum: { type: "inline", data: grant.grantId },
          label: "refund",
        }),
        mint.plutus({
          script: this.script,
          redeemer: { data: burnRedeemer() },
          assets: { [grant.grantId]: -1n },
        }),
        validity({ invalidBefore: firstSlot }),
      ],
      { payer: this.wallet },
    );
  }

  // ------------------------------------------------------------- claim

  /**
   * Build the grantee's claim of what a tranche stream has vested so far:
   * the library's own `claimParts`. The claimed funds go to the payer.
   */
  async claimStream(stream: StreamState, auth?: Authorization): Promise<BuiltTx> {
    const now = await this.now(auth);
    const validFrom = this.builder.timeAt(this.builder.slotAt(now, "down"));
    return this.builder.build(
      [
        claimParts({
          vestingUtxo: stream.utxo,
          datum: stream.datum,
          validFrom,
          authorizer: auth?.authorizer,
        }),
        ...(auth?.parts ?? []),
      ],
      { payer: this.wallet },
    );
  }
}

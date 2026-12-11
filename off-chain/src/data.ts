import {
  type Data,
  deserializeDatum,
  mConStr0,
  mConStr1,
  mConStr2,
  serializeAddressObj,
} from "@meshsdk/core";
import {
  addressToData,
  type Credential,
  credentialToData,
  option,
  type ProposalDatum,
  type ProposalStatus,
  type VestingDatum,
  type WalletConfig,
} from "@contracts-library/meshjs";

// Plutus data encoding of the grant types. The constructor layouts mirror
// on-chain/lib/grants/types.ak exactly; the decoders read an inline datum as
// Mesh's JSON form (`deserializeDatum`). Pure: safe in a browser.

/** One milestone of a grant. Times are POSIX milliseconds. */
export type Milestone = {
  /** Quantity of the grant asset released when it is approved. */
  amount: bigint;
  /** Evidence must be submitted by this time. */
  deadline: number;
  /** SHA-256 of the milestone's terms document (32 bytes, hex). */
  termsHash: string;
};

/** The grant asset: ada is `{ policyId: "", assetName: "" }`. */
export type GrantAsset = { policyId: string; assetName: string };

export const ADA_ASSET: GrantAsset = { policyId: "", assetName: "" };

/** The state of a grant, as held in its UTxO's inline datum. */
export type GrantDatum = {
  grantee: Credential;
  approver: Credential;
  /** Where a clawback sends the remaining funds (bech32). */
  refundAddress: string;
  asset: GrantAsset;
  /** The milestones not yet approved, in order. */
  milestones: Milestone[];
  /** How many milestones have been approved. */
  approved: number;
  /** Evidence for the current milestone (hex bytes), if submitted. */
  evidence: string | null;
  /** Length of each tranche's vesting stream, in ms. */
  vestingDuration: number;
  /** How long after the stream ends the grantee may still claim, in ms. */
  claimWindow: number;
  /** How long the approver has to review submitted evidence, in ms. */
  reviewPeriod: number;
};

/** The protocol configuration held by the Settings instance. */
export type ProtocolConfig = {
  paused: boolean;
  /** Protocol fee on a grant's total, in basis points (max 500). */
  feeBps: number;
  /** Where the fee is paid (bech32). */
  feeAddress: string;
};

// ------------------------------------------------------------- encoders

export function boolToData(b: boolean): Data {
  return b ? mConStr1([]) : mConStr0([]);
}

export function milestoneToData(m: Milestone): Data {
  return mConStr0([m.amount, m.deadline, m.termsHash]);
}

export function grantDatumToData(d: GrantDatum): Data {
  return mConStr0([
    credentialToData(d.grantee),
    credentialToData(d.approver),
    addressToData(d.refundAddress),
    d.asset.policyId,
    d.asset.assetName,
    d.milestones.map(milestoneToData),
    d.approved,
    option(d.evidence, (e) => e),
    d.vestingDuration,
    d.claimWindow,
    d.reviewPeriod,
  ]);
}

/** `ProtocolSettings { config: ProtocolConfig { paused, fee_bps, fee_address } }`. */
export function protocolSettingsToData(c: ProtocolConfig): Data {
  return mConStr0([
    mConStr0([boolToData(c.paused), c.feeBps, addressToData(c.feeAddress)]),
  ]);
}

export const outputRefToData = (txHash: string, outputIndex: number): Data =>
  mConStr0([txHash, outputIndex]);

/** Mint redeemer `Create { seed, grant_ix, fee_ix }`. */
export function createRedeemer(
  seed: { txHash: string; outputIndex: number },
  grantIx: number,
  feeIx: number,
): Data {
  return mConStr0([outputRefToData(seed.txHash, seed.outputIndex), grantIx, feeIx]);
}

/** Mint redeemer `Burn`. */
export const burnRedeemer = (): Data => mConStr1([]);

/** Spend redeemer `Submit { evidence, continuation_ix }`. */
export const submitRedeemer = (evidence: string, continuationIx: number): Data =>
  mConStr0([evidence, continuationIx]);

/** Spend redeemer `Approve { vesting_ix, continuation_ix }`. */
export const approveRedeemer = (vestingIx: number, continuationIx: number): Data =>
  mConStr1([vestingIx, continuationIx]);

/** Spend redeemer `Clawback { refund_ix }`. */
export const clawbackRedeemer = (refundIx: number): Data => mConStr2([refundIx]);

// ------------------------------------------------------------- decoders

/** Mesh's JSON form of Plutus data. */
export type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
};

function constr(value: PlutusJson | undefined, what: string): PlutusJson[] {
  const index = value?.constructor;
  if (typeof index !== "number" && typeof index !== "bigint") {
    throw new Error(`Expected a constructor for ${what}`);
  }
  return value!.fields ?? [];
}

function constrIndex(value: PlutusJson | undefined): number {
  const index = value?.constructor;
  if (typeof index !== "number" && typeof index !== "bigint") {
    throw new Error("Expected a constructor");
  }
  return Number(index);
}

function int(value: PlutusJson | undefined, what: string): bigint {
  if (value?.int === undefined) throw new Error(`Expected an integer for ${what}`);
  return BigInt(value.int);
}

function bytes(value: PlutusJson | undefined, what: string): string {
  if (typeof value?.bytes !== "string") throw new Error(`Expected bytes for ${what}`);
  return value.bytes;
}

function list(value: PlutusJson | undefined, what: string): PlutusJson[] {
  if (!Array.isArray(value?.list)) throw new Error(`Expected a list for ${what}`);
  return value.list;
}

export function decodeCredential(value: PlutusJson | undefined): Credential {
  const [hash] = constr(value, "credential");
  return {
    kind: constrIndex(value) === 0 ? "key" : "script",
    hash: bytes(hash, "credential hash"),
  };
}

export function decodeBool(value: PlutusJson | undefined): boolean {
  const index = constrIndex(value);
  if (index !== 0 && index !== 1) throw new Error("Expected a Bool");
  return index === 1;
}

/** An on-chain `Address` back to bech32 on the given network. */
export function decodeAddress(value: PlutusJson | undefined, networkId: number): string {
  constr(value, "address");
  // serializeAddressObj takes the same JSON shape deserializeDatum yields.
  return serializeAddressObj(value as never, networkId);
}

export function decodeGrantDatum(datumCbor: string, networkId: number): GrantDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const f = constr(json, "GrantDatum");
  if (f.length !== 11) throw new Error("Not a GrantDatum");
  const evidence = constrIndex(f[7]) === 0 ? bytes(f[7]!.fields?.[0], "evidence") : null;
  return {
    grantee: decodeCredential(f[0]),
    approver: decodeCredential(f[1]),
    refundAddress: decodeAddress(f[2], networkId),
    asset: { policyId: bytes(f[3], "asset policy"), assetName: bytes(f[4], "asset name") },
    milestones: list(f[5], "milestones").map((m) => {
      const [amount, deadline, termsHash] = constr(m, "Milestone");
      return {
        amount: int(amount, "amount"),
        deadline: Number(int(deadline, "deadline")),
        termsHash: bytes(termsHash, "terms hash"),
      };
    }),
    approved: Number(int(f[6], "approved")),
    evidence,
    vestingDuration: Number(int(f[8], "vesting duration")),
    claimWindow: Number(int(f[9], "claim window")),
    reviewPeriod: Number(int(f[10], "review period")),
  };
}

export function decodeProtocolConfig(
  value: PlutusJson | undefined,
  networkId: number,
): ProtocolConfig {
  const [config] = constr(value, "ProtocolSettings");
  const [paused, feeBps, feeAddress] = constr(config, "ProtocolConfig");
  return {
    paused: decodeBool(paused),
    feeBps: Number(int(feeBps, "fee_bps")),
    feeAddress: decodeAddress(feeAddress, networkId),
  };
}

export function decodeVestingDatum(datumCbor: string): VestingDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const f = constr(json, "VestingDatum");
  if (f.length !== 6) throw new Error("Not a VestingDatum");
  return {
    beneficiary: decodeCredential(f[0]),
    locker: decodeCredential(f[1]),
    vesting: list(f[2], "vesting").map((a) => {
      const [policyId, assetName, total] = constr(a, "VestedAsset");
      return {
        policyId: bytes(policyId, "policy"),
        assetName: bytes(assetName, "name"),
        total: int(total, "total"),
      };
    }),
    startTime: Number(int(f[3], "start")),
    endTime: Number(int(f[4], "end")),
    recoveryTime: Number(int(f[5], "recovery")),
  };
}

/** Decode a smart-wallet `WalletConfig { members, threshold }`. */
export function decodeWalletConfig(value: PlutusJson | undefined): WalletConfig {
  const f = constr(value, "WalletConfig");
  if (f.length !== 2) throw new Error("Not a WalletConfig");
  return {
    members: list(f[0], "members").map((m) => bytes(m, "member")),
    threshold: Number(int(f[1], "threshold")),
  };
}

/** Decode a committee's `SettingsDatum` inline CBOR to its live `WalletConfig`. */
export function decodeCommitteeSettings(datumCbor: string): WalletConfig {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current] = constr(json, "SettingsDatum");
  return decodeWalletConfig(current);
}

/** Decode a contracts-library DAO `ProposalDatum` inline CBOR. */
export function decodeProposalDatum(datumCbor: string): ProposalDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const f = constr(json, "ProposalDatum");
  if (f.length !== 5) throw new Error("Not a ProposalDatum");
  const th = constr(f[0], "ProposalThresholds");
  const tm = constr(f[1], "ProposalTimingConfig");
  if (th.length !== 5 || tm.length !== 3) throw new Error("Malformed ProposalDatum");
  const statusIdx = constrIndex(f[3]);
  const statusFields = constr(f[3], "ProposalStatus");
  let status: ProposalStatus;
  if (statusIdx === 0) {
    status = { kind: "Draft", cosigningStake: int(statusFields[0], "cosigning_stake") };
  } else if (statusIdx === 1) {
    status = { kind: "Voting" };
  } else if (statusIdx === 2) {
    status = {
      kind: "Tally",
      votes: list(statusFields[0], "votes").map((v) => int(v, "vote count")),
    };
  } else {
    throw new Error(`Unknown ProposalStatus constructor ${statusIdx}`);
  }
  return {
    thresholds: {
      create: int(th[0], "create"),
      cosign: int(th[1], "cosign"),
      accept: int(th[2], "accept"),
      vote: int(th[3], "vote"),
      execute: int(th[4], "execute"),
    },
    timingConfig: {
      draftLength: Number(int(tm[0], "draftLength")),
      votingLength: Number(int(tm[1], "votingLength")),
      tallyLength: Number(int(tm[2], "tallyLength")),
    },
    startTime: Number(int(f[2], "startTime")),
    status,
    results: list(f[4], "results").map((r) => bytes(r, "result script hash")),
  };
}

/** The Mesh asset unit of a grant asset ("lovelace" for ada). */
export function assetUnit(asset: GrantAsset): string {
  return asset.policyId === "" ? "lovelace" : asset.policyId + asset.assetName;
}

/** Sum of the milestone amounts. */
export function grantTotal(milestones: Milestone[]): bigint {
  return milestones.reduce((acc, m) => acc + m.amount, 0n);
}

/** Smallest fee output: a plain ada output must hold the ledger minimum. */
export const MIN_FEE_OUTPUT = 1_000_000n;

/** The fee `Create` requires: floor(total * fee_bps / 10000). */
export function grantFee(total: bigint, feeBps: number): bigint {
  return (total * BigInt(feeBps)) / 10_000n;
}

/**
 * The fee the off-chain builder pays: `grantFee`, raised to `MIN_FEE_OUTPUT`
 * when paying a positive ada fee (a plain ada output must hold the ledger min).
 */
export function effectiveGrantFee(
  total: bigint,
  feeBps: number,
  asset: GrantAsset = ADA_ASSET,
): bigint {
  const fee = grantFee(total, feeBps);
  if (fee <= 0n || asset.policyId !== "") return fee;
  return fee > MIN_FEE_OUTPUT ? fee : MIN_FEE_OUTPUT;
}

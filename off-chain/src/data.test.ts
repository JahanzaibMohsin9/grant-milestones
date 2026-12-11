import {
  deserializeDatum,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import {
  type ProposalDatum,
  proposalDatumToData,
  type VestingDatum,
  vestingDatumToData,
  type WalletConfig,
  walletConfigToData,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  ADA_ASSET,
  decodeCommitteeSettings,
  decodeGrantDatum,
  decodeProposalDatum,
  decodeProtocolConfig,
  decodeVestingDatum,
  effectiveGrantFee,
  type GrantDatum,
  grantDatumToData,
  grantFee,
  grantTotal,
  MIN_FEE_OUTPUT,
  type PlutusJson,
  protocolSettingsToData,
} from "./data.js";

// Offline round trips: what the builders write is what the decoders read, so
// the CLI and the frontend show the state the validator sees.

const DAY = 86_400_000;
const keyAddress = serializeAddressObj(pubKeyAddress("0a".repeat(28), "0b".repeat(28)), 0);
const enterpriseScript = serializeAddressObj(scriptAddress("0c".repeat(28)), 0);

const datum = (over: Partial<GrantDatum> = {}): GrantDatum => ({
  grantee: { kind: "key", hash: "01".repeat(28) },
  approver: { kind: "script", hash: "02".repeat(28) },
  refundAddress: keyAddress,
  asset: { policyId: "", assetName: "" },
  milestones: [
    { amount: 100_000_000n, deadline: 1_700_000_000_000 + 10 * DAY, termsHash: "aa".repeat(32) },
    { amount: 250_000_000n, deadline: 1_700_000_000_000 + 20 * DAY, termsHash: "bb".repeat(32) },
  ],
  approved: 0,
  evidence: null,
  vestingDuration: 30 * DAY,
  claimWindow: 90 * DAY,
  reviewPeriod: 7 * DAY,
  ...over,
});

const roundTrip = (d: GrantDatum) =>
  decodeGrantDatum(serializeData(grantDatumToData(d), "Mesh"), 0);

describe("GrantDatum encoding", () => {
  it("round-trips a fresh ada grant", () => {
    expect(roundTrip(datum())).toEqual(datum());
  });

  it("round-trips evidence, approvals and a token grant", () => {
    const d = datum({
      asset: { policyId: "cd".repeat(28), assetName: "555344" },
      approved: 3,
      evidence: "516d" + "ab".repeat(30),
      refundAddress: enterpriseScript,
    });
    expect(roundTrip(d)).toEqual(d);
  });

  it("encodes the constructor layout of types.ak", () => {
    // GrantDatum is Constr 0 with 11 fields; evidence None is Constr 1 [].
    const cbor = serializeData(grantDatumToData(datum()), "Mesh");
    expect(cbor.startsWith("d8799f")).toBe(true);
    expect(() => decodeGrantDatum(serializeData(protocolSettingsToData({
      paused: false, feeBps: 0, feeAddress: keyAddress,
    }), "Mesh"), 0)).toThrow(/Not a GrantDatum/);
  });
});

describe("ProtocolSettings encoding", () => {
  it.each([
    { paused: false, feeBps: 0 },
    { paused: true, feeBps: 100 },
    { paused: false, feeBps: 500 },
  ])("round-trips %o", (config) => {
    const full = { ...config, feeAddress: keyAddress };
    const cbor = serializeData(protocolSettingsToData(full), "Mesh");
    expect(decodeProtocolConfig(deserializeDatum<PlutusJson>(cbor), 0)).toEqual(full);
  });
});

describe("VestingDatum decoding", () => {
  it("reads what the library's encoder writes", () => {
    const vd: VestingDatum = {
      beneficiary: { kind: "key", hash: "01".repeat(28) },
      locker: { kind: "script", hash: "02".repeat(28) },
      vesting: [{ policyId: "", assetName: "", total: 100_000_000n }],
      startTime: 1_700_000_000_000,
      endTime: 1_700_000_000_000 + 30 * DAY,
      recoveryTime: 1_700_000_000_000 + 120 * DAY,
    };
    expect(decodeVestingDatum(serializeData(vestingDatumToData(vd), "Mesh"))).toEqual(vd);
  });
});

describe("amounts", () => {
  it("sums milestones and floors the fee like the validator", () => {
    const total = grantTotal(datum().milestones);
    expect(total).toBe(350_000_000n);
    expect(grantFee(total, 100)).toBe(3_500_000n);
    expect(grantFee(999n, 100)).toBe(9n); // floor(9.99)
    expect(grantFee(total, 0)).toBe(0n);
  });

  it("applies the 1 ada minimum fee floor only to positive ada fees", () => {
    expect(effectiveGrantFee(20_000_000n, 100, ADA_ASSET)).toBe(MIN_FEE_OUTPUT);
    expect(effectiveGrantFee(350_000_000n, 100, ADA_ASSET)).toBe(3_500_000n);
    expect(effectiveGrantFee(20_000_000n, 0, ADA_ASSET)).toBe(0n);
    expect(
      effectiveGrantFee(250_000n, 100, { policyId: "cd".repeat(28), assetName: "74555344" }),
    ).toBe(2_500n);
  });
});

describe("Committee and DAO decoders", () => {
  it("decodes WalletConfig inside a SettingsDatum", () => {
    const wc: WalletConfig = {
      members: ["a1".repeat(28), "b2".repeat(28), "c3".repeat(28)],
      threshold: 2,
    };
    const cbor = serializeData(
      mConStr0([walletConfigToData(wc), mConStr1([]), mConStr1([])]),
      "Mesh",
    );
    expect(decodeCommitteeSettings(cbor)).toEqual(wc);
  });

  it.each([
    { kind: "Draft" as const, cosigningStake: 10n },
    { kind: "Voting" as const },
    { kind: "Tally" as const, votes: [90n, 10n] },
  ])("round-trips ProposalDatum in %o", (status) => {
    const pd: ProposalDatum = {
      thresholds: { create: 10n, cosign: 10n, accept: 10n, vote: 1n, execute: 60n },
      timingConfig: { draftLength: 180_000, votingLength: 300_000, tallyLength: 360_000 },
      startTime: 1_700_000_000_000,
      status,
      results: ["aa".repeat(28), "bb".repeat(28)],
    };
    const cbor = serializeData(proposalDatumToData(pd), "Mesh");
    expect(decodeProposalDatum(cbor)).toEqual(pd);
  });
});

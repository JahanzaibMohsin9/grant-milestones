import { describe, expect, it } from "vitest";

import { getBundledValidators, hasBundledBlueprint } from "./chain.js";
import { committeeCredential, committeeSettingsRef, daoCredential, type CommitteeDeployment } from "./committee.js";
import {
  assertGrantParams,
  type CreateGrantParams,
  GrantContract,
  grantScript,
} from "./contract.js";
import { settingsRefFor, type SettingsDeployment } from "./settings.js";

// Offline: script parameterisation, address derivation and parameter checks
// are pure. They run once the on-chain blueprint has been built.
const bundled = hasBundledBlueprint();

const ZERO_TX = "00".repeat(32);
const KEY = "00".repeat(28);
const DAY = 86_400_000;

const deployment = (outputIndex = 0): SettingsDeployment => ({
  seedUtxo: { txHash: ZERO_TX, outputIndex },
  authKeyHash: KEY,
  applyDelay: 0,
});

function offlineContract(outputIndex = 0): GrantContract {
  return new GrantContract({
    provider: undefined as never,
    wallet: undefined as never,
    network: "preprod",
    settings: settingsRefFor(deployment(outputIndex), 0),
  });
}

const params = (over: Partial<CreateGrantParams> = {}): CreateGrantParams => ({
  grantee: { kind: "key", hash: "01".repeat(28) },
  approver: { kind: "key", hash: "02".repeat(28) },
  milestones: [
    { amount: 100_000_000n, deadline: 1_000 * DAY, termsHash: "aa".repeat(32) },
    { amount: 200_000_000n, deadline: 1_010 * DAY, termsHash: "bb".repeat(32) },
  ],
  vestingDuration: 30 * DAY,
  claimWindow: 90 * DAY,
  reviewPeriod: 7 * DAY,
  ...over,
});

describe("grant scripts", () => {
  it.runIf(bundled)("bundles the grant and both approver validators", () => {
    const { grant, committee, dao } = getBundledValidators();
    expect(grant.length).toBeGreaterThan(0);
    expect(committee.length).toBeGreaterThan(0);
    expect(dao.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)("derives one policy id and script address per deployment", () => {
    const contract = offlineContract();
    expect(contract.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(contract.address.startsWith("addr_test")).toBe(true);
    expect(contract.streamAddress.startsWith("addr_test")).toBe(true);
    // Mint policy and spend validator are one script: the address pays to it.
    expect(contract.address).not.toBe(contract.streamAddress);
  });

  it.runIf(bundled)("binds the grant script to its Settings instance", () => {
    expect(offlineContract(1).policyId).not.toBe(offlineContract(0).policyId);
    const a = grantScript(settingsRefFor(deployment(0), 0));
    const b = grantScript(settingsRefFor(deployment(0), 0));
    expect(a.code).toBe(b.code);
  });

  it.runIf(bundled)("gives each committee its own approver credential", () => {
    const committee = (outputIndex: number): CommitteeDeployment => ({
      ...deployment(outputIndex),
      members: ["a1".repeat(28), "b2".repeat(28)],
      threshold: 2,
    });
    const a = committeeCredential(committee(0), 0);
    expect(a.kind).toBe("script");
    expect(a.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(committeeCredential(committee(1), 0).hash).not.toBe(a.hash);
    // The committee Settings is the plain (untyped) validator: WalletConfig has two fields.
    expect(committeeSettingsRef(committee(0), 0).policyId).not.toBe(
      settingsRefFor(deployment(0), 0).policyId,
    );
  });

  it.runIf(bundled)("derives a unique DAO approver credential per grant id", () => {
    const proposalPolicy = "aa".repeat(28);
    const grantPolicy = offlineContract().policyId;
    const a = daoCredential(proposalPolicy, grantPolicy, "11".repeat(32));
    const b = daoCredential(proposalPolicy, grantPolicy, "22".repeat(32));
    expect(a.kind).toBe("script");
    expect(a.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe("grant parameter checks (W1–W9)", () => {
  it("accepts a well-formed grant", () => {
    expect(() => assertGrantParams(params())).not.toThrow();
  });

  it.each([
    ["no milestones", { milestones: [] }, /1\.\.16 milestones/],
    [
      "17 milestones",
      {
        milestones: Array.from({ length: 17 }, (_, i) => ({
          amount: 5_000_000n,
          deadline: (i + 1) * DAY,
          termsHash: "aa".repeat(32),
        })),
      },
      /1\.\.16 milestones/,
    ],
    [
      "a zero amount",
      { milestones: [{ amount: 0n, deadline: DAY, termsHash: "aa".repeat(32) }] },
      /positive/,
    ],
    [
      "an ada tranche under 2 ada",
      { milestones: [{ amount: 1_000_000n, deadline: DAY, termsHash: "aa".repeat(32) }] },
      /at least 2 ada/,
    ],
    [
      "a short terms hash",
      { milestones: [{ amount: 5_000_000n, deadline: DAY, termsHash: "aa" }] },
      /32 bytes/,
    ],
    [
      "deadlines out of order",
      {
        milestones: [
          { amount: 5_000_000n, deadline: 2 * DAY, termsHash: "aa".repeat(32) },
          { amount: 5_000_000n, deadline: 2 * DAY, termsHash: "bb".repeat(32) },
        ],
      },
      /more than the review period/,
    ],
    [
      "deadlines closer than the review period",
      {
        milestones: [
          { amount: 5_000_000n, deadline: 2 * DAY, termsHash: "aa".repeat(32) },
          { amount: 5_000_000n, deadline: 9 * DAY, termsHash: "bb".repeat(32) },
        ],
      },
      /more than the review period/,
    ],
    ["no vesting duration", { vestingDuration: 0 }, /vestingDuration/],
    ["no claim window", { claimWindow: 0 }, /claimWindow/],
    ["a negative review period", { reviewPeriod: -1 }, /reviewPeriod/],
    ["a token without a policy", { asset: { policyId: "", assetName: "55" } }, /ada \(empty/],
    ["a malformed policy", { asset: { policyId: "abcd", assetName: "" } }, /28-byte policy/],
  ] as const)("refuses %s", (_name, over, error) => {
    expect(() => assertGrantParams(params(over as Partial<CreateGrantParams>))).toThrow(error);
  });

  it("allows token tranches below 2 (the ada floor is for ada only)", () => {
    expect(() =>
      assertGrantParams(
        params({
          asset: { policyId: "cd".repeat(28), assetName: "555344" },
          milestones: [{ amount: 1n, deadline: DAY, termsHash: "aa".repeat(32) }],
        }),
      ),
    ).not.toThrow();
  });
});

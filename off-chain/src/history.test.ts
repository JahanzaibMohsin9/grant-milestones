import { describe, expect, it } from "vitest";

import { ADA_ASSET, type GrantDatum } from "./data.js";
import { classify } from "./history.js";

const key = (h: string) => ({ kind: "key" as const, hash: h.repeat(28) });
const datum = (over: Partial<GrantDatum> = {}): GrantDatum => ({
  grantee: key("aa"),
  approver: key("bb"),
  refundAddress: "addr_test1",
  asset: ADA_ASSET,
  milestones: [
    { amount: 100n, deadline: 1, termsHash: "aa".repeat(32) },
    { amount: 200n, deadline: 2, termsHash: "bb".repeat(32) },
  ],
  approved: 0,
  evidence: null,
  vestingDuration: 1,
  claimWindow: 1,
  reviewPeriod: 1,
  ...over,
});

describe("grant history", () => {
  it("reads a mint as the grant's creation, for its whole total", () => {
    expect(classify(null, datum(), false)).toEqual({ kind: "created", amount: 300n });
  });

  it("reads new evidence", () => {
    expect(classify(datum(), datum({ evidence: "cafe" }), false)).toEqual({
      kind: "evidence",
      evidence: "cafe",
    });
  });

  it("reads an approval as the current milestone's release", () => {
    const after = datum({ approved: 1, milestones: datum().milestones.slice(1) });
    expect(classify(datum({ evidence: "cafe" }), after, true)).toEqual({ kind: "approved", amount: 100n });
  });

  it("reads a burn that pays a stream as the last approval", () => {
    const last = datum({ approved: 1, milestones: datum().milestones.slice(1), evidence: "cafe" });
    expect(classify(last, null, true)).toEqual({ kind: "completed", amount: 200n });
  });

  it("reads a burn without a stream as a clawback of everything left", () => {
    expect(classify(datum(), null, false)).toEqual({ kind: "clawed back", amount: 300n });
  });

  it("ignores a transaction that changes nothing it knows", () => {
    expect(classify(datum(), datum(), false)).toBeNull();
    expect(classify(null, null, false)).toBeNull();
  });
});

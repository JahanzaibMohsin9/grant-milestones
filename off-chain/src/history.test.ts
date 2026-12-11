import { serializeData, stringToHex } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { ADA_ASSET, type GrantDatum, grantDatumToData } from "./data.js";
import { classify, decodeEvidence, grantHistory, type GrantRecord, matchGrantStream } from "./history.js";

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

describe("evidence decoding", () => {
  it("recognizes IPFS CIDs, URLs and opaque hashes", () => {
    const cid = "bafybeicr6gwgmi7v5qrcx3s27ve4ccjqlzyqdkt3i3tkhjqcaav7ahwchu";
    expect(decodeEvidence(stringToHex(cid))).toEqual({
      kind: "ipfs",
      text: cid,
      href: `https://ipfs.io/ipfs/${cid}`,
    });
    const url = "https://example.org/report.pdf";
    expect(decodeEvidence(stringToHex(url))).toEqual({ kind: "url", text: url, href: url });
    expect(decodeEvidence("deadbeef")).toEqual({ kind: "hash", hex: "deadbeef" });
  });
});

describe("grant stream matching", () => {
  const baseDatum = datum({ vestingDuration: 1000, claimWindow: 2000 });
  const record: GrantRecord = {
    grantId: "11".repeat(32),
    asset: ADA_ASSET,
    status: "open",
    events: [{ kind: "approved", txHash: "aa".repeat(32), time: 10_000, amount: 100n }],
    funded: 300n,
    released: 100n,
    returned: 0n,
    locked: 200n,
    datum: baseDatum,
  };
  const validStream = {
    datum: {
      beneficiary: baseDatum.grantee,
      locker: baseDatum.approver,
      vesting: [{ policyId: "", assetName: "", total: 100n }],
      startTime: 10_500,
      endTime: 11_500,
      recoveryTime: 13_500,
    },
  };

  it("matches a stream whose beneficiary, locker, asset, schedule and approval match", () => {
    expect(matchGrantStream(validStream, [record])?.grantId).toBe(record.grantId);
  });

  it("rejects streams with a mismatched locker, asset, schedule or unapproved amount", () => {
    expect(
      matchGrantStream(
        { datum: { ...validStream.datum, locker: key("cc") } },
        [record],
      ),
    ).toBeUndefined();
    expect(
      matchGrantStream(
        { datum: { ...validStream.datum, vesting: [{ policyId: "dd".repeat(28), assetName: "55", total: 100n }] } },
        [record],
      ),
    ).toBeUndefined();
    expect(
      matchGrantStream(
        { datum: { ...validStream.datum, endTime: 99_999 } },
        [record],
      ),
    ).toBeUndefined();
    expect(
      matchGrantStream(
        { datum: { ...validStream.datum, vesting: [{ policyId: "", assetName: "", total: 999n }] } },
        [record],
      ),
    ).toBeUndefined();
    expect(
      matchGrantStream(
        { datum: { ...validStream.datum, startTime: 200_000_000, endTime: 200_001_000, recoveryTime: 200_003_000 } },
        [record],
      ),
    ).toBeUndefined();
  });

  it("reconstructs chronological grant history from a fetcher", async () => {
    const policyId = "11".repeat(28);
    const gid = "22".repeat(32);
    const unit = policyId + gid;
    const streamAddr = "addr_test1vesting";
    const d0 = datum({ refundAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t" });
    const d1 = { ...d0, evidence: "cafe" };
    const d2 = { ...d0, approved: 1, milestones: d0.milestones.slice(1) };
    const enc = (d: GrantDatum) => serializeData(grantDatumToData(d), "Mesh");
    const routes: Record<string, unknown> = {
      [`assets/policy/${policyId}?page=1`]: [{ asset: unit }],
      [`assets/${unit}/transactions?order=asc&page=1`]: [
        { tx_hash: "tx1", block_time: 100 },
        { tx_hash: "tx2", block_time: 200 },
        { tx_hash: "tx3", block_time: 300 },
      ],
      "txs/tx1/utxos": {
        hash: "tx1",
        inputs: [],
        outputs: [{ address: "addr_test1grant", amount: [{ unit, quantity: "1" }], inline_datum: enc(d0) }],
      },
      "txs/tx2/utxos": {
        hash: "tx2",
        inputs: [{ address: "addr_test1grant", amount: [{ unit, quantity: "1" }], inline_datum: enc(d0) }],
        outputs: [{ address: "addr_test1grant", amount: [{ unit, quantity: "1" }], inline_datum: enc(d1) }],
      },
      "txs/tx3/utxos": {
        hash: "tx3",
        inputs: [{ address: "addr_test1grant", amount: [{ unit, quantity: "1" }], inline_datum: enc(d1) }],
        outputs: [
          { address: "addr_test1grant", amount: [{ unit, quantity: "1" }], inline_datum: enc(d2) },
          { address: streamAddr, amount: [{ unit: "lovelace", quantity: "100" }] },
        ],
      },
    };
    const fetcher = {
      get: async (path: string) => {
        if (!(path in routes)) throw new Error(`unexpected ${path}`);
        return routes[path];
      },
    };
    const [rec] = await grantHistory({
      fetcher: fetcher as never,
      policyId,
      networkId: 0,
      streamAddress: streamAddr,
    });
    expect(rec?.grantId).toBe(gid);
    expect(rec?.status).toBe("open");
    expect(rec?.funded).toBe(300n);
    expect(rec?.released).toBe(100n);
    expect(rec?.locked).toBe(200n);
    expect(rec?.events.map((e) => e.kind)).toEqual(["created", "evidence", "approved"]);
  });
});

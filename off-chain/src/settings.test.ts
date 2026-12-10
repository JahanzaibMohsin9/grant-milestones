import { mConStr0, pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { protocolSettingsToData } from "./data.js";
import {
  assertConfig,
  decodeSettings,
  MAX_FEE_BPS,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

// Offline: Settings script derivation and datum encoding are pure.
const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
  authKeyHash: "00".repeat(28),
  applyDelay: 0,
};
const feeAddress = serializeAddressObj(pubKeyAddress("0a".repeat(28)), 0);

describe("ProtocolSettings off-chain", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(settingsRefFor(DEPLOYMENT, 0).policyId);
  });

  it("decodes the current config and a pending change", () => {
    const current = { paused: false, feeBps: 100, feeAddress };
    const next = { paused: true, feeBps: 100, feeAddress };
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsToData(current),
        next: protocolSettingsToData(next),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor, 0).state).toEqual({
      config: current,
      pending: { config: next, applyAfter: 1_700_000_000_000 },
    });
  });

  it("decodes a datum with no pending change", () => {
    const config = { paused: false, feeBps: 0, feeAddress };
    const cbor = serializeData(
      settingsDatumToData({ current: protocolSettingsToData(config), next: null, nextApply: null }),
      "Mesh",
    );
    expect(decodeSettings(cbor, 0).state).toEqual({ config, pending: null });
  });

  it("rejects a value that is not a ProtocolSettings record", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor, 0)).toThrow();
  });

  it("refuses a fee above the validator's 5% cap", () => {
    expect(() => assertConfig({ paused: false, feeBps: MAX_FEE_BPS, feeAddress })).not.toThrow();
    expect(() => assertConfig({ paused: false, feeBps: MAX_FEE_BPS + 1, feeAddress })).toThrow();
    expect(() => assertConfig({ paused: false, feeBps: -1, feeAddress })).toThrow();
  });
});

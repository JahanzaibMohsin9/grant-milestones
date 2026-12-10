import type { GrantAsset } from "grant-milestones-off-chain";

import { deploymentFile } from "./chain";

// Assets a grant can be paid in: ada, plus the tokens the deployment file
// lists (on preprod, the demo's test stablecoin tUSD). Amounts on-chain are
// integers; `decimals` scales them for people.

export type AssetInfo = GrantAsset & { symbol: string; decimals: number };

export const ADA_INFO: AssetInfo = { policyId: "", assetName: "", symbol: "₳", decimals: 6 };

export function knownAssets(): AssetInfo[] {
  const listed = deploymentFile()?.assets ?? {};
  return [
    ADA_INFO,
    ...Object.entries(listed).map(([symbol, a]) => ({ ...a, symbol })),
  ];
}

export const unitOf = (a: GrantAsset) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetName);

export function infoOf(asset: GrantAsset): AssetInfo {
  const found = knownAssets().find((k) => unitOf(k) === unitOf(asset));
  if (found) return found;
  const name = asset.assetName.match(/../g)?.map((h) => String.fromCharCode(parseInt(h, 16))).join("") ?? "";
  const printable = /^[\x20-\x7e]+$/.test(name) ? name : `${asset.policyId.slice(0, 6)}…`;
  return { ...asset, symbol: printable, decimals: 0 };
}

/** A quantity of `asset` for people: "1,250.5 tUSD", "100 ₳". */
export function amount(asset: GrantAsset, quantity: bigint): string {
  const { symbol, decimals } = infoOf(asset);
  const value = Number(quantity) / 10 ** decimals;
  return `${value.toLocaleString(undefined, { maximumFractionDigits: decimals })} ${symbol}`;
}

/** People's units to the integer quantity on-chain. */
export function toQuantity(asset: GrantAsset, text: string): bigint {
  const { decimals } = infoOf(asset);
  return BigInt(Math.round(Number(text || 0) * 10 ** decimals));
}

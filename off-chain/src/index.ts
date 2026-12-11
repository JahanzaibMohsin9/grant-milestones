// Library entry point. Re-exports the framework-agnostic core so the package
// can be imported from a backend or a frontend:
//
//   import { GrantContract, ProtocolSettings } from "grant-milestones-off-chain";
//
// Node-only helpers (reading the environment, building a wallet from a
// mnemonic, persisting the deployment) live behind the
// "grant-milestones-off-chain/node" subpath so they never reach a browser
// bundle.
export type { BuiltTxJSON } from "@meshsdk/core";
export type { Credential, ProposalDatum, ProposalStatus, VestingDatum, WalletConfig } from "@contracts-library/meshjs";
export * from "./chain.js";
export * from "./committee.js";
export * from "./contract.js";
export * from "./data.js";
export * from "./history.js";
export * from "./settings.js";

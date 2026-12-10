use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use grants/types.{ProtocolSettings}

// Reads the protocol configuration from the contracts-library Settings UTxO,
// passed as a reference input. The Settings validator itself is not compiled
// here: it ships precompiled in `@contracts-library/meshjs` (`settings_typed`),
// which the off-chain component uses to launch and update it.

/// Read the settings from the transaction's reference input that holds the
/// settings NFT. Fails if that reference input is missing or malformed.
/// `settings_policy` and `settings_token_name` must come from validator
/// parameters, never from a datum or redeemer.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ProtocolSettings {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings
}

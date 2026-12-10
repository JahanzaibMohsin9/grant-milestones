use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use grants/rules
use grants/types.{Burn, Create, GrantAction, GrantMintAction, GrantParams}

/// The milestone grant: one script that mints each grant's thread token and
/// guards the grant UTxO. See `spec/grants.md`; the rules live in
/// `lib/grants/rules.ak`.
///
/// - `settings_policy` / `settings_token_name`: the contracts-library Settings
///   instance holding `ProtocolSettings` (pause, fee).
/// - `vesting_hash`: the contracts-library linear vesting validator that every
///   approved tranche is paid into.
validator grant(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  vesting_hash: ScriptHash,
) {
  mint(redeemer: GrantMintAction, policy_id: PolicyId, self: Transaction) {
    when redeemer is {
      Create { seed, grant_ix, fee_ix } ->
        rules.validate_create(
          GrantParams { settings_policy, settings_token_name, vesting_hash },
          policy_id,
          seed,
          grant_ix,
          fee_ix,
          self,
        )
      Burn -> rules.validate_burn(policy_id, self)
    }
  }

  spend(
    _datum: Option<Data>,
    redeemer: GrantAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    rules.validate_spend(
      GrantParams { settings_policy, settings_token_name, vesting_hash },
      redeemer,
      own_ref,
      self,
    )
  }

  else(_) {
    fail
  }
}

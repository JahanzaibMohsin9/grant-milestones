//// Approver credentials for grants. Each is a withdraw-0 script: a grant whose
//// `approver` is `Script(hash)` is approved by a transaction that withdraws 0
//// from `hash`, which makes this script run (contracts-library pluggable
//// authorization, `contracts_library/authorization`).

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  placeholder,
}
use contracts_library/dao/proposal/effect
use contracts_library/dao/types.{EndProposal}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types.{WalletConfig} as wallet_types
use contracts_library/withdraw_zero

/// An M-of-N grant committee. Its members and threshold are the smart wallet's
/// `WalletConfig`, held in a contracts-library Settings instance, so the
/// committee can be changed (propose -> apply) without touching any grant.
validator committee_approval(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  withdraw(_redeemer: Data, _account: Credential, self: Transaction) {
    checks.signed_m_of_n(self, settings_policy, settings_token_name)
  }

  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

/// A DAO vote as approver. Runs only in the transaction that closes a
/// contracts-library DAO proposal whose declared winner is this very script.
/// `grant_id` is not read: it makes the script hash unique per grant, so a
/// proposal approving one grant can never authorize another.
validator dao_approval(proposal_policy: PolicyId, _grant_id: AssetName) {
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    effect.am_i_the_winner(proposal_policy, own_hash, self)
  }

  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// --------------------------------------------------------------------- tests

const committee_settings_policy =
  #"1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c"

const committee_settings_name = "committee"

const alice = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

const bob = #"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"

const carol = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const mallory = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

/// The committee's Settings UTxO: a 2-of-3 smart-wallet `WalletConfig`.
fn committee_settings(threshold: Int) -> Input {
  let current: Data = WalletConfig { members: [alice, bob, carol], threshold }
  Input {
    output_reference: OutputReference {
      transaction_id: #"c0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ffeec0ff",
      output_index: 0,
    },
    output: Output {
      address: address.from_script(committee_settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(committee_settings_policy, committee_settings_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn committee_run(signers: List<ByteArray>, threshold: Int) -> Bool {
  committee_approval.withdraw(
    committee_settings_policy,
    committee_settings_name,
    Void,
    Script(#"00"),
    Transaction {
      ..placeholder,
      reference_inputs: [committee_settings(threshold)],
      extra_signatories: signers,
    },
  )
}

test committee_approves_with_two_of_three() {
  committee_run([alice, carol], 2)
}

test committee_approves_with_all_three() {
  committee_run([alice, bob, carol], 2)
}

test committee_refuses_one_of_three() fail {
  committee_run([bob], 2)
}

test committee_refuses_outsiders() fail {
  committee_run([alice, mallory], 2)
}

test committee_refuses_a_duplicated_signature() fail {
  committee_run([alice, alice], 2)
}

test committee_refuses_without_its_settings() fail {
  committee_approval.withdraw(
    committee_settings_policy,
    committee_settings_name,
    Void,
    Script(#"00"),
    Transaction { ..placeholder, extra_signatories: [alice, bob, carol] },
  )
}

test committee_only_accepts_registration() {
  committee_approval.publish(
    committee_settings_policy,
    committee_settings_name,
    Void,
    RegisterCredential { credential: Script(#"00"), deposit: Never },
    placeholder,
  )
}

test committee_refuses_deregistration() fail {
  committee_approval.publish(
    committee_settings_policy,
    committee_settings_name,
    Void,
    UnregisterCredential { credential: Script(#"00"), refund: Never },
    placeholder,
  )
}

const proposal_policy =
  #"d13fe3f4944377704ff01049049e54ad93c3fb5be813390620b19981"

const dao_effect = #"de0ade0ade0ade0ade0ade0ade0ade0ade0ade0ade0ade0ade0ade0a"

const proposal_ref =
  OutputReference {
    transaction_id: #"9090909090909090909090909090909090909090909090909090909090909090",
    output_index: 0,
  }

/// A transaction closing one proposal with the given declared winner.
fn closing(winner: Option<ByteArray>) -> Transaction {
  let end: Data = EndProposal { winner }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: proposal_ref,
        output: Output {
          address: address.from_script(proposal_policy),
          value: assets.from_lovelace(2_000_000)
            |> assets.add(proposal_policy, "proposal-1", 1),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    redeemers: [Pair(Spend(proposal_ref), end)],
  }
}

fn dao_run(tx: Transaction) -> Bool {
  dao_approval.withdraw(
    proposal_policy,
    "grant-a",
    Void,
    Script(dao_effect),
    tx,
  )
}

test dao_approves_when_its_proposal_wins() {
  dao_run(closing(Some(dao_effect)))
}

test dao_refuses_when_another_option_wins() fail {
  dao_run(closing(Some(#"0123")))
}

test dao_refuses_a_poll_closed_without_execution() fail {
  dao_run(closing(None))
}

test dao_refuses_without_a_closing_proposal() fail {
  dao_run(placeholder)
}

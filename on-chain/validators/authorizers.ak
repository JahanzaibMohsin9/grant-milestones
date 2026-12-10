//// Approver credentials for grants. Each is a withdraw-0 script: a grant whose
//// `approver` is `Script(hash)` is approved by a transaction that withdraws 0
//// from `hash`, which makes this script run (contracts-library pluggable
//// authorization, `contracts_library/authorization`).

use aiken/collection/list
use aiken/collection/pairs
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
use grants/types.{Approve, GrantAction} as grant_types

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

/// A DAO vote as approver of one grant. Runs only in the transaction that
/// closes a contracts-library DAO proposal whose declared winner is this very
/// script, and only if that same transaction approves this grant's current
/// milestone. Closing a winning proposal is permissionless, so the win is
/// bound to the one action it was voted for: it cannot be closed without
/// approving (and so thrown away), spent on a clawback, or used as the locker
/// of a vesting stream. `grant_id` also makes the script hash unique per grant.
validator dao_approval(
  proposal_policy: PolicyId,
  grant_policy: PolicyId,
  grant_id: AssetName,
) {
  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    and {
      effect.am_i_the_winner(proposal_policy, own_hash, self),
      approves_grant(grant_policy, grant_id, self),
    }
  }

  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

/// The transaction spends the grant holding `grant_id` with `Approve`.
fn approves_grant(
  grant_policy: PolicyId,
  grant_id: AssetName,
  self: Transaction,
) -> Bool {
  list.any(
    self.inputs,
    fn(input) {
      if assets.quantity_of(input.output.value, grant_policy, grant_id) == 1 {
        when pairs.get_first(self.redeemers, Spend(input.output_reference)) is {
          Some(raw) -> {
            expect action: GrantAction = raw
            when action is {
              Approve { .. } -> True
              _ -> False
            }
          }
          None -> False
        }
      } else {
        False
      }
    },
  )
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

const grant_policy = #"9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a9a"

const grant_ref =
  OutputReference {
    transaction_id: #"6767676767676767676767676767676767676767676767676767676767676767",
    output_index: 1,
  }

/// A grant UTxO holding the thread token `name`.
fn grant_input(name: AssetName) -> Input {
  Input {
    output_reference: grant_ref,
    output: Output {
      address: address.from_script(grant_policy),
      value: assets.from_lovelace(10_000_000)
        |> assets.add(grant_policy, name, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// Closing the proposal, also spending grant "grant-a" with `action`.
fn closing_with(winner: Option<ByteArray>, name: AssetName, action: Data) {
  let tx = closing(winner)
  Transaction {
    ..tx,
    inputs: [grant_input(name), ..tx.inputs],
    redeemers: [Pair(Spend(grant_ref), action), ..tx.redeemers],
  }
}

fn approving(winner: Option<ByteArray>) -> Transaction {
  let approve: Data = Approve { vesting_ix: 0, continuation_ix: 1 }
  closing_with(winner, "grant-a", approve)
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
    grant_policy,
    "grant-a",
    Void,
    Script(dao_effect),
    tx,
  )
}

test dao_approves_when_its_proposal_wins() {
  dao_run(approving(Some(dao_effect)))
}

test dao_refuses_when_another_option_wins() fail {
  dao_run(approving(Some(#"0123")))
}

test dao_refuses_a_poll_closed_without_execution() fail {
  dao_run(approving(None))
}

test dao_refuses_closing_without_approving_the_grant() {
  // Closing a winning proposal on its own would throw the vote away.
  !dao_run(closing(Some(dao_effect)))
}

test dao_refuses_a_clawback() {
  let clawback: Data = grant_types.Clawback { refund_ix: 0 }
  !dao_run(closing_with(Some(dao_effect), "grant-a", clawback))
}

test dao_refuses_a_submission() {
  let submit: Data = grant_types.Submit { evidence: "cid", continuation_ix: 0 }
  !dao_run(closing_with(Some(dao_effect), "grant-a", submit))
}

test dao_refuses_approving_another_grant() {
  let approve: Data = Approve { vesting_ix: 0, continuation_ix: 1 }
  !dao_run(closing_with(Some(dao_effect), "grant-b", approve))
}

test dao_refuses_without_a_closing_proposal() fail {
  dao_run(placeholder)
}

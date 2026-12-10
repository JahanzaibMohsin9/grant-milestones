//// Tests for `grants/rules`, one block per action of `spec/grants.md`.
//// Each failing test starts from a valid transaction and breaks one rule.
//// Property tests (`via`) check the timing and conservation invariants over
//// generated inputs.

use aiken/collection/list
use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Inline, VerificationKey}
use cardano/assets.{add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use grants/rules
use grants/test_kit.{
  ada, advanced, approve_tx, approve_tx_for, approver_key, at, clawback_tx_at,
  committee, create_tx, day, fee_output, gid, grant_datum, grant_input,
  grant_output, grant_ref, grantee_key, hour, junk, key_address,
  last_milestone_datum, now, own_policy, params, refund_of, replace_output, seed,
  settings_input, stranger_key, stream_output, submit_tx, terms, usd_datum,
  with_evidence, with_outputs, with_withdrawal,
}
use grants/types.{Approve, Clawback, GrantAction, GrantDatum, Milestone, Submit}

// ===================================================================== create

fn run_create(tx: Transaction) -> Bool {
  rules.validate_create(params(), own_policy, seed(), 0, 1, tx)
}

/// Create with the grant output's datum swapped for `datum`.
fn create_with_datum(datum: GrantDatum) -> Transaction {
  create_tx() |> replace_output(0, grant_output(datum))
}

test create_succeeds() {
  run_create(create_tx())
}

test create_succeeds_with_zero_fee_and_no_fee_output() {
  run_create(
    Transaction {
      ..create_tx(),
      reference_inputs: [settings_input(False, 0)],
      outputs: [grant_output(grant_datum())],
    },
  )
}

test create_succeeds_for_a_stablecoin_grant() {
  let datum = usd_datum()
  let fee = Output {
    ..fee_output(2 * ada),
    value: from_lovelace(2 * ada)
      |> add(datum.asset_policy, datum.asset_name, 6 * ada),
  }
  run_create(create_tx() |> with_outputs([grant_output(datum), fee]))
}

test create_fails_without_spending_the_seed() fail {
  run_create(Transaction { ..create_tx(), inputs: [] })
}

test create_fails_minting_two_thread_tokens() fail {
  run_create(
    Transaction { ..create_tx(), mint: from_asset(own_policy, gid(), 2) },
  )
}

test create_fails_minting_a_foreign_token_name() fail {
  run_create(
    Transaction { ..create_tx(), mint: from_asset(own_policy, "chosen", 1) },
  )
}

test create_fails_minting_a_second_name() fail {
  run_create(
    Transaction {
      ..create_tx(),
      mint: from_asset(own_policy, gid(), 1) |> add(own_policy, "extra", 1),
    },
  )
}

test create_fails_with_no_milestones() fail {
  run_create(create_with_datum(GrantDatum { ..grant_datum(), milestones: [] }))
}

test create_fails_with_a_zero_amount() fail {
  let datum = grant_datum()
  expect [_, b, c] = datum.milestones
  run_create(
    create_with_datum(
      GrantDatum {
        ..datum,
        milestones: [
          Milestone { amount: 0, deadline: now + day, terms_hash: terms(1) },
          b,
          c,
        ],
      },
    ),
  )
}

test create_fails_with_unordered_deadlines() fail {
  let datum = grant_datum()
  expect [a, b, c] = datum.milestones
  run_create(create_with_datum(GrantDatum { ..datum, milestones: [b, a, c] }))
}

test create_fails_with_deadlines_closer_than_the_review_period() fail {
  // 10 days apart with a 10-day review: approving milestone 1 late could leave
  // no time to submit milestone 2.
  run_create(
    create_with_datum(GrantDatum { ..grant_datum(), review_period: 10 * day }),
  )
}

test create_succeeds_with_deadlines_just_past_the_review_period() {
  run_create(
    create_with_datum(
      GrantDatum { ..grant_datum(), review_period: 10 * day - 1 },
    ),
  )
}

test create_fails_with_a_short_terms_hash() fail {
  let datum = grant_datum()
  expect [a, b, c] = datum.milestones
  run_create(
    create_with_datum(
      GrantDatum {
        ..datum,
        milestones: [Milestone { ..a, terms_hash: #"00" }, b, c],
      },
    ),
  )
}

test create_fails_with_preapproved_milestones() fail {
  run_create(create_with_datum(GrantDatum { ..grant_datum(), approved: 1 }))
}

test create_fails_with_preset_evidence() fail {
  run_create(create_with_datum(with_evidence(grant_datum())))
}

test create_fails_with_zero_vesting_duration() fail {
  run_create(
    create_with_datum(GrantDatum { ..grant_datum(), vesting_duration: 0 }),
  )
}

test create_fails_with_zero_claim_window() fail {
  run_create(create_with_datum(GrantDatum { ..grant_datum(), claim_window: 0 }))
}

test create_fails_with_a_named_ada_asset() fail {
  run_create(create_with_datum(GrantDatum { ..grant_datum(), asset_name: "x" }))
}

test create_fails_when_underfunded() fail {
  let out = grant_output(grant_datum())
  run_create(
    create_tx()
      |> replace_output(
          0,
          Output {
            ..out,
            value: from_lovelace(599 * ada) |> add(own_policy, gid(), 1),
          },
        ),
  )
}

test create_fails_without_the_thread_token_in_the_grant() fail {
  let out = grant_output(grant_datum())
  run_create(
    create_tx()
      |> replace_output(0, Output { ..out, value: from_lovelace(600 * ada) }),
  )
}

test create_fails_with_junk_tokens_in_the_grant() fail {
  let out = grant_output(grant_datum())
  run_create(
    create_tx()
      |> replace_output(
          0,
          Output { ..out, value: assets.merge(out.value, junk()) },
        ),
  )
}

test create_fails_with_a_reference_script() fail {
  let out = grant_output(grant_datum())
  run_create(
    create_tx()
      |> replace_output(0, Output { ..out, reference_script: Some(own_policy) }),
  )
}

test create_fails_at_another_address() fail {
  let out = grant_output(grant_datum())
  run_create(
    create_tx()
      |> replace_output(0, Output { ..out, address: key_address(stranger_key) }),
  )
}

test create_fails_while_paused() fail {
  run_create(
    Transaction { ..create_tx(), reference_inputs: [settings_input(True, 100)] },
  )
}

test create_fails_without_settings() fail {
  run_create(Transaction { ..create_tx(), reference_inputs: [] })
}

test create_fails_with_a_short_fee() fail {
  run_create(create_tx() |> replace_output(1, fee_output(5 * ada)))
}

test create_fails_paying_the_fee_elsewhere() fail {
  run_create(
    create_tx()
      |> replace_output(
          1,
          Output { ..fee_output(6 * ada), address: key_address(stranger_key) },
        ),
  )
}

test create_fails_above_the_fee_cap() fail {
  // 6% in Settings: refused even though the funder pays it.
  run_create(
    Transaction {
      ..create_tx(),
      reference_inputs: [settings_input(False, 600)],
      outputs: [grant_output(grant_datum()), fee_output(36 * ada)],
    },
  )
}

test create_fails_for_a_grant_paid_in_its_own_tokens() fail {
  run_create(
    create_with_datum(
      GrantDatum {
        ..grant_datum(),
        asset_policy: own_policy,
        asset_name: gid(),
      },
    ),
  )
}

// ======================================================================= burn

test burn_succeeds_burning_only() {
  rules.validate_burn(
    own_policy,
    Transaction { ..create_tx(), mint: from_asset(own_policy, gid(), -1) },
  )
}

test burn_fails_when_minting() {
  !rules.validate_burn(
    own_policy,
    Transaction {
      ..create_tx(),
      mint: from_asset(own_policy, gid(), -1) |> add(own_policy, "new", 1),
    },
  )
}

test burn_fails_with_nothing_burned() {
  !rules.validate_burn(
    own_policy,
    Transaction { ..create_tx(), mint: assets.zero },
  )
}

// ===================================================================== submit

const report = "ipfs://bafy-milestone-report"

fn run_spend(tx: Transaction, action: GrantAction) -> Bool {
  rules.validate_spend(params(), action, grant_ref(), tx)
}

fn submit(tx: Transaction) -> Bool {
  run_spend(tx, Submit { evidence: report, continuation_ix: 0 })
}

test submit_succeeds() {
  submit(submit_tx(report))
}

test submit_succeeds_while_paused() {
  // Submit never reads Settings.
  submit(
    Transaction {
      ..submit_tx(report),
      reference_inputs: [settings_input(True, 100)],
    },
  )
}

test submit_fails_without_the_grantee() fail {
  submit(Transaction { ..submit_tx(report), extra_signatories: [stranger_key] })
}

test submit_fails_signed_by_the_approver_only() fail {
  submit(Transaction { ..submit_tx(report), extra_signatories: [approver_key] })
}

test submit_fails_after_the_deadline() fail {
  submit(submit_tx(report) |> at(now + 10 * day - hour, now + 10 * day + 1))
}

test submit_succeeds_right_at_the_deadline() {
  submit(submit_tx(report) |> at(now + 10 * day - hour, now + 10 * day))
}

test submit_fails_with_empty_evidence() fail {
  run_spend(submit_tx(""), Submit { evidence: "", continuation_ix: 0 })
}

test submit_fails_with_oversized_evidence() fail {
  let big = #"00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ff"
  run_spend(submit_tx(big), Submit { evidence: big, continuation_ix: 0 })
}

test submit_fails_if_the_datum_is_tampered() fail {
  // The grantee tries to also move the deadline of the current milestone.
  let datum = grant_datum()
  expect [a, b, c] = datum.milestones
  let forged = GrantDatum {
    ..datum,
    milestones: [Milestone { ..a, deadline: a.deadline + 100 * day }, b, c],
    evidence: Some(report),
  }
  submit(submit_tx(report) |> replace_output(0, grant_output(forged)))
}

test submit_fails_if_the_grantee_redirects_refunds() fail {
  let forged = GrantDatum {
    ..grant_datum(),
    refund_address: key_address(grantee_key),
    evidence: Some(report),
  }
  submit(submit_tx(report) |> replace_output(0, grant_output(forged)))
}

test submit_fails_if_value_leaves() fail {
  let out = grant_output(with_evidence(grant_datum()))
  submit(
    submit_tx(report)
      |> replace_output(
          0,
          Output {
            ..out,
            value: from_lovelace(1 * ada) |> add(own_policy, gid(), 1),
          },
        ),
  )
}

test submit_fails_moving_the_grant_to_another_stake_key() fail {
  let out = grant_output(with_evidence(grant_datum()))
  submit(
    submit_tx(report)
      |> replace_output(
          0,
          Output {
            ..out,
            address: Address {
              ..out.address,
              stake_credential: Some(Inline(VerificationKey(grantee_key))),
            },
          },
        ),
  )
}

test submit_fails_spending_two_grants_at_once() fail {
  // S2: one grant per transaction.
  let tx = submit_tx(report)
  let other = transaction.Input {
    ..grant_input(grant_datum()),
    output_reference: transaction.OutputReference {
      ..grant_ref(),
      output_index: 1,
    },
  }
  submit(Transaction { ..tx, inputs: [other, ..tx.inputs] })
}

// ==================================================================== approve

fn approve(tx: Transaction) -> Bool {
  run_spend(tx, Approve { vesting_ix: 0, continuation_ix: 1 })
}

test approve_succeeds() {
  approve(approve_tx())
}

test approve_succeeds_for_a_stablecoin_grant() {
  approve(approve_tx_for(with_evidence(usd_datum())))
}

test approve_succeeds_on_the_last_milestone_and_burns() {
  approve(approve_tx_for(last_milestone_datum()))
}

test approve_succeeds_after_the_deadline() {
  // Within the review period after the deadline, the approver may still decide.
  let late = now + 15 * day
  approve(
    approve_tx()
      |> at(late, late + hour)
      |> replace_output(
          0,
          stream_output(with_evidence(grant_datum()), 100 * ada, late),
        ),
  )
}

test approve_fails_on_the_last_milestone_without_burning() fail {
  approve(
    Transaction { ..approve_tx_for(last_milestone_datum()), mint: assets.zero },
  )
}

test approve_fails_without_the_approver() fail {
  approve(Transaction { ..approve_tx(), extra_signatories: [grantee_key] })
}

test approve_fails_after_the_review_period() fail {
  // The decision window is closed (deadline + 7 days review): only Clawback.
  let late = now + 17 * day
  approve(
    approve_tx()
      |> at(late - hour + 1, late + 1)
      |> replace_output(
          0,
          stream_output(with_evidence(grant_datum()), 100 * ada, late),
        ),
  )
}

test approve_succeeds_at_the_end_of_the_review_period() {
  let late = now + 17 * day
  approve(
    approve_tx()
      |> at(late - hour, late)
      |> replace_output(
          0,
          stream_output(with_evidence(grant_datum()), 100 * ada, late),
        ),
  )
}

test approve_succeeds_while_paused() {
  // Pausing stops new grants only; it can never run out a live grant's clock.
  approve(
    Transaction {
      ..approve_tx(),
      reference_inputs: [settings_input(True, 100)],
    },
  )
}

test approve_succeeds_without_settings() {
  approve(Transaction { ..approve_tx(), reference_inputs: [] })
}

test approve_fails_spending_a_vesting_utxo() fail {
  // An existing stream spent alongside could take the new tranche as its
  // "continuation" and be released unvested.
  let tx = approve_tx()
  let stream = stream_output(with_evidence(grant_datum()), 100 * ada, now)
  let old = Input {
    output_reference: OutputReference {
      transaction_id: #"5151515151515151515151515151515151515151515151515151515151515151",
      output_index: 0,
    },
    output: stream,
  }
  approve(Transaction { ..tx, inputs: [old, ..tx.inputs] })
}

test approve_fails_without_evidence() fail {
  approve(approve_tx_for(grant_datum()))
}

test approve_fails_with_an_unbounded_range() fail {
  approve(Transaction { ..approve_tx(), validity_range: interval.after(now) })
}

test approve_fails_with_a_range_wider_than_a_day() fail {
  approve(approve_tx() |> at(now, now + day + 1))
}

test approve_fails_with_a_stream_starting_before_the_range() fail {
  let datum = with_evidence(grant_datum())
  approve(
    approve_tx() |> replace_output(0, stream_output(datum, 100 * ada, now - 1)),
  )
}

test approve_fails_with_a_stream_starting_after_the_range() fail {
  let datum = with_evidence(grant_datum())
  approve(
    approve_tx()
      |> replace_output(0, stream_output(datum, 100 * ada, now + hour + 1)),
  )
}

test approve_fails_streaming_to_someone_else() fail {
  let datum = with_evidence(grant_datum())
  let thief = GrantDatum { ..datum, grantee: VerificationKey(stranger_key) }
  approve(
    approve_tx() |> replace_output(0, stream_output(thief, 100 * ada, now)),
  )
}

test approve_fails_with_a_shorter_stream() fail {
  let datum = with_evidence(grant_datum())
  let fast = GrantDatum { ..datum, vesting_duration: 1 }
  approve(
    approve_tx() |> replace_output(0, stream_output(fast, 100 * ada, now)),
  )
}

test approve_fails_with_an_early_recovery_time() fail {
  let datum = with_evidence(grant_datum())
  let early = GrantDatum { ..datum, claim_window: 1 }
  approve(
    approve_tx() |> replace_output(0, stream_output(early, 100 * ada, now)),
  )
}

test approve_fails_with_an_underfunded_stream() fail {
  let datum = with_evidence(grant_datum())
  let out = stream_output(datum, 100 * ada, now)
  approve(
    approve_tx()
      |> replace_output(0, Output { ..out, value: from_lovelace(99 * ada) }),
  )
}

test approve_fails_with_a_stream_datum_listing_a_smaller_total() fail {
  // Locking 100 ada but only scheduling 50: the rest would be claimable at once.
  let datum = with_evidence(grant_datum())
  let out = stream_output(datum, 50 * ada, now)
  approve(
    approve_tx()
      |> replace_output(0, Output { ..out, value: from_lovelace(100 * ada) }),
  )
}

test approve_fails_with_junk_in_the_stream() fail {
  let datum = with_evidence(grant_datum())
  let out = stream_output(datum, 100 * ada, now)
  approve(
    approve_tx()
      |> replace_output(
          0,
          Output { ..out, value: assets.merge(out.value, junk()) },
        ),
  )
}

test approve_fails_with_a_staked_stream_address() fail {
  let datum = with_evidence(grant_datum())
  let out = stream_output(datum, 100 * ada, now)
  approve(
    approve_tx()
      |> replace_output(
          0,
          Output {
            ..out,
            address: Address {
              ..out.address,
              stake_credential: Some(Inline(VerificationKey(approver_key))),
            },
          },
        ),
  )
}

test approve_fails_paying_a_lookalike_vesting_script() fail {
  let datum = with_evidence(grant_datum())
  let out = stream_output(datum, 100 * ada, now)
  approve(
    approve_tx()
      |> replace_output(
          0,
          Output { ..out, address: address.from_script(own_policy) },
        ),
  )
}

test approve_fails_skipping_the_milestone_bookkeeping() fail {
  // The continuation keeps all three milestones: the next approval would pay
  // milestone 1 again.
  let datum = with_evidence(grant_datum())
  let cont = grant_output(GrantDatum { ..datum, evidence: None })
  approve(approve_tx() |> replace_output(1, cont))
}

test approve_fails_reusing_the_evidence() fail {
  let datum = with_evidence(grant_datum())
  let cont = grant_output(
    GrantDatum { ..advanced(datum), evidence: datum.evidence },
  )
  approve(approve_tx() |> replace_output(1, cont))
}

test approve_fails_releasing_two_tranches() fail {
  let datum = with_evidence(grant_datum())
  let cont = grant_output(advanced(datum))
  approve(
    approve_tx()
      |> replace_output(
          1,
          Output {
            ..cont,
            value: from_lovelace(300 * ada) |> add(own_policy, gid(), 1),
          },
        ),
  )
}

test approve_fails_leaking_stablecoins() fail {
  let datum = with_evidence(usd_datum())
  let cont = grant_output(advanced(datum))
  approve(
    approve_tx_for(datum)
      |> replace_output(
          1,
          Output {
            ..cont,
            value: from_lovelace(2 * ada)
              |> add(datum.asset_policy, datum.asset_name, 499 * ada)
              |> add(own_policy, gid(), 1),
          },
        ),
  )
}

test approve_fails_dropping_the_thread_token() fail {
  let datum = with_evidence(grant_datum())
  let cont = grant_output(advanced(datum))
  approve(
    approve_tx()
      |> replace_output(1, Output { ..cont, value: from_lovelace(500 * ada) }),
  )
}

test approve_succeeds_with_a_script_approver() {
  // A committee (or DAO) approver authorizes by running as a withdraw-0.
  let datum = GrantDatum {
    ..with_evidence(grant_datum()),
    approver: committee(),
  }
  approve(
    Transaction { ..approve_tx_for(datum), extra_signatories: [] }
      |> with_withdrawal(committee()),
  )
}

test approve_fails_with_a_script_approver_that_did_not_run() fail {
  let datum = GrantDatum {
    ..with_evidence(grant_datum()),
    approver: committee(),
  }
  approve(
    Transaction { ..approve_tx_for(datum), extra_signatories: [approver_key] },
  )
}

// =================================================================== clawback

fn clawback(tx: Transaction) -> Bool {
  run_spend(tx, Clawback { refund_ix: 0 })
}

const deadline = now + 10 * day

test clawback_succeeds_after_a_missed_deadline() {
  clawback(clawback_tx_at(grant_datum(), deadline + 1))
}

test clawback_succeeds_while_paused() {
  clawback(
    Transaction {
      ..clawback_tx_at(grant_datum(), deadline + 1),
      reference_inputs: [settings_input(True, 100)],
    },
  )
}

test clawback_fails_at_the_deadline() fail {
  clawback(clawback_tx_at(grant_datum(), deadline))
}

test clawback_fails_during_the_review_period() fail {
  // Evidence came in: the approver must wait out the review period too.
  clawback(clawback_tx_at(with_evidence(grant_datum()), deadline + 7 * day))
}

test clawback_succeeds_after_the_review_period() {
  clawback(clawback_tx_at(with_evidence(grant_datum()), deadline + 7 * day + 1))
}

test clawback_succeeds_submitted_by_anyone() {
  // After the window nothing else can happen to the funds, so anyone may
  // return them: a lost approver key never strands a grant.
  clawback(
    Transaction {
      ..clawback_tx_at(grant_datum(), deadline + 1),
      extra_signatories: [],
    },
  )
}

test clawback_succeeds_for_a_stablecoin_grant() {
  clawback(clawback_tx_at(usd_datum(), deadline + 1))
}

test clawback_fails_without_the_grant_tag() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  clawback(tx |> replace_output(0, Output { ..refund, datum: NoDatum }))
}

test clawback_fails_tagged_for_another_grant() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  let other: Data = #"00"
  clawback(
    tx |> replace_output(0, Output { ..refund, datum: InlineDatum(other) }),
  )
}

test clawback_fails_with_junk_in_the_refund() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  clawback(
    tx
      |> replace_output(
          0,
          Output { ..refund, value: assets.merge(refund.value, junk()) },
        ),
  )
}

test clawback_fails_with_a_reference_script() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  clawback(
    tx |> replace_output(0, Output { ..refund, reference_script: Some(#"00") }),
  )
}

test clawback_fails_keeping_the_min_ada() fail {
  // A stablecoin grant's ada goes home too, not to whoever builds the tx.
  let tx = clawback_tx_at(usd_datum(), deadline + 1)
  clawback(
    tx
      |> replace_output(
          0,
          refund_of(
            from_lovelace(1 * ada)
              |> add(test_kit.usd_policy, test_kit.usd_name, 600 * ada),
          ),
        ),
  )
}

test clawback_fails_to_another_address() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  clawback(
    tx
      |> replace_output(
          0,
          Output { ..refund, address: key_address(approver_key) },
        ),
  )
}

test clawback_fails_short() fail {
  let tx = clawback_tx_at(grant_datum(), deadline + 1)
  expect [refund] = tx.outputs
  clawback(
    tx
      |> replace_output(0, Output { ..refund, value: from_lovelace(599 * ada) }),
  )
}

test clawback_fails_without_burning() fail {
  clawback(
    Transaction {
      ..clawback_tx_at(grant_datum(), deadline + 1),
      mint: assets.zero,
    },
  )
}

test clawback_fails_without_a_lower_bound() fail {
  clawback(
    Transaction {
      ..clawback_tx_at(grant_datum(), deadline + 1),
      validity_range: interval.before(deadline + day),
    },
  )
}

// ================================================================= properties

fn any_time_before_deadline() -> Fuzzer<Int> {
  fuzz.int_between(now - 365 * day, deadline)
}

fn any_time_in_review() -> Fuzzer<Int> {
  fuzz.int_between(deadline, deadline + 7 * day)
}

fn any_time_after_expiry() -> Fuzzer<Int> {
  fuzz.int_between(deadline + 1, deadline + 3650 * day)
}

fn up_to_a_year() -> Fuzzer<Int> {
  fuzz.int_between(1, 365 * day)
}

fn any_leak() -> Fuzzer<Int> {
  fuzz.int_between(1, 500 * ada)
}

fn any_time_in_range() -> Fuzzer<Int> {
  fuzz.int_between(now, now + hour)
}

fn any_amounts() -> Fuzzer<List<Int>> {
  fuzz.list_between(fuzz.int_between(1, 1_000_000_000), 1, 16)
}

fn too_many() -> Fuzzer<Int> {
  fuzz.int_between(17, 40)
}

/// I2: before the deadline, no clawback, whatever the time.
test prop_no_clawback_before_deadline(t via any_time_before_deadline()) fail {
  clawback(clawback_tx_at(grant_datum(), t))
}

/// I2 with evidence: the review period always applies.
test prop_no_clawback_during_review(t via any_time_in_review()) fail {
  clawback(clawback_tx_at(with_evidence(grant_datum()), t))
}

/// Clawback is always possible once the grant has expired.
test prop_clawback_after_expiry(t via any_time_after_expiry()) {
  clawback(clawback_tx_at(grant_datum(), t))
}

/// Late submissions are always refused.
test prop_no_late_submission(late via up_to_a_year()) fail {
  submit(submit_tx(report) |> at(deadline - hour, deadline + late))
}

/// I1: any continuation holding less than the remaining total is refused.
test prop_approve_conserves_value(leak via any_leak()) fail {
  let datum = with_evidence(grant_datum())
  let cont = grant_output(advanced(datum))
  approve(
    approve_tx()
      |> replace_output(
          1,
          Output {
            ..cont,
            value: from_lovelace(500 * ada - leak) |> add(own_policy, gid(), 1),
          },
        ),
  )
}

/// I5: the stream's start time must sit inside the validity range.
test prop_stream_start_pinned(offset via up_to_a_year()) fail {
  let datum = with_evidence(grant_datum())
  approve(
    approve_tx()
      |> replace_output(0, stream_output(datum, 100 * ada, now + hour + offset)),
  )
}

/// I5: any start inside the range is accepted.
test prop_stream_start_in_range(start via any_time_in_range()) {
  let datum = with_evidence(grant_datum())
  approve(
    approve_tx() |> replace_output(0, stream_output(datum, 100 * ada, start)),
  )
}

/// Total is the sum of amounts, for any list of positive amounts.
test prop_total_is_the_sum(amounts via any_amounts()) {
  let ms = list.indexed_map(
    amounts,
    fn(i, a) {
      Milestone { amount: a, deadline: now + i, terms_hash: terms(i) }
    },
  )
  rules.total(ms) == list.foldl(amounts, 0, fn(a, acc) { a + acc }) && rules.milestones_well_formed(
    ms,
    0,
  )
}

/// More than `max_milestones` milestones is never well-formed.
test prop_too_many_milestones(n via too_many()) {
  let ms = list.map(
    list.range(1, n),
    fn(i) { Milestone { amount: ada, deadline: now + i, terms_hash: terms(i) } },
  )
  !rules.datum_well_formed(GrantDatum { ..grant_datum(), milestones: ms })
}

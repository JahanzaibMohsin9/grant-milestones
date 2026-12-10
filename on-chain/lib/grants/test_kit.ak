//// Fixtures for the grant tests: a canonical grant, its Settings instance and
//// builders for each transaction in `spec/grants.md`. Tests start from a valid
//// transaction and break exactly one thing.

use aiken/collection/list
use aiken/interval.{Finite, Interval, IntervalBound}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId, add, from_asset, from_lovelace}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use grants/rules
use grants/types.{
  GrantDatum, GrantParams, Milestone, ProtocolConfig, ProtocolSettings,
}

// ------------------------------------------------------------ identities

pub const own_policy: PolicyId =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const vesting_hash: PolicyId =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

pub const settings_policy: PolicyId =
  #"11111111111111111111111111111111111111111111111111111111"

pub const settings_token_name: AssetName = "settings"

pub const grantee_key =
  #"01010101010101010101010101010101010101010101010101010101"

pub const approver_key =
  #"02020202020202020202020202020202020202020202020202020202"

pub const funder_key =
  #"03030303030303030303030303030303030303030303030303030303"

pub const operator_key =
  #"04040404040404040404040404040404040404040404040404040404"

pub const stranger_key =
  #"05050505050505050505050505050505050505050505050505050505"

pub const usd_policy: PolicyId =
  #"0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d"

pub const usd_name: AssetName = "USDM"

pub const junk_policy: PolicyId =
  #"0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e"

pub const ada = 1_000_000

pub const day = 86_400_000

/// The default validity range of a test transaction: one hour, starting at
/// `now`.
pub const now = 1_700_000_000_000

pub const hour = 3_600_000

pub fn params() -> GrantParams {
  GrantParams { settings_policy, settings_token_name, vesting_hash }
}

pub fn key_address(key: ByteArray) -> Address {
  address.from_verification_key(key)
}

pub fn grant_address() -> Address {
  address.from_script(own_policy)
}

pub fn vesting_address() -> Address {
  address.from_script(vesting_hash)
}

pub fn fee_address() -> Address {
  key_address(operator_key)
}

pub fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed5eed",
    output_index: 0,
  }
}

pub fn gid() -> AssetName {
  rules.grant_id(seed())
}

pub fn grant_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a6a",
    output_index: 0,
  }
}

/// A distinct 32-byte terms hash per milestone.
pub fn terms(n: Int) -> ByteArray {
  // 31 bytes ("terms" x 6 + 0x00), plus one leading byte.
  bytearray.push(
    #"7465726d737465726d737465726d737465726d737465726d737465726d7300",
    n,
  )
}

// ---------------------------------------------------------------- grants

/// Three milestones of 100, 200 and 300 ada, ten days apart, starting ten days
/// after `now`.
pub fn milestones() -> List<Milestone> {
  [
    Milestone {
      amount: 100 * ada,
      deadline: now + 10 * day,
      terms_hash: terms(1),
    },
    Milestone {
      amount: 200 * ada,
      deadline: now + 20 * day,
      terms_hash: terms(2),
    },
    Milestone {
      amount: 300 * ada,
      deadline: now + 30 * day,
      terms_hash: terms(3),
    },
  ]
}

pub fn grant_datum() -> GrantDatum {
  GrantDatum {
    grantee: VerificationKey(grantee_key),
    approver: VerificationKey(approver_key),
    refund_address: key_address(funder_key),
    asset_policy: "",
    asset_name: "",
    milestones: milestones(),
    approved: 0,
    evidence: None,
    vesting_duration: 30 * day,
    claim_window: 90 * day,
    review_period: 7 * day,
  }
}

/// The same grant, paid in a stablecoin.
pub fn usd_datum() -> GrantDatum {
  GrantDatum { ..grant_datum(), asset_policy: usd_policy, asset_name: usd_name }
}

pub fn with_evidence(datum: GrantDatum) -> GrantDatum {
  GrantDatum { ..datum, evidence: Some("ipfs://bafy-milestone-report") }
}

pub fn thread_token() -> Assets {
  from_asset(own_policy, gid(), 1)
}

/// What a grant UTxO holds: its remaining total in the grant asset, min-ada
/// for token grants, and the thread token.
pub fn grant_value(datum: GrantDatum) -> Assets {
  let total = rules.total(datum.milestones)
  let base = if datum.asset_policy == "" {
    from_lovelace(total)
  } else {
    from_lovelace(2 * ada) |> add(datum.asset_policy, datum.asset_name, total)
  }
  base |> assets.merge(thread_token())
}

pub fn grant_output(datum: GrantDatum) -> Output {
  Output {
    address: grant_address(),
    value: grant_value(datum),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn grant_input(datum: GrantDatum) -> Input {
  Input { output_reference: grant_ref(), output: grant_output(datum) }
}

pub fn wallet_input(ref: OutputReference, key: ByteArray) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: key_address(key),
      value: from_lovelace(5_000 * ada),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

// -------------------------------------------------------------- settings

pub fn config(paused: Bool, fee_bps: Int) -> ProtocolConfig {
  ProtocolConfig { paused, fee_bps, fee_address: fee_address() }
}

pub fn settings_input(paused: Bool, fee_bps: Int) -> Input {
  let current: Data = ProtocolSettings { config: config(paused, fee_bps) }
  Input {
    output_reference: OutputReference {
      transaction_id: #"5e775e775e775e775e775e775e775e775e775e775e775e775e775e775e775e77",
      output_index: 0,
    },
    output: Output {
      address: address.from_script(settings_policy),
      value: from_lovelace(2 * ada)
        |> add(settings_policy, settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

// ------------------------------------------------------------- validity

pub fn range(lo: Int, hi: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lo), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(hi), is_inclusive: True },
  }
}

pub fn at(tx: Transaction, lo: Int, hi: Int) -> Transaction {
  Transaction { ..tx, validity_range: range(lo, hi) }
}

pub fn signed_by(tx: Transaction, key: ByteArray) -> Transaction {
  Transaction { ..tx, extra_signatories: [key, ..tx.extra_signatories] }
}

pub fn with_outputs(tx: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..tx, outputs }
}

pub fn replace_output(tx: Transaction, ix: Int, out: Output) -> Transaction {
  Transaction {
    ..tx,
    outputs: list.indexed_map(
      tx.outputs,
      fn(i, o) {
        if i == ix {
          out
        } else {
          o
        }
      },
    ),
  }
}

// ---------------------------------------------------------- create tx

pub fn fee_output(amount: Int) -> Output {
  Output {
    address: fee_address(),
    value: from_lovelace(amount),
    datum: NoDatum,
    reference_script: None,
  }
}

/// Create the canonical ada grant (600 ada) with a 1% fee (6 ada).
pub fn create_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(seed(), funder_key)],
    reference_inputs: [settings_input(False, 100)],
    outputs: [grant_output(grant_datum()), fee_output(6 * ada)],
    mint: thread_token(),
    extra_signatories: [funder_key],
  }
}

// ---------------------------------------------------------- submit tx

pub fn submit_tx(evidence: ByteArray) -> Transaction {
  let datum = grant_datum()
  Transaction {
    ..placeholder,
    inputs: [grant_input(datum)],
    outputs: [grant_output(GrantDatum { ..datum, evidence: Some(evidence) })],
    extra_signatories: [grantee_key],
  }
    |> at(now, now + hour)
}

// --------------------------------------------------------- approve tx

pub fn stream_datum(datum: GrantDatum, amount: Int, start: Int) -> VestingDatum {
  VestingDatum {
    beneficiary: datum.grantee,
    locker: datum.approver,
    vesting: [
      VestedAsset {
        policy: datum.asset_policy,
        name: datum.asset_name,
        total: amount,
      },
    ],
    start_time: start,
    end_time: start + datum.vesting_duration,
    recovery_time: start + datum.vesting_duration + datum.claim_window,
  }
}

pub fn stream_output(datum: GrantDatum, amount: Int, start: Int) -> Output {
  let value = if datum.asset_policy == "" {
    from_lovelace(amount)
  } else {
    from_lovelace(2 * ada) |> add(datum.asset_policy, datum.asset_name, amount)
  }
  Output {
    address: vesting_address(),
    value,
    datum: InlineDatum(stream_datum(datum, amount, start)),
    reference_script: None,
  }
}

/// The grant after its head milestone is approved.
pub fn advanced(datum: GrantDatum) -> GrantDatum {
  expect [_, ..rest] = datum.milestones
  GrantDatum {
    ..datum,
    milestones: rest,
    approved: datum.approved + 1,
    evidence: None,
  }
}

/// Approve the first milestone of `datum` (which must have evidence).
pub fn approve_tx_for(datum: GrantDatum) -> Transaction {
  expect [current, ..rest] = datum.milestones
  let outputs = when rest is {
    [] -> [stream_output(datum, current.amount, now)]
    _ ->
      [stream_output(datum, current.amount, now), grant_output(advanced(datum))]
  }
  let mint = when rest is {
    [] -> from_asset(own_policy, gid(), -1)
    _ -> assets.zero
  }
  Transaction {
    ..placeholder,
    inputs: [grant_input(datum)],
    reference_inputs: [settings_input(False, 100)],
    outputs,
    mint,
    extra_signatories: [approver_key],
  }
    |> at(now, now + hour)
}

pub fn approve_tx() -> Transaction {
  approve_tx_for(with_evidence(grant_datum()))
}

/// A grant down to its last milestone, with evidence.
pub fn last_milestone_datum() -> GrantDatum {
  let datum = grant_datum()
  expect [_, _, last] = datum.milestones
  GrantDatum { ..datum, milestones: [last], approved: 2 } |> with_evidence
}

// -------------------------------------------------------- clawback tx

/// The clawback refund: tagged with the grant id, as the grant requires.
pub fn refund_output(amount: Int) -> Output {
  refund_of(from_lovelace(amount))
}

pub fn refund_of(value: Assets) -> Output {
  let tag: Data = gid()
  Output {
    address: key_address(funder_key),
    value,
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// Claw back `datum` at time `t` (one-hour window): the refund holds
/// everything the grant held except its thread token. Signed by nobody in
/// particular: clawback is permissionless.
pub fn clawback_tx_at(datum: GrantDatum, t: Int) -> Transaction {
  let held = grant_value(datum)
    |> assets.merge(from_asset(own_policy, gid(), -1))
  Transaction {
    ..placeholder,
    inputs: [grant_input(datum)],
    outputs: [refund_of(held)],
    mint: from_asset(own_policy, gid(), -1),
    extra_signatories: [stranger_key],
  }
    |> at(t, t + hour)
}

/// Approver as a script credential: a withdraw-0 of `hash` in the transaction.
pub fn with_withdrawal(tx: Transaction, credential: Credential) -> Transaction {
  Transaction { ..tx, withdrawals: [Pair(credential, 0)] }
}

pub fn committee_hash() -> ByteArray {
  #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"
}

pub fn committee() -> Credential {
  Script(committee_hash())
}

pub fn junk() -> Assets {
  from_asset(junk_policy, "dust", 1)
}

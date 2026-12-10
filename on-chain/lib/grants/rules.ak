//// Milestone grants: the validation rules. See `spec/grants.md`.
////
//// The `grant` validator in `validators/grant.ak` is a thin wrapper over the
//// predicates in this module, the same layout the contracts-library uses, so
//// every rule can be unit- and property-tested on its own.

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, Assets, PolicyId, ada_policy_id}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/authorization
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use grants/types.{
  Approve, Clawback, GrantAction, GrantDatum, GrantParams, Milestone,
  ProtocolConfig, Submit,
}
use protocol_settings

/// At most this many milestones per grant (bounds datum size and fold costs).
pub const max_milestones = 16

/// Hard cap on the protocol fee, whatever the Settings instance says (5%).
pub const max_fee_bps = 500

pub const fee_denominator = 10_000

/// Widest validity range accepted by `Approve`, in ms. Pins the vesting start
/// time to within a day of the real approval time.
pub const max_validity_ms = 86_400_000

/// Evidence is a pointer (IPFS CID, hash), not the report itself.
pub const max_evidence_bytes = 64

// ------------------------------------------------------------------ helpers

/// The grant id: asset name of the thread token, derived from the spent seed.
pub fn grant_id(seed: OutputReference) -> AssetName {
  seed |> cbor.serialise |> blake2b_256
}

/// Sum of the milestone amounts.
pub fn total(milestones: List<Milestone>) -> Int {
  list.foldl(milestones, 0, fn(m, acc) { acc + m.amount })
}

/// Quantity of the grant asset in `value`.
pub fn asset_qty(value: Assets, datum: GrantDatum) -> Int {
  assets.quantity_of(value, datum.asset_policy, datum.asset_name)
}

/// W2–W4: positive amounts, 32-byte terms hashes, and deadlines more than
/// `gap` (the review period) apart, so a milestone's decision window always
/// closes before the next deadline and a late approval can never leave the
/// grantee without time to submit.
pub fn milestones_well_formed(milestones: List<Milestone>, gap: Int) -> Bool {
  when milestones is {
    [] -> True
    [m] -> milestone_ok(m)
    [a, b, ..rest] ->
      milestone_ok(a) && a.deadline + gap < b.deadline && milestones_well_formed(
        [b, ..rest],
        gap,
      )
  }
}

fn milestone_ok(m: Milestone) -> Bool {
  m.amount > 0 && bytearray.length(m.terms_hash) == 32
}

/// W1–W9: the datum a grant may be created with.
pub fn datum_well_formed(datum: GrantDatum) -> Bool {
  let n = list.length(datum.milestones)
  and {
    n >= 1,
    n <= max_milestones,
    milestones_well_formed(datum.milestones, datum.review_period),
    datum.approved == 0,
    datum.evidence == None,
    datum.vesting_duration > 0,
    datum.claim_window > 0,
    datum.review_period >= 0,
    // W9: ada is spelled ("", ""), a token has a 28-byte policy.
    if datum.asset_policy == ada_policy_id {
      datum.asset_name == ""
    } else {
      bytearray.length(datum.asset_policy) == 28
    },
  }
}

/// A value holding nothing but ada, the grant asset and (when `own_policy` is
/// given) tokens of the grant policy.
pub fn is_clean(value: Assets, datum: GrantDatum, own_policy: PolicyId) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (policy, name, _) = entry
      or {
        policy == ada_policy_id,
        policy == datum.asset_policy && name == datum.asset_name,
        policy == own_policy,
      }
    },
  )
}

/// Exactly one token of `own_policy`, named `gid`, with quantity 1.
fn holds_thread_token(value: Assets, own_policy: PolicyId, gid: AssetName) {
  when assets.tokens(value, own_policy) |> dict.to_pairs() is {
    [Pair(name, 1)] -> name == gid
    _ -> False
  }
}

/// A continuation of the grant `own`: same full address, the expected inline
/// datum, no reference script, clean, still holding the thread token.
fn continuation_ok(
  out: Output,
  own: Output,
  expected: GrantDatum,
  own_policy: PolicyId,
  gid: AssetName,
) -> Bool {
  let expected_data: Data = expected
  and {
    out.address == own.address,
    out.datum == InlineDatum(expected_data),
    out.reference_script == None,
    is_clean(out.value, expected, own_policy),
    holds_thread_token(out.value, own_policy, gid),
  }
}

fn read_config(params: GrantParams, tx: Transaction) -> ProtocolConfig {
  protocol_settings.read(tx, params.settings_policy, params.settings_token_name).config
}

// ------------------------------------------------------------------- mint

/// `Create`: open a grant. See spec "Mint: Create".
pub fn validate_create(
  params: GrantParams,
  own_policy: PolicyId,
  seed: OutputReference,
  grant_ix: Int,
  fee_ix: Int,
  tx: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = tx
  let gid = grant_id(seed)

  // 1. The seed is spent, so `gid` can never be minted again.
  expect Some(_) = find_input(inputs, seed)
  // 2. Exactly one token of this policy is minted: the grant's thread token.
  expect holds_thread_token(mint, own_policy, gid)

  // 3. The grant output.
  expect Some(out) = list.at(outputs, grant_ix)
  expect out.address.payment_credential == Script(own_policy)
  expect InlineDatum(raw) = out.datum
  expect datum: GrantDatum = raw
  expect datum_well_formed(datum)
  expect datum.asset_policy != own_policy
  expect out.reference_script == None
  expect is_clean(out.value, datum, own_policy)
  expect holds_thread_token(out.value, own_policy, gid)
  let grant_total = total(datum.milestones)
  expect asset_qty(out.value, datum) >= grant_total

  // 4–6. Settings: not paused, fee within the cap and paid.
  let config = read_config(params, tx)
  expect !config.paused
  expect config.fee_bps >= 0 && config.fee_bps <= max_fee_bps
  let fee = grant_total * config.fee_bps / fee_denominator
  if fee > 0 {
    expect Some(fee_out) = list.at(outputs, fee_ix)
    fee_out.address == config.fee_address && asset_qty(fee_out.value, datum) >= fee
  } else {
    True
  }
}

/// `Burn`: only burning. When a grant may end is decided by the spend rules.
pub fn validate_burn(own_policy: PolicyId, tx: Transaction) -> Bool {
  let minted = assets.tokens(tx.mint, own_policy) |> dict.to_pairs()
  !list.is_empty(minted) && list.all(minted, fn(Pair(_, qty)) { qty < 0 })
}

// ------------------------------------------------------------------ spend

/// Every spend of a grant UTxO.
pub fn validate_spend(
  params: GrantParams,
  action: GrantAction,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own_input) = find_input(tx.inputs, own_ref)
  let own = own_input.output
  expect Script(own_policy) = own.address.payment_credential

  // S2: exactly one input from this script, so no output can satisfy two
  // grants at once (double satisfaction).
  expect
    1 == list.count(
      tx.inputs,
      fn(input) {
        input.output.address.payment_credential == Script(own_policy)
      },
    )

  // S1: inline datum and a thread token, whose name is the grant id.
  expect [Pair(gid, 1)] = assets.tokens(own.value, own_policy)
    |> dict.to_pairs()
  expect InlineDatum(raw) = own.datum
  expect datum: GrantDatum = raw

  when action is {
    Submit { evidence, continuation_ix } ->
      validate_submit(
        datum,
        own,
        own_policy,
        gid,
        evidence,
        continuation_ix,
        tx,
      )
    Approve { vesting_ix, continuation_ix } ->
      validate_approve(
        params,
        datum,
        own,
        own_policy,
        gid,
        vesting_ix,
        continuation_ix,
        tx,
      )
    Clawback { refund_ix } ->
      validate_clawback(datum, own, own_policy, gid, refund_ix, tx)
  }
}

/// `Submit`: the grantee attaches evidence before the current deadline.
pub fn validate_submit(
  datum: GrantDatum,
  own: Output,
  own_policy: PolicyId,
  gid: AssetName,
  evidence: ByteArray,
  continuation_ix: Int,
  tx: Transaction,
) -> Bool {
  expect
    authorization.is_authorized(
      datum.grantee,
      tx.extra_signatories,
      tx.withdrawals,
    )
  expect [current, ..] = datum.milestones

  // On time: the whole validity range ends by the deadline.
  expect Finite(hi) = tx.validity_range.upper_bound.bound_type
  expect hi <= current.deadline

  let len = bytearray.length(evidence)
  expect len >= 1 && len <= max_evidence_bytes

  expect Some(cont) = list.at(tx.outputs, continuation_ix)
  let expected = GrantDatum { ..datum, evidence: Some(evidence) }
  and {
    continuation_ok(cont, own, expected, own_policy, gid),
    assets.lovelace_of(cont.value) >= assets.lovelace_of(own.value),
    asset_qty(cont.value, datum) >= asset_qty(own.value, datum),
  }
}

/// `Approve`: release the current tranche into a library vesting stream,
/// within the milestone's decision window. Not gated by the pause flag: pausing
/// stops new grants only, so the operator can never run out a grant's clock.
pub fn validate_approve(
  params: GrantParams,
  datum: GrantDatum,
  own: Output,
  own_policy: PolicyId,
  gid: AssetName,
  vesting_ix: Int,
  continuation_ix: Int,
  tx: Transaction,
) -> Bool {
  expect
    authorization.is_authorized(
      datum.approver,
      tx.extra_signatories,
      tx.withdrawals,
    )
  expect Some(_) = datum.evidence
  expect [current, ..rest] = datum.milestones

  // A bounded validity range pins the stream's start time.
  expect Finite(lo) = tx.validity_range.lower_bound.bound_type
  expect Finite(hi) = tx.validity_range.upper_bound.bound_type
  expect hi - lo <= max_validity_ms
  // The decision window closes at the deadline plus the review period; from
  // then on the milestone has expired and only Clawback remains. The two
  // windows never overlap, so whoever builds a transaction cannot pick
  // between them.
  expect hi <= current.deadline + datum.review_period

  // No vesting UTxO is spent alongside: the library accepts any output with
  // the same datum as a vesting continuation, so a fresh tranche must never be
  // able to stand in for another stream's (it would release that stream
  // unvested), and an approver script cannot double as a stream's `Cancel`.
  expect
    !list.any(
      tx.inputs,
      fn(input) {
        input.output.address.payment_credential == Script(params.vesting_hash)
      },
    )

  // The tranche: a contracts-library linear vesting UTxO for the grantee.
  expect Some(stream) = list.at(tx.outputs, vesting_ix)
  expect valid_stream(params, datum, current.amount, stream, lo, hi)

  when rest is {
    // Last milestone: the grant ends and its thread token is burned.
    [] -> assets.quantity_of(tx.mint, own_policy, gid) == -1
    _ -> {
      expect Some(cont) = list.at(tx.outputs, continuation_ix)
      let expected = GrantDatum {
        ..datum,
        milestones: rest,
        approved: datum.approved + 1,
        evidence: None,
      }
      // Exactly one tranche leaves the grant: the continuation plus the
      // tranche covers the input, for ada and for the grant asset.
      let is_ada = datum.asset_policy == ada_policy_id
      let ada_released = if is_ada {
        current.amount
      } else {
        0
      }
      and {
        continuation_ok(cont, own, expected, own_policy, gid),
        assets.lovelace_of(cont.value) + ada_released >= assets.lovelace_of(
          own.value,
        ),
        is_ada || asset_qty(cont.value, datum) + current.amount >= asset_qty(
          own.value,
          datum,
        ),
      }
    }
  }
}

/// The vesting output written by `Approve` (spec I5): at the library vesting
/// validator, carrying the one datum the grant allows.
pub fn valid_stream(
  params: GrantParams,
  datum: GrantDatum,
  amount: Int,
  stream: Output,
  lo: Int,
  hi: Int,
) -> Bool {
  expect
    stream.address == Address {
      payment_credential: Script(params.vesting_hash),
      stake_credential: None,
    }
  expect stream.reference_script == None
  expect InlineDatum(raw) = stream.datum
  expect vd: VestingDatum = raw
  and {
    vd.beneficiary == datum.grantee,
    vd.locker == datum.approver,
    vd.vesting == [
      VestedAsset {
        policy: datum.asset_policy,
        name: datum.asset_name,
        total: amount,
      },
    ],
    lo <= vd.start_time,
    vd.start_time <= hi,
    vd.end_time == vd.start_time + datum.vesting_duration,
    vd.recovery_time == vd.end_time + datum.claim_window,
    asset_qty(stream.value, datum) >= amount,
    // Only ada and the grant asset: the vesting validator rejects partial
    // claims of a UTxO carrying unlisted tokens.
    is_clean(stream.value, datum, ada_policy_id),
  }
}

/// `Clawback`: after the current milestone expired, everything the grant holds
/// goes back to the refund address and the grant ends.
///
/// Anyone may submit it. Once the decision window has closed the milestone can
/// never be approved, so returning the funds is the only possible outcome; not
/// needing the approver means a lost key, a dead committee or a DAO grant can
/// never strand them. The refund itself is pinned: the refund address, an
/// inline datum naming the grant (no output can satisfy two clawbacks, and a
/// script treasury is never sent a datum-less output by accident), nothing but
/// ada and the grant asset, and at least everything the grant held.
pub fn validate_clawback(
  datum: GrantDatum,
  own: Output,
  own_policy: PolicyId,
  gid: AssetName,
  refund_ix: Int,
  tx: Transaction,
) -> Bool {
  expect [current, ..] = datum.milestones

  // Expired: past the deadline, plus the review period if evidence came in.
  let grace = when datum.evidence is {
    Some(_) -> datum.review_period
    None -> 0
  }
  expect Finite(lo) = tx.validity_range.lower_bound.bound_type
  expect lo > current.deadline + grace

  expect Some(refund) = list.at(tx.outputs, refund_ix)
  let tag: Data = gid
  and {
    refund.address == datum.refund_address,
    refund.datum == InlineDatum(tag),
    refund.reference_script == None,
    is_clean(refund.value, datum, ada_policy_id),
    assets.lovelace_of(refund.value) >= assets.lovelace_of(own.value),
    asset_qty(refund.value, datum) >= asset_qty(own.value, datum),
    assets.quantity_of(tx.mint, own_policy, gid) == -1,
  }
}

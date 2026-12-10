//// On-chain state and actions of the milestone grants protocol.
//// See `spec/grants.md`.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// One deliverable of a grant and the tranche it unlocks.
pub type Milestone {
  /// Quantity of the grant asset paid when this milestone is approved.
  amount: Int,
  /// POSIX ms. Evidence must be submitted by then. The approver decides by
  /// `deadline + review_period`; after the deadline (plus the review period
  /// when evidence was submitted) anyone may claw the grant back.
  deadline: Int,
  /// SHA-256 of the milestone's written terms (kept off-chain).
  terms_hash: ByteArray,
}

/// State of a live grant. Written at creation, then evolved only by the spend
/// handler of the `grant` validator.
pub type GrantDatum {
  /// Submits evidence; beneficiary of every vesting tranche.
  grantee: Credential,
  /// Approves milestones and locks each vesting stream. A key, or a script
  /// credential satisfied by a withdraw-0 (committee, DAO, ...).
  approver: Credential,
  /// The only place clawed-back funds may go, tagged with the grant id as an
  /// inline datum. Fixed for the grant's life.
  refund_address: Address,
  /// The asset the grant pays in ("" / "" for ada).
  asset_policy: PolicyId,
  asset_name: AssetName,
  /// Remaining milestones. The head is the current one.
  milestones: List<Milestone>,
  /// How many milestones have been approved so far.
  approved: Int,
  /// Evidence submitted for the current milestone (e.g. an IPFS CID).
  evidence: Option<ByteArray>,
  /// Each tranche streams to the grantee over this many ms.
  vesting_duration: Int,
  /// After a stream ends, the grantee has this many ms to claim before the
  /// approver may recover what is left (library vesting `Cancel`).
  claim_window: Int,
  /// Extra ms the approver has after a deadline to review submitted evidence.
  /// Consecutive deadlines must be further apart than this.
  review_period: Int,
}

/// Spend actions on a grant UTxO.
pub type GrantAction {
  /// Grantee attaches evidence for the current milestone.
  Submit { evidence: ByteArray, continuation_ix: Int }
  /// Approver approves the current milestone: its tranche goes to a library
  /// vesting UTxO at `vesting_ix`; the rest continues at `continuation_ix`
  /// (ignored when this was the last milestone).
  Approve { vesting_ix: Int, continuation_ix: Int }
  /// Anyone returns everything the grant holds to `refund_address` once the
  /// current milestone expired.
  Clawback { refund_ix: Int }
}

/// Mint actions of the grant thread token.
pub type GrantMintAction {
  /// Open a grant. `seed` is spent by the transaction and determines the
  /// grant id; `grant_ix` and `fee_ix` locate the grant and fee outputs.
  Create { seed: OutputReference, grant_ix: Int, fee_ix: Int }
  /// Burn thread tokens (the spend handler decides when).
  Burn
}

/// Protocol configuration held by the contracts-library Settings instance.
pub type ProtocolConfig {
  /// Stops Create. Live grants are unaffected: Submit, Approve, Clawback and
  /// vesting claims all keep working.
  paused: Bool,
  /// Protocol fee charged at creation, in basis points of the grant total.
  fee_bps: Int,
  /// Where the protocol fee goes.
  fee_address: Address,
}

/// The `current` value of the Settings datum. `settings_typed` only admits a
/// single-field constructor, so the config is wrapped.
pub type ProtocolSettings {
  config: ProtocolConfig,
}

/// Parameters of a `grant` validator instance.
pub type GrantParams {
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  vesting_hash: ScriptHash,
}

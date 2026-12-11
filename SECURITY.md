# Security

GrantMilestones is hackathon software built on a pre-release library. Neither
it nor contracts-library v0.2.0 has been audited. Use test networks only.

The rules, invariants (I1–I9) and trust assumptions are in
[spec/grants.md](spec/grants.md). Every rule has a unit or property test in
[on-chain/lib/grants/grant.test.ak](on-chain/lib/grants/grant.test.ak), and
the approver scripts are tested in
[on-chain/validators/authorizers.ak](on-chain/validators/authorizers.ak).

## Internal review, 10 December 2026

Three independent reviews of the validators against the spec ran in parallel,
each from one angle:

1. value flow: conservation, double satisfaction, stuck funds;
2. authorization, time and datum integrity;
3. spec against code, and the contracts-library integration.

Each reported findings with a concrete attack transaction. The ones confirmed
by more than one review, or judged medium or above, were fixed in the
validators, with a test for each:

| Finding | Severity | Fix | Tests |
|---|---|---|---|
| A DAO win was not bound to an action. Closing a proposal is permissionless, so whoever closed a winning proposal could throw the vote away, use it for a clawback, or use it to `Cancel` a vesting stream. | High (all three reviews) | `dao_approval` now requires the same transaction to spend that grant with `Approve`. | `dao_refuses_closing_without_approving_the_grant`, `dao_refuses_a_clawback`, `dao_refuses_a_submission`, `dao_refuses_approving_another_grant` |
| Approve could spend an existing vesting stream and present the new tranche as that stream's continuation, releasing the old stream unvested. | Medium | Approve refuses any input at the vesting validator. | `approve_fails_spending_a_vesting_utxo` |
| Approve had no time limit, so a late approval could leave the grantee no time to submit for the next milestone, and Approve and Clawback could both be valid at once. | Medium | Approve must happen by `deadline + review_period` (the decision window), and deadlines must be more than `review_period` apart (W3). | `approve_fails_after_the_review_period`, `approve_succeeds_at_the_end_of_the_review_period`, `create_fails_with_deadlines_closer_than_the_review_period` |
| The pause flag blocked Approve but not Clawback, so the operator could run out a grant's clock. | Medium | Pause stops Create only. | `approve_succeeds_while_paused`, `approve_succeeds_without_settings` |
| The refund was checked by address only. A missing or wrong datum could make funds sent to a script treasury unspendable, junk tokens could be added, and the min-ada went to whoever built the transaction. | Medium | The refund must carry the grant id as inline datum, hold only ada and the grant asset, have no reference script, and hold at least everything the grant held. | `clawback_fails_without_the_grant_tag`, `clawback_fails_tagged_for_another_grant`, `clawback_fails_with_junk_in_the_refund`, `clawback_fails_with_a_reference_script`, `clawback_fails_keeping_the_min_ada` |
| Clawback needed the approver, so a lost key, a closed committee, or any DAO grant could leave funds stuck forever. | Low | Clawback is permissionless once the decision window has closed. At that point the milestone can never be approved, and the funds can only go to the refund address. | `clawback_succeeds_submitted_by_anyone`, and a devnet run where an unrelated wallet claws back |

Off-chain hardening from the same review:

- The contracts-library vesting hash is pinned (`VESTING_HASH`). A library
  upgrade that changed it would move every grant to a new address, so it now
  fails loudly instead.
- Committees launch with a one-day apply delay, so membership changes are
  visible on-chain a day before they take effect.
- Found by the live stablecoin run: a token grant locked only the min-ada of
  its datum without evidence. Evidence makes the datum larger, so the grantee
  could not submit, and the grant could only expire. A token grant now locks
  the min-ada of its largest datum (64 bytes of evidence), and Submit tops up
  the ada if an older grant needs it. The validator already allowed more ada.
- Mesh's Blockfrost provider turns any failed address read, including a rate
  limit (HTTP 429), into an empty list. A busy indexer could then show a
  funded wallet as empty, or the protocol Settings as missing. The provider
  now retries rate-limited, failed and dropped requests with backoff
  (`retryingProvider`, used by the CLI, demos and web app), and scripts ask
  again before believing an empty address.

## Known limitations

These are accepted, not fixed. Each is documented in the spec.

- The approver decides whether work is done. The protocol makes that decision
  public and evidence-backed. It does not judge it.
- A committee's Settings admin can change its members, so it is trusted like
  the committee.
- Under a DAO approver, the vote approves the milestone, not a specific
  evidence string.
- After a stream's `recovery_time`, the approver (its `locker`) may recover
  unclaimed funds to any address. This is the library's `Cancel`. Grantees
  have `claim_window` to claim.
- Surplus grant asset above the milestone sum leaves with the last approval.
- The off-chain dashboard (`matchGrantStream`) checks vesting UTxOs against known
  grant records by beneficiary, locker (`approver`), asset, vesting/claim
  durations, and a matching approval event within the validity window. Streams
  themselves still carry no thread token, so an identical stream locked by the
  same approver key in the same window would also match.

## Reporting

Please open a GitHub issue, or contact the maintainer listed in the README.

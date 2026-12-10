# Milestone grants protocol

## Overview

A **funder** (a treasury, a DAO, a foundation) locks a grant at the `grant`
script. The grant is split into ordered **milestones**, each with an amount, a
deadline and the hash of its written terms. The **grantee** delivers a
milestone and submits evidence. An **approver** then approves it, which pays
that milestone's tranche into a linear vesting UTxO from the
[contracts-library](https://github.com/input-output-hk/contracts-library). The
grantee claims the tranche from there with the library's own `Claim` action as
it streams. If a milestone deadline passes without approval, the approver can
claw back everything that is left, but only to the refund address fixed at
creation.

The protocol is built from contracts-library parts:

| Library part | Used for |
|---|---|
| `vesting/linear` (deployed validator `22de5b9b…`) | Every approved tranche streams to the grantee through the library's linear vesting validator. The grant validator writes the `VestingDatum` and checks it field by field. |
| `authorization` (pluggable credentials) | `grantee` and `approver` are `Credential`s: a key signs, and a script approves by running as a withdraw-0. |
| `smart_wallet/checks.signed_m_of_n` + `settings` | The `committee_approval` withdraw-0 script turns an M-of-N committee into one approver credential. Its members and threshold live in a Settings UTxO, so the committee can change without touching any grant. |
| `dao/proposal/effect.am_i_the_winner` | The `dao_approval` withdraw-0 script makes a DAO vote the approver. A milestone is approved by the transaction that closes a winning proposal. |
| `settings` (`settings_typed`) | Protocol configuration: pause switch, protocol fee and fee address. |
| `withdraw_zero.accept_registration` | `publish` policy of the two authorizer scripts. |

## Actors

| Actor | Role |
|---|---|
| Funder | Creates the grant, pays the protocol fee, and receives clawed-back funds at `refund_address`. |
| Grantee | Submits evidence for the current milestone, then claims vested tranches from the vesting validator. |
| Approver | Approves milestones and claws back expired grants. Any `Credential`: a key, `committee_approval` or `dao_approval`. |
| Operator | Owns the Settings instance: pause, fee rate and fee address. |

## Assets

- **Grant thread token**: one NFT per grant, minted by the `grant` validator's
  `mint` handler. Its policy id is the `grant` script hash. Its asset name, the
  **grant id**, is `blake2b_256(cbor(seed))` where `seed` is an output reference
  spent by the creating transaction, so it is unique. It lives in the grant UTxO
  for the grant's whole life and is burned when the last milestone is approved
  or the grant is clawed back.
- **Grant asset**: the single asset the grant pays in (`asset_policy`,
  `asset_name`): ada (`""`, `""`) or any native token, such as a stablecoin.

## Validators

### `grant` (mint + spend, one script)

Parameters (fixed at compile time, never read from a datum or redeemer):

| Parameter | Meaning |
|---|---|
| `settings_policy`, `settings_token_name` | The Settings instance holding `ProtocolSettings`. |
| `vesting_hash` | Script hash of the contracts-library linear vesting validator. |

Settings value (`settings_typed` requires a single-field constructor):

```
ProtocolSettings { config: ProtocolConfig }
ProtocolConfig   { paused: Bool, fee_bps: Int, fee_address: Address }
```

Datum (inline only):

```
Milestone  { amount: Int, deadline: PosixMs, terms_hash: ByteArray(32) }
GrantDatum {
  grantee: Credential, approver: Credential, refund_address: Address,
  asset_policy: PolicyId, asset_name: AssetName,
  milestones: List<Milestone>,      -- remaining milestones; head = current
  approved: Int,                    -- milestones approved so far
  evidence: Option<ByteArray>,      -- evidence for the current milestone
  vesting_duration: Int,            -- ms each tranche streams over (> 0)
  claim_window: Int,                -- ms after the stream ends before the approver may recover unclaimed funds (> 0)
  review_period: Int,               -- ms the approver has after the deadline to review submitted evidence (>= 0)
}
```

#### Mint: `Create { seed, grant_ix, fee_ix }`

1. `seed` is spent by the transaction.
2. Exactly one token is minted under this policy: `(blake2b_256(cbor(seed)), 1)`.
3. Output `grant_ix` is at this script (payment credential), holds the token,
   carries a well-formed inline datum (W1–W8) and no reference script, holds
   only ada, the grant asset and the token, and holds at least
   `total = Σ milestone.amount` of the grant asset.
4. The protocol is not paused.
5. If `fee_bps > 0`, output `fee_ix` is at `fee_address` and holds at least
   `total * fee_bps / 10_000` of the grant asset.
6. `fee_bps` is at most `max_fee_bps` (5%), whatever Settings says.

Well-formed datum: **W1** 1 to 16 milestones; **W2** every amount > 0;
**W3** deadlines strictly increasing; **W4** every `terms_hash` is 32 bytes;
**W5** `approved == 0`; **W6** `evidence == None`; **W7** `vesting_duration > 0`
and `claim_window > 0`; **W8** `review_period >= 0`; **W9** ada is spelled
`("", "")` and a token has a 28-byte policy. The grant asset is never this
policy's own token.

#### Mint: `Burn`

Every quantity minted under this policy is negative. The spend handler decides
when a grant may end.

#### Spend: common rules

- **S1** The datum is inline and the spent UTxO holds exactly one grant token
  (its name is the grant id).
- **S2** The transaction spends **exactly one** input from this script. This
  blocks double satisfaction between grants.
- **S3** Every continuation is at the spent input's full address, has an inline
  datum, no reference script, and holds only ada, the grant asset and the token.

#### Spend: `Submit { evidence, continuation_ix }` (grantee)

- The grantee credential authorizes.
- The validity range's upper bound is finite and `<= current.deadline`. Late
  submissions are refused, so a grantee cannot push back a clawback forever.
- `evidence` is 1 to 64 bytes (an IPFS CID or hash of the report).
- The continuation's datum equals the input datum with
  `evidence = Some(evidence)`, and its value is at least the input value.

#### Spend: `Approve { vesting_ix, continuation_ix }` (approver)

- The approver credential authorizes, and the protocol is not paused.
- Evidence has been submitted for the current milestone.
- The validity range is finite, `[lo, hi]`, with `hi - lo <= max_validity`
  (1 day).
- Output `vesting_ix` is at the vesting validator's address (no stake
  credential), with no reference script, holding only ada and the grant asset,
  at least `current.amount` of it, and the inline datum
  `VestingDatum { beneficiary: grantee, locker: approver,
  vesting: [{asset, total: current.amount}], start_time, end_time,
  recovery_time }`, where `lo <= start_time <= hi`,
  `end_time = start_time + vesting_duration` and
  `recovery_time = end_time + claim_window`.
- If milestones remain: the continuation's datum equals the input datum with
  `milestones = rest`, `approved + 1` and `evidence = None`, and
  `continuation.value + current.amount of the asset >= input value`. So exactly
  one tranche leaves, and the token stays.
- If it was the last milestone: the grant token is burned.

#### Spend: `Clawback { refund_ix }` (approver)

- The approver credential authorizes.
- The validity range's lower bound is finite and strictly after
  `current.deadline + (review_period if evidence was submitted, else 0)`.
- Output `refund_ix` is at `refund_address` and holds at least
  `Σ remaining amounts` of the grant asset.
- The grant token is burned.
- Clawback works while paused, so a pause can never trap funds.

### `committee_approval` (withdraw-0 authorizer)

Parameters: `settings_policy`, `settings_token_name` of a plain `settings`
instance whose value is the smart wallet's
`WalletConfig { members, threshold }`.

- `withdraw`: `smart_wallet/checks.signed_m_of_n`, meaning at least `threshold`
  distinct members signed.
- `publish`: `withdraw_zero.accept_registration`.

### `dao_approval` (withdraw-0 authorizer)

Parameters: `proposal_policy` (the DAO's proposal validator hash), `grant_id`.

- `withdraw`: `dao/proposal/effect.am_i_the_winner(proposal_policy, own_hash)`.
  The transaction closes exactly one proposal whose declared winner is this
  script.
- `publish`: `withdraw_zero.accept_registration`.
- `grant_id` is not read. It only makes the script hash unique per grant, so a
  proposal that approves grant A can never authorize grant B. Each approval
  needs a fresh proposal because a proposal closes once.

## Transactions

| Transaction | Inputs | Mint | Outputs | Scripts run |
|---|---|---|---|---|
| Create | funder UTxOs (one is the seed) | +1 grant token | grant UTxO, fee UTxO, change | `grant.mint` (Settings as reference input) |
| Submit | grant UTxO | none | grant continuation | `grant.spend`, plus the grantee authorizer if it is a script |
| Approve | grant UTxO | -1 token on the last milestone | vesting UTxO, continuation (unless last) | `grant.spend` and the approver authorizer (committee or DAO); Settings as reference input |
| Claim | vesting UTxO | none | vesting continuation (unless fully vested) | library `linear_vesting.spend` (unchanged) |
| Clawback | grant UTxO | -1 token | refund UTxO | `grant.spend` and the approver authorizer |
| Recover | vesting UTxO after `recovery_time` | none | anywhere | library `linear_vesting.spend` (`Cancel`, by the approver) |

## Invariants

- **I1 Conservation.** Value only leaves a grant through Approve (exactly the
  current tranche, into a vesting UTxO for the grantee) or Clawback (all
  remaining amounts, to `refund_address`).
- **I2 Grantee protection.** Before the current deadline (plus the review
  period when evidence was submitted), nobody can take the remaining funds
  away from the grantee.
- **I3 Funder protection.** The grantee receives a tranche only after the
  approver approves that milestone, and only through vesting.
- **I4 Refunds go home.** Clawed-back funds can only go to the `refund_address`
  fixed at creation, even if the approver's key is compromised.
- **I5 Honest streams.** The vesting datum is fully determined by the grant
  datum, apart from a start time pinned inside the transaction's validity
  range, which is at most one day wide.
- **I6 Uniqueness.** Each grant UTxO carries a unique token that was minted
  only alongside a well-formed datum. Off-chain readers trust only UTxOs that
  hold one.
- **I7 One grant per transaction** (S2). No output can satisfy two grants.
- **I8 Pause is safe.** Pause stops Create and Approve. Submit, Clawback and
  vesting claims keep working.
- **I9 No junk.** Grant and vesting outputs carry only ada, the grant asset and
  the grant token, so token dust cannot make them unspendable.

## Trust assumptions and non-goals

- The approver decides whether a milestone is met. The protocol makes that
  decision public, on-chain, and evidence-backed. It does not judge the
  decision. Using `committee_approval` or `dao_approval` spreads that trust.
- The operator can pause and change the fee for future grants. They cannot
  move any grant's funds.
- Ada beyond the milestone amounts (for example, the min-ada of a token grant)
  is not schedule-protected. It goes with the transaction that ends the grant.

## Off-chain conventions

These are choices of the off-chain builders (`off-chain/src/contract.ts`), not
rules the validators enforce:

- An ada grant locks its total plus a 2 ada deposit, so the grant UTxO keeps
  its min-ada after each tranche leaves. Whoever ends the grant (last approval
  or clawback) moves the deposit: the approver's change on the last approval,
  the refund address on clawback.
- Ada tranches are at least 2 ada each, so every vesting UTxO meets min-ada.
- When the fee is below 1 ada, the fee output pays 1 ada (the validator only
  requires *at least* the fee).
- `terms_hash` is a 32-byte hash of the milestone's deliverable. The CLI and the
  web app use SHA-256 of the deliverable text. Evidence is the UTF-8 bytes of
  an IPFS CID (up to 64 bytes), or the SHA-256 of a longer URL.
- Submit and Approve transactions are valid for 10 minutes. An approved
  stream starts at the slot the approval's validity range starts at.

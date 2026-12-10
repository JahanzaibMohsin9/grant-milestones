# GrantMilestones

**Milestone-gated grant treasuries on Cardano.** A funder locks a grant once. Each milestone's tranche is released only when the approver accepts the grantee's on-chain evidence, and it then streams to the grantee through IOG's linear vesting contract. When a milestone's deadline passes unmet, the remaining funds go back to the refund address fixed at creation.

Built for the Cardano DevX Hackathon (December 2026) with [cardano-init](https://github.com/input-output-hk/cardano-init) and IOG's [contracts-library](https://github.com/input-output-hk/contracts-library).

- **Pitch deck:** [docs/pitch.pdf](docs/pitch.pdf), covering the problem, product, business model and profitability.
- **Specification:** [spec/grants.md](spec/grants.md), covering actors, validators, transactions, invariants and trust assumptions.

## Team

| Name | Role |
|---|---|
| Jahanzeb Mohsin | Solo builder: protocol design, Aiken validators, off-chain, frontend, pitch |

## Why

Grant programs (treasuries, foundations, DAOs, accelerators) tend to pay up front, pay through manual multisig, or track approvals in spreadsheets. GrantMilestones makes three guarantees on-chain:

- **Funds move only on delivery.** A tranche leaves the grant only when its milestone is approved, and only into a vesting stream for the grantee.
- **Unmet milestones are refunded.** After a deadline is missed, everything left can only go to the refund address set at creation, even if an approver key is compromised.
- **Every decision is public.** Evidence (for example an IPFS CID) and approvals are on-chain, tied to the milestone's terms hash.

## How it works

```
 Fund ──► Submit evidence ──► Approve ──► Vesting stream ──► Claim
 (funder)   (grantee, before     (key, M-of-N      (contracts-library   (grantee, library
            the deadline)        committee or DAO)  linear vesting)      claimParts)
                 │
                 └─ deadline missed ──► Clawback: the rest goes to the refund address
```

| Validator | Purpose |
|---|---|
| `grant` (mint + spend) | Holds each grant and its thread token, and enforces create / submit / approve / clawback (spec rules S1–S3, W1–W9). |
| `committee_approval` (withdraw-0) | An M-of-N approver. Members and threshold are a smart-wallet `WalletConfig` in a library Settings UTxO. |
| `dao_approval` (withdraw-0) | An approver driven by a library DAO proposal's winner. |

**Use of contracts-library** (Aiken `contracts-library-aiken` v0.2.0 + npm `@contracts-library/meshjs` 0.2.0, pinned together):

| Library part | How it is used |
|---|---|
| Linear vesting | Every approved tranche is a standard vesting UTxO. The validator checks its datum exactly, and grantees claim with the library's `claimParts`. |
| Settings (`settings_typed`) | Protocol config: pause switch, fee in bps (capped at 5% on-chain), fee address. Read as a reference input. |
| Settings + smart-wallet `signed_m_of_n` | Committee membership and threshold, changeable without touching any grant. |
| Authorization | Grantee and approver are credentials: a key signs, a script runs as a withdraw-0. |
| DAO `effect.am_i_the_winner` | Lets a DAO vote approve a milestone. |
| `withdraw_zero` | Approver scripts register their stake credential (CIP-69 `publish`). |

## Quick start

Requirements: [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems), Node 22+, and for the devnet tests [Yaci DevKit](https://devkit.yaci.xyz) (`npm i -g @bloxbean/yaci-devkit`, Linux x64 or macOS arm64).

```bash
just build    # validators → blueprint, off-chain library, web app
just test     # Aiken tests, off-chain tests, frontend type-check, devnet e2e
```

`just test` runs, in order:

1. **On-chain:** 101 Aiken tests (92 unit, 9 property-based). They cover every rule, including attacks: stealing tranches, rewriting the datum, leaking value, fake vesting scripts, double satisfaction, late submission and early clawback.
2. **Off-chain:** datum round trips, script derivation and parameter checks.
3. **Devnet end-to-end** on an ephemeral Yaci devnet ([off-chain/src/grant.integration.test.ts](off-chain/src/grant.integration.test.ts)):
   - a key-approved grant goes through create (fee paid) → submit → approve → claim the vested stream → final approval, which burns the grant token;
   - a 2-of-3 committee grant: one signature is refused, two approve, and the expired milestone is clawed back to the refund address.

## Web app

```bash
cp frontend/.env.example frontend/.env   # add VITE_DEMETER_API_KEY or VITE_BLOCKFROST_PROJECT_ID (preprod)
just frontend                            # http://localhost:5173
```

Connect a CIP-30 wallet (Eternl, Lace, Nami…) set to **preprod**, then:
- fund a grant;
- as the grantee, submit evidence;
- as the approver, approve or claw back;
- watch and claim your vesting streams.

The app uses the same off-chain library as the CLI and the tests.

## Command line

Everything is also scriptable from `off-chain/` (`just -f off-chain/Justfile --list`):

```bash
cd off-chain
cp .env.example .env.local     # MNEMONIC of a throwaway preprod wallet + DEMETER_API_KEY or BLOCKFROST_PROJECT_ID
just settings-init 100         # launch protocol Settings, fee 1%
just committee-init board 2 <addr1> <addr2> <addr3>
just create <grantee-addr> committee:board 100,200,300 30   # ada per milestone, 30 days apart
just grants
just submit <grantId> <ipfs-cid>
just approve <grantId>
just clawback <grantId>
just streams <grantee-addr>
just claim <txHash#index>
just pause | just unpause | just set-fee 50
```

## Deployment (preprod)

Deployed with `just -f off-chain/Justfile settings-init 100`. Parameters are recorded in [off-chain/deployments/preprod.json](off-chain/deployments/preprod.json).

| Item | Value |
|---|---|
| Grant validator hash / grant token policy id | _pending deployment_ |
| Grant script address | _pending deployment_ |
| Settings (protocol config) policy id | _pending deployment_ |
| Settings address | _pending deployment_ |
| Linear vesting (contracts-library) hash | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Settings launch transaction | _pending deployment_ |

Run `just -f off-chain/Justfile status` to print these for any deployment.

## Security notes

- The full invariant list (I1–I9) and trust assumptions are in [spec/grants.md](spec/grants.md).
- The approver decides whether work is done. The protocol makes that decision public and evidence-backed, and it cannot move funds anywhere except the grantee's stream or the refund address.
- The operator can pause the protocol and change the fee for future grants, but cannot touch any grant's funds. Pausing never traps funds: submit, clawback and vesting claims keep working.
- contracts-library is pre-release and not audited, and neither is this project. Use it on test networks only.

## Repository layout

```
grant-milestones/
├── on-chain/      Aiken validators (grant, committee_approval, dao_approval) and tests
├── off-chain/     MeshJS library + CLI + devnet e2e test
├── frontend/      Vite + React web app (CIP-30 wallets)
├── devnet/        Yaci DevKit lifecycle for `just test`
├── spec/          Protocol specification
├── docs/          Pitch deck (and its generator)
└── blueprint/     CIP-57 blueprint, written by the on-chain build
```

The network is set by `CARDANO_NETWORK` in [.env](.env) (`preprod`). A local devnet takes over automatically when `INDEXER_URL` is set (`just -f devnet/Justfile dev`).

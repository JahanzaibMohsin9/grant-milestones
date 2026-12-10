# GrantMilestones

**Milestone-gated grant treasuries on Cardano.** A funder locks a grant once. Each milestone's tranche is released only when the approver accepts the grantee's on-chain evidence, and it then streams to the grantee through IOG's linear vesting contract. When a milestone's deadline passes unmet, the remaining funds go back to the refund address fixed at creation.

Built for the Cardano DevX Hackathon (December 2026) with [cardano-init](https://github.com/input-output-hk/cardano-init) and IOG's [contracts-library](https://github.com/input-output-hk/contracts-library).

- **Live app (preprod):** https://grant-milestones.vercel.app, where the dashboard needs no wallet.
- **Pitch deck:** [docs/pitch.pdf](docs/pitch.pdf), covering the problem, product, business model and profitability.
- **Specification:** [spec/grants.md](spec/grants.md), covering actors, validators, transactions, invariants and trust assumptions.
- **Security review:** [SECURITY.md](SECURITY.md), with three independent reviews, their findings, the fixes and the tests that pin them.

## Team

| Name | Role |
|---|---|
| Jahanzeb Mohsin | Solo builder: protocol design, Aiken validators, off-chain, frontend, pitch |

## Why

Grant programs (treasuries, foundations, DAOs, accelerators) tend to pay up front, pay through manual multisig, or track approvals in spreadsheets. GrantMilestones makes three guarantees on-chain:

- **Funds move only on delivery.** A tranche leaves the grant only when its milestone is approved, and only into a vesting stream for the grantee.
- **Unmet milestones are refunded.** After a deadline is missed, anyone can return everything left, and it can only go to the refund address set at creation, even if an approver key is compromised or the funder is offline.
- **Every decision is public.** Evidence (for example an IPFS CID) and approvals are on-chain, tied to the milestone's terms hash.

## How it works

```
 Fund ──► Submit evidence ──► Approve ──► Vesting stream ──► Claim
 (funder)   (grantee, before     (key, M-of-N      (contracts-library   (grantee, library
            the deadline)        committee or DAO)  linear vesting)      claimParts)
                 │
                 └─ deadline missed ──► Clawback (anyone): the rest goes to the refund address
```

| Validator | Purpose |
|---|---|
| `grant` (mint + spend) | Holds each grant and its thread token, and enforces create / submit / approve / clawback (spec rules S1–S3, W1–W9). |
| `committee_approval` (withdraw-0) | An M-of-N approver. Members and threshold are a smart-wallet `WalletConfig` in a library Settings UTxO. |
| `dao_approval` (withdraw-0) | An approver driven by a library DAO proposal's winner. It is bound to one grant and runs only in the transaction that approves it, so closing the vote *is* the approval. |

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

1. **On-chain:** 117 Aiken tests (108 unit, 9 property-based). They cover every rule, including attacks: stealing tranches, rewriting the datum, leaking value, fake vesting scripts, double satisfaction, late submission, early or redirected clawback, a DAO win reused for another grant, and approval after the decision window.
2. **Off-chain:** 38 tests: datum round trips, script derivation, parameter checks and grant-history reading.
3. **Devnet end-to-end** on an ephemeral Yaci devnet ([off-chain/src/grant.integration.test.ts](off-chain/src/grant.integration.test.ts)):
   - a key-approved grant goes through create (fee paid) → submit → approve → claim the vested stream → final approval, which burns the grant token;
   - a 2-of-3 committee grant: one signature is refused, two approve, and the expired milestone is clawed back to the refund address.

## Web app

```bash
cp frontend/.env.example frontend/.env   # add VITE_DEMETER_API_KEY or VITE_BLOCKFROST_PROJECT_ID (preprod)
just frontend                            # http://localhost:5173
```

The **Dashboard** tab needs no wallet. It reads every grant from the chain and shows what was funded, released, streaming and returned, plus each grant's history with evidence links and transactions.

Connect a CIP-30 wallet (Eternl, Lace, Nami…) set to **preprod**, then:
- fund a grant in ada, or in a token from the deployment file (on preprod, the demo stablecoin tUSD);
- as the grantee, submit evidence;
- as the approver, approve within the decision window;
- once a milestone has expired, return its funds to the funder (anyone can);
- watch and claim your vesting streams.

The app uses the same off-chain library as the CLI and the tests.

### Hosting

[frontend/vercel.json](frontend/vercel.json) deploys the app to Vercel (`vercel --prod` in `frontend/`). The hosted build reads [frontend/hosted/.env](frontend/hosted/.env), which holds no key: the browser talks to `/api/chain`, an edge function ([frontend/api/chain.ts](frontend/api/chain.ts)) that forwards a fixed list of Blockfrost-style read endpoints, plus transaction submit and evaluate, to the provider set in the project's `CHAIN_API_URL` (or `BLOCKFROST_PROJECT_ID`) environment variable. Any other path is refused, so the key stays on the server and the proxy cannot be used for anything else. Chain reads are cached at the edge for a few seconds, transactions for a day.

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

Deployed with `just -f off-chain/Justfile settings-init 100`. Parameters are recorded in [off-chain/deployments/preprod.json](off-chain/deployments/preprod.json). The grant validator was redeployed on 10 December after the [security review](SECURITY.md); the protocol Settings are unchanged.

| Item | Value |
|---|---|
| Grant validator hash = grant token policy id | `00ba753e3c0fc382fba97ba974bc60f80ca82530bb154075ec80b586` |
| Grant script address | `addr_test1wqqt5af78s8u8qhm49a6ja9uvruqe2p9xza32sr4ajqttpsa8qk52` |
| Settings (protocol config) policy id = script hash | `839d37c3d874ca6e24288360d48d0f96523edf4942ba2d261fefb29b` |
| Settings address | `addr_test1wzpe6d7rmp6v5m3y9zpkp4ydp7t9y0klf9pt5tfxrlhm9xcnpwpk3` |
| Linear vesting (contracts-library) hash | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| Vesting (stream) address | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| Settings launch transaction | [`1eff66a8…`](https://preprod.cardanoscan.io/transaction/1eff66a8f9d22db71452d039ec10c4b0ceed319369cc2a0fac8e772313188302) |
| Protocol config | not paused, fee 100 bps (1%) |
| Committee `board` (2-of-3) approver script | `f2d69eaaccd9824068baece7bf5ee3b42315527f743e26289356e6e0` |
| Demo DAO: proposal / stake / vote validators | `36bce781…f18b` / `b2a657ca…883b` / `e72f6f10…6760` (full hashes in the deployment file) |
| Test stablecoin tUSD (6 decimals) | `fe5d4bfefa83462dea0769bfcfeb5355d2e699fb9a9d2ca71e615221` + `74555344` |

Run `just -f off-chain/Justfile status` to print these for any deployment.

### Live runs on preprod

The scripts in [off-chain/scripts/](off-chain/scripts/) ran each approval path against this deployment with short timings (`just -f off-chain/Justfile demo`, `demo-committee`, `demo-dao`, `demo-stablecoin`). The key demo uses one wallet for every role. The committee, DAO and stablecoin demos use separate wallets for the grantee, the committee members and the voters. The devnet test has a wallet that is neither funder nor grantee perform a clawback. The Dashboard tab of the web app shows all of these grants with their history.

**Key approver** ([demo.ts](off-chain/scripts/demo.ts))

| Step | Transaction |
|---|---|
| Grant A created: 20 + 30 ada, 1% fee paid, grant token minted | [`4a96188f…`](https://preprod.cardanoscan.io/transaction/4a96188faf40907c47bbb34a29a90bb1398af86c8bb3beb4bda56064630c59b0) |
| Evidence (IPFS CID) submitted for milestone 1 | [`3646c6d0…`](https://preprod.cardanoscan.io/transaction/3646c6d02061e118f383ef48e8c6611c8a4610e92147e1740573d65a62bdd277) |
| Milestone 1 approved: 20 ada into a contracts-library vesting stream | [`6e9f307c…`](https://preprod.cardanoscan.io/transaction/6e9f307ce018f90a8c7ffff1f2b72b77d2130e9301d1b4bc26991bb9961b410e) |
| Grantee claims the vested stream (library `claimParts`) | [`186bc84f…`](https://preprod.cardanoscan.io/transaction/186bc84f10d8833b06ad15b208542e4ad1104177433c24a77f6ea3c8f28c2a5a) |
| Grant B created with a 2-minute deadline | [`a107c32e…`](https://preprod.cardanoscan.io/transaction/a107c32e1462362110c4486bf3e23d19315b60ad88e3a6ada7c34ff81fed64ce) |
| Grant B expired: clawback to the refund address, token burned | [`cb34c647…`](https://preprod.cardanoscan.io/transaction/cb34c6479a4c1836592a3294882ba7f954094b6c54cbbc479e6003b971bb7a11) |

**2-of-3 committee** ([demo-committee.ts](off-chain/scripts/demo-committee.ts))

| Step | Transaction |
|---|---|
| Committee `board` launched (smart-wallet config in a library Settings UTxO) | [`18935059…`](https://preprod.cardanoscan.io/transaction/18935059d6fdbd4d9e68028da83a3bb73f03f223cafbc9e810aaa24d945eaddc) |
| Grant created: 15 + 25 ada, approver = the committee script | [`62bd3716…`](https://preprod.cardanoscan.io/transaction/62bd3716a19e94c1f86a204a35658b918aef1c9ac30e4abff10322cf88bb4802) |
| Grantee submits evidence | [`b746ff43…`](https://preprod.cardanoscan.io/transaction/b746ff43a38caef5ab672082468237469ff8ab296d7f65294043d2e4a97d1693) |
| One member alone: refused by `committee_approval` (not submitted) | |
| Members 1 and 3 approve milestone 1 | [`79fe8f7c…`](https://preprod.cardanoscan.io/transaction/79fe8f7c4c261a532332571d0f726b2d802c449df7010100a74a9d7de8e02123) |
| Grantee claims the 15 ada stream | [`c3dc2679…`](https://preprod.cardanoscan.io/transaction/c3dc26792eb43acb91cbf9eda749f43039436c2db2c813e253c0614dc02633c9) |

**DAO vote** ([demo-dao.ts](off-chain/scripts/demo-dao.ts)), on contracts-library's DAO (stake positions, proposal, votes, tally)

| Step | Transaction |
|---|---|
| 100 GOV minted: 10 to a proposer, 45 to each of two voters | [`6699f135…`](https://preprod.cardanoscan.io/transaction/6699f1359dcf0473ed93a39ae4a00eba9e38f6fab6cf6b7a2630525ad1fa0fc7) |
| DAO Settings launched (thresholds; 3 / 5 / 6 minute phases) | [`0daa9ac0…`](https://preprod.cardanoscan.io/transaction/0daa9ac02dd595f5c56ebe6692ffcc071815015e36e9b0d6e5cbbd7cfcadf5f2) |
| Stake positions: proposer, voter 1, voter 2 | [`0a172ab9…`](https://preprod.cardanoscan.io/transaction/0a172ab956dc2fb0d21e08c7d1764b6cf856818ffd3089a32527d972583458bd) [`357251a6…`](https://preprod.cardanoscan.io/transaction/357251a6298892570468ea346a6faa7f6999c1471d9be6827854aacb195e1d7b) [`16ad055f…`](https://preprod.cardanoscan.io/transaction/16ad055f214aa990e338fa19fe9b38f49c1c292e1c7547aba89fc0a0d3460231) |
| Grant created: 20 + 30 ada, approver = `dao_approval` for this grant | [`91a0a20e…`](https://preprod.cardanoscan.io/transaction/91a0a20ed43480acaac7327767881e5cedce88eaa54fea4f00c1551b01b57624) |
| `dao_approval` stake credential registered | [`f975c160…`](https://preprod.cardanoscan.io/transaction/f975c160db07af0866af29823e10ebbd5cd7681730d84addff79f4778d0bd9dd) |
| Grantee submits evidence | [`eecdac30…`](https://preprod.cardanoscan.io/transaction/eecdac30797788c455808c94d32c36bb2d67156e849ced5d50a131c0e169d8fa) |
| Proposal: option 0 approves milestone 1, option 1 rejects | [`0f717982…`](https://preprod.cardanoscan.io/transaction/0f717982fb275a6ade5abf75e3790d19545e3014df7f715f53b413d664f13773) |
| Draft accepted into voting | [`73618529…`](https://preprod.cardanoscan.io/transaction/73618529f5daecace2c5e76f073e006403ee3e0a1c7d39ba64edd1aabcce514b) |
| Voters 1 and 2 vote approve (45 GOV each) | [`c498c7b8…`](https://preprod.cardanoscan.io/transaction/c498c7b830f24a326e0f6d0dd7d0aeebc2a3fb91f0fc1583633e7a9e65334756) [`e346e3ca…`](https://preprod.cardanoscan.io/transaction/e346e3caaa4991c31b61ff0084596a4781617c1b5c19e2aa9d4ff9bb8afe8402) |
| Voting ended; votes tallied: 90 approve, 0 reject | [`07cfa89c…`](https://preprod.cardanoscan.io/transaction/07cfa89c8fd2bef253abc2762a08f3537479d505f1a0aaf51e2b31ea32ebad71) [`10cf28cd…`](https://preprod.cardanoscan.io/transaction/10cf28cdaa3203d2423da75dca0e55eb6531d6ec29dfe76d501f939655d1995b) |
| The grantee closes the proposal, which approves milestone 1 in the same transaction (20 ada into a stream) | [`ecb93cd6…`](https://preprod.cardanoscan.io/transaction/ecb93cd6354460979c4a7965c3d5fc7e5ad68734ed4c4f068e79f1aad732b45a) |

**Stablecoin grant** ([demo-stablecoin.ts](off-chain/scripts/demo-stablecoin.ts)). Preprod has no canonical stablecoin, so the demo mints a test one, tUSD.

| Step | Transaction |
|---|---|
| 100,000 tUSD minted (native script, operator key) | [`c09c469a…`](https://preprod.cardanoscan.io/transaction/c09c469acc312e767de4eacc4ef4d8eaadb204dc6a1a7eb074dcfc9ca30b58b8) |
| Grant created: 250 + 500 tUSD, 1% fee paid in tUSD | [`b57a23a4…`](https://preprod.cardanoscan.io/transaction/b57a23a4601eba7d95b41a59a54183ac3eb9c68a63577886d2fb0df7508a95d8) |
| Grantee submits evidence | [`9257e2f8…`](https://preprod.cardanoscan.io/transaction/9257e2f8f578f3f56d6f14402f412eea0d074448ee41911695530eab64c7bafd) |
| Milestone 1 approved: 250 tUSD into a vesting stream | [`70a8f013…`](https://preprod.cardanoscan.io/transaction/70a8f01330edb0bbc7e8d3c8b6d81a64b37e5aac57ac14fe1f424e51b57ef6fa) |
| Grantee claims 250 tUSD | [`b20c1856…`](https://preprod.cardanoscan.io/transaction/b20c1856806d0ab4edc18cf5f9936b8bf05b9bb01e106527cbd973032dfd7feb) |

The first tUSD run found a bug: a token grant locked too little ada for its datum once evidence was added. It is fixed and recorded in [SECURITY.md](SECURITY.md). The grant from that run ([`e03b93bb…`](https://preprod.cardanoscan.io/transaction/e03b93bb7c374883929861d05cb36900b04d2f2478370e2a73ca83f4154b6f74)) is still open.

Grant A, the committee grant, the DAO grant and the tUSD grant each still have their second milestone open, so they show up in the web app.

## Security notes

- The full invariant list (I1–I9) and trust assumptions are in [spec/grants.md](spec/grants.md).
- [SECURITY.md](SECURITY.md) lists each review finding, its fix and the test that covers it, and the known limitations.
- The approver decides whether work is done, within the milestone's decision window (deadline plus review period). The protocol makes that decision public and evidence-backed, and it cannot move funds anywhere except the grantee's stream or the refund address.
- The operator can pause new grants and change the fee for future grants, but cannot touch any grant's funds. Pausing never traps funds: submit, approve, clawback and vesting claims keep working.
- contracts-library is pre-release and not audited, and neither is this project. Use it on test networks only.

## Repository layout

```
grant-milestones/
├── on-chain/      Aiken validators (grant, committee_approval, dao_approval) and tests
├── off-chain/     MeshJS library, CLI, live demos (scripts/) and devnet e2e test
├── frontend/      Vite + React web app (CIP-30 wallets)
├── devnet/        Yaci DevKit lifecycle for `just test`
├── spec/          Protocol specification
├── docs/          Pitch deck and demo video (and their generators)
└── blueprint/     CIP-57 blueprint, written by the on-chain build
```

The network is set by `CARDANO_NETWORK` in [.env](.env) (`preprod`). A local devnet takes over automatically when `INDEXER_URL` is set (`just -f devnet/Justfile dev`).

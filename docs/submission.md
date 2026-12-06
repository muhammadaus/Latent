# ETHGlobal submission kit

Everything for the submission form and the demo video. Deadline: **Sunday 6 December 2026, 12:00 pm EST
(17:00 UTC)**.

## 1. Images (in [`submission/`](submission/), 1920×1080 or wider)

| File | Use it for |
|---|---|
| `logo-512.png` | Logo field (512×512) |
| `cover-1280x720.png` | Cover image field (16:9) |
| `slide-1.png` … `slide-6.png` | Cover image (slide 1), gallery, and the slides in the video. Source: [`slides.html`](submission/slides.html) (open it in a browser and press F11 to present) |
| `site-hero.png` | The order-book simulator on the live site |
| `site-live.png` | The live Hedera section: HCS decisions plus contract state, read in the browser |
| `site-guardian.png` | The Guardian panel on the site |
| `hashscan-topic.png` | HCS topic 0.0.11760206 with both Guardian decisions |
| `hashscan-contract.png` | LatentRegistry on HashScan: **VERIFIED, Full Match** |
| `hashscan-tx.png` | The Guardian's re-price commit transaction, SUCCESS |

Suggested gallery order: slide-1, site-hero, site-live, hashscan-topic, hashscan-contract, slide-3, slide-5.
Regenerate everything with `NODE_PATH=$(npm root -g) node docs/submission/render.mjs`.

## 2. Demo video (target 3:30; the rules allow 2 to 4 minutes)

**Rules to respect:** your own voice (no text-to-speech or AI voiceover); screen recording, not a phone camera;
720p or higher; no speed-up; no music with text on screen; at most 4 bullets per slide (all slides comply).
Cuts between takes are allowed. A desktop screen recorder at 1080p works, for example OBS or the built-in
recorders on macOS (Cmd+Shift+5) and Windows (Win+Alt+R in Xbox Game Bar).

### Before you hit record

1. Browser tabs, in order:
   1. `docs/submission/slides.html` (local file, full screen)
   2. https://latent-demo.netlify.app/
   3. https://hashscan.io/testnet/topic/0.0.11760206 (click **Messages**; accept or reject cookies first)
   4. https://hashscan.io/testnet/contract/0xc76590deabbc357dc25e55bb5621d6b997f1a57b
   5. https://hashscan.io/testnet/transaction/0x846211b3a682c48fbc54b8c7805f99dfe05eb0c95bc2cfd2ca0226ac8fa5fd50
2. Editor open on [`LatentLiquidityHook.sol`](../contracts/contracts/hooks/LatentLiquidityHook.sol), lines 60–100.
3. Terminal, large font (18 pt or more), in the repo:
   - Run `./scripts/e2e.sh` once **before** recording and leave the output on screen, or record it and cut the wait.
   - Have these ready for live testnet reads (no key needed, read-only):

```bash
cd agent && LATENT_NETWORK=hederaTestnet npx tsx src/cli.ts book 10
```

```bash
LATENT_NETWORK=hederaTestnet npx tsx src/guardian.ts
```

```bash
ENS_CHAIN=sepolia LATENT_NETWORK=hederaTestnet npx tsx src/cli.ts ens latent-demo.eth
```

Expected (checked from the build session at 10:00 UTC):

```text
WETH/USDC   reference (oracle, no pool on this network) $3,000
latent advertised 25 WETH | executable now 20 WETH
  #2 $3,003 for 5 WETH  reliability 100%
  #3 $3,045 for 10 WETH  reliability 100%
observed: WETH $3000; vault 100 (util 85%, live #3); collateral 10 (util 0%, HF 2.75, live #2)
decision [rules]: hold
  why: Commitments match current utilisation, yield and health.
```

### Script

Speak it in your own words; the lines below are a guide. Times are cumulative.

| Time | On screen | Say |
|---|---|---|
| **0:00–0:20** | Slide 1 | "This is Latent. Today, if you want to sell tokens through a market, you first have to pull them out of whatever they are doing: lending, staking, collateral. Latent lets that capital stay productive until the moment it actually trades." |
| **0:20–0:45** | Slide 2 | "A seller publishes a revocable willingness to sell, while the tokens stay in their vault. The price isn't fixed. It's a function of the opportunity cost: how utilised the vault is, what it yields, how healthy the loan is. And every condition is checked on-chain at the moment of the fill." |
| **0:45–1:25** | Site, top section (buy size 12). Close the "How to read this" note. Point at the dashed line, then the two dots on it. Then drag **Vault utilisation** from 40% to 85% and pause on the pop-up | "Here's the order book. Left to right is how much WETH you buy, bottom to top is the price. The orange line is a Uniswap pool: every WETH you take out of it costs more than the last. The green bars are latent offers, tokens still earning in a vault or backing a loan, each at one flat price. The dashed line is my buy: 12 WETH. Two dots compare the cost. Buying all 12 from the pool, the last one costs $3,210 and I'd average $3,114. With Latent, all 12 come from the vault offer at $3,003. That's the saving in the box below. The seller's tokens sit in a lending vault, earning interest. Now borrowers take more of the vault: 85% of it is lent out. The money left in it is scarce and earns more, so selling costs the seller more. Their asking price steps up from $3,003 to $3,015: that extra over the market price is their premium, shown in this box. Still far below the pool. That pricing rule runs on-chain, in the same formula as the Solidity contract." |
| **1:20–1:40** | Slide 3 | "Under the hood: a registry holds the commitments and encumbers the capital, so the same ETH can't be advertised twice. Solvers, AI agents and a Uniswap v4 hook discover it. Settlement re-checks every condition, unwinds the position, and verifies the buyer actually received the tokens, all in one transaction." |
| **1:40–2:00** | Slide 4 | "Sellers shouldn't babysit this, so there's an agent: the Guardian. It observes the positions, decides with Claude or with deterministic rules, passes guardrails written in code, not in a prompt, executes on-chain, and writes every decision to the Hedera Consensus Service." |
| **2:00–2:35** | Site, scroll to **Live on Hedera testnet**. Then the HashScan topic tab (Messages), then the transaction tab | "This part is live. This page reads Hedera testnet directly from the browser. Message 1: the Guardian held at 40% utilisation. Then we drained the vault to 85%, and in message 2 it revoked the cheap offer and re-committed 20 WETH at a higher premium. Here's the same topic on HashScan, with the rationale and the transaction hashes, and here's that transaction: success." |
| **2:35–2:50** | HashScan contract tab: VERIFIED, Full Match; click **Source** briefly | "All ten contracts are source-verified on HashScan, so anyone can read exactly what ran. The agent also created and funded its own Hedera account; no manual setup." |
| **2:50–3:05** | Terminal: run the two testnet commands | "A solver sees the same thing from the command line: 25 WETH advertised, 20 executable right now, ranked by price and reliability. The Guardian re-reads the chain and holds, because the price now matches the conditions." |
| **3:05–3:25** | Editor: `LatentLiquidityHook.sol` lines 69–95, then the terminal line `v4 swap: 10 WETH filled from latent liquidity …` from `e2e.sh` | "For Uniswap, Latent is a v4 hook. In beforeSwap it fills from a commitment first, never worse than pool spot, using flash accounting and beforeSwapReturnDelta. Locally, against the real PoolManager, a 10 ETH swap fills from latent liquidity and only the remainder hits the curve." |
| **3:25–3:40** | Terminal: run `ENS_CHAIN=sepolia LATENT_NETWORK=hederaTestnet npx tsx src/cli.ts ens latent-demo.eth` | "And with ENS, a seller is found by name. latent-demo.eth on Sepolia lists commitments that live on Hedera, and each one is checked on-chain to really belong to that name. Both verify." |
| **3:40–3:55** | Slide 6 | "Latent: liquidity that stays productive until it trades. 79 passing tests, live on Hedera, and a production deploy path to Base. Thanks for watching." |

If you run long, cut the 1:20–1:40 slide (slide 3) first, then shorten the 3:25 ENS beat to slide 5.

## 3. Form text

**Project name:** Latent

**Short description (≤ 100 characters):**
Revocable sell offers on vault and collateral positions, managed by an AI agent and filled on-chain.

**Description:**

Latent turns capital that is busy elsewhere (in lending vaults or as loan collateral) into discoverable sell-side
liquidity, without withdrawing it. A seller publishes a soft, revocable commitment: "up to 20 of my 100 ETH in
this vault are for sale". The price is not a fixed limit. It is a function of the opportunity cost of unwinding:
oracle price plus a premium that rises with vault utilisation and yield. Collateral is sold only if the sale
improves the loan's health, and nothing sells if a withdrawal is not possible.

Buyers reach that liquidity three ways: solvers call `tryFill`, AI agents use an MCP server, and swaps on a
Uniswap v4 pool are filled from commitments in `beforeSwap` when the seller's price beats pool spot. Every fill
re-checks the seller's conditions on-chain, unwinds the position, settles, and verifies that the buyer received
the tokens, in one transaction. A registry encumbers committed capital so it cannot be counted twice, and keeps
fill, failure and revocation counts so solvers can rank sellers by reliability.

The **Guardian** agent manages a seller's commitments: observe → decide (Claude, or deterministic rules) →
guardrails in code (position caps, human approval above a size, own commitments only) → execute on-chain → audit
to the Hedera Consensus Service. It runs live on Hedera testnet with all ten contracts source-verified on HashScan.
Sellers and agents are discoverable by ENS name through a `latent.commitments` text record verified on-chain.

**How it's made:**

Solidity 0.8.26 (via-IR, Cancun) with Hardhat and viem: registry, settlement, an opportunity-cost policy, adapters
for ERC-4626 vaults, Morpho Blue and a generic lending market, a Chainlink oracle with an L2 sequencer check, and a
Uniswap v4 hook (`beforeSwap` + `beforeSwapReturnDelta`, address mined with CREATE2 from TypeScript). 54 contract
tests, including the hook against the real v4 `PoolManager` and an adversarial adapter that tries to make a buyer
pay for nothing.

The agent side is TypeScript: discovery that reports honest executable depth, a planner that fills latent-first
and sends the rest to the AMM, a plain-English → policy compiler (Claude structured outputs, clamped by
guardrails), ENS resolution with a spoofing check, an MCP server, and the Guardian. On Hedera, contracts go through
the Hashio JSON-RPC relay, the audit trail uses `@hashgraph/sdk` for HCS, and a bootstrap script generates the
agent's key and funds it, relying on Hedera's auto account creation, so the demo is one command. Contracts are
verified through Sourcify, which HashScan reads. The homepage is a static page on Netlify that reads the live
contracts and the HCS topic straight from the browser (Hashio + mirror node). Built with Claude Code; see "AI
usage" below.

**Links:** repo https://github.com/muhammadaus/Latent · live demo https://latent-demo.netlify.app

## 4. Partner prizes

### Hedera

**How we used it.** The whole demo runs on Hedera testnet: 10 contracts deployed through the Hashio JSON-RPC relay
and source-verified on HashScan, plus 28 successful transactions. The Guardian agent executes on-chain and publishes
each decision (observation hash, decision, rationale, guardrail notes, tx hashes) to HCS topic
[0.0.11760206](https://hashscan.io/testnet/topic/0.0.11760206), so a seller, or anyone, can audit what the agent did and why.
The bootstrap gives the agent its own key and funds its EVM address; Hedera creates the account automatically
([0.0.11760205](https://hashscan.io/testnet/account/0.0.11760205)). The live site reads the HCS messages from the mirror
node in the browser. Code: [`guardian.ts`](../agent/src/guardian.ts), [`audit.ts`](../agent/src/audit.ts),
[`hedera-bootstrap.ts`](../agent/scripts/hedera-bootstrap.ts).

**Feedback.**
- Auto account creation by sending HBAR to a fresh EVM address is excellent for agents: no account-creation step.
- Two stacks: EVM work goes through JSON-RPC, but HCS needs the gRPC SDK. Networks that block gRPC lose the audit
  trail; an HCS submit path through the relay or a REST endpoint would help.
- The mirror node's open CORS made a no-backend live page possible.
- `eth_estimateGas` fails with "Sender account not found" for an address that has not received HBAR yet, which
  makes pre-funding simulation awkward.
- Verification through Sourcify worked well once we found that HashScan reads it; a pointer to the Sourcify APIv2
  in the HashScan UI would save time.

### Uniswap Foundation

**How we used it.** [`LatentLiquidityHook.sol`](../contracts/contracts/hooks/LatentLiquidityHook.sol) is a v4 hook with
`beforeSwap` + `beforeSwapReturnDelta` (flags `0x0088`). It sizes a fill at pool price, caps it by what the
commitment can deliver now, refuses to fill worse than pool spot (`getSlot0`), and settles with flash accounting
(`take` the input → `settlement.fill` → `sync`/transfer/`settle` the output → return the delta). Tested against the
real `PoolManager`; `hookData` lets a solver name a commitment. The hook address is mined with CREATE2 from
TypeScript.

**Feedback:** [`FEEDBACK.md`](../FEEDBACK.md). In short: flash accounting made the hook simple; `BeforeSwapDelta`
sign conventions took the most time; a missing `sync` before an ERC-20 transfer fails with a generic error; hook
mining is Foundry-centric; `@uniswap/v4-core` from npm needed `solmate` installed manually; a hook only applies to
new pools, so a sidecar liquidity source cannot reach existing pools.

### ENS

**How we used it.** ENS is Latent's identity and discovery layer
([`ens.ts`](../agent/src/ens.ts), [tests](../agent/test/ens.test.ts)). A seller or agent publishes a
`latent.commitments` text record (chain-qualified references such as `eip155:296:0xRegistry:1,2`) and an optional
`latent.intent` record with their plain-language policy. A solver resolves `alice.eth`, reads the records, and keeps
only commitments whose on-chain seller equals the name's address; a spoofed record is flagged `SELLER_MISMATCH`.
One L1 name points to liquidity on Hedera, Base or any EVM chain.

**Live:** `latent-demo.eth` on Sepolia ENS points to the Guardian's seller
account and lists commitments #2 and #3 on Hedera testnet. A name on Ethereum resolves to liquidity on Hedera, and
both commitments are verified against the Hedera registry:

```text
$ ENS_CHAIN=sepolia LATENT_NETWORK=hederaTestnet npx tsx src/cli.ts ens latent-demo.eth
latent-demo.eth -> 0x1c98F9a665078d76A2a5C9482d9B52Bc96703e8c
  intent: "Sell up to 20 WETH from my vault at oracle plus a utilisation premium"
  latent.commitments: "eip155:296:0xc76590deabbc357dc25e55bb5621d6b997f1a57b:2,3"
  verified commitments on hederaTestnet: 2, 3
```

Before the address record was changed from the registering wallet to the seller, the same name resolved to a
different address, and the check would have rejected the commitments (`SELLER_MISMATCH`).

**Feedback.**
- There is no standard text-record key for "where this account's offers or agent endpoints live"; we chose
  `latent.*` and kept keys in one place so they can move to an ENSIP agent-record key once one is settled.
- Chain-qualified references (CAIP-style) in a text record work, but resolvers cannot validate them; a typed
  record would let wallets show them.

## 5. AI usage (for the form)

Built in one Claude Code session during the hackathon. **The author** wrote the specification (idea, mechanism
comparison, pricing table, open questions), chose the partners, reviewed and redirected the work at each step,
funded and ran the live Hedera demo, and recorded the video. **Claude** generated all code and documentation in the
repo: `contracts/` (Solidity, tests, deploy and verification scripts), `agent/` (TypeScript), `scripts/`, `site/`,
`docs/` and the Markdown files, running the test suite before each commit.

- The specification and planning artifacts: [`docs/prompts.md`](prompts.md).
- Per commit, what was asked, what the AI did, and how it was verified: [`docs/ai-usage.md`](ai-usage.md).
- Every commit carries a `Co-Authored-By: Claude` trailer and a session link.
- New vs reused: all code in the repo is new. Libraries used unmodified via npm: Uniswap `v4-core`, OpenZeppelin,
  solmate, viem, Hardhat, `@hashgraph/sdk`, the Anthropic SDK and the MCP SDK.

## 6. Q&A prep

**Inspiration.** Market making forces a choice between earning yield and quoting liquidity. Most on-chain capital
sits in lending, staking and collateral, invisible to buyers even when its owners would sell at the right price.
Committing to sell and making an asset available for trading are different things, and nobody had built a market
for the first.

**Why these tools.**
- *Hedera*: cheap, fast EVM for an agent that acts often, plus HCS as a tamper-evident log of its decisions.
- *Uniswap v4 hooks*: let latent liquidity meet ordinary swaps without a new DEX.
- *ENS*: a human-readable handle across chains.
- *Claude*: decides inside a fixed action space with guardrails in code, and has a deterministic fallback, so
  the agent never depends on the model to be safe.
- *Claude Code*: built the system fast while the author directed the design.

**Challenges.**
- **Honest depth:** advertised ≠ executable. Discovery reports what each position can deliver now, and the registry
  encumbers capital so it is never double counted.
- **Trusting adapters:** settlement checks the buyer's balance change, so a buggy or malicious adapter cannot make a
  buyer pay for nothing (adversarial test).
- **v4 delta signs** in `beforeSwapReturnDelta`.
- **Hedera's two stacks:** JSON-RPC for contracts, gRPC for HCS. The agent falls back to a local log if HCS is
  unreachable, rather than stopping.
- **Verification:** Sourcify rejected one contract because a stale build had different bytecode. The verify script
  now picks the build that matches the current artifact.

**Likely judge questions.**
- *Why would a seller accept this?* They keep earning yield. They sell only at a premium that covers the
  opportunity cost, and they can revoke at any time.
- *What stops fake liquidity?* Encumbrance, on-chain checks at the fill, and public fill/failure counts. Solvers rank
  by reliability, and `tryFill` lets a solver skip a failing seller without reverting the whole route.
- *Mainnet?* The solver path works with existing vaults and pools today. `deploy-production.ts` deploys with
  Chainlink feeds and an on-chain preflight for Base. It still needs an audit.
- *Is the agent safe?* Its actions are limited in code: at most 30% of a position, human approval above 10 units,
  and only the seller's own commitments. Every decision is public on HCS.

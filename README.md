# Latent: liquidity that stays productive until it trades

> Capital should not have to stop being productive to express its willingness to be traded.

**Latent lets anyone holding tokens in a lending vault or as loan collateral publish a programmable,
revocable willingness to sell, without withdrawing anything.** Solvers, AI agents and Uniswap v4 swaps
discover that *latent* liquidity. A fill checks the seller's live conditions on-chain (price, vault
utilisation, yield, health factor, withdrawability), then unwinds the position and settles the trade
in one transaction.

Built for ETHGlobal **Agentic Markets** (3–10 December 2026).

```text
$ ./scripts/e2e.sh                      # local chain, real contracts, nothing mocked in the agent path
latent advertised 25 WETH | executable now 25 WETH
v4 swap: 10 WETH filled from latent liquidity for $30,030, remainder via pool   (pool spot was $3,020)
plan: 8 WETH latent for $24,024, 0 WETH left for the AMM; saves >= $163.13 vs AMM spot
tools: latent_book, latent_plan_buy, latent_compile_policy, latent_resolve_seller
```

---

## 1. The idea in one table

Committing to sell an asset is different from making it available for trading. Today, quoting
liquidity means taking capital out of lending, staking or collateral.

| Mechanism | Seller's obligation | Capital while waiting |
|---|---|---|
| AMM liquidity | Immediate execution | Deposited into the AMM, not earning elsewhere |
| Limit order | Execute if matched | Usually escrowed |
| Call option / forward | Must deliver if exercised / at expiry | Collateralised |
| **Latent commitment** | **Conditional, revocable willingness to sell** | **Stays in its vault, earning, until a qualifying fill** |

If the seller can still refuse, this is not an option. It is a conditional liquidity commitment, and
its price is a **function of the opportunity cost of unwinding**, not a constant:

| Vault conditions | `OpportunityCostPolicy` |
|---|---|
| Low utilisation | oracle + 0.1% |
| High utilisation | oracle + 0.5% |
| High yield | oracle + 1% |
| Collateral approaching liquidation | sell at oracle if the sale improves health (proceeds repay the loan in the same tx) |
| Sale would leave HF below the seller's minimum | reject |
| Withdrawal unavailable | reject |

## 2. What is built

| Layer | Where | What it does |
|---|---|---|
| Registry | [`LatentRegistry.sol`](contracts/contracts/core/LatentRegistry.sol) | Soft commitments; **per-position encumbrance prevents double counting**; public fill / failure / revocation counters → reliability score |
| Policy | [`OpportunityCostPolicy.sol`](contracts/contracts/policies/OpportunityCostPolicy.sol) | Dynamic supply curve from the table above |
| Adapters | [`ERC4626Adapter`](contracts/contracts/adapters/ERC4626Adapter.sol), [`CollateralAdapter`](contracts/contracts/adapters/CollateralAdapter.sol) | Normalise vault shares and loan collateral: availability, utilisation, yield, health before/after, atomic unwind |
| Settlement | [`LatentSettlement.sol`](contracts/contracts/core/LatentSettlement.sol) | `quote` → `fill` (atomic: pay seller or repay their debt, then vault → buyer); `tryFill` attributes seller-side failures without punishing policy rejections |
| Uniswap v4 hook | [`LatentLiquidityHook.sol`](contracts/contracts/hooks/LatentLiquidityHook.sol) | In `beforeSwap`, fills from a commitment first if the seller's price ≤ pool spot; only the remainder hits the curve |
| Discovery + solver | [`agent/src/discovery.ts`](agent/src/discovery.ts), [`planner.ts`](agent/src/planner.ts) | Honest depth (`min(advertised, available)` per position), latent-first plan ranked by price and reliability |
| Seller agent | [`agent/src/compiler.ts`](agent/src/compiler.ts) | Plain English → policy via Claude structured outputs, bounded by deterministic guardrails |
| ENS | [`agent/src/ens.ts`](agent/src/ens.ts) | `alice.eth` → verified commitments on any chain (`latent.commitments` text record) |
| MCP server | [`agent/src/mcp.ts`](agent/src/mcp.ts) | Other AI agents query, plan and (opt-in) execute |

The architecture, sequence diagrams and design decisions are in [`docs/architecture.md`](docs/architecture.md).

## 3. Run it

Requirements: Node 22. No API keys, RPCs or native compilers needed (solc comes from npm).

```bash
npm ci --prefix contracts && npm ci --prefix agent
```

```bash
./scripts/e2e.sh
```

Individual checks:

```bash
npm test --prefix contracts   # 40 Hardhat tests: registry, policy, settlement, reliability, collateral rescue, v4 hook
```

```bash
npm test --prefix agent       # 17 node:test tests (+1 that calls Claude when ANTHROPIC_API_KEY is set)
```

Agent CLI against a running chain (`npx hardhat node`, then `npm run deploy:localhost --prefix contracts`):

```bash
cd agent && npx tsx src/cli.ts book 10
```

```bash
npx tsx src/cli.ts compile "If I get close to liquidation, sell up to 5 ETH to repay my loan"
```

Deploy to Hedera testnet (EVM via the Hashio JSON-RPC relay, chain 296):

```bash
DEPLOYER_PRIVATE_KEY=0x... SEED=true npm run deploy:hedera --prefix contracts
```

## 4. Limitations (current status, honestly)

- **Oracle:** deployments use `MockOracle`. The v4 hook already bounds fills by pool spot; production needs a
  manipulation-resistant feed and/or TWAP bound.
- **Protocol integrations:** adapters target ERC-4626 and a minimal `ILendingMarket`. Aave v3 / Morpho / Euler
  need thin wrappers (each protocol authorises withdrawals differently).
- **Hook scope:** exact-input swaps buying the commitment's asset; compares against spot, not post-impact price.
- **Reliability** counts are raw. Solvers should time-weight them. An attacker who drains vault liquidity can
  cause recorded failures, but that signal is still true: the advertised liquidity was not executable.
- **Not deployed to a public network from this repo yet.** The build sandbox blocks outbound RPC. Scripts and
  network configs for Hedera testnet and Base Sepolia are included.
- **Claude path** is type-checked against `@anthropic-ai/sdk` 1.17 and covered by an opt-in test. It was not
  executed in the build sandbox (no key); the offline rule parser is what `e2e.sh` exercises.
- Unaudited hackathon code.

## 5. Sponsor prizes targeted

Prize list as found on 6 December 2026: ETHGlobal's prizes page lists Hedera ($15k), Uniswap Foundation ($5k)
and ENS ($5k); aggregators list Tachi and Particle at about $1.75k each. Detailed per-track requirements could not
be fetched from the build environment, so **re-check each track's rules before submitting**.

| Sponsor | How Latent uses it | Evidence |
|---|---|---|
| **Uniswap Foundation** | A v4 hook with custom accounting (`beforeSwapReturnDelta`) makes productive-capital liquidity reachable from ordinary v4 swaps; the pool price bounds every latent fill | [`LatentLiquidityHook.sol`](contracts/contracts/hooks/LatentLiquidityHook.sol), [tests](contracts/test/LatentLiquidityHook.test.ts) against the real `PoolManager`; CREATE2 flag mining in [`deploy.ts`](contracts/scripts/deploy.ts) |
| **Hedera** | All contracts are plain EVM and deploy to Hedera testnet through the Hashio relay; the solver agent is a DeFi agent that plans and executes fills, and is reachable by other agents over MCP | [`hardhat.config.ts`](contracts/hardhat.config.ts) (`hederaTestnet`), [`agent/src/chain.ts`](agent/src/chain.ts) (chain 296), [`mcp.ts`](agent/src/mcp.ts) |
| **ENS** | Names are the human-readable, chain-agnostic handle for sellers/agents; commitments published as text records and verified against on-chain sellers | [`ens.ts`](agent/src/ens.ts), [tests](agent/test/ens.test.ts) including the spoofing case |
| Tachi, Particle (Bloxchain) | Not targeted: their track requirements could not be confirmed, and an integration that only names them would not be meaningful | n/a |

## 6. How AI was used to build Latent

**Disclosure:** Latent was written in a single **Claude Code** session (cloud environment, Claude Opus 5.5) on
6 December 2026, inside the hackathon window. AI wrote most of the code, tests, scripts and documentation.
The author supplied the idea, the targets and the standards, and is responsible for what is submitted.
Every commit is attributed (`Co-Authored-By: Claude` plus a `Claude-Session` link). Following the finalist analysis
("AI attribution alone is not a rationale"), each commit body also says *why* the change exists and *how* it was
verified.

### 6.1 What the author provided

| Input | Used for |
|---|---|
| The design notes: soft commitment vs. option table, the vault-conditions → selling-policy table, the "100 ETH / 20 sellable / HF ≥ 1.8 / revocable" example, the open questions (reliability, double counting, economics) | The product spec. Each table row became a contract branch and a test (e.g. `OpportunityCostPolicy.test.ts` has one test per policy row) |
| "Target the Agentic Markets sponsor prizes" | Choice of a Uniswap v4 hook, ENS identity and a Hedera-deployable EVM stack (§5) |
| "Refer to past hackathons on how commits work" + the [`ethglobalexplorer-analysis`](https://github.com/muhammadaus/ethglobalexplorer-analysis) repo | Commit granularity, message format, CI and README order (§7) |
| Review feedback | E.g. this section was rewritten after the author pointed out the first version described AI *in the product* rather than AI *in the build* |

### 6.2 The loop behind every commit

1. **Slice:** AI proposes the next vertical slice from the spec (interfaces + implementation + tests for one capability).
2. **Draft:** AI writes the Solidity / TypeScript and the tests.
3. **Run:** AI compiles and runs the tests in the session's sandbox and fixes failures *before* committing. Nothing
   was committed red.
4. **Record:** the commit body states problem → change → verification command and result → limitation, and the
   same commit appends a row to [`docs/ai-usage.md`](docs/ai-usage.md).
5. **Review:** the author reviews the pushed branch and redirects (see 6.4).

### 6.3 What AI did vs. what was decided, by area

| Area | AI did | Decided by the author's brief | Verified by |
|---|---|---|---|
| Toolchain | Picked Hardhat 2 + viem with the npm `solc` (solcjs) build when native compiler downloads were blocked | Offline-reproducible builds for judges and CI | Probe compile, then CI-equivalent clean-clone run |
| Registry & settlement | Designed per-position encumbrance, `tryFill` failure classification, pull-payment-first ordering, one-failure-per-block cap | Double counting and reliability must be enforced, not just described; rejections are the seller's right | 31 Hardhat tests at that point |
| Policy & collateral | Encoded the policy table; built the lending-market mock and repay-before-release rescue path | The table itself and the HF ≥ 1.8 example | Worked numeric cases in tests (HF 1.0725 → ~1.23) |
| Uniswap v4 hook | Implemented custom accounting (`BeforeSwapDelta`), flag-address deployment (`hardhat_setCode` in tests, CREATE2 salt mining for real chains) | Target the Uniswap prize; never fill worse than pool spot | 5 tests against the real `PoolManager`; mined address `…8088` |
| Agent | Discovery, planner, executor, CLI, ENS records format, MCP server, Claude policy compiler + guardrails | "A liquidity source solvers query, not another DEX"; the LLM proposes and never signs | 17 agent tests; `scripts/e2e.sh` on a live local node |
| Docs & CI | README, architecture diagrams, CI workflow, this disclosure | README order and CI separation from the finalist analysis | Figures copied from command output, not estimated |

### 6.4 Where AI was wrong, blocked, or redirected

These all happened during the session:

| Event | Resolution | Commit |
|---|---|---|
| Downloading Foundry binaries was blocked by the environment's safety policy | Switched to Hardhat + solcjs from npm instead of working around the block | `0af9d80` |
| First registry test run: rejection assertions were not awaited (chai-as-promised missing), so stray transactions caused a misleading expiry failure | Installed the plugin, re-ran, all green before committing | `ecb3f62` |
| Uniswap v4-core imports `solmate`, and Hardhat 2 has no remappings | Added `solmate` from npm rather than patching v4-core | `a16987a` |
| The e2e run exposed a CLI display bug (`expiry: noneh`) | Fixed in the same slice | `a8f3b71` |
| The ETHGlobal prizes page was unreachable from the sandbox | Prize data taken from dated search results and flagged as "re-check before submitting" instead of guessed | README §5 |
| The Claude-backed policy compiler could not be executed (no API key in the sandbox) | Type-checked against the SDK, covered by an opt-in test, and listed under Limitations | `c3fb4a4` |
| The first README explained AI *inside the product*, not *how the project was built* | Rewritten after author feedback (this section) | README commit |

### 6.5 How to audit the AI involvement

```bash
git log --reverse --format='%h %s%n  %(trailers:key=Co-Authored-By,valueonly,separator=%x2C )'
```

- [`docs/ai-usage.md`](docs/ai-usage.md) is the per-commit history log: human direction → AI contribution →
  verification. It is a record of how the code was produced, not a status page; §4 is the current status.
- Every verification claim in a commit body is a command CI also runs (§7), so it can be reproduced rather than trusted.

### 6.6 AI inside the product (for completeness)

- **Seller agent:** Claude turns plain-language intent into policy parameters via structured outputs. Deterministic
  guardrails then clamp the result, and the seller reviews and signs. Without an API key a rule-based parser is used.
- **MCP server:** other AI agents can read the book, plan buys and compile policies. Execution is opt-in.
- **Solver:** deliberately *not* an LLM. Money movement is deterministic and unit-tested.

## 7. How the commit history is organised (and why)

The history follows what a measured comparison of ETHGlobal finalist repositories found useful to reviewers
([`muhammadaus/ethglobalexplorer-analysis`](https://github.com/muhammadaus/ethglobalexplorer-analysis), collected
26 September 2026; 552 accessible finalist repos, 28,036 history entries):

- Directly submitted finalists had a median of 49 commits; the median repo had 0% conventional-commit subjects and ~3% of commits with a body. Commit count
  does not separate projects, but **clear, reviewable units** make a judge's job easier. That is the target here,
  not volume.
- **One vertical slice per commit**: interfaces + implementation + tests together (e.g. registry, then policy,
  then settlement, then reliability, then collateral, then hook, then agent layers). Every commit builds and
  passes its tests.
- **Conventional, scoped subjects** (`feat(hook): …`, `feat(agent): …`, `ci: …`) and bodies written as
  **problem → change → verification (command + result) → limitation**.
- **CI runs the same commands** the commit bodies cite, offline, so claims are reproducible.

```bash
git log --reverse --format='%h %s'
```

## Repository map

```text
contracts/                 Hardhat 2 + viem, solc 0.8.26 (solcjs from npm), EVM cancun
  contracts/core/          LatentRegistry, LatentSettlement
  contracts/policies/      OpportunityCostPolicy
  contracts/adapters/      ERC4626Adapter, CollateralAdapter
  contracts/hooks/         LatentLiquidityHook (Uniswap v4), HookFactory (CREATE2)
  contracts/interfaces/    IVaultAdapter, ISellingPolicy, IPriceOracle
  contracts/mocks/         test doubles: lending vault/market, oracle, ERC-20, v4 imports
  test/                    40 tests
  scripts/                 deploy.ts (seeded demo, Hedera/Base), export-abis.ts
agent/                     TypeScript, viem, @anthropic-ai/sdk, MCP SDK
  src/                     discovery, planner, executor, compiler, policy, ens, mcp, cli
  test/                    node:test suites
scripts/e2e.sh             one-command demo used by CI
docs/                      architecture.md, ai-usage.md
```

## License

MIT for Latent's own code. The Uniswap v4-core contracts imported from npm keep their own licence (BUSL-1.1);
they are compiled for tests and the demo pool only.

# Latent: liquidity that stays productive until it trades

> Capital should not have to stop being productive to express its willingness to be traded.

**Latent lets anyone holding tokens in a lending vault or as loan collateral publish a programmable,
revocable willingness to sell, without withdrawing anything.** Solvers, AI agents and Uniswap v4 swaps
discover that *latent* liquidity. A fill checks the seller's live conditions on-chain (price, vault
utilisation, yield, health factor, withdrawability), then unwinds the position and settles the trade
in one transaction. An AI **Guardian** manages each seller's commitments as conditions change.

Built for ETHGlobal **Agentic Markets** (3–10 December 2026). Partners: **Hedera, Uniswap Foundation, ENS**.

**Live demo:** [latent-demo.netlify.app](https://latent-demo.netlify.app) ([`site/index.html`](site/index.html)): an
order-book simulator, plus a **Live on Hedera testnet** section that reads the deployed contracts (Hashio) and the
Guardian's HCS audit trail (mirror node) in your browser. Hosting: [`netlify.toml`](netlify.toml), no build step.

```text
$ ./scripts/e2e.sh
latent advertised 25 WETH | executable now 25 WETH
v4 swap: 10 WETH filled from latent liquidity for $30,030, remainder via pool   (pool spot was $3,020)
plan: 8 WETH latent for $24,024, 0 WETH left for the AMM; saves >= $163.13 vs AMM spot
vault utilisation now 85.36%
decision [rules]: commit revoke #1 vault 2.0000 WETH @ +50bps
  why: Vault utilisation 85.4% >= 80% but commitment(s) #1 charge only 10 bps base: re-price.
```

## 1. The idea

Committing to sell is different from making an asset available for trading. Today, quoting liquidity means
taking capital out of lending, staking or collateral.

| Mechanism | Seller's obligation | Capital while waiting |
|---|---|---|
| AMM liquidity | Immediate execution | In the AMM, not earning elsewhere |
| Limit order | Execute if matched | Usually escrowed |
| Option / forward | Must deliver | Collateralised |
| **Latent commitment** | **Conditional, revocable willingness to sell** | **Stays in its vault, earning, until a qualifying fill** |

The price is a function of the **opportunity cost of unwinding**:

| Vault conditions | [`OpportunityCostPolicy`](contracts/contracts/policies/OpportunityCostPolicy.sol) |
|---|---|
| Low utilisation | oracle + 0.1% |
| High utilisation | oracle + 0.5% |
| High yield | oracle + 1% |
| Collateral near liquidation | sell at oracle if it improves health; proceeds repay the loan in the same tx |
| Sale would leave HF below the seller's minimum, or withdrawal unavailable | reject |

The three open questions from the design, and how they are answered:

- **Double counting:** the registry tracks encumbrance per `(seller, adapter, position)`; commitments can never
  exceed the position ([`LatentRegistry.sol#L106-L114`](contracts/contracts/core/LatentRegistry.sol#L106-L114)).
- **Reliability:** `tryFill` records seller-side failures (advertised but not deliverable) publicly, at most once
  per block; policy rejections are the seller's right and are not penalised
  ([`LatentSettlement.sol#L114`](contracts/contracts/core/LatentSettlement.sol#L114)).
- **Economics:** sellers earn the premium on top of the vault yield they keep; solvers get depth that would
  otherwise be invisible, priced no worse than the pool.

## 2. What is built

| Layer | Where | What it does |
|---|---|---|
| Registry | [`LatentRegistry.sol`](contracts/contracts/core/LatentRegistry.sol) | Soft commitments, encumbrance, fill/failure/revocation counters |
| Settlement | [`LatentSettlement.sol`](contracts/contracts/core/LatentSettlement.sol) | `quote` → `fill` / `tryFill`: pay seller (or repay their debt), unwind, **verify delivery** ([L148-L166](contracts/contracts/core/LatentSettlement.sol#L148-L166)) |
| Policy | [`OpportunityCostPolicy.sol`](contracts/contracts/policies/OpportunityCostPolicy.sol) | The table above |
| Adapters | [`ERC4626Adapter`](contracts/contracts/adapters/ERC4626Adapter.sol) (any ERC-4626: MetaMorpho, Euler v2…), [`MorphoBlueCollateralAdapter`](contracts/contracts/adapters/MorphoBlueCollateralAdapter.sol), [`CollateralAdapter`](contracts/contracts/adapters/CollateralAdapter.sol) | Availability, utilisation, yield, health before/after, atomic unwind |
| Oracle | [`ChainlinkOracle.sol`](contracts/contracts/oracles/ChainlinkOracle.sol) | USD cross-pricing, staleness, L2 sequencer check |
| Uniswap v4 hook | [`LatentLiquidityHook.sol`](contracts/contracts/hooks/LatentLiquidityHook.sol) | Fills from a commitment in `beforeSwap` when the seller's price ≤ pool spot |
| Guardian agent | [`agent/src/guardian.ts`](agent/src/guardian.ts) | Observe → decide (Claude or rules) → guardrails → execute → HCS audit |
| Solver | [`discovery.ts`](agent/src/discovery.ts), [`planner.ts`](agent/src/planner.ts), [`cli.ts`](agent/src/cli.ts) | Honest depth, latent-first plans ranked by price and reliability, trusted adapters only |
| Seller intent | [`compiler.ts`](agent/src/compiler.ts) | Plain English → policy (Claude structured outputs) clamped by guardrails |
| ENS | [`ens.ts`](agent/src/ens.ts) | `alice.eth` → verified commitments on any chain |
| MCP | [`mcp.ts`](agent/src/mcp.ts) | Other agents query, plan and (opt-in) execute |

Diagrams and design decisions: [`docs/architecture.md`](docs/architecture.md).

## 3. Partner tracks

### Hedera: Smartest DeFi Agent

The **Latent Guardian** is an agent that manages a seller's latent liquidity and executes on-chain:

1. **Observe:** oracle price, each position's balance, withdrawable amount, utilisation, yield, health factor, live
   commitments and reliability ([`observe`](agent/src/guardian.ts)).
2. **Decide:** one of `hold`, `commit`, `revoke` (or revoke + re-commit to re-price), `rescue` (commit collateral
   with debt repayment when health is low). Claude decides with structured output and must cite the numbers; a
   deterministic rule set with the same decision space runs without an API key.
3. **Guardrails** (code, not prompt): at most 30% of a position committed, human approval (`--approve`) above 10
   units, revokes limited to the seller's own live commitments, premiums capped at 20%, health floors enforced.
4. **Execute** through the registry with the seller's key; dry run unless `--execute`.
5. **Audit:** every cycle (observation hash, decision, rationale, guardrail notes, tx hashes) is published to a
   **Hedera Consensus Service** topic ([`audit.ts`](agent/src/audit.ts)), or to a local JSONL file without Hedera
   credentials.

Contracts are plain EVM and deploy to Hedera testnet through the Hashio relay (chain 296). No manual account
setup: `./scripts/hedera-demo.sh` generates the agent's key, funds it (Hedera creates the account when HBAR first
arrives), creates the HCS topic, deploys, and runs the Guardian. See [TESTING.md §6](TESTING.md#6-hedera-testnet-hedera-track).

### Live on Hedera testnet (6 December 2026)

| What | Where |
|---|---|
| Guardian audit trail (HCS) | topic [`0.0.11760206`](https://hashscan.io/testnet/topic/0.0.11760206): #1 `hold` at 40% utilisation, #2 re-price at 85% (revoke #1, commit 20 WETH at +0.50%) |
| Re-price transactions | [`0x539499…`](https://hashscan.io/testnet/transaction/0x539499239c9861cf65a82bec0d2ca23f9c49eeaa794ff62513947fae91d92812) revoke, [`0x846211…`](https://hashscan.io/testnet/transaction/0x846211b3a682c48fbc54b8c7805f99dfe05eb0c95bc2cfd2ca0226ac8fa5fd50) commit |
| Agent / seller account | [`0.0.11760205`](https://hashscan.io/testnet/account/0.0.11760205) (`0x1c98…3e8c`), key generated by the bootstrap |

All 10 contracts are source-verified (Sourcify `exact_match`, shown on HashScan):

| Contract | HashScan |
|---|---|
| LatentRegistry | [`0xc76590de…`](https://hashscan.io/testnet/contract/0xc76590deabbc357dc25e55bb5621d6b997f1a57b) |
| LatentSettlement | [`0x45e2a3c1…`](https://hashscan.io/testnet/contract/0x45e2a3c1a6e8608c2cf0abc55dd6800e57875e8e) |
| OpportunityCostPolicy | [`0xeb556cfe…`](https://hashscan.io/testnet/contract/0xeb556cfe591cad368bd65eeeca76222af549721d) |
| ERC4626Adapter | [`0xe3777e74…`](https://hashscan.io/testnet/contract/0xe3777e743e0aaba01117d80582aee888fcc0d6e2) |
| CollateralAdapter | [`0xa3ace505…`](https://hashscan.io/testnet/contract/0xa3ace505ca1c05c6c7ee0d1583749ee69742b383) |
| MockOracle | [`0x6b016af3…`](https://hashscan.io/testnet/contract/0x6b016af3cdf01f013451693f729e17fc07d51d22) |
| WETH (mock) | [`0x3d602062…`](https://hashscan.io/testnet/contract/0x3d6020620c5d58c3cda79e9092877dd50b6a7864) |
| USDC (mock) | [`0x9bcfb5fe…`](https://hashscan.io/testnet/contract/0x9bcfb5fe2e0f3ab26e659b8a75e3f2531eefe70e) |
| Vault (mock ERC-4626) | [`0x319cc179…`](https://hashscan.io/testnet/contract/0x319cc179553a6a3c0c76bde2b5bb3136132014b5) |
| Lending market (mock) | [`0xa165f817…`](https://hashscan.io/testnet/contract/0xa165f817a5b7ccd6c567ae63f6a0ef473af2a774) |

Addresses: [`deployments/hederaTestnet.json`](contracts/deployments/hederaTestnet.json). Re-verify with
`node contracts/scripts/verify-hashscan.mjs contracts/deployments/hederaTestnet.verify.json`.

### Uniswap Foundation: v4 hook

[`LatentLiquidityHook.sol`](contracts/contracts/hooks/LatentLiquidityHook.sol) uses `beforeSwap` +
`beforeSwapReturnDelta` (flags `0x0088`):

- Sizes the fill at pool price and caps it by what the commitment can deliver now ([L69-L74](contracts/contracts/hooks/LatentLiquidityHook.sol#L69-L74)).
- Never fills worse than pool spot ([L76-L78](contracts/contracts/hooks/LatentLiquidityHook.sol#L76-L78); spot from `getSlot0` at [L98-L104](contracts/contracts/hooks/LatentLiquidityHook.sol#L98-L104)).
- Flash accounting: `take` input → `settlement.fill` → `sync`/transfer/`settle` output → return the delta ([L83-L95](contracts/contracts/hooks/LatentLiquidityHook.sol#L83-L95)).
- Tested against the real `PoolManager` ([tests](contracts/test/LatentLiquidityHook.test.ts)); CREATE2 address mining in [`deploy.ts`](contracts/scripts/deploy.ts).

Developer feedback: [`FEEDBACK.md`](FEEDBACK.md).

### ENS

Sellers and agents are found by name: `latent.commitments` text records list commitments as chain-qualified
references, and every reference is verified on-chain to belong to the name's address (a spoofed record is flagged
`SELLER_MISMATCH`). See [`ens.ts`](agent/src/ens.ts) and its [tests](agent/test/ens.test.ts).

Live: `latent-demo.eth` on Sepolia ENS resolves to the Guardian's seller and lists its commitments on Hedera testnet:

```text
$ cd agent && ENS_CHAIN=sepolia LATENT_NETWORK=hederaTestnet npx tsx src/cli.ts ens latent-demo.eth
latent-demo.eth -> 0x1c98F9a665078d76A2a5C9482d9B52Bc96703e8c
  intent: "Sell up to 20 WETH from my vault at oracle plus a utilisation premium"
  latent.commitments: "eip155:296:0xc76590deabbc357dc25e55bb5621d6b997f1a57b:2,3"
  verified commitments on hederaTestnet: 2, 3
```

## 4. Run and test

```bash
npm ci --prefix contracts && npm ci --prefix agent
```

```bash
./scripts/e2e.sh
```

54 contract tests, 25 agent tests. **[TESTING.md](TESTING.md)** walks through every step (local, Claude,
Hedera testnet, Base fork, mainnet) and lists what is still missing.

## 5. Mainnet path

The quickest production route is the **solver path** (`tryFill`): it works with existing pools and existing
vaults. The v4 hook needs its own hooked pool.

- [`scripts/deploy-production.ts`](contracts/scripts/deploy-production.ts) deploys with no mocks: Chainlink oracle,
  ERC-4626 + Morpho adapters, oracle owned by a multisig. A preflight checks chain id, contract code, decimals,
  feed freshness, a price sanity band and Morpho market existence **before** deploying, and re-checks the oracle
  afterwards. Config: [`config/base.json`](contracts/config/base.json).
- Settlement verifies that the buyer actually received the assets, so a faulty or malicious adapter cannot make a
  buyer pay for nothing ([adversarial test](contracts/test/AdversarialAdapter.test.ts)).
- Solvers only plan over adapters deployed with Latent (extend with `LATENT_TRUSTED_ADAPTERS`).

**Limitations.** Unaudited. Base addresses in the config must be verified and the fork test run (no RPC from the
build sandbox). No Aave v3 adapter yet. The hook compares against spot, not post-impact price. Reliability counts
are raw; solvers should time-weight them. The Claude paths are type-checked and covered by an opt-in test but were
not run in the sandbox (no key); `e2e.sh` exercises the rule-based paths.

## 6. How AI was used to build this

Built in one **Claude Code** session during the hackathon (6 December 2026). **The author** wrote the idea and
design tables ([verbatim](docs/prompts.md#1-the-specification-0231-utc-verbatim)), chose the partners, reviewed
each step and redirected the work, funded and ran the live Hedera demo, and records the video. **Claude** wrote all
code and docs in this repo: `contracts/` (Solidity, tests, scripts), `agent/` (TypeScript), `scripts/`, `site/`,
and the Markdown files, running the tests before each commit.

- **Prompts and planning:** [`docs/prompts.md`](docs/prompts.md) the author's original specification, verbatim.
- **Per commit:** [`docs/ai-usage.md`](docs/ai-usage.md) maps prompt → what AI did → how it was checked (including
  what was **not** verified). Every commit carries `Co-Authored-By: Claude` and a session link.
- **New vs reused:** all code in this repo is new for the hackathon. Reused, unmodified, via npm: Uniswap
  `v4-core`, OpenZeppelin, solmate, viem, Hardhat, `@hashgraph/sdk`, the Anthropic and MCP SDKs.

## License

MIT for Latent's code. Uniswap v4-core contracts imported from npm keep their own licence (BUSL-1.1); they are
compiled for tests and the demo pool only.

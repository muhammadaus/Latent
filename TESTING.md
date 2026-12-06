# Testing Latent end to end

Each step says what to run, what you should see, and what it proves. Steps 1–4 need only Node 22.
Steps 5–8 need keys or networks and were **not** run from the build sandbox (no outbound RPC there).

## 1. Install

```bash
npm ci --prefix contracts && npm ci --prefix agent
```

## 2. Unit and integration tests

```bash
npm test --prefix contracts
```

Expect **54 passing**: registry (double counting), policy (one test per row of the policy table), settlement,
reliability (`tryFill`), collateral rescue, Uniswap v4 hook against the real `PoolManager`, adversarial adapter,
Chainlink oracle, Morpho Blue adapter, production deploy preflight.

```bash
npm test --prefix agent
```

Expect **25 passing, 1 skipped** (the skipped one calls Claude and runs when `ANTHROPIC_API_KEY` is set):
planner, policy compiler + guardrails, ENS records and spoofing check, Guardian decisions + guardrails.

## 3. Full local demo

```bash
./scripts/e2e.sh
```

Starts a Hardhat node, deploys and seeds a demo market, then runs eight steps. Check:

| Step | You should see | What it proves |
|---|---|---|
| 1 book | `latent advertised 25 WETH \| executable now 25 WETH` | Discovery reports honest depth per position |
| 2 compile | a policy with premiums and `HF ≥ 1.8` | Plain English → policy, clamped by guardrails |
| 3 swap | `10 WETH filled from latent liquidity … remainder via pool` | The v4 hook fills from a vault position before the curve |
| 4 buy | `#1 filled, paid $24,024` | Solver path (`tryFill`) without the hook |
| 6 MCP | the four `latent_*` tools and JSON answers | Other agents can use Latent |
| 7 guardian | `decision [rules]: hold` at 49% utilisation | Agent observes and holds when nothing changed |
| 8 guardian | `revoke #1 … @ +50bps` and two tx hashes after utilisation hits 85% | Agent re-prices when opportunity cost rises, and acts on-chain |

The Guardian's decisions are appended to `agent/audit/decisions.jsonl` (the local stand-in for HCS).

## 4. Try it by hand (local)

```bash
cd contracts && npx hardhat node
```

In another terminal:

```bash
npm run deploy:localhost --prefix contracts
```

```bash
cd agent && npx tsx src/cli.ts book 10
```

```bash
npx tsx src/cli.ts compile "If I get close to liquidation, sell up to 5 ETH to repay my loan"
```

```bash
npx tsx scripts/stress-utilization.ts 30 && npx tsx src/guardian.ts --execute --approve
```

## 5. With Claude (needs `ANTHROPIC_API_KEY`)

```bash
cd agent && ANTHROPIC_API_KEY=sk-... npx tsx src/guardian.ts
```

The decision line should say `[claude]` and the rationale should cite the observed numbers. Dry run by default.

## 5b. Before funding anything: rehearse the Hedera path locally

```bash
./scripts/rehearse-hedera.sh
```

Runs exactly what `hedera-demo.sh` runs on Hedera (one key as deployer, seller and borrower; no v4 pool), on a
local node, then prices the gas at Hedera testnet's live gas price. Expected:

```text
decision [rules]: hold
vault utilisation now 85%
decision [rules]: commit revoke #1 vault 20.0000 WETH @ +50bps
27 transactions, all succeeded; 9250789 gas in total; largest single tx 1399540 gas (Hedera per-tx limit 15,000,000)
at 1840000000000 weibar/gas (live from Hashio): ≈ 17.02 HBAR
```

Pre-funding checks already done from the build session (6 December 2026):

| Check | Result |
|---|---|
| Hashio relay | chain id 296, gas price 1,840,000,000,000 weibar |
| Every contract the demo deploys, simulated on testnet (`eth_estimateGas`) | all 10 accepted; ≈ 14 HBAR of creations |
| Contract sizes vs the 24 KB limit | largest 6.1 KB in the Hedera demo (PoolManager 17 KB, local only) |
| Mirror node | account format as the bootstrap expects; 404 for a new address |
| Faucet API request body | matches Hedera's docs (`address`, `amount`, `network`); bootstrap tested against a stand-in for every documented status |
| HCS audit trail | **not testable from the build sandbox** (gRPC blocked); falls back to the local file with the error if it fails |
| Cost | ≈ 17 HBAR for the whole demo, ≈ 34 with headroom; one faucet call gives 100 |

## 6. Hedera testnet (Hedera track)

One command, no account to create by hand. Fund the agent from an account you already have (any funded Hedera
ECDSA account; it only pays, the agent gets its own key):

```bash
read -rs HEDERA_FUNDER_KEY && export HEDERA_FUNDER_KEY   # paste the key; it is not echoed or saved in shell history
```

```bash
./scripts/hedera-demo.sh
```

Or, without a funded account, use the Faucet API: `HEDERA_FAUCET_TOKEN=<Hedera Portal token> ./scripts/hedera-demo.sh`.

What it does ([`hedera-bootstrap.ts`](agent/scripts/hedera-bootstrap.ts), [`hedera-demo.sh`](scripts/hedera-demo.sh)):

1. Generates an ECDSA key for the agent (saved to `agent/.secrets/`, git-ignored) and derives its EVM address.
2. Funds that address with test HBAR. Hedera creates the account automatically when HBAR first arrives, so no
   account is set up by hand. Funding source, in order: the Faucet API (`HEDERA_FAUCET_TOKEN`), a funded account's key
   (`HEDERA_FUNDER_KEY`, raw hex or the Portal's DER hex; sends 40 HBAR as a plain EVM transfer through the relay),
   or else it prints the address for the web faucet and waits.
3. Waits for the mirror node to show the account, then creates the HCS audit topic.
4. Deploys and seeds the demo on Hedera testnet, runs the Guardian (hold), drains the vault, runs it again
   (re-price). Each decision line ends with `audit: hcs 0.0.<topic>#<n>`, and the script prints the HashScan link.

Re-running reuses the saved key and topic.

## 7. Base mainnet fork (production path)

```bash
cd contracts && FORK_URL=<Base mainnet RPC> npx hardhat test fork/base.fork.ts
```

Deploys the production configuration against real Chainlink feeds. Expect a WETH/USDC price near the market.
If the preflight fails, an address in [`contracts/config/base.json`](contracts/config/base.json) is wrong; fix it
from the issuer's docs.

## 8. Mainnet deployment

```bash
cd contracts && DEPLOYER_PRIVATE_KEY=0x... BASE_RPC_URL=... npx hardhat run scripts/deploy-production.ts --network base
```

Set `owner` in `config/base.json` to a multisig first. The script aborts before deploying if any feed, token,
sequencer feed or Morpho market fails the on-chain checks.

## What is still missing

| Item | Needed for | Who |
|---|---|---|
| Run `scripts/hedera-demo.sh` (step 6). Not run from the build sandbox: Hedera hosts are blocked there. The Faucet API request body (`address`, `amount`) follows Hedera's docs as summarised by search; the docs page itself could not be fetched | Hedera track | One command, given a Faucet API token or a funded account |
| Demo video (≤ 3 min) showing step 3, step 8 and the HCS message | Hedera, general submission | You |
| ~~ENS name with `latent.commitments` records~~ Done: `latent-demo.eth` on Sepolia, commitments #2 and #3 verified on Hedera testnet | ENS track | Done |
| Align ENS text-record keys with ENSIP-25/26 (agent registry / agent context). The specs could not be fetched from the build sandbox, so keys are isolated in [`agent/src/ens.ts`](agent/src/ens.ts) for a one-line change | ENS track | Check the spec, then a small change |
| Submit the Uniswap Developer Feedback Form with the link to [`FEEDBACK.md`](FEEDBACK.md) | Uniswap track | You |
| Verify every address in `config/base.json` and run the fork test (step 7) | Mainnet | You (needs an RPC) |
| Morpho market params for the markets you want to support (`morphoMarkets`) | Mainnet collateral sellers | You |
| Aave v3 adapter (Morpho and ERC-4626 vaults are covered) | Wider mainnet coverage | Future work |
| Security audit | Real funds | Before mainnet with real users |

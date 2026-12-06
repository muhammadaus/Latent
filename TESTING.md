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

## 6. Hedera testnet (Hedera track)

1. Create a testnet ECDSA account at portal.hedera.com and fund it from the faucet.
2. Deploy (EVM via the Hashio relay, chain 296):
   ```bash
   DEPLOYER_PRIVATE_KEY=0x... SEED=true npm run deploy:hedera --prefix contracts
   ```
3. Create the audit topic once and keep its id:
   ```bash
   cd agent && HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=<hex> npx tsx src/guardian.ts --create-topic
   ```
4. Run the Guardian on Hedera with the HCS audit trail:
   ```bash
   LATENT_NETWORK=hederaTestnet LATENT_SELLER_KEY=0x... HEDERA_OPERATOR_ID=0.0.x HEDERA_OPERATOR_KEY=<hex> HCS_TOPIC_ID=0.0.y npx tsx src/guardian.ts --execute
   ```
   The last line should read `audit: hcs 0.0.y#<n>`; the message is visible on HashScan under the topic.

With one key, the seeded demo uses the deployer as seller and borrower, so `LATENT_SELLER_KEY` is the deployer key.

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
| Hedera testnet deploy + Guardian run with a real HCS topic (step 6) | Hedera track | You (needs a funded testnet account) |
| Demo video (≤ 3 min) showing step 3, step 8 and the HCS message | Hedera, general submission | You |
| ENS names registered on Sepolia or mainnet with `latent.commitments` records, and a live demo | ENS track | You |
| Align ENS text-record keys with ENSIP-25/26 (agent registry / agent context). The specs could not be fetched from the build sandbox, so keys are isolated in [`agent/src/ens.ts`](agent/src/ens.ts) for a one-line change | ENS track | Check the spec, then a small change |
| Submit the Uniswap Developer Feedback Form with the link to [`FEEDBACK.md`](FEEDBACK.md) | Uniswap track | You |
| Verify every address in `config/base.json` and run the fork test (step 7) | Mainnet | You (needs an RPC) |
| Morpho market params for the markets you want to support (`morphoMarkets`) | Mainnet collateral sellers | You |
| Aave v3 adapter (Morpho and ERC-4626 vaults are covered) | Wider mainnet coverage | Future work |
| Security audit | Real funds | Before mainnet with real users |

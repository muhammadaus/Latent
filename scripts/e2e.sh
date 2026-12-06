#!/usr/bin/env bash
# End-to-end demo: local chain -> deploy + seed -> agent discovers, plans and executes latent fills.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/contracts"
if curl -s -o /dev/null http://127.0.0.1:8545; then echo "port 8545 is busy: stop the other node first (it would be reused silently)" >&2; exit 1; fi

./node_modules/.bin/hardhat node --port 8545 > /tmp/latent-node.log 2>&1 &
NODE_PID=$!
trap 'kill $NODE_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' http://127.0.0.1:8545 >/dev/null && break
  sleep 1
done

npx hardhat run scripts/deploy.ts --network localhost | head -1
cd "$ROOT/agent"
export LATENT_NETWORK=localhost

echo; echo "== 1. Discovery: what latent liquidity is executable right now?"
npx tsx src/cli.ts book 10
echo; echo "== 2. Seller agent: natural language -> selling policy"
npx tsx src/cli.ts compile "Make up to 20 of my ETH available, keep my health factor above 1.8, 0.2% premium"
echo; echo "== 3. Swap 30,200 USDC through the Uniswap v4 pool; the hook taps commitment #1 first"
npx tsx src/cli.ts swap 30200 1
echo; echo "== 4. Solver: buy 8 WETH latent-first with direct tryFill legs"
npx tsx src/cli.ts buy 8 3100
echo; echo "== 5. Book after trading"
npx tsx src/cli.ts book 10
echo; echo "== 6. Another agent queries Latent over MCP"
npx tsx scripts/mcp-smoke.ts
echo; echo "== 7. Guardian (Hedera track): observe -> decide -> guardrails -> execute -> audit"
npx tsx src/guardian.ts --execute
echo; echo "== 8. Borrowers drain the vault; the guardian re-prices the now-cheap commitment"
npx tsx scripts/stress-utilization.ts 30
npx tsx src/guardian.ts --execute --approve

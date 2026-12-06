#!/usr/bin/env bash
# Dress rehearsal of scripts/hedera-demo.sh on a local node, before spending testnet HBAR:
# same deploy path as Hedera (one key plays deployer, seller and borrower; no Uniswap v4 seeding),
# then the Guardian twice, then a gas total priced at Hedera's current gas price.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # hardhat #0, local only

cd "$ROOT/contracts"
if curl -s -o /dev/null http://127.0.0.1:8545; then echo "port 8545 is busy: stop the other node first" >&2; exit 1; fi
./node_modules/.bin/hardhat node --port 8545 > /tmp/latent-rehearsal-node.log 2>&1 &
NODE_PID=$!
trap 'kill $NODE_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  curl -s -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' http://127.0.0.1:8545 >/dev/null && break
  sleep 1
done

echo "== Deploy exactly as on Hedera (SEED=true, single key, v4 off)"
DEPLOYER_PRIVATE_KEY=$KEY SEED=true npx hardhat run scripts/deploy.ts --network rehearsal | head -1

cd "$ROOT/agent"
export LATENT_NETWORK=rehearsal LATENT_SELLER_KEY=$KEY
echo; echo "== Guardian, cycle 1"
npx tsx src/guardian.ts --execute
echo; echo "== Borrowers drain the vault; Guardian, cycle 2"
npx tsx scripts/stress-utilization.ts 45
npx tsx src/guardian.ts --execute --approve
echo; echo "== Gas used, priced at Hedera testnet's gas price"
npx tsx scripts/gas-report.ts

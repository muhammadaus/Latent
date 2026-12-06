#!/usr/bin/env bash
# Hedera testnet demo, end to end, with no manual account setup:
#   key + funded account + HCS topic (bootstrap) -> deploy + seed -> Guardian acts on-chain and logs to HCS.
# Funding: set HEDERA_FAUCET_TOKEN (Hedera Portal personal access token) or HEDERA_FUNDER_KEY (a funded ECDSA key; it only pays);
# otherwise the bootstrap prints the generated address and waits for test HBAR.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT/agent"
npx tsx scripts/hedera-bootstrap.ts
# shellcheck disable=SC1091
source .secrets/hedera-testnet.env

echo; echo "== Deploy Latent to Hedera testnet (Hashio relay, chain 296) and seed the demo positions"
cd "$ROOT/contracts"
SEED=true npx hardhat run scripts/deploy.ts --network hederaTestnet | head -1

cd "$ROOT/agent"
echo; echo "== Guardian: observe -> decide -> guardrails -> execute -> HCS audit"
npx tsx src/guardian.ts --execute
echo; echo "== Borrowers drain the vault; the Guardian re-prices"
npx tsx scripts/stress-utilization.ts 45
npx tsx src/guardian.ts --execute --approve
if [ -n "${HCS_TOPIC_ID:-}" ]; then
  echo; echo "Audit trail: https://hashscan.io/testnet/topic/${HCS_TOPIC_ID}"
else
  echo; echo "Audit trail: agent/audit/decisions.jsonl (no HCS topic: see the bootstrap warning above)"
fi

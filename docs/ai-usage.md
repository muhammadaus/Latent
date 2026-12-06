# AI usage log

This file is updated with every commit that used AI assistance. It records *what* the AI did, *what the
human decided*, and *how the output was verified*, so judges can audit the commit history.

| # | Commit scope | Human direction | AI contribution | Verification |
|---|---|---|---|---|
| 1 | `chore: scaffold` | Product thesis (soft vs. hard liquidity commitments, dynamic supply curves, double-counting and reliability open questions); target ETHGlobal Agentic Markets sponsors; follow commit practices measured in `muhammadaus/ethglobalexplorer-analysis` | Chose Hardhat + bundled solcjs because the build sandbox blocks native compiler downloads; laid out `contracts/` + `agent/` workspaces | `npx hardhat compile` runs offline |
| 2 | `feat(registry)` | Required that "double counting" and "commitment reliability" (open questions in the thesis) be enforced on-chain, not only described | Drafted interfaces (`IVaultAdapter`, `ISellingPolicy`, `IPriceOracle`), `LatentRegistry` with per-position encumbrance and public fill/failure/revocation counters, and 8 tests | `npx hardhat test` — 8 passing; a first run exposed un-awaited rejection assertions (missing chai-as-promised), fixed before commit |
| 3 | `feat(policy)` | Supplied the selling-policy table (low/high utilisation, high yield, liquidation rescue, withdrawal unavailable) and the example HF ≥ 1.8 commitment | Turned the table into `OpportunityCostPolicy` (max-premium rule, round-up in seller's favour, absolute floor) plus a shared TS encoder and 8 table-driven tests | `npx hardhat test` — 16 passing; each table row has a test |
| 4 | `feat(settlement)` | Specified "buyer or solver checks vault state and executes withdrawal and sale atomically"; insisted the seller authorises an adapter, never a buyer | Wrote `LatentSettlement` (quote/fill), `ERC4626Adapter`, mocks (lending vault with utilisation, oracle, ERC-20) and a reusable system fixture | `npx hardhat test` — 25 passing incl. capital-stays-productive, utilisation repricing, illiquid vault, allowance revocation, price limit |

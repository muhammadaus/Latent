# AI usage log

This file is updated with every commit that used AI assistance. It records *what* the AI did, *what the
human decided*, and *how the output was verified*, so judges can audit the commit history.

| # | Commit scope | Human direction | AI contribution | Verification |
|---|---|---|---|---|
| 1 | `chore: scaffold` | Product thesis (soft vs. hard liquidity commitments, dynamic supply curves, double-counting and reliability open questions); target ETHGlobal Agentic Markets sponsors; follow commit practices measured in `muhammadaus/ethglobalexplorer-analysis` | Chose Hardhat + bundled solcjs because the build sandbox blocks native compiler downloads; laid out `contracts/` + `agent/` workspaces | `npx hardhat compile` runs offline |

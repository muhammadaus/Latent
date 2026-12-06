# Architecture

## Components

```mermaid
flowchart LR
  subgraph Seller["Seller (human or agent)"]
    NL["Plain-language intent"] -->|Claude + guardrails| POL["Policy params"]
    POL -->|"commit()"| REG
    ENSN["alice.eth<br/>latent.commitments"] -.advertises.-> REG
  end
  subgraph Productive["Productive capital (never moved at commit time)"]
    V["ERC-4626 lending vault"]
    M["Lending market collateral"]
  end
  REG["LatentRegistry<br/>encumbrance + reliability"]
  SET["LatentSettlement<br/>quote / fill / tryFill"]
  P["OpportunityCostPolicy"]
  A1["ERC4626Adapter"] --- V
  A2["CollateralAdapter"] --- M
  SET --> REG
  SET --> P
  SET --> A1
  SET --> A2
  HOOK["LatentLiquidityHook<br/>(Uniswap v4 beforeSwap)"] --> SET
  subgraph Buyers
    SOLVER["Solver agent<br/>discovery + planner"] -->|tryFill| SET
    SWAP["Any v4 swap with hookData"] --> HOOK
    LLM["Other AI agents"] -->|MCP| SOLVER
  end
```

## A fill, step by step

```mermaid
sequenceDiagram
  participant B as Buyer / solver / hook
  participant S as LatentSettlement
  participant R as LatentRegistry
  participant A as Adapter
  participant P as Policy
  participant V as Vault / market
  B->>S: fill(id, assets, maxPrice, recipient)
  S->>R: isLive, getCommitment
  S->>A: availableAssets, marketState, healthFactors(assets, debtRepaid)
  S->>P: quote(ctx, params) -> accept, minPrice, reason
  S-->>B: revert if rejected or price > maxPrice
  B->>S: transfer quoteAmount (pulled)
  S->>R: recordFill (effects before interactions)
  alt repayDebt
    S->>A: repayFor(seller)  (health improves first)
  else
    S->>B: pay seller
  end
  S->>A: withdrawTo(seller, assets, recipient)
  A->>V: withdraw / withdrawFor -> assets to recipient
```

## Design decisions

| Decision | Why | Alternative rejected |
|---|---|---|
| Seller authorises an **adapter**, buyers never get an allowance | A buyer can only take what the commitment and policy allow, through settlement | Approving a router or the buyer directly |
| **Encumbrance per (seller, adapter, position)** capped by balance at commit time | Prevents advertising the same capital twice; overlapping commitments are aggregated off-chain against live availability | Locking/escrowing shares, which would defeat "stays productive" |
| Revocation is free but **counted** | Soft commitment means the seller may back out; the market learns who does | Bonds/slashing, which turn it into a hard commitment |
| `tryFill` pulls payment **before** the isolated execution | Any revert after payment is attributable to the seller side, so failures are honest | Recording all failures, which would punish policy rejections or buyer mistakes |
| One recorded failure per commitment per block | Stops score spam | No limit |
| Latent fills in the hook only if `policy price ≤ pool spot` | The swapper is never worse off for routing through Latent | Trusting the oracle alone |
| Health evaluated with proceeds repaying debt at oracle price | Conservative: the accepted price is ≥ oracle unless the seller sets a sub-oracle floor | Evaluating without repayment, which blocks rescue sales |
| LLM only in policy authoring, never in the trade path | Interpretation benefits from a model; money movement must be deterministic and testable | An LLM solver |

## Open questions → where they are handled

| Question from the design notes | Mechanism | Status |
|---|---|---|
| Commitment reliability | `tryFill` classification + `stats` / `reliabilityBps`; planner floor + penalty | Implemented; time-weighting is future work |
| Double counting | `encumbered` on-chain; `aggregateByPosition` + shared availability in the planner | Implemented |
| Economic viability (does the premium beat lost yield while beating the AMM?) | Premium is priced from utilisation/yield; hook and planner only fill below AMM spot, so both sides must gain | Mechanism implemented; real-market calibration not done |

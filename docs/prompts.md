# How the AI was directed: prompts and planning artifacts

ETHGlobal asks spec-driven projects to show every prompt and planning artifact. This is the specification the
author gave Claude Code in the single build session (6 December 2026). Per-commit detail (prompt → what the AI did → how it was checked) is in
[`ai-usage.md`](ai-usage.md); the design the AI turned into code is in [`architecture.md`](architecture.md).

## 1. The specification (02:31 UTC, verbatim)

The author's opening prompt. The idea, the mechanism comparison, the opportunity-cost pricing table and the open
questions (reliability, double counting, economic viability) are the author's; the code answers them
(`LatentRegistry` encumbrance for double counting, fill/failure counters + `tryFill` for reliability,
`OpportunityCostPolicy` for the pricing table). Two citation-favicon lines from the author's copy-paste are removed.

> develop Latent based on this ideas and make commits and write in the readme how AI is used, refer past
> hackathons on how commits works. target the prizes from sponsors if applicable
> https://ethglobal.com/events/agenticmarkets/prizes, ideas; …

<details><summary>Full design notes as pasted</summary>

I think there is a meaningful distinction between **committing to sell an asset and actually making that asset available for trading.**

If your tokens are already earning yield, securing a protocol, or being used as collateral in a vault, traditional market making requires you to sacrifice some of that utility.

A soft commitment could instead create a market for **potentially available liquidity**, rather than immediately available liquidity.

## **1. Is it just an option?**

Not necessarily. It depends on who has the right to execute the sale and how binding the commitment is.

| Mechanism        | Seller's obligation                          | Capital utilization                                       |
| ---------------- | -------------------------------------------- | --------------------------------------------------------- |
| AMM liquidity    | Immediate execution                          | Deposited into AMM                                        |
| Limit order      | Execution if matched while valid             | Depends on implementation                                 |
| Call option      | Must sell or settle if exercised             | Can remain productive, subject to collateral requirements |
| Forward contract | Must settle at an agreed future date         | Can remain productive until settlement                    |
| Soft commitment  | Conditional or revocable willingness to sell | Can remain in existing vaults                             |

If the buyer has an enforceable right to purchase your tokens at a predetermined price, it is effectively a call option.

If you retain the right to reject the transaction, it is closer to an indicative quote or a conditional liquidity commitment.

## **2. How a soft liquidity market could work**

Suppose you own 100 ETH deposited in a lending vault.

Instead of withdrawing ETH and providing liquidity on Uniswap, you publish a programmable selling policy.

## **Example liquidity commitment**

Underlying assets

**100 ETH**

Potentially available for sale

**20 ETH**

Minimum selling price

**Dynamic**

Minimum collateral health factor

**1.8**

Commitment

**Revocable**

All 100 ETH remain productive until a qualifying sale occurs.

A buyer or solver discovers your commitment, checks the vault state and executes the withdrawal and sale atomically, provided all conditions are satisfied.

**Productive capital**

Lending, staking, yield vaults

**Soft liquidity registry**

Advertises potential selling capacity

**Buyer / solver discovery**

Finds mutually acceptable terms

**On-chain condition verification**

Price, withdrawability, collateral safety

**Atomic withdrawal and sale**

## **3. You don't even need to commit to a specific price**

This is potentially the more interesting part. Instead of publishing a limit price, you publish a **function that determines your willingness to sell**.

For example:

| Vault conditions                   | Selling policy                     |
| ---------------------------------- | ---------------------------------- |
| Low utilization                    | Market price + 0.1%                |
| High utilization                   | Market price + 0.5%                |
| High yield                         | Market price + 1%                  |
| Collateral approaching liquidation | Sell if it improves account health |
| Withdrawal unavailable             | Reject sale                        |

The price becomes a function of the opportunity cost of removing capital from its existing use.

You are effectively exposing a dynamic supply curve rather than maintaining a conventional order book.

## **4. Does this already exist?**

Parts of it exist.

CoW Protocol already supports programmable orders, ERC-1271 signature validation, conditional execution and solver competition. Its hooks also allow additional DeFi operations to execute alongside trades.

However, what I find interesting about your idea is a dedicated discovery layer that aggregates **potential liquidity across productive DeFi positions**, rather than merely aggregating existing orders and trading pools.

## **5. The economic opportunity**

Imagine a market where:

- $10 million is deposited into AMMs.
- $100 million is held in lending protocols.
- $200 million is held in yield vaults.
- $500 million is staked.

Some portion of that $800 million outside AMMs could become discoverable selling liquidity without being permanently allocated to market making.

That does not mean $800 million becomes executable liquidity. Withdrawal restrictions, collateral requirements and overlapping commitments must be accounted for.

But the underlying principle is attractive:

**Capital should not have to stop being productive to express its willingness to be traded.**

I would call this **latent liquidity** or **conditional liquidity discovery**, rather than options trading.

## **What's unknown / next checks**

- **Commitment reliability:** How do you prevent sellers from advertising liquidity that repeatedly fails to settle?
- **Double counting:** How do you prevent the same productive capital from being counted across multiple commitments?
- **Economic viability:** Can the execution premium compensate sellers for lost yield while still offering buyers better prices than AMMs?

The strongest product may be a permissionless liquidity discovery protocol that solvers can query as an additional liquidity source, rather than another DEX.

</details>

**Decision asked of the author:** which partner prizes to target (maximum 3). Answer: **Hedera, Uniswap
Foundation, ENS**.

## 2. Planning artifacts

- [`architecture.md`](architecture.md): components, fill sequence, design decisions (written by the AI from §1).
- [`ai-usage.md`](ai-usage.md): one row per commit.
- Commit bodies: each says why the change exists and which command verified it (`git log --reverse`).
- [`../TESTING.md`](../TESTING.md): the test plan the author used before funding anything on testnet.

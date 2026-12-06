# Uniswap v4 developer feedback (Latent)

Context: Latent's [`LatentLiquidityHook`](contracts/contracts/hooks/LatentLiquidityHook.sol) uses `beforeSwap` +
`beforeSwapReturnDelta` to fill part of an exact-input swap from a "latent" seller (tokens still earning in a
lending vault or held as loan collateral) when that seller's price is at or better than pool spot. Built with
Hardhat 2 + viem (Foundry downloads were unavailable in our build environment), `@uniswap/v4-core` from npm,
December 2026.

## What worked well

- **Flash accounting made the hook simple.** `take` the swapper's input, buy from the seller, `sync` → transfer →
  `settle` the output, return a `BeforeSwapDelta`. No custody, no callbacks of our own
  ([lines 83–95](contracts/contracts/hooks/LatentLiquidityHook.sol#L83-L95)).
- **`hookData`** was exactly the right channel for a solver to say "try commitment #N first".
- `PoolSwapTest` / `PoolModifyLiquidityTest` let us test against the real `PoolManager` instead of a mock.

## Friction

1. **`BeforeSwapDelta` sign conventions** took the most time. "Specified" vs "unspecified" currency, and the
   fact that a *positive* specified delta means the hook *took* the input, are easy to get backwards. A table in
   the docs with the four cases (exact-in/out × zeroForOne) and the matching `take`/`settle` calls would save
   hours.
2. **`sync` before transferring ERC-20s to the PoolManager** is easy to miss; forgetting it fails with a generic
   error. A named error (or a note in `settle`'s NatSpec) would help.
3. **Hook address mining is Foundry-centric.** `HookMiner` is Solidity for forge scripts. We wrote a TypeScript
   CREATE2 miner ([`mineHookSalt`](contracts/scripts/deploy.ts)) and a tiny factory. A JS/TS miner in the
   v4 SDK would help Hardhat/viem users. In tests we used `hardhat_setCode` to place the hook at a flagged address.
4. **npm packaging:** importing `@uniswap/v4-core` from npm failed with `Cannot find module 'solmate/package.json'`
   until we installed `solmate` ourselves. Declaring it as a dependency (or vendoring what is needed) would fix
   this for Hardhat users, who have no remappings.
5. **Liquidity fragmentation:** a hook only applies to new pools. A "sidecar" source like Latent would ideally
   be reachable from existing hookless pools; today the practical path for those is solver routing (our direct
   `tryFill` path) rather than the hook.
6. **Spot vs post-impact price:** comparing against `getSlot0` spot is easy; comparing against the price the swap
   would actually get requires simulating the swap inside `beforeSwap`. A helper or documented pattern would help
   hooks that want "only fill if better than the curve".

## Requests

- A docs page: "custom accounting hook, end to end" with the delta table and the `take`/`sync`/`settle` order.
- A TypeScript hook-address miner in the SDK.
- Fix the `solmate` dependency for npm consumers.

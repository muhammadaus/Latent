import { encodeAbiParameters, parseEther } from "viem";

export const MAX = 2n ** 256n - 1n;

export type PolicyParams = {
  baseBps: number;
  utilizationKinkBps: number;
  highUtilizationBps: number;
  highYieldThresholdBps: number;
  highYieldBps: number;
  minHealthFactor: bigint;
  rescueHealthFactor: bigint;
  floorPriceX18: bigint;
};

/// The example policy from the design notes: 0.1% / 0.5% / 1% premiums, HF >= 1.8.
export const defaultPolicy: PolicyParams = {
  baseBps: 10,
  utilizationKinkBps: 8_000,
  highUtilizationBps: 50,
  highYieldThresholdBps: 800,
  highYieldBps: 100,
  minHealthFactor: parseEther("1.8"),
  rescueHealthFactor: parseEther("1.1"),
  floorPriceX18: 0n,
};

export function encodePolicy(p: PolicyParams): `0x${string}` {
  return encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "baseBps", type: "uint16" },
          { name: "utilizationKinkBps", type: "uint16" },
          { name: "highUtilizationBps", type: "uint16" },
          { name: "highYieldThresholdBps", type: "uint16" },
          { name: "highYieldBps", type: "uint16" },
          { name: "minHealthFactor", type: "uint128" },
          { name: "rescueHealthFactor", type: "uint128" },
          { name: "floorPriceX18", type: "uint256" },
        ],
      },
    ],
    [p],
  );
}

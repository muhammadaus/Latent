import { HardhatUserConfig, subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import "@nomicfoundation/hardhat-viem";
import path from "node:path";

const SOLC_VERSION = "0.8.26";

// Use the solcjs build shipped in node_modules/solc instead of downloading a
// native compiler. Keeps builds reproducible in sandboxed CI and offline.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args: { solcVersion: string }, _hre, runSuper) => {
  if (args.solcVersion !== SOLC_VERSION) return runSuper();
  const compilerPath = path.join(__dirname, "node_modules", "solc", "soljson.js");
  return { compilerPath, isSolcJs: true, version: SOLC_VERSION, longVersion: `${SOLC_VERSION}+commit.8a97fa7a` };
});

const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];

import chai from "chai";
import chaiAsPromised from "chai-as-promised";
chai.use(chaiAsPromised);

const config: HardhatUserConfig = {
  solidity: {
    version: SOLC_VERSION,
    settings: {
      evmVersion: "cancun", // Uniswap v4 relies on transient storage (EIP-1153)
      viaIR: true,
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    hardhat: {
      hardfork: "cancun",
      allowUnlimitedContractSize: true,
      // FORK_URL=<Base mainnet RPC> npx hardhat test fork/base.fork.ts
      ...(process.env.FORK_URL ? { forking: { url: process.env.FORK_URL }, chainId: 8453 } : {}),
      // Local stand-in for Hedera testnet when testing the bootstrap's funding path
      ...(process.env.HARDHAT_CHAIN_ID ? { chainId: Number(process.env.HARDHAT_CHAIN_ID) } : {}),
    },
    // Hedera EVM via the Hashio JSON-RPC relay (chain id 296 = testnet)
    hederaTestnet: { url: process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api", chainId: 296, accounts },
    // Dress rehearsal of the Hedera path on a local node: one key, no v4 seeding (scripts/rehearse-hedera.sh)
    rehearsal: { url: "http://127.0.0.1:8545", chainId: 31337, accounts },
    // Production target (see config/base.json). Fork test: FORK_URL=<base rpc> npx hardhat test test/fork/*.ts
    base: { url: process.env.BASE_RPC_URL ?? "https://mainnet.base.org", chainId: 8453, accounts },
    baseSepolia: { url: process.env.BASE_SEPOLIA_RPC_URL ?? "https://sepolia.base.org", chainId: 84532, accounts },
  },
  mocha: { timeout: 120_000 },
};

export default config;

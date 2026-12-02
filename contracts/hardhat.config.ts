import hardhatEthers from "@nomicfoundation/hardhat-ethers";
import hardhatMocha from "@nomicfoundation/hardhat-mocha";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatEthers, hardhatMocha],
  networks: { localhost: { type: "http", url: process.env.LOCAL_RPC_URL ?? "http://127.0.0.1:8545", chainId: 31337 } },
  solidity: "0.8.34",
});

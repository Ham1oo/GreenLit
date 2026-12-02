import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { artifacts, network } from "hardhat";

const connection = await network.create("localhost");
const { ethers } = connection;
const chainId = (await ethers.provider.getNetwork()).chainId;
if (chainId !== 31337n) throw new Error("Local deployment requires chain ID 31337");

const contract = await ethers.deployContract("GreenLit");
const receipt = await contract.deploymentTransaction()!.wait();
if (!receipt || receipt.status !== 1) throw new Error("Deployment did not confirm");
const deployment = {
  chainId: Number(chainId),
  address: await contract.getAddress(),
  abi: (await artifacts.readArtifact("GreenLit")).abi,
  blockNumber: receipt.blockNumber,
  blockHash: receipt.blockHash,
  transactionHash: receipt.hash,
  supporterPass: {
    address: await contract.supporterPass(),
    abi: (await artifacts.readArtifact("SupporterPass")).abi,
  },
};
const dir = path.resolve(process.env.DEPLOYMENTS_DIR ?? "../deployments");
await mkdir(dir, { recursive: true });
const output = path.join(dir, "local.json");
const temporary = output + "." + process.pid;
await writeFile(temporary, JSON.stringify(deployment, null, 2) + "\n");
await rename(temporary, output);
console.log(`GreenLit ${deployment.address}, block ${receipt.blockNumber}. Saved ${output}`);

import { access, mkdir, link, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { artifacts, network } from "hardhat";

if (process.env.GREENLIT_ALLOW_V2_DEPLOY !== "1") throw new Error("Version 2 requires an explicitly approved deployment plan. Set GREENLIT_ALLOW_V2_DEPLOY=1 only for the approved node.");
const dir = path.resolve(process.env.DEPLOYMENTS_DIR ?? "../deployments");
const output = path.join(dir, process.env.DEPLOYMENT_FILE ?? "early-v2.json");
try { await access(output); throw new Error("Refusing to replace an existing manifest: " + output); }
catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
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
await mkdir(dir, { recursive: true });
const temporary = output + "." + process.pid;
await writeFile(temporary, JSON.stringify(deployment, null, 2) + "\n");
await link(temporary, output); // Exclusive publication: never replace a concurrent manifest.
await unlink(temporary);
console.log(`GreenLit ${deployment.address}, block ${receipt.blockNumber}. Saved ${output}`);

import assert from "node:assert/strict";
import { network } from "hardhat";

describe("Counter", function () {
  it("stores the increment after the transaction is mined", async function () {
    const { ethers } = await network.create();
    const counter = await ethers.deployContract("Counter");
    await counter.waitForDeployment();
    await (await counter.inc()).wait();
    assert.equal(await counter.x(), 1n);
  });
});

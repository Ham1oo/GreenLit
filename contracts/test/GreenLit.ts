import assert from "node:assert/strict";
import { network } from "hardhat";

describe("GreenLit", function () {
  it("accounts for repeated contributions by campaign and by wallet", async function () {
    const { ethers } = await network.create();
    const [author, backer] = await ethers.getSigners();
    const contract = await ethers.deployContract("GreenLit");
    const hash = ethers.id("film");
    const deadline = (await ethers.provider.getBlock("latest"))!.timestamp + 100;
    const creation = await (await contract.createCampaign(100n, deadline, hash, 0, [10000], 3, 5, { value: 2n })).wait();
    const event = contract.interface.parseLog(creation.logs[0]);
    assert.equal(event?.name, "CampaignCreated");
    assert.equal(event.args.id, 1n);

    const support = contract.connect(backer).getFunction("contribute");
    await (await support(1, { value: 20n })).wait();
    await (await support(1, { value: 30n })).wait();
    const film = await contract.getCampaign(1);
    assert.deepEqual(Array.from(film), [author.address, 100n, BigInt(deadline), hash, 50n]);
    assert.equal(await contract.getBackerInfo(1, backer.address), 50n);
    assert.equal(await contract.getBackerInfo(1, author.address), 0n);
    await (await contract.createCampaign(10n, deadline, ethers.id("second draft"), 0, [10000], 3, 5, { value: 1n })).wait();
    assert.equal((await contract.getCampaign(2)).raised, 0n);
    assert.equal(await contract.getBackerInfo(2, backer.address), 0n);
  });

  it("enforces campaign parameters, sender, value and the exact deadline", async function () {
    const { ethers, provider } = await network.create();
    const [, backer] = await ethers.getSigners();
    const contract = await ethers.deployContract("GreenLit");
    const hash = ethers.id("film");
    const now = (await ethers.provider.getBlock("latest"))!.timestamp;
    await assert.rejects(contract.createCampaign(0, now + 100, hash, 0, [10000], 3, 5, { value: 1n }), /Goal must be positive/);
    await assert.rejects(contract.createCampaign(10, now, hash, 0, [10000], 3, 5, { value: 1n }), /Deadline must be in the future/);
    await assert.rejects(contract.createCampaign(10, now + 100, ethers.ZeroHash, 0, [10000], 3, 5, { value: 1n }), /Missing metadata hash/);
    await (await contract.createCampaign(10, now + 100, hash, 0, [10000], 3, 5, { value: 1n })).wait();
    await assert.rejects(contract.contribute(1, { value: 1n }), /Author cannot contribute/);
    const support = contract.connect(backer).getFunction("contribute");
    await assert.rejects(support(2, { value: 1n }), /Unknown campaign/);
    await assert.rejects(support(1), /Contribution must be positive/);
    await provider.request({ method: "evm_setNextBlockTimestamp", params: [now + 100] });
    await assert.rejects(support(1, { value: 1n }), /Funding closed/);
  });
});

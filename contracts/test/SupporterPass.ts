import assert from "node:assert/strict";
import { Contract, type Signer } from "ethers";
import { network } from "hardhat";

async function setup() {
  const { ethers, provider } = await network.create();
  const [author, first, second, third, referrer] = await ethers.getSigners();
  const green = await ethers.deployContract("GreenLit");
  const pass = await ethers.getContractAt("SupporterPass", await green.supporterPass());
  const as = (who: Signer) => new Contract(green.target, green.interface, who);
  const deadline = (await ethers.provider.getBlock("latest"))!.timestamp + 100;
  const create = (draft: string, who = author) =>
    as(who).createCampaign(100, deadline, ethers.id(draft), 0, [10000], 30, 50, { value: 2 });
  const at = (time: number | bigint) => provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(time)] });
  return { author, first, second, third, referrer, green, pass, as, deadline, at, create, ethers };
}

describe("GreenLit supporters", function () {
  it("keeps the first referral and contribution number per campaign, including an empty referral", async function () {
    const s = await setup();
    await s.create("A");
    await assert.rejects(s.create("A"), /already published/);
    await s.create("A", s.third); // The author's namespace is independent.
    const a = s.as(s.first), b = s.as(s.second);
    await assert.rejects(a.contributeWithReferral(1, s.first.address, { value: 1 }), /Self-referral/);
    await a.contributeWithReferral(1, s.referrer.address, { value: 1 });
    await a.contributeWithReferral(1, s.referrer.address, { value: 1 });
    await a.contributeWithReferral(1, s.third.address, { value: 1 });
    await b.contribute(1, { value: 1 });
    await b.contributeWithReferral(1, s.third.address, { value: 1 });
    await b.contributeWithReferral(2, s.third.address, { value: 1 });
    const info = (id: number, viewer: string) => s.green.getSupporter(id, viewer);
    assert.deepEqual(Array.from(await info(1, s.first.address)), [2n, 1n, 0n, s.referrer.address, 0n, 1n]);
    assert.equal((await info(1, s.second.address)).referrer, s.ethers.ZeroAddress);
    assert.equal((await info(1, s.referrer.address)).invitations, 1n);
    assert.equal((await info(1, s.third.address)).invitations, 0n);
    assert.equal((await info(2, s.referrer.address)).invitations, 0n);
    assert.equal((await info(2, s.third.address)).invitations, 1n);
    assert.equal((await info(2, s.second.address)).number, 1n);
    assert.equal((await s.green.getCampaign(1)).raised, 5n);
  });

  it("mints once in reverse order, at both thresholds, including after completion", async function () {
    const s = await setup();
    await s.create("A");
    assert.equal(await s.pass.greenLit(), s.green.target);
    const a = s.as(s.first), b = s.as(s.second), c = s.as(s.third);
    await a.contribute(1, { value: 20 });
    await b.contribute(1, { value: 30 });
    await c.contribute(1, { value: 49 });
    assert.equal((await s.green.getSupporter(1, s.third.address)).tier, 2n);
    await c.contribute(1, { value: 1 });
    await assert.rejects(c.claimPass(1), /Pass unavailable/);
    await s.at(s.deadline);
    await s.green.finalize(1);
    await assert.rejects(s.green.claimPass(1), /No contribution/);
    await assert.rejects(s.pass.mint(s.first.address, [1, 1, 20, 1]), /GreenLit only/);
    await c.claimPass(1);
    await assert.rejects(c.claimPass(1), /already claimed/);
    await b.claimPass(1);
    await s.green.submitProof(1, 0, "film", s.ethers.id("proof"));
    await s.at((await s.green.settlements(1)).windowEnd);
    await s.green.releaseMilestone(1, 0);
    await a.claimPass(1);
    for (const [index, who] of [s.third, s.second, s.first].entries()) {
      const token = index + 1, number = 3 - index;
      assert.equal(await s.pass.ownerOf(token), who.address);
      assert.equal((await s.green.getSupporter(1, who.address)).tokenId, BigInt(token));
      assert.deepEqual(Array.from(await s.pass.passes(token)), [1n, BigInt(number), [50n, 30n, 20n][index], BigInt(number)]);
      const uri: string = await s.pass.tokenURI(token);
      const meta = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
      assert.equal(meta.name, "Founding Supporter #" + number);
      assert.equal(meta.attributes.find((item: {trait_type: string}) => item.trait_type === "Tier").value, ["Gold", "Silver", "Bronze"][index]);
    }
    const owner = new Contract(s.pass.target, s.pass.interface, s.first);
    await owner.approve(s.referrer.address, 3);
    const operator = new Contract(s.pass.target, s.pass.interface, s.referrer);
    await assert.rejects(operator.transferFrom(s.first.address, s.second.address, 3), /non-transferable/);
    await assert.rejects(owner["safeTransferFrom(address,address,uint256)"](s.first.address, s.second.address, 3), /non-transferable/);
    await assert.rejects(owner["safeTransferFrom(address,address,uint256,bytes)"](s.first.address, s.second.address, 3, "0x01"), /non-transferable/);
    assert.equal(await s.pass.ownerOf(3), s.first.address);
  });

  it("keeps a claimed pass through cancellation and blocks new claims after failure or cancellation", async function () {
    const s = await setup();
    await s.create("funded");
    await s.create("short");
    await s.as(s.first).contribute(1, { value: 99 });
    await s.as(s.second).contribute(1, { value: 1 });
    await s.as(s.second).contribute(2, { value: 1 });
    await s.at(s.deadline);
    await s.green.finalize(1);
    await s.green.finalize(2);
    await s.as(s.second).claimPass(1);
    await s.at((await s.green.settlements(1)).proofDue);
    await s.green.cancelIfStalled(1);
    await s.as(s.second).refund(1);
    assert.equal(await s.pass.ownerOf(1), s.second.address);
    assert.equal((await s.pass.passes(1)).contribution, 1n);
    await assert.rejects(s.as(s.first).claimPass(1), /Pass unavailable/);
    await assert.rejects(s.as(s.second).claimPass(2), /Pass unavailable/);
  });
});

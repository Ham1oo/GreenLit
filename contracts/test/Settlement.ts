import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Contract, keccak256, parseEther, type ContractTransactionResponse, type Signer } from "ethers";
import { network } from "hardhat";

const day = 86400;
const disputeWindow = 120;
const eth = parseEther;
const hash = keccak256(await readFile(new URL("./fixtures/storyboard.txt", import.meta.url)));
const uri = "ipfs://example/material";
const [active, successful, failed, cancelled, completed] = [0n, 1n, 2n, 3n, 4n];

async function setup() {
  const { ethers, provider } = await network.create();
  const [author, anna, boris, vera, observer] = await ethers.getSigners();
  const contract = await ethers.deployContract("GreenLit");
  const as = (signer: Signer) => new Contract(contract.target, contract.interface, signer);
  const deadline = (await ethers.provider.getBlock("latest"))!.timestamp + 200;
  const at = (timestamp: number | bigint) => provider.request({ method: "evm_setNextBlockTimestamp", params: [Number(timestamp)] });
  let draft = 0;
  const create = (goal = 100n, shares = [4000, 6000]) =>
    contract.createCampaign(goal, deadline, ethers.id("draft-" + ++draft), 0, shares, 30, 50, { value: (goal + 49n) / 50n });
  const contribute = (signer: Signer, value: bigint, id = 1) => as(signer).contribute(id, { value });
  const state = () => contract.settlements(1);
  async function finalize() {
    await at(deadline);
    await as(observer).finalize(1);
  }
  const proof = async () => contract.submitProof(1, (await state()).currentMilestone, uri, hash);
  async function release() {
    await at((await state()).windowEnd);
    await as(observer).releaseMilestone(1, (await state()).currentMilestone);
  }
  async function paid(signer: Signer, send: () => Promise<ContractTransactionResponse>, amount: bigint, event: string) {
    const account = await signer.getAddress();
    const receipt = (await (await send()).wait())!;
    assert.equal(receipt.status, 1);
    const log = receipt.logs.map(l => contract.interface.parseLog(l)).find(l => l?.name === event);
    assert.equal(log?.args.amount, amount);
    assert.equal(log.args.id, 1n);
    const before = await ethers.provider.getBalance(account, receipt.blockNumber - 1);
    const after = await ethers.provider.getBalance(account, receipt.blockNumber);
    assert.equal(after - before + receipt.fee, amount);
  }
  return { ethers, contract, as, author, anna, boris, vera, observer, create, contribute, deadline, at, state, finalize, proof, release, paid };
}

describe("GreenLit settlement", function () {
  it("refunds repeated contributions and a second backer once each after a shortfall", async function () {
    const s = await setup();
    await s.create();
    await s.contribute(s.anna, 20n);
    await s.contribute(s.anna, 30n);
    await s.contribute(s.boris, 49n);
    await s.finalize();
    await s.paid(s.anna, () => s.as(s.anna).refund(1), 50n, "Refunded");
    await s.paid(s.boris, () => s.as(s.boris).refund(1), 49n, "Refunded");
    await assert.rejects(s.as(s.anna).refund(1), /Already refunded/);
    await assert.rejects(s.as(s.boris).refund(1), /Already refunded/);
    await s.paid(s.author, () => s.contract.withdrawStake(1), 2n, "StakeWithdrawn");
    assert.equal(await s.ethers.provider.getBalance(s.contract.target), 0n);
  });

  for (const withdrawn of [false, true]) {
    it(`keeps the first credit outside refunds when it is ${withdrawn ? "withdrawn" : "unwithdrawn"}`, async function () {
      const s = await setup();
      await s.create();
      await s.contribute(s.anna, 60n);
      await s.contribute(s.boris, 40n);
      await s.finalize();
      await s.proof();
      await s.release();
      if (withdrawn) await s.paid(s.author, () => s.contract.withdrawReleased(1), 40n, "ReleasedWithdrawn");
      await s.proof();
      await s.as(s.boris).dispute(1, 1, 2);
      const ledger = await s.state();
      assert.equal(ledger.refundPool, 62n);
      assert.equal(ledger.released, 40n);
      assert.equal(ledger.withdrawable, withdrawn ? 0n : 40n);
      await s.paid(s.anna, () => s.as(s.anna).refund(1), 37n, "Refunded");
      await s.paid(s.boris, () => s.as(s.boris).refund(1), 25n, "Refunded");
      if (!withdrawn) await s.paid(s.author, () => s.contract.withdrawReleased(1), 40n, "ReleasedWithdrawn");
      assert.equal(await s.ethers.provider.getBalance(s.contract.target), 0n);
    });
  }

  it("validates stake, origin, reward thresholds and immutable milestone shares", async function () {
    const { contract, deadline, ethers } = await setup();
    let draft = 0;
    const create = (mode: number, shares: number[], value: number, silver = 1, gold = 2) =>
      contract.createCampaign(101, deadline, ethers.id("draft-" + ++draft), mode, shares, silver, gold, { value });
    for (const [origin, stake] of [[0, 3], [1, 6], [2, 11]]) {
      assert.equal(await contract.requiredStake(101, origin), BigInt(stake));
      for (const wrong of [stake - 1, stake + 1]) await assert.rejects(create(origin, [2000, 8000], wrong), /Incorrect stake/);
      await create(origin, [2000, 8000], stake);
      const id = await contract.campaignCount();
      assert.deepEqual(Array.from(await contract.terms(id)), [BigInt(origin), 1n, 2n]);
      assert.equal(await contract.milestoneCount(id), 2n);
      assert.equal((await contract.getMilestone(id, 1)).share, 8000n);
    }
    for (const shares of [[], [0, 10000], [9999], [10001], [1, 1, 1, 1, 1, 9995]]) {
      await assert.rejects(create(0, shares, 3), /milestone|shares/i);
    }
    await create(2, [2000, 2000, 2000, 2000, 2000], 11);
    await assert.rejects(create(2, [2001, 7999], 11), /AI-Native/);
    await assert.rejects(create(3, [10000], 3));
    for (const [silver, gold] of [[0, 2], [1, 1], [3, 2]]) await assert.rejects(create(0, [10000], 3, silver, gold), /thresholds/);
  });

  it("refunds a 1 wei shortfall once per backer and returns only this campaign's stake", async function () {
    const s = await setup();
    const { contract, as, anna, author, observer, boris } = s;
    await s.create();
    await s.create(200n);
    await s.contribute(anna, 30n);
    await s.contribute(anna, 69n);
    await s.contribute(boris, 200n, 2);
    await assert.rejects(contract.finalize(1), /Funding open/);
    await assert.rejects(as(anna).refund(1), /Refund unavailable/);
    await s.finalize();
    assert.equal((await s.state()).status, failed);
    assert.equal((await contract.settlements(2)).status, active);
    await assert.rejects(as(observer).withdrawStake(1), /Author only/);
    await assert.rejects(as(observer).refund(1), /No contribution/);
    await s.paid(anna, () => as(anna).refund(1), 99n, "Refunded");
    await assert.rejects(as(anna).refund(1), /Already refunded/);
    await s.paid(author, () => contract.withdrawStake(1), 2n, "StakeWithdrawn");
    await assert.rejects(contract.withdrawStake(1), /Stake unavailable/);
    assert.equal(await contract.getBackerInfo(1, anna.address), 99n);
    assert.equal(await s.ethers.provider.getBalance(contract.target), 204n);
  });

  it("preserves refund rights after a declined transfer and lets other backers withdraw", async function () {
    const s = await setup();
    const wallet = await s.ethers.deployContract("RefundWallet", [s.contract.target]);
    await s.create();
    await wallet.contribute(1, { value: 25n });
    await s.contribute(s.boris, 30n);
    await s.finalize();
    await assert.rejects(wallet.requestRefund(1), /ETH transfer failed/);
    assert.equal((await s.state()).claimants, 0n);
    assert.equal(await s.contract.refundClaimed(1, wallet.target), false);
    await s.paid(s.boris, () => s.as(s.boris).refund(1), 30n, "Refunded");
    await wallet.acceptPayments();
    await wallet.requestRefund(1);
    assert.equal(await s.ethers.provider.getBalance(wallet.target), 25n);
    assert.equal((await s.state()).refunded, 55n);
  });

  it("lets the author recover the stake with zero contributions", async function () {
    const s = await setup();
    await s.create();
    await s.finalize();
    assert.equal((await s.state()).status, failed);
    await s.paid(s.author, () => s.contract.withdrawStake(1), 2n, "StakeWithdrawn");
  });

  it("completes an overfunded campaign, floors early tranches and credits the final wei", async function () {
    const s = await setup();
    const { contract, as, anna, observer, author } = s;
    await s.create(99n, [3333, 6667]);
    await s.contribute(anna, 101n);
    await s.finalize();
    await assert.rejects(contract.withdrawStake(1), /Stake unavailable/);
    await assert.rejects(as(observer).submitProof(1, 0, uri, hash), /Author only/);
    await assert.rejects(contract.submitProof(1, 0, "", hash), /Missing proof/);
    await assert.rejects(contract.submitProof(1, 0, uri, s.ethers.ZeroHash), /Missing proof/);
    await s.proof();
    const first = await contract.getMilestone(1, 0);
    assert.equal(first.uri, uri);
    assert.equal(first.fileHash, hash);
    await assert.rejects(s.proof(), /Awaiting proof/);
    await assert.rejects(contract.releaseMilestone(1, 0), /Window open/);
    await assert.rejects(contract.cancelIfStalled(1), /Awaiting proof/);
    await s.release();
    assert.equal((await s.state()).released, 33n);
    await assert.rejects(as(observer).withdrawReleased(1), /Author only/);
    await s.paid(author, () => contract.withdrawReleased(1), 33n, "ReleasedWithdrawn");
    await assert.rejects(contract.withdrawReleased(1), /Nothing to withdraw/);
    await assert.rejects(contract.releaseMilestone(1, 0), /No open milestone/);
    await assert.rejects(contract.submitProof(1, 0, uri, hash), /Wrong milestone/);
    await s.proof();
    await assert.rejects(as(anna).dispute(1, 0, 0), /Wrong milestone/);
    await assert.rejects(contract.releaseMilestone(1, 0), /Wrong milestone/);
    await s.release();
    assert.equal((await s.state()).status, completed);
    await s.paid(author, () => contract.withdrawReleased(1), 68n, "ReleasedWithdrawn");
    await s.paid(author, () => contract.withdrawStake(1), 2n, "StakeWithdrawn");
    await assert.rejects(contract.finalize(1), /Already finalized/);
    await assert.rejects(contract.cancelIfStalled(1), /Awaiting proof/);
    await assert.rejects(contract.releaseMilestone(1, 0), /No open milestone/);
    assert.equal(await s.ethers.provider.getBalance(contract.target), 0n);
  });

  for (const outcome of ["dispute", "stall", "complete"]) {
    it(`reconciles the film's 0.102 ETH for outcome ${outcome}`, async function () {
      const s = await setup();
      const { contract, as, anna, boris, vera, observer, author } = s;
      await s.create(eth("0.1"));
      await s.contribute(anna, eth("0.05"));
      await s.contribute(boris, eth("0.03"));
      await s.contribute(vera, eth("0.02"));
      await s.finalize();
      await s.proof();
      await as(boris).dispute(1, 0, 0);
      assert.equal((await s.state()).status, successful);
      await assert.rejects(as(boris).dispute(1, 0, 1), /Already disputed/);
      await assert.rejects(as(observer).dispute(1, 0, 2), /No contribution/);
      await s.at((await s.state()).windowEnd);
      await assert.rejects(as(vera).dispute(1, 0, 2), /Window closed/);
      await as(observer).releaseMilestone(1, 0);
      assert.equal((await s.state()).released, eth("0.04"));
      if (outcome === "stall") {
        await s.at((await s.state()).proofDue);
        await as(observer).cancelIfStalled(1);
      } else {
        await s.proof();
        await as(boris).dispute(1, 1, 1);
        if (outcome === "complete") {
          await s.release();
          await s.paid(author, () => contract.withdrawReleased(1), eth("0.1"), "ReleasedWithdrawn");
          await s.paid(author, () => contract.withdrawStake(1), eth("0.002"), "StakeWithdrawn");
          return;
        }
        await as(vera).dispute(1, 1, 2);
      }
      const settlement = await s.state();
      assert.equal(settlement.status, cancelled);
      assert.equal(settlement.refundPool, eth("0.062"));
      assert.equal(settlement.refundBase, eth("0.1"));
      await assert.rejects(contract.withdrawStake(1), /Stake unavailable/);
      for (const [person, amount] of [[anna, "0.031"], [boris, "0.0186"], [vera, "0.0124"]] as const) {
        await s.paid(person, () => as(person).refund(1), eth(amount), "Refunded");
      }
      await s.paid(author, () => contract.withdrawReleased(1), eth("0.04"), "ReleasedWithdrawn");
      assert.equal(await s.ethers.provider.getBalance(contract.target), 0n);
    });
  }

  it("cancels at 30% plus 1 wei and never extends the first proof deadline", async function () {
    const s = await setup();
    await s.create();
    await s.create();
    await s.contribute(s.anna, 31n);
    await s.contribute(s.boris, 69n);
    await s.contribute(s.anna, 100n, 2);
    await s.finalize();
    await assert.rejects(s.contract.cancelIfStalled(1), /Proof still due/);
    await s.at(s.deadline + day - 1);
    await s.proof();
    const end = Number((await s.state()).windowEnd);
    assert.equal(end, s.deadline + day - 1 + disputeWindow);
    await s.as(s.anna).dispute(1, 0, 2);
    assert.equal((await s.state()).refundPool, 102n);
    await s.contract.finalize(2);
    assert.equal((await s.contract.settlements(2)).proofDue, BigInt(s.deadline + day));
    await assert.rejects(s.contract.submitProof(2, 0, uri, hash), /Proof overdue/);
    await s.as(s.observer).cancelIfStalled(2);
    assert.equal((await s.contract.settlements(2)).refundPool, 102n);
  });

  it("records a zero share once and gives rounding dust to the final unique claimant", async function () {
    const s = await setup();
    await s.create(10n, [9000, 1000]);
    await s.contribute(s.anna, 1n);
    await s.contribute(s.boris, 1n);
    await s.contribute(s.vera, 4n);
    await s.contribute(s.vera, 4n);
    await s.finalize();
    await s.proof();
    await s.release();
    await s.paid(s.author, () => s.contract.withdrawReleased(1), 9n, "ReleasedWithdrawn");
    const due = (await s.state()).proofDue;
    await s.at(due);
    await assert.rejects(s.proof(), /Proof overdue/);
    await s.contract.cancelIfStalled(1);
    assert.equal((await s.state()).refundPool, 2n);
    const quote = await s.contract.getSettlement(1, s.anna.address);
    assert.equal(quote.canRefund, true);
    assert.equal(quote.refundWei, 0n);
    await s.paid(s.anna, () => s.as(s.anna).refund(1), 0n, "Refunded");
    assert.equal((await s.contract.getSettlement(1, s.anna.address)).canRefund, false);
    await assert.rejects(s.as(s.anna).refund(1), /Already refunded/);
    await s.paid(s.vera, () => s.as(s.vera).refund(1), 1n, "Refunded");
    await s.paid(s.boris, () => s.as(s.boris).refund(1), 1n, "Refunded");
    assert.equal(await s.ethers.provider.getBalance(s.contract.target), 0n);
  });
});

import assert from 'node:assert/strict';
import {Contract} from 'ethers';
import {network} from 'hardhat';

async function setup(){
 const {ethers,provider}=await network.create();
 const [author,anna,boris,observer]=await ethers.getSigners();
 const c=await ethers.deployContract('GreenLit');
 const as=(i:number)=>c.connect([author,anna,boris,observer][i]) as Contract;
 const deadline=(await ethers.provider.getBlock('latest'))!.timestamp+10*86400;
 const at=async(t:number|bigint)=>provider.request({method:'evm_setNextBlockTimestamp',params:[Number(t)]});
 await c.createCampaign(100,deadline,ethers.id('early'),0,[4000,6000],1,2,{value:2});
 return {c,as,author,anna,boris,observer,deadline,ethers,provider,at};
}

describe('Early settlement v2',function(){
 for(const raised of [100n,123n]) it(`settles both stages, withdrawals and stake before original deadline at ${raised} wei`,async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:raised});
  const receipt=(await (await s.c.finalizeEarly(1)).wait())!;
  const block=(await s.ethers.provider.getBlock(receipt.blockNumber))!;
  const closure=await s.c.fundingClosures(1);
  assert.equal(closure.fundingClosedAt,BigInt(block.timestamp));assert.equal(closure.reason,2n);assert.equal(closure.finalRaised,raised);
  assert.equal((await s.c.getCampaign(1)).deadline,BigInt(s.deadline));
  assert.equal((await s.c.settlements(1)).proofDue,BigInt(block.timestamp+86400));
  await assert.rejects(s.as(2).contribute(1,{value:1}),/Funding closed/);
  await assert.rejects(s.as(2).contributeWithReferral(1,s.anna.address,{value:1}),/Funding closed/);
  for(let i=0;i<2;i++){
   await s.c.submitProof(1,i,'https://example.com/file',s.ethers.id('file'));
   const state=await s.c.settlements(1);
   await assert.rejects(s.as(3).releaseMilestone(1,i),/Window open/);
   await s.at(state.windowEnd);await s.as(3).releaseMilestone(1,i);
   assert.equal((await s.c.settlements(1)).released,i===0?raised*40n/100n:raised);
   await s.c.withdrawReleased(1);
  }
  await s.c.withdrawStake(1);
  assert.equal((await s.c.settlements(1)).status,4n);
  assert.equal(await s.ethers.provider.getBalance(s.c.target),0n);
  assert((await s.ethers.provider.getBlock('latest'))!.timestamp<s.deadline);
  await assert.rejects(s.c.finalizeEarly(1),/Already finalized/);
  await s.at(s.deadline);await assert.rejects(s.as(3).finalize(1),/Already finalized/);
 });
 it('rejects unknown, shortfall, zero, foreign author and repeated closure',async()=>{
  const s=await setup();await assert.rejects(s.c.finalizeEarly(99),/Unknown campaign/);
  await assert.rejects(s.c.finalizeEarly(1),/Goal not reached/);
  await s.as(1).contribute(1,{value:99});await assert.rejects(s.c.finalizeEarly(1),/Goal not reached/);
  await s.as(1).contribute(1,{value:1});
  await assert.rejects(s.as(1).finalizeEarly(1),/Author only/);await assert.rejects(s.as(3).finalizeEarly(1),/Author only/);
  await assert.rejects(s.as(3).finalize(1),/Funding open/);
  await s.c.finalizeEarly(1);await assert.rejects(s.c.finalizeEarly(1),/Already finalized/);
 });
 it('preserves ordinary and late finalization dates at the original boundary',async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:100});
  await s.at(s.deadline);await assert.rejects(s.c.finalizeEarly(1),/Use finalize/);
  await s.as(3).finalize(1);
  assert.equal((await s.c.settlements(1)).proofDue,BigInt(s.deadline+86400));
  assert.equal((await s.c.fundingClosures(1)).reason,1n);
 });
 it('does not extend a late ordinary deadline',async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:100});await s.at(s.deadline+86400);await s.as(3).finalize(1);
  assert.equal((await s.c.settlements(1)).proofDue,BigInt(s.deadline+86400));
  await assert.rejects(s.c.submitProof(1,0,'uri',s.ethers.id('f')),/Proof overdue/);await s.as(3).cancelIfStalled(1);
 });
 it('enforces the strict early proof boundary and timeout cancellation',async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:100});await s.c.finalizeEarly(1);const due=(await s.c.settlements(1)).proofDue;
  await s.at(due);await assert.rejects(s.c.submitProof(1,0,'uri',s.ethers.id('f')),/Proof overdue/);
  await s.as(3).cancelIfStalled(1);assert.equal((await s.c.settlements(1)).refundPool,102n);
  await s.as(1).refund(1);assert.equal((await s.c.settlements(1)).refunded,102n);
 });
 it('retains a complete two minute window, exact 30%, cancellation and refunds',async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:30});await s.as(2).contribute(1,{value:70});await s.c.finalizeEarly(1);
  const r=(await (await s.c.submitProof(1,0,'uri',s.ethers.id('f'))).wait())!;
  assert.equal((await s.c.settlements(1)).windowEnd,BigInt((await s.ethers.provider.getBlock(r.blockNumber))!.timestamp+120));
  await s.as(1).dispute(1,0,2);assert.equal((await s.c.settlements(1)).status,1n);
  await assert.rejects(s.as(1).dispute(1,0,2),/Already disputed/);
  await s.as(2).dispute(1,0,1);assert.equal((await s.c.settlements(1)).status,3n);
  await s.as(1).refund(1);await s.as(2).refund(1);assert.equal((await s.c.settlements(1)).refunded,102n);
 });
 for(const referral of [true,false]) for(const contributionFirst of [true,false])it(`orders simultaneous ${referral?"referral":"regular"} contribution and closure (contribution first: ${contributionFirst})`,async()=>{
  const s=await setup();await s.as(1).contribute(1,{value:100});
  await s.provider.request({method:'evm_setAutomine',params:[false]});
  try{
   const high={gasLimit:500000,maxFeePerGas:100_000_000_000n,maxPriorityFeePerGas:3_000_000_000n};
   const low={...high,maxPriorityFeePerGas:1_000_000_000n};
   const contribution=()=>referral?s.as(2).contributeWithReferral(1,s.anna.address,{value:7,...(contributionFirst?high:low)}):s.as(2).contribute(1,{value:7,...(contributionFirst?high:low)});
   const close=()=>s.c.finalizeEarly(1,contributionFirst?low:high);
   const a=await contribution();const b=await close();
   await s.provider.request({method:'evm_mine',params:[]});
   const ar=await s.ethers.provider.getTransactionReceipt(a.hash);const br=await s.ethers.provider.getTransactionReceipt(b.hash);
   assert.equal(br!.status,1);assert.equal(ar!.status,contributionFirst?1:0);
   assert.equal((await s.c.getCampaign(1)).raised,contributionFirst?107n:100n);
   assert.equal((await s.c.fundingClosures(1)).finalRaised,contributionFirst?107n:100n);
  }finally{await s.provider.request({method:'evm_setAutomine',params:[true]});}
  await assert.rejects(s.as(2).contribute(1,{value:1}),/Funding closed/);
 });
});

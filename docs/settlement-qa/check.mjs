import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {Contract, JsonRpcProvider, HDNodeWallet, keccak256, parseEther, Interface} from 'ethers';

const origin = 'http://127.0.0.1:15173';
const provider = new JsonRpcProvider('http://127.0.0.1:18545', undefined, {cacheTimeout: -1});
const dep = await (await fetch(origin+'/api/deployment')).json();
assert.equal(dep.chainId,31337);
assert.notEqual(await provider.getCode(dep.address),'0x');
const iface = new Interface(dep.abi);
for (const name of ['finalize','submitProof','dispute','releaseMilestone','cancelIfStalled','withdrawReleased','withdrawStake','refund']) assert(iface.hasFunction(name));
const wallets = Array.from({length:5},(_,i)=>HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, `m/44'/60'/0'/0/${i}`));
const signers = await Promise.all(wallets.map(w=>provider.getSigner(w.address)));
const contract = new Contract(dep.address,dep.abi,signers[0]);
const as = i=>contract.connect(signers[i]);
const eth=parseEther;
const fixture=Buffer.from('GreenLit settlement evidence\n');
const hash=keccak256(fixture);
const notes=[];
const log=message=>{notes.push(message); console.log(message);};
const receipt=async promise=> {const r=await (await promise).wait();assert.equal(r.status,1);return r;};
const time=async()=>Number((await provider.send('eth_getBlockByNumber',['latest',false])).timestamp);
const at=async timestamp=>{await provider.send('evm_setNextBlockTimestamp',[Number(timestamp)]);await provider.send('evm_mine',[]);};
const read=async id=>{const response=await fetch(`${origin}/api/campaigns/${id}?backer=${wallets[1].address}`); assert.equal(response.status,200,await response.clone().text());return response.json();};
const state=async id=>contract.settlements(id);
async function create(title, goal=eth('0.1'),shares=[4000,6000]) {
  const deadline=await time()+3600;
  const response=await fetch(origin+'/api/metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({draftId:crypto.randomUUID(),title,author:wallets[0].address,category:'film',coverUrl:origin+'/cover.svg',useOfFunds:'Раскадровка, съёмки и монтаж. Отчёт и чеки публикуются как материал.',milestones:shares.map((_,i)=>i?'Готовый фильм':'Раскадровка'),disclosure:{mode:'Human-Made',humanWork:'Работа команды',aiTools:'Не использовались'}})});
  assert.equal(response.status,200,await response.clone().text());
  const metadataHash=(await response.json()).metadataHash;
  await receipt(contract.createCampaign(goal,deadline,metadataHash,0,shares,1,2,{value:(goal+49n)/50n}));
  return {id:(await contract.campaignCount()).toString(),deadline};
}
async function proof(id){await receipt(contract.submitProof(id,(await state(id)).currentMilestone,origin+'/material.txt',hash));}
async function release(id){await at((await state(id)).windowEnd);await receipt(as(4).releaseMilestone(id,(await state(id)).currentMilestone));}
async function finalize(c){await at(c.deadline);await receipt(as(4).finalize(c.id));}

const browser=await playwright.launch({args:chromium.args.filter(a=>a!=='--disable-web-security'),executablePath:await chromium.executablePath(),headless:true});
const pages=[];
async function open(account=undefined,id=undefined){
  const context=await browser.newContext({viewport:{width:1440,height:1000},locale:'ru-RU',timezoneId:'Europe/Moscow'});
  const page=await context.newPage();
  const control={reject:false,sendError:false,sends:0};
  page.on('pageerror',e=>{throw e;});
  await page.route('**/cover.svg',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540"><rect width="960" height="540" fill="#283b28"/><text x="80" y="280" fill="#c1f97d" font-size="64">GreenLit · settlement</text></svg>'}));
  await page.route('**/material.txt',r=>r.fulfill({contentType:'text/plain',body:fixture}));
  await page.exposeBinding('qaRPC',async(_,{method,params=[],account,chain})=>{
    if(method==='eth_accounts'||method==='eth_requestAccounts')return account===null?[]:[wallets[account].address];
    if(method==='eth_chainId')return chain;
    if(method==='personal_sign') return wallets[account].signMessage(Buffer.from(params[0].slice(2),'hex'));
    if(method==='eth_signTypedData_v4') {const typed=JSON.parse(params[1]);delete typed.types.EIP712Domain;return wallets[account].signTypedData(typed.domain,typed.types,typed.message);}
    if(method==='eth_sendTransaction'){
      control.sends++;
      if(control.reject){control.reject=false;return {qaError:true,code:4001,message:'User rejected request'};}
      if(control.sendError){control.sendError=false;return {qaError:true,code:-32000,message:'insufficient funds for gas * price + value'};}
      await new Promise(r=>setTimeout(r,300));
    }
    try {return await provider.send(method,params);}catch(e){return {qaError:true,code:e.code,message:e.message};}
  });
  await page.addInitScript(({account})=>{
    window.qaAccount=account;window.qaChain='0x7a69';const handlers={};
    window.ethereum={request:async({method,params})=>{const r=await window.qaRPC({method,params,account:window.qaAccount,chain:window.qaChain});if(r?.qaError)throw Object.assign(new Error(r.message),{code:r.code});return r;},on:(name,fn)=>(handlers[name]??=[]).push(fn),removeListener:(name,fn)=>{handlers[name]=(handlers[name]??[]).filter(f=>f!==fn);}};
    window.qaSelect=(account,chain='0x7a69')=>{window.qaAccount=account;window.qaChain=chain;for(const f of handlers.accountsChanged??[])f();for(const f of handlers.chainChanged??[])f();};
  },{account:account??null});
  pages.push({page,context,control});
  await page.goto(origin+(id?'/?campaign='+id:'/'));
  if(account!==undefined){await page.getByRole('button',{name:'Войти',exact:true}).click();await page.getByRole('button',{name:'Выйти',exact:true}).waitFor();}
  if(id)await page.getByRole('heading',{name:'Получение средств и возвраты',exact:true}).waitFor();
  return {page,context,control};
}
async function refresh(page){await page.getByRole('button',{name:'Обновить',exact:true}).click();await page.getByRole('heading',{name:'Получение средств и возвраты',exact:true}).waitFor();}
async function act(page,name){await page.getByRole('button',{name,exact:false}).click();await page.getByRole('status').filter({hasText:/^Подтверждено/}).waitFor();}
async function screenshot(page,name){for(const width of [390,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);await page.screenshot({path:`/evidence/${name}-${width}.png`,fullPage:true});}}
async function present(page){const form=page.locator('form').filter({has:page.getByRole('heading',{name:'Представить результат этапа'})});await form.getByLabel('Ссылка на опубликованный материал').fill(origin+'/material.txt');await form.getByLabel('Файл для расчёта Keccak-256').setInputFiles({name:'result.txt',mimeType:'text/plain',buffer:fixture});await act(page,'Представить результат этапа');}

try {
const success=await create('Полный цикл: два этапа');
await receipt(as(1).contribute(success.id,{value:eth('0.06')}));await receipt(as(2).contribute(success.id,{value:eth('0.06')}));
const {page:author}=await open(0,success.id);
assert(await author.getByText('Цель набрана, сбор продолжается',{exact:true}).isVisible());
assert(await author.getByText('Правила выплат и контроля',{exact:true}).isVisible());
await screenshot(author,'funding');
const {page:guest}=await open(undefined,success.id);
assert(await guest.getByRole('heading',{name:'Получение средств и возвраты'}).isVisible());
assert.equal(await guest.getByRole('button',{name:'Представить результат этапа',exact:true}).count(),0);
await at(success.deadline);await refresh(author);await act(author,'Завершить сбор');await present(author);
const {page:backer,control}=await open(1,success.id);
const verifier=backer.getByLabel('Сверить файл с хешем').first();
await verifier.setInputFiles({name:'result.txt',mimeType:'text/plain',buffer:fixture});await backer.getByText('Хеш файла совпадает.',{exact:true}).waitFor();
await verifier.setInputFiles({name:'changed.txt',mimeType:'text/plain',buffer:Buffer.from('changed')});await backer.getByText('Хеш файла отличается.',{exact:true}).waitFor();
await screenshot(backer,'proof');
await at((await state(success.id)).windowEnd);await refresh(author);await act(author,'Принять этап');
let card=await read(success.id);assert.equal(card.releasedWei,eth('0.048').toString());assert.equal(card.withdrawnWei,'0');assert.equal(card.settlement.withdrawableWei,card.releasedWei);
await act(author,'Вывести начисленное');card=await read(success.id);assert.equal(card.withdrawnWei,eth('0.048').toString());assert.equal(card.settlement.withdrawableWei,'0');
await present(author);await at((await state(success.id)).windowEnd);await refresh(author);await act(author,'Принять этап');await act(author,'Вывести начисленное');await act(author,'Забрать залог');
card=await read(success.id);assert.equal(card.settlement.status,4);assert.equal(card.withdrawnWei,eth('0.12').toString());assert.equal(card.settlement.stakeWei,'0');assert.equal(card.history.filter(e=>e.name==='ReleasedWithdrawn').length,2);assert.equal(card.milestones.length,2);assert(card.milestones.every(m=>m.fileHash===hash));await screenshot(author,'completed');
await author.reload();await author.getByRole('heading',{name:'Подтверждённые операции'}).waitFor();assert.equal(await author.getByText('Начисленное выведено автором',{exact:true}).count(),2);
log('PASS: real API/ABI, overfunded two-stage UI cycle, local hash verification, two credits/withdrawals, stake, retained proofs and reload');

const fail=await create('Недобор и повторные взносы');await receipt(as(1).contribute(fail.id,{value:eth('0.02')}));await receipt(as(1).contribute(fail.id,{value:eth('0.03')}));await receipt(as(2).contribute(fail.id,{value:eth('0.04')}));await finalize(fail);
await backer.goto(origin+'/?campaign='+fail.id);await backer.getByRole('button',{name:/Получить возврат/}).waitFor();
control.reject=true;await backer.getByRole('button',{name:/Получить возврат/}).click();await backer.getByRole('status').filter({hasText:'Отклонено в кошельке.'}).waitFor();assert.equal(await contract.refundClaimed(fail.id,wallets[1].address),false);
control.sendError=true;await backer.getByRole('button',{name:/Получить возврат/}).click();await backer.getByRole('status').filter({hasText:/Не|недостаточно|insufficient/}).waitFor();assert.equal(await contract.refundClaimed(fail.id,wallets[1].address),false);
const beforeSends=control.sends;await backer.getByRole('button',{name:/Получить возврат/}).evaluate(button=>{button.click();button.click();});await backer.getByRole('status').filter({hasText:/^Подтверждено/}).waitFor();assert.equal(control.sends,beforeSends+1);
card=await read(fail.id);assert.equal(card.contributionWei,eth('0.05').toString());assert.equal(card.refundedWei,card.contributionWei);assert.match(card.refundTx,/^0x[0-9a-f]{64}$/);assert.equal(card.settlement.canRefund,false);
await receipt(as(2).refund(fail.id));await receipt(contract.withdrawStake(fail.id));await backer.reload();await backer.getByText(/Возврат получен · 0.05 ETH/).first().waitFor();await screenshot(backer,'refunded');
await assert.rejects(as(1).refund(fail.id));
await backer.goto(origin+'/?view=support');await backer.getByRole('heading',{name:'Я поддержал',exact:true}).waitFor();await backer.getByText('Возврат получен · 0.05 ETH',{exact:true}).first().waitFor();
log('PASS: shortfall, aggregated repeated contribution, two refunds/stake; rejected wallet, send error, double click, confirmed zero-repeat UI and dashboard');

const dispute=await create('Возражения: ровно 30% и превышение');await receipt(as(1).contribute(dispute.id,{value:eth('0.03')}));await receipt(as(2).contribute(dispute.id,{value:eth('0.07')}));await finalize(dispute);await proof(dispute.id);
await backer.goto(origin+'/?campaign='+dispute.id);await backer.getByRole('button',{name:'Возразить',exact:true}).waitFor();await act(backer,'Возразить');card=await read(dispute.id);assert.equal(card.settlement.status,1);assert.equal(card.settlement.disputedWeightWei,eth('0.03').toString());assert.equal(card.settlement.hasDisputed,true);await assert.rejects(as(1).dispute(dispute.id,0,2));
await receipt(as(2).dispute(dispute.id,0,2));await refresh(backer);card=await read(dispute.id);assert.equal(card.settlement.status,3);assert.equal(card.refundPoolWei,eth('0.102').toString());await screenshot(backer,'cancelled');
log('PASS: 30% keeps campaign successful, repeated dispute rejected, >30% cancels; visible dispute weight and refund pool');

for(const withdrawn of [false,true]){
 const c=await create('Отмена после первого этапа '+withdrawn);await receipt(as(1).contribute(c.id,{value:eth('0.06')}));await receipt(as(2).contribute(c.id,{value:eth('0.04')}));await finalize(c);await proof(c.id);await release(c.id);if(withdrawn)await receipt(contract.withdrawReleased(c.id));await proof(c.id);await receipt(as(2).dispute(c.id,1,2));card=await read(c.id);assert.equal(card.refundPoolWei,eth('0.062').toString());assert.equal(card.releasedWei,eth('0.04').toString());assert.equal(card.withdrawnWei,withdrawn?eth('0.04').toString():'0');assert.equal(card.futureWei,'0');assert.equal(card.settlement.refundWei,eth('0.0372').toString());
}
log('PASS: API separates withdrawn/unwithdrawn first credit; cancellation pool is 0.062 ETH in both cases');

const late=await create('Позднее завершение сбора');await receipt(as(1).contribute(late.id,{value:eth('0.1')}));await at(late.deadline+86400);await receipt(as(4).finalize(late.id));assert.equal((await state(late.id)).proofDue,BigInt(late.deadline+86400));await assert.rejects(contract.submitProof(late.id,0,origin+'/material.txt',hash));await receipt(as(4).cancelIfStalled(late.id));
const rounding=await create('Нулевой возврат',10n,[9000,1000]);await receipt(as(1).contribute(rounding.id,{value:1n}));await receipt(as(2).contribute(rounding.id,{value:1n}));await receipt(as(3).contribute(rounding.id,{value:4n}));await receipt(as(3).contribute(rounding.id,{value:4n}));await finalize(rounding);await proof(rounding.id);await release(rounding.id);await at((await state(rounding.id)).proofDue);await receipt(as(4).cancelIfStalled(rounding.id));
await backer.goto(origin+'/?campaign='+rounding.id);await backer.getByRole('button',{name:'Получить возврат · 0.0 ETH',exact:true}).waitFor();await act(backer,'Получить возврат · 0.0 ETH');card=await read(rounding.id);assert.equal(card.refundedWei,'0');assert.equal(card.settlement.canRefund,false);assert(card.refundTx);await receipt(as(3).refund(rounding.id));await receipt(as(2).refund(rounding.id));card=await read(rounding.id);assert.equal(card.totalRefundedWei,'2');
const zero=await create('Нулевой сбор');await finalize(zero);await receipt(contract.withdrawStake(zero.id));card=await read(zero.id);assert.equal(card.refundPoolWei,'0');assert.equal(card.settlement.stakeWei,'0');
log('PASS: late finalize does not extend first due date; next proof overdue, rounding/last claimant, allowed 0-wei refund and zero funding');

const roles=await create('Роли и обновление');await receipt(as(1).contribute(roles.id,{value:eth('0.1')}));await finalize(roles);
const {page:outsider}=await open(4,roles.id);assert.equal(await outsider.getByRole('button',{name:'Представить результат этапа',exact:true}).count(),0);assert(await outsider.getByText(/Представить результат может только адрес создателя/).isVisible());await assert.rejects(as(4).submitProof(roles.id,0,origin+'/material.txt',hash));await assert.rejects(as(4).withdrawReleased(roles.id));
await outsider.evaluate(()=>window.qaSelect(4,'0xaa36a7'));await outsider.getByRole('alert').filter({hasText:/Выберите в MetaMask сеть/}).waitFor();
await outsider.evaluate(()=>window.qaSelect(4));await outsider.getByRole('button',{name:'Выйти',exact:true}).waitFor();
await backer.goto(origin+'/?campaign='+roles.id);await backer.getByRole('heading',{name:'Мой вклад и возврат'}).waitFor();
let held;const intercepted=new Promise(r=>held=r);let unblock;const gate=new Promise(r=>unblock=r);
await backer.route('**/api/me/campaigns/'+roles.id,async route=>{const response=await route.fetch();held();await gate;await route.fulfill({response});});
await backer.getByRole('button',{name:'Обновить',exact:true}).click();await intercepted;
await backer.evaluate(()=>window.qaSelect(3));unblock();await backer.getByRole('button',{name:'Войти',exact:true}).waitFor();await backer.unroute('**/api/me/campaigns/'+roles.id);
assert.equal(await backer.getByText('Совокупный вклад · 0.1 ETH',{exact:true}).count(),0);
await backer.getByRole('button',{name:'Войти',exact:true}).click();await backer.getByRole('button',{name:'Выйти',exact:true}).waitFor();await backer.getByText('Совокупный вклад · 0.0 ETH',{exact:true}).waitFor();
await proof(roles.id);await outsider.bringToFront();await outsider.evaluate(()=>window.dispatchEvent(new Event('focus')));await outsider.getByRole('button',{name:'Возразить',exact:true}).waitFor({state:'detached'});await outsider.getByText('Материал представлен',{exact:true}).waitFor();
await outsider.route('**/api/me/campaigns/'+roles.id,r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Тестовый обрыв RPC'})}));await outsider.getByRole('button',{name:'Обновить',exact:true}).click();await outsider.getByRole('alert').filter({hasText:'Тестовый обрыв RPC'}).waitFor();await outsider.unroute('**/api/me/campaigns/'+roles.id);await refresh(outsider);
await outsider.getByRole('button',{name:'Обновить',exact:true}).focus();await outsider.keyboard.press('Enter');await outsider.getByRole('heading',{name:'Получение средств и возвраты'}).waitFor();
let pendingReads=0, resolveRead, releaseRead;
const readStarted=new Promise(r=>resolveRead=r), readGate=new Promise(r=>releaseRead=r);
await outsider.route('**/api/me/campaigns/'+roles.id,async route=>{pendingReads++;const response=await route.fetch();resolveRead();await readGate;await route.fulfill({response});});
await outsider.evaluate(()=>window.dispatchEvent(new Event('focus')));await readStarted;
await outsider.evaluate(()=>{for(let i=0;i<4;i++)window.dispatchEvent(new Event('focus'));});
await outsider.waitForTimeout(11000);assert.equal(pendingReads,1);releaseRead();await outsider.unroute('**/api/me/campaigns/'+roles.id);
assert.equal(await outsider.locator('a[href*="etherscan.io"]').count(),0);
await screenshot(outsider,'observer');
log('PASS: guest/author/backer/outsider/wrong-chain roles, foreign-author contract restrictions, stale account response discarded, focus refresh, non-overlapping polling, HTTP503/retry, Enter, no false Hardhat explorer links and mobile overflow');
await writeFile('/evidence/results.json',JSON.stringify({testedAt:new Date().toISOString(),deployment:{chainId:dep.chainId,address:dep.address,blockHash:dep.blockHash},checks:notes,limitations:['Injected EIP-1193 test wallet; real MetaMask extension and public Sepolia were not tested.']},null,2)+'\n');
} catch(error) {
 for(let i=0;i<pages.length;i++) {await pages[i].page.screenshot({path:`/evidence/failure-${i}.png`,fullPage:true}).catch(()=>{}); console.log('PAGE',i,(await pages[i].page.locator('body').innerText()).slice(0,1500));}
 throw error;
} finally {await browser.close();}

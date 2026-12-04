import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {Contract, JsonRpcProvider, HDNodeWallet, keccak256, parseEther, Interface} from 'ethers';

const origin = 'http://127.0.0.1:25173';
const provider = new JsonRpcProvider('http://127.0.0.1:28545', undefined, {cacheTimeout: -1});
const legacy = await (await fetch(origin+'/api/deployment')).json();
const dep = JSON.parse(await readFile('/qa/deployments/early-v2.json'));
const deploymentKey = `${dep.chainId}-${dep.address.toLowerCase()}-${dep.blockHash.toLowerCase()}`;
const url = id => `${origin}/?campaign=${id}&deployment=${deploymentKey}`;
const poll=async(fn)=>{for(let i=0;i<100;i++){const result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,200));}throw Error('Polling timed out');};
const notices=async page=>{const r=await page.evaluate(async()=>{const response=await fetch('/api/me/notifications');return {status:response.status,body:await response.json()};});assert.equal(r.status,200,JSON.stringify(r.body));return r.body;};
const post=async(page,path,options={})=>{
 if(options.headers?.Origin&&options.headers.Origin!==origin){const r=await fetch(origin+path,{method:'POST',headers:options.headers});return {status:()=>r.status};}
 const result=await page.evaluate(async({path,body})=>{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body??{})});return {status:r.status};},{path,body:options.data});return {status:()=>result.status};
};
const noticeFor=async(page,id,kind)=>poll(async()=> (await notices(page)).items.find(n=>n.campaignId===id&&n.deployment===deploymentKey&&n.kind===kind));
assert.equal(dep.chainId,31337);
assert.notEqual(await provider.getCode(dep.address),'0x');
const iface = new Interface(dep.abi);
for (const name of ['finalizeEarly','finalize','submitProof','dispute','releaseMilestone','cancelIfStalled','withdrawReleased','withdrawStake','refund']) assert(iface.hasFunction(name));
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
const read=async id=>{const response=await fetch(`${origin}/api/campaigns/${id}?backer=${wallets[1].address}&deployment=${deploymentKey}`); assert.equal(response.status,200,await response.clone().text());return response.json();};
const state=async id=>contract.settlements(id);
async function create(title, goal=eth('0.1'),shares=[4000,6000]) {
  const deadline=await time()+10*86400;
  const response=await fetch(origin+'/api/metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({draftId:crypto.randomUUID(),title,author:wallets[0].address,category:'film',coverUrl:origin+'/cover.svg',useOfFunds:'Раскадровка, съёмки и монтаж. Отчёт и чеки публикуются как материал.',milestones:shares.map((_,i)=>i?'Готовый фильм':'Раскадровка'),disclosure:{mode:'Human-Made',humanWork:'Работа команды',aiTools:'Не использовались'}})});
  assert.equal(response.status,200,await response.clone().text());
  const metadataHash=(await response.json()).metadataHash;
  await receipt(contract.createCampaign(goal,deadline,metadataHash,0,shares,1,2,{value:(goal+49n)/50n}));
  return {id:(await contract.campaignCount()).toString(),deadline};
}
async function proof(id){await receipt(contract.submitProof(id,(await state(id)).currentMilestone,origin+'/material.txt',hash));}
async function release(id){await at((await state(id)).windowEnd);await receipt(as(4).releaseMilestone(id,(await state(id)).currentMilestone));}
async function finalize(c){await at(c.deadline);await receipt(as(4).finalize(c.id));}

const browser=await playwright.launch({args:chromium.args.filter(a=>!['--disable-web-security','--single-process'].includes(a)),executablePath:await chromium.executablePath(),headless:true});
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
  await page.goto(id?url(id):origin+'/');
  if(account!==undefined){await page.getByRole('button',{name:'Войти',exact:true}).click();await page.getByRole('button',{name:'Выйти',exact:true}).waitFor();}
  if(id)await page.getByRole('heading',{name:'Получение средств и возвраты',exact:true}).waitFor();
  return {page,context,control};
}
async function refresh(page){await page.getByRole('button',{name:'Обновить',exact:true}).click();await page.getByRole('heading',{name:'Получение средств и возвраты',exact:true}).waitFor();}
async function act(page,name){await page.getByRole('button',{name,exact:false}).click();await page.getByRole('status').filter({hasText:/^Подтверждено/}).waitFor();}
async function screenshot(page,name){for(const width of [390,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);await page.screenshot({path:`/evidence/${name}-${width}.png`,fullPage:true});}}
async function present(page){const form=page.locator('form').filter({has:page.getByRole('heading',{name:'Представить результат этапа'})});await form.getByLabel('Ссылка на опубликованный материал').fill(origin+'/material.txt');await form.getByLabel('Файл для расчёта Keccak-256').setInputFiles({name:'result.txt',mimeType:'text/plain',buffer:fixture});await act(page,'Представить результат этапа');}

try {
const old=new Contract(legacy.address,legacy.abi,signers[0]);
const oldDeadline=await time()+365*86400;
if(await old.campaignCount()===0n){await receipt(old.createCampaign(10,oldDeadline,keccak256(Buffer.from('legacy')),0,[10000],1,2,{value:1}));await receipt(old.connect(signers[1]).contribute(1,{value:10}));}
const success=await create('Полный цикл: два этапа');
await receipt(as(1).contribute(success.id,{value:eth('0.06')}));await receipt(as(2).contribute(success.id,{value:eth('0.06')}));
const {page:author}=await open(0,success.id);
const oldCard=await (await fetch(origin+'/api/campaigns/1')).json();assert.equal(oldCard.deployment.address.toLowerCase(),legacy.address.toLowerCase());assert.equal(oldCard.earlySettlement,false);assert.equal(oldCard.deadline,(await old.getCampaign(1)).deadline.toString());
const {page:oldPage}=await open(undefined);await oldPage.goto(origin+'/?campaign=1');await oldPage.getByText('Эта версия контракта не поддерживает досрочное завершение.',{exact:true}).waitFor();assert.equal(await oldPage.getByRole('button',{name:'Завершить сбор досрочно',exact:true}).count(),0);
const catalogue=await (await fetch(origin+'/api/campaigns')).json();assert(catalogue.some(c=>c.id==='1'&&c.deployment.address.toLowerCase()===legacy.address.toLowerCase()));assert(catalogue.some(c=>c.id===success.id&&c.deployment.address.toLowerCase()===dep.address.toLowerCase()));
log('PASS: v1/v2 campaign ID collision, original default URL remains v1, capability read v2, contextual catalogue links');
assert(await author.getByText('Цель набрана, сбор продолжается',{exact:true}).isVisible());
assert(await author.getByText('Правила выплат и контроля',{exact:true}).isVisible());
await screenshot(author,'funding');
const {page:guest}=await open(undefined,success.id);
assert(await guest.getByRole('heading',{name:'Получение средств и возвраты'}).isVisible());
assert.equal(await guest.getByRole('button',{name:'Представить результат этапа',exact:true}).count(),0);
await author.getByRole('button',{name:'Завершить сбор досрочно',exact:true}).click();
await act(author,'Подтвердить досрочное завершение');
const closed=await contract.fundingClosures(success.id);
assert.equal((await state(success.id)).proofDue,closed.fundingClosedAt+86400n);
assert(closed.fundingClosedAt<BigInt(success.deadline));
await assert.rejects(as(2).contribute(success.id,{value:1}));
await present(author);
const {page:backer,control}=await open(1,success.id);
const proofNotice=await noticeFor(backer,success.id,'proof');
const closedNotice=await noticeFor(backer,success.id,'closed');
assert.equal(closedNotice.deadline,Number(closed.fundingClosedAt)+86400);
assert(proofNotice.url.includes(deploymentKey));
await backer.getByRole('button',{name:/^Уведомления:/}).click();
const panel=backer.getByRole('dialog');await panel.getByRole('heading',{name:'Уведомления',exact:true}).waitFor();
await panel.getByText('Представлен результат этапа 1: Раскадровка',{exact:true}).first().waitFor();
const focusBefore=await backer.evaluate(()=>document.activeElement.textContent);
assert.match(focusBefore,/Закрыть/);
for(let i=0;i<25;i++){await backer.keyboard.press('Tab');assert(await backer.evaluate(()=>!!document.activeElement.closest('dialog')));}
await panel.evaluate(el=>{el.scrollTop=0;});await screenshot(backer,'notifications');await backer.keyboard.press('Escape');assert.equal(await panel.isVisible(),false);
const r=await post(backer,`/api/me/notifications/${proofNotice.id}/read`,{headers:{Origin:origin}});assert.equal(r.status(),200);
await backer.reload();await poll(async()=> (await notices(backer)).items.find(n=>n.id===proofNotice.id&&n.read));
const {page:device2}=await open(1,success.id);
assert((await notices(device2)).items.find(n=>n.id===proofNotice.id).read);
const {page:bob}=await open(2,success.id);
assert.equal((await post(bob,`/api/me/notifications/${proofNotice.id}/read`,{headers:{Origin:origin}})).status(),404);
assert.equal((await post(backer,`/api/me/notifications/${proofNotice.id}/read`,{headers:{Origin:'http://evil.invalid'}})).status(),403);
await at((await state(success.id)).windowEnd-60n);
await noticeFor(backer,success.id,'window-soon');
assert.equal((await notices(backer)).items.filter(n=>n.campaignId===success.id&&n.kind==='window-soon').length,1);
log('PASS: offline backer history, permanent notifications, contextual links, exact early due date, reminder at half demo window; dialog Tab/Escape, 390/1440, two-device read persistence, foreign ID and Origin protection');
const verifier=backer.getByLabel('Сверить файл с хешем').first();
await verifier.setInputFiles({name:'result.txt',mimeType:'text/plain',buffer:fixture});await backer.getByText('Хеш файла совпадает.',{exact:true}).waitFor();
await verifier.setInputFiles({name:'changed.txt',mimeType:'text/plain',buffer:Buffer.from('changed')});await backer.getByText('Хеш файла отличается.',{exact:true}).waitFor();
await screenshot(backer,'proof');
await at((await state(success.id)).windowEnd);await refresh(author);await act(author,'Принять этап');
let card=await read(success.id);assert.equal(card.releasedWei,eth('0.048').toString());assert.equal(card.withdrawnWei,'0');assert.equal(card.settlement.withdrawableWei,card.releasedWei);
await act(author,'Вывести начисленное');card=await read(success.id);assert.equal(card.withdrawnWei,eth('0.048').toString());assert.equal(card.settlement.withdrawableWei,'0');
await present(author);await at((await state(success.id)).windowEnd);await refresh(author);await act(author,'Принять этап');await act(author,'Вывести начисленное');await act(author,'Забрать залог');
card=await read(success.id);assert.equal(card.settlement.status,4);assert.equal(card.withdrawnWei,eth('0.12').toString());assert.equal(card.settlement.stakeWei,'0');assert.equal(card.history.filter(e=>e.name==='ReleasedWithdrawn').length,2);assert.equal(card.milestones.length,2);assert(card.milestones.every(m=>m.fileHash===hash));assert(await time()<success.deadline);await screenshot(author,'completed');
await author.reload();await author.getByRole('heading',{name:'Подтверждённые операции'}).waitFor();assert.equal(await author.getByText('Начисленное выведено автором',{exact:true}).count(),2);
log('PASS: real API/ABI, overfunded two-stage UI cycle, local hash verification, two credits/withdrawals, stake, retained proofs and reload');

const fail=await create('Недобор и повторные взносы');await receipt(as(1).contribute(fail.id,{value:eth('0.02')}));await receipt(as(1).contribute(fail.id,{value:eth('0.03')}));await receipt(as(2).contribute(fail.id,{value:eth('0.04')}));await finalize(fail);
await backer.goto(url(fail.id));await backer.getByRole('button',{name:/Получить возврат/}).waitFor();
control.reject=true;await backer.getByRole('button',{name:/Получить возврат/}).click();await backer.getByRole('status').filter({hasText:'Отклонено в кошельке.'}).waitFor();assert.equal(await contract.refundClaimed(fail.id,wallets[1].address),false);
control.sendError=true;await backer.getByRole('button',{name:/Получить возврат/}).click();await backer.getByRole('status').filter({hasText:/Не|недостаточно|insufficient/}).waitFor();assert.equal(await contract.refundClaimed(fail.id,wallets[1].address),false);
const beforeSends=control.sends;await backer.getByRole('button',{name:/Получить возврат/}).evaluate(button=>{button.click();button.click();});await backer.getByRole('status').filter({hasText:/^Подтверждено/}).waitFor();assert.equal(control.sends,beforeSends+1);
card=await read(fail.id);assert.equal(card.contributionWei,eth('0.05').toString());assert.equal(card.refundedWei,card.contributionWei);assert.match(card.refundTx,/^0x[0-9a-f]{64}$/);assert.equal(card.settlement.canRefund,false);
await receipt(as(2).refund(fail.id));await receipt(contract.withdrawStake(fail.id));await backer.reload();await backer.getByText(/Возврат получен · 0.05 ETH/).first().waitFor();await screenshot(backer,'refunded');
await assert.rejects(as(1).refund(fail.id));
await backer.goto(origin+'/?view=support');await backer.getByRole('heading',{name:'Я поддержал',exact:true}).waitFor();await backer.getByText('Возврат получен · 0.05 ETH',{exact:true}).first().waitFor();
log('PASS: shortfall, aggregated repeated contribution, two refunds/stake; rejected wallet, send error, double click, confirmed zero-repeat UI and dashboard');

const dispute=await create('Возражения: ровно 30% и превышение');await receipt(as(1).contribute(dispute.id,{value:eth('0.03')}));await receipt(as(2).contribute(dispute.id,{value:eth('0.07')}));await receipt(contract.finalizeEarly(dispute.id));await proof(dispute.id);
await backer.goto(url(dispute.id));await backer.getByRole('button',{name:'Возразить',exact:true}).waitFor();await act(backer,'Возразить');card=await read(dispute.id);assert.equal(card.settlement.status,1);assert.equal(card.settlement.disputedWeightWei,eth('0.03').toString());assert.equal(card.settlement.hasDisputed,true);await assert.rejects(as(1).dispute(dispute.id,0,2));
await receipt(as(2).dispute(dispute.id,0,2));await refresh(backer);card=await read(dispute.id);assert.equal(card.settlement.status,3);assert.equal(card.refundPoolWei,eth('0.102').toString());await screenshot(backer,'cancelled');
log('PASS: 30% keeps campaign successful, repeated dispute rejected, >30% cancels; visible dispute weight and refund pool');

for(const withdrawn of [false,true]){
 const c=await create('Отмена после первого этапа '+withdrawn);await receipt(as(1).contribute(c.id,{value:eth('0.06')}));await receipt(as(2).contribute(c.id,{value:eth('0.04')}));await finalize(c);await proof(c.id);await release(c.id);if(withdrawn)await receipt(contract.withdrawReleased(c.id));await proof(c.id);await receipt(as(2).dispute(c.id,1,2));card=await read(c.id);assert.equal(card.refundPoolWei,eth('0.062').toString());assert.equal(card.releasedWei,eth('0.04').toString());assert.equal(card.withdrawnWei,withdrawn?eth('0.04').toString():'0');assert.equal(card.futureWei,'0');assert.equal(card.settlement.refundWei,eth('0.0372').toString());
}
log('PASS: API separates withdrawn/unwithdrawn first credit; cancellation pool is 0.062 ETH in both cases');

const late=await create('Позднее завершение сбора');await receipt(as(1).contribute(late.id,{value:eth('0.1')}));await at(late.deadline+86400);await receipt(as(4).finalize(late.id));assert.equal((await state(late.id)).proofDue,BigInt(late.deadline+86400));await assert.rejects(contract.submitProof(late.id,0,origin+'/material.txt',hash));await receipt(as(4).cancelIfStalled(late.id));
const rounding=await create('Нулевой возврат',10n,[9000,1000]);await receipt(as(1).contribute(rounding.id,{value:1n}));await receipt(as(2).contribute(rounding.id,{value:1n}));await receipt(as(3).contribute(rounding.id,{value:4n}));await receipt(as(3).contribute(rounding.id,{value:4n}));await finalize(rounding);await proof(rounding.id);await release(rounding.id);await at((await state(rounding.id)).proofDue);await receipt(as(4).cancelIfStalled(rounding.id));
await backer.goto(url(rounding.id));await backer.getByRole('button',{name:'Получить возврат · 0.0 ETH',exact:true}).waitFor();await act(backer,'Получить возврат · 0.0 ETH');card=await read(rounding.id);assert.equal(card.refundedWei,'0');assert.equal(card.settlement.canRefund,false);assert(card.refundTx);await receipt(as(3).refund(rounding.id));await receipt(as(2).refund(rounding.id));card=await read(rounding.id);assert.equal(card.totalRefundedWei,'2');
const zero=await create('Нулевой сбор');await finalize(zero);await receipt(contract.withdrawStake(zero.id));card=await read(zero.id);assert.equal(card.refundPoolWei,'0');assert.equal(card.settlement.stakeWei,'0');
log('PASS: late finalize does not extend first due date; next proof overdue, rounding/last claimant, allowed 0-wei refund and zero funding');

await noticeFor(backer,rounding.id,'Refunded');
const zeroNotice=(await notices(backer)).items.find(n=>n.campaignId===rounding.id&&n.kind==='Refunded');assert(zeroNotice.body.includes('0 wei'));
await noticeFor(backer,dispute.id,'cancelled');
// A discarded payment must disappear after the cursor's canonical hash changes.
const reorg=await create('Reorg: временная выплата');await receipt(as(1).contribute(reorg.id,{value:eth('0.1')}));await receipt(contract.finalizeEarly(reorg.id));await proof(reorg.id);await release(reorg.id);
const snapshot=await provider.send('evm_snapshot',[]);
const orphan=await receipt(contract.withdrawReleased(reorg.id));
await noticeFor(backer,reorg.id,'withdrawn');
assert((await notices(backer)).items.some(n=>n.transaction===orphan.hash));
await provider.send('evm_revert',[snapshot]);await provider.send('evm_mine',[]);
await poll(async()=>!(await notices(backer)).items.some(n=>n.transaction===orphan.hash));
assert.equal((await state(reorg.id)).withdrawable,eth('0.04'));
log('PASS: 0-wei payment notice, early cancellation notice, real evm_revert removes orphan withdrawal notification and replays canonical history');
// Current-state scheduler removes obsolete warnings when proof is submitted or an objection exists.
const reminders=await create('Актуальность напоминаний');await receipt(as(1).contribute(reminders.id,{value:eth('0.03')}));await receipt(as(2).contribute(reminders.id,{value:eth('0.07')}));await receipt(contract.finalizeEarly(reminders.id));
await at((await state(reminders.id)).proofDue-1800n);await noticeFor(author,reminders.id,'proof-soon');await proof(reminders.id);
await receipt(as(1).dispute(reminders.id,0,2));await at((await state(reminders.id)).windowEnd-60n);
await noticeFor(bob,reminders.id,'window-soon');
await poll(async()=>!(await notices(backer)).items.some(n=>n.campaignId===reminders.id&&n.kind==='window-soon'));
await poll(async()=>!(await notices(author)).items.some(n=>n.campaignId===reminders.id&&n.kind==='proof-soon'));
await at((await state(reminders.id)).windowEnd);await noticeFor(backer,reminders.id,'window-expired');
assert.equal((await state(reminders.id)).released,0n);
const statusBefore=(await state(reminders.id)).status;
await post(backer,'/api/me/notifications/read-all',{headers:{Origin:origin}});
await post(backer,'/api/me/notification-settings',{headers:{Origin:origin},data:{reminders:false}});
assert.equal((await state(reminders.id)).status,statusBefore);
await poll(async()=>!(await notices(backer)).items.some(n=>n.campaignId===reminders.id&&n.kind.startsWith('window-')));
log('PASS: material/objection suppress stale reminders; expired window is actionable but does not credit, read-all/settings do not alter chain rights');

const roles=await create('Роли и обновление');await receipt(as(1).contribute(roles.id,{value:eth('0.1')}));await finalize(roles);
const {page:outsider}=await open(4,roles.id);assert.equal(await outsider.getByRole('button',{name:'Представить результат этапа',exact:true}).count(),0);assert(await outsider.getByText(/Представить результат может только адрес создателя/).isVisible());await assert.rejects(as(4).submitProof(roles.id,0,origin+'/material.txt',hash));await assert.rejects(as(4).withdrawReleased(roles.id));
await outsider.evaluate(()=>window.qaSelect(4,'0xaa36a7'));await outsider.getByRole('alert').filter({hasText:/Выберите в MetaMask сеть/}).waitFor();
await outsider.evaluate(()=>window.qaSelect(4));await outsider.getByRole('button',{name:'Выйти',exact:true}).waitFor();
await backer.goto(url(roles.id));await backer.getByRole('heading',{name:'Мой вклад и возврат'}).waitFor();
let held;const intercepted=new Promise(r=>held=r);let unblock;const gate=new Promise(r=>unblock=r);
await backer.route('**/api/me/campaigns/'+roles.id+'?*',async route=>{const response=await route.fetch();held();await gate;await route.fulfill({response});});
await backer.getByRole('button',{name:'Обновить',exact:true}).click();await intercepted;
await backer.evaluate(()=>window.qaSelect(3));unblock();await backer.getByRole('button',{name:'Войти',exact:true}).waitFor();await backer.unroute('**/api/me/campaigns/'+roles.id+'?*');
assert.equal(await backer.getByText('Совокупный вклад · 0.1 ETH',{exact:true}).count(),0);
await backer.getByRole('button',{name:'Войти',exact:true}).click();await backer.getByRole('button',{name:'Выйти',exact:true}).waitFor();await backer.getByText('Совокупный вклад · 0.0 ETH',{exact:true}).waitFor();
await proof(roles.id);await outsider.bringToFront();await outsider.evaluate(()=>window.dispatchEvent(new Event('focus')));await outsider.getByRole('button',{name:'Возразить',exact:true}).waitFor({state:'detached'});await outsider.getByText('Материал представлен',{exact:true}).waitFor();
await outsider.route('**/api/me/campaigns/'+roles.id+'?*',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Тестовый обрыв RPC'})}));await outsider.getByRole('button',{name:'Обновить',exact:true}).click();await outsider.getByRole('alert').filter({hasText:'Тестовый обрыв RPC'}).waitFor();await outsider.unroute('**/api/me/campaigns/'+roles.id+'?*');await refresh(outsider);
await outsider.getByRole('button',{name:'Обновить',exact:true}).focus();await outsider.keyboard.press('Enter');await outsider.getByRole('heading',{name:'Получение средств и возвраты'}).waitFor();
let pendingReads=0, resolveRead, releaseRead;
const readStarted=new Promise(r=>resolveRead=r), readGate=new Promise(r=>releaseRead=r);
await outsider.route('**/api/me/campaigns/'+roles.id+'?*',async route=>{pendingReads++;const response=await route.fetch();resolveRead();await readGate;await route.fulfill({response});});
await outsider.evaluate(()=>window.dispatchEvent(new Event('focus')));await readStarted;
await outsider.evaluate(()=>{for(let i=0;i<4;i++)window.dispatchEvent(new Event('focus'));});
await outsider.waitForTimeout(11000);assert.equal(pendingReads,1);releaseRead();await outsider.unroute('**/api/me/campaigns/'+roles.id+'?*');
assert.equal(await outsider.locator('a[href*="etherscan.io"]').count(),0);
await screenshot(outsider,'observer');
log('PASS: guest/author/backer/outsider/wrong-chain roles, foreign-author contract restrictions, stale account response discarded, focus refresh, non-overlapping polling, HTTP503/retry, Enter, no false Hardhat explorer links and mobile overflow');
await author.goto(origin+'/?view=create&deployment='+deploymentKey);
await author.getByLabel('Название проекта',{exact:true}).fill('Создано в UI: раннее завершение');
await author.getByLabel('Ссылка на обложку',{exact:true}).fill(origin+'/cover.svg');
await author.getByLabel('На что пойдут средства',{exact:true}).fill('Тестовый материал и проверка результата');
await author.getByLabel('Цель, ETH',{exact:true}).fill('0.1');
await author.getByRole('button',{name:'+24 ч',exact:true}).click();
assert((await author.getByLabel('Сбор до (местное время)',{exact:true}).inputValue()).length>0);
await author.getByLabel('Сбор до (местное время)',{exact:true}).fill('2222-02-02T12:00');
await author.getByLabel('Результат этапа 1',{exact:true}).fill('Готовый результат');
await author.getByLabel('Работа команды',{exact:true}).fill('Авторская работа');
await author.getByRole('button',{name:'Предпросмотр',exact:true}).click();
await author.getByRole('alert').filter({hasText:'Срок дальше одного года'}).waitFor();
await author.getByRole('checkbox',{name:/Осознанно выбираю срок/}).check();
await author.getByRole('button',{name:'Предпросмотр',exact:true}).click();
await screenshot(author,'create-preview');
await act(author,'Подписать создание');
assert.equal((await contract.getCampaign(await contract.campaignCount())).deadline,BigInt(Math.floor(new Date('2222-02-02T12:00:00+03:00').getTime()/1000)));
log('PASS: new version selected explicitly for UI creation, quick test dates, far-date confirmation and preview rights, confirmed campaign creation');
await writeFile('/evidence/results.json',JSON.stringify({testedAt:new Date().toISOString(),deployment:{chainId:dep.chainId,address:dep.address,blockHash:dep.blockHash},checks:notes,limitations:['Injected EIP-1193 test wallet; real MetaMask extension and public Sepolia were not tested.']},null,2)+'\n');
} catch(error) {
 console.error(error);
 await pages.at(-1)?.page.screenshot({path:'/evidence/latest-failure.png',fullPage:false}).catch(()=>{});
 throw error;
} finally {await browser.close();}

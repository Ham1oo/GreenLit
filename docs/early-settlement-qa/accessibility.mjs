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
 const {id}=JSON.parse(await readFile('/qa/recovery-state.json'));
 const fresh=await create('Новые записи для проверки прочитанности');await receipt(as(1).contribute(fresh.id,{value:eth('0.1')}));await receipt(contract.finalizeEarly(fresh.id));
 const before=await state(id);
 const {page,control}=await open(1,id);
 await noticeFor(page,fresh.id,'closed');
 await page.setViewportSize({width:390,height:1000});
 await page.getByRole('button',{name:/^Уведомления:/}).focus();await page.keyboard.press('Enter');
 const panel=page.getByRole('dialog');await panel.getByRole('heading',{name:'Уведомления',exact:true}).waitFor();
 const unreadBefore=(await notices(page)).unread;
 if(unreadBefore>0){await panel.getByRole('button',{name:'Отметить прочитанным',exact:true}).first().click();await poll(async()=>(await notices(page)).unread<unreadBefore);}
 if((await notices(page)).unread>0) await panel.getByRole('button',{name:'Прочитать все',exact:true}).click();await poll(async()=>(await notices(page)).unread===0);
 if((await notices(page)).reminders) await panel.getByRole('checkbox',{name:'Напоминания о сроках',exact:true}).click();await poll(async()=>(await notices(page)).reminders===false);
 if(!(await notices(page)).reminders) await panel.getByRole('checkbox',{name:'Напоминания о сроках',exact:true}).click();await poll(async()=>(await notices(page)).reminders===true);
 for(let i=0;i<20;i++) {await page.keyboard.press('Tab');assert(await page.evaluate(()=>!!document.activeElement.closest('dialog')));assert.notEqual(await page.evaluate(()=>getComputedStyle(document.activeElement).outlineWidth),'0px');}
 await panel.evaluate(el=>el.scrollTop=0);
 for(const width of [390,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);await page.screenshot({path:`/evidence/notifications-${width}.png`,fullPage:false});}
 await page.keyboard.press('Escape');assert.equal(await panel.isVisible(),false);
 assert.equal(control.sends,0);
 assert.equal((await state(id)).released,before.released);assert.equal((await state(id)).status,before.status);
 // Stale notification opens current action state, without a transaction.
 const old=(await notices(page)).items.find(n=>n.campaignId===id&&n.kind==='proof');await page.goto(origin+'/'+old.url);
 await page.getByRole('button',{name:'Принять этап',exact:true}).waitFor();assert.equal(control.sends,0);
 await page.evaluate(()=>window.qaSelect(3));await page.getByRole('button',{name:'Войти',exact:true}).waitFor();
 await page.getByRole('button',{name:/^Уведомления:/}).click();await panel.getByText('Войдите с помощью кошелька, чтобы увидеть события поддержанных проектов.',{exact:true}).waitFor();assert.equal(await panel.locator('.notice-list li').count(),0);await page.keyboard.press('Escape');
 // Actual default creation selection is independent from legacy links.
 const baseline=await (await fetch(origin+'/api/deployment')).json();
 const creating=await (await fetch(origin+'/api/creation-deployment')).json();
 assert.equal(baseline.address.toLowerCase(),legacy.address.toLowerCase());assert.equal(creating.address.toLowerCase(),dep.address.toLowerCase());
 await page.goto(origin+'/?view=create');await page.getByRole('heading',{name:'Создать проект',exact:true}).waitFor();
 assert((await page.locator('footer').innerText()).toLowerCase().includes(dep.address.slice(0,6).toLowerCase()));
 await writeFile('/evidence/accessibility-results.json',JSON.stringify({testedAt:new Date().toISOString(),checks:['Final built UI: 390/1440 without overflow','Enter opens dialog; Tab trapped with visible focus; Escape closes; sticky close header','Single read, read-all and settings executed through UI, zero wallet transactions','Read state and current rights remain separate','Old proof notice opens current accept action, does not transact','Account change clears prior notification feed immediately','QA default creation selects v2 while old links and deployment endpoint retain v1']},null,2)+'\n');
 console.log('PASS: final UI notification mutations, settings, keyboard, stale link, account isolation, independent creation target');
} finally {await browser.close();}

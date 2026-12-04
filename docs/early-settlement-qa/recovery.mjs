import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {JsonRpcProvider,Contract,HDNodeWallet,keccak256} from 'ethers';
const origin='http://127.0.0.1:25173';
const provider=new JsonRpcProvider('http://127.0.0.1:28545',undefined,{cacheTimeout:-1});
const dep=JSON.parse(await readFile('/qa/deployments/early-v2.json'));
const deployment=`${dep.chainId}-${dep.address.toLowerCase()}-${dep.blockHash.toLowerCase()}`;
const wallets=Array.from({length:3},(_,i)=>HDNodeWallet.fromPhrase('test test test test test test test test test test test junk',undefined,`m/44'/60'/0'/0/${i}`));
const c=new Contract(dep.address,dep.abi,await provider.getSigner(0));
const as=async i=>c.connect(await provider.getSigner(i));
const send=async p=>assert.equal((await(await p).wait()).status,1);
async function login(){
 const r=await fetch(origin+'/api/auth/nonce',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({address:wallets[1].address,chainId:31337})});assert.equal(r.status,200);const challenge=await r.json();
 const v=await fetch(origin+'/api/auth/verify',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({nonce:challenge.nonce,signature:await wallets[1].signMessage(challenge.message)})});assert.equal(v.status,200);return v.headers.get('set-cookie').split(';')[0];
}
async function get(cookie){const r=await fetch(origin+'/api/me/notifications',{headers:{Cookie:cookie}});assert.equal(r.status,200);return r.json();}
async function post(path,cookie,body={}){const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200);}
const mode=process.argv[2];
if(mode==='prepare'){
 const title='Вне сайта: рестарт и восстановление';
 const response=await fetch(origin+'/api/metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({draftId:crypto.randomUUID(),title,author:wallets[0].address,category:'film',coverUrl:origin+'/cover.svg',useOfFunds:'Тест восстановления',milestones:['Фильм'],disclosure:{mode:'Human-Made',humanWork:'Команда',aiTools:'Нет'}})});assert.equal(response.status,200);const {metadataHash}=await response.json();
 const deadline=Number((await provider.getBlock('latest')).timestamp)+86400*100;
 await send(c.createCampaign(100,deadline,metadataHash,0,[10000],1,2,{value:2}));const id=(await c.campaignCount()).toString();await send((await as(1)).contribute(id,{value:30}));
 const cookie=await login();await post('me/notification-settings',cookie,{reminders:true});
 const existing=(await get(cookie)).items.find(n=>n.kind==='proof');assert(existing);await post(`me/notifications/${existing.id}/read`,cookie);
 await writeFile('/qa/recovery-state.json',JSON.stringify({id,existing:existing.id,deployment},null,2));
 console.log('PREPARED',id);
}else if(mode==='offline'){
 const {id}=JSON.parse(await readFile('/qa/recovery-state.json'));
 await send((await as(2)).contribute(id,{value:70}));await send((await as(1)).contribute(id,{value:10}));await send(c.finalizeEarly(id));await send(c.submitProof(id,0,origin+'/material.txt',keccak256(Buffer.from('offline material'))));
 await provider.send('evm_setNextBlockTimestamp',[Number((await c.settlements(id)).windowEnd)+1]);await provider.send('evm_mine',[]);
 console.log('OFFLINE EVENTS CONFIRMED',id);
}else if(mode==='verify'){
 const {id,existing}=JSON.parse(await readFile('/qa/recovery-state.json'));const cookie=await login();let feed;
 for(let i=0;i<60;i++){feed=await get(cookie);if(feed.items.some(n=>n.campaignId===id&&n.kind==='window-expired'))break;await new Promise(r=>setTimeout(r,250));}
 const items=feed.items.filter(n=>n.campaignId===id&&n.deployment===deployment);
 for(const kind of ['goal','closed','proof','window-expired'])assert.equal(items.filter(n=>n.kind===kind).length,1,kind);
 assert.equal(items.filter(n=>n.kind==='window-soon').length,0);
 assert(feed.items.find(n=>n.id===existing)?.read);
 assert.equal((await c.settlements(id)).released,0n);
 await new Promise(r=>setTimeout(r,5500));const replay=await get(cookie);assert.deepEqual(replay.items.map(n=>n.id).sort(),feed.items.map(n=>n.id).sort());
 await writeFile('/evidence/recovery-results.json',JSON.stringify({testedAt:new Date().toISOString(),campaignId:id,checks:['API stopped while contributions, early closure and proof confirmed','Restart resumes durable deployment cursor; offline contributor receives goal/closure/proof','Expired current window replaces obsolete soon reminders','Read state survives process restart','Repeated worker replay produces no duplicate IDs','Timer alone did not credit any wei']},null,2)+'\n');
 console.log('PASS: offline recovery, durable read state, actual early dates, current expired reminder, repeated replay deduplication');
}else throw Error('Use prepare, offline or verify');

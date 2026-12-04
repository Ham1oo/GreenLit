import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
const origin='http://127.0.0.1:25173';
const old=JSON.parse(await readFile('/qa/deployments/local.json'));
const newer=JSON.parse(await readFile('/qa/deployments/early-v2.json'));
const key=`${newer.chainId}-${newer.address.toLowerCase()}-${newer.blockHash.toLowerCase()}`;
const read=async path=>{const r=await fetch(origin+'/api/'+path);assert.equal(r.status,200);return r.json();};
const d=await read('deployment'),create=await read('creation-deployment');
assert.equal(d.address.toLowerCase(),old.address.toLowerCase());
assert.equal(create.address.toLowerCase(),(process.argv[2]==='v2'?newer:old).address.toLowerCase());
assert.equal((await read('campaigns/1')).deployment.address.toLowerCase(),old.address.toLowerCase());
assert.equal((await read('campaigns/1?deployment='+key)).deployment.address.toLowerCase(),newer.address.toLowerCase());
const rows=await read('campaigns');assert(rows.some(c=>c.deployment.address.toLowerCase()===old.address.toLowerCase()));assert(rows.some(c=>c.deployment.address.toLowerCase()===newer.address.toLowerCase()));
let result={checks:[]};try{result=JSON.parse(await readFile('/evidence/creation-results.json'));}catch{}
result.testedAt=new Date().toISOString();result.checks=[...new Set([...result.checks,`Default creation ${process.argv[2]}, historical default v1 and both campaign #1 links preserved`])];
await writeFile('/evidence/creation-results.json',JSON.stringify(result,null,2)+'\n');
console.log('PASS: creation target',process.argv[2],'; legacy links and both deployments preserved');

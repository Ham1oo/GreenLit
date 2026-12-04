// Run inside the QA hardhat container. Never points at the primary node.
import {readFile,writeFile} from 'node:fs/promises';
import {ContractFactory,JsonRpcProvider} from '/app/node_modules/ethers/lib.esm/index.js';
const rpc=process.env.LOCAL_RPC_URL;
if(rpc!=='http://hardhat:8545')throw Error('QA bootstrap requires isolated service RPC');
const provider=new JsonRpcProvider(rpc,undefined,{cacheTimeout:-1});
const signer=await provider.getSigner(0);
const v1=JSON.parse(await readFile('/qa/fixtures/greenlit-v1.json'));
const v2=JSON.parse(await readFile('/app/artifacts/contracts/GreenLit.sol/GreenLit.json'));
for(const [file,artifact] of [['local.json',v1],['early-v2.json',v2]]){
 try{await readFile('/deployments/'+file);throw Error('Refusing to replace '+file);}catch(e){if(e.code!=='ENOENT')throw e;}
 const contract=await new ContractFactory(artifact.abi,artifact.bytecode,signer).deploy();
 const receipt=await contract.deploymentTransaction().wait();
 const pass=JSON.parse(await readFile('/app/artifacts/contracts/SupporterPass.sol/SupporterPass.json'));
 const d={chainId:Number((await provider.getNetwork()).chainId),address:await contract.getAddress(),abi:artifact.abi,blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,transactionHash:receipt.hash,supporterPass:{address:await contract.supporterPass(),abi:pass.abi}};
 await writeFile('/deployments/'+file,JSON.stringify(d,null,2)+'\n');
}
await writeFile('/deployments/registry.json',JSON.stringify([{Path:'early-v2.json',RPC:rpc}],null,2)+'\n');

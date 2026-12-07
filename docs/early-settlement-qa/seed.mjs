// Run inside the existing QA hardhat container; see seed.sh.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Contract, JsonRpcProvider, HDNodeWallet, parseEther, keccak256, toUtf8Bytes} from '/app/node_modules/ethers/lib.esm/index.js';

const origin = 'http://127.0.0.1:25173';
const api = 'http://api:8080';
const dep = JSON.parse(await readFile('/deployments/early-v2.json', 'utf8'));
const provider = new JsonRpcProvider('http://hardhat:8545', undefined, {cacheTimeout: -1});
assert.equal(Number((await provider.getNetwork()).chainId), 31337, 'Local QA only');
assert.equal(dep.chainId, 31337);
assert.equal((await provider.getBlock(dep.blockNumber))?.hash, dep.blockHash, 'Stale deployment manifest');
const accounts = Array.from({length: 3}, (_, i) => HDNodeWallet.fromPhrase(
  'test test test test test test test test test test test junk', undefined, `m/44\'/60\'/0\'/0/${i}`
).address);
const signers = await Promise.all(accounts.map(a => provider.getSigner(a)));
const contract = new Contract(dep.address, dep.abi, signers[0]);
assert.equal(await contract.contractVersion(), 2n);
const key = `${dep.chainId}-${dep.address.toLowerCase()}-${dep.blockHash.toLowerCase()}`;
const film = JSON.parse(await readFile('/seed-film.json', 'utf8'));
const definitions = [
  {slug: 'open', title: 'DEMO · Последний сеанс', origin: 0, mode: 'Human-Made', shares: [4000, 6000], amounts: ['0.02', '0.03'], target: 0,
    use: film.useOfFunds, milestones: film.milestones, human: film.disclosure.humanWork, ai: 'Не использовались.'},
  {slug: 'funded', title: 'DEMO · Neon City — AI-assisted short', origin: 1, mode: 'AI-Assisted', shares: [4000, 6000], amounts: ['0.05', '0.05'], target: 0,
    use: 'Демонстрационный проект: съёмка и монтаж короткого фильма. Цель набрана; автор может закрыть сбор вручную.', milestones: ['Черновой монтаж', 'Готовый фильм'], human: 'Сценарий, съёмка и финальный монтаж командой.', ai: 'В демонстрационном сценарии: генерация концептов и помощь с раскадровкой.'},
  {slug: 'milestones', title: 'DEMO · Synthetic Dreams — этапы', origin: 2, mode: 'AI-Native', shares: [2000, 8000], amounts: ['0.05', '0.05'], target: 1,
    use: 'Демонстрационный проект: анимационный тизер. Сбор закрыт; предъявите свой файл и реальную ссылку на материал вручную.', milestones: ['Аниматик', 'Готовый тизер'], human: 'Режиссура, отбор кадров и монтаж.', ai: 'В демонстрационном сценарии: генерация визуальных материалов.'},
  {slug: 'refund', title: 'DEMO · Возврат после спора', origin: 0, mode: 'Human-Made', shares: [10000], amounts: ['0.05', '0.05'], target: 3,
    use: 'Учебная кампания: отмена возражением вкладчика с 50% средств. Оба возврата оставлены для ручного получения.', milestones: ['Материал для учебного спора'], human: 'Тестовый текст подготовлен для демонстрации механизма.', ai: 'Не использовались.'},
];
const transactions = [];
async function send(label, pending) {
  const receipt = await (await pending).wait();
  assert.equal(receipt.status, 1, label);
  transactions.push({label, hash: receipt.hash});
}
// Match by immutable metadata hash, so rerunning does not duplicate campaigns.
const existing = new Map();
for (let id = 1n, count = await contract.campaignCount(); id <= count; id++) {
  const c = await contract.getCampaign(id);
  if (c.author.toLowerCase() === accounts[0].toLowerCase()) existing.set(c.metadataHash, id);
}
const projects = [];
for (const d of definitions) {
  const metadata = {draftId: `greenlit-defense-seed-v1-${d.slug}`, title: d.title, author: accounts[0], category: 'film',
    coverUrl: origin + '/cover-demo.jpg', useOfFunds: d.use, milestones: d.milestones,
    disclosure: {mode: d.mode, humanWork: d.human, aiTools: d.ai}};
  const response = await fetch(api + '/api/metadata', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(metadata)});
  assert.equal(response.status, 200, await response.clone().text());
  const {metadataHash} = await response.json();
  let id = existing.get(metadataHash);
  const fresh = !id;
  if (fresh) {
    const now = Number((await provider.getBlock('latest')).timestamp);
    await send(`${d.slug}: create`, contract.createCampaign(parseEther('0.1'), now + 7 * 86400, metadataHash,
      d.origin, d.shares, parseEther('0.03'), parseEther('0.05'), {value: await contract.requiredStake(parseEther('0.1'), d.origin)}));
    const events = (await contract.queryFilter(contract.filters.CampaignCreated(null, accounts[0])))
      .filter(event => event.args.metadataHash === metadataHash);
    assert.equal(events.length, 1);
    id = events[0].args.id;
  }
  // Resume only unfinished initialization. Never reopen or overwrite a user's progressed campaign.
  let state = await contract.settlements(id);
  if (state.status === 0n) {
    for (let i = 1; i <= 2; i++) {
      const desired = parseEther(d.amounts[i - 1]);
      const current = await contract.getBackerInfo(id, accounts[i]);
      if (current < desired) await send(`${d.slug}: backer ${i}`, contract.connect(signers[i]).contribute(id, {value: desired - current}));
    }
    if (d.target !== 0) await send(`${d.slug}: close early`, contract.finalizeEarly(id));
  }
  state = await contract.settlements(id);
  if (d.slug === 'refund' && state.status === 1n && state.currentMilestone === 0n) {
    const evidence = 'GreenLit demo evidence: intentional dispute scenario.\n';
    if (state.windowEnd === 0n) await send('refund: proof', contract.submitProof(id, 0,
      'data:text/plain,' + encodeURIComponent(evidence), keccak256(toUtf8Bytes(evidence))));
    state = await contract.settlements(id);
    assert(Number((await provider.getBlock('latest')).timestamp) < Number(state.windowEnd), 'Dispute window expired; seed never changes chain time');
    await send('refund: dispute 50%', contract.connect(signers[1]).dispute(id, 0, 2));
  }
  const c = await contract.getCampaign(id);
  state = await contract.settlements(id);
  const detail = await fetch(`${api}/api/campaigns/${id}?deployment=${encodeURIComponent(key)}`);
  assert.equal(detail.status, 200, await detail.clone().text());
  const card = await detail.json();
  assert.equal(card.metadataHash, metadataHash);
  projects.push({id: String(id), title: d.title, created: fresh, status: Number(state.status), raisedWei: String(c.raised),
    url: `${origin}/?campaign=${id}&deployment=${key}`,
    refundsWei: await Promise.all(accounts.slice(1).map(async a => String(await contract.refundAmount(id, a))))});
}
console.log(JSON.stringify({deployment: key, accounts: {author: accounts[0], backerA: accounts[1], backerB: accounts[2]}, projects, transactions}, null, 2));

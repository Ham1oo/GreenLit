import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Contract, getAddress, isAddress, keccak256, Interface, ZeroAddress, type ContractTransactionResponse } from "ethers";
import { CampaignCard } from "./components/CampaignCard";
import { CampaignTile, CopyButton, WalletAddress } from "./components/CampaignTile";
import { CreateCampaign, type Draft, type FundingFields } from "./components/CreateCampaign";
import { api, readDraft, verifyCampaign, type Campaign, type Deployment, type Metadata } from "./lib/api";
import { message, useWallet } from "./lib/wallet";
import { categories, milestoneShares, origins, stakeFor, wei } from "./lib/funding";
import { useCampaignTime, type SettlementAction } from "./components/SettlementPanel";
import "./styles.css";

const query = new URLSearchParams(location.search);
const draftHash = query.get("draft")?.toLowerCase();
const campaignId = query.get("campaign");
const personal = !campaignId && !draftHash && query.get("view") === "support";
const referrer = query.get("ref");
const signalTypes = { Signal: [
  { name: "action", type: "string" }, { name: "draftHash", type: "bytes32" }, { name: "supporter", type: "address" },
] };
type Feed = { key: string; dep: Deployment; films: Campaign[]; draft?: Metadata; draftCount?: number };

async function saveMetadata(draft: Draft, author: string) {
  const { metadataHash } = await api<{ metadataHash: string }>("metadata", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      draftId: draft.draftId, title: draft.title, author, category: draft.category, coverUrl: draft.coverUrl,
      useOfFunds: draft.useOfFunds, milestones: draft.milestones,
      disclosure: { mode: draft.mode, humanWork: draft.humanWork, aiTools: draft.aiTools },
    }),
  });
  const saved = await readDraft(metadataHash);
  if (getAddress(saved.author) !== getAddress(author)) throw new Error("Изменился автор черновика.");
  return metadataHash;
}

function TransactionLink({tx}: {tx: {hash: string; chainId: number}}) {
  return <div><small>Сеть {tx.chainId} · </small>{tx.chainId === 11155111
    ? <a href={"https://sepolia.etherscan.io/tx/" + tx.hash} target="_blank" rel="noreferrer">{tx.hash}</a>
    : <code>{tx.hash}</code>}</div>;
}

function App() {
  const wallet = useWallet();
  const [revision, refresh] = useState(0);
  const [feed, setFeed] = useState<Feed>();
  const [funding] = useState<FundingFields | undefined>(() => {
    try { return JSON.parse(sessionStorage.getItem("funding:" + draftHash) ?? "null") ?? undefined; }
    catch { return undefined; }
  });
  const [loadError, setLoadError] = useState("");
  const [draftVersion, newDraft] = useState(0);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [createdId, setCreatedId] = useState("");
  const [transactions, setTransactions] = useState<{hash: string; chainId: number}[]>(() => {
    try {
      const history = JSON.parse(sessionStorage.getItem("transactions") ?? "[]");
      return Array.isArray(history) ? history.filter(tx => tx && /^0x[0-9a-f]{64}$/i.test(tx.hash) && Number.isInteger(tx.chainId)) : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { sessionStorage.setItem("transactions", JSON.stringify(transactions)); } catch { /* Available in this page. */ }
  }, [transactions]);
  const locked = useRef(false);
  const key = [wallet.address, wallet.chainId, revision].join("/");
  const current = feed?.key === key ? feed : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoadError("");
    async function load() {
      const dep = await api<Deployment>("deployment", { signal });
      const viewer = wallet.address && wallet.chainId === dep.chainId ? "?backer=" + wallet.address : "";
      let films = campaignId
        ? [await api<Campaign>("campaigns/" + encodeURIComponent(campaignId) + viewer, { signal })]
        : await api<Campaign[]>("campaigns" + viewer, { signal });
      let draft: Metadata | undefined, draftCount: number | undefined;
      if (draftHash) {
        const published = films.find(film => film.metadataHash === draftHash && film.metadata);
        if (published) {
          films = [await api<Campaign>("campaigns/" + published.id + viewer, { signal })];
        } else {
          films = [];
          draft = await readDraft(draftHash, signal);
          draftCount = (await api<{count: number}>("signals/" + draftHash, { signal })).count;
        }
      }
      if (personal) films = films.filter(f => (f.contributionWei !== undefined && BigInt(f.contributionWei) > 0n) ||
        (f.supporter && f.supporter.invitations !== "0"));
      films = await Promise.all(films.map(film => verifyCampaign(film, signal)));
      if (!signal.aborted) setFeed({ key, dep, films, draft, draftCount });
    }
    load().catch(e => { if (!signal.aborted) setLoadError(message(e)); });
    return () => controller.abort();
  }, [key, wallet.address, wallet.chainId]);

  const wrongNetwork = current && wallet.chainId !== 0 && wallet.chainId !== current.dep.chainId;
  const disabled = busy || !current || !wallet.address || !!wrongNetwork;

  async function perform(action: (dep: Deployment) => Promise<void>, initial: string) {
    if (locked.current || disabled || !current) return;
    locked.current = true;
    setBusy(true);
    setStatus(initial);
    setCreatedId("");
    try {
      await action(current.dep);
    } catch (e) {
      setStatus(message(e));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function transact(send: (dep: Deployment) => Promise<{ tx: ContractTransactionResponse; contract: Contract }>) {
    return perform(async dep => {
      const { tx, contract } = await send(dep);
      const submitted = {hash: tx.hash, chainId: dep.chainId};
      setTransactions(history => [submitted, ...history]);
      setStatus("Отправлено. Ждём подтверждения…");
      try {
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1) throw new Error("Транзакция не выполнена.");
        const event = receipt.logs.filter(l => l.address.toLowerCase() === dep.address.toLowerCase())
          .map(l => contract.interface.parseLog(l)).find(l => l?.name === "CampaignCreated");
        setStatus(`Подтверждено${event ? " · Кампания № " + event.args.id : ""}`);
        if (event) { setCreatedId(event.args.id.toString()); newDraft(v => v + 1); }
        refresh(v => v + 1);
      } catch (e) { throw new Error(`Не удалось подтвердить транзакцию. ${message(e)}`); }
    }, "Ожидаем подпись в MetaMask…");
  }

  function save(draft: Draft) {
    void perform(async () => {
      const hash = await saveMetadata(draft, wallet.address);
      const {goal, deadline, percentages, silver, gold} = draft;
      try { sessionStorage.setItem("funding:" + hash, JSON.stringify({ goal, deadline, percentages, silver, gold })); }
      catch { /* Funding terms can also be entered when publishing. */ }
      location.assign("?draft=" + hash);
    }, "Сохраняем черновик…");
  }

  function sayYes(hash: string) {
    void perform(async dep => {
      const signer = await wallet.checkedSigner(dep);
      const supporter = await signer.getAddress();
      const signature = await signer.signTypedData(
        { name: "GreenLit", version: "1", chainId: dep.chainId, verifyingContract: dep.address },
        signalTypes, { action: "Say YES", draftHash: hash, supporter },
      );
      const result = await api<{count: number}>("signals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draftHash: hash, supporter, signature }),
      });
      setStatus("Say YES учтён. Всего подписавших кошельков: " + result.count);
      refresh(v => v + 1);
    }, "Подтвердите Say YES в кошельке. Подпись бесплатна.");
  }

  function create(draft: Draft) {
    void transact(async dep => {
      const goal = wei(draft.goal);
      const shares = milestoneShares(draft.percentages, draft.mode);
      const silver = wei(draft.silver), gold = wei(draft.gold);
      if (gold <= silver) throw new Error("Порог Gold должен быть выше Silver.");
      const value = stakeFor(goal, draft.mode);
      const deadline = Math.floor(new Date(draft.deadline).getTime() / 1000);
      if (!(deadline > Date.now() / 1000)) throw new Error("Выберите будущий срок окончания сбора.");
      const hash = draftHash ?? await saveMetadata(draft, wallet.address);
      if (draftHash && current?.draft?.author.toLowerCase() !== wallet.address.toLowerCase()) {
        throw new Error("Опубликовать черновик может его автор.");
      }
      const contract = await wallet.signedContract(dep);
      return { contract, tx: await contract.createCampaign(goal, deadline, hash, origins.indexOf(draft.mode), shares, silver, gold, { value }) };
    });
  }

  function support(id: string, eth: string, ref?: string) {
    void transact(async dep => {
      const value = wei(eth);
      if (ref) {
        if (!isAddress(ref) || getAddress(ref) === ZeroAddress) throw new Error("В ссылке приглашения указан неверный адрес.");
        if (getAddress(ref) === wallet.address) throw new Error("Вы открыли собственную ссылку приглашения.");
      }
      const contract = await wallet.signedContract(dep);
      const tx = ref ? await contract.contributeWithReferral(id, getAddress(ref), { value })
        : await contract.contribute(id, { value });
      return { contract, tx };
    });
  }

  function settle(id: string, action: SettlementAction) {
    void transact(async dep => {
      const contract = await wallet.signedContract(dep);
      switch (action.name) {
        case "submitProof": {
          const hash = keccak256(new Uint8Array(await action.file.arrayBuffer()));
          return { contract, tx: await contract.submitProof(id, action.milestone, action.uri, hash) };
        }
        case "dispute":
          return { contract, tx: await contract.dispute(id, action.milestone, action.reason) };
        case "releaseMilestone":
          return { contract, tx: await contract.releaseMilestone(id, action.milestone) };
        default:
          return { contract, tx: await contract[action.name](id) };
      }
    });
  }

  const legacy = current && !new Interface(current.dep.abi).hasFunction("getSettlement");
  const detail = !!(campaignId || draftHash);
  const preview = current?.draft;
  const activeAddress = wrongNetwork ? "" : wallet.address;
  const now = useCampaignTime(current?.films[0]?.settlement?.clockTime ?? current?.films[0]?.settlement?.blockTime);
  const films = current?.films.filter(film => detail || !filter ||
    (film.origin === undefined ? film.metadata?.disclosure.mode : origins[film.origin]) === filter) ?? [];
  const networkName = current?.dep.chainId === 11155111 ? "Sepolia" : current?.dep.chainId === 31337 ? "Hardhat" : "Ethereum";
  return <>
    <header><a className="brand" href="/">GreenLit</a>
      <nav aria-label="Навигация"><a aria-current={!detail && !personal ? "page" : undefined} href="/">Кампании</a>
        <a aria-current={personal ? "page" : undefined} href="?view=support">Моя поддержка</a></nav>
      {wallet.address ? <span className="account" title={wallet.address}><WalletAddress address={wallet.address}/></span> :
        <button onClick={wallet.connect} disabled={wallet.connecting}>{wallet.connecting ? "Подключение…" : "Подключить MetaMask"}</button>}
    </header>
    <main>
      {wallet.error && <p role="alert">{wallet.error}</p>}
      {wrongNetwork && <p role="alert">Выберите в MetaMask сеть {networkName} с chain ID {current!.dep.chainId}. Сейчас выбрана сеть {wallet.chainId}.</p>}
      {detail && <a href="/">← Все кампании</a>}
      <section className="title-row"><h1>{preview ? "Черновик" : detail ? "Кампания" : personal ? "Моя поддержка" : "Кампании"}</h1>
        <button className="secondary" onClick={() => refresh(v => v + 1)}>Обновить</button></section>
      {current && <p className="meta network">{networkName} · сеть {current.dep.chainId} · контракт <WalletAddress address={current.dep.address}/></p>}
      {legacy && <p role="alert">Для создания кампании с залогом разверните локальный контракт этапа 5.</p>}
      {!detail && !personal && <CreateCampaign key={draftVersion} disabled={disabled || !!legacy} onCreate={create} onSave={save}/>}
      {preview && <article className="card-body">
        <small>{categories[preview.category]} · {preview.disclosure.mode}</small><h2>{preview.title}</h2><p>{preview.useOfFunds}</p>
        <img className="cover" alt="Обложка проекта" src={preview.coverUrl}/>
        <ol>{preview.milestones.map((name,i) => <li key={i}>{name}</li>)}</ol>
        <p>Работа команды · {preview.disclosure.humanWork}<br/>Инструменты ИИ · {preview.disclosure.aiTools}</p>
        <p>Автор <WalletAddress address={preview.author}/></p>
        <p>Say YES · {current?.draftCount} · Вкладчиков · 0</p>
        <div className="actions"><button disabled={disabled} onClick={() => sayYes(draftHash!)}>Say YES без газа</button>
        <CopyButton label="Ссылка на черновик" value={new URL("?draft=" + draftHash, location.href).href}/></div>
        {preview.author.toLowerCase() === activeAddress.toLowerCase() &&
          <CreateCampaign saved={preview} funding={funding} disabled={disabled || !!legacy} onCreate={create}/>}
      </article>}
      {status && <p role="status" className="status">{status} {createdId && <a href={"?campaign=" + createdId}>Открыть кампанию</a>}</p>}
      {transactions.length > 0 && <section className="tx" aria-label="Транзакции">
        <small>Последняя отправленная транзакция</small><TransactionLink tx={transactions[0]}/>
        {transactions.length > 1 && <details><summary>Предыдущие транзакции · {transactions.length - 1}</summary>
          {transactions.slice(1).map(tx => <TransactionLink key={tx.hash} tx={tx}/>)}</details>}
      </section>}
      {!detail && !personal && <section className="filters" aria-label="Фильтр происхождения"><div>
        {["", ...origins].map(value => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value || "Все проекты"}</button>)}</div>
        <small>Human-Made показывает только проекты без заявленного использования ИИ. Оба типа с ИИ скрыты при этом фильтре.</small></section>}
      {loadError ? <p role="alert">{loadError}</p> : !current ? <p>Загружаем кампании…</p> :
        personal && !activeAddress ? <p className="empty">Подключите кошелёк в сети {networkName}, чтобы увидеть свои вклады и приглашения.</p> :
        films.length ? detail ? films.map(film =>
          <CampaignCard key={film.id + activeAddress} film={film} address={activeAddress} disabled={disabled} passAddress={current.dep.supporterPass?.address}
            referrer={referrer} onYes={sayYes} onSupport={support} onSettle={settle}/>) :
          <section className="feed" aria-label="Лента кампаний">{films.map(film => <CampaignTile key={film.id} film={film} now={now} personal={personal}/>)}</section> :
          !preview && <p className="empty">{personal ? "У этого кошелька пока нет вкладов и приглашённых участников." : filter ? "Нет проектов с выбранной меткой." : "Пока нет опубликованных кампаний."}</p>}
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);

import {Notifications} from "./components/Notifications";
import {deploymentKey} from "./lib/api";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Contract, getAddress, isAddress, isError, keccak256, Interface, ZeroAddress, type ContractTransactionResponse } from "ethers";
import { CampaignCard } from "./components/CampaignCard";
import { AccountDashboard } from "./components/AccountDashboard";
import { AuthorMedia, CampaignTile, Cover, CopyButton, WalletAddress } from "./components/CampaignTile";
import { CreateCampaign, type Draft, type FundingFields } from "./components/CreateCampaign";
import { api, ApiError, readDraft, verifyCampaign, type Campaign, type Dashboard, type Deployment, type Metadata } from "./lib/api";
import { message, useWallet } from "./lib/wallet";
import { categories, milestoneShares, origins, stakeFor, wei } from "./lib/funding";
import { useCampaignTime, type SettlementAction } from "./components/SettlementPanel";
import "./styles.css";

const query = new URLSearchParams(location.search);
const draftHash = query.get("draft")?.toLowerCase();
const campaignId = query.get("campaign");
const detail = !!(campaignId || draftHash);
const personal = !detail && query.get("view") === "support";
const creating = !detail && !personal && (query.get("view") === "create" || location.hash === "#create");
const catalog = !detail && !personal && !creating;
const referrer = query.get("ref");
const signalTypes = { Signal: [
  { name: "action", type: "string" }, { name: "draftHash", type: "bytes32" }, { name: "supporter", type: "address" },
] };
type Feed = { key: string; dep: Deployment; films: Campaign[]; dashboard?: Dashboard; draft?: Metadata; draftCount?: number };

async function saveMetadata(draft: Draft, author: string) {
  const { metadataHash } = await api<{ metadataHash: string }>("metadata", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      draftId: draft.draftId, title: draft.title, author, category: draft.category, coverUrl: draft.coverUrl,
      trailerUrl: draft.trailerUrl, reelUrl: draft.reelUrl, useOfFunds: draft.useOfFunds, milestones: draft.milestones,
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
  const [statusOwner, setStatusOwner] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [createdId, setCreatedId] = useState("");
  const [transactions, setTransactions] = useState<{hash: string; chainId: number; from?: string; contract: string; campaign?: string; deploymentBlockHash: string}[]>(() => {
    try {
      const history = JSON.parse(sessionStorage.getItem("transactions") ?? "[]");
      return Array.isArray(history) ? history.filter(tx => tx && /^0x[0-9a-f]{64}$/i.test(tx.hash) && Number.isInteger(tx.chainId) && tx.contract && tx.deploymentBlockHash) : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { sessionStorage.setItem("transactions", JSON.stringify(transactions)); } catch { /* Available in this page. */ }
  }, [transactions]);
  const locked = useRef(false);
  const key = [wallet.address, wallet.chainId, wallet.signedIn, revision].join("/");
  const current = feed?.key === key ? feed : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoadError("");
    let loading = false;
    async function load() {
      const verify = (rows: Campaign[]) => Promise.all(rows.map(row => verifyCampaign(row, signal)));
      if (personal && wallet.signedIn) {
        const data = await api<Dashboard>("me/dashboard", {signal, headers: {"X-GreenLit-Account": wallet.address}});
        const [projects, supported, invitations] = await Promise.all([verify(data.projects), verify(data.supported), verify(data.invitations)]);
        if (!signal.aborted) setFeed({key, dep: data.deployment, films: [], dashboard: {...data, projects, supported, invitations}});
        return;
      }
      const context = new URLSearchParams(location.search).get("deployment");
      const query = context ? "?deployment=" + encodeURIComponent(context) : "";
      const dep = await api<Deployment>((creating ? "creation-deployment" : "deployment") + query, { signal });
      const authenticated = wallet.signedIn && wallet.chainId === dep.chainId;
      const options = {signal, headers: authenticated ? {"X-GreenLit-Account": wallet.address} : undefined};
      const detailPath = (authenticated ? "me/" : "") + "campaigns/";
      let films = campaignId
        ? [await api<Campaign>(detailPath + encodeURIComponent(campaignId) + query, options)]
        : personal || creating ? [] : await api<Campaign[]>("campaigns", options);
      let draft: Metadata | undefined, draftCount: number | undefined;
      if (draftHash) {
        const published = films.find(film => film.metadataHash === draftHash && film.metadata);
        if (published) {
          films = [await api<Campaign>(detailPath + published.id + query, options)];
        } else {
          films = [];
          draft = await readDraft(draftHash, signal);
          draftCount = (await api<{count: number}>("signals/" + draftHash, { signal })).count;
        }
      }
      films = await verify(films);
      if (!signal.aborted) setFeed({ key, dep, films, draft, draftCount });
    }
    async function update() {
      if (loading || signal.aborted || locked.current) return;
      loading = true;
      try { await load(); if (!signal.aborted) setLoadError(""); }
      catch (e) { if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) wallet.forgetSession();
        else setLoadError(message(e));
      } finally { loading = false; }
    }
    void update();
    const timer = window.setInterval(() => { if (!document.hidden) void update(); }, 10000);
    const visible = () => { if (!document.hidden) void update(); };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => { controller.abort(); clearInterval(timer); window.removeEventListener("focus", visible); document.removeEventListener("visibilitychange", visible); };
  }, [key, wallet.address, wallet.chainId, wallet.signedIn, wallet.forgetSession]);

  const wrongNetwork = !personal && current && wallet.chainId !== 0 && wallet.chainId !== current.dep.chainId;
  const disabledReason = busy ? "Ожидается транзакция или ответ кошелька. Повторное действие временно недоступно." :
    loadError ? "Данные не обновились: " + loadError + " Действия отключены до успешного обновления." :
    !current ? "Данные загружаются." : wrongNetwork ? `Выберите в кошельке сеть ${current.dep.chainId}.` :
    !wallet.signedIn ? "Для действий войдите с нужным аккаунтом кошелька в сети проекта." : "";
  const disabled = !!disabledReason;
  const identity = [wallet.address, wallet.chainId, current?.dep.address, current?.dep.blockHash].join("/");

  async function perform(action: (dep: Deployment) => Promise<void>, initial: string) {
    if (locked.current || disabled || !current) return;
    locked.current = true;
    setBusy(true);
    setStatus(initial);
    setStatusOwner(identity);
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

  function transact(send: (dep: Deployment) => Promise<{ tx: ContractTransactionResponse; contract: Contract }>, campaign?: string) {
    return perform(async dep => {
      const { tx, contract } = await send(dep);
      const submitted = {hash: tx.hash, chainId: dep.chainId, from: tx.from, contract: dep.address, campaign, deploymentBlockHash: dep.blockHash};
      setTransactions(history => [submitted, ...history]);
      setStatus("Отправлено. Ждём подтверждения…");
      try {
        const receipt = await tx.wait().catch(e => {
          if (isError(e, "TRANSACTION_REPLACED") && !e.cancelled && e.receipt?.status === 1) {
            setTransactions(history => [{...submitted, hash: e.replacement.hash}, ...history.filter(item => item.hash !== tx.hash)]);
            return e.receipt;
          }
          throw e;
        });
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
      location.assign("?draft=" + hash + (current ? "&deployment=" + encodeURIComponent(deploymentKey(current.dep)) : ""));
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
    }, id);
  }

  function settle(id: string, action: SettlementAction) {
    void transact(async dep => {
      const hash = action.name === "submitProof" ? keccak256(new Uint8Array(await action.file.arrayBuffer())) : undefined;
      const contract = await wallet.signedContract(dep);
      switch (action.name) {
        case "submitProof": {
          return { contract, tx: await contract.submitProof(id, action.milestone, action.uri, hash) };
        }
        case "dispute":
          return { contract, tx: await contract.dispute(id, action.milestone, action.reason) };
        case "releaseMilestone":
          return { contract, tx: await contract.releaseMilestone(id, action.milestone) };
        default:
          return { contract, tx: await contract[action.name](id) };
      }
    }, id);
  }

  const legacy = current && !new Interface(current.dep.abi).hasFunction("getSettlement");
  const preview = current?.draft;
  const activeAddress = wallet.signedIn && !wrongNetwork ? wallet.address : "";
  const history = transactions.filter(tx => activeAddress && tx.from?.toLowerCase() === activeAddress.toLowerCase() &&
    tx.chainId === current?.dep.chainId && tx.contract.toLowerCase() === current.dep.address.toLowerCase() &&
    tx.deploymentBlockHash === current.dep.blockHash && (!detail || tx.campaign === campaignId));
  const now = useCampaignTime(current?.films[0]?.settlement?.clockTime ?? current?.films[0]?.settlement?.blockTime);
  const films = current?.films.filter(film => detail || !filter ||
    (film.origin === undefined ? film.metadata?.disclosure.mode : origins[film.origin]) === filter) ?? [];
  const networkName = current?.dep.chainId === 11155111 ? "Sepolia" : current?.dep.chainId === 31337 ? "Hardhat" : "Ethereum";
  const title = personal ? "Личный кабинет" : creating ? "Создать проект" : detail
    ? preview?.title ?? films[0]?.metadata?.title ?? (draftHash ? "Черновик" : "Кампания") : "Кампании";
  useEffect(() => { document.title = title + " · GreenLit"; }, [title]);
  const activity = status && statusOwner === identity && <p role="status" className="status">{status} {createdId && <a href={"?campaign=" + createdId + "&deployment=" + encodeURIComponent(deploymentKey(current!.dep))}>Открыть кампанию</a>}</p>;
  return <>
    <a className="skip" href="#content">Перейти к содержимому</a>
    <header><div className="masthead">
      <a className="brand" href="/">GreenLit</a>
      <nav aria-label="Навигация">
        <a aria-current={catalog ? "page" : undefined} href="/">Кампании</a>
        <a aria-current={creating ? "page" : undefined} href="?view=create">Создать проект</a>
        <a aria-current={personal ? "page" : undefined} href="?view=support">Кабинет</a>
      </nav>
      <Notifications key={[wallet.address,wallet.chainId,wallet.signedIn].join("/")} signedIn={wallet.signedIn} address={wallet.address} chainId={wallet.chainId} revision={revision} onLogin={wallet.connect}/>
      {wallet.address && <span className="account"><WalletAddress address={wallet.address}/></span>}
      <button className="login" onClick={wallet.signedIn ? wallet.logout : wallet.connect} disabled={wallet.connecting}>
        {wallet.connecting ? "Подождите…" : wallet.signedIn ? "Выйти" : "Войти"}
      </button>
    </div></header>
    <main id="content" tabIndex={-1}>
      {wallet.connecting && !wallet.signedIn && <p role="status">Для входа подтвердите бесплатную подпись в кошельке.</p>}
      {wallet.error && <p role="alert">{wallet.error}</p>}
      {wrongNetwork && <p role="alert">Выберите в MetaMask сеть {networkName} с chain ID {current!.dep.chainId}. Сейчас выбрана сеть {wallet.chainId}.</p>}
      <div className="title-row">
        {detail ? <a href="/">← Все кампании</a> : <h1>{title}</h1>}
        <button className="refresh secondary" onClick={() => refresh(v => v + 1)}>Обновить</button>
      </div>
      {legacy && <p role="alert">ABI текущего деплоя не поддерживает settlement. Выплаты недоступны: проверьте версию контракта и манифест. Существующие кампании требуют совместимого интерфейса.</p>}
      {!creating && activity}
      {catalog && <section className="filters" aria-label="Фильтр происхождения">
        {["", ...origins].map(value => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value || "Все проекты"}</button>)}
      </section>}
      {loadError ? <p role="alert">{loadError}</p> : !current && <p className="empty" role="status">Загружаем данные…</p>}
      {creating && <>
        {!wallet.signedIn && <p className="meta">Для сохранения черновика и публикации войдите через кошелёк.</p>}
        <CreateCampaign key={draftVersion} disabled={disabled || !!legacy} onCreate={create} onSave={save}/>
        {activity}
      </>}
      {catalog && current && (films.length ?
        <section className="catalog" aria-label="Лента кампаний">
          <CampaignTile key={(films[0].deployment ? deploymentKey(films[0].deployment) : "") + films[0].id} film={films[0]} now={now} featured/>
          {films.length > 1 && <div className="feed">{films.slice(1).map(film => <CampaignTile key={(film.deployment ? deploymentKey(film.deployment) : "") + film.id} film={film} now={now}/>)}</div>}
        </section> : <div className="empty empty-catalog">
          <h2>{filter ? "Нет проектов с выбранной меткой" : "Пока нет опубликованных кампаний"}</h2>
          {filter ? <button className="secondary" onClick={() => setFilter("")}>Сбросить фильтр</button> :
            <a className="button-link" href="?view=create">Создать проект</a>}
        </div>)}
      {detail && films.map(film => <CampaignCard key={film.id + activeAddress} film={film} address={activeAddress}
        disabled={disabled} passAddress={current?.dep.supporterPass?.address} referrer={referrer}
        disabledReason={disabledReason} chainId={current?.dep.chainId}
        onLogin={wallet.signedIn ? undefined : wallet.connect} onYes={sayYes} onSupport={support} onSettle={settle}/>)}
      {preview && <article className="draft">
        <div className="project-hero"><Cover src={preview.coverUrl}/>
          <div className="project-terms"><div className="eyeline"><small>Черновик · {categories[preview.category]}</small>
            <span className="tag">{preview.disclosure.mode}</span></div>
            <h1>{preview.title}</h1><p>Автор <WalletAddress address={preview.author}/></p>
            <p>Say YES · {current?.draftCount} · Вкладчиков · 0</p>
            <div className="actions"><button disabled={disabled} onClick={() => sayYes(draftHash!)}>Say YES без газа</button>
              <CopyButton label="Ссылка на черновик" value={new URL("?draft=" + draftHash, location.href).href}/></div>
          </div></div>
        <section className="draft-body"><h2>На что пойдут средства</h2><p>{preview.useOfFunds}</p>
          <AuthorMedia {...preview}/>
          <h2>План проекта</h2><ol>{preview.milestones.map((name,i) => <li key={i}>{name}</li>)}</ol>
          <h2>Декларация автора</h2><p>Работа команды · {preview.disclosure.humanWork}<br/>Инструменты ИИ · {preview.disclosure.aiTools}</p>
          {preview.author.toLowerCase() === activeAddress.toLowerCase() &&
            <CreateCampaign saved={preview} funding={funding} disabled={disabled || !!legacy} onCreate={create}/>}
        </section>
      </article>}
      {personal && current && (activeAddress && current.dashboard ? <AccountDashboard data={current.dashboard}/> :
        <div className="empty"><p>Войдите с помощью кошелька в сети {networkName}, чтобы увидеть свои проекты, вклады и приглашения.</p>
          <button onClick={wallet.connect} disabled={wallet.connecting}>Войти в кабинет</button></div>)}
      {history.length > 0 && <section className="tx" aria-label="Транзакции">
        <small>Последняя отправленная транзакция</small><TransactionLink tx={history[0]}/>
        {history.length > 1 && <details><summary>Предыдущие транзакции · {history.length - 1}</summary>
          {history.slice(1).map(tx => <TransactionLink key={tx.hash} tx={tx}/>)}</details>}
      </section>}
      {current && <footer className="network">{networkName} · сеть {current.dep.chainId} · контракт <WalletAddress address={current.dep.address}/></footer>}
    </main>
  </>;
}

createRoot(document.getElementById("root")!).render(<App />);

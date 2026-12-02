import { formatEther, ZeroAddress } from "ethers";
import { useState } from "react";
import { Proof, SettlementPanel, useCampaignTime, type SettlementAction } from "./SettlementPanel";
import { Cover, CopyButton, Progress, WalletAddress } from "./CampaignTile";
import { categories, origins, timeLeft } from "../lib/funding";
import type { Campaign } from "../lib/api";

export function CampaignCard({ film, address, disabled, referrer, passAddress, onYes, onSupport, onSettle }: {
  onSettle: (id: string, action: SettlementAction) => void;
  film: Campaign; address: string; disabled: boolean; referrer: string | null; passAddress?: string;
  onYes: (hash: string) => void; onSupport: (id: string, eth: string, ref?: string) => void;
}) {
  const [amount, setAmount] = useState("");
  const own = film.author.toLowerCase() === address.toLowerCase();
  const now = useCampaignTime(film.settlement?.clockTime ?? film.settlement?.blockTime);
  const closed = Number(film.deadline) <= now || !!film.settlement?.status;
  const p = film.supporter, m = film.metadata;
  const invitedBy = p?.number === "0" && referrer ? referrer : undefined;
  const canClaim = p && p.number !== "0" && p.tokenId === "0" && [1, 4].includes(film.settlement?.status ?? -1);
  const url = new URL("?campaign=" + film.id, location.href);
  if (address && !closed) url.searchParams.set("ref", address);
  return <article className="detail">
    <Cover film={film}/>
    <div className="card-body">
      <div className="eyeline"><small>{categories[m?.category ?? ""] ?? "Кампания"} № {film.id}</small>
        <span className="tag">{film.origin === undefined ? m?.disclosure.mode : origins[film.origin]}</span></div>
      <h2>{m?.title ?? "Описание недоступно"}</h2>
      {m ? <p>{m.useOfFunds}</p> : <p role="alert">{film.metadataError ?? "Описание этого проекта отсутствует или принадлежит другому автору."}</p>}
      <Progress film={film}/>
      <p>До {new Date(Number(film.deadline) * 1000).toLocaleString("ru-RU")} · {timeLeft(Number(film.deadline) - now)}</p>
      {own ? <p>Вы автор кампании.</p> : !closed && <form className="support" onSubmit={e => {
        e.preventDefault(); onSupport(film.id, amount, invitedBy);
      }}>
        {invitedBy && <span className="meta">По приглашению <WalletAddress address={invitedBy}/></span>}
        <label>Взнос, ETH<input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" placeholder="0,03" required disabled={disabled} /></label>
        <button disabled={disabled}>Поддержать</button>
      </form>}
      {film.settlement && <SettlementPanel film={film} state={film.settlement} now={now} own={own}
        disabled={disabled} onAction={action => onSettle(film.id, action)} />}
      <dl>
        <div><dt>Собрано за всё время</dt><dd>{formatEther(film.raisedWei)} ETH</dd></div>
        {film.remainingWei !== undefined && <div><dt>Доступный остаток</dt><dd>{formatEther(film.remainingWei)} ETH</dd></div>}
        {film.releasedWei !== undefined && <div><dt>Начислено автору за всё время</dt><dd>{formatEther(film.releasedWei)} ETH</dd></div>}
        {film.yesCount !== undefined && m && <div><dt>Say YES</dt><dd>{film.yesCount}</dd></div>}
        {p && <div><dt>Вкладчиков</dt><dd>{p.backers}</dd></div>}
      </dl>
      <div className="actions">{m && <button className="secondary" disabled={disabled} onClick={() => onYes(film.metadataHash)}>Say YES без газа</button>}
        <CopyButton key={url.href} label="Поделиться" value={url.href}/></div>
      {p && film.contributionWei !== undefined && <section aria-label="Моя поддержка" className="settlement">
        <h3>Моя поддержка</h3><p>Мой вклад · {formatEther(film.contributionWei)} ETH</p>
        {p.number !== "0" && <p>Участник № {p.number} · {["", "Bronze", "Silver", "Gold"][p.tier]}</p>}
        {p.referrer !== ZeroAddress && <p>Вас пригласил {p.referrerNumber && p.referrerNumber !== "0" && "участник № " + p.referrerNumber + " · "}<WalletAddress address={p.referrer}/></p>}
        <p>Приглашений · {p.invitations}{p.invitations !== "0" && " · Ambassador"}</p>
        {!closed && <a href={url.href}>Моя ссылка приглашения</a>}
        {canClaim && <button disabled={disabled} onClick={() => onSettle(film.id, { name: "claimPass" })}>Получить NFT</button>}
        {p.tokenId !== "0" && <p>Founding Supporter #{p.number} · NFT № {p.tokenId}{passAddress && <> · <WalletAddress address={passAddress}/></>}</p>}
      </section>}
      <section className="settlement"><h3>План проекта</h3>
        {film.milestones ? <ol>{film.milestones.map((stage,i) => <li key={i}>{m?.milestones[i] ?? "Этап " + (i+1)} · {stage.share / 100}%
          {stage.uri && stage.fileHash && <Proof uri={stage.uri} hash={stage.fileHash}/>}</li>)}</ol> :
          <ol>{m?.milestones.map((name,i) => <li key={i}>{name}</li>)}</ol>}
        {film.silverWei && film.goldWei && <p>Silver от {formatEther(film.silverWei)} ETH · Gold от {formatEther(film.goldWei)} ETH</p>}
        <p>Автор <WalletAddress address={film.author}/></p>
        {m && <><h3>Декларация автора · {m.disclosure.mode}</h3><p>Работа команды · {m.disclosure.humanWork}<br/>Инструменты ИИ · {m.disclosure.aiTools}</p>
          <p className="verified">Описание совпадает с записью в контракте</p>
          <small>Keccak-256 · <code>{film.metadataHash}</code></small></>}
      </section>
    </div>
  </article>;
}

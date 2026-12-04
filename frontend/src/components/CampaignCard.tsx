import { formatEther, ZeroAddress } from "ethers";
import { useState } from "react";
import { Proof, SettlementPanel, useCampaignTime, type SettlementAction } from "./SettlementPanel";
import { AuthorMedia, CampaignMeta, Cover, CopyButton, Deadline, Progress, WalletAddress } from "./CampaignTile";
import { canClaimPass, timeLeft } from "../lib/funding";
import type { Campaign } from "../lib/api";

export function CampaignCard({ film, address, disabled, referrer, passAddress, onYes, onSupport, onSettle, onLogin }: {
  onSettle: (id: string, action: SettlementAction) => void;
  film: Campaign; address: string; disabled: boolean; referrer: string | null; passAddress?: string;
  onYes: (hash: string) => void; onSupport: (id: string, eth: string, ref?: string) => void;
  onLogin?: () => void;
}) {
  const [amount, setAmount] = useState("");
  const own = film.author.toLowerCase() === address.toLowerCase();
  const now = useCampaignTime(film.settlement?.clockTime ?? film.settlement?.blockTime);
  const end = Number(film.deadline);
  const closed = end <= now || !!film.settlement?.status;
  const p = film.supporter, m = film.metadata;
  const invitedBy = p?.number === "0" && referrer ? referrer : undefined;
  const url = new URL("?campaign=" + film.id, location.href);
  if (address && !closed) url.searchParams.set("ref", address);
  return <article className="detail">
    <div className="project-hero">
      <Cover src={m?.coverUrl}/>
      <div className="project-terms">
        <CampaignMeta film={film}/>
        <h1>{m?.title ?? "Кампания № " + film.id}</h1>
        {!m && <p role="alert">{film.metadataError ?? "Описание этого проекта отсутствует или принадлежит другому автору."}</p>}
        <Progress film={film}/>
        <p className="deadline">{closed ? "Срок сбора" : "До конца сбора · " + timeLeft(end - now)}<br/>
          <Deadline seconds={film.deadline} withTime/></p>
        {!closed && (own ? <p>Вы автор кампании.</p> : onLogin ?
          <button onClick={onLogin}>Войти, чтобы поддержать</button> : <form className="support" onSubmit={e => {
            e.preventDefault(); onSupport(film.id, amount, invitedBy);
          }}>
            {invitedBy && <span className="wide meta">По приглашению <WalletAddress address={invitedBy}/></span>}
            <label>Взнос, ETH<input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" placeholder="0,03" required disabled={disabled}/></label>
            <button disabled={disabled}>Поддержать</button>
          </form>)}
        {closed && film.settlement && <SettlementPanel film={film} state={film.settlement} now={now} own={own}
          disabled={disabled} onAction={action => onSettle(film.id, action)}/>}
        {closed && onLogin && <button onClick={onLogin}>Войти для действий с кампанией</button>}
        {canClaimPass(film) && <button disabled={disabled} onClick={() => onSettle(film.id, {name: "claimPass"})}>Получить NFT</button>}
        <div className="actions share"><CopyButton key={url.href} label="Поделиться" value={url.href}/>
          {m && <button className="text-button" disabled={disabled} onClick={() => onYes(film.metadataHash)}>Say YES без газа</button>}</div>
      </div>
    </div>
    <div className="project-body">
      <div>
        {m && <section><h2>На что пойдут средства</h2><p>{m.useOfFunds}</p></section>}
        {m && (m.trailerUrl || m.reelUrl) && <section><h2>Материалы автора</h2><AuthorMedia {...m}/></section>}
        <section><h2>План проекта</h2>
          {film.milestones ? <ol className="milestones">{film.milestones.map((stage,i) => <li key={i}>
            <div>{m?.milestones[i] ?? "Этап " + (i+1)} <b>{stage.share / 100}%</b></div>
            {stage.uri && stage.fileHash && <Proof uri={stage.uri} hash={stage.fileHash}/>}</li>)}</ol> :
            <ol>{m?.milestones.map((name,i) => <li key={i}>{name}</li>)}</ol>}
        </section>
        {m && <section><h2>Декларация автора · {m.disclosure.mode}</h2>
          <dl><div><dt>Работа команды</dt><dd>{m.disclosure.humanWork}</dd></div>
            <div><dt>Инструменты ИИ</dt><dd>{m.disclosure.aiTools}</dd></div></dl>
          <p className="verified">Описание совпадает с записью в контракте</p>
          <small>Keccak-256 · <code>{film.metadataHash}</code></small></section>}
      </div>
      <div>
        <section><h2>Финансы кампании</h2>
          <dl><div><dt>Собрано за всё время</dt><dd>{formatEther(film.raisedWei)} ETH</dd></div>
            {film.remainingWei !== undefined && <div><dt>Доступный остаток</dt><dd>{formatEther(film.remainingWei)} ETH</dd></div>}
            {film.releasedWei !== undefined && <div><dt>Начислено автору за всё время</dt><dd>{formatEther(film.releasedWei)} ETH</dd></div>}
            {film.yesCount !== undefined && m && <div><dt>Say YES</dt><dd>{film.yesCount}</dd></div>}
            {p && <div><dt>Вкладчиков</dt><dd>{p.backers}</dd></div>}
            <div><dt>Автор</dt><dd><WalletAddress address={film.author}/></dd></div>
          </dl>
          {film.silverWei && film.goldWei && <p>Silver от {formatEther(film.silverWei)} ETH · Gold от {formatEther(film.goldWei)} ETH</p>}
        </section>
        {p && film.contributionWei !== undefined && <section aria-label="Моя поддержка">
          <h2>Моя поддержка</h2><p>Мой вклад · {formatEther(film.contributionWei)} ETH</p>
          {p.number !== "0" && <p>Участник № {p.number} · {["", "Bronze", "Silver", "Gold"][p.tier]}</p>}
          {p.referrer !== ZeroAddress && <p>Вас пригласил {p.referrerNumber && p.referrerNumber !== "0" && "участник № " + p.referrerNumber + " · "}<WalletAddress address={p.referrer}/></p>}
          <p>Приглашений · {p.invitations}{p.invitations !== "0" && " · Ambassador"}</p>
          {!closed && <a href={url.href}>Моя ссылка приглашения</a>}
          {p.tokenId !== "0" && <p>Founding Supporter #{p.number} · NFT № {p.tokenId}{passAddress && <> · <WalletAddress address={passAddress}/></>}</p>}
        </section>}
      </div>
    </div>
  </article>;
}

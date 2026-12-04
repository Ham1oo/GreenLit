import { formatEther, ZeroAddress } from "ethers";
import { useState } from "react";
import { Finances, History, Milestones, SettlementPanel, SettlementRules, useCampaignTime, type SettlementAction } from "./SettlementPanel";
import { AuthorMedia, CampaignMeta, Cover, CopyButton, Deadline, Progress, WalletAddress } from "./CampaignTile";
import { canClaimPass, timeLeft } from "../lib/funding";
import {campaignURL} from "../lib/api";
import type { Campaign } from "../lib/api";

export function CampaignCard({ film, address, disabled, referrer, passAddress, onYes, onSupport, onSettle, onLogin, disabledReason, chainId }: {
  onSettle: (id: string, action: SettlementAction) => void;
  film: Campaign; address: string; disabled: boolean; referrer: string | null; passAddress?: string;
  onYes: (hash: string) => void; onSupport: (id: string, eth: string, ref?: string) => void;
  onLogin?: () => void; disabledReason: string; chainId?: number;
}) {
  const [amount, setAmount] = useState("");
  const own = film.author.toLowerCase() === address.toLowerCase();
  const now = useCampaignTime(film.settlement?.clockTime ?? film.settlement?.blockTime);
  const end = Number(film.deadline);
  const closed = end <= now || !!film.settlement?.status;
  const p = film.supporter, m = film.metadata;
  const invitedBy = p?.number === "0" && referrer ? referrer : undefined;
  const url = new URL(campaignURL(film), location.href);
  if (address && !closed) url.searchParams.set("ref", address);
  return <article className="detail">
    <div className="project-hero">
      <Cover src={m?.coverUrl}/>
      <div className="project-terms">
        <CampaignMeta film={film}/>
        <h1>{m?.title ?? "Кампания № " + film.id}</h1>
        {!m && <p role="alert">{film.metadataError ?? "Описание этого проекта отсутствует или принадлежит другому автору."}</p>}
        <Progress film={film}/>
        <p className="deadline">{closed ? "Плановый срок сбора" : "До конца сбора · " + timeLeft(end - now)}<br/>
          <Deadline seconds={film.deadline} withTime/></p>
        {!closed && (own ? <p>Вы автор кампании.</p> : onLogin ?
          <button onClick={onLogin}>Войти, чтобы поддержать</button> : <form className="support" onSubmit={e => {
            e.preventDefault(); onSupport(film.id, amount, invitedBy);
          }}>
            {invitedBy && <span className="wide meta">По приглашению <WalletAddress address={invitedBy}/></span>}
            <label>Взнос, ETH<input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" placeholder="0,03" required disabled={disabled}/></label>
            <button disabled={disabled}>Поддержать</button>
          </form>)}
        {closed && onLogin && <button onClick={onLogin}>Войти для действий с кампанией</button>}
        <div className="actions"><a className="button-link" href="#settlement">Выплаты и возвраты</a><a href="#milestones">Этапы и подтверждения</a></div>
        {canClaimPass(film) && <button disabled={disabled} onClick={() => onSettle(film.id, {name: "claimPass"})}>Получить NFT</button>}
        <div className="actions share"><CopyButton key={url.href} label="Поделиться" value={url.href}/>
          {m && <button className="text-button" disabled={disabled} onClick={() => onYes(film.metadataHash)}>Say YES без газа</button>}</div>
      </div>
    </div>
    <div className="project-body">
      <div>
        {m && <section><h2>На что пойдут средства</h2><p>{m.useOfFunds}</p></section>}
        {m && (m.trailerUrl || m.reelUrl) && <section><h2>Материалы автора</h2><AuthorMedia {...m}/></section>}
        <SettlementPanel film={film} now={now} own={own} address={address} disabledReason={disabledReason}
          onAction={action => onSettle(film.id, action)}/>
        <Milestones film={film} now={now}/>
        <SettlementRules/>
        <History film={film} chainId={chainId}/>
        {m && <section><h2>Декларация автора · {m.disclosure.mode}</h2>
          <dl><div><dt>Работа команды</dt><dd>{m.disclosure.humanWork}</dd></div>
            <div><dt>Инструменты ИИ</dt><dd>{m.disclosure.aiTools}</dd></div></dl>
          <p className="verified">Описание совпадает с записью в контракте</p>
          <small>Keccak-256 · <code>{film.metadataHash}</code></small></section>}
      </div>
      <div>
        <Finances film={film}/>
        <section><h3>Участники и автор</h3><p>Автор <WalletAddress address={film.author}/></p>
          {p && <p>Вкладчиков · {p.backers}</p>}
          {film.yesCount !== undefined && m && <p>Say YES · {film.yesCount}</p>}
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

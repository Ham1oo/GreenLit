import { formatEther } from "ethers";
import { useState } from "react";
import type { Campaign } from "../lib/api";
import { categories, origins, timeLeft } from "../lib/funding";
import { statuses } from "./SettlementPanel";

export function CopyButton({value, label}: {value: string; label: string}) {
  const [result, setResult] = useState("");
  return <span className="copy"><button type="button" title={value} className="text-button" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setResult("Скопировано"); }
    catch { setResult(value); }
  }}>{label}</button>{result && <small aria-live="polite">{result}</small>}</span>;
}

export function WalletAddress({address}: {address: string}) {
  return <CopyButton key={address} value={address} label={address.slice(0, 6) + "…" + address.slice(-4)}/>;
}

export function Cover({film}: {film: Campaign}) {
  const src = film.metadata?.coverUrl;
  const [failed, setFailed] = useState("");
  return src && src !== failed
    ? <img className="cover" alt="" src={src} referrerPolicy="no-referrer" onError={() => setFailed(src)}/>
    : <div className="cover placeholder"><span>Обложка недоступна</span></div>;
}

export function Progress({film}: {film: Campaign}) {
  const percent = BigInt(film.raisedWei) * 100n / BigInt(film.goalWei);
  return <div className="progress"><div><b>{formatEther(film.raisedWei)} ETH</b> из {formatEther(film.goalWei)} ETH</div>
    <progress value={Number(percent > 100n ? 100n : percent)} max={100} aria-label="Доля собранных средств"/>
    <small>{percent.toString()}% цели</small></div>;
}

export function CampaignTile({film, now, personal}: {film: Campaign; now: number; personal: boolean}) {
  const origin = film.origin === undefined ? film.metadata?.disclosure.mode : origins[film.origin];
  const end = Number(film.deadline);
  return <article className="tile"><a href={'?campaign=' + film.id}>
    <Cover film={film}/><div className="card-body">
    <div className="eyeline"><small>{categories[film.metadata?.category ?? ""] ?? "Проект"} № {film.id}</small>
      {origin && <span className="tag">{origin}</span>}</div>
    <h2>{film.metadata?.title ?? "Описание недоступно"}</h2>
    {film.metadataError && <small className="integrity-error">{film.metadataError}</small>}
    <Progress film={film}/>
    <p className="tile-time">{end > now ? 'До конца сбора · ' + timeLeft(end - now) :
      film.settlement?.status ? statuses[film.settlement.status] : "Срок сбора истёк"} · {new Date(end * 1000).toLocaleDateString("ru-RU")}</p>
    {personal && film.contributionWei !== undefined && <p>Мой вклад · {formatEther(film.contributionWei)} ETH
      {film.supporter && film.supporter.number !== "0" && " · " + ["", "Bronze", "Silver", "Gold"][film.supporter.tier]}
      {film.supporter && film.supporter.tokenId !== "0" && " · NFT № " + film.supporter.tokenId}
      {film.supporter && film.supporter.invitations !== "0" && " · Ambassador"}</p>}
    </div></a></article>;
}

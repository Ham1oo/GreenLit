import {campaignURL} from "../lib/api";
import { formatEther } from "ethers";
import { useState, type ReactNode } from "react";
import type { Campaign, Metadata } from "../lib/api";
import { categories, origins, timeLeft } from "../lib/funding";
import { campaignStatus } from "./SettlementPanel";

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

export function Cover({src}: {src?: string}) {
  const [failed, setFailed] = useState("");
  return src && src !== failed
    ? <img className="cover" alt="" src={src} referrerPolicy="no-referrer" onError={() => setFailed(src)}/>
    : <div className="cover placeholder"><span>Обложка недоступна</span></div>;
}

export function AuthorMedia({trailerUrl, reelUrl}: Pick<Metadata, "trailerUrl" | "reelUrl">) {
  return <div className="actions">
    {trailerUrl && /^https?:\/\//i.test(trailerUrl) && <a href={trailerUrl} target="_blank" rel="noreferrer">Смотреть трейлер</a>}
    {reelUrl && /^https?:\/\//i.test(reelUrl) && <a href={reelUrl} target="_blank" rel="noreferrer">Смотреть шоурил</a>}
  </div>;
}

export function Deadline({seconds, withTime = false}: {seconds: string; withTime?: boolean}) {
  const date = new Date(Number(seconds) * 1000);
  if (!Number.isFinite(date.getTime())) return <span>{seconds} (Unix)</span>;
  return <time dateTime={date.toISOString()}>{withTime ? date.toLocaleString("ru-RU") : date.toLocaleDateString("ru-RU")}</time>;
}

export function Progress({film}: {film: Campaign}) {
  const percent = BigInt(film.raisedWei) * 100n / BigInt(film.goalWei);
  return <div className="progress"><div><b>{formatEther(film.raisedWei)} ETH</b> из {formatEther(film.goalWei)} ETH</div>
    <progress value={Number(percent > 100n ? 100n : percent)} max={100} aria-label="Доля собранных средств"/>
    <small>{percent.toString()}% цели</small></div>;
}

export function CampaignMeta({film}: {film: Campaign}) {
  const origin = film.origin === undefined ? film.metadata?.disclosure.mode : origins[film.origin];
  return <div className="eyeline"><small>{categories[film.metadata?.category ?? ""] ?? "Проект"} № {film.id}</small>
    {origin && <span className="tag">{origin}</span>}</div>;
}

export function CampaignTile({film, now, featured = false, children}: {
  film: Campaign; now: number; featured?: boolean; children?: ReactNode;
}) {
  const end = Number(film.deadline);
  const timing = campaignStatus(film, now) + (end > now && !film.settlement?.status ? " · " + timeLeft(end - now) : "");
  const Heading = children ? "h3" : "h2";
  return <article className={featured ? "tile featured" : "tile"}><a href={campaignURL(film) + (children ? "#settlement" : "")}>
    <Cover src={film.metadata?.coverUrl}/>
    <div className="card-body">
      <CampaignMeta film={film}/>
      <Heading>{film.metadata?.title ?? "Описание недоступно"}</Heading>
      {film.metadataError && <small className="integrity-error">{film.metadataError}</small>}
      <Progress film={film}/>
      {children ?? <>
        <p className="tile-time">{timing} · <Deadline seconds={film.deadline}/></p>
        <span className="tile-link">К этапам, выплатам и возвратам <span aria-hidden="true">↗</span></span>
      </>}
    </div></a></article>;
}

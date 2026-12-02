import { formatEther, keccak256 } from "ethers";
import { useEffect, useState, type FormEvent } from "react";
import type { Campaign, Settlement } from "../lib/api";

import { timeLeft } from "../lib/funding";

export type SettlementAction =
  | { name: "finalize" | "refund" | "withdrawStake" | "withdrawReleased" | "cancelIfStalled" | "claimPass" }
  | { name: "submitProof"; milestone: number; uri: string; file: File }
  | { name: "releaseMilestone"; milestone: number }
  | { name: "dispute"; milestone: number; reason: number };

export function useCampaignTime(blockTime = 0) {
  const [clock, setClock] = useState({ blockTime, elapsed: 0 });
  useEffect(() => {
    const start = performance.now();
    setClock({ blockTime, elapsed: 0 });
    const tick = window.setInterval(() => setClock({ blockTime, elapsed: Math.floor((performance.now() - start) / 1000) }), 1000);
    return () => clearInterval(tick);
  }, [blockTime]);
  return blockTime ? blockTime + (clock.blockTime === blockTime ? clock.elapsed : 0) : Math.floor(Date.now() / 1000);
}

export const statuses = ["Идёт сбор", "Цель достигнута", "Недобор", "Кампания отменена", "Все этапы приняты"];

export function Proof({uri, hash}: {uri: string; hash: string}) {
  const [result, setResult] = useState("");
  return <div className="proof"><p>{/^https?:\/\//i.test(uri) ? <a href={uri} target="_blank" rel="noreferrer">Открыть материал</a> : <code>{uri}</code>}
    <br/>Keccak-256 · <code>{hash}</code></p>
    <label>Сверить файл с хешем<input type="file" onChange={async e => {
      const input = e.currentTarget, file = input.files?.[0];
      setResult("");
      if (!file) return;
      try {
        const actual = keccak256(new Uint8Array(await file.arrayBuffer()));
        if (input.files?.[0] === file) setResult(actual === hash ? "Хеш файла совпадает." : "Хеш файла отличается.");
      } catch { if (input.files?.[0] === file) setResult("Не удалось прочитать файл."); }
    }}/></label><small aria-live="polite">{result}</small></div>;
}

const date = (seconds: string) => new Date(Number(seconds) * 1000).toLocaleString("ru-RU");

export function SettlementPanel({ film, state, now, own, disabled, onAction }: {
  film: Campaign; state: Settlement; now: number; own: boolean; disabled: boolean;
  onAction: (action: SettlementAction) => void;
}) {
  const { status, milestone, windowEnd, proofDue } = state;
  const stageName = film.metadata?.milestones[milestone];
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const file = fields.get("file");
    if (file instanceof File) onAction({ name: "submitProof", milestone, file, uri: String(fields.get("uri")).trim() });
  }
  return <section className="settlement">
    <h3>{own ? "Действия автора" : "Ход кампании"}</h3><strong>{statuses[status]}</strong>
    {status === 0 && now >= Number(film.deadline) && <button disabled={disabled} onClick={() => onAction({name:"finalize"})}>Завершить сбор</button>}
    {status === 1 && <p>Этап {milestone + 1}{stageName && " · " + stageName}</p>}
    {status === 1 && windowEnd === "0" && <>
      <p>Материал можно подать до {date(proofDue)}.</p>
      {now >= Number(proofDue) ?
        <button disabled={disabled} onClick={() => onAction({name:"cancelIfStalled"})}>Отменить по просрочке</button> :
        own && <form onSubmit={submit}>
          <label>Ссылка на опубликованный материал<input name="uri" type="url" required disabled={disabled} /></label>
          <label>Файл для расчёта Keccak-256<input name="file" type="file" required disabled={disabled} /></label>
          <button disabled={disabled}>Предъявить материал</button>
        </form>}
    </>}
    {!film.milestones && state.proofURI && state.fileHash && <Proof uri={state.proofURI} hash={state.fileHash}/>}
    {status === 1 && windowEnd !== "0" && <>
      <p>Срок возражений до {date(windowEnd)} · {timeLeft(Number(windowEnd) - now)}.</p>
      {now >= Number(windowEnd) ?
        <button disabled={disabled} onClick={() => onAction({name:"releaseMilestone", milestone})}>Принять этап</button> :
        BigInt(film.contributionWei ?? 0) > 0n && (state.hasDisputed ? <p>Ваше возражение учтено.</p> :
          <form onSubmit={e => {
            e.preventDefault();
            onAction({name:"dispute", milestone, reason:Number(new FormData(e.currentTarget).get("reason"))});
          }}>
            <label>Причина возражения<select name="reason" disabled={disabled}><option value="0">Материал не сдан</option>
              <option value="1">Несоответствие метки</option><option value="2">Другое</option></select></label>
            <button disabled={disabled}>Возразить</button>
          </form>)}
    </>}
    {own && BigInt(state.withdrawableWei) > 0n && <button disabled={disabled} onClick={() => onAction({name:"withdrawReleased"})}>
      Вывести начисленное · {formatEther(state.withdrawableWei)} ETH</button>}
    {own && (status === 2 || status === 4) && BigInt(state.stakeWei) > 0n && <button disabled={disabled} onClick={() => onAction({name:"withdrawStake"})}>
      Забрать залог · {formatEther(state.stakeWei)} ETH</button>}
    {state.canRefund && <button disabled={disabled} onClick={() => onAction({name:"refund"})}>
      Получить возврат · {formatEther(state.refundWei)} ETH</button>}
  </section>;
}

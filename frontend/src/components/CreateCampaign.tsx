import { useState, type FormEvent } from "react";

import { formatEther } from "ethers";
import { categories, milestoneShares, origins, stakeFor, wei, type Origin } from "../lib/funding";
import type { Metadata } from "../lib/api";
import { AuthorMedia, Cover } from "./CampaignTile";

export type Draft = {
  category: string; draftId: string; title: string; coverUrl: string; useOfFunds: string; milestones: string[]; percentages: string[]; silver: string; gold: string;
  trailerUrl?: string; reelUrl?: string;
  humanWork: string; aiTools: string; mode: Origin; goal: string; deadline: string;
};

export type FundingFields = Pick<Draft, "goal" | "deadline" | "silver" | "gold" | "percentages">;

export function CreateCampaign({ disabled, onCreate, onSave, saved, funding }: {
  disabled: boolean; onCreate: (draft: Draft) => void; onSave?: (draft: Draft) => void;
  saved?: Metadata; funding?: FundingFields;
}) {
  const [draftId] = useState(() => saved?.draftId ?? crypto.randomUUID());
  const [count, setCount] = useState(saved?.milestones.length ?? 1);
  const [mode, setMode] = useState<Origin>(saved?.disclosure.mode ?? "Human-Made");
  const [deadline,setDeadline]=useState(funding?.deadline ?? "");
  const [farConfirmed,setFarConfirmed]=useState(false);
  const [goal, setGoal] = useState(funding?.goal ?? "");
  const [preview, setPreview] = useState<Draft>();
  const [validation, setValidation] = useState("");
  let stake: bigint | undefined;
  try { stake = stakeFor(wei(goal), mode); } catch { /* An incomplete goal has no preview. */ }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const intent = submitter instanceof HTMLButtonElement ? submitter.name : "";
    const draft: Draft = {
      category: saved?.category ?? field("category"),
      draftId, title: saved?.title ?? field("title"), coverUrl: saved?.coverUrl ?? field("coverUrl"), useOfFunds: saved?.useOfFunds ?? field("useOfFunds"),
      trailerUrl: saved?.trailerUrl ?? field("trailerUrl"), reelUrl: saved?.reelUrl ?? field("reelUrl"),
      milestones: saved?.milestones ?? fields.getAll("milestone").map(v => String(v).trim()),
      percentages: fields.getAll("percentage").map(String), silver: field("silver"), gold: field("gold"),
      humanWork: saved?.disclosure.humanWork ?? field("humanWork"), aiTools: saved?.disclosure.aiTools ?? field("aiTools"),
      mode, goal, deadline: field("deadline"),
    };
    setValidation("");
    if (intent === "save") { onSave?.(draft); return; }
    try {
      wei(goal);
      milestoneShares(draft.percentages, mode);
      if (wei(draft.gold) <= wei(draft.silver)) throw new Error("Порог Gold должен быть выше Silver.");
      if (new Date(draft.deadline).getTime() <= Date.now()) throw new Error("Выберите будущий срок окончания сбора.");
      if (new Date(draft.deadline).getTime() > Date.now()+365*86400000 && !farConfirmed) throw new Error("Срок дальше одного года. Подтвердите, что выбрали его осознанно.");
      if (intent === "preview") setPreview(draft);
      else onCreate(draft);
    } catch (e) { setValidation(e instanceof Error ? e.message : "Проверьте поля формы."); }
  }
  const form = <form className="create-form" onSubmit={submit} onChange={() => { setPreview(undefined); setValidation(""); }}>
    {!saved && <fieldset><legend>О проекте</legend>
      <label>Название проекта<input name="title" required maxLength={160} /></label>
      <label>Категория<select name="category">{Object.entries(categories).map(([k,v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="wide">Ссылка на обложку<input name="coverUrl" type="url" placeholder="https://…" required /></label>
      <label className="wide">На что пойдут средства<textarea name="useOfFunds" required maxLength={4000} /></label>
      <label>Трейлер (необязательно)<input name="trailerUrl" type="url" placeholder="https://…" /></label>
      <label>Шоурил (необязательно)<input name="reelUrl" type="url" placeholder="https://…" /></label></fieldset>}
    <fieldset><legend>Условия сбора</legend>
      <label>Цель, ETH<input name="goal" value={goal} onChange={e => setGoal(e.target.value)} inputMode="decimal" placeholder="0,10" required /></label>
      <label>Сбор до (местное время)<input name="deadline" type="datetime-local" value={deadline} onChange={e=>{setDeadline(e.target.value);setFarConfirmed(false);}} required /></label>
      <div className="wide actions">Тестовый срок: {[1,24,168].map(hours=><button key={hours} type="button" className="secondary" onClick={()=>{const d=new Date(Date.now()+hours*3600000);setDeadline(new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16));setFarConfirmed(false);setPreview(undefined);}}>+{hours===168?"7 дней":hours+" ч"}</button>)}</div>
      {new Date(deadline).getTime()>Date.now()+365*86400000 && <label className="wide"><input type="checkbox" checked={farConfirmed} onChange={e=>setFarConfirmed(e.target.checked)}/> Осознанно выбираю срок дальше одного года: {new Date(deadline).toLocaleString("ru-RU")}</label>}
      <p className="wide">Плановый срок: {deadline?new Date(deadline).toLocaleString("ru-RU"):"выберите дату"}. В версии 2 автор вправе досрочно завершить успешный сбор. Первый материал — строго до фактического раннего закрытия + сутки; при обычном завершении — до планового срока + сутки. Возможности текущего деплоя указаны на странице кампании.</p>
      <label>Способ создания<select name="mode" value={mode} disabled={!!saved} onChange={e => setMode(e.target.value as Origin)}>
        {origins.map(origin => <option key={origin}>{origin}</option>)}</select></label>
      <div>Залог автора<br/><strong>{stake === undefined ? "Введите цель" : formatEther(stake) + " ETH"}</strong></div>
    </fieldset>
    <fieldset><legend>Этапы и выплаты</legend>
      <label>Количество этапов<select value={count} disabled={!!saved} onChange={e => setCount(Number(e.target.value))}>
        {[1, 2, 3, 4, 5].map(n => <option key={n}>{n}</option>)}</select></label>
      {mode === "AI-Native" && <p>Первый этап может получить до 20% бюджета.</p>}
      {Array.from({ length: count }, (_, i) => <div className="wide milestone-row" key={i}>
        <label>Результат этапа {i + 1}<input name="milestone" defaultValue={saved?.milestones[i]} readOnly={!!saved} required maxLength={160} /></label>
        <label>Доля этапа {i + 1}, %<input name="percentage" defaultValue={funding?.percentages[i] ?? (i === 0 ? "100" : "")} inputMode="decimal" required /></label>
      </div>)}
    </fieldset>
    <fieldset><legend>Пропуск участника</legend>
      <label>Порог Silver, ETH<input name="silver" defaultValue={funding?.silver ?? "0,03"} inputMode="decimal" required /></label>
      <label>Порог Gold, ETH<input name="gold" defaultValue={funding?.gold ?? "0,05"} inputMode="decimal" required /></label>
    </fieldset>
    {!saved && <fieldset><legend>Декларация об ИИ</legend>
      <label>Работа команды<input name="humanWork" maxLength={2000} required /></label>
      <label>Инструменты ИИ<input name="aiTools" defaultValue="Не использовались" maxLength={2000} required /></label></fieldset>}
      {validation && <p className="wide" role="alert">{validation}</p>}
      {preview && <section className="wide review" aria-label="Предпросмотр"><small>Предпросмотр · {categories[preview.category]} · {mode}</small>
        <h2>{preview.title}</h2><Cover src={preview.coverUrl}/><p>{preview.useOfFunds}</p><AuthorMedia {...preview}/>
        <p>Цель · {preview.goal} ETH до {new Date(preview.deadline).toLocaleString("ru-RU")}<br/>Залог · {formatEther(stake!)} ETH</p>
        <ol>{preview.milestones.map((name,i) => <li key={i}>{name} · {preview.percentages[i]}%</li>)}</ol>
        <p>В версии 2 автор может досрочно закрыть успешный сбор: первый материал строго до времени закрытия + сутки. При обычной финализации — до планового срока + сутки; поздний вызов срок не продлевает.</p>
        <p>Silver от {preview.silver} ETH · Gold от {preview.gold} ETH</p>
        <p>Работа команды · {preview.humanWork}<br/>Инструменты ИИ · {preview.aiTools}</p></section>}
    <div className="actions"><button type="submit" className="secondary" name="preview">Предпросмотр</button>
      {onSave && <button disabled={disabled} type="submit" name="save" formNoValidate className="secondary">Сохранить черновик для Say YES</button>}
      <button disabled={disabled} type="submit">Подписать создание</button></div>
  </form>;
  return saved ? <details className="create"><summary>Опубликовать этот черновик</summary>{form}</details> : form;
}

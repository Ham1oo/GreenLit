import { formatEther, keccak256 } from "ethers";
import { useEffect, useState, type FormEvent } from "react";
import type { Campaign } from "../lib/api";
import { timeLeft } from "../lib/funding";

export type SettlementAction =
  | { name: "finalizeEarly" | "finalize" | "refund" | "withdrawStake" | "withdrawReleased" | "cancelIfStalled" | "claimPass" }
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

export const statuses = ["Идёт сбор", "Сбор завершён успешно", "Недобор", "Кампания отменена", "Все этапы приняты"];
export const date = (seconds: string | number) => new Date(Number(seconds) * 1000).toLocaleString("ru-RU");
const eth = (value?: string) => value === undefined ? "Данные недоступны" : formatEther(value) + " ETH";

export function campaignStatus(film: Campaign, now: number) {
  const s = film.settlement;
  if (!s) return "Данные выплат недоступны";
  if (s.status === 0) return now >= Number(film.deadline) ? "Ожидает завершения сбора" :
    BigInt(film.raisedWei) >= BigInt(film.goalWei) ? "Цель набрана, сбор продолжается" : statuses[0];
  if (s.status === 1 && s.windowEnd !== "0") return now >= Number(s.windowEnd) ? "Этап доступен к принятию" : "Материал представлен";
  return statuses[s.status];
}

export function nextStep(film: Campaign, now: number, author: boolean) {
  const s = film.settlement;
  if (!s) return "API не вернул settlement-данные. Проверьте совместимость деплоя и обновите страницу.";
  if (author && BigInt(s.withdrawableWei) > 0n) return "Автор может вывести начисленное: " + eth(s.withdrawableWei) + ".";
  if (s.canRefund) return "Вкладчик может запросить возврат: " + eth(s.refundWei) + ".";
  if (film.refundedWei !== undefined) return "Возврат получен: " + eth(film.refundedWei) + ". Повторный запрос запрещён.";
  if (s.status === 0) return now >= Number(film.deadline)
    ? "Любой адрес может завершить сбор транзакцией. Таймер не исполняет контракт автоматически."
    : (author && film.earlySettlement && BigInt(film.raisedWei)>=BigInt(film.goalWei) ? "Автор может завершить успешный сбор досрочно. " : "") + "Сбор продолжается до " + date(film.deadline) + ". После дедлайна любой адрес завершает его транзакцией.";
  if (s.status === 1) {
    if (s.windowEnd === "0") return now >= Number(s.proofDue) ? "Срок материала истёк. Любой адрес может отменить кампанию транзакцией." :
      (author ? "Автор: представить результат этапа строго до " : "Ожидаем результат автора строго до ") + date(s.proofDue) + ".";
    return now >= Number(s.windowEnd) ? "Любой адрес может принять этап транзакцией. Затем автор отдельно выводит начисленное." :
      (s.hasDisputed ? "Ваше возражение уже учтено. " : "Вкладчики проверяют материал и могут возразить. ") + "Срок: " + date(s.windowEnd) + ".";
  }
  if (s.status === 2 || s.status === 4) return BigInt(s.stakeWei) > 0n ? "Автор может забрать залог: " + eth(s.stakeWei) + "." :
    "Залог уже возвращён автору. " + (s.status === 4 ? "Все этапы завершены." : "Вкладчики запрашивают свои возвраты отдельно.");
  return "Вкладчики запрашивают возврат по одному разу. Залог включён в фонд возврата; начисленное автору не отзывается.";
}

export function Proof({uri, hash}: {uri: string; hash: string}) {
  const [result, setResult] = useState("");
  return <div className="proof"><p>{/^https?:\/\//i.test(uri) ? <a href={uri} target="_blank" rel="noreferrer">Скачать / открыть материал</a> : <code>{uri}</code>}
    <br/>Keccak-256 · <code>{hash}</code></p>
    <label>Сверить файл с хешем<input type="file" onChange={async e => {
      const input = e.currentTarget, file = input.files?.[0];
      setResult("");
      if (!file) return;
      try {
        const actual = keccak256(new Uint8Array(await file.arrayBuffer()));
        if (input.files?.[0] === file) setResult(actual === hash ? "Хеш файла совпадает." : "Хеш файла отличается.");
      } catch { if (input.files?.[0] === file) setResult("Не удалось прочитать файл."); }
    }}/></label><small aria-live="polite">{result}</small>
    <p className="meta">Сверка выполняется локально. Совпадение подтверждает байты файла, но не качество результата, расходы или выполнение обещаний.</p></div>;
}

export function SettlementPanel({ film, now, own, address, disabledReason, onAction }: {
  film: Campaign; now: number; own: boolean; address: string; disabledReason: string;
  onAction: (action: SettlementAction) => void;
}) {
  const state = film.settlement;
  const disabled = !!disabledReason;
  const [confirmEarly,setConfirmEarly]=useState(false);
  const missing=BigInt(film.goalWei)>BigInt(film.raisedWei)?BigInt(film.goalWei)-BigInt(film.raisedWei):0n;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const file = fields.get("file");
    if (file instanceof File && state) onAction({ name: "submitProof", milestone: state.milestone, file, uri: String(fields.get("uri")).trim() });
  }
  return <section className="settlement" id="settlement" aria-labelledby="settlement-title">
    <h2 id="settlement-title">Получение средств и возвраты</h2>
    <p className="flow">Сбор → завершение сбора → материал этапа → срок возражений → начисление → вывод → следующий этап / завершение</p>
    <p>Недобор или отмена → индивидуальные возвраты вкладчикам. <a href="#settlement-rules">Полные правила выплат и контроля</a></p>
    <strong>{campaignStatus(film, now)}</strong><p>{nextStep(film, now, own)}</p>
    {disabledReason && <p className="meta" role="status">{disabledReason}</p>}
    {!state && <p role="alert">Раздел выплат недоступен: API не вернул settlement-данные. Проверьте ABI и адрес текущего деплоя. Обновите данные; старые кампании требуют совместимой версии интерфейса.</p>}
    <p>Плановый срок сбора: {date(film.deadline)}.</p>
    {film.fundingClosedAt && film.fundingClosedAt !== "0" && <p>Фактически завершён: {date(film.fundingClosedAt)} · {film.closeReason===2?"досрочно автором":"по сроку"}. Базовая дата первого материала: {date(film.closeReason===2?film.fundingClosedAt:film.deadline)}.</p>}
    {!film.earlySettlement && <p>Эта версия контракта не поддерживает досрочное завершение.</p>}
    {state && <>
      {state.status === 0 && film.earlySettlement && now < Number(film.deadline) && <>
        {own ? missing > 0n ? <p>Досрочное завершение недоступно: до цели не хватает {eth(missing.toString())}. Сбор продолжается.</p> : <>
          <button disabled={disabled} onClick={()=>setConfirmEarly(true)}>Завершить сбор досрочно</button>
          {confirmEarly && <div className="review" role="group" aria-label="Подтверждение досрочного завершения">
            <p>Итоговый сбор сейчас: {eth(film.raisedWei)}. После подтверждения новые взносы запрещены. Первый материал нужно представить строго до времени блока завершения + 1 сутки. Фактическое время появится после квитанции. Взнос, включённый раньше закрытия, увеличит итоговую сумму. Демо-окно возражений остаётся 2 минуты.</p>
            <button disabled={disabled} onClick={()=>{setConfirmEarly(false);onAction({name:"finalizeEarly"});}}>Подтвердить досрочное завершение</button>
            <button className="secondary" onClick={()=>setConfirmEarly(false)}>Отмена</button>
          </div>}
        </> : <p>Успешный сбор до планового срока может завершить только автор. Достижение цели само по себе сбор не закрывает.</p>}
      </>}
      {state.status === 0 && now >= Number(film.deadline) && <button disabled={disabled} onClick={() => onAction({name:"finalize"})}>Завершить сбор</button>}
      {state.status === 1 && <p>Текущий этап {state.milestone + 1} · {film.metadata?.milestones[state.milestone] ?? "Материал проекта"}</p>}
      {state.status === 1 && state.windowEnd === "0" && <>
        <p>Материал принимается строго до {date(state.proofDue)}.</p>
        {now >= Number(state.proofDue) ? <button disabled={disabled} onClick={() => onAction({name:"cancelIfStalled"})}>Отменить по просрочке</button> : own ?
          <form onSubmit={submit}>
            <h3>Представить результат этапа</h3>
            <p>Опубликуйте материал самостоятельно и укажите публичную ссылку. Выбор файла не загружает его на сервер: в контракт отправляются ссылка и Keccak-256 файла. Отчёт о расходах и чеки можно приложить как материал.</p>
            <label>Ссылка на опубликованный материал<input name="uri" type="url" required pattern="https?://.+" disabled={disabled}/></label>
            <label>Файл для расчёта Keccak-256<input name="file" type="file" required disabled={disabled}/></label>
            <button disabled={disabled}>Представить результат этапа</button>
          </form> : <p>Представить результат может только адрес создателя: <code>{film.author}</code>. Войдите с этим аккаунтом, если вы автор.</p>}
      </>}
      {state.status === 1 && state.windowEnd !== "0" && <>
        <p>Демонстрационное окно возражений — 2 минуты. До {date(state.windowEnd)} · {timeLeft(Number(state.windowEnd) - now)}.</p>
        <p>Суммарный вес возражений: {eth(state.disputedWeightWei)}. Отмена при весе строго больше {eth((BigInt(film.raisedWei) * 30n / 100n).toString())} (30% фактического сбора). Ровно 30% не отменяет.</p>
        {now >= Number(state.windowEnd) ? <button disabled={disabled} onClick={() => onAction({name:"releaseMilestone", milestone: state.milestone})}>Принять этап</button> :
          state.hasDisputed ? <p>Ваше возражение учтено. Повторное возражение на этот этап запрещено.</p> :
          address && BigInt(film.contributionWei ?? 0) > 0n ? <form onSubmit={e => {
            e.preventDefault(); onAction({name:"dispute", milestone: state.milestone, reason:Number(new FormData(e.currentTarget).get("reason"))});
          }}>
            <p>Вес вашего возражения равен сумме ваших взносов: {eth(film.contributionWei)}.</p>
            <label>Причина возражения<select name="reason" disabled={disabled}>
              <option value="0">Материал не сдан</option><option value="1">Несоответствие метки</option><option value="2">Другое</option>
            </select></label><button disabled={disabled}>Возразить</button>
          </form> : <p>{address ? "У выбранного адреса нет взноса: возражение доступно только вкладчикам." : "Войдите с адресом вкладчика для возражения."}</p>}
      </>}
      <p>Начислено к выводу: {eth(state.withdrawableWei)}. Получатель — адрес создателя <code>{film.author}</code>.</p>
      {own && BigInt(state.withdrawableWei) > 0n && <button disabled={disabled} onClick={() => onAction({name:"withdrawReleased"})}>Вывести начисленное · {eth(state.withdrawableWei)}</button>}
      {own && BigInt(state.withdrawableWei) === 0n && <p>{BigInt(film.withdrawnWei ?? 0) > 0n ? "Начисленные средства выведены. Новых начислений к выводу нет." : "Пока нет начислений к выводу: сначала необходимо принять этап."}</p>}
      {own && [2, 4].includes(state.status) && BigInt(state.stakeWei) > 0n && <button disabled={disabled} onClick={() => onAction({name:"withdrawStake"})}>Забрать залог · {eth(state.stakeWei)}</button>}
      {state.canRefund && <button disabled={disabled} onClick={() => onAction({name:"refund"})}>Получить возврат · {eth(state.refundWei)}</button>}
      {address && [2, 3].includes(state.status) && !state.canRefund && film.refundedWei === undefined && <p>Для выбранного адреса возврат недоступен: у него нет взноса в эту кампанию.</p>}
      {film.refundedWei !== undefined && <p>Возврат получен · {eth(film.refundedWei)}. Транзакция: <code>{film.refundTx}</code></p>}
    </>}

  </section>;
}

export function SettlementRules() {
  return <details className="rules" id="settlement-rules" open><summary>Правила выплат и контроля</summary>
      <ul>
        <li>Цель сама по себе не завершает сбор. В версии 2 только автор может досрочно завершить успешный сбор отдельной транзакцией. После дедлайна любой адрес завершает сбор транзакцией; автоматического исполнения по таймеру нет.</li>
        <li>При досрочном завершении первый материал — строго до фактического закрытия + 1 сутки; при обычном — строго до дедлайна сбора + 1 сутки. Поздняя финализация не продлевает срок. Следующий материал — строго до истечения суток после принятия предыдущего этапа. При просрочке любой адрес может отменить кампанию транзакцией.</li>
        <li>Материал открывает демонстрационный срок возражений 2 минуты. Одно возражение на адрес на этап с весом всех его взносов. Строго больше 30% фактического сбора отменяет кампанию; ровно 30% не отменяет.</li>
        <li>После окна без отмены любой адрес принимает этап транзакцией. Голосование большинством и ручное одобрение администратором не требуются. Принятие начисляет транш; автор отдельно выводит его на адрес создателя.</li>
        <li>Доли считаются от всего фактического сбора, включая превышение цели. Промежуточные транши округляются вниз в wei, последний получает остаток.</li>
        <li>При недоборе каждый вкладчик сам возвращает весь взнос, автор отдельно забирает залог. При отмене фонд возврата = сбор − уже начисленное автору + залог. Начисления не отзываются, даже если ещё не выведены.</li>
        <li>При отмене возврат пропорционален первоначальному взносу: он может быть меньше взноса либо включать долю залога. Повторные взносы адреса суммируются. Один запрос на адрес; последний заявитель получает остаток округлений. Возможен разрешённый контрактом запрос с нулевой выплатой.</li>
        <li>После всех этапов автор забирает залог. При отмене залог входит в фонд вкладчиков. Комиссия сети оплачивается отдельно. Выплата завершена только после успешной квитанции транзакции.</li>
        <li>Хеш подтверждает только совпадение байтов материала. Автоматической бухгалтерской проверки чеков и контроля использования средств после вывода нет.</li>
      </ul>
    </details>;
}

export function Milestones({film, now}: {film: Campaign; now: number}) {
  const state = film.settlement;
  let allocated = 0n;
  return <section id="milestones"><h2>Этапы и подтверждения</h2>
    <p>Суммы этапов рассчитаны от фактически собранного. Пока сбор идёт, они могут измениться.</p>
    {!film.milestones && <p>План из контракта недоступен. Обновите данные и проверьте совместимость деплоя.</p>}
    <ol className="milestones">{film.milestones?.map((stage, i, stages) => {
      const amount = i === stages.length - 1 ? BigInt(film.raisedWei) - allocated : BigInt(film.raisedWei) * BigInt(stage.share) / 10000n;
      allocated += amount;
      const accepted = state && i < state.milestone;
      const active = state?.status === 1 && i === state.milestone;
      const proof = film.history?.find(e => e.name === "ProofSubmitted" && e.milestone === i);
      const release = film.history?.find(e => e.name === "MilestoneReleased" && e.milestone === i);
      const previous = film.history?.find(e => e.name === "MilestoneReleased" && e.milestone === i - 1);
      const due = i === 0 ? Number(film.closeReason===2 ? film.fundingClosedAt : film.deadline) + 86400 : previous ? previous.time + 86400 : undefined;
      const status = accepted ? "Этап принят, транш начислен" : active ? stage.uri ?
        now >= Number(state.windowEnd) ? "Доступен к принятию" : "Материал представлен, идут возражения" :
        now >= Number(state.proofDue) ? "Материал просрочен" : "Ожидает материал автора" :
        state && [2, 3].includes(state.status) ? "Этап не принят: кампания остановлена" : "Ожидает очереди";
      return <li key={i}><div><b>{film.metadata?.milestones[i] ?? "Этап " + (i + 1)}</b><span>{stage.share / 100}%</span></div>
        <p>{eth(release?.amountWei ?? amount.toString())} · {status}</p>
        <p className="meta">Срок материала: {due ? "строго до " + date(due) : "1 сутки после принятия предыдущего этапа"}.</p>
        {proof && <p>Материал представлен {date(proof.time)}. Окно возражений до {date(proof.windowEnd!)}.</p>}
        {release && <p>Этап принят {date(release.time)}. Начисление подтверждено в контракте.</p>}
        <p>Вес возражений: {eth(stage.disputedWeightWei)}.</p>
        {stage.uri && stage.fileHash && <Proof uri={stage.uri} hash={stage.fileHash}/>}
      </li>;
    })}</ol>
  </section>;
}

export function Finances({film}: {film: Campaign}) {
  const s = film.settlement;
  return <section><h2>Финансы кампании</h2><dl>{[
    ["Всего собрано", film.raisedWei], ["Залог в контракте", s?.stakeWei], ["Всего начислено автору", film.releasedWei],
    ["Фактически выведено автором", film.withdrawnWei], ["Доступно автору к выводу", s?.withdrawableWei],
    ["Средства будущих этапов", film.futureWei], ["Фонд возврата при недоборе / отмене", film.refundPoolWei],
    ["Уже возвращено вкладчикам", film.totalRefundedWei],
  ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{eth(value)}</dd></div>)}</dl>
    <p className="meta">Фонд возврата показан на момент его формирования, до выплат. При отмене залог уже включён в фонд, поэтому отдельно в контракте равен нулю. Начислено = выведено + доступно к выводу.</p>
    {film.contributionWei !== undefined && <><h3>Мой вклад и возврат</h3><p>Совокупный вклад · {eth(film.contributionWei)}</p>
      <p>{film.refundedWei !== undefined ? "Возврат получен · " + eth(film.refundedWei) : "Сейчас доступно к возврату · " + eth(s?.refundWei)}</p>
      {film.refundTx && <p>Транзакция возврата · <code>{film.refundTx}</code></p>}</>}
  </section>;
}

const eventNames: Record<string, string> = {CampaignCreated:"Кампания создана",Contributed:"Взнос подтверждён",FundingClosed:"Время закрытия зафиксировано",Finalized: "Сбор завершён", ProofSubmitted: "Результат представлен", Disputed: "Возражение учтено", MilestoneReleased: "Этап принят, транш начислен", Cancelled: "Кампания отменена", Refunded: "Возврат получен", StakeWithdrawn: "Залог возвращён автору", ReleasedWithdrawn: "Начисленное выведено автором"};
export function History({film, chainId}: {film: Campaign; chainId?: number}) {
  return <section><h2>Подтверждённые операции</h2><p className="meta">История из событий текущего контракта. Подтверждение транзакции в кошельке и принятие результата этапа — отдельные действия.</p>
    {film.history?.length ? <ol className="event-history">{film.history.map((e, i) => <li key={e.transaction + i}>
      <b>{eventNames[e.name] ?? e.name}</b> · {date(e.time)}
      {e.milestone !== undefined && <span> · этап {e.milestone + 1}</span>}
      {e.amountWei !== undefined && <span> · {eth(e.amountWei)}</span>}
      {e.reason !== undefined && e.name==="Disputed" && <span> · {["Материал не сдан", "Несоответствие метки", "Другое"][e.reason]}</span>}
      {e.name==="FundingClosed" && <span> · {e.reason===2?"досрочно автором":"по сроку"}</span>}
      {e.account && <div>Адрес · <code>{e.account}</code></div>}
      <div>{chainId === 11155111 ? <a href={"https://sepolia.etherscan.io/tx/" + e.transaction} target="_blank" rel="noreferrer">{e.transaction}</a> : <code>{e.transaction}</code>}</div>
    </li>)}</ol> : <p>{film.settlement ? "Подтверждённых операций по этапам, выводам и возвратам пока нет." : "История недоступна."}</p>}
  </section>;
}

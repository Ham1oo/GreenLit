import {campaignURL} from "../lib/api";
import { formatEther } from "ethers";
import type { Campaign, Dashboard } from "../lib/api";
import { canClaimPass } from "../lib/funding";
import { CampaignTile } from "./CampaignTile";
import { campaignStatus, nextStep, useCampaignTime } from "./SettlementPanel";

function CampaignStage({film, now, author = false}: {film: Campaign; now: number; author?: boolean}) {
  const state = film.settlement;
  const showMilestone = state && (state.status === 1 || state.status === 3);
  const step = nextStep(film, now, author);
  return <>
    {state && <strong>{campaignStatus(film, now)}</strong>}
    {showMilestone && <p>Этап {state.milestone + 1} · {film.metadata?.milestones[state.milestone] ?? "Материал проекта"}</p>}
    {step && <p>{step}</p>}
  </>;
}

export function AccountDashboard({data}: {data: Dashboard}) {
  const {projects, supported, invitations} = data;
  const state = (projects[0] ?? supported[0] ?? invitations[0])?.settlement;
  const now = useCampaignTime(state?.clockTime ?? state?.blockTime);
  return <div className="dashboard">
    <section aria-labelledby="projects"><h2 id="projects">Мои проекты</h2>
      {projects.length ? <div className="feed">{projects.map(film => <CampaignTile key={campaignURL(film)} film={film} now={now}>
        <CampaignStage film={film} now={now} author/>
        {film.settlement && BigInt(film.settlement.withdrawableWei) > 0n && <p>Вывести начисленное · {formatEther(film.settlement.withdrawableWei)} ETH</p>}
        {film.settlement && [2, 4].includes(film.settlement.status) && BigInt(film.settlement.stakeWei) > 0n &&
          <p>Забрать залог · {formatEther(film.settlement.stakeWei)} ETH</p>}
        <span className="tile-link">К материалам и выводу →</span>
      </CampaignTile>)}</div> : <p className="empty">У вас пока нет опубликованных проектов. <a href="?view=create">Создать проект</a></p>}
    </section>
    <section aria-labelledby="supported"><h2 id="supported">Я поддержал</h2>
      <p className="meta">Здесь учитываются подтверждённые взносы в ETH. Say YES — бесплатный голос за проект.</p>
      {supported.length ? <div className="feed">{supported.map(film => <CampaignTile key={campaignURL(film)} film={film} now={now}>
        <p><b>Мой вклад · {formatEther(film.contributionWei!)} ETH</b></p>
        <CampaignStage film={film} now={now}/>
        {film.supporter && <p>Участник № {film.supporter.number} · {["", "Bronze", "Silver", "Gold"][film.supporter.tier]}</p>}
        {film.supporter && film.supporter.tokenId !== "0" && <p>NFT № {film.supporter.tokenId}</p>}
        {canClaimPass(film) && <p>Получить NFT</p>}
        {film.settlement?.canRefund && <p>Получить возврат · {formatEther(film.settlement.refundWei)} ETH</p>}
        {film.refundedWei !== undefined && <p>Возврат получен · {formatEther(film.refundedWei)} ETH</p>}
        <span className="tile-link">К проверке, возражению и возврату →</span>
      </CampaignTile>)}</div> : <p className="empty">У вас пока нет подтверждённых взносов. <a href="/">Открыть каталог</a></p>}
    </section>
    <section aria-labelledby="invitations"><h2 id="invitations">Приглашения Ambassador</h2>
      {invitations.length ? <div className="feed">{invitations.map(film => <CampaignTile key={campaignURL(film)} film={film} now={now}>
        <p>Вкладчиков по вашей ссылке · {film.supporter?.invitations}</p>
        <span className="tile-link">К проверке, возражению и возврату →</span>
      </CampaignTile>)}</div> : <p className="empty">Пока никто не внёс первый взнос по вашей ссылке.</p>}
    </section>
  </div>;
}

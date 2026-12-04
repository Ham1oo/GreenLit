import { keccak256, type InterfaceAbi } from "ethers";
import type { Origin } from "./funding";

export type Metadata = {
  category: string; draftId: string; author: string; title: string; useOfFunds: string; coverUrl: string; milestones: string[];
  trailerUrl?: string; reelUrl?: string;
  disclosure: { mode: Origin; humanWork: string; aiTools: string };
};

export async function readDraft(hash: string, signal?: AbortSignal): Promise<Metadata> {
  if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error("Некорректный хеш черновика.");
  async function documentBytes(path: string, expected: string) {
    const response = await fetch("/api/" + path + "/" + expected, { signal, cache: "no-store" });
    if (response.status === 404) throw new Error("Документ отсутствует в базе описаний.");
    if (!response.ok) throw new Error("API описаний недоступен.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (keccak256(bytes) !== expected) throw new Error("Хеш " + (path === "metadata" ? "описания" : "декларации") + " не совпадает.");
    return { response, body: JSON.parse(new TextDecoder().decode(bytes)) };
  }
  const {response, body} = await documentBytes("metadata", hash);
  const disclosureHash = response.headers.get("X-Disclosure-Hash");
  if (!disclosureHash || !/^0x[0-9a-f]{64}$/.test(disclosureHash)) throw new Error("Отсутствует хеш декларации.");
  const { body: declaration } = await documentBytes("disclosures", disclosureHash);
  if (!body.disclosure || ["mode", "humanWork", "aiTools"].some(k => declaration[k] !== body.disclosure[k])) {
    throw new Error("Декларация отличается от подписанного описания.");
  }
  return body;
}

export type Deployment = {
 earlySettlement: boolean;
  chainId: number;
  address: string;
  abi: InterfaceAbi;
  blockNumber: number;
  blockHash: string;
  supporterPass?: { address: string; abi: InterfaceAbi };
};
export type Settlement = {
  clockTime?: number; status: number; milestone: number; proofDue: string; windowEnd: string; blockTime: number;
  withdrawableWei: string; stakeWei: string; refundWei: string; canRefund: boolean;
  hasDisputed: boolean; proofURI?: string; fileHash?: string;
  disputedWeightWei?: string;
};
export type ChainEvent = { name: string; transaction: string; block: number; time: number; milestone?: number;
  account?: string; amountWei?: string; windowEnd?: string; reason?: number };
export function deploymentKey(d: Deployment) { return `${d.chainId}-${d.address.toLowerCase()}-${d.blockHash.toLowerCase()}`; }
export function campaignURL(film: Campaign) { return `?campaign=${film.id}` + (film.deployment ? "&deployment=" + encodeURIComponent(deploymentKey(film.deployment)) : ""); }
export type Campaign = {
 deployment?: Deployment; earlySettlement?: boolean; fundingClosedAt?: string; closeReason?: number; finalRaisedWei?: string;
  origin?: number; silverWei?: string; goldWei?: string; releasedWei?: string; remainingWei?: string;
  metadataError?: string; milestones?: { share: number; uri?: string; fileHash?: string; disputedWeightWei?: string }[];
  withdrawnWei?: string; futureWei?: string; refundPoolWei?: string; totalRefundedWei?: string;
  history?: ChainEvent[]; refundTx?: string;
  settlement?: Settlement;
  id: string;
  author: string;
  deadline: string;
  goalWei: string;
  raisedWei: string;
  contributionWei?: string;
  refundedWei?: string;
  metadataHash: string;
  metadata?: Metadata;
  yesCount?: number;
  supporter?: { backers: string; number: string; invitations: string; referrer: string; referrerNumber?: string; tokenId: string; tier: number };
};

export type Dashboard = {
  deployment: Deployment;
  projects: Campaign[];
  supported: Campaign[];
  invitations: Campaign[];
};

export class ApiError extends Error {
  constructor(readonly status: number, text: string) { super(text); }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch("/api/" + path, { cache: "no-store", ...options }); }
  catch (e) {
    if (options?.signal?.aborted) throw e;
    throw new Error("API недоступен. Проверьте соединение и обновите страницу.");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.error ?? `API недоступен (HTTP ${response.status}).`);
  }
  return response.json();
}


export async function verifyCampaign(film: Campaign, signal: AbortSignal): Promise<Campaign> {
  if (!film.metadata) return film;
  try {
    const metadata = await readDraft(film.metadataHash, signal);
    if (metadata.author.toLowerCase() !== film.author.toLowerCase()) throw new Error("Автор описания отличается от автора кампании.");
    return { ...film, metadata };
  } catch (e) {
    if (signal.aborted) throw e;
    return { ...film, metadata: undefined, metadataError: e instanceof TypeError ? "API описаний недоступен." :
      e instanceof Error ? e.message : "Не удалось проверить описание." };
  }
}

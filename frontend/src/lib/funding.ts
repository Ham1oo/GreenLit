import { parseEther } from "ethers";
import type { Campaign } from "./api";

export const origins = ["Human-Made", "AI-Assisted", "AI-Native"] as const;
export type Origin = typeof origins[number];

export function wei(input: string) {
  const text = input.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,18})?$/.test(text) || parseEther(text) <= 0n) {
    throw new Error("Введите положительную сумму ETH, до 18 знаков после запятой.");
  }
  return parseEther(text);
}

export function stakeFor(goal: bigint, origin: Origin) {
  const rates = { "Human-Made": 2n, "AI-Assisted": 5n, "AI-Native": 10n };
  return (goal * rates[origin] + 99n) / 100n;
}

export function milestoneShares(percentages: string[], mode: Origin) {
  const shares = percentages.map(value => {
    const text = value.trim().replace(",", ".");
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) throw new Error("Укажите проценты с точностью до сотых.");
    const [whole, fraction = ""] = text.split(".");
    return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  });
  if (shares.some(share => !share) || shares.reduce((a, b) => a + b, 0) !== 10000) {
    throw new Error("Доли этапов должны быть положительными и в сумме давать 100%.");
  }
  if (mode === "AI-Native" && shares[0] > 2000) throw new Error("Для AI-Native первый этап может получить до 20%.");
  return shares;
}

export const categories: Record<string, string> = {
  film: "Фильм", series: "Сериал", podcast: "Подкаст", game: "Игра", music: "Музыка", other: "Другое",
};

export function timeLeft(seconds: number) {
  if (seconds <= 0) return "Срок истёк";
  if (seconds < 60) return seconds + " сек.";
  if (seconds < 3600) return Math.ceil(seconds / 60) + " мин.";
  if (seconds < 86400) return Math.ceil(seconds / 3600) + " ч";
  return Math.ceil(seconds / 86400) + " дн.";
}

export function canClaimPass(film: Campaign) {
  const supporter = film.supporter;
  return supporter && supporter.number !== "0" && supporter.tokenId === "0" && [1, 4].includes(film.settlement?.status ?? -1);
}

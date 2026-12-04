import { createBroadcastJob } from "../services/broadcastService";
import { TARIFF_RULES } from "../config/tariffs"; // loyihadagi yo'liga moslang
import type { BroadcastTarget, PlanType, UserTariff } from "../types/broadcast";

function normalizePlan(raw?: string): PlanType {
  const p = String(raw || "free").trim().toLowerCase();
  if (p === "ultra") return "ultra";
  if (p === "pro") return "pro";
  return "free";
}

export async function handleStartBroadcast(
  tariff: UserTariff,
  sourcePeer: string,
  memberIds: string[]
) {
  const plan = normalizePlan(tariff?.plan);
  const rule = TARIFF_RULES[plan];

  // 1. Tarif muddati tugaganligini tekshirish (agar expiresAt / planExpiresAt mavjud bo'lsa)
  const expiresAtRaw = (tariff as any)?.expiresAt || (tariff as any)?.planExpiresAt;
  if (expiresAtRaw && new Date(expiresAtRaw).getTime() <= Date.now()) {
    throw new Error("Tarif muddati tugagan. Tarifni yangilang.");
  }

  // 2. Jo'natiladigan manzillar sonini tarifga qarab cheklash (ultra'da cheklov yo'q)
  const limitedMemberIds =
    plan === "ultra" ? memberIds : memberIds.slice(0, rule.maxTargetsPerRun);

  const allTargets: BroadcastTarget[] = limitedMemberIds.map((id) => ({
    id,
    kind: "user",
  }));

  const job = createBroadcastJob(
    tariff.userId,
    plan,
    sourcePeer,
    allTargets
  );

  // Shu yerda job.targets bo'yicha navbat bilan xabar yuborish boshlanadi
  // va har bir yuborilgan xabardan keyin job.sentCount oshiriladi
  return job;
}
import type { PlanType, TariffRule } from "../types/broadcast";

const MS = {
  SECOND: 1000,
  MINUTE: 60 * 1000,
  HOUR: 60 * 60 * 1000,
  DAY: 24 * 60 * 60 * 1000,
  MB: 1024 * 1024,
} as const;

export const TARIFF_RULES: Readonly<Record<PlanType, Readonly<TariffRule>>> = Object.freeze({
  free: Object.freeze({
    plan: "free",
    maxTargetsPerRun: 1,
    maxImages: 1,
    maxImageSizeMb: 5,
    maxImageSizeBytes: 5 * MS.MB,
    sendDelayMs: 3 * MS.SECOND,
    cooldownMs: 2 * MS.HOUR,
    durationDays: 3,
  }),
  pro: Object.freeze({
    plan: "pro",
    maxTargetsPerRun: 10,
    maxImages: 5,
    maxImageSizeMb: 10,
    maxImageSizeBytes: 10 * MS.MB,
    sendDelayMs: 2 * MS.SECOND,
    cooldownMs: 1 * MS.HOUR,
    durationDays: 30,
  }),
  ultra: Object.freeze({
    plan: "ultra",
    maxTargetsPerRun: 25,
    maxImages: 25,
    maxImageSizeMb: 25,
    maxImageSizeBytes: 25 * MS.MB,
    sendDelayMs: 1500,
    cooldownMs: 1 * MS.MINUTE,
    durationDays: 30,
  }),
});

const customTariffCache = new Map<PlanType, Partial<TariffRule>>();

export function setCachedTariffRule(plan: PlanType, patch: Partial<TariffRule>): void {
  customTariffCache.set(plan, {
    ...(customTariffCache.get(plan) || {}),
    ...patch,
  });
}

export async function refreshTariffRulesFromDb(): Promise<void> {
  try {
    const modelPath: string = "../models/tariffSetting";
    const { TariffSetting } = await import(modelPath);
    const docs = await TariffSetting.find().lean();
    customTariffCache.clear();
    for (const doc of docs as any[]) {
      if (doc?.plan === "free" || doc?.plan === "pro" || doc?.plan === "ultra") {
        const mb = Number(doc.maxImageSizeMb) || 5;
        customTariffCache.set(doc.plan, {
          plan: doc.plan,
          maxTargetsPerRun: Number(doc.maxTargetsPerRun),
          maxImages: Number(doc.maxImages),
          maxImageSizeMb: mb,
          maxImageSizeBytes: mb * MS.MB,
          sendDelayMs: Number(doc.sendDelayMs),
          cooldownMs: Number(doc.cooldownMs),
          durationDays: Number(doc.durationDays),
        } as any);
      }
    }
  } catch {
    // DB ulanmagan bo'lsa fallback TARIFF_RULES ishlayveradi
  }
}

export function getTariffRule(plan?: string | null): Readonly<TariffRule> {
  const key: PlanType =
    plan === "pro" || plan === "ultra" || plan === "free" ? plan : "free";
  const base = TARIFF_RULES[key];
  const override = customTariffCache.get(key);
  return override ? ({ ...base, ...override } as TariffRule) : base;
}

export function getPlanExpiresAt(plan: PlanType, startedAt: Date = new Date()): Date {
  const rule = getTariffRule(plan);
  return new Date(startedAt.getTime() + rule.durationDays * MS.DAY);
}

export function isPlanExpired(expiresAt?: Date | string | null, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  const expDate = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(expDate.getTime())) return false;
  return expDate.getTime() <= now.getTime();
}
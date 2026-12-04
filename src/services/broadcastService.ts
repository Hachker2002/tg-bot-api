import { TARIFF_RULES } from "../config/tariffs";
import type {
  BroadcastJob,
  BroadcastTarget,
  PlanType,
} from "../types/broadcast";
import { applyTariffSelectionLimit } from "./tariffGuard";

export interface SourceBrowseResult {
  sourcePeer: string;
  plan: PlanType;
  maxSelectable: number;
  maxImages: number;
  cooldownMs: number;
  durationDays: number;
  items: BroadcastTarget[];
}

function getEffectiveTargetLimit(plan: PlanType, totalCount: number): number {
  if (plan === "ultra") {
    return Math.max(totalCount, Number.MAX_SAFE_INTEGER);
  }
  return TARIFF_RULES[plan].maxTargetsPerRun;
}

export function buildSourceBrowseList(
  plan: PlanType,
  sourcePeer: string,
  fetchedItems: BroadcastTarget[]
): SourceBrowseResult {
  const rule = TARIFF_RULES[plan];
  return {
    sourcePeer,
    plan,
    maxSelectable:
      plan === "ultra" ? Number.MAX_SAFE_INTEGER : rule.maxTargetsPerRun,
    maxImages: plan === "ultra" ? Number.MAX_SAFE_INTEGER : rule.maxImages,
    cooldownMs: plan === "ultra" ? 0 : rule.cooldownMs,
    durationDays: rule.durationDays,
    items: fetchedItems,
  };
}

export function createBroadcastJob(
  ownerUserId: string,
  plan: PlanType,
  sourcePeer: string,
  allTargets: BroadcastTarget[]
): BroadcastJob {
  const maxAllowed = getEffectiveTargetLimit(plan, allTargets.length);
  const selectedTargets =
    plan === "ultra" ? [...allTargets] : allTargets.slice(0, maxAllowed);

  return {
    ownerUserId,
    sourcePeer,
    targets: selectedTargets,
    sentCount: 0,
    limitCount: maxAllowed,
    status: "pending",
  };
}

export function createBroadcastJobFromSelection(
  ownerUserId: string,
  plan: PlanType,
  sourcePeer: string,
  allAvailableTargets: BroadcastTarget[],
  chosenIdsOrUsernames: string[]
): { job: BroadcastJob; wasTrimmed: boolean } {
  const { selected, maxAllowed, wasTrimmed } = applyTariffSelectionLimit(
    plan,
    allAvailableTargets,
    chosenIdsOrUsernames
  );

  const job: BroadcastJob = {
    ownerUserId,
    sourcePeer,
    targets: plan === "ultra" ? selected : selected,
    sentCount: 0,
    limitCount: plan === "ultra" ? Number.MAX_SAFE_INTEGER : maxAllowed,
    status: "pending",
  };

  return { job, wasTrimmed: plan === "ultra" ? false : wasTrimmed };
}
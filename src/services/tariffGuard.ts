import { TARIFF_RULES } from "../config/tariffs";
import type { BroadcastTarget, PlanType } from "../types/broadcast";

export interface SelectionResult {
  selected: BroadcastTarget[];
  maxAllowed: number;
  wasTrimmed: boolean;
}

function normalizeIdentifier(value: string): string {
  return value.trim().replace(/^@+/, "").toLowerCase();
}

export function applyTariffSelectionLimit(
  plan: PlanType | string | undefined | null,
  allAvailableTargets: BroadcastTarget[],
  chosenIdsOrUsernames: string[]
): SelectionResult {
  const rule =
    plan && plan in TARIFF_RULES
      ? TARIFF_RULES[plan as PlanType]
      : TARIFF_RULES.free;

  const maxAllowed = Math.max(0, Number(rule.maxTargetsPerRun) || 0);

  const chosenSet = new Set(
    (Array.isArray(chosenIdsOrUsernames) ? chosenIdsOrUsernames : [])
      .map((item) => normalizeIdentifier(String(item ?? "")))
      .filter(Boolean)
  );

  const matched = (Array.isArray(allAvailableTargets) ? allAvailableTargets : []).filter(
    (target) => {
      const idMatch = target?.id ? chosenSet.has(normalizeIdentifier(String(target.id))) : false;
      const usernameMatch = target?.username
        ? chosenSet.has(normalizeIdentifier(String(target.username)))
        : false;
      return idMatch || usernameMatch;
    }
  );

  const selected = matched.slice(0, maxAllowed);

  return {
    selected,
    maxAllowed,
    wasTrimmed: matched.length > maxAllowed,
  };
}
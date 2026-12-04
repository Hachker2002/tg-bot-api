import { User } from "../models/User";
import { isPlanExpired } from "../config/tariffs";
import type { PlanType } from "../types/broadcast";

export async function syncExpiredUserPlan<T extends {
  _id?: unknown;
  id?: unknown;
  plan?: string | null;
  planExpiresAt?: Date | string | null;
}>(user: T | null | undefined, now: Date = new Date()): Promise<T | null> {
  if (!user) return null;

  const currentPlan = String(user.plan || "free").toLowerCase();
  if (currentPlan === "free") {
    return user;
  }

  if (!isPlanExpired(user.planExpiresAt, now)) {
    return user;
  }

  const userId = (user as any)._id ?? (user as any).id;
  if (userId) {
    await User.findByIdAndUpdate(userId, {
      $set: {
        plan: "free" as PlanType,
        planExpiresAt: null,
      },
    });
  }

  (user as any).plan = "free";
  (user as any).planExpiresAt = null;
  return user;
}
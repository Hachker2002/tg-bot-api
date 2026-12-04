import { User } from "../models/User";

const EXPIRY_CHECK_INTERVAL_MS = 5 * 60 * 1000; // har 5 daqiqada

export async function expireOutdatedPlans(now: Date = new Date()): Promise<number> {
  const result = await User.updateMany(
    {
      plan: { $in: ["pro", "ultra"] },
      planExpiresAt: { $ne: null, $lte: now },
    },
    {
      $set: {
        plan: "free",
        planExpiresAt: null,
      },
    }
  );

  return Number(result.modifiedCount || 0);
}

export function startPlanExpiryWatcher(): NodeJS.Timeout {
  // Server yonganda darhol bir marta tekshiradi
  void expireOutdatedPlans().catch((err) => {
    console.error("Plan expiry initial check error:", err);
  });

  return setInterval(() => {
    void expireOutdatedPlans().catch((err) => {
      console.error("Plan expiry interval check error:", err);
    });
  }, EXPIRY_CHECK_INTERVAL_MS);
}
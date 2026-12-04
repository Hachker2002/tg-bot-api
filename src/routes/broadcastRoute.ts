import type { Request, Response } from "express";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { buildSourceBrowseList } from "../services/broadcastService";
// Loyihangizdagi sessiya/foydalanuvchi modelini yoki servisini ulang:
// import { User } from "../models/User";

export type PlanType = "free" | "pro" | "ultra";
export type TargetKind = "user" | "group" | "channel";

export interface BroadcastTarget {
  id: string;
  kind: TargetKind;
  title?: string;
}

interface TariffIntervalRule {
  maxSelectable: number;
  minIntervalSec: number;
  maxIntervalSec: number;
}

const TARIFF_RULES: Record<PlanType, TariffIntervalRule> = {
  free: { maxSelectable: 1, minIntervalSec: 600, maxIntervalSec: 3600 },
  pro: { maxSelectable: 10, minIntervalSec: 120, maxIntervalSec: 3600 },
  ultra: { maxSelectable: 25, minIntervalSec: 60, maxIntervalSec: 3600 },
};

const API_ID = Number(process.env.TG_API_ID || 0);
const API_HASH = String(process.env.TG_API_HASH || "");

function mapDialogsToTargets(dialogs: any[]): BroadcastTarget[] {
  const targets: BroadcastTarget[] = [];
  const seen = new Set<string>();

  for (const dialog of dialogs || []) {
    const entity = dialog?.entity;
    if (!entity) continue;

    if (entity.className === "User" || entity._ === "user") {
      if (entity.bot || entity.self) continue;
      const id = String(entity.id || "");
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const title =
        [entity.firstName, entity.lastName].filter(Boolean).join(" ").trim() ||
        (entity.username ? `@${entity.username}` : `Odam ${id}`);

      targets.push({ id, kind: "user", title });
    } else if (entity.className === "Channel" || entity._ === "channel") {
      const rawId = String(entity.id || "");
      const id = entity.username ? `@${entity.username}` : `-100${rawId}`;
      if (!id || seen.has(id)) continue;
      seen.add(id);

      const isGroup = Boolean(entity.megagroup || entity.gigagroup);
      targets.push({
        id,
        kind: isGroup ? "group" : "channel",
        title: entity.title || id,
      });
    } else if (entity.className === "Chat" || entity._ === "chat") {
      const id = `-${String(entity.id || "")}`;
      if (!id || seen.has(id)) continue;
      seen.add(id);

      targets.push({
        id,
        kind: "group",
        title: entity.title || id,
      });
    }
  }

  return targets;
}

async function getSessionStringForRequest(req: Request): Promise<string | null> {
  // Agar sessiya bazada yoki servisda saqlangan bo'lsa, shu yerda olib qaytaring:
  // const userId = (req as any).user?.id || (req as any).user?._id || req.body?.userId;
  // if (userId) {
  //   const user = await User.findById(userId).lean();
  //   if (user?.telegramSession || user?.sessionString) {
  //     return String(user.telegramSession || user.sessionString);
  //   }
  // }
  // const latestUser = await User.findOne({ telegramSession: { $exists: true, $ne: "" } }).lean();
  // if (latestUser?.telegramSession) {
  //   return String(latestUser.telegramSession);
  // }
  return null;
}

async function fetchTelegramTargetsByPeer(
  req: Request,
  sourcePeer: string
): Promise<{ items: BroadcastTarget[]; telegramConnected: boolean; errorMessage?: string }> {
  const sessionString = await getSessionStringForRequest(req);

  if (!sessionString) {
    return {
      items: [],
      telegramConnected: false,
      errorMessage: "Telegram akkaunt ulanmagan. Avval Telegram sessiyani ulang.",
    };
  }

  if (!API_ID || !API_HASH) {
    return {
      items: [],
      telegramConnected: false,
      errorMessage: "Serverda TG_API_ID yoki TG_API_HASH sozlanmagan.",
    };
  }

  const client = new TelegramClient(
    new StringSession(sessionString),
    API_ID,
    API_HASH,
    { connectionRetries: 2 }
  );

  try {
    await client.connect();
    const isAuthed = await client.isUserAuthorized();
    if (!isAuthed) {
      return {
        items: [],
        telegramConnected: false,
        errorMessage: "Telegram sessiya muddati tugagan yoki faol emas.",
      };
    }

    const dialogs = await client.getDialogs({ limit: 300 });
    const mapped = mapDialogsToTargets(dialogs);

    const query = sourcePeer.trim().toLowerCase();
    const filtered = !query
      ? mapped
      : mapped.filter(
          (item) =>
            item.id.toLowerCase().includes(query) ||
            (item.title || "").toLowerCase().includes(query) ||
            item.kind.toLowerCase().includes(query)
        );

    return {
      items: filtered,
      telegramConnected: true,
    };
  } catch (err) {
    return {
      items: [],
      telegramConnected: false,
      errorMessage:
        err instanceof Error
          ? `Telegram bilan ulanish xatosi: ${err.message}`
          : "Telegram dialoglarini olishda xatolik yuz berdi.",
    };
  } finally {
    try {
      await client.disconnect();
    } catch {
      // disconnect xatosini e'tiborsiz qoldiramiz
    }
  }
}

export async function browseBroadcastTargetsRoute(req: Request, res: Response) {
  try {
    const sourcePeer = String(req.body?.sourcePeer || req.body?.query || "").trim();
    const rawPlan = String(req.body?.plan || "free").toLowerCase();
    const plan: PlanType =
      rawPlan === "ultra" || rawPlan === "pro" || rawPlan === "free" ? rawPlan : "free";

    const rule: any = TARIFF_RULES[plan];
    const isUnlimited = plan === "ultra";

    const maxSelectable = isUnlimited
      ? Number.MAX_SAFE_INTEGER
      : Number(rule?.maxTargetsPerRun ?? 1);
    const maxImages = isUnlimited
      ? Number.MAX_SAFE_INTEGER
      : Number(rule?.maxImages ?? 1);
    const cooldownSec = Math.max(1, Math.round((rule?.cooldownMs ?? 60_000) / 1000));
    const minIntervalSec = isUnlimited ? 60 : cooldownSec;
    const maxIntervalSec = 3600;

    const { items, telegramConnected, errorMessage } = await fetchTelegramTargetsByPeer(
      req,
      sourcePeer
    );
    const result = buildSourceBrowseList(plan, sourcePeer || "all", items);

    return res.json({
      ...result,
      plan,
      telegramConnected,
      errorMessage,
      maxSelectable,
      maxImages,
      durationDays: rule?.durationDays,
      minIntervalSec,
      maxIntervalSec,
      items,
    });
  } catch (err) {
    return res.status(500).json({
      message:
        err instanceof Error ? err.message : "Telegram dialoglarini olishda xatolik",
    });
  }
}
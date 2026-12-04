import { Router, Response } from "express";
import mongoose from "mongoose";
import { requireAuth, AuthRequest } from "../middleware/auth";
import { User } from "../models/User";
import { TariffSetting } from "../models/TariffSetting";
import { PromoBanner } from "../models/PromoBanner";
import {
  TARIFF_RULES,
  refreshTariffRulesFromDb,
  setCachedTariffRule,
  getPlanExpiresAt,
} from "../config/tariffs";
import type { PlanType } from "../types/broadcast";

const router = Router();

router.use(requireAuth);

async function requireAdmin(req: AuthRequest, res: Response, next: () => void) {
  try {
    const dbUser = await User.findById(req.user?.id).select("role email").lean();
    const role = String(
      (dbUser as any)?.role || (req.user as any)?.role || ""
    ).toLowerCase();

    if (role !== "admin") {
      res.status(403).json({ error: "Faqat admin uchun ruxsat etilgan" });
      return;
    }
    next();
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
}

router.use(requireAdmin);

function isValidPlan(plan: string): plan is PlanType {
  return plan === "free" || plan === "pro" || plan === "ultra";
}

function normalizeMediaType(val: unknown): "none" | "image" | "gif" | "video" {
  const v = String(val || "none").trim().toLowerCase();
  if (v === "image" || v === "gif" || v === "video") return v;
  return "none";
}

function buildBannerPayload(body: Record<string, unknown>) {
  const mediaUrl = String(body?.mediaUrl ?? "").trim();
  const rawType = normalizeMediaType(body?.mediaType);
  const mediaType = mediaUrl ? (rawType === "none" ? "image" : rawType) : "none";

  return {
    enabled: body?.enabled === undefined ? true : Boolean(body.enabled),
    badge: String(body?.badge ?? "REKLAMA").trim().slice(0, 30),
    title: String(body?.title ?? "").trim().slice(0, 140),
    description: String(body?.description ?? "").trim().slice(0, 300),
    ctaText: String(body?.ctaText ?? "Batafsil").trim().slice(0, 40),
    ctaUrl: String(body?.ctaUrl ?? "").trim().slice(0, 300),
    mediaType,
    mediaUrl,
    order: Number.isFinite(Number(body?.order)) ? Number(body.order) : 0,
  };
}

// Barcha tarif sozlamalarini olish
router.get("/tariffs", async (_req: AuthRequest, res: Response) => {
  try {
    await refreshTariffRulesFromDb();
    const dbDocs = await TariffSetting.find().lean();
    const byPlan = new Map<string, any>();

    for (const d of dbDocs as any[]) {
      if (d?.plan) byPlan.set(String(d.plan).toLowerCase(), d);
    }

    const plans: PlanType[] = ["free", "pro", "ultra"];
    const tariffs = plans.map((plan) => {
      const base = TARIFF_RULES[plan];
      const saved = byPlan.get(plan);
      const cooldownMs = Number(saved?.cooldownMs ?? base.cooldownMs);

      return {
        plan,
        maxTargetsPerRun: Number(saved?.maxTargetsPerRun ?? base.maxTargetsPerRun),
        maxImages: Number(saved?.maxImages ?? base.maxImages),
        maxImageSizeMb: Number(saved?.maxImageSizeMb ?? base.maxImageSizeMb ?? 5),
        sendDelayMs: Number(saved?.sendDelayMs ?? base.sendDelayMs ?? 1500),
        cooldownMs,
        cooldownSec: Math.max(1, Math.round(cooldownMs / 1000)),
        durationDays: Number(saved?.durationDays ?? base.durationDays),
      };
    });

    res.json({ tariffs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Tarif sozlamalarini saqlash / yangilash
router.put("/tariffs/:plan", async (req: AuthRequest, res: Response) => {
  try {
    const plan = String(req.params.plan || "").trim().toLowerCase();
    if (!isValidPlan(plan)) {
      res.status(400).json({ error: "Noto'g'ri tarif nomi (free, pro, ultra)" });
      return;
    }

    const base = TARIFF_RULES[plan];
    const maxTargetsPerRun = Math.max(
      1,
      Number(req.body?.maxTargetsPerRun ?? base.maxTargetsPerRun)
    );
    const maxImages = Math.max(
      0,
      Number(req.body?.maxImages ?? base.maxImages)
    );
    const maxImageSizeMb = Math.max(
      0.5,
      Number(req.body?.maxImageSizeMb ?? base.maxImageSizeMb ?? 5)
    );
    const sendDelayMs = Math.max(
      0,
      Number(req.body?.sendDelayMs ?? base.sendDelayMs ?? 1500)
    );

    const cooldownSecRaw = req.body?.cooldownSec;
    const cooldownMs =
      cooldownSecRaw !== undefined
        ? Math.max(1000, Number(cooldownSecRaw) * 1000)
        : Math.max(1000, Number(req.body?.cooldownMs ?? base.cooldownMs));

    const durationDays = Math.max(
      1,
      Number(req.body?.durationDays ?? base.durationDays)
    );

    const updated = await TariffSetting.findOneAndUpdate(
      { plan },
      {
        $set: {
          plan,
          maxTargetsPerRun,
          maxImages,
          maxImageSizeMb,
          sendDelayMs,
          cooldownMs,
          durationDays,
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    ).lean();

    setCachedTariffRule(plan, {
      plan,
      maxTargetsPerRun,
      maxImages,
      maxImageSizeMb,
      maxImageSizeBytes: maxImageSizeMb * 1024 * 1024,
      sendDelayMs,
      cooldownMs,
      durationDays,
    } as any);

    res.json({
      ok: true,
      message: `${plan.toUpperCase()} tarif sozlamalari saqlandi`,
      tariff: updated,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Foydalanuvchilar ro'yxati
router.get("/users", async (_req: AuthRequest, res: Response) => {
  try {
    const users = await User.find({})
      .select("-password -passwordHash -tgSession -resetCode -resetCodeExpiresAt")
      .sort({ createdAt: -1 })
      .lean();
    res.json({ users });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Foydalanuvchi tarifini o'zgartirish
router.patch("/users/:id/plan", async (req: AuthRequest, res: Response) => {
  try {
    const plan = String(req.body?.plan || "").trim().toLowerCase();
    if (!isValidPlan(plan)) {
      res
        .status(400)
        .json({ error: "Noto'g'ri tarif (free, pro yoki ultra bo'lishi kerak)" });
      return;
    }

    const customDays = Number(req.body?.days);
    const planExpiresAt =
      plan === "free"
        ? null
        : Number.isFinite(customDays) && customDays > 0
          ? new Date(Date.now() + customDays * 24 * 60 * 60 * 1000)
          : getPlanExpiresAt(plan);

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: { plan, planExpiresAt } },
      { returnDocument: "after" }
    )
      .select("-password -passwordHash -tgSession -resetCode -resetCodeExpiresAt")
      .lean();

    if (!user) {
      res.status(404).json({ error: "Foydalanuvchi topilmadi" });
      return;
    }

    res.json({
      ok: true,
      message:
        plan === "free"
          ? "Tarif FREE holatiga o'tkazildi"
          : `Foydalanuvchi tarifi ${plan.toUpperCase()} ga yangilandi`,
      user,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Foydalanuvchining tarifini o'chirish (FREE ga qaytarish)
router.delete("/users/:id/plan", async (req: AuthRequest, res: Response) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { $set: { plan: "free", planExpiresAt: null } },
      { returnDocument: "after" }
    )
      .select("-password -passwordHash -tgSession -resetCode -resetCodeExpiresAt")
      .lean();

    if (!user) {
      res.status(404).json({ error: "Foydalanuvchi topilmadi" });
      return;
    }

    res.json({
      ok: true,
      message: "Foydalanuvchi tarifi o'chirildi va FREE holatiga qaytarildi",
      user,
    });
  } catch (err: any) {
    console.error("DELETE /admin/users/:id/plan xatosi:", err);
    res.status(500).json({ error: "Tarifni o'chirishda xatolik" });
  }
});

// Foydalanuvchini o'chirish
router.delete("/users/:id", async (req: AuthRequest, res: Response) => {
  try {
    const currentUserId = String(req.user?.id || "");
    if (currentUserId && currentUserId === String(req.params.id)) {
      res
        .status(400)
        .json({ error: "O'zingizning admin akkauntingizni o'chira olmaysiz" });
      return;
    }

    const deleted = await User.findByIdAndDelete(req.params.id)
      .select("_id name email")
      .lean();

    if (!deleted) {
      res.status(404).json({ error: "Foydalanuvchi topilmadi" });
      return;
    }

    res.json({
      ok: true,
      message: "Foydalanuvchi o'chirildi",
      user: deleted,
    });
  } catch (err: any) {
    console.error("DELETE /admin/users/:id xatosi:", err);
    res.status(500).json({ error: "Foydalanuvchini o'chirishda xatolik" });
  }
});

// Barcha bannerlarni olish (admin)
router.get("/promo-banners", async (_req: AuthRequest, res: Response) => {
  try {
    const banners = await PromoBanner.find({})
      .sort({ order: 1, createdAt: -1 })
      .lean();
    res.json({ banners });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Yangi banner yaratish (admin)
router.post("/promo-banners", async (req: AuthRequest, res: Response) => {
  try {
    const payload = buildBannerPayload(req.body || {});
    if (!payload.title) {
      res.status(400).json({ error: "Banner sarlavhasini kiriting" });
      return;
    }

    const created = await PromoBanner.create(payload);
    res.status(201).json({
      ok: true,
      message: "Reklama banneri qo'shildi",
      banner: created,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ID bo'yicha bannerni tahrirlash (admin)
router.put("/promo-banners/:id", async (req: AuthRequest, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ error: "Noto'g'ri banner ID" });
      return;
    }

    const payload = buildBannerPayload(req.body || {});
    if (payload.enabled && !payload.title) {
      res.status(400).json({ error: "Faol banner uchun sarlavha kiriting" });
      return;
    }

    const updated = await PromoBanner.findByIdAndUpdate(
      req.params.id,
      { $set: payload },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      res.status(404).json({ error: "Banner topilmadi" });
      return;
    }

    res.json({
      ok: true,
      message: "Reklama banneri yangilandi",
      banner: updated,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ID bo'yicha bannerni o'chirish (admin)
router.delete("/promo-banners/:id", async (req: AuthRequest, res: Response) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ error: "Noto'g'ri banner ID" });
      return;
    }

    const deleted = await PromoBanner.findByIdAndDelete(req.params.id).lean();
    if (!deleted) {
      res.status(404).json({ error: "Banner topilmadi" });
      return;
    }

    res.json({
      ok: true,
      message: "Banner o'chirildi",
      id: req.params.id,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Eski /promo-banner endpointi bilan moslik (key ishlatilmaydi)
router.get("/promo-banner", async (_req: AuthRequest, res: Response) => {
  try {
    const banners = await PromoBanner.find({})
      .sort({ order: 1, createdAt: -1 })
      .lean();
    res.json({
      banners,
      banner: banners[0] || {
        enabled: false,
        badge: "REKLAMA",
        title: "",
        description: "",
        ctaText: "",
        ctaUrl: "",
        mediaType: "none",
        mediaUrl: "",
        order: 0,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/promo-banner", async (req: AuthRequest, res: Response) => {
  try {
    const payload = buildBannerPayload(req.body || {});
    if (payload.enabled && !payload.title) {
      res.status(400).json({ error: "Banner faol bo'lishi uchun sarlavha kiriting" });
      return;
    }

    const id = String(req.body?._id || req.body?.id || "").trim();
    const target =
      id && mongoose.isValidObjectId(id)
        ? await PromoBanner.findById(id)
        : await PromoBanner.findOne({}).sort({ order: 1, createdAt: -1 });

    const banner = target
      ? await PromoBanner.findByIdAndUpdate(
          target._id,
          { $set: payload },
          { new: true, runValidators: true }
        ).lean()
      : await PromoBanner.create(payload);

    res.json({
      ok: true,
      message: "Reklama banneri saqlandi",
      banner,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
// Bir nechta bannerni birdan yuklash (admin)
router.post("/promo-banners/bulk", async (req: AuthRequest, res: Response) => {
  try {
    const rawList = Array.isArray(req.body?.banners)
      ? req.body.banners
      : Array.isArray(req.body)
        ? req.body
        : [];

    if (rawList.length === 0) {
      res.status(400).json({ error: "Kamida bitta banner yuboring" });
      return;
    }

    const payloads = rawList.map((item: Record<string, unknown>, idx: number) => {
      const built = buildBannerPayload(item || {});
      return {
        ...built,
        order:
          item?.order !== undefined && Number.isFinite(Number(item.order))
            ? Number(item.order)
            : idx,
      };
    });

    const invalidIndex = payloads.findIndex((p: { enabled: any; title: any; }) => p.enabled && !p.title);
    if (invalidIndex !== -1) {
      res.status(400).json({
        error: `${invalidIndex + 1}-banner faol bo'lishi uchun sarlavha kiriting`,
      });
      return;
    }

    const created = await PromoBanner.insertMany(payloads);
    res.status(201).json({
      ok: true,
      message: `${created.length} ta reklama banneri qo'shildi`,
      banners: created,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
export default router;
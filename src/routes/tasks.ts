import { Router } from "express";
import multer from "multer";
import { requireAuth, AuthRequest } from "../middleware/auth";
import { Task } from "../models/Task";
import { startTaskRunner, stopTaskRunner } from "../services/runner";
import { TARIFF_RULES } from "../config/tariffs";
import { uploadFilesToCloudinary } from "../config/cloudinaryUpload";
import type { PlanType } from "../types/broadcast";

const router = Router();
router.use(requireAuth);

const ALLOWED_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const uploadTaskImages = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_MIME.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Faqat rasm fayllari (JPG, PNG, WEBP, GIF) yuklash mumkin"));
    }
  },
});

function resolveUserPlan(req: AuthRequest): PlanType {
  const raw = String((req.user as any)?.plan || "free").trim().toLowerCase();
  if (raw === "ultra" || raw === "vip") return "ultra";
  if (raw === "pro") return "pro";
  return "free";
}

function getMaxImagesForPlan(plan: PlanType): number {
  if (plan === "ultra") return Number.MAX_SAFE_INTEGER;
  const val = Number((TARIFF_RULES as any)?.[plan]?.maxImages);
  return Number.isFinite(val) && val > 0 ? Math.floor(val) : 1;
}

function getMinIntervalSecForPlan(plan: PlanType): number {
  if (plan === "ultra") return 60;
  const rule = (TARIFF_RULES as any)?.[plan];
  const fromCooldownSec =
    typeof rule?.cooldownMs === "number" && rule.cooldownMs > 0
      ? Math.max(1, Math.round(rule.cooldownMs / 1000))
      : 120;
  return fromCooldownSec;
}

export const PLAN_EXPIRED_MESSAGE = "Tarif tugadi, boshqa sotvoling";

export function isPlanExpired(req: AuthRequest): boolean {
  const anyUser = (req.user || {}) as Record<string, unknown>;

  const expiresRaw =
    anyUser.planExpiresAt ??
    anyUser.expiresAt ??
    anyUser.subscriptionExpiresAt ??
    anyUser.plan_expires_at ??
    anyUser.expires_at ??
    null;

  if (!expiresRaw) {
    return false;
  }

  const expiresTime = new Date(String(expiresRaw)).getTime();
  if (Number.isNaN(expiresTime)) {
    return false;
  }

  return expiresTime <= Date.now();
}

function parseBooleanFlag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const clean = value.trim().toLowerCase();
    if (clean === "true" || clean === "1") return true;
    if (clean === "false" || clean === "0") return false;
  }
  return undefined;
}

function handleTaskImagesUpload(req: AuthRequest, res: any, next: any) {
  const plan = resolveUserPlan(req);
  const maxImages = getMaxImagesForPlan(plan);
  const displayLimit = plan === "ultra" ? "cheklovsiz" : `${maxImages} ta`;

  const uploader =
    plan === "ultra"
      ? uploadTaskImages.array("images")
      : uploadTaskImages.array("images", maxImages);

  uploader(req, res, (err: any) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_FILE_COUNT") {
        const msg = `Rasm limiti ko‘payib ketdi! Tarif bo‘yicha maksimal limit: ${displayLimit}.`;
        res.status(400).json({ error: msg, message: msg, maxImages });
        return;
      }
      const msg = err.message || "Fayl yuklashda xatolik";
      res.status(400).json({ error: msg, message: msg });
      return;
    }
    if (err) {
      res.status(400).json({ error: err.message || "Fayl yuklashda xatolik", message: err.message });
      return;
    }
    next();
  });
}

router.get("/", async (req: AuthRequest, res) => {
  const tasks = await Task.find({ userId: req.user!.id }).sort({ createdAt: -1 });
  res.json({ tasks });
});

router.post("/", handleTaskImagesUpload, async (req: AuthRequest, res) => {
  try {
    const { title, groupId, message, intervalSec, targets } = req.body;

    if (isPlanExpired(req)) {
      res.status(403).json({
        error: PLAN_EXPIRED_MESSAGE,
        message: PLAN_EXPIRED_MESSAGE,
        code: "PLAN_EXPIRED",
      });
      return;
    }

    const userPlan = resolveUserPlan(req);
    const rule = (TARIFF_RULES as any)?.[userPlan] || {};

    let parsedTargets: Array<{ id: string; kind?: string; title?: string }> = [];
    if (targets) {
      try {
        const raw = typeof targets === "string" ? JSON.parse(targets) : targets;
        if (Array.isArray(raw)) {
          parsedTargets = raw.filter((t) => t && t.id);
        }
      } catch {
        parsedTargets = [];
      }
    }

    if (userPlan !== "ultra" && rule.maxTargetsPerRun && parsedTargets.length > rule.maxTargetsPerRun) {
      parsedTargets = parsedTargets.slice(0, rule.maxTargetsPerRun);
    }

    const effectiveGroupId =
      String(groupId || "").trim() || String(parsedTargets[0]?.id || "");

    if (!effectiveGroupId || !message) {
      res.status(400).json({ error: "groupId va message majburiy" });
      return;
    }

    const activeCount = await Task.countDocuments({
      userId: req.user!.id,
      isActive: true,
    });

    if (userPlan === "free" && activeCount >= 1) {
      res.status(403).json({
        error: "FREE tarifda faqat 1 ta faol vazifa ishlaydi. PRO yoki ULTRA tarifga o'ting.",
      });
      return;
    }

    const minInterval = getMinIntervalSecForPlan(userPlan);
    const safeInterval = Math.max(Number(intervalSec) || minInterval, minInterval);

    const files = Array.isArray(req.files)
      ? (req.files as Express.Multer.File[])
      : [];
    const imageUrls = await uploadFilesToCloudinary(files, "tg-poster/tasks");

    const task = await Task.create({
      userId: req.user!.id,
      ...(title ? { title: String(title) } : {}),
      groupId: effectiveGroupId,
      message: String(message),
      imagePath: imageUrls[0] || null,
      images: imageUrls,
      targets: parsedTargets,
      intervalSec: safeInterval,
      isActive: true,
    } as any);

    startTaskRunner(task);
    res.status(201).json({ task });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/:id", handleTaskImagesUpload, async (req: AuthRequest, res) => {
  try {
    const existing = await Task.findOne({
      _id: req.params.id,
      userId: req.user!.id,
    });
    if (!existing) {
      res.status(404).json({ error: "Vazifa topilmadi" });
      return;
    }

    const userPlan = resolveUserPlan(req);
    const rule = (TARIFF_RULES as any)?.[userPlan] || {};
    const minInterval = getMinIntervalSecForPlan(userPlan);

    const updateData: Record<string, any> = {};

    const parsedActive = parseBooleanFlag(req.body.isActive);
    if (parsedActive !== undefined) {
      if (parsedActive === true && isPlanExpired(req)) {
        res.status(403).json({
          error: PLAN_EXPIRED_MESSAGE,
          message: PLAN_EXPIRED_MESSAGE,
          code: "PLAN_EXPIRED",
        });
        return;
      }
      updateData.isActive = parsedActive;
    }

    if (req.body.title !== undefined) {
      updateData.title = String(req.body.title).trim();
    }

    if (req.body.message !== undefined) {
      const cleanMsg = String(req.body.message).trim();
      if (!cleanMsg) {
        res.status(400).json({ error: "E'lon matni bo'sh bo'lmasligi kerak" });
        return;
      }
      updateData.message = cleanMsg;
    }

    if (req.body.intervalSec !== undefined) {
      updateData.intervalSec = Math.max(
        Number(req.body.intervalSec) || minInterval,
        minInterval
      );
    }

    if (req.body.targets !== undefined) {
      let parsedTargets: Array<{ id: string; kind?: string; title?: string }> = [];
      try {
        const raw =
          typeof req.body.targets === "string"
            ? JSON.parse(req.body.targets)
            : req.body.targets;
        if (Array.isArray(raw)) {
          parsedTargets = raw.filter((t) => t && t.id);
        }
      } catch {
        parsedTargets = [];
      }
      if (userPlan !== "ultra" && rule.maxTargetsPerRun && parsedTargets.length > rule.maxTargetsPerRun) {
        parsedTargets = parsedTargets.slice(0, rule.maxTargetsPerRun);
      }
      updateData.targets = parsedTargets;
      if (parsedTargets[0]?.id) {
        updateData.groupId = String(parsedTargets[0].id);
      }
    } else if (req.body.groupId !== undefined && String(req.body.groupId).trim()) {
      updateData.groupId = String(req.body.groupId).trim();
    }

    const files = Array.isArray(req.files)
      ? (req.files as Express.Multer.File[])
      : [];
    if (files.length > 0) {
      const newImageUrls = await uploadFilesToCloudinary(files, "tg-poster/tasks");
      updateData.images = newImageUrls;
      updateData.imagePath = newImageUrls[0] || null;
    }

    const updatedTask = await Task.findOneAndUpdate(
      { _id: req.params.id, userId: req.user!.id },
      { $set: updateData },
      { returnDocument: "after" }
    );

    if (updatedTask) {
      if (updatedTask.isActive) {
        startTaskRunner(updatedTask);
      } else {
        stopTaskRunner(String(updatedTask._id));
      }
    }

    res.json({ ok: true, task: updatedTask });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/stop", async (req: AuthRequest, res) => {
  const task = await Task.findOneAndUpdate(
    { _id: req.params.id, userId: req.user!.id },
    { isActive: false },
    { returnDocument: "after" }
  );
  if (!task) {
    res.status(404).json({ error: "Vazifa topilmadi" });
    return;
  }
  stopTaskRunner(String(task._id));
  res.json({ ok: true, task });
});

router.delete("/:id", async (req: AuthRequest, res) => {
  try {
    const deleted = await Task.findOneAndDelete({
      _id: req.params.id,
      userId: req.user!.id,
    });
    if (!deleted) {
      res.status(404).json({ error: "Vazifa topilmadi" });
      return;
    }
    stopTaskRunner(String(deleted._id));
    res.json({ ok: true, id: req.params.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
import multer from "multer";
import type { Request } from "express";
import { TARIFF_RULES } from "../config/tariffs"; // import yo'lini loyihangizga moslang

const DEFAULT_MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB fallback
const ULTRA_DEFAULT_MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB fallback

const ALLOWED_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const memoryStorage = multer.memoryStorage();

function resolvePlanFromReq(req: Request): "free" | "pro" | "ultra" {
  const anyReq = req as any;
  const rawPlan = String(anyReq?.user?.plan || "free").trim().toLowerCase();
  if (rawPlan === "ultra" || rawPlan === "vip") return "ultra";
  if (rawPlan === "pro") return "pro";
  return "free";
}

export function getMaxFileSizeBytesByPlan(plan: "free" | "pro" | "ultra"): number {
  const rule: any = TARIFF_RULES?.[plan];
  if (plan === "ultra") {
    return Number(rule?.maxFileSizeBytes) || ULTRA_DEFAULT_MAX_FILE_SIZE_BYTES;
  }
  if (typeof rule?.maxFileSizeBytes === "number" && rule.maxFileSizeBytes > 0) {
    return rule.maxFileSizeBytes;
  }
  if (typeof rule?.maxFileSizeMb === "number" && rule.maxFileSizeMb > 0) {
    return rule.maxFileSizeMb * 1024 * 1024;
  }
  return DEFAULT_MAX_FILE_SIZE_BYTES;
}

function imageFileFilter(
  _req: Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback
) {
  if (ALLOWED_IMAGE_MIME.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Faqat rasm fayllari (JPG, PNG, WEBP, GIF) yuklash mumkin"));
  }
}

export function createUploadImageForRequest(req: Request) {
  const plan = resolvePlanFromReq(req);
  const maxFileSize = getMaxFileSizeBytesByPlan(plan);
  const maxFiles = TARIFF_RULES?.[plan]?.maxImages ?? 10;

  return multer({
    storage: memoryStorage,
    fileFilter: imageFileFilter,
    limits: {
      fileSize: maxFileSize,
      ...(plan !== "ultra" ? { files: maxFiles } : {}),
    },
  });
}

// Mavjud importlar buzilmasligi uchun standart eksport:
export const uploadImage = multer({
  storage: memoryStorage,
  fileFilter: imageFileFilter,
  limits: { fileSize: DEFAULT_MAX_FILE_SIZE_BYTES },
});
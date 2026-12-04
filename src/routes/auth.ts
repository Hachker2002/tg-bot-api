import { Router } from "express";
import crypto from "crypto";
import nodemailer from "nodemailer";
import { User } from "../models/User";
import {
    hashPassword,
    verifyPassword,
    signToken,
    requireAuth,
    AuthRequest,
} from "../middleware/auth";
import {
    TARIFF_RULES,
    getTariffRule,
    getPlanExpiresAt,
    isPlanExpired,
} from "../config/tariffs";
import type { PlanType } from "../types/broadcast";

const router = Router();

function normalizePlan(raw?: string | null): PlanType {
    const p = String(raw || "free").trim().toLowerCase();
    if (p === "ultra" || p === "vip") return "ultra";
    if (p === "pro") return "pro";
    return "free";
}

async function syncExpiredPlan(userDoc: any) {
    if (!userDoc) return userDoc;
    const plan = normalizePlan(userDoc.plan);

    if (plan !== "free" && isPlanExpired(userDoc.planExpiresAt)) {
        userDoc.plan = "free";
        userDoc.planExpiresAt = getPlanExpiresAt("free");
        await userDoc.save();
    }
    return userDoc;
}

function buildUserPayload(user: any) {
    const plan = normalizePlan(user.plan);
    const tariffRule = getTariffRule(plan);
    return {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        plan,
        planExpiresAt: user.planExpiresAt,
        tariffRule,
        tariffs: TARIFF_RULES,
    };
}

async function sendResetEmail(toEmail: string, code: string) {
    const host = process.env.SMTP_HOST?.trim();
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.replace(/\s+/g, "");

    console.log("SMTP DEBUG:", { host, port, user, passLength: pass?.length });

    if (!host || !user || !pass) {
        console.log(`[RESET CODE] ${toEmail} uchun tasdiqlash kodi: ${code}`);
        return;
    }

    const transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass },
    });

    await transporter.verify();
    await transporter.sendMail({
        from: `"Elon Joyla" <${process.env.SMTP_FROM?.trim() || user}>`,
        to: toEmail,
        subject: "Parolni tiklash kodi",
        text: `Parolni tiklash uchun tasdiqlash kodingiz: ${code}. Kod 10 daqiqa amal qiladi.`,
        html: `<p>Parolni tiklash uchun tasdiqlash kodingiz:</p><h2>${code}</h2><p>Kod 10 daqiqa amal qiladi.</p>`,
    });
}

// Ro'yxatdan o'tish: POST /api/auth/register
router.post("/register", async (req, res) => {
    try {
        const name = String(req.body?.name || "").trim();
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");

        if (!email || !password) {
            res.status(400).json({ error: "Email va parol majburiy" });
            return;
        }

        if (password.length < 6) {
            res.status(400).json({ error: "Parol kamida 6 ta belgidan iborat bo'lsin" });
            return;
        }

        const existing = await User.findOne({ email });
        if (existing) {
            res.status(409).json({ error: "Bu email allaqachon ro'yxatdan o'tgan" });
            return;
        }

        const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
        const isAdmin = Boolean(adminEmail && email === adminEmail);
        const plan: PlanType = isAdmin ? "ultra" : "free";

        const created: any = await User.create({
            name: name || email.split("@")[0],
            email,
            passwordHash: hashPassword(password),
            role: isAdmin ? "admin" : "user",
            plan: plan as any,
            planExpiresAt: getPlanExpiresAt(plan),
        });

        const token = signToken({
            id: String(created._id),
            role: isAdmin ? "admin" : "user",
        });

        res.status(201).json({
            token,
            user: buildUserPayload(created),
        });
    } catch (err) {
        console.error("Register xatosi:", err);
        res.status(500).json({ error: "Ro'yxatdan o'tishda xatolik yuz berdi" });
    }
});

// 1. Emailga 6 xonali kod yuborish: POST /api/auth/forgot-password
router.post("/forgot-password", async (req, res) => {
    try {
        const normalizedEmail = String(req.body?.email || "").toLowerCase().trim();
        if (!normalizedEmail) {
            res.status(400).json({ error: "Emailni kiriting" });
            return;
        }

        const user: any = await User.findOne({ email: normalizedEmail });
        if (!user) {
            res.status(404).json({ error: "Bu email bilan foydalanuvchi topilmadi" });
            return;
        }

        const code = String(crypto.randomInt(100000, 999999));
        user.resetCode = code;
        user.resetCodeExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
        await user.save();

        await sendResetEmail(normalizedEmail, code);
        res.json({
            ok: true,
            message: "Tasdiqlash kodi emailingizga yuborildi",
        });
    } catch (err: any) {
        console.error("Forgot password xatosi:", err);
        res.status(500).json({ error: err?.message || "Kod yuborishda xatolik" });
    }
});

// 2. Kodni tekshirib, yangi parolga almashtirish: POST /api/auth/reset-password
router.post("/reset-password", async (req, res) => {
    try {
        const normalizedEmail = String(req.body?.email || "").toLowerCase().trim();
        const code = String(req.body?.code || "").trim();
        const newPassword = String(req.body?.newPassword || "");

        if (!normalizedEmail || !code || !newPassword) {
            res.status(400).json({ error: "Email, tasdiqlash kodi va yangi parol majburiy" });
            return;
        }

        if (newPassword.length < 6) {
            res.status(400).json({ error: "Yangi parol kamida 6 ta belgidan iborat bo'lishi kerak" });
            return;
        }

        const user: any = await User.findOne({ email: normalizedEmail });
        if (!user) {
            res.status(404).json({ error: "Foydalanuvchi topilmadi" });
            return;
        }

        const savedCode = String(user.resetCode || "");
        const expiresAt = user.resetCodeExpiresAt
            ? new Date(user.resetCodeExpiresAt).getTime()
            : 0;

        if (!savedCode || savedCode !== code) {
            res.status(400).json({ error: "Tasdiqlash kodi noto'g'ri" });
            return;
        }

        if (!expiresAt || expiresAt <= Date.now()) {
            res.status(400).json({ error: "Kodning amal qilish muddati tugagan" });
            return;
        }

        user.passwordHash = hashPassword(newPassword);
        user.resetCode = null;
        user.resetCodeExpiresAt = null;
        await user.save();

        res.json({
            ok: true,
            message: "Parol muvaffaqiyatli yangilandi",
        });
    } catch (err: any) {
        console.error("Reset password xatosi:", err);
        res.status(500).json({ error: err?.message || "Parolni yangilashda xatolik" });
    }
});

// Kirish: POST /api/auth/login
router.post("/login", async (req, res) => {
    try {
        const email = String(req.body?.email || "").trim().toLowerCase();
        const password = String(req.body?.password || "");

        if (!email || !password) {
            res.status(400).json({ error: "Email va parol kiriting" });
            return;
        }

        const user: any = await User.findOne({ email });
        if (!user) {
            res.status(401).json({ error: "Email yoki parol noto'g'ri" });
            return;
        }

        const storedHash = String(user.passwordHash || user.password || "");
        const valid = verifyPassword(password, storedHash);
        if (!valid) {
            res.status(401).json({ error: "Email yoki parol noto'g'ri" });
            return;
        }

        const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
        if (adminEmail && email === adminEmail && user.role !== "admin") {
            user.role = "admin";
            user.plan = "ultra";
            user.planExpiresAt = getPlanExpiresAt("ultra");
            await user.save();
        }

        await syncExpiredPlan(user);

        const role: "user" | "admin" = user.role === "admin" ? "admin" : "user";
        const token = signToken({
            id: String(user._id),
            role,
        });

        res.json({
            token,
            user: buildUserPayload(user),
        });
    } catch (err) {
        console.error("Login xatosi:", err);
        res.status(500).json({ error: "Kirishda xatolik yuz berdi" });
    }
});

// Joriy foydalanuvchi: GET /api/auth/me
router.get("/me", requireAuth, async (req: AuthRequest, res) => {
    try {
        const userId = req.user?.id;
        if (!userId) {
            res.status(401).json({ error: "Avtorizatsiya talab qilinadi" });
            return;
        }

        const user: any = await User.findById(userId);
        if (!user) {
            res.status(404).json({ error: "Foydalanuvchi topilmadi" });
            return;
        }

        await syncExpiredPlan(user);

        res.json({
            user: buildUserPayload(user),
        });
    } catch (err) {
        console.error("Get me xatosi:", err);
        res.status(500).json({ error: "Foydalanuvchi ma'lumotini olishda xato" });
    }
});

export default router;
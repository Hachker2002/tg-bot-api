import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { User } from "../models/User";

export type UserPlan = "free" | "pro" | "ultra";

export interface AuthRequest extends Request {
    user?: {
        id: string;
        role: "user" | "admin";
        plan: UserPlan;
    };
}

function getJwtSecret(): string {
    return process.env.JWT_SECRET || "dev_secret_key";
}

function normalizeRole(raw?: unknown): "user" | "admin" {
    return raw === "admin" ? "admin" : "user";
}

function normalizePlan(raw?: unknown): UserPlan {
    const p = String(raw || "free").trim().toLowerCase();
    if (p === "ultra" || p === "vip") return "ultra";
    if (p === "pro") return "pro";
    return "free";
}

export function hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(password, salt, 64).toString("hex");
    return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
    const [salt, key] = storedHash.split(":");
    if (!salt || !key) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(key, "hex");
    if (derived.length !== keyBuf.length) return false;
    return crypto.timingSafeEqual(derived, keyBuf);
}

export function signToken(payload: { id: string; role: "user" | "admin" }): string {
    return jwt.sign(payload, getJwtSecret(), { expiresIn: "7d" });
}

export async function requireAuth(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): Promise<void> {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) {
        res.status(401).json({ error: "Token topilmadi" });
        return;
    }

    let decoded: { id?: string };
    try {
        decoded = jwt.verify(token, getJwtSecret()) as { id?: string };
    } catch {
        res.status(401).json({ error: "Token yaroqsiz" });
        return;
    }

    if (!decoded?.id) {
        res.status(401).json({ error: "Token yaroqsiz" });
        return;
    }

    try {
        const dbUser: any = await User.findById(decoded.id);
        if (!dbUser) {
            res.status(401).json({ error: "Foydalanuvchi topilmadi" });
            return;
        }

        let effectivePlan: UserPlan = normalizePlan(dbUser.plan);
        if (
            effectivePlan !== "free" &&
            dbUser.planExpiresAt &&
            new Date(dbUser.planExpiresAt).getTime() <= Date.now()
        ) {
            dbUser.plan = "free";
            dbUser.planExpiresAt = null;
            await dbUser.save();
            effectivePlan = "free";
        }

        req.user = {
            id: String(dbUser._id),
            role: normalizeRole(dbUser.role),
            plan: effectivePlan,
        };
        next();
    } catch (err) {
        console.error("Auth tekshiruv xatosi:", err);
        res.status(500).json({ error: "Avtorizatsiyani tekshirishda xato" });
    }
}

export function requireAdmin(
    req: AuthRequest,
    res: Response,
    next: NextFunction
): void {
    if (req.user?.role !== "admin") {
        res.status(403).json({ error: "Faqat admin kira oladi" });
        return;
    }
    next();
}
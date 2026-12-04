import { Router } from "express";
import { Api } from "telegram";
import { requireAuth, AuthRequest } from "../middleware/auth";
import { User } from "../models/User";
import { getAccountDialogs, makeTgClient } from "../services/runner";
import { TARIFF_RULES } from "../config/tariffs"; // loyihadagi yo'liga moslang

const router = Router();
router.use(requireAuth);

const MAX_MESSAGES_LIMIT = 50;
const DEFAULT_MESSAGES_LIMIT = 25;
const MEDIA_CACHE_TTL_MS = 10 * 60 * 1000;

interface PendingAuth {
    apiId: number;
    apiHash: string;
    phone: string;
    phoneCodeHash: string;
    sessionString: string;
}

const pendingMap = new Map<string, PendingAuth>();
const mediaCache = new Map<string, { expiresAt: number; dataUrl: string }>();

function resolvePlan(raw?: string | null): "free" | "pro" | "ultra" {
    const p = String(raw || "free").trim().toLowerCase();
    if (p === "ultra" || p === "vip") return "ultra";
    if (p === "pro") return "pro";
    return "free";
}

function formatTgError(err: any, fallback: string): { status: number; message: string } {
    const raw = String(err?.errorMessage || err?.message || "");
    if (raw.includes("TIMEOUT")) {
        return {
            status: 408,
            message: "Telegram serveriga ulanish vaqti tugadi (TIMEOUT). Internet/VPN holatini tekshiring.",
        };
    }
    return {
        status: 400,
        message: raw || fallback,
    };
}

function parsePeerId(rawId: string): string | number {
    const trimmed = String(rawId || "").trim();
    if (/^-?\d+$/.test(trimmed)) {
        const asNum = Number(trimmed);
        return Number.isSafeInteger(asNum) ? asNum : trimmed;
    }
    return trimmed;
}

async function resolveTelegramPeer(client: any, dialogId: string, username?: string) {
    const cleanUsername = String(username || "").replace(/^@+/, "").trim();
    if (cleanUsername) {
        try {
            return await client.getInputEntity(cleanUsername);
        } catch {
            // username orqali topilmasa ID bilan davom etamiz
        }
    }

    const parsed = parsePeerId(dialogId);
    try {
        return await client.getInputEntity(parsed as any);
    } catch {
        // Entity keshda bo'lmasa, dialoglarni tortib qayta urinib ko'ramiz
        await client.getDialogs({ limit: 100 }).catch(() => {});
        return await client.getInputEntity(parsed as any);
    }
}

async function getCachedPhotoDataUrl(
    client: any,
    dialogId: string,
    msg: any
): Promise<string | undefined> {
    const cacheKey = `${dialogId}:${String(msg?.id ?? "")}`;
    const now = Date.now();
    const cached = mediaCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
        return cached.dataUrl;
    }

    try {
        const downloaded = await client.downloadMedia(msg, {});
        if (Buffer.isBuffer(downloaded) && downloaded.length > 0) {
            const dataUrl = `data:image/jpeg;base64,${downloaded.toString("base64")}`;
            mediaCache.set(cacheKey, { expiresAt: now + MEDIA_CACHE_TTL_MS, dataUrl });
            return dataUrl;
        }
    } catch {
        // rasm yuklanmasa placeholder qoladi
    }
    return undefined;
}

async function fetchDialogMessagesFromTelegram(params: {
    apiId: number;
    apiHash: string;
    sessionString: string;
    dialogId: string;
    username?: string;
    limit: number;
    beforeId?: number;
    offset: number;
}) {
    const { apiId, apiHash, sessionString, dialogId, username, limit, beforeId, offset } = params;
    const client = makeTgClient(apiId, apiHash, sessionString);

    try {
        await client.connect();
        const entity = await resolveTelegramPeer(client, dialogId, username);

        const rawMsgs = await client.getMessages(entity, {
            limit,
            ...(beforeId ? { maxId: beforeId } : { addOffset: offset }),
        });

        const list = Array.isArray(rawMsgs) ? rawMsgs : [];
        // Telegram odatda eng yangidan eskiga qaytaradi -> eski -> yangi tartibga o'tkazamiz
        const ordered = [...list].reverse();

        const result = [];
        for (let idx = 0; idx < ordered.length; idx++) {
            const m: any = ordered[idx];
            const hasPhoto = Boolean(m?.photo || m?.media?.photo);
            const hasVideo = Boolean(
                m?.video ||
                (m?.document &&
                    Array.isArray(m.document.attributes) &&
                    m.document.attributes.some((a: any) => a?.className === "DocumentAttributeVideo"))
            );

            const type = hasVideo ? "video" : hasPhoto ? "image" : "text";
            const text = String(m?.message ?? m?.text ?? "");
            const dateSec = Number(m?.date || 0);
            const time = dateSec
                ? new Date(dateSec * 1000).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                  })
                : "Bugun";

            const mediaUrl = hasPhoto
                ? await getCachedPhotoDataUrl(client, dialogId, m)
                : undefined;

            result.push({
                id: String(m?.id ?? `${dialogId}_${idx}`),
                type,
                text,
                mediaUrl,
                time,
                outgoing: Boolean(m?.out),
            });
        }

        return result;
    } finally {
        await client.disconnect().catch(() => {});
    }
}

router.get("/dialogs/:dialogId/messages", async (req: AuthRequest, res) => {
    try {
        const dialogId = String(req.params.dialogId || "").trim();
        if (!dialogId) {
            return res.status(400).json({ message: "dialogId majburiy" });
        }

        const username = String(req.query.username || "").trim();

        const rawLimit = Number(req.query.limit);
        const limit = Number.isFinite(rawLimit)
            ? Math.min(Math.max(Math.floor(rawLimit), 1), MAX_MESSAGES_LIMIT)
            : DEFAULT_MESSAGES_LIMIT;

        const beforeIdRaw = req.query.beforeId ? Number(req.query.beforeId) : undefined;
        const beforeId =
            typeof beforeIdRaw === "number" && Number.isFinite(beforeIdRaw) && beforeIdRaw > 0
                ? Math.floor(beforeIdRaw)
                : undefined;

        const rawOffset = Number(req.query.offset);
        const offset =
            !beforeId && Number.isFinite(rawOffset) && rawOffset >= 0
                ? Math.floor(rawOffset)
                : 0;

        const dbUser = await User.findById(req.user!.id);
        const sessionString = String(dbUser?.tgSession || "").trim();
        const apiId = Number(dbUser?.tgApiId || 0);
        const apiHash = String(dbUser?.tgApiHash || "").trim();

        if (!sessionString || !apiId || !apiHash) {
            return res.status(400).json({
                message: "Telegram akkaunt ulanmagan. Avval akkauntni ulang.",
                needConnect: true,
            });
        }

        const messages = await fetchDialogMessagesFromTelegram({
            apiId,
            apiHash,
            sessionString,
            dialogId,
            username,
            limit,
            beforeId,
            offset,
        });

        const hasMore = messages.length >= limit;

        return res.json({
            ok: true,
            messages,
            hasMore,
            limit,
        });
    } catch (err: any) {
        const formatted = formatTgError(err, "Xabarlarni olishda xatolik");
        return res.status(formatted.status).json({
            error: formatted.message,
            message: formatted.message,
        });
    }
});

router.get("/status", async (req: AuthRequest, res) => {
    try {
        const dbUser = await User.findById(req.user!.id);
        const hasSession = Boolean(String(dbUser?.tgSession || "").trim());
        const hasApi =
            Boolean(dbUser?.tgApiId) && Boolean(String(dbUser?.tgApiHash || "").trim());

        const plan = resolvePlan((dbUser as any)?.plan);

        res.json({
            ok: true,
            connected: hasSession && hasApi,
            phone: (dbUser as any)?.tgPhone || null,
            apiId: dbUser?.tgApiId || null,
            hasApiHash: hasApi,
            plan,
            planExpiresAt: (dbUser as any)?.planExpiresAt || null,
            tariffRule: TARIFF_RULES[plan],
        });
    } catch (err: any) {
        res.status(500).json({ error: err?.message || "Status olishda xato" });
    }
});

router.post("/send-code", async (req: AuthRequest, res) => {
    let client: ReturnType<typeof makeTgClient> | null = null;
    try {
        const { apiId, apiHash, phone } = req.body;
        const numericId = Number(apiId);
        const cleanHash = String(apiHash || "").trim();
        const cleanPhone = String(phone || "").trim();

        if (!numericId || !cleanHash || !cleanPhone) {
            res.status(400).json({
                error: "apiId, apiHash va phone majburiy",
                message: "apiId, apiHash va phone majburiy",
            });
            return;
        }

        client = makeTgClient(numericId, cleanHash, "");
        await client.connect();

        const sent = await client.sendCode(
            { apiId: numericId, apiHash: cleanHash },
            cleanPhone
        );

        const sessionString = String((client.session as any)?.save?.() || "").trim();
        await client.disconnect().catch(() => {});

        const loginKey = `${req.user!.id}-${Date.now()}`;
        pendingMap.set(loginKey, {
            apiId: numericId,
            apiHash: cleanHash,
            phone: cleanPhone,
            phoneCodeHash: sent.phoneCodeHash,
            sessionString,
        });

        setTimeout(() => pendingMap.delete(loginKey), 10 * 60 * 1000);

        res.json({
            ok: true,
            loginKey,
            phoneCodeHash: sent.phoneCodeHash,
            message: "Kod Telegramga yuborildi",
        });
    } catch (err: any) {
        if (client) await client.disconnect().catch(() => {});
        const formatted = formatTgError(err, "Kod yuborishda xato");
        res.status(formatted.status).json({ error: formatted.message, message: formatted.message });
    }
});

router.post("/verify-code", async (req: AuthRequest, res) => {
    let client: ReturnType<typeof makeTgClient> | null = null;
    try {
        const { loginKey, code, password } = req.body;
        const pending = pendingMap.get(loginKey);
        if (!pending) {
            res.status(400).json({
                error: "Kod sessiyasi eskirgan, qayta yuboring",
                message: "Kod sessiyasi eskirgan, qayta yuboring",
            });
            return;
        }

        client = makeTgClient(
            pending.apiId,
            pending.apiHash,
            pending.sessionString
        );
        await client.connect();

        try {
            await client.invoke(
                new Api.auth.SignIn({
                    phoneNumber: pending.phone,
                    phoneCodeHash: pending.phoneCodeHash,
                    phoneCode: String(code).trim(),
                })
            );
        } catch (err: any) {
            const msg = String(err?.errorMessage || err?.message || "");
            console.log("[/verify-code] SignIn catch:", msg);

            if (msg.includes("SESSION_PASSWORD_NEEDED")) {
                const cleanPassword = String(password || "");
                if (!cleanPassword) {
                    await client.disconnect().catch(() => {});
                    res.status(200).json({
                        ok: false,
                        needPassword: true,
                        error: "2FA parolni kiriting",
                        message: "2FA parolni kiriting",
                    });
                    return;
                }

                const srp = await client.invoke(new Api.account.GetPassword());
                const passwordModule: any = await import("telegram/Password");
                const computeCheckFn =
                    passwordModule.computeCheck || passwordModule.default?.computeCheck;
                if (typeof computeCheckFn !== "function") {
                    throw new Error("telegram/Password ichida computeCheck topilmadi");
                }
                const passwordCheck = await computeCheckFn(srp, cleanPassword);
                await client.invoke(new Api.auth.CheckPassword({ password: passwordCheck }));
                console.log("[/verify-code] 2FA parol muvaffaqiyatli tasdiqlandi");
            } else {
                await client.disconnect().catch(() => {});
                throw err;
            }
        }

        const finalSession = String((client.session as any)?.save?.() || "").trim();
        console.log("[/verify-code] finalSession uzunligi:", finalSession.length);

        await client.disconnect().catch(() => {});
        pendingMap.delete(loginKey);

        if (!finalSession) {
            res.status(400).json({
                error: "Sessiya saqlanmadi (finalSession bo'sh)",
                message: "Sessiya saqlanmadi (finalSession bo'sh)",
            });
            return;
        }

        await User.findByIdAndUpdate(req.user!.id, {
            tgApiId: pending.apiId,
            tgApiHash: pending.apiHash,
            tgSession: finalSession,
            tgPhone: pending.phone,
        });

        res.json({
            ok: true,
            connected: true,
            message: "Telegram akkaunt muvaffaqiyatli ulandi",
        });
    } catch (err: any) {
        console.error("[/verify-code] xato:", err);
        if (client) await client.disconnect().catch(() => {});
        const formatted = formatTgError(err, "Tasdiqlashda xato");
        res.status(formatted.status).json({ error: formatted.message, message: formatted.message });
    }
});

router.post("/disconnect", async (req: AuthRequest, res) => {
    try {
        await User.findByIdAndUpdate(req.user!.id, {
            tgApiId: null,
            tgApiHash: "",
            tgSession: "",
            tgPhone: "",
        });
        res.json({ ok: true, message: "Telegram akkaunt uzildi" });
    } catch (err: any) {
        res.status(500).json({ error: err?.message || "Uzishda xato" });
    }
});

async function handleFetchDialogs(req: AuthRequest, res: any) {
    try {
        const dbUser = await User.findById(req.user!.id);
        const body = req.body || {};
        const query = req.query || {};

        const sessionString = String(body.sessionString ?? dbUser?.tgSession ?? "").trim();
        if (!sessionString) {
            const msg = "Telegram akkaunt ulanmagan. Avval akkauntni ulang.";
            res.status(400).json({ error: msg, message: msg, needConnect: true });
            return;
        }

        const rawApiId = body.apiId ?? body.api_id ?? query.apiId ?? dbUser?.tgApiId;
        const rawApiHash = body.apiHash ?? body.api_hash ?? query.apiHash ?? dbUser?.tgApiHash;
        const apiId = Number(rawApiId || 0);
        const apiHash = String(rawApiHash || "").trim();

        if (!apiId || !apiHash) {
            const msg = "API ID va API Hash saqlanmagan. Telegramni qayta ulang.";
            res.status(400).json({ error: msg, message: msg, needConnect: true });
            return;
        }

        if (dbUser && (dbUser.tgApiId !== apiId || dbUser.tgApiHash !== apiHash)) {
            await User.findByIdAndUpdate(req.user!.id, {
                tgApiId: apiId,
                tgApiHash: apiHash,
            });
        }

        const data = await getAccountDialogs({ apiId, apiHash, sessionString });
        res.json({ ok: true, ...data });
    } catch (err: any) {
        const formatted = formatTgError(err, "Dialoglarni olishda xato");
        res.status(formatted.status).json({ error: formatted.message, message: formatted.message });
    }
}

router.post("/dialogs", handleFetchDialogs);
router.get("/dialogs", handleFetchDialogs);

export default router;
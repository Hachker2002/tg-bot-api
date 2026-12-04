import fs from "fs";
import path from "path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import { CustomFile } from "telegram/client/uploads";
import { Task, ITask } from "../models/Task";
import { User } from "../models/User";
import { getTariffRule, isPlanExpired } from "../config/tariffs";

const activeTimers = new Map<string, NodeJS.Timeout>();
const activeWaiters = new Map<string, NodeJS.Timeout>();
const runningTasks = new Set<string>();

export interface NormalizedDialog {
    id: string;
    title: string;
    username: string | null;
    type: "group" | "supergroup" | "channel" | "user";
}

async function urlToCustomFile(url: string, index = 0): Promise<CustomFile> {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Rasmni yuklab bo'lmadi (${res.status}): ${url}`);
    }
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const contentType = String(res.headers.get("content-type") || "image/jpeg").toLowerCase();
    const ext = contentType.includes("png")
        ? "png"
        : contentType.includes("webp")
            ? "webp"
            : contentType.includes("gif")
                ? "gif"
                : "jpg";

    return new CustomFile(`post-${index + 1}.${ext}`, buffer.length, "", buffer);
}

async function resolveTaskMediaFiles(
    task: any,
    maxImages: number
): Promise<CustomFile[]> {
    if (maxImages <= 0) return [];

    const rawList: string[] =
        Array.isArray(task?.images) && task.images.length > 0
            ? task.images
            : Array.isArray(task?.imagePaths) && task.imagePaths.length > 0
                ? task.imagePaths
                : task?.imagePath
                    ? [task.imagePath]
                    : [];

    const selected = rawList
        .map((p) => String(p ?? "").trim())
        .filter(Boolean)
        .slice(0, maxImages);

    const uploadsRoot = path.resolve(process.cwd(), "uploads");
    const result: CustomFile[] = [];

    for (let i = 0; i < selected.length; i++) {
        const item = selected[i];

        if (/^https?:\/\//i.test(item)) {
            const file = await urlToCustomFile(item, i);
            result.push(file);
            continue;
        }

        const clean = item.replace(/\\/g, "/").replace(/^\/+/, "");
        const rel = clean.startsWith("uploads/") ? clean.slice("uploads/".length) : clean;
        const fullPath = path.resolve(uploadsRoot, rel);

        const isInsideUploads =
            fullPath.startsWith(uploadsRoot + path.sep) || fullPath === uploadsRoot;

        if (isInsideUploads && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
            const buffer = await fs.promises.readFile(fullPath);
            result.push(new CustomFile(path.basename(fullPath), buffer.length, fullPath, buffer));
        }
    }

    return result;
}

function extractTaskTargets(task: any, maxTargetsPerRun: number): string[] {
    if (maxTargetsPerRun <= 0) return [];

    const list: string[] = [];

    if (Array.isArray(task?.targets)) {
        for (const item of task.targets) {
            const val =
                typeof item === "string"
                    ? item.trim()
                    : String(item?.id ?? item?.chatId ?? item?.peerId ?? "").trim();
            if (val) list.push(val);
        }
    }

    if (list.length === 0 && task?.groupId) {
        const fallback = String(task.groupId).trim();
        if (fallback) list.push(fallback);
    }

    return Array.from(new Set(list)).slice(0, maxTargetsPerRun);
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePeer(targetId: string): string | number {
    const trimmed = targetId.trim();
    if (/^-?\d+$/.test(trimmed)) {
        const asNumber = Number(trimmed);
        if (Number.isSafeInteger(asNumber)) {
            return asNumber;
        }
    }
    return trimmed;
}

export function makeTgClient(
    apiId: number,
    apiHash: string,
    sessionString = "",
    options?: { noUpdates?: boolean }
): TelegramClient {
    const client = new TelegramClient(
        new StringSession(sessionString),
        apiId,
        apiHash,
        {
            connectionRetries: 4,
            retryDelay: 500,
            timeout: 20,
            autoReconnect: false,
        }
    );

    if (options?.noUpdates) {
        const anyClient = client as unknown as {
            _updateLoop?: () => Promise<void>;
            addEventHandler?: (...args: unknown[]) => void;
        };
        anyClient._updateLoop = async () => {};
    }

    client._errorHandler = async (err: Error) => {
        const msg = String(err?.message || "");
        if (msg.includes("TIMEOUT")) {
            return;
        }
        console.error("GramJS client xatosi:", msg || err);
    };

    return client;
}

async function safeConnect(client: TelegramClient): Promise<void> {
    await client.connect();
}

async function safeDisconnect(client: TelegramClient): Promise<void> {
    try {
        await client.disconnect();
    } catch {
        // ignore
    }
    try {
        const anyClient = client as unknown as { destroy?: () => Promise<void> | void };
        if (typeof anyClient.destroy === "function") {
            await anyClient.destroy();
        }
    } catch {
        // ignore
    }
}

function scheduleFloodWaitRetry(taskId: string, seconds: number): void {
    const waitMs = (Math.max(Number(seconds) || 0, 1) + 5) * 1000;
    console.warn(`FloodWait (${seconds}s) task ${taskId} uchun, ${Math.round(waitMs / 1000)}s kutiladi`);
    stopTaskRunner(taskId);

    const waiter = setTimeout(async () => {
        activeWaiters.delete(taskId);
        try {
            const freshTask = await Task.findById(taskId);
            if (freshTask && freshTask.isActive) {
                await startTaskRunner(freshTask);
            }
        } catch (err) {
            console.error(`Task ${taskId} FloodWait dan keyin tiklanmadi:`, err);
        }
    }, waitMs);

    activeWaiters.set(taskId, waiter);
}

export async function getAccountDialogs(params: {
    apiId: number;
    apiHash: string;
    sessionString: string;
}) {
    const client = makeTgClient(params.apiId, params.apiHash, params.sessionString, {
        noUpdates: true,
    });
    await safeConnect(client);

    try {
        const rawDialogs = await Promise.race([
            client.getDialogs({ limit: 100 }),
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("getDialogs vaqti tugadi (TIMEOUT)")), 15000)
            ),
        ]);

        const channels: Array<{ id: string; title: string; username?: string }> = [];
        const groups: Array<{ id: string; title: string; username?: string }> = [];
        const users: Array<{ id: string; name: string; username?: string }> = [];
        const dialogs: NormalizedDialog[] = [];

        for (const d of rawDialogs) {
            try {
                const entity: any = d.entity;
                const id = String(d.id ?? "");
                if (!id) continue;

                const username = entity?.username ? String(entity.username) : null;

                if (d.isChannel) {
                    if (entity?.broadcast) {
                        const title = d.title || entity?.title || "Nomsiz kanal";
                        channels.push({ id, title, username: username || undefined });
                        dialogs.push({ id, title, username, type: "channel" });
                    } else {
                        const title = d.title || entity?.title || "Nomsiz superguruh";
                        groups.push({ id, title, username: username || undefined });
                        dialogs.push({ id, title, username, type: "supergroup" });
                    }
                } else if (d.isGroup) {
                    const title = d.title || entity?.title || "Nomsiz guruh";
                    groups.push({ id, title, username: username || undefined });
                    dialogs.push({ id, title, username, type: "group" });
                } else if (d.isUser && !entity?.bot) {
                    const name =
                        [entity?.firstName, entity?.lastName].filter(Boolean).join(" ").trim() ||
                        entity?.username ||
                        "Noma'lum";
                    users.push({ id, name, username: username || undefined });
                    dialogs.push({ id, title: name, username, type: "user" });
                }
            } catch {
                // Bitta dialogda xato bo'lsa, qolganlarini o'qish davom etadi
            }
        }

        return {
            dialogs,
            channels,
            groups,
            users,
        };
    } finally {
        await safeDisconnect(client);
    }
}

async function sendToSingleTarget(
    client: TelegramClient,
    targetId: string,
    message: string,
    files: CustomFile[]
): Promise<void> {
    const peer = normalizePeer(targetId);
    const text = String(message ?? "");

    if (files.length > 1) {
        await client.sendMessage(peer, {
            message: text,
            file: files,
            forceDocument: false,
        });
    } else if (files.length === 1) {
        await client.sendMessage(peer, {
            message: text,
            file: files[0],
            forceDocument: false,
        });
    } else {
        await client.sendMessage(peer, {
            message: text,
        });
    }
}

async function executeTaskOnce(taskId: string): Promise<void> {
    if (runningTasks.has(taskId)) {
        return;
    }
    runningTasks.add(taskId);

    try {
        const task: any = await Task.findById(taskId);
        if (!task || !task.isActive) return;

        const owner: any = await User.findById(task.userId);
        if (!owner) {
            console.warn(`Task ${taskId}: foydalanuvchi topilmadi`);
            return;
        }

        const rule = getTariffRule(owner.plan);

        if (isPlanExpired(owner.planExpiresAt)) {
            console.warn(`Task ${taskId}: foydalanuvchi (${owner._id}) tarifi muddati tugagan`);
            stopTaskRunner(taskId);
            await Task.findByIdAndUpdate(taskId, { isActive: false });
            return;
        }

        if (task.lastSentAt) {
            const elapsedMs = Date.now() - new Date(task.lastSentAt).getTime();
            if (elapsedMs < rule.cooldownMs) {
                const remainSec = Math.ceil((rule.cooldownMs - elapsedMs) / 1000);
                console.info(`Task ${taskId}: tarif cooldown hali tugamagan (${remainSec}s qoldi)`);
                return;
            }
        }

        const apiId = Number(owner?.tgApiId || 0);
        const apiHash = String(owner?.tgApiHash || "").trim();
        const sessionString = String(owner?.tgSession || "").trim();

        if (!apiId || !apiHash || !sessionString) {
            console.warn(`Task ${taskId}: Telegram sessiya ulanmagan`);
            return;
        }

        const targetsToSend = extractTaskTargets(task, rule.maxTargetsPerRun);
        if (targetsToSend.length === 0) {
            console.warn(`Task ${taskId}: yuborish uchun manzil topilmadi`);
            return;
        }

        const client = makeTgClient(apiId, apiHash, sessionString, {
            noUpdates: true,
        });

        try {
            await safeConnect(client);
            const files = await resolveTaskMediaFiles(task, rule.maxImages);
            let sentCount = 0;

            for (let i = 0; i < targetsToSend.length; i++) {
                const targetId = targetsToSend[i];
                try {
                    await sendToSingleTarget(client, targetId, task.message, files);
                    sentCount++;
                } catch (err: any) {
                    if (err?.seconds) {
                        scheduleFloodWaitRetry(taskId, Number(err.seconds));
                        return;
                    }
                    console.error(`Task ${taskId} (${targetId}) yuborish xatosi:`, err?.message || err);
                }

                if (i < targetsToSend.length - 1) {
                    await sleep(700);
                }
            }

            if (sentCount > 0) {
                await Task.findByIdAndUpdate(taskId, { lastSentAt: new Date() });
            }
        } catch (err: any) {
            if (err?.seconds) {
                scheduleFloodWaitRetry(taskId, Number(err.seconds));
            } else {
                console.error(`Task ${taskId} xatosi:`, err?.message || err);
            }
        } finally {
            await safeDisconnect(client);
        }
    } finally {
        runningTasks.delete(taskId);
    }
}

export async function startTaskRunner(task: ITask): Promise<void> {
    const id = String(task._id);
    stopTaskRunner(id);

    if (!task.isActive) return;

    const owner: any = await User.findById(task.userId);
    const rule = getTariffRule(owner?.plan);

    const requestedMs = Math.max(Number((task as any).intervalSec) || 0, 60) * 1000;
    const delayMs = Math.max(requestedMs, rule.cooldownMs);

    void executeTaskOnce(id);
    const timer = setInterval(() => {
        void executeTaskOnce(id);
    }, delayMs);

    activeTimers.set(id, timer);
}

export function stopTaskRunner(taskId: string): void {
    const existingTimer = activeTimers.get(taskId);
    if (existingTimer) {
        clearInterval(existingTimer);
        activeTimers.delete(taskId);
    }

    const existingWaiter = activeWaiters.get(taskId);
    if (existingWaiter) {
        clearTimeout(existingWaiter);
        activeWaiters.delete(taskId);
    }
}

export async function restoreActiveTasks(): Promise<void> {
    const tasks = await Task.find({ isActive: true });
    for (const t of tasks) {
        await startTaskRunner(t);
    }
    console.log(`${tasks.length} ta faol vazifa qayta ishga tushirildi`);
}
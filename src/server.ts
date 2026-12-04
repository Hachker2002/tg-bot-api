import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import { connectDB } from "./config/db";
import { User } from "./models/User";
import { PromoBanner } from "./models/PromoBanner";
import authRoutes from "./routes/auth";
import adminRoutes from "./routes/admin";
import telegramRoutes from "./routes/telegram";
import taskRoutes from "./routes/tasks";
import { browseBroadcastTargetsRoute } from "./routes/broadcastRoute";
import { restoreActiveTasks } from "./services/runner";
import { refreshTariffRulesFromDb } from "./config/tariffs";
import { startPlanExpiryWatcher } from "./services/planExpiry";

dotenv.config();

const app = express();
app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ limit: "15mb", extended: true }));
// Ruxsat berilgan domenlar
const allowedOrigins = [
  "https://elon-joyla.netlify.app",
  "https://elonjoylatg.vercel.app",
  "http://localhost:5173",
  "http://localhost:4173",
  ...(process.env.CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
];

// Vercel preview domenlari (elonjoylatg-xxxx.vercel.app)
const vercelPreview = /^https:\/\/elonjoylatg[a-z0-9-]*\.vercel\.app$/;

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin) || vercelPreview.test(origin)) {
        callback(null, true);
      } else {
        console.warn("CORS rad etildi:", origin);
        callback(null, false);
      }
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({ limit: "25mb" }));
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

async function ensureDefaultAdmin(): Promise<void> {
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!adminEmail) return;

  await User.updateOne(
    { email: adminEmail },
    {
      $set: {
        role: "admin",
        plan: "ultra",
        planExpiresAt: null,
      },
    }
  );
}

// Barcha foydalanuvchilar uchun faol reklama banneri
app.get("/api/promo-banner", async (_req, res) => {
  try {
    const doc = await PromoBanner.findOne({ key: "global" }).lean();
    if (!doc || !(doc as any).enabled) {
      res.json({ banner: null });
      return;
    }

    const rawMediaType = String((doc as any).mediaType || "none").toLowerCase();
    const mediaType =
      rawMediaType === "image" || rawMediaType === "video" ? rawMediaType : "none";

    res.json({
      banner: {
        enabled: Boolean((doc as any).enabled),
        badge: String((doc as any).badge || ""),
        title: String((doc as any).title || ""),
        description: String((doc as any).description || ""),
        ctaText: String((doc as any).ctaText || ""),
        ctaUrl: String((doc as any).ctaUrl || ""),
        mediaType,
        mediaUrl: String((doc as any).mediaUrl || ""),
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Bannerni yuklashda xatolik" });
  }
});

app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/telegram", telegramRoutes);
app.use("/api/tasks", taskRoutes);
app.post("/api/broadcast/browse", browseBroadcastTargetsRoute);

const port = Number(process.env.PORT) || 4000;

connectDB()
  .then(async () => {
    await refreshTariffRulesFromDb();
    await ensureDefaultAdmin();
    startPlanExpiryWatcher();
    await restoreActiveTasks();

    app.listen(port, () => {
      console.log(`Backend http://localhost:${port} da ishga tushdi`);
    });
  })
  .catch((err) => {
    console.error("Serverni ishga tushirishda xato:", err);
    process.exit(1);
  });
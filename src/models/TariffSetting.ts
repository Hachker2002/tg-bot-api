import mongoose, { Schema, Document } from "mongoose";
import type { PlanType } from "../types/broadcast";

export interface ITariffSetting extends Document {
  plan: PlanType;
  maxTargetsPerRun: number;
  maxImages: number;
  maxImageSizeMb: number;
  sendDelayMs: number;
  cooldownMs: number;
  durationDays: number;
  updatedAt: Date;
}

const TariffSettingSchema = new Schema<ITariffSetting>(
  {
    plan: {
      type: String,
      enum: ["free", "pro", "ultra"],
      required: true,
      unique: true,
    },
    maxTargetsPerRun: { type: Number, required: true, min: 1 },
    maxImages: { type: Number, required: true, min: 0 },
    maxImageSizeMb: { type: Number, required: true, min: 0.5 },
    sendDelayMs: { type: Number, required: true, min: 0 },
    cooldownMs: { type: Number, required: true, min: 1000 },
    durationDays: { type: Number, required: true, min: 1 },
  },
  { timestamps: true }
);

export const TariffSetting =
  mongoose.models.TariffSetting ||
  mongoose.model<ITariffSetting>("TariffSetting", TariffSettingSchema);
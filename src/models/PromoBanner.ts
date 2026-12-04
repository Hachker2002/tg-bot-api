import mongoose, { Schema, Document } from "mongoose";

export interface IPromoBanner extends Document {
  enabled: boolean;
  badge: string;
  title: string;
  description: string;
  ctaText: string;
  ctaUrl: string;
  mediaType: "none" | "image" | "gif" | "video";
  mediaUrl: string;
  order: number;
}

const PromoBannerSchema = new Schema<IPromoBanner>(
  {
    enabled: { type: Boolean, default: true },
    badge: { type: String, default: "REKLAMA" },
   title: {
  type: String,
  trim: true,
  required: function (this: any) {
    return this.enabled === true;
  },
},
    description: { type: String, default: "" },
    ctaText: { type: String, default: "Batafsil" },
    ctaUrl: { type: String, default: "" },
    mediaType: {
      type: String,
      enum: ["none", "image", "gif", "video"],
      default: "none",
    },
    mediaUrl: { type: String, default: "" },
    order: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const PromoBanner =
  mongoose.models.PromoBanner ||
  mongoose.model<IPromoBanner>("PromoBanner", PromoBannerSchema);
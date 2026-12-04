import mongoose, { Schema, Document } from "mongoose";

export interface ITaskTarget {
    id: string;
    kind?: string;
    title?: string;
}

export interface ITask extends Document {
    userId: mongoose.Types.ObjectId;
    title?: string;
    groupId: string;
    message: string;
    imagePath: string | null;
    images: string[];
    targets?: ITaskTarget[];
    intervalSec: number;
    isActive: boolean;
    lastSentAt: Date | null;
    createdAt: Date;
}

const TaskSchema = new Schema<ITask>(
    {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        title: { type: String, default: "" },
        groupId: { type: String, required: true },
        message: { type: String, required: true },
        imagePath: { type: String, default: null },
        images: { type: [String], default: [] },
        targets: { type: [Schema.Types.Mixed], default: [] },
        intervalSec: { type: Number, default: 180 },
        isActive: { type: Boolean, default: true },
        lastSentAt: { type: Date, default: null },
    },
    { timestamps: true }
);

export const Task = mongoose.model<ITask>("Task", TaskSchema);
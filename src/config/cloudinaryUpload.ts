import { v2 as cloudinary, UploadApiResponse } from "cloudinary";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "yqj2jzrs",
  api_key: process.env.CLOUDINARY_API_KEY || "782662573453369",
  api_secret: process.env.CLOUDINARY_API_SECRET || "PHGSNOdyba06oF2NAtZTCxy2GMk",
  secure: true,
});

export function uploadBufferToCloudinary(
  buffer: Buffer,
  options: { folder?: string; resourceType?: "image" | "video" | "auto" } = {}
): Promise<UploadApiResponse> {
  const folder = options.folder || "tg-poster/tasks";
  const resource_type = options.resourceType || "image";

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type,
      },
      (error, result) => {
        if (error || !result) {
          reject(error || new Error("Cloudinary yuklashda xatolik yuz berdi"));
          return;
        }
        resolve(result);
      }
    );

    stream.end(buffer);
  });
}

export async function uploadFilesToCloudinary(
  files: Express.Multer.File[],
  folder = "tg-poster/tasks"
): Promise<string[]> {
  if (!Array.isArray(files) || files.length === 0) return [];

  const uploaded = await Promise.all(
    files.map((file) =>
      uploadBufferToCloudinary(file.buffer, {
        folder,
        resourceType: "image",
      })
    )
  );

  return uploaded
    .map((item) => item.secure_url)
    .filter((url): url is string => Boolean(url));
}

export { cloudinary };
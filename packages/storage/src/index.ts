import { fileTypeFromFile } from "file-type";
import { StorageError } from "./local.ts";
export * from "./local.ts";
export const allowedUploadMimeTypes = new Set([
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/tiff", "image/gif",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "audio/mpeg", "audio/wav", "audio/x-wav", "audio/ogg", "audio/flac", "audio/x-flac", "audio/x-m4a", "audio/mp4", "audio/webm",
  "video/mp4", "video/webm", "video/quicktime",
]);
export async function detectAllowedMime(path: string) {
  const type = await fileTypeFromFile(path);
  if (!type || !allowedUploadMimeTypes.has(type.mime)) throw new StorageError("FILE_TYPE_NOT_SUPPORTED");
  return type.mime;
}

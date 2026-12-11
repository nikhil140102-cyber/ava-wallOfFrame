import "server-only";
import { and, count, eq, inArray, isNull, lt } from "drizzle-orm";
import { db, schema as s } from "@/db";
import { stripImageMetadata } from "./image-privacy";
import { withinRateLimit } from "./security";

// Post photos are stored in the database (they're resized in the browser first, so they stay small).
// No local disk is needed, which is what makes the app work on Vercel and other serverless hosts.
// Vercel limits a request to 4.5 MB, so uploads are capped at 4 MB.
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_PER_POST = 4;
// Stops one person from filling the database with uploads they never post.
const MAX_PER_MINUTE = 12; // uploads a minute per person
const MAX_UNPOSTED = 20; // photos a person may hold that aren't attached to a post or memory yet
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** Checks the file's first bytes, so a renamed file can't pretend to be an image. */
function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (buf.subarray(0, 6).toString() === "GIF87a" || buf.subarray(0, 6).toString() === "GIF89a") return "image/gif";
  return null;
}

export async function saveUpload(file, uploaderId, dims = {}) {
  if (!file || typeof file.arrayBuffer !== "function") throw new Error("Choose a photo to upload.");
  if (file.size > MAX_BYTES) throw new Error("That photo is over 4 MB. Try a smaller one.");
  // Rate limit: too many uploads in a minute (counted atomically so a burst can't slip through),
  // or too many photos still waiting to be posted.
  if (!(await withinRateLimit(uploaderId, "upload", MAX_PER_MINUTE)))
    throw new Error("You're uploading very fast — wait a minute and try again.");
  const unposted = await db
    .select({ n: count() })
    .from(s.postImages)
    .where(and(eq(s.postImages.uploaderId, uploaderId), isNull(s.postImages.postId), isNull(s.postImages.memoryId)))
    .get();
  if (Number(unposted?.n ?? 0) >= MAX_UNPOSTED)
    throw new Error("You have several photos waiting — post or remove them before adding more.");
  const raw = Buffer.from(await file.arrayBuffer());
  // Checked on the real bytes too — the browser's size claim can't be trusted.
  if (raw.length > MAX_BYTES) throw new Error("That photo is over 4 MB. Try a smaller one.");
  if (raw.length < 16) throw new Error("Only JPG, PNG, WebP or GIF photos can be added.");
  const mime = sniff(raw);
  if (!mime) throw new Error("Only JPG, PNG, WebP or GIF photos can be added.");
  // Remove GPS location, camera details and other hidden data before saving.
  const buf = stripImageMetadata(raw, mime);
  const id = crypto.randomUUID();
  const width = Math.max(0, Math.min(20000, Number(dims.width) || 0));
  const height = Math.max(0, Math.min(20000, Number(dims.height) || 0));
  await db
    .insert(s.postImages)
    .values({ id, uploaderId, fileName: `${id}.${EXT[mime]}`, mime, data: buf, width, height, size: buf.length });
  // Tidy up uploads that were never posted (older than a day).
  cleanupOrphans().catch(() => {});
  return { id, url: `/api/uploads/${id}`, width, height };
}

/** Attach the uploader's own unposted photos to a post, in the order given. */
export async function attachImages(postId, ids, uploaderId) {
  const list = [...new Set(ids ?? [])].slice(0, MAX_PER_POST);
  if (!list.length) return;
  const rows = await db
    .select({ id: s.postImages.id })
    .from(s.postImages)
    .where(and(inArray(s.postImages.id, list), eq(s.postImages.uploaderId, uploaderId), isNull(s.postImages.postId)));
  if (rows.length !== list.length) throw new Error("One of the photos couldn't be found — please add it again.");
  for (const [i, id] of list.entries()) await db.update(s.postImages).set({ postId, position: i }).where(eq(s.postImages.id, id));
}

export async function removeImagesFor(postId) {
  await db.delete(s.postImages).where(eq(s.postImages.postId, postId));
}

/** Remove one unposted upload (the × on a thumbnail). */
export async function removeUpload(id, uploaderId) {
  await db.delete(s.postImages).where(and(eq(s.postImages.id, id), eq(s.postImages.uploaderId, uploaderId), isNull(s.postImages.postId)));
}

export async function cleanupOrphans() {
  const cutoff = new Date(Date.now() - 86_400_000);
  await db.delete(s.postImages).where(and(isNull(s.postImages.postId), isNull(s.postImages.memoryId), lt(s.postImages.createdAt, cutoff)));
}

/** Link one of the uploader's own unposted photos to a Memory Wall moment (and optionally a feed post). */
export async function attachMemoryImage(imageId, memoryId, uploaderId, postId = null) {
  const row = await db
    .select({ id: s.postImages.id })
    .from(s.postImages)
    .where(
      and(eq(s.postImages.id, imageId), eq(s.postImages.uploaderId, uploaderId), isNull(s.postImages.postId), isNull(s.postImages.memoryId))
    )
    .get();
  if (!row) throw new Error("That photo couldn't be found — please add it again.");
  await db.update(s.postImages).set({ memoryId, postId }).where(eq(s.postImages.id, imageId));
}

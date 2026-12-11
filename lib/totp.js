import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sessionSecret } from "./session-token";

// Two-step sign-in with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).
// Standard TOTP (RFC 6238): 6 digits, 30-second steps, SHA-1. The shared secret is stored encrypted.

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str)
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random secret (160 bits), as base32 — what people type in if they can't scan the QR code. */
export const newTotpSecret = () => base32Encode(randomBytes(20));

function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

/** Code for "now" (used by tests). */
export const totpNow = (secret, at = Date.now()) => hotp(secret, Math.floor(at / 30_000));

/** True if `code` matches now, or 30 seconds either side (phone clocks drift). */
export function verifyTotp(secret, code, at = Date.now()) {
  const c = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  const step = Math.floor(at / 30_000);
  return [-1, 0, 1].some((d) => timingSafeEqual(Buffer.from(hotp(secret, step + d)), Buffer.from(c)));
}

export const otpauthUrl = (secret, email) =>
  `otpauth://totp/${encodeURIComponent(`Wall of Frames:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("Wall of Frames")}&algorithm=SHA1&digits=6&period=30`;

// ---- encrypted at rest (AES-256-GCM, key derived from SESSION_SECRET)
const key = () =>
  createHash("sha256")
    .update(Buffer.concat([Buffer.from(sessionSecret()), Buffer.from(":totp")]))
    .digest();

export function sealSecret(secret) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return `v1.${iv.toString("base64url")}.${c.getAuthTag().toString("base64url")}.${enc.toString("base64url")}`;
}

export function openSecret(sealed) {
  try {
    const [v, iv, tag, enc] = String(sealed).split(".");
    if (v !== "v1") return null;
    const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(enc, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

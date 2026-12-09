import crypto from "crypto";

const ENC_PREFIX = "enc:v1:";
const ALGORITHM = "aes-256-gcm";

export function isDedicatedEncryptionKeyConfigured(): boolean {
  return Boolean(process.env.DATA_ENCRYPTION_KEY && process.env.DATA_ENCRYPTION_KEY.trim().length >= 32);
}

function getEncryptionKey(): Buffer {
  const raw = (process.env.DATA_ENCRYPTION_KEY || "").trim();
  if (raw) {
    // 64-character hex string -> 32 bytes
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    // Base64 encoded 32-byte key
    const b64 = Buffer.from(raw, "base64");
    if (b64.length === 32) {
      return b64;
    }
    // Derive 32-byte key deterministically if custom passphrase provided
    return crypto.createHash("sha256").update(raw).digest();
  }

  // Fallback derived from JWT_SECRET so local dev never crashes before key setup
  const fallback = process.env.JWT_SECRET || "dev-fallback-encryption-key-change-me";
  return crypto.createHash("sha256").update(`aes-key:${fallback}`).digest();
}

export function encryptSensitiveField(plainText: string): string {
  const clean = String(plainText ?? "");
  if (!clean) return "";
  if (clean.startsWith(ENC_PREFIX)) return clean;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

/**
 * Decrypts AES-256-GCM ciphertext.
 * Graceful fallback: legacy unencrypted rows (without `enc:v1:` prefix) are returned as-is.
 */
export function decryptSensitiveField(storedValue: string | null | undefined): string {
  if (!storedValue) return "";
  if (!storedValue.startsWith(ENC_PREFIX)) {
    return storedValue;
  }

  try {
    const parts = storedValue.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) return storedValue;

    const [ivB64, tagB64, dataB64] = parts;
    const key = getEncryptionKey();
    const iv = Buffer.from(ivB64, "base64");
    const authTag = Buffer.from(tagB64, "base64");
    const encrypted = Buffer.from(dataB64, "base64");

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    // Graceful fallback if key rotated or corrupted
    return "[Encrypted Data]";
  }
}

export function maskCustomerName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "***";
  return words
    .map((w) => {
      if (w.length <= 2) return `${w[0]}*`;
      return `${w.slice(0, 2)}${"*".repeat(Math.min(5, w.length - 2))}`;
    })
    .join(" ");
}

export function maskCustomerPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 6) return `${clean.slice(0, 2)}****`;
  return `${clean.slice(0, 4)}****${clean.slice(-4)}`;
}


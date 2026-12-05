import {
  scryptSync,
  randomBytes,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return salt + ":" + scryptSync(password, salt, 64).toString("hex");
}

export function verifyPassword(password: string, hash: string) {
  try {
    const [salt, key] = hash.split(":");
    const candidate = scryptSync(password, salt, 64);
    const expected = Buffer.from(key, "hex");
    return (
      candidate.length === expected.length &&
      timingSafeEqual(candidate, expected)
    );
  } catch {
    return false;
  }
}

export const tokenHash = (s: string) =>
  createHash("sha256").update(s).digest("hex");

export const randomToken = () => randomBytes(32).toString("hex");

function deriveSecretKey(): Buffer {
  const seed =
    process.env.APP_ENCRYPTION_KEY?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    "saoviet-longthanh-local-dev-encryption-key-v1";
  return createHash("sha256")
    .update("saoviet-aes256gcm-v1:" + seed)
    .digest();
}

export function encryptSecret(plain: string): string {
  const key = deriveSecretKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
}

export function decryptSecret(payload: string): string {
  const parts = String(payload || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Định dạng mật khẩu mã hóa không hợp lệ.");
  }
  const key = deriveSecretKey();
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const data = Buffer.from(parts[3], "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}

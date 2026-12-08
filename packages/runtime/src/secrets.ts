import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { Deployment } from "@modalplane/core/types";

const ENVELOPE_VERSION = "v1";
const HKDF_SALT = "modalplane-connection-secrets";
const HKDF_INFO = "aes-256-gcm-v1";

function deriveKey(masterSecret: string): Buffer {
  if (!masterSecret || masterSecret.length < 32) {
    throw new Error("Master secret must be at least 32 characters");
  }
  return Buffer.from(hkdfSync("sha256", masterSecret, HKDF_SALT, HKDF_INFO, 32));
}

export class SecretDecryptionError extends Error {
  constructor() {
    super("Stored connection credential cannot be decrypted");
    this.name = "SecretDecryptionError";
  }
}

/** Encrypts a connection API key with AES-256-GCM bound to `connectionId` via AAD. */
export function encryptSecret(
  masterSecret: string,
  plaintext: string,
  connectionId: string,
): string {
  const key = deriveKey(masterSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(connectionId, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    ENVELOPE_VERSION,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/** Decrypts a stored secret envelope bound to `connectionId`. */
export function decryptSecret(
  masterSecret: string,
  envelope: string,
  connectionId: string,
): string {
  try {
    const parts = envelope.split(".");
    if (parts.length !== 4) throw new Error("Invalid envelope");
    const [version, encodedIv, encodedTag, encodedCiphertext] = parts;
    if (version !== ENVELOPE_VERSION || !encodedIv || !encodedTag || !encodedCiphertext) {
      throw new Error("Invalid envelope");
    }
    const iv = Buffer.from(encodedIv, "base64url");
    const tag = Buffer.from(encodedTag, "base64url");
    if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid envelope");
    const key = deriveKey(masterSecret);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(connectionId, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new SecretDecryptionError();
  }
}

/** Resolves the upstream API key for either env-backed or DB-encrypted deployment connections. */
export function resolveDeploymentApiKey(
  deployment: Deployment,
  masterSecret: string,
  envSource: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const conn = deployment.connection;
  if (!conn) return undefined;
  if (conn.kind === "db") {
    if (!conn.encryptedApiKey) return undefined;
    return decryptSecret(masterSecret, conn.encryptedApiKey, conn.connectionId);
  }
  const value = envSource[conn.apiKeyEnv]?.trim();
  return value || undefined;
}

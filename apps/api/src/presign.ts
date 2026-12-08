import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "@modalplane/core";
import { z } from "zod";

const presignedPayloadSchema = z.strictObject({
  v: z.literal(1),
  purpose: z.enum(["upload", "download"]),
  assetId: z.uuid(),
  ownerId: z.string().min(1),
  byteSize: z.number().int().positive().optional(),
  exp: z.number().int().positive(),
});

export type PresignedAssetPurpose = "upload" | "download";

function deriveSigningKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("modalplane:asset-presign:v1").digest();
}

function signSegment(key: Buffer, segment: string): string {
  return createHmac("sha256", key).update(segment).digest("base64url");
}

/** Issues a short-lived HMAC-signed token scoped to one asset and upload/download operation. */
export function createPresignedAssetToken(
  secret: string,
  input: {
    purpose: PresignedAssetPurpose;
    assetId: string;
    ownerId: string;
    byteSize?: number;
    ttlSeconds?: number;
  },
): { token: string; expiresAt: string } {
  const ttl = Math.min(900, Math.max(30, Math.trunc(input.ttlSeconds ?? 300)));
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload = {
    v: 1 as const,
    purpose: input.purpose,
    assetId: input.assetId,
    ownerId: input.ownerId,
    ...(input.byteSize !== undefined ? { byteSize: input.byteSize } : {}),
    exp,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `v1.${body}`;
  const sig = signSegment(deriveSigningKey(secret), signingInput);
  return {
    token: `${signingInput}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

/** Verifies a presigned asset token against its expected purpose, asset UUID, and expiry. */
export function verifyPresignedAssetToken(
  secret: string,
  token: string,
  expected: { purpose: PresignedAssetPurpose; assetId: string },
): { ownerId: string; byteSize?: number; exp: number } {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    throw new DomainError("UNAUTHENTICATED", 401);
  }
  const signingInput = `${parts[0]}.${parts[1]}`;
  const expectedSig = signSegment(deriveSigningKey(secret), signingInput);
  const actualBuf = Buffer.from(parts[2], "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new DomainError("UNAUTHENTICATED", 401);
  }

  let parsed: z.infer<typeof presignedPayloadSchema>;
  try {
    const json = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    parsed = presignedPayloadSchema.parse(json);
  } catch {
    throw new DomainError("UNAUTHENTICATED", 401);
  }

  if (parsed.purpose !== expected.purpose || parsed.assetId !== expected.assetId) {
    throw new DomainError("UNAUTHENTICATED", 401);
  }
  if (parsed.exp * 1000 <= Date.now()) {
    throw new DomainError("UNAUTHENTICATED", 401);
  }

  return {
    ownerId: parsed.ownerId,
    ...(parsed.byteSize !== undefined ? { byteSize: parsed.byteSize } : {}),
    exp: parsed.exp,
  };
}

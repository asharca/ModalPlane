import { describe, expect, it } from "vitest";
import {
  createPresignedAssetToken,
  verifyPresignedAssetToken,
} from "../../apps/api/src/presign.ts";

describe("presigned asset tokens", () => {
  const secret = "test-presign-secret-with-at-least-32-characters";
  const assetId = "11111111-1111-4111-8111-111111111111";
  const otherAssetId = "22222222-2222-4222-8222-222222222222";
  const ownerId = "user-alice";

  it("creates and verifies upload tokens with declared byteSize", () => {
    const { token, expiresAt } = createPresignedAssetToken(secret, {
      purpose: "upload",
      assetId,
      ownerId,
      byteSize: 4096,
      ttlSeconds: 300,
    });
    expect(token.startsWith("v1.")).toBe(true);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    const verified = verifyPresignedAssetToken(secret, token, { purpose: "upload", assetId });
    expect(verified.ownerId).toBe(ownerId);
    expect(verified.byteSize).toBe(4096);
  });

  it("rejects purpose mismatch, assetId mismatch, tampering, and wrong secret", () => {
    const { token } = createPresignedAssetToken(secret, {
      purpose: "upload",
      assetId,
      ownerId,
      byteSize: 128,
    });
    expect(() =>
      verifyPresignedAssetToken(secret, token, { purpose: "download", assetId }),
    ).toThrow();
    expect(() =>
      verifyPresignedAssetToken(secret, token, { purpose: "upload", assetId: otherAssetId }),
    ).toThrow();
    expect(() =>
      verifyPresignedAssetToken("another-secret-with-at-least-32-characters", token, {
        purpose: "upload",
        assetId,
      }),
    ).toThrow();
    const parts = token.split(".");
    const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -1)}${parts[2].endsWith("a") ? "b" : "a"}`;
    expect(() =>
      verifyPresignedAssetToken(secret, tamperedSig, { purpose: "upload", assetId }),
    ).toThrow();
  });

  it("rejects expired tokens", () => {
    const expiredPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        purpose: "download",
        assetId,
        ownerId,
        exp: Math.floor(Date.now() / 1000) - 5,
      }),
      "utf8",
    ).toString("base64url");
    expect(() =>
      verifyPresignedAssetToken(secret, `v1.${expiredPayload}.invalid`, {
        purpose: "download",
        assetId,
      }),
    ).toThrow();
  });
});

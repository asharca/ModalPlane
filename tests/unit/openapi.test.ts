import { describe, expect, it } from "vitest";
import { buildOpenApiDocument, renderScalarDocsHtml } from "../../apps/api/src/openapi.ts";

function stripProse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripProse);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["description", "summary", "title"].includes(key))
      .map(([key, child]) => [key, stripProse(child)]),
  );
}

describe("OpenAPI specification and Scalar docs", () => {
  const zhDoc = buildOpenApiDocument("zh");
  const enDoc = buildOpenApiDocument("en");

  it("publishes only public v1 multimodal and api-key routes without admin leaks", () => {
    const paths = Object.keys(zhDoc.paths);
    expect(paths.length).toBeGreaterThanOrEqual(13);
    expect(paths.every((p) => p.startsWith("/api/v1/"))).toBe(true);
    expect(paths.some((p) => p.startsWith("/api/v1/admin"))).toBe(false);
    expect(JSON.stringify(zhDoc.paths)).not.toContain("/api/v1/admin");
    expect(JSON.stringify(zhDoc)).not.toContain("encryptedApiKey");
  });

  it("defines BearerAuth and SessionCookie security schemes cleanly", () => {
    expect(zhDoc.components.securitySchemes.BearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(zhDoc.components.securitySchemes.SessionCookie).toMatchObject({
      type: "apiKey",
      in: "cookie",
    });
    expect(JSON.stringify(zhDoc.paths["/api/v1/tasks"].post.security)).toContain("BearerAuth");
    expect(JSON.stringify(zhDoc.paths["/api/v1/api-keys"].post.security)).not.toContain(
      "BearerAuth",
    );
    expect(JSON.stringify(zhDoc.paths["/api/v1/api-keys"].post.security)).toContain(
      "SessionCookie",
    );
  });

  it("documents download Range responses accurately including empty 416", () => {
    const responses = zhDoc.paths["/api/v1/assets/{id}/download"].get.responses;
    expect(responses).toHaveProperty("200");
    expect(responses).toHaveProperty("206");
    expect(responses).toHaveProperty("416");
    expect(responses["416"]).not.toHaveProperty("content");
  });

  it("keeps structural parity between Chinese and English OpenAPI documents", () => {
    expect(zhDoc.info.title).toContain("ModalPlane");
    expect(enDoc.info.title).toContain("ModalPlane");
    expect(zhDoc.info.description).toContain("/mcp");
    expect(enDoc.info.description).toContain("/mcp");
    expect(stripProse(zhDoc)).toEqual(stripProse(enDoc));
  });

  it("renders Scalar HTML pointing to both zh and en OpenAPI documents", () => {
    for (const lang of ["zh", "en"] as const) {
      const html = renderScalarDocsHtml(lang);
      expect(html).toContain("@scalar/api-reference@1.62.0");
      const match = html.match(/Scalar\.createApiReference\('#app', (\[.*\])\)/);
      expect(match?.[1]).toBeTruthy();
      const configs = JSON.parse(match?.[1] ?? "[]") as Array<Record<string, unknown>>;
      expect(configs).toHaveLength(2);
      expect(configs.find((c) => c.default)).toMatchObject({
        slug: lang,
        url: `/api/openapi?lang=${lang}`,
      });
    }
  });
});

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import {
  connectionTargetsForGroup,
  createGatewayApiKey,
  discoverConnectionModels,
  exchangeGatewayOAuth,
  fetchGatewayGroups,
  listMcpTools,
  slugifyResourceId,
  startGatewayOAuth,
  suggestDeploymentsForModels,
} from "../../apps/api/src/gateway-import.ts";

async function startMockSub2Api(
  handler: (req: IncomingMessage, body: Buffer, res: ServerResponse, baseUrl: string) => void,
) {
  let baseUrl = "";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => handler(req, Buffer.concat(chunks), res, baseUrl));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock server");
  baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    url: baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("Sub2API OAuth 2.1, MCP provisioning, and model discovery", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterAll(async () => {
    for (const close of cleanups) await close();
  });

  it("completes DCR + PKCE S256 OAuth + MCP group listing and API key creation", async () => {
    let savedChallenge = "";
    let savedResource = "";
    let seenAuthHeaderOnToken: string | undefined;
    let seenIdempotencyKey: unknown;
    let mcpReadOnly = false;

    const srv = await startMockSub2Api((req, body, res, baseUrl) => {
      if (req.method === "GET" && req.url === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: baseUrl,
            authorization_endpoint: `${baseUrl}/oauth/mcp/authorize`,
            token_endpoint: `${baseUrl}/api/v1/mcp/oauth/token`,
            registration_endpoint: `${baseUrl}/api/v1/mcp/oauth/register`,
            revocation_endpoint: `${baseUrl}/api/v1/mcp/oauth/revoke`,
            code_challenge_methods_supported: ["S256"],
          }),
        );
        return;
      }
      if (req.method === "GET" && req.url === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            resource: `${baseUrl}/api/v1/mcp`,
            authorization_servers: [baseUrl],
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/mcp/oauth/register") {
        const parsed = JSON.parse(body.toString("utf8")) as {
          token_endpoint_auth_method?: string;
          redirect_uris?: string[];
        };
        expect(parsed.token_endpoint_auth_method).toBe("none");
        expect(parsed.redirect_uris).toEqual(["http://127.0.0.1:5173/admin/models"]);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ client_id: "mcp_client_mock_1" }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/mcp/oauth/token") {
        seenAuthHeaderOnToken = req.headers.authorization;
        const form = new URLSearchParams(body.toString("utf8"));
        const verifier = form.get("code_verifier") ?? "";
        const computed = createHash("sha256").update(verifier).digest("base64url");
        if (computed !== savedChallenge || form.get("resource") !== savedResource) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: "at-mock-1",
            refresh_token: "rt-mock-1",
            expires_in: 600,
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/v1/mcp") {
        expect(req.headers.authorization).toBe("Bearer at-mock-1");
        const rpc = JSON.parse(body.toString("utf8")) as {
          id: string;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (rpc.method === "tools/list") {
          const tools = mcpReadOnly
            ? [{ name: "user_list_groups" }]
            : [{ name: "user_list_groups" }, { name: "user_create_api_key" }];
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { tools } }));
          return;
        }
        if (rpc.method === "tools/call" && rpc.params?.name === "user_list_groups") {
          const wrapped = {
            http_status: 200,
            result: {
              code: 0,
              data: [
                {
                  id: 1,
                  name: "OpenAI 主力组",
                  description: "GPT 全系",
                  platform: "openai",
                  status: "active",
                  rate_multiplier: 1,
                },
                {
                  id: 2,
                  name: "Antigravity 混合组",
                  description: "Claude + Gemini",
                  platform: "antigravity",
                  status: "active",
                },
              ],
            },
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                isError: false,
                content: [{ type: "text", text: JSON.stringify(wrapped) }],
              },
            }),
          );
          return;
        }
        if (rpc.method === "tools/call" && rpc.params?.name === "user_create_api_key") {
          seenIdempotencyKey = rpc.params.arguments?.idempotency_key;
          const wrapped = {
            http_status: 200,
            result: { code: 0, data: { id: 99, key: "sk-provisioned-secret" } },
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                isError: false,
                content: [{ type: "text", text: JSON.stringify(wrapped) }],
              },
            }),
          );
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(srv.close);

    const { authorizeUrl, pending } = await startGatewayOAuth({
      gatewayUrl: srv.url,
      locality: "local",
      webOrigin: "http://127.0.0.1:5173",
    });
    const parsedAuth = new URL(authorizeUrl);
    savedChallenge = parsedAuth.searchParams.get("code_challenge") ?? "";
    savedResource = parsedAuth.searchParams.get("resource") ?? "";
    expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");

    const session = await exchangeGatewayOAuth(pending, {
      code: "auth-code-1",
      state: pending.state,
    });
    expect(seenAuthHeaderOnToken).toBeUndefined();

    mcpReadOnly = true;
    const readOnlyTools = await listMcpTools(session);
    expect(readOnlyTools.has("user_create_api_key")).toBe(false);

    mcpReadOnly = false;
    const rwTools = await listMcpTools(session);
    expect(rwTools.has("user_create_api_key")).toBe(true);

    const groups = await fetchGatewayGroups(session);
    expect(groups).toHaveLength(2);
    expect(groups[1]).toMatchObject({ id: 2, platform: "antigravity" });

    const apiKey = await createGatewayApiKey(session, {
      groupId: 1,
      name: "ModalPlane · OpenAI 主力组",
    });
    expect(apiKey).toBe("sk-provisioned-secret");
    expect(typeof seenIdempotencyKey).toBe("string");
  });

  it("discovers models across openai, anthropic, gemini, and antigravity without query-param keys", async () => {
    const srv = await startMockSub2Api((req, _body, res) => {
      if (req.url?.includes("key=")) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: "api_key_in_query_deprecated" }));
        return;
      }
      if (req.url === "/v1/models") {
        expect(req.headers.authorization).toBe("Bearer sk-test");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "gpt-4o" },
              { id: "gpt-image-1" },
              { id: "sora-2" },
              { id: "text-embedding-3-large" },
            ],
          }),
        );
        return;
      }
      if (req.url === "/antigravity/v1/models") {
        if (req.headers["x-api-key"] !== "sk-test") {
          res.writeHead(401);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "claude-sonnet-4" }, { id: "gemini-2.5-pro" }] }));
        return;
      }
      if (req.url === "/antigravity/v1beta/models") {
        expect(req.headers["x-goog-api-key"]).toBe("sk-test");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro" },
              { name: "models/gemini-2.5-flash-image", displayName: "Gemini Image" },
              { name: "models/claude-sonnet-4", displayName: "Claude Sonnet 4" },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(srv.close);

    const openaiCandidates = await discoverConnectionModels({
      baseUrl: `${srv.url}/v1`,
      apiKey: "sk-test",
      connectionId: "conn-openai",
      existingDeployments: [],
      reservedIds: new Set(["demo-echo"]),
    });
    expect(openaiCandidates.map((c) => `${c.model}:${c.adapter}:${c.recommended}`)).toEqual([
      "gpt-4o:openai-compatible.chat:true",
      "gpt-4o:openai-compatible.vision:true",
      "gpt-4o:openai-compatible.video-frames:false",
      "gpt-image-1:openai-compatible.image-generate:true",
      "sora-2:openai-compatible.video-generate:true",
    ]);

    const targets = connectionTargetsForGroup({
      inferenceOrigin: srv.url,
      platform: "antigravity",
    });
    expect(targets).toHaveLength(2);

    const agClaude = await discoverConnectionModels({
      baseUrl: targets[0].baseUrl,
      apiKey: "sk-test",
      connectionId: "gw-ag-claude",
      platformHint: targets[0].protocolHint,
      modelFilter: targets[0].modelFilter,
      existingDeployments: [],
      reservedIds: new Set(),
    });
    expect(agClaude.map((c) => `${c.model}:${c.adapter}`)).toEqual([
      "claude-sonnet-4:anthropic.messages",
      "claude-sonnet-4:anthropic.vision",
    ]);

    const agGemini = await discoverConnectionModels({
      baseUrl: targets[1].baseUrl,
      apiKey: "sk-test",
      connectionId: "gw-ag-gemini",
      platformHint: targets[1].protocolHint,
      modelFilter: targets[1].modelFilter,
      existingDeployments: [],
      reservedIds: new Set(),
    });
    expect(agGemini.map((c) => `${c.model}:${c.adapter}:${c.recommended}`)).toEqual([
      "gemini-2.5-pro:gemini.generate:true",
      "gemini-2.5-pro:gemini.vision:true",
      "gemini-2.5-pro:gemini.audio:false",
      "gemini-2.5-pro:gemini.video:false",
      "gemini-2.5-flash-image:gemini.image-generate:true",
    ]);
  });

  it("slugifies and deduplicates deployment IDs and marks existing deployments", () => {
    expect(slugifyResourceId(["My Group!", "GPT_4o/2026"])).toBe("my-group-gpt-4o-2026");
    expect(slugifyResourceId(["中文分组", ""], "gw")).toBe("gw");
    expect(slugifyResourceId(["a".repeat(120)]).length).toBeLessThanOrEqual(80);

    const list = suggestDeploymentsForModels({
      models: [
        { id: "claude-sonnet-4", displayName: "Claude Sonnet 4" },
        { id: "claude-sonnet/4", displayName: "Claude Sonnet 4 Alt" },
      ],
      connectionId: "gw-1",
      baseUrl: "http://127.0.0.1/v1",
      platformHint: "anthropic",
      existingDeployments: [
        {
          id: "existing-claude",
          connectionId: "gw-1",
          model: "claude-sonnet-4",
          adapter: "anthropic.messages",
        },
      ],
      reservedIds: new Set(["demo-echo"]),
    });
    expect(list[0].suggestedId).toBe("existing-claude");
    expect(list[0].existingDeploymentId).toBe("existing-claude");
    expect(list[2].suggestedId).toBe("gw-1-claude-sonnet-4-chat");
  });
});

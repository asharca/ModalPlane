import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { joinBaseUrl } from "../../packages/cli/modalplane.mjs";

const CLI_PATH = resolve("packages/cli/modalplane.mjs");
const TEST_SECRET = "mp_mock_cli_secret_value_for_redaction_check_12345";

function execCli(args: string[], env: Record<string, string>) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolveProc) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => resolveProc({ code: code ?? 1, stdout, stderr }));
  });
}

describe("ModalPlane zero-dependency CLI", () => {
  const inputAssetId = "11111111-1111-4111-8111-111111111111";
  const outputTextAssetId = "22222222-2222-4222-8222-222222222222";
  const outputDupAssetId = "33333333-3333-4333-8333-333333333333";
  const taskId = "44444444-4444-4444-8444-444444444444";

  let server: ReturnType<typeof createServer>;
  let baseUrl = "";
  let workDir = "";
  let seenPaths: string[] = [];
  const seenAuths: string[] = [];
  let uploadedChunks: Buffer[] = [];
  let uploadedContentLength = "";
  let taskPollCount = 0;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "modalplane-cli-test-"));
    server = createServer(async (req, res) => {
      const fullUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      seenPaths.push(fullUrl.pathname);
      if (req.headers.authorization) seenAuths.push(req.headers.authorization);

      const prefix = "/proxy/modalplane";
      if (!fullUrl.pathname.startsWith(prefix)) {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: { code: "BAD_PREFIX" } }));
        return;
      }
      const route = fullUrl.pathname.slice(prefix.length);

      const readBody = () =>
        new Promise<Buffer>((resBody) => {
          const chunks: Buffer[] = [];
          req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          req.on("end", () => resBody(Buffer.concat(chunks)));
        });

      if (req.method === "GET" && route === "/api/v1/me") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ id: "user-1", name: "Tester", role: "user" }));
        return;
      }

      if (req.method === "GET" && route === "/api/v1/models") {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            items: [
              {
                id: "mineru-doc-parse",
                name: "MinerU Parse",
                operation: "document.parse",
                inputs: [{ name: "document", type: "asset", required: true }],
                outputs: ["document", "text"],
              },
              {
                id: "qwen-chat",
                name: "Qwen Chat",
                operation: "text.generate",
                inputs: [{ name: "text", type: "text", required: true }],
                outputs: ["text"],
              },
            ],
          }),
        );
        return;
      }

      if (req.method === "POST" && route === "/api/v1/uploads") {
        const body = JSON.parse((await readBody()).toString("utf8")) as {
          filename: string;
          byteSize: number;
        };
        res.statusCode = 201;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            asset: {
              id: inputAssetId,
              filename: body.filename,
              byteSize: body.byteSize,
              status: "pending",
            },
            uploadUrl: `/api/v1/uploads/${inputAssetId}/content`,
          }),
        );
        return;
      }

      if (req.method === "PUT" && route === `/api/v1/uploads/${inputAssetId}/content`) {
        uploadedContentLength = String(req.headers["content-length"] ?? "");
        const buf = await readBody();
        uploadedChunks.push(buf);
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            id: inputAssetId,
            filename: "sample.pdf",
            mimeType: "application/pdf",
            byteSize: buf.byteLength,
            status: "ready",
          }),
        );
        return;
      }

      if (req.method === "POST" && route === "/api/v1/tasks") {
        const body = JSON.parse((await readBody()).toString("utf8")) as {
          operation: string;
          deploymentId: string;
        };
        taskPollCount = 0;
        res.statusCode = 202;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            task: {
              id: taskId,
              operation: body.operation,
              deploymentId: body.deploymentId,
              status: "queued",
            },
            reused: false,
          }),
        );
        return;
      }

      if (req.method === "GET" && route === `/api/v1/tasks/${taskId}`) {
        taskPollCount += 1;
        res.setHeader("Content-Type", "application/json");
        if (taskPollCount < 2) {
          res.end(JSON.stringify({ id: taskId, status: "running", result: null }));
          return;
        }
        res.end(
          JSON.stringify({
            id: taskId,
            status: "succeeded",
            result: {
              schemaVersion: 1,
              outputs: [
                {
                  kind: "document",
                  assetId: outputTextAssetId,
                  filename: "result.md",
                  mimeType: "text/markdown",
                },
                {
                  kind: "text",
                  assetId: outputDupAssetId,
                  filename: "result.md",
                  mimeType: "text/plain",
                },
              ],
              warnings: [],
            },
          }),
        );
        return;
      }

      if (req.method === "GET" && route === `/api/v1/assets/${outputTextAssetId}/download`) {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''result.md");
        res.end("# Heading\n0123456789abcdefghijklmnopqrstuvwxyz");
        return;
      }

      if (req.method === "GET" && route === `/api/v1/assets/${outputDupAssetId}/download`) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="result.md"');
        res.end("second file with colliding filename");
        return;
      }

      if (req.method === "DELETE" && route === `/api/v1/assets/${inputAssetId}`) {
        res.statusCode = 409;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: { code: "ASSET_IN_USE", message: `bad ${TEST_SECRET}` } }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: { code: "NOT_FOUND" } }));
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, "127.0.0.1", () => resolveListen());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind mock HTTP server");
    baseUrl = `http://127.0.0.1:${addr.port}/proxy/modalplane/`;
  });

  afterAll(async () => {
    server.close();
    if (workDir) await rm(workDir, { recursive: true, force: true });
  });

  it("preserves path-prefixed proxy URLs when joining API paths", () => {
    expect(joinBaseUrl("https://proxy.example.com/p/modalplane/", "/api/v1/models")).toBe(
      "https://proxy.example.com/p/modalplane/api/v1/models",
    );
    expect(joinBaseUrl("https://mp.example.com", "api/v1/me")).toBe(
      "https://mp.example.com/api/v1/me",
    );
  });

  it("streams uploads, validates dry-run, saves outputs cleanly, reads slices, and never leaks keys", async () => {
    const samplePdfPath = join(workDir, "sample.pdf");
    const sampleBytes = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n");
    await writeFile(samplePdfPath, sampleBytes);

    const cliEnv = {
      MODALPLANE_BASE_URL: baseUrl,
      MODALPLANE_API_KEY: TEST_SECRET,
    };

    // 1. Dry-run checks file & resolves deployment without sending POST /uploads or POST /tasks
    seenPaths = [];
    const dryRes = await execCli(
      [
        "run",
        "document.parse",
        "--file",
        `document=${samplePdfPath}`,
        "--param",
        "formulaEnable=true",
        "--dry-run",
        "--json",
      ],
      cliEnv,
    );
    expect(dryRes.code).toBe(0);
    const dryJson = JSON.parse(dryRes.stdout);
    expect(dryJson.dryRun).toBe(true);
    expect(dryJson.deploymentId).toBe("mineru-doc-parse");
    expect(dryJson.request.parameters.formulaEnable).toBe(true);
    expect(seenPaths).toEqual(["/proxy/modalplane/api/v1/models"]);

    // 2. Direct streaming upload preserves Content-Length & exact binary body
    uploadedChunks = [];
    const upRes = await execCli(["upload", samplePdfPath, "--json"], cliEnv);
    expect(upRes.code).toBe(0);
    expect(JSON.parse(upRes.stdout).asset.id).toBe(inputAssetId);
    expect(uploadedContentLength).toBe(String(sampleBytes.byteLength));
    expect(Buffer.concat(uploadedChunks).equals(sampleBytes)).toBe(true);

    // 3. Run end-to-end with --file and --save-dir (handles filename collision + summary.json)
    const saveDir = join(workDir, "saved-outputs");
    const runRes = await execCli(
      [
        "run",
        "document.parse",
        "--file",
        `document=${samplePdfPath}`,
        "--save-dir",
        saveDir,
        "--json",
      ],
      cliEnv,
    );
    expect(runRes.code).toBe(0);
    const runJson = JSON.parse(runRes.stdout);
    expect(runJson.task.status).toBe("succeeded");
    expect(runJson.savedFiles).toHaveLength(2);
    expect(await readFile(join(saveDir, "result.md"), "utf8")).toContain("# Heading");
    expect(await readFile(join(saveDir, "result-2.md"), "utf8")).toBe(
      "second file with colliding filename",
    );
    const summary = JSON.parse(await readFile(join(saveDir, "summary.json"), "utf8"));
    expect(summary.task.id).toBe(taskId);

    // 4. Bounded text read (--offset & --max-length)
    const slice1 = await execCli(
      ["read", outputTextAssetId, "--offset", "0", "--max-length", "10", "--json"],
      cliEnv,
    );
    expect(slice1.code).toBe(0);
    const slice1Json = JSON.parse(slice1.stdout);
    expect(slice1Json.content).toBe("# Heading\n");
    expect(slice1Json.truncated).toBe(true);

    const slice2 = await execCli(
      ["read", outputTextAssetId, "--offset", "10", "--max-length", "100", "--json"],
      cliEnv,
    );
    expect(slice2.code).toBe(0);
    const slice2Json = JSON.parse(slice2.stdout);
    expect(slice2Json.content).toBe("0123456789abcdefghijklmnopqrstuvwxyz");
    expect(slice2Json.truncated).toBe(false);

    // 5. All requests used Bearer auth, and API key is strictly redacted even if echoed in error
    expect(seenAuths.every((h) => h === `Bearer ${TEST_SECRET}`)).toBe(true);
    const errRes = await execCli(["delete-asset", inputAssetId, "--json"], cliEnv);
    expect(errRes.code).toBe(1);
    expect(errRes.stderr).toContain("ASSET_IN_USE");
    expect(errRes.stderr).toContain("[REDACTED]");
    expect(errRes.stderr).not.toContain(TEST_SECRET);
    expect(dryRes.stdout + upRes.stdout + runRes.stdout + slice1.stdout).not.toContain(TEST_SECRET);
  });
});

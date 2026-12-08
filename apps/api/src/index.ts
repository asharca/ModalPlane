import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { readEnvironment } from "@modalplane/runtime/config";
import { loadCatalog } from "@modalplane/runtime/catalog";
import { createBoss } from "@modalplane/runtime/queue";
import { connectDatabase } from "@modalplane/database";
import { LocalStorage } from "@modalplane/storage";
import { createAuth } from "./auth.ts";
import { createApp } from "./app.ts";

const env = readEnvironment();
const { db, pool } = connectDatabase(env.DATABASE_URL);
const catalog = loadCatalog(env.MODELS_CONFIG, env.ENABLE_DEMO_ADAPTER);
// Producer only: no maintenance, scheduling or schema migration in the API process.
const boss = createBoss(env.DATABASE_URL, { supervise: false, instanceName: "api" });
await boss.start();
const app = createApp({ db, env, auth: createAuth(db, env), storage: new LocalStorage(env.STORAGE_ROOT), catalog, boss });
if (env.NODE_ENV === "production" || process.env.SERVE_WEB === "true") {
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: { code: "NOT_FOUND" } }, 404);
    return serveStatic({ root: "./apps/web/dist" })(c, next);
  });
  app.get("*", serveStatic({ path: "./apps/web/dist/index.html" }));
}
const server = serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT });
if ("requestTimeout" in server) server.requestTimeout = 120_000;
if ("headersTimeout" in server) server.headersTimeout = 30_000;
console.info(`ModalPlane API listening on ${env.HOST}:${env.PORT}`);
let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  server.close(async () => { await boss.stop(); await pool.end(); process.exit(0); });
  setTimeout(() => process.exit(1), 15_000).unref();
}
process.on("SIGTERM", shutdown); process.on("SIGINT", shutdown);

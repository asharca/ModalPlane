import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { connectDatabase } from "@modalplane/database";
import { loadCatalog } from "@modalplane/runtime/catalog";
import { readEnvironment } from "@modalplane/runtime/config";
import { createBoss } from "@modalplane/runtime/queue";
import { LocalStorage } from "@modalplane/storage";
import { createApp } from "./app.ts";
import { createAuth } from "./auth.ts";
import { StreamLimiter } from "./stream.ts";
import { attachWebSocketServer } from "./ws.ts";

const env = readEnvironment();
const { db, pool } = connectDatabase(env.DATABASE_URL);
const catalog = loadCatalog(env.MODELS_CONFIG, env.ENABLE_DEMO_ADAPTER);
const storage = new LocalStorage(env.STORAGE_ROOT);
const auth = createAuth(db, env);
const limiter = new StreamLimiter(env.MAX_ACTIVE_TASKS_PER_USER);
// Producer only: no maintenance, scheduling or schema migration in the API process.
const boss = createBoss(env.DATABASE_URL, { supervise: false, instanceName: "api" });
await boss.start();
const app = createApp({
  db,
  env,
  auth,
  storage,
  catalog,
  boss,
  limiter,
});
if (env.NODE_ENV === "production" || process.env.SERVE_WEB === "true") {
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api/")) return c.json({ error: { code: "NOT_FOUND" } }, 404);
    return serveStatic({ root: "./apps/web/dist" })(c, next);
  });
  app.get("*", serveStatic({ path: "./apps/web/dist/index.html" }));
}
const server = serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT });
if ("requestTimeout" in server) server.requestTimeout = 10 * 60 * 1000;
if ("headersTimeout" in server) server.headersTimeout = 30_000;
const wsServer = attachWebSocketServer(server, { db, env, auth, storage, catalog, limiter });
console.info(`ModalPlane API listening on ${env.HOST}:${env.PORT}`);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await wsServer.close().catch(() => undefined);
  server.close(async () => {
    await boss.stop();
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 15_000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

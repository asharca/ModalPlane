import "dotenv/config";
import { resolve } from "node:path";
import { connectDatabase } from "@modalplane/database";
import { createBoss, ensureQueues } from "@modalplane/runtime/queue";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const { db, pool } = connectDatabase(url);
try {
  await migrate(db, { migrationsFolder: resolve("packages/database/migrations") });
  console.info("Database migrations applied.");
} finally {
  await pool.end();
}

// Only this command installs or upgrades the pg-boss schema; API and Worker start with migrate: false.
const boss = createBoss(url, { migrate: true, supervise: false, instanceName: "migrate" });
await boss.start();
try {
  await ensureQueues(boss);
  console.info("Queue schema and queues are ready.");
} finally {
  await boss.stop();
}

import "dotenv/config";
import { resolve } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { connectDatabase } from "./index.ts";
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const { db, pool } = connectDatabase(url);
try {
  await migrate(db, { migrationsFolder: resolve("packages/database/migrations") });
  console.info("Database migrations applied.");
} finally { await pool.end(); }

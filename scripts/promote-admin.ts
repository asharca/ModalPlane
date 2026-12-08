import { connectDatabase } from "@modalplane/database";
import { user } from "@modalplane/database/schema";
import { readEnvironment } from "@modalplane/runtime/config";
import { eq } from "drizzle-orm";

const email = process.argv[2]?.trim();
if (!email) {
  console.error("Usage: pnpm user:promote <email>");
  process.exit(1);
}
const env = readEnvironment();
const { db, pool } = connectDatabase(env.DATABASE_URL);
try {
  const updated = await db
    .update(user)
    .set({ role: "admin", updatedAt: new Date() })
    .where(eq(user.email, email))
    .returning({ id: user.id, email: user.email, role: user.role });
  if (!updated.length) {
    throw new Error(`User not found: ${email}`);
  }
  console.info(`Promoted ${updated[0].email} to ${updated[0].role}.`);
} finally {
  await pool.end();
}

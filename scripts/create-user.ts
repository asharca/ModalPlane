import { randomBytes } from "node:crypto";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { connectDatabase } from "@modalplane/database";
import { user } from "@modalplane/database/schema";
import { readEnvironment } from "@modalplane/runtime/config";
import { count, eq } from "drizzle-orm";
import { createAuth } from "../apps/api/src/auth.ts";

const env = readEnvironment();
const forceAdmin = process.argv.includes("--admin");
const rl = createInterface({ input: stdin, output: stdout });
const email = (await rl.question("Email: ")).trim();
const name = (await rl.question("Name: ")).trim();
rl.close();
const password = randomBytes(20).toString("base64url");
const { db, pool } = connectDatabase(env.DATABASE_URL);
try {
  if (!email || !name) throw new Error("Email and name are required");
  const [existing] = await db.select({ id: user.id }).from(user).where(eq(user.email, email));
  if (existing) throw new Error("Account already exists; no changes made");
  const [admins] = await db.select({ count: count() }).from(user).where(eq(user.role, "admin"));
  const grantAdmin = forceAdmin || admins.count === 0;
  // This local bootstrap instance permits signup. The running API remains unchanged.
  const auth = createAuth(db, { ...env, ALLOW_SIGN_UP: true });
  const created = await auth.api.signUpEmail({ body: { email, name, password } });
  if (grantAdmin) {
    await db.update(user).set({ role: "admin" }).where(eq(user.id, created.user.id));
  }
  console.log(
    `Account created (${grantAdmin ? "admin" : "user"}). Store this generated password securely:\n${password}`,
  );
} finally {
  await pool.end();
}

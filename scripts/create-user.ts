import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { eq } from "drizzle-orm";
import { readEnvironment } from "@modalplane/runtime/config";
import { connectDatabase } from "@modalplane/database";
import { user } from "@modalplane/database/schema";
import { createAuth } from "../apps/api/src/auth.ts";
const env = readEnvironment();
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
  // This local bootstrap instance permits signup. The running API remains unchanged.
  const auth = createAuth(db, { ...env, ALLOW_SIGN_UP: true });
  await auth.api.signUpEmail({ body: { email, name, password } });
  console.log(`Account created. Store this generated password securely:\n${password}`);
} finally { await pool.end(); }

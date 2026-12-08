import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { Database } from "@modalplane/database";
import { user, session, account, verification } from "@modalplane/database/schema";
import type { Environment } from "@modalplane/runtime/config";
export function createAuth(db: Database, env: Environment) {
  return betterAuth({
    appName: "ModalPlane", baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET, trustedOrigins: [env.WEB_ORIGIN],
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128, disableSignUp: !env.ALLOW_SIGN_UP },
    rateLimit: { enabled: true, window: 60, max: 60 },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  });
}
export type Auth = ReturnType<typeof createAuth>;

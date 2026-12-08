import { apiKey } from "@better-auth/api-key";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { Database } from "@modalplane/database";
import { account, apikey, session, user, verification } from "@modalplane/database/schema";
import type { Environment } from "@modalplane/runtime/config";
import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
/** Provider id used by the browser sign-in call and the callback path `/api/auth/callback/sso`. */
export const SSO_PROVIDER_ID = "sso";
export function createAuth(db: Database, env: Environment) {
  const { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: clientId, OIDC_CLIENT_SECRET: clientSecret } = env;
  return betterAuth({
    appName: "ModalPlane",
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.WEB_ORIGIN],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification, apikey },
    }),
    user: {
      additionalFields: {
        role: { type: "string", defaultValue: "user", input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      disableSignUp: !env.ALLOW_SIGN_UP,
    },
    // Local email/password sign-up is controlled by ALLOW_SIGN_UP, whereas SSO auto-provisioning
    // is controlled independently by OIDC_ALLOW_SIGN_UP (requiring a verified email from the IdP).
    // When local sign-up is closed, existing local accounts are administrator-made and can link cleanly on first SSO login.
    account: { accountLinking: { requireLocalEmailVerified: env.ALLOW_SIGN_UP } },
    plugins: [
      apiKey({
        defaultPrefix: "mp_",
        maximumNameLength: 64,
        startingCharactersConfig: {
          shouldStore: true,
          charactersLength: 8,
        },
        rateLimit: {
          enabled: true,
          timeWindow: 60_000,
          maxRequests: 300,
        },
        disableKeyHashing: false,
      }),
      ...(issuer && clientId && clientSecret
        ? [
            genericOAuth({
              config: [
                {
                  providerId: SSO_PROVIDER_ID,
                  name: env.OIDC_PROVIDER_NAME,
                  discoveryUrl: `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
                  clientId,
                  clientSecret,
                  scopes: ["openid", "profile", "email"],
                  requireIdTokenVerification: true,
                  requireEmailVerification: true,
                  disableSignUp: !(env.ALLOW_SIGN_UP || env.OIDC_ALLOW_SIGN_UP),
                  disableProviderLogout: true,
                },
              ],
            }),
          ]
        : []),
    ],
    rateLimit: { enabled: true, window: 60, max: 60 },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
  });
}
export type Auth = ReturnType<typeof createAuth>;

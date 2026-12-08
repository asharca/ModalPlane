import "dotenv/config";
import { z } from "zod";

const booleanEnv = z.enum(["true", "false"]).transform((value) => value === "true");
/** Compose passes an unset `${VAR:-}` as an empty string; treat it as absent. */
const optionalEnv = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  WEB_ORIGIN: z.url(),
  BETTER_AUTH_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  ALLOW_SIGN_UP: booleanEnv.default(false),
  DATABASE_URL: z.string().startsWith("postgres"),
  STORAGE_ROOT: z.string().default(".data/assets"),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(1024 ** 3)
    .default(100 * 1024 ** 2),
  MAX_ACTIVE_TASKS_PER_USER: z.coerce.number().int().min(1).max(100).default(6),
  MAX_ASSETS_PER_USER: z.coerce.number().int().min(1).default(1000),
  MAX_STORAGE_BYTES_PER_USER: z.coerce
    .number()
    .int()
    .positive()
    .default(10 * 1024 ** 3),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  ENABLE_DEMO_ADAPTER: booleanEnv.default(false),
  MODELS_CONFIG: z.string().default("config/models.local.json"),
  // OpenID Connect single sign-on. All three of issuer, client id and secret enable it; none disables it.
  OIDC_ISSUER: optionalEnv(z.url()),
  OIDC_CLIENT_ID: optionalEnv(z.string()),
  OIDC_CLIENT_SECRET: optionalEnv(z.string()),
  OIDC_PROVIDER_NAME: z.string().min(1).max(40).default("SSO"),
  OIDC_ALLOW_SIGN_UP: z.preprocess(
    (value) => (value === "" ? undefined : value),
    booleanEnv.default(true),
  ),
});
export type Environment = z.infer<typeof envSchema>;
export function readEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const env = envSchema.parse(source);
  if (env.BETTER_AUTH_SECRET.includes("replace-") || env.BETTER_AUTH_SECRET.includes("change-me"))
    throw new Error("Run pnpm setup:local to generate a real auth secret");
  if (new URL(env.WEB_ORIGIN).origin !== env.WEB_ORIGIN)
    throw new Error("WEB_ORIGIN must be an exact origin without a path or trailing slash");
  if (
    env.NODE_ENV === "production" &&
    (!env.WEB_ORIGIN.startsWith("https://") || env.ENABLE_DEMO_ADAPTER)
  )
    throw new Error("Production requires HTTPS and ENABLE_DEMO_ADAPTER=false");
  const oidc = [env.OIDC_ISSUER, env.OIDC_CLIENT_ID, env.OIDC_CLIENT_SECRET].filter(Boolean).length;
  if (oidc !== 0 && oidc !== 3)
    throw new Error(
      "Set OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_CLIENT_SECRET together, or none of them",
    );
  if (env.OIDC_ISSUER && env.NODE_ENV === "production" && !env.OIDC_ISSUER.startsWith("https://"))
    throw new Error("Production requires an HTTPS OIDC_ISSUER");
  return env;
}

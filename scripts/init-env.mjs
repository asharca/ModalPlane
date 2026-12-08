import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync(".env")) {
  console.log(".env already exists; it was NOT overwritten.");
} else {
  const password = randomBytes(24).toString("hex");
  const secret = randomBytes(48).toString("hex");
  const template = readFileSync(".env.example", "utf8")
    .replace(
      "BETTER_AUTH_SECRET=replace-with-at-least-32-random-characters",
      `BETTER_AUTH_SECRET=${secret}`,
    )
    .replace("POSTGRES_PASSWORD=replace-with-generated-password", `POSTGRES_PASSWORD=${password}`)
    .replace(
      "postgresql://modalplane:replace-me@localhost:5432/modalplane",
      `postgresql://modalplane:${password}@localhost:5432/modalplane`,
    );
  writeFileSync(".env", template, { flag: "wx", mode: 0o600 });
  console.log("Generated .env with random credentials. Values are not printed.");
}
mkdirSync("config", { recursive: true });
if (!existsSync("config/models.local.json"))
  copyFileSync("config/models.example.json", "config/models.local.json");
console.log("Next: start Postgres, run pnpm db:migrate, then pnpm user:create.");

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const locked = existsSync("pnpm-lock.yaml");
if (!locked)
  console.warn(
    "BOOTSTRAP: no lockfile yet. Resolve dependencies once, review pnpm-lock.yaml, then commit it. Subsequent installs are frozen.",
  );
const result = spawnSync(
  "pnpm",
  ["install", locked ? "--frozen-lockfile" : "--no-frozen-lockfile"],
  { stdio: "inherit", shell: process.platform === "win32" },
);
process.exit(result.status ?? 1);

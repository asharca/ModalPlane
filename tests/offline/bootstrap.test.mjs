import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), "modalplane-bootstrap-"));
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("local setup generates private random credentials and never overwrites them", () =>
  fixture(async (root) => {
    await mkdir(join(root, "config"));
    for (const file of [".env.example", "config/models.example.json"])
      await copyFile(resolve(file), join(root, file));
    const script = resolve("scripts/init-env.mjs");
    const firstOutput = execFileSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    const first = await readFile(join(root, ".env"), "utf8");
    const secret = first.match(/^BETTER_AUTH_SECRET=(.+)$/m)[1];
    assert.match(secret, /^[a-f0-9]{96}$/);
    assert.ok(!firstOutput.includes(secret));
    assert.equal((await stat(join(root, ".env"))).mode & 0o777, 0o600);
    execFileSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    assert.equal(await readFile(join(root, ".env"), "utf8"), first);
  }));

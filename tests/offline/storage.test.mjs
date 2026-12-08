import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalStorage } from "../../packages/storage/src/local.ts";

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), "modalplane-test-"));
  try {
    await fn(new LocalStorage(root), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
async function* bytes(...values) {
  for (const value of values) yield new TextEncoder().encode(value);
}
test("stream stores exact bytes and server-computed SHA256", () =>
  fixture(async (store) => {
    const key = randomUUID();
    const result = await store.writeStream(key, bytes("ab", "cd"), 8, 4);
    assert.equal(result.byteSize, 4);
    assert.equal(result.sha256, createHash("sha256").update("abcd").digest("hex"));
    assert.equal(await readFile(store.path(key), "utf8"), "abcd");
  }));
test("stream rejects oversized payload and cleans temporary files", () =>
  fixture(async (store, root) => {
    await assert.rejects(store.writeStream(randomUUID(), bytes("abc", "def"), 4));
    assert.deepEqual(await readdir(root), []);
  }));
test("stream rejects a larger than declared body even below global limit", () =>
  fixture(async (store, root) => {
    await assert.rejects(store.writeStream(randomUUID(), bytes("abc"), 100, 2));
    assert.deepEqual(await readdir(root), []);
  }));
test("stream rejects truncated content", () =>
  fixture(async (store, root) => {
    await assert.rejects(store.writeStream(randomUUID(), bytes("a"), 100, 3), {
      code: "UPLOAD_SIZE_MISMATCH",
    });
    assert.deepEqual(await readdir(root), []);
  }));
test("storage rejects traversal before writing", () =>
  fixture(async (store) => {
    await assert.rejects(store.writeStream("../../bad", bytes("a"), 10));
  }));
test("failed source removes partial objects", () =>
  fixture(async (store, root) => {
    async function* source() {
      yield new Uint8Array([1]);
      throw new Error("disconnected");
    }
    await assert.rejects(store.writeStream(randomUUID(), source(), 10));
    assert.deepEqual(await readdir(root), []);
  }));
test("private byte writer works for generated output", () =>
  fixture(async (store) => {
    const key = randomUUID();
    await store.writeBytes(key, new Uint8Array([1, 2, 3]));
    assert.equal((await store.stat(key)).size, 3);
    await store.remove(key);
    await assert.rejects(store.stat(key));
  }));
test("repeated storage key cannot overwrite immutable output", () =>
  fixture(async (store, root) => {
    const key = randomUUID();
    await store.writeBytes(key, new TextEncoder().encode("original"));
    await assert.rejects(store.writeBytes(key, new TextEncoder().encode("replacement")), {
      code: "EEXIST",
    });
    assert.equal(await readFile(store.path(key), "utf8"), "original");
    assert.deepEqual(await readdir(root), [key]);
  }));

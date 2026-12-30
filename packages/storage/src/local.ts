import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export class StorageError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "StorageError";
    this.code = code;
  }
}
/** Private local object store. Clients never get storage keys or filesystem paths. */
export class LocalStorage {
  root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  path(key: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key))
      throw new StorageError("INVALID_STORAGE_KEY");
    return join(this.root, key);
  }
  async writeStream(
    key: string,
    source: AsyncIterable<Uint8Array>,
    maxBytes: number | null,
    expectedBytes?: number,
  ) {
    const destination = this.path(key);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temporary = `${destination}.${randomUUID()}.part`;
    const hash = createHash("sha256");
    let byteSize = 0;
    const guard = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        byteSize += chunk.length;
        if (
          (maxBytes !== null && byteSize > maxBytes) ||
          (expectedBytes !== undefined && byteSize > expectedBytes)
        )
          return callback(new StorageError("UPLOAD_TOO_LARGE"));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.from(source),
        guard,
        createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
      );
      if (expectedBytes !== undefined && byteSize !== expectedBytes)
        throw new StorageError("UPLOAD_SIZE_MISMATCH");
      // Atomic, no-replace publication: a repeated key cannot overwrite an asset.
      // The temporary file and destination are on the same local filesystem.
      await link(temporary, destination);
      await rm(temporary, { force: true });
      return { byteSize, sha256: hash.digest("hex") };
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }
  async writeBytes(key: string, bytes: Uint8Array) {
    return this.writeStream(
      key,
      (async function* () {
        yield bytes;
      })(),
      bytes.byteLength,
      bytes.byteLength,
    );
  }
  read(key: string, options?: { start?: number; end?: number }) {
    return createReadStream(this.path(key), options);
  }
  stat(key: string) {
    return stat(this.path(key));
  }
  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
  /** Removes abandoned `.part` staging files older than `maxAgeMs`. */
  async cleanupStalePartFiles(maxAgeMs: number): Promise<number> {
    let entries: string[];
    try {
      entries = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const entry of entries) {
      if (!entry.endsWith(".part")) continue;
      const target = join(this.root, entry);
      try {
        const info = await stat(target);
        if (info.isFile() && info.mtimeMs < cutoff) {
          await rm(target, { force: true });
          removed += 1;
        }
      } catch {
        /* File may have finished linking or already been deleted. */
      }
    }
    return removed;
  }
}

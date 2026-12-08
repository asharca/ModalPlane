import { createHash } from "node:crypto";
import type { Json } from "./types.ts";

// Domain-level canonicalization: arrays preserve order; object key order does not matter.
export function canonicalJson(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value))
    throw new TypeError("Non-finite JSON number");
  return JSON.stringify(value);
}
export function fingerprint(value: Json): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

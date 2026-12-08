import type { Deployment, Input, Operation, TaskStatus } from "./types.ts";

export class DomainError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
  }
}
const edges: Record<TaskStatus, readonly TaskStatus[]> = {
  queued: ["running", "canceled"],
  running: ["succeeded", "failed", "cancel_requested", "queued"],
  cancel_requested: ["canceled", "failed"],
  succeeded: [],
  failed: [],
  canceled: [],
};
export const isTerminal = (status: TaskStatus) => edges[status].length === 0;
export const mayTransition = (from: TaskStatus, to: TaskStatus) => edges[from].includes(to);
export function cancellationTarget(status: TaskStatus, supportsCancel: boolean): TaskStatus {
  if (status === "queued") return "canceled";
  if (status === "cancel_requested" || status === "canceled") return status;
  if (status === "running" && supportsCancel) return "cancel_requested";
  throw new DomainError("CANCEL_NOT_SUPPORTED", 409);
}
export function validateFilename(filename: string) {
  const hasBadChar = Array.from(filename).some((ch) => {
    const code = ch.charCodeAt(0);
    return ch === "/" || ch === "\\" || code < 32 || code === 127;
  });
  if (!filename || filename.length > 180 || hasBadChar || filename === "." || filename === "..") {
    throw new DomainError("INVALID_FILENAME");
  }
  return filename;
}
export function assertOwnedReadyAsset(
  asset: { ownerId: string; status: string } | undefined,
  userId: string,
) {
  if (!asset || asset.ownerId !== userId || asset.status !== "ready") {
    throw new DomainError("ASSET_NOT_FOUND", 404);
  }
}
/**
 * Checks a task's ordered inputs against the deployment's named slots. A slot may appear several
 * times only when it is an asset slot with maxItems > 1; text slots hold at most one value.
 */
export function validateInputs(
  deployment: Deployment,
  operation: Operation,
  inputs: Input[],
  assets: {
    id: string;
    ownerId: string;
    status: string;
    mimeType: string | null;
    byteSize: number;
  }[],
  userId: string,
) {
  if (deployment.operation !== operation) throw new DomainError("OPERATION_NOT_SUPPORTED");
  const counts = new Map<string, number>();
  for (const input of inputs) {
    const slot = deployment.inputs.find((item) => item.name === input.slot);
    if (!slot) throw new DomainError("INPUT_SLOT_UNKNOWN");
    const count = (counts.get(slot.name) ?? 0) + 1;
    counts.set(slot.name, count);
    if (slot.type === "text") {
      if (input.type !== "text") throw new DomainError("INPUT_TYPE_MISMATCH");
      if (count > 1) throw new DomainError("TOO_MANY_INPUTS");
      if (!input.text.trim() || input.text.length > slot.maxChars)
        throw new DomainError("TEXT_LIMIT_EXCEEDED");
      continue;
    }
    if (input.type !== "asset") throw new DomainError("INPUT_TYPE_MISMATCH");
    if (count > slot.maxItems) throw new DomainError("TOO_MANY_INPUTS");
    const asset = assets.find((item) => item.id === input.assetId);
    assertOwnedReadyAsset(asset, userId);
    if (!asset || !slot.mimeTypes.includes(asset.mimeType ?? ""))
      throw new DomainError("FILE_TYPE_NOT_SUPPORTED");
    if (asset.byteSize > slot.maxBytes) throw new DomainError("MODEL_FILE_LIMIT_EXCEEDED");
  }
  for (const slot of deployment.inputs) {
    if (slot.required && !counts.has(slot.name)) throw new DomainError("INPUT_REQUIRED");
  }
}

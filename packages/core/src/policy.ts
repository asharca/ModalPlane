import type { Deployment, Input, Operation, TaskStatus } from "./types.ts";

export class DomainError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 400) {
    super(code); this.name = "DomainError"; this.code = code; this.status = status;
  }
}
const edges: Record<TaskStatus, readonly TaskStatus[]> = {
  queued: ["running", "canceled"],
  running: ["succeeded", "failed", "cancel_requested", "queued"],
  cancel_requested: ["canceled", "failed"],
  succeeded: [], failed: [], canceled: [],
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
  if (!filename || filename.length > 180 || /[\/\\\x00-\x1f\x7f]/u.test(filename) || filename === "." || filename === "..") {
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
export function validateInputs(
  deployment: Deployment, operation: Operation, inputs: Input[],
  assets: { id: string; ownerId: string; status: string; mimeType: string | null; byteSize: number }[],
  userId: string,
) {
  if (deployment.operation !== operation) throw new DomainError("OPERATION_NOT_SUPPORTED");
  // v0.1 intentionally accepts ONE input. The protocol already permits a list for later workflows.
  if (inputs.length !== 1) throw new DomainError("EXACTLY_ONE_INPUT_REQUIRED");
  const input = inputs[0];
  if (input.type === "text") {
    if (!deployment.acceptsText) throw new DomainError("TEXT_NOT_SUPPORTED");
    if (!input.text.trim() || input.text.length > deployment.maxTextChars) throw new DomainError("TEXT_LIMIT_EXCEEDED");
  } else {
    const asset = assets.find((item) => item.id === input.assetId);
    assertOwnedReadyAsset(asset, userId);
    if (!asset || !deployment.acceptedMimeTypes.includes(asset.mimeType ?? "")) throw new DomainError("FILE_TYPE_NOT_SUPPORTED");
    if (asset.byteSize > deployment.maxInputBytes) throw new DomainError("MODEL_FILE_LIMIT_EXCEEDED");
  }
}

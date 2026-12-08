export class ApiError extends Error {
  code: string; status: number;
  constructor(code: string, status: number) { super(code); this.name = "ApiError"; this.code = code; this.status = status; }
}
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...options, credentials: "include" });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(data.error?.code ?? "REQUEST_FAILED", response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export function jsonRequest<T>(path: string, body: unknown, headers: Record<string, string> = {}) {
  return request<T>(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
}
const messages: Record<string, string> = {
  UNAUTHENTICATED: "登录已失效，请重新登录。", INVALID_ORIGIN: "请求来源与服务器配置不一致。",
  INVALID_REQUEST: "参数无效，请检查输入。", MODEL_NOT_AVAILABLE: "该模型当前未启用。",
  ACTIVE_TASK_LIMIT: "进行中的任务达到上限，请等待任务完成。", ASSET_QUOTA_EXCEEDED: "文件数量或存储配额不足。",
  UPLOAD_TOO_LARGE: "文件超过上传大小限制。", FILE_TYPE_NOT_SUPPORTED: "不支持该文件的真实格式。",
  MODEL_FILE_LIMIT_EXCEEDED: "文件超过所选模型的限制。", ASSET_NOT_FOUND: "文件不存在或未上传完成。",
  ASSET_IN_USE: "文件已被任务引用，当前不能删除。", ASSET_BUSY: "文件正在上传。",
  CANCEL_NOT_SUPPORTED: "当前任务已结束，或模型不支持执行中取消。", IDEMPOTENCY_CONFLICT: "同一请求标识对应了不同的参数，请重新提交。",
  UPLOAD_SIZE_MISMATCH: "上传大小与声明不符，请重新上传。", UPLOAD_NOT_AVAILABLE: "该上传已使用，请重新创建上传。",
  INPUT_SLOT_UNKNOWN: "所选模型不接受其中某项输入，请刷新页面后重试。", INPUT_TYPE_MISMATCH: "输入类型与所选模型的要求不符。",
  INPUT_REQUIRED: "缺少所选模型要求的输入，请补全后再提交。", TOO_MANY_INPUTS: "输入数量超过所选模型的限制。",
  TEXT_LIMIT_EXCEEDED: "文字超过所选模型允许的长度。", OPERATION_NOT_SUPPORTED: "所选模型不支持该操作。",
  TASK_PROTOCOL_RETIRED: "平台升级后旧任务已停止执行，请重新提交。",
};
/** Chinese text for a known error code, also used for task `errorCode`s; undefined when the code is unknown. */
export const errorCodeMessage = (code: string): string | undefined => Object.hasOwn(messages, code) ? messages[code] : undefined;
export function message(error: unknown): string {
  if (error instanceof ApiError) return errorCodeMessage(error.code) ?? `请求失败：${error.code}`;
  return error instanceof Error ? error.message : "请求失败，请重试。";
}
export const formatBytes = (n: number) => n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
export const formatTime = (value: string) => new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));

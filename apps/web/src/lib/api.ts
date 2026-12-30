export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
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

export function jsonRequest<T>(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  method: "POST" | "PUT" = "POST",
) {
  return request<T>(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const messages: Record<string, string> = {
  UNAUTHENTICATED: "登录已失效，请重新登录。",
  FORBIDDEN: "当前账号没有管理员权限，无法执行此操作。",
  INVALID_ORIGIN: "请求来源与服务器配置不一致。",
  INVALID_REQUEST: "参数或配置无效，请检查输入。",
  NOT_FOUND: "请求的资源不存在。",
  TASK_NOT_FOUND: "任务不存在或无权访问。",
  TASK_ACTIVE: "任务正在排队或执行中，请先取消后再删除。",
  API_KEY_LIMIT_REACHED: "当前账户的 API 密钥数量已达上限（50 枚），请先吊销不再使用的密钥。",
  MODEL_NOT_AVAILABLE: "该模型部署当前未启用。",
  DEPLOYMENT_ID_RESERVED: "该部署 ID 由系统保留或由静态配置文件管理，无法在线覆盖。",
  CONNECTION_IN_USE: "仍有模型部署绑定此连接，请先解绑或删除对应部署。",
  ACTIVE_TASK_LIMIT: "进行中的任务达到上限，请等待任务完成。",
  ASSET_QUOTA_EXCEEDED: "文件数量或存储配额不足。",
  UPLOAD_TOO_LARGE: "文件超过上传大小限制。",
  FILE_TYPE_NOT_SUPPORTED: "不支持该文件的真实格式。",
  MODEL_FILE_LIMIT_EXCEEDED: "文件超过所选模型的限制。",
  ASSET_NOT_FOUND: "文件不存在或未上传完成。",
  ASSET_IN_USE: "文件已被任务引用，当前不能删除。",
  ASSET_BUSY: "文件正在上传。",
  CANCEL_NOT_SUPPORTED: "当前任务已结束，或模型不支持执行中取消。",
  IDEMPOTENCY_CONFLICT: "同一请求标识对应了不同的参数，请重新提交。",
  UPLOAD_SIZE_MISMATCH: "上传大小与声明不符，请重新上传。",
  UPLOAD_NOT_AVAILABLE: "该上传已使用，请重新创建上传。",
  INPUT_SLOT_UNKNOWN: "所选模型不接受其中某项输入，请刷新页面后重试。",
  INPUT_TYPE_MISMATCH: "输入类型与所选模型的要求不符。",
  INPUT_REQUIRED: "缺少所选模型要求的输入，请补全后再提交。",
  TOO_MANY_INPUTS: "输入数量超过所选模型的限制。",
  TEXT_LIMIT_EXCEEDED: "文字超过所选模型允许的长度。",
  OPERATION_NOT_SUPPORTED: "所选模型不支持该操作。",
  TASK_PROTOCOL_RETIRED: "平台升级后旧任务已停止执行，请重新提交。",
  PROVIDER_NOT_CONFIGURED: "模型服务连接尚未配置完成。",
  PROVIDER_CREDENTIAL_MISSING: "云端模型服务缺少凭据密钥。",
  PROVIDER_REJECTED_REQUEST: "上游模型服务拒绝了请求参数或格式。",
  PROVIDER_EXECUTION_UNCERTAIN: "上游连接超时或中断，结果状态不明；平台不会自动重放付费请求。",
  PROVIDER_TASK_FAILED: "上游异步任务执行失败或已过期。",
  PROVIDER_OUTPUT_TOO_LARGE: "模型返回的结果超过系统文件大小限制。",
  INVALID_PROVIDER_OUTPUT: "模型服务返回了无法识别的响应格式。",
  EMPTY_PROVIDER_OUTPUT: "模型服务返回了空内容。",
  PROVIDER_DID_NOT_RETURN_WAV: "上游语音服务未返回有效的 WAV 音频流。",
  PROVIDER_DID_NOT_RETURN_MP3: "上游语音服务未返回有效的 MP3 音频流。",
  PROVIDER_DID_NOT_RETURN_IMAGE: "上游图像服务未返回有效的图片文件。",
  PROVIDER_DID_NOT_RETURN_VIDEO: "上游视频服务未返回有效的视频流。",
  FFMPEG_FAILED: "视频探测或抽帧处理失败，请确认视频格式完整且系统已安装 ffmpeg。",
  WORKER_FAILED_UNCERTAIN: "执行节点异常中断，队列已停止重试该任务。",
  INVALID_ADAPTER_OUTPUT: "适配器输出不符合平台协议。",
  OAUTH_DISCOVERY_FAILED:
    "无法获取上游平台的 OAuth 元数据或完成动态客户端注册，请确认平台地址正确且已启用 MCP OAuth。",
  OAUTH_STATE_INVALID: "授权状态校验失败或已过期，请重新发起平台授权。",
  OAUTH_EXCHANGE_FAILED: "上游平台拒绝了授权码兑换，请重新授权后重试。",
  OAUTH_SESSION_EXPIRED: "平台授权会话已过期，请重新点击授权连接。",
  OAUTH_READ_ONLY_CONSENT:
    "当前授权仅为只读权限，无法自动创建 API 密钥；请重新授权并勾选读写权限。",
  MODEL_DISCOVERY_FAILED: "拉取上游模型列表失败，请确认连接地址、协议路径与密钥有效。",
  UPSTREAM_MCP_FAILED: "调用上游平台 MCP 接口失败，请确认授权有效或稍后重试。",
  STREAMING_NOT_SUPPORTED: "当前模型部署不支持流式传输接口。",
  RATE_LIMIT_EXCEEDED: "请求过于频繁，请稍后重试。",
  INVALID_ADAPTER_INPUT:
    "输入组合不符合当前模型模式要求（例如参考音频与文字稿需成对提供、指令模式需填写风格指令或双分支 CFG 需同时提供参考音频和指令）。",
  CANNOT_DEMOTE_SELF: "不能取消当前登录账号自身的管理员权限。",
  LAST_ADMIN_PROTECTED: "系统至少需要保留一位管理员，无法降级最后一位管理员。",
};

export const errorCodeMessage = (code: string): string | undefined =>
  Object.hasOwn(messages, code) ? messages[code] : undefined;

export function message(error: unknown): string {
  if (error instanceof ApiError) return errorCodeMessage(error.code) ?? `请求失败：${error.code}`;
  return error instanceof Error ? error.message : "请求失败，请重试。";
}

export const formatBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : n < 1024 ** 3
        ? `${(n / 1024 ** 2).toFixed(1)} MB`
        : `${(n / 1024 ** 3).toFixed(2)} GB`;

export const formatQuotaCount = (limit: number | null) => (limit === null ? "无限" : String(limit));

export const formatQuotaBytes = (limit: number | null) =>
  limit === null ? "无限" : formatBytes(limit);

export const formatTime = (value: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));

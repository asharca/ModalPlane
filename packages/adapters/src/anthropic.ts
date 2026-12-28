import type { AdapterContext, Deployment, ModelAdapter } from "@modalplane/core/types";
import { z } from "zod";
import { ProviderError } from "./errors.ts";
import { providerFetch, readBoundedJson, readStreamToBuffer } from "./http.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_TOKENS = 4096;
const ANTHROPIC_VERSION = "2023-06-01";
const THINKING_ONLY_WARNING =
  "模型仅返回了推理思考过程而未输出最终正文（常见于 maxTokens 过小时在思考阶段截断），请调大最大输出 Token 后重试。";

const anthropicResponseSchema = z.object({
  content: z
    .array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
        thinking: z.string().optional(),
      }),
    )
    .min(1),
});

async function callAnthropicMessages(
  deployment: Deployment,
  context: AdapterContext,
  payload: Record<string, unknown>,
): Promise<{ text: string; warnings: string[] }> {
  await context.progress("calling_model");
  const response = await providerFetch(deployment, context, "/messages", {
    method: "POST",
    authScheme: "x-api-key",
    headers: {
      "Content-Type": "application/json",
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify({ model: deployment.model, ...payload }),
  });
  const raw = await readBoundedJson(response, MAX_JSON_BYTES);
  const parsed = anthropicResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");

  const text = parsed.data.content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text ?? "")
    .join("");
  if (text.trim()) return { text, warnings: [] };

  const thinking = parsed.data.content
    .filter((block) => block.type === "thinking" && typeof block.thinking === "string")
    .map((block) => block.thinking ?? "")
    .join("")
    .trim();
  if (thinking) return { text: thinking, warnings: [THINKING_ONLY_WARNING] };

  throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
}

export const anthropicMessagesAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const textInput = inputs.find((item) => item.slot === "text");
    if (textInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const systemInput = inputs.find((item) => item.slot === "system");
    if (systemInput && systemInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const maxTokens =
      typeof parameters.maxTokens === "number" ? parameters.maxTokens : DEFAULT_MAX_TOKENS;
    const payload: Record<string, unknown> = {
      max_tokens: maxTokens,
      messages: [{ role: "user", content: textInput.text }],
    };
    if (typeof parameters.temperature === "number") payload.temperature = parameters.temperature;
    if (systemInput?.text.trim()) payload.system = systemInput.text;

    const { text, warnings } = await callAnthropicMessages(deployment, context, payload);
    await context.emit({
      kind: "text",
      filename: "response.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const anthropicVisionAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const imageInputs = inputs.filter((item) => item.slot === "image");
    if (!imageInputs.length) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const content: unknown[] = [];
    for (const item of imageInputs) {
      if (item.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
      const bytes = await readStreamToBuffer(
        item.open(),
        Math.min(item.byteSize, MAX_IMAGE_BYTES),
        context.signal,
      );
      content.push({
        type: "image",
        source: {
          type: "base64",
          media_type: item.mimeType,
          data: bytes.toString("base64"),
        },
      });
    }
    content.push({
      type: "text",
      text: promptInput?.text.trim() || "请详细描述并分析提供的图片内容。",
    });

    const maxTokens =
      typeof parameters.maxTokens === "number" ? parameters.maxTokens : DEFAULT_MAX_TOKENS;
    const { text, warnings } = await callAnthropicMessages(deployment, context, {
      max_tokens: maxTokens,
      messages: [{ role: "user", content }],
    });
    await context.emit({
      kind: "text",
      filename: "image-analysis.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

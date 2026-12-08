import type { AdapterContext, Deployment, ModelAdapter } from "@modalplane/core/types";
import { z } from "zod";
import { ProviderError } from "./errors.ts";
import { detectImageFormat, providerFetch, readBoundedJson, readStreamToBuffer } from "./http.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const chatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z
            .union([
              z.string(),
              z.array(z.object({ type: z.string(), text: z.string().optional() })),
            ])
            .nullable(),
          reasoning: z.string().nullable().optional(),
          reasoning_content: z.string().nullable().optional(),
        }),
      }),
    )
    .min(1),
});

export async function callChatCompletions(
  deployment: Deployment,
  context: AdapterContext,
  messages: unknown[],
  extra: Record<string, unknown> = {},
): Promise<{ text: string; warnings: string[] }> {
  await context.progress("calling_model");
  const response = await providerFetch(deployment, context, "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: deployment.model, messages, ...extra }),
  });
  const raw = await readBoundedJson(response, MAX_JSON_BYTES);
  const parsed = chatResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  const message = parsed.data.choices[0]?.message;
  const content = message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((part) => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text ?? "")
            .join("")
        : "";
  if (text.trim()) return { text, warnings: [] };

  const reasoning = (message?.reasoning_content ?? message?.reasoning ?? "").trim();
  if (reasoning) {
    return {
      text: reasoning,
      warnings: [
        "模型仅返回了推理思考过程而未输出最终正文（常见于 maxTokens 过小时在思考阶段截断），请调大最大输出 Token 后重试。",
      ],
    };
  }
  throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
}

export const chatAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const textInput = inputs.find((item) => item.slot === "text");
    if (textInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const systemInput = inputs.find((item) => item.slot === "system");
    if (systemInput && systemInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const messages: unknown[] = [];
    if (systemInput) messages.push({ role: "system", content: systemInput.text });
    messages.push({ role: "user", content: textInput.text });

    const extra: Record<string, unknown> = {};
    if (typeof parameters.temperature === "number") extra.temperature = parameters.temperature;
    if (typeof parameters.maxTokens === "number") extra.max_tokens = parameters.maxTokens;

    const { text, warnings } = await callChatCompletions(deployment, context, messages, extra);
    await context.emit({
      kind: "text",
      filename: "response.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const visionAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const imageInputs = inputs.filter((item) => item.slot === "image");
    if (!imageInputs.length) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const detail =
      parameters.detail === "low" || parameters.detail === "high" ? parameters.detail : "auto";
    const content: unknown[] = [
      { type: "text", text: promptInput?.text.trim() || "请详细描述并分析提供的图片内容。" },
    ];
    for (const item of imageInputs) {
      if (item.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
      const bytes = await readStreamToBuffer(
        item.open(),
        Math.min(item.byteSize, MAX_IMAGE_BYTES),
        context.signal,
      );
      content.push({
        type: "image_url",
        image_url: {
          url: `data:${item.mimeType};base64,${bytes.toString("base64")}`,
          detail,
        },
      });
    }

    const extra: Record<string, unknown> = {};
    if (typeof parameters.maxTokens === "number") extra.max_tokens = parameters.maxTokens;

    const { text, warnings } = await callChatCompletions(
      deployment,
      context,
      [{ role: "user", content }],
      extra,
    );
    await context.emit({
      kind: "text",
      filename: "image-analysis.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const audioChatAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const audioInput = inputs.find((item) => item.slot === "audio");
    if (audioInput?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const bytes = await readStreamToBuffer(
      audioInput.open(),
      Math.min(audioInput.byteSize, MAX_AUDIO_BYTES),
      context.signal,
    );
    const format = audioInput.mimeType.includes("wav") ? "wav" : "mp3";
    const content = [
      { type: "text", text: promptInput?.text.trim() || "请理解并总结这段音频的内容。" },
      {
        type: "input_audio",
        input_audio: {
          data: bytes.toString("base64"),
          format,
        },
      },
    ];
    const extra: Record<string, unknown> = { modalities: ["text"] };
    if (typeof parameters.maxTokens === "number") extra.max_tokens = parameters.maxTokens;

    const { text, warnings } = await callChatCompletions(
      deployment,
      context,
      [{ role: "user", content }],
      extra,
    );
    await context.emit({
      kind: "text",
      filename: "audio-analysis.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

const imageGenResponseSchema = z.object({
  data: z
    .array(
      z.object({
        b64_json: z.string().optional(),
        url: z.string().optional(),
      }),
    )
    .min(1),
});

export const imageGenerateAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const refInput = inputs.find((item) => item.slot === "reference");
    if (refInput && refInput.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");

    const size = typeof parameters.size === "string" ? parameters.size : "1024x1024";
    const count = typeof parameters.count === "number" ? parameters.count : 1;
    const quality = typeof parameters.quality === "string" ? parameters.quality : "auto";

    await context.progress("calling_model");
    let response: Response;
    if (refInput) {
      const refBytes = await readStreamToBuffer(
        refInput.open(),
        Math.min(refInput.byteSize, MAX_IMAGE_BYTES),
        context.signal,
      );
      const form = new FormData();
      form.set("model", deployment.model);
      form.set("prompt", promptInput.text);
      form.set("n", String(count));
      form.set("size", size);
      form.set("response_format", "b64_json");
      form.set(
        "image",
        new File([new Uint8Array(refBytes)], refInput.filename, { type: refInput.mimeType }),
      );
      response = await providerFetch(deployment, context, "/images/edits", {
        method: "POST",
        body: form,
      });
    } else {
      const payload: Record<string, unknown> = {
        model: deployment.model,
        prompt: promptInput.text,
        n: count,
        size,
        response_format: "b64_json",
      };
      if (quality !== "auto") payload.quality = quality;
      response = await providerFetch(deployment, context, "/images/generations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    const raw = await readBoundedJson(response, 32 * 1024 * 1024);
    const parsed = imageGenResponseSchema.safeParse(raw);
    if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");

    const baseOrigin = deployment.connection ? new URL(deployment.connection.baseUrl).origin : null;

    let index = 0;
    for (const item of parsed.data.data) {
      index += 1;
      let bytes: Buffer;
      if (item.b64_json) {
        bytes = Buffer.from(item.b64_json, "base64");
      } else if (item.url && baseOrigin) {
        const resolved = new URL(item.url, deployment.connection!.baseUrl);
        if (resolved.origin !== baseOrigin) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
        const imgRes = await providerFetch(deployment, context, resolved.toString());
        bytes = Buffer.from(await imgRes.arrayBuffer());
      } else {
        throw new ProviderError("INVALID_PROVIDER_OUTPUT");
      }

      const fmt = detectImageFormat(bytes);
      if (!fmt) throw new ProviderError("PROVIDER_DID_NOT_RETURN_IMAGE");
      await context.emit({
        kind: "image",
        filename: `image-${index}.${fmt.ext}`,
        mimeType: fmt.mime,
        body: bytes,
      });
    }
    return { state: "completed", warnings: [] };
  },
};

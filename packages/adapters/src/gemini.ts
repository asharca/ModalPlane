import type { AdapterContext, Deployment, ModelAdapter } from "@modalplane/core/types";
import { z } from "zod";
import { ProviderError } from "./errors.ts";
import { detectImageFormat, providerFetch, readBoundedJson, readStreamToBuffer } from "./http.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_GEN_JSON_BYTES = 32 * 1024 * 1024;
const MAX_INLINE_ASSET_BYTES = 20 * 1024 * 1024;
const THINKING_ONLY_WARNING =
  "模型仅返回了推理思考过程而未输出最终正文（常见于 maxTokens 过小时在思考阶段截断），请调大最大输出 Token 后重试。";

const geminiInlineDataSchema = z.object({
  mimeType: z.string().optional(),
  mime_type: z.string().optional(),
  data: z.string(),
});

const geminiPartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  inlineData: geminiInlineDataSchema.optional(),
  inline_data: geminiInlineDataSchema.optional(),
});

const geminiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(geminiPartSchema).default([]),
          })
          .optional(),
      }),
    )
    .min(1),
});

function geminiGeneratePath(model: string): string {
  const cleanModel = model.replace(/^models\//, "");
  return `/models/${encodeURIComponent(cleanModel)}:generateContent`;
}

function normalizeGeminiAudioMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower === "audio/x-wav") return "audio/wav";
  if (lower === "audio/x-flac") return "audio/flac";
  if (lower === "audio/x-m4a") return "audio/mp4";
  return mimeType;
}

async function callGeminiGenerate(
  deployment: Deployment,
  context: AdapterContext,
  payload: Record<string, unknown>,
  maxJsonBytes = MAX_JSON_BYTES,
): Promise<z.infer<typeof geminiPartSchema>[]> {
  await context.progress("calling_model");
  const response = await providerFetch(deployment, context, geminiGeneratePath(deployment.model), {
    method: "POST",
    authScheme: "x-goog-api-key",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const raw = await readBoundedJson(response, maxJsonBytes);
  const parsed = geminiResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  return parsed.data.candidates[0]?.content?.parts ?? [];
}

function extractGeminiText(parts: z.infer<typeof geminiPartSchema>[]): {
  text: string;
  warnings: string[];
} {
  const text = parts
    .filter((part) => !part.thought && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("");
  if (text.trim()) return { text, warnings: [] };

  const thinking = parts
    .filter((part) => part.thought && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("")
    .trim();
  if (thinking) return { text: thinking, warnings: [THINKING_ONLY_WARNING] };

  throw new ProviderError("EMPTY_PROVIDER_OUTPUT");
}

function buildGenerationConfig(parameters: Record<string, unknown>): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (typeof parameters.temperature === "number") config.temperature = parameters.temperature;
  if (typeof parameters.maxTokens === "number") config.maxOutputTokens = parameters.maxTokens;
  return config;
}

export const geminiGenerateAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const textInput = inputs.find((item) => item.slot === "text");
    if (textInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const systemInput = inputs.find((item) => item.slot === "system");
    if (systemInput && systemInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const payload: Record<string, unknown> = {
      contents: [{ role: "user", parts: [{ text: textInput.text }] }],
    };
    if (systemInput?.text.trim()) {
      payload.systemInstruction = { parts: [{ text: systemInput.text }] };
    }
    const generationConfig = buildGenerationConfig(parameters);
    if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;

    const parts = await callGeminiGenerate(deployment, context, payload);
    const { text, warnings } = extractGeminiText(parts);
    await context.emit({
      kind: "text",
      filename: "response.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const geminiVisionAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const imageInputs = inputs.filter((item) => item.slot === "image");
    if (!imageInputs.length) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const parts: unknown[] = [];
    for (const item of imageInputs) {
      if (item.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
      const bytes = await readStreamToBuffer(
        item.open(),
        Math.min(item.byteSize, MAX_INLINE_ASSET_BYTES),
        context.signal,
      );
      parts.push({
        inlineData: {
          mimeType: item.mimeType,
          data: bytes.toString("base64"),
        },
      });
    }
    parts.push({ text: promptInput?.text.trim() || "请详细描述并分析提供的图片内容。" });

    const payload: Record<string, unknown> = { contents: [{ role: "user", parts }] };
    const generationConfig = buildGenerationConfig(parameters);
    if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;

    const resParts = await callGeminiGenerate(deployment, context, payload);
    const { text, warnings } = extractGeminiText(resParts);
    await context.emit({
      kind: "text",
      filename: "image-analysis.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const geminiAudioAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const audioInput = inputs.find((item) => item.slot === "audio");
    if (audioInput?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const bytes = await readStreamToBuffer(
      audioInput.open(),
      Math.min(audioInput.byteSize, MAX_INLINE_ASSET_BYTES),
      context.signal,
    );
    const parts: unknown[] = [
      {
        inlineData: {
          mimeType: normalizeGeminiAudioMime(audioInput.mimeType),
          data: bytes.toString("base64"),
        },
      },
      { text: promptInput?.text.trim() || "请理解并总结这段音频的内容。" },
    ];

    const payload: Record<string, unknown> = { contents: [{ role: "user", parts }] };
    const generationConfig = buildGenerationConfig(parameters);
    if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;

    const resParts = await callGeminiGenerate(deployment, context, payload);
    const { text, warnings } = extractGeminiText(resParts);
    await context.emit({
      kind: "text",
      filename: "audio-analysis.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const geminiVideoAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const videoInput = inputs.find((item) => item.slot === "video");
    if (videoInput?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput && promptInput.type !== "text")
      throw new ProviderError("INVALID_ADAPTER_INPUT");

    const bytes = await readStreamToBuffer(
      videoInput.open(),
      Math.min(videoInput.byteSize, MAX_INLINE_ASSET_BYTES),
      context.signal,
    );
    const parts: unknown[] = [
      {
        inlineData: {
          mimeType: videoInput.mimeType,
          data: bytes.toString("base64"),
        },
      },
      { text: promptInput?.text.trim() || "请描述视频中的主要场景、声音、动作变化与核心信息。" },
    ];

    const payload: Record<string, unknown> = { contents: [{ role: "user", parts }] };
    const generationConfig = buildGenerationConfig(parameters);
    if (Object.keys(generationConfig).length) payload.generationConfig = generationConfig;

    const resParts = await callGeminiGenerate(deployment, context, payload);
    const { text, warnings } = extractGeminiText(resParts);
    await context.emit({
      kind: "text",
      filename: "video-summary.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(text),
    });
    return { state: "completed", warnings };
  },
};

export const geminiImageGenerateAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const promptInput = inputs.find((item) => item.slot === "prompt");
    if (promptInput?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    const refInput = inputs.find((item) => item.slot === "reference");
    if (refInput && refInput.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");

    const parts: unknown[] = [];
    if (refInput) {
      const refBytes = await readStreamToBuffer(
        refInput.open(),
        Math.min(refInput.byteSize, MAX_INLINE_ASSET_BYTES),
        context.signal,
      );
      parts.push({
        inlineData: {
          mimeType: refInput.mimeType,
          data: refBytes.toString("base64"),
        },
      });
    }
    parts.push({ text: promptInput.text });

    const aspectRatio = typeof parameters.aspectRatio === "string" ? parameters.aspectRatio : "1:1";
    const payload: Record<string, unknown> = {
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: { aspectRatio },
      },
    };

    const resParts = await callGeminiGenerate(
      deployment,
      context,
      payload,
      MAX_IMAGE_GEN_JSON_BYTES,
    );
    let imageIndex = 0;
    for (const part of resParts) {
      const inline = part.inlineData ?? part.inline_data;
      if (!inline?.data) continue;
      const bytes = Buffer.from(inline.data, "base64");
      const fmt = detectImageFormat(bytes);
      if (!fmt) throw new ProviderError("PROVIDER_DID_NOT_RETURN_IMAGE");
      imageIndex += 1;
      await context.emit({
        kind: "image",
        filename: `image-${imageIndex}.${fmt.ext}`,
        mimeType: fmt.mime,
        body: bytes,
      });
    }
    if (imageIndex === 0) throw new ProviderError("PROVIDER_DID_NOT_RETURN_IMAGE");
    return { state: "completed", warnings: [] };
  },
};

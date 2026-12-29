// Capability descriptors only. This module must stay free of provider SDK imports so the API
// and catalog can read limits and parameter schemas without loading adapter implementations.

import type { AdapterDescriptor } from "@modalplane/core";
import { z } from "zod";

const MiB = 1024 ** 2;

export const demoDescriptor: AdapterDescriptor = {
  id: "demo.echo",
  operation: "system.echo",
  inputs: [{ name: "text", label: "文本", type: "text", required: true, maxChars: 20_000 }],
  outputs: ["text"],
  parameters: z.strictObject({ delayMs: z.number().int().min(0).max(5000).default(300) }),
  replaySafe: true,
  supportsCancel: true,
  requiresConnection: false,
};

const chatDescriptor: AdapterDescriptor = {
  id: "openai-compatible.chat",
  operation: "text.generate",
  inputs: [
    { name: "text", label: "提示词 / 正文", type: "text", required: true, maxChars: 32_000 },
    { name: "system", label: "系统提示", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    temperature: z.number().min(0).max(2).default(0.7),
    maxTokens: z.number().int().min(64).max(32_768).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const visionDescriptor: AdapterDescriptor = {
  id: "openai-compatible.vision",
  operation: "image.describe",
  inputs: [
    {
      name: "image",
      label: "图片",
      type: "asset",
      required: true,
      maxItems: 4,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    detail: z.enum(["auto", "low", "high"]).default("auto"),
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const transcriptionDescriptor: AdapterDescriptor = {
  id: "openai-compatible.transcription",
  operation: "audio.transcribe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 25 * MiB,
      mimeTypes: [
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/ogg",
        "audio/flac",
        "audio/x-flac",
        "audio/x-m4a",
        "audio/mp4",
        "audio/webm",
      ],
    },
    { name: "prompt", label: "上下文提示词", type: "text", required: false, maxChars: 2_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    language: z
      .string()
      .regex(/^[a-z]{2,3}$/)
      .optional(),
  }),
  // A paid remote call may have run even when the response was lost.
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const audioChatDescriptor: AdapterDescriptor = {
  id: "openai-compatible.audio-chat",
  operation: "audio.describe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 25 * MiB,
      mimeTypes: ["audio/wav", "audio/x-wav", "audio/mpeg"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const speechDescriptor: AdapterDescriptor = {
  id: "openai-compatible.speech",
  operation: "audio.synthesize",
  inputs: [{ name: "text", label: "朗读文本", type: "text", required: true, maxChars: 4000 }],
  outputs: ["audio"],
  parameters: z.strictObject({
    voice: z.string().min(1).max(80).default("alloy"),
    speed: z.number().min(0.25).max(4).default(1),
    format: z.enum(["wav", "mp3"]).default("wav"),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const imageGenerateDescriptor: AdapterDescriptor = {
  id: "openai-compatible.image-generate",
  operation: "image.generate",
  inputs: [
    { name: "prompt", label: "画面描述词", type: "text", required: true, maxChars: 4_000 },
    {
      name: "reference",
      label: "参考图",
      type: "asset",
      required: false,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp"],
    },
  ],
  outputs: ["image"],
  parameters: z.strictObject({
    size: z.enum(["1024x1024", "1536x1024", "1024x1536", "512x512"]).default("1024x1024"),
    quality: z.enum(["auto", "low", "medium", "high"]).default("auto"),
    count: z.number().int().min(1).max(4).default(1),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const videoFramesDescriptor: AdapterDescriptor = {
  id: "openai-compatible.video-frames",
  operation: "video.describe",
  inputs: [
    {
      name: "video",
      label: "视频文件",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 100 * MiB,
      mimeTypes: ["video/mp4", "video/webm", "video/quicktime"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxFrames: z.number().int().min(1).max(16).default(8),
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const videoGenerateDescriptor: AdapterDescriptor = {
  id: "openai-compatible.video-generate",
  operation: "video.generate",
  inputs: [
    { name: "prompt", label: "视频描述词", type: "text", required: true, maxChars: 4_000 },
    {
      name: "reference",
      label: "参考首帧图",
      type: "asset",
      required: false,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp"],
    },
  ],
  outputs: ["video"],
  parameters: z.strictObject({
    seconds: z.enum(["4", "8", "12"]).default("4"),
    size: z.enum(["1280x720", "720x1280"]).default("1280x720"),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const mineruDescriptor: AdapterDescriptor = {
  id: "mineru.v2",
  operation: "document.parse",
  inputs: [
    {
      name: "document",
      label: "文档或图片",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 100 * MiB,
      mimeTypes: [
        "application/pdf",
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/tiff",
        "image/gif",
        "image/bmp",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ],
    },
  ],
  outputs: ["document", "json", "image"],
  parameters: z.strictObject({
    backend: z
      .enum(["hybrid-engine", "pipeline", "vlm-engine", "hybrid-http-client", "vlm-http-client"])
      .default("hybrid-engine"),
    effort: z.enum(["medium", "high"]).default("medium"),
    language: z
      .enum([
        "ch",
        "ch_server",
        "korean",
        "ta",
        "te",
        "ka",
        "th",
        "el",
        "arabic",
        "east_slavic",
        "cyrillic",
        "devanagari",
      ])
      .default("ch"),
    parseMethod: z.enum(["auto", "ocr", "txt"]).default("auto"),
    formulaEnable: z.boolean().default(true),
    tableEnable: z.boolean().default(true),
    imageAnalysis: z.boolean().default(true),
    startPage: z.number().int().min(0).optional(),
    endPage: z.number().int().min(0).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const funasrBatchDescriptor: AdapterDescriptor = {
  id: "funasr.batch",
  operation: "audio.transcribe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 50 * MiB,
      mimeTypes: [
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/ogg",
        "audio/flac",
        "audio/x-flac",
        "audio/x-m4a",
        "audio/mp4",
        "audio/webm",
      ],
    },
  ],
  outputs: ["text"],
  parameters: z.strictObject({}),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const funasrStreamDescriptor: AdapterDescriptor = {
  id: "funasr.stream",
  operation: "audio.transcribe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 50 * MiB,
      mimeTypes: [
        "audio/mpeg",
        "audio/wav",
        "audio/x-wav",
        "audio/ogg",
        "audio/flac",
        "audio/x-flac",
        "audio/x-m4a",
        "audio/mp4",
        "audio/webm",
      ],
    },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    mode: z.enum(["2pass", "online", "offline"]).default("2pass"),
    itn: z.boolean().default(true),
    hotwords: z.string().max(2000).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const cosyvoicePresetDescriptor: AdapterDescriptor = {
  id: "cosyvoice.preset",
  operation: "audio.synthesize",
  inputs: [
    {
      name: "text",
      label: "朗读文本（支持 [breath] / [laughter] / 拼音标音）",
      type: "text",
      required: true,
      maxChars: 4000,
    },
    {
      name: "reference_audio",
      label: "参考音频（可选，1-30 秒，用于音色克隆 / 风格指令 / 跨语种）",
      type: "asset",
      required: false,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/flac", "audio/ogg"],
    },
    {
      name: "prompt_text",
      label: "参考音频文字稿（零样本克隆时填写与参考音频一致的文本）",
      type: "text",
      required: false,
      maxChars: 2000,
    },
    {
      name: "instruction",
      label: "风格指令（方言 / 情绪 / 语速 / 音量，如「请用广东话表达。」，需配合参考音频）",
      type: "text",
      required: false,
      maxChars: 1000,
    },
  ],
  outputs: ["audio"],
  parameters: z.strictObject({
    mode: z.enum(["auto", "preset", "zero_shot", "instruct", "cross_lingual"]).default("auto"),
    voice: z.enum(["warm-companion", "steady-narrator"]).default("warm-companion"),
    customVoice: z.string().trim().min(1).max(80).optional(),
    autoSegment: z.boolean().default(true),
    maxSegmentUnits: z.number().int().min(20).max(160).default(70),
    warmup: z.boolean().default(false),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const breezeTtsDescriptor: AdapterDescriptor = {
  id: "breeze.tts",
  operation: "audio.synthesize",
  inputs: [
    {
      name: "text",
      label: "朗读文本（支持 [笑] [叹气] [咳嗽] [清嗓子] / (laugh) (sigh)）",
      type: "text",
      required: true,
      maxChars: 4000,
    },
    {
      name: "instruction",
      label: "音色设计 / 语气指令（无参考音频=Voice Design；有参考音频=Voice Direction）",
      type: "text",
      required: false,
      maxChars: 2000,
    },
    {
      name: "reference_audio",
      label: "参考音频（可选，用于 Voice Clone / Voice Direction）",
      type: "asset",
      required: false,
      maxItems: 1,
      maxBytes: 25 * MiB,
      mimeTypes: ["audio/wav", "audio/x-wav", "audio/mpeg", "audio/flac", "audio/ogg"],
    },
    {
      name: "ref_text",
      label: "参考音频文字稿（上传参考音频时必填，须与参考音频内容一致）",
      type: "text",
      required: false,
      maxChars: 2000,
    },
  ],
  outputs: ["audio"],
  parameters: z.strictObject({
    cfgScale: z.number().min(0.1).max(10).optional(),
    guidanceScaleRef: z.number().min(0.1).max(10).optional(),
    guidanceScaleIns: z.number().min(0.1).max(10).optional(),
    seed: z.number().int().min(0).max(2_147_483_647).default(42),
    maxNewTokens: z.number().int().min(50).max(1500).default(1500),
    temperature: z.number().min(0.05).max(2).default(0.9),
    topP: z.number().min(0.05).max(1).default(1),
    topK: z.number().int().min(0).max(200).default(0),
    doSample: z.boolean().default(true),
    repetitionPenalty: z.number().min(1).max(2).default(1.1),
    speaker: z.string().trim().min(1).max(32).default("S0"),
    autoSegment: z.boolean().default(true),
    maxSegmentUnits: z.number().int().min(40).max(400).default(160),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
  streaming: ["sse", "ws"],
};

const anthropicMessagesDescriptor: AdapterDescriptor = {
  id: "anthropic.messages",
  operation: "text.generate",
  inputs: [
    { name: "text", label: "提示词 / 正文", type: "text", required: true, maxChars: 64_000 },
    { name: "system", label: "系统提示", type: "text", required: false, maxChars: 16_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    temperature: z.number().min(0).max(1).default(0.7),
    maxTokens: z.number().int().min(64).max(32_768).default(4096),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const anthropicVisionDescriptor: AdapterDescriptor = {
  id: "anthropic.vision",
  operation: "image.describe",
  inputs: [
    {
      name: "image",
      label: "图片",
      type: "asset",
      required: true,
      maxItems: 4,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxTokens: z.number().int().min(64).max(16_384).default(4096),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const geminiGenerateDescriptor: AdapterDescriptor = {
  id: "gemini.generate",
  operation: "text.generate",
  inputs: [
    { name: "text", label: "提示词 / 正文", type: "text", required: true, maxChars: 64_000 },
    { name: "system", label: "系统提示", type: "text", required: false, maxChars: 16_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    temperature: z.number().min(0).max(2).default(0.7),
    maxTokens: z.number().int().min(64).max(32_768).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const geminiVisionDescriptor: AdapterDescriptor = {
  id: "gemini.vision",
  operation: "image.describe",
  inputs: [
    {
      name: "image",
      label: "图片",
      type: "asset",
      required: true,
      maxItems: 4,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const geminiAudioDescriptor: AdapterDescriptor = {
  id: "gemini.audio",
  operation: "audio.describe",
  inputs: [
    {
      name: "audio",
      label: "音频",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: [
        "audio/wav",
        "audio/x-wav",
        "audio/mpeg",
        "audio/ogg",
        "audio/flac",
        "audio/x-flac",
        "audio/mp4",
        "audio/x-m4a",
        "audio/webm",
      ],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const geminiVideoDescriptor: AdapterDescriptor = {
  id: "gemini.video",
  operation: "video.describe",
  inputs: [
    {
      name: "video",
      label: "视频文件",
      type: "asset",
      required: true,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: ["video/mp4", "video/webm", "video/quicktime"],
    },
    { name: "prompt", label: "理解提示词", type: "text", required: false, maxChars: 8_000 },
  ],
  outputs: ["text"],
  parameters: z.strictObject({
    maxTokens: z.number().int().min(64).max(16_384).optional(),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

const geminiImageGenerateDescriptor: AdapterDescriptor = {
  id: "gemini.image-generate",
  operation: "image.generate",
  inputs: [
    { name: "prompt", label: "画面描述词", type: "text", required: true, maxChars: 4_000 },
    {
      name: "reference",
      label: "参考图",
      type: "asset",
      required: false,
      maxItems: 1,
      maxBytes: 20 * MiB,
      mimeTypes: ["image/png", "image/jpeg", "image/webp"],
    },
  ],
  outputs: ["image"],
  parameters: z.strictObject({
    aspectRatio: z.enum(["1:1", "16:9", "9:16", "4:3", "3:4"]).default("1:1"),
  }),
  replaySafe: false,
  supportsCancel: false,
  requiresConnection: true,
};

export const descriptors: Readonly<Record<string, AdapterDescriptor>> = Object.fromEntries(
  [
    demoDescriptor,
    chatDescriptor,
    visionDescriptor,
    transcriptionDescriptor,
    audioChatDescriptor,
    speechDescriptor,
    imageGenerateDescriptor,
    videoFramesDescriptor,
    videoGenerateDescriptor,
    mineruDescriptor,
    funasrBatchDescriptor,
    funasrStreamDescriptor,
    cosyvoicePresetDescriptor,
    breezeTtsDescriptor,
    anthropicMessagesDescriptor,
    anthropicVisionDescriptor,
    geminiGenerateDescriptor,
    geminiVisionDescriptor,
    geminiAudioDescriptor,
    geminiVideoDescriptor,
    geminiImageGenerateDescriptor,
  ].map((descriptor) => [descriptor.id, descriptor]),
);

export function getDescriptor(id: string): AdapterDescriptor {
  if (!Object.hasOwn(descriptors, id)) throw new Error(`Unknown adapter: ${id}`);
  return descriptors[id];
}

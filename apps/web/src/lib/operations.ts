import type { Operation, OutputKind, PublicDeployment } from "@modalplane/core/types";
import type { LucideIcon } from "lucide-react";
import {
  AudioLines,
  Boxes,
  FileText,
  Film,
  FlaskConical,
  Image as ImageIcon,
  MessageSquareText,
  Mic,
  Sparkles,
  Volume2,
} from "lucide-react";

export type OperationGroup = "understand" | "generate";
export type ModalityKind = "text" | "document" | "image" | "audio" | "video" | "json";

export type OperationMeta = {
  operation: Operation;
  label: string;
  detail: string;
  icon: LucideIcon;
  group: OperationGroup;
  inputModalities: ModalityKind[];
  outputModalities: ModalityKind[];
  hideWhenUnavailable?: boolean;
};

export const modalityLabels: Record<ModalityKind, string> = {
  text: "文字",
  document: "文档",
  image: "图片",
  audio: "音频",
  video: "视频",
  json: "JSON",
};

/** Presentation metadata only. Real availability always comes from /api/v1/models. */
export const knownOperations: readonly OperationMeta[] = [
  {
    operation: "text.generate",
    label: "文本生成与对话",
    detail: "提示词生成、改写与推理",
    icon: MessageSquareText,
    group: "generate",
    inputModalities: ["text"],
    outputModalities: ["text"],
  },
  {
    operation: "document.parse",
    label: "文档解析",
    detail: "PDF / Office / 图片提取版面与图片",
    icon: FileText,
    group: "understand",
    inputModalities: ["document"],
    outputModalities: ["document", "json", "image"],
  },
  {
    operation: "image.describe",
    label: "图片理解",
    detail: "视觉识别、OCR 与图文分析",
    icon: ImageIcon,
    group: "understand",
    inputModalities: ["image", "text"],
    outputModalities: ["text"],
  },
  {
    operation: "audio.transcribe",
    label: "音频转写",
    detail: "语音识别为文本",
    icon: Mic,
    group: "understand",
    inputModalities: ["audio"],
    outputModalities: ["text"],
  },
  {
    operation: "audio.describe",
    label: "音频理解",
    detail: "结合提示词分析音频内容",
    icon: AudioLines,
    group: "understand",
    inputModalities: ["audio", "text"],
    outputModalities: ["text"],
  },
  {
    operation: "video.describe",
    label: "视频理解",
    detail: "抽样关键帧分析画面内容",
    icon: Film,
    group: "understand",
    inputModalities: ["video", "text"],
    outputModalities: ["text"],
  },
  {
    operation: "audio.synthesize",
    label: "语音合成",
    detail: "文字转 WAV / MP3 语音",
    icon: Volume2,
    group: "generate",
    inputModalities: ["text"],
    outputModalities: ["audio"],
  },
  {
    operation: "image.generate",
    label: "图片生成",
    detail: "文生图或基于参考图编辑",
    icon: Sparkles,
    group: "generate",
    inputModalities: ["text", "image"],
    outputModalities: ["image"],
  },
  {
    operation: "video.generate",
    label: "视频生成",
    detail: "文本或首帧参考图生成视频",
    icon: Film,
    group: "generate",
    inputModalities: ["text", "image"],
    outputModalities: ["video"],
  },
  {
    operation: "system.echo",
    label: "链路测试（不调用 AI）",
    detail: "验证队列、存储与下载链路",
    icon: FlaskConical,
    group: "understand",
    inputModalities: ["text"],
    outputModalities: ["text"],
    hideWhenUnavailable: true,
  },
];

const knownByOperation = new Map(knownOperations.map((meta) => [meta.operation, meta]));

export const outputKindLabels: Record<OutputKind, string> = {
  text: "文本",
  json: "JSON",
  document: "文档",
  image: "图片",
  audio: "音频",
  video: "视频",
};

const understandingKinds: Record<OutputKind, boolean> = {
  text: true,
  json: true,
  document: true,
  image: false,
  audio: false,
  video: false,
};

export function groupForOutputs(outputs: readonly OutputKind[]): OperationGroup {
  return outputs.every((kind) => understandingKinds[kind]) ? "understand" : "generate";
}

function inferInputModalities(deployments: readonly PublicDeployment[]): ModalityKind[] {
  const found = new Set<ModalityKind>();
  for (const dep of deployments) {
    for (const slot of dep.inputs) {
      if (slot.type === "text") {
        found.add("text");
        continue;
      }
      const mimes = slot.mimeTypes.join(" ");
      if (mimes.includes("pdf") || mimes.includes("officedocument")) found.add("document");
      if (mimes.includes("image/")) found.add("image");
      if (mimes.includes("audio/")) found.add("audio");
      if (mimes.includes("video/")) found.add("video");
    }
  }
  return found.size ? [...found] : ["text"];
}

export function operationMeta(
  operation: Operation,
  deployments: readonly PublicDeployment[] = [],
): OperationMeta {
  const known = knownByOperation.get(operation);
  if (known) return known;
  const matching = deployments.filter((deployment) => deployment.operation === operation);
  const outputs = matching.flatMap((deployment) => deployment.outputs);
  return {
    operation,
    label: operation,
    detail: "已配置的扩展能力",
    icon: Boxes,
    group: groupForOutputs(outputs),
    inputModalities: inferInputModalities(matching),
    outputModalities: outputs.length ? [...new Set(outputs)] : ["text"],
  };
}

export function operationCatalog(deployments: readonly PublicDeployment[]): OperationMeta[] {
  const extra = [...new Set(deployments.map((deployment) => deployment.operation))].filter(
    (operation) => !knownByOperation.has(operation),
  );
  return [...knownOperations, ...extra.map((operation) => operationMeta(operation, deployments))];
}

export const operationLabel = (operation: Operation) => operationMeta(operation).label;

export function compatibleOperationsForAsset(
  mimeType: string | null,
  byteSize: number,
  deployments: readonly PublicDeployment[],
): Array<{ deployment: PublicDeployment; slotName: string }> {
  const mime = (mimeType ?? "").toLowerCase();
  const matches: Array<{ deployment: PublicDeployment; slotName: string }> = [];
  for (const deployment of deployments) {
    for (const slot of deployment.inputs) {
      if (slot.type !== "asset") continue;
      if (byteSize > slot.maxBytes) continue;
      const ok =
        !slot.mimeTypes.length ||
        (!!mime &&
          slot.mimeTypes.some(
            (pattern) =>
              pattern === mime ||
              pattern === "*/*" ||
              (pattern.endsWith("/*") && mime.startsWith(pattern.slice(0, -1))),
          ));
      if (ok) {
        matches.push({ deployment, slotName: slot.name });
        break;
      }
    }
  }
  return matches;
}

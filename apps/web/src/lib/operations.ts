import type { Operation, OutputKind, PublicDeployment } from "@modalplane/core/types";
import type { LucideIcon } from "lucide-react";
import { AudioLines, Boxes, FileText, Film, FlaskConical, Image, Mic } from "lucide-react";

export type OperationGroup = "understand" | "generate";
/** `hideWhenUnavailable`: no "未接入" card when nothing serves it (test-only capabilities). */
export type OperationMeta = {
  operation: Operation;
  label: string;
  detail: string;
  icon: LucideIcon;
  group: OperationGroup;
  hideWhenUnavailable?: boolean;
};

/** Presentation only. Availability always comes from the deployments returned by /api/v1/models. */
export const knownOperations: readonly OperationMeta[] = [
  {
    operation: "document.parse",
    label: "文档解析",
    detail: "文档与版面",
    icon: FileText,
    group: "understand",
  },
  {
    operation: "audio.transcribe",
    label: "音频转写",
    detail: "声音转文字",
    icon: Mic,
    group: "understand",
  },
  {
    operation: "image.describe",
    label: "图片理解",
    detail: "图片描述",
    icon: Image,
    group: "understand",
  },
  {
    operation: "video.describe",
    label: "视频理解",
    detail: "画面与时间线",
    icon: Film,
    group: "understand",
  },
  {
    operation: "audio.synthesize",
    label: "文字转语音",
    detail: "文字转声音",
    icon: AudioLines,
    group: "generate",
  },
  {
    operation: "image.generate",
    label: "图片生成",
    detail: "文字转图片",
    icon: Image,
    group: "generate",
  },
  {
    operation: "video.generate",
    label: "视频生成",
    detail: "文字转视频",
    icon: Film,
    group: "generate",
  },
  {
    operation: "system.echo",
    label: "链路测试（不调用 AI）",
    detail: "不调用 AI",
    icon: FlaskConical,
    group: "understand",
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

/** Groups an unknown operation by what its deployments produce: only textual outputs count as understanding. */
export function groupForOutputs(outputs: readonly OutputKind[]): OperationGroup {
  return outputs.every((kind) => understandingKinds[kind]) ? "understand" : "generate";
}

/** Metadata for any operation id; unknown ids fall back to the raw id and a group derived from the deployments serving it. */
export function operationMeta(
  operation: Operation,
  deployments: readonly PublicDeployment[] = [],
): OperationMeta {
  const known = knownByOperation.get(operation);
  if (known) return known;
  const outputs = deployments
    .filter((deployment) => deployment.operation === operation)
    .flatMap((deployment) => deployment.outputs);
  return {
    operation,
    label: operation,
    detail: "已配置的扩展能力",
    icon: Boxes,
    group: groupForOutputs(outputs),
  };
}

/** Known operations in display order, followed by any extra operation that a configured deployment serves. */
export function operationCatalog(deployments: readonly PublicDeployment[]): OperationMeta[] {
  const extra = [...new Set(deployments.map((deployment) => deployment.operation))].filter(
    (operation) => !knownByOperation.has(operation),
  );
  return [...knownOperations, ...extra.map((operation) => operationMeta(operation, deployments))];
}

export const operationLabel = (operation: Operation) => operationMeta(operation).label;

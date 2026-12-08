import { setTimeout } from "node:timers/promises";
import type { ModelAdapter } from "@modalplane/core/types";
import { ProviderError } from "./errors.ts";

export const demoAdapter: ModelAdapter = {
  async start(_deployment, inputs, parameters, context) {
    const input = inputs.find((item) => item.slot === "text");
    if (input?.type !== "text") throw new ProviderError("INVALID_ADAPTER_INPUT");
    await context.progress("testing_pipeline");
    await setTimeout(Number(parameters.delayMs ?? 300), undefined, { signal: context.signal });
    await context.emit({
      kind: "text",
      filename: "pipeline-test.txt",
      mimeType: "text/plain",
      body: new TextEncoder().encode(`这是链路测试结果，不是 AI 输出。\n\n${input.text}`),
    });
    return { state: "completed", warnings: ["测试适配器仅回显输入，不调用任何模型。"] };
  },
};

import { setTimeout } from "node:timers/promises";
import type { ModelAdapter } from "@modalplane/core/types";
export const demoAdapter: ModelAdapter = {
  async execute(_deployment, inputs, parameters, context) {
    const input = inputs[0];
    if (!input || input.type !== "text") throw new Error("Demo requires text");
    await context.progress("testing_pipeline");
    await setTimeout(Number(parameters.delayMs ?? 300), undefined, { signal: context.signal });
    return {
      outputs: [{ kind: "text", filename: "pipeline-test.txt", mimeType: "text/plain", bytes: new TextEncoder().encode(`这是链路测试结果，不是 AI 输出。\n\n${input.text}`) }],
      warnings: ["测试适配器仅回显输入，不调用任何模型。"],
    };
  },
};

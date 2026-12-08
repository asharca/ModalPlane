import type { Json, ModelAdapter } from "@modalplane/core/types";
import { z } from "zod";
import { ProviderError } from "./errors.ts";
import { detectImageFormat, providerFetch, readBoundedJson, readStreamToBuffer } from "./http.ts";

const MAX_DOC_BYTES = 100 * 1024 * 1024;
const MAX_RESULT_JSON_BYTES = 32 * 1024 * 1024;
const MAX_EXTRACTED_IMAGES = 56;
const MAX_POLL_ERRORS = 10;

const SUPPORTED_STATES = new Set([
  "pending",
  "queued",
  "processing",
  "running",
  "completed",
  "done",
  "success",
  "failed",
  "error",
]);

const mineruHandleSchema = z.object({
  taskId: z.string().min(1),
  statusUrl: z.string().url(),
  resultUrl: z.string().url(),
  pollErrors: z.number().int().min(0).default(0),
});

function resolveSameOrigin(baseUrl: string, candidate: unknown): string {
  if (typeof candidate !== "string" || !candidate.trim()) {
    throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  }
  const base = new URL(`${baseUrl.replace(/\/+$/, "")}/`);
  const resolved = new URL(candidate, base);
  if (resolved.origin !== base.origin) {
    throw new ProviderError("INVALID_PROVIDER_OUTPUT");
  }
  return resolved.toString();
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export const mineruAdapter: ModelAdapter = {
  async start(deployment, inputs, parameters, context) {
    const docInput = inputs.find((item) => item.slot === "document");
    if (docInput?.type !== "asset") throw new ProviderError("INVALID_ADAPTER_INPUT");
    if (!deployment.connection) throw new ProviderError("PROVIDER_NOT_CONFIGURED");

    const startPage = typeof parameters.startPage === "number" ? parameters.startPage : undefined;
    const endPage = typeof parameters.endPage === "number" ? parameters.endPage : undefined;
    if (startPage !== undefined && endPage !== undefined && endPage < startPage) {
      throw new ProviderError("INVALID_ADAPTER_INPUT");
    }

    const bytes = await readStreamToBuffer(
      docInput.open(),
      Math.min(docInput.byteSize, MAX_DOC_BYTES),
      context.signal,
    );

    const form = new FormData();
    form.append(
      "files",
      new File([new Uint8Array(bytes)], docInput.filename, { type: docInput.mimeType }),
    );
    form.append("return_md", "true");
    form.append("return_content_list", "true");
    form.append("return_middle_json", "true");
    form.append("return_images", "true");
    form.append("return_model_output", "false");
    form.append("response_format_zip", "false");
    form.append("return_original_file", "false");
    form.append("client_side_output_generation", "false");
    form.append("backend", String(parameters.backend ?? "hybrid-engine"));
    form.append("effort", String(parameters.effort ?? "medium"));
    form.append("lang_list", String(parameters.language ?? "ch"));
    form.append("parse_method", String(parameters.parseMethod ?? "auto"));
    form.append("formula_enable", String(parameters.formulaEnable ?? true));
    form.append("table_enable", String(parameters.tableEnable ?? true));
    form.append("image_analysis", String(parameters.imageAnalysis ?? true));
    if (startPage !== undefined) form.append("start_page_id", String(startPage));
    if (endPage !== undefined) form.append("end_page_id", String(endPage));

    await context.progress("calling_model");
    const response = await providerFetch(deployment, context, "/tasks", {
      method: "POST",
      body: form,
    });
    if (response.status !== 202 && response.status !== 201 && response.status !== 200) {
      throw new ProviderError("PROVIDER_REJECTED_REQUEST");
    }
    const json = await readBoundedJson(response, 1024 * 1024);
    if (!isRecord(json) || typeof json.task_id !== "string" || !json.task_id.trim()) {
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    }
    const baseUrl = deployment.connection.baseUrl;
    const statusUrl = resolveSameOrigin(baseUrl, json.status_url);
    const resultUrl = resolveSameOrigin(baseUrl, json.result_url);

    return {
      state: "waiting",
      handle: {
        taskId: json.task_id,
        statusUrl,
        resultUrl,
        pollErrors: 0,
      } satisfies Json,
      pollAfterSeconds: 2,
    };
  },

  async resume(deployment, rawHandle, context) {
    if (!deployment.connection) throw new ProviderError("PROVIDER_NOT_CONFIGURED");
    const parsed = mineruHandleSchema.safeParse(rawHandle);
    if (!parsed.success) throw new ProviderError("INVALID_ADAPTER_INPUT");
    const { taskId, pollErrors } = parsed.data;
    const baseUrl = deployment.connection.baseUrl;
    const statusUrl = resolveSameOrigin(baseUrl, parsed.data.statusUrl);
    const resultUrl = resolveSameOrigin(baseUrl, parsed.data.resultUrl);

    let statusJson: unknown;
    try {
      const statusRes = await providerFetch(deployment, context, statusUrl, {}, 30_000);
      statusJson = await readBoundedJson(statusRes, 1024 * 1024);
    } catch (error) {
      if (
        error instanceof ProviderError &&
        error.code === "PROVIDER_EXECUTION_UNCERTAIN" &&
        pollErrors + 1 < MAX_POLL_ERRORS
      ) {
        return {
          state: "waiting",
          handle: { taskId, statusUrl, resultUrl, pollErrors: pollErrors + 1 },
          pollAfterSeconds: Math.min(15, 3 + pollErrors * 2),
        };
      }
      throw error;
    }

    if (!isRecord(statusJson)) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    const state = String(statusJson.status ?? "unknown").toLowerCase();
    if (!SUPPORTED_STATES.has(state)) throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    if (state === "failed" || state === "error") throw new ProviderError("PROVIDER_TASK_FAILED");
    if (state !== "completed" && state !== "done" && state !== "success") {
      await context.progress("waiting_remote");
      return {
        state: "waiting",
        handle: { taskId, statusUrl, resultUrl, pollErrors: 0 },
        pollAfterSeconds: 3,
      };
    }

    await context.progress("downloading_result");
    const resultRes = await providerFetch(deployment, context, resultUrl, {}, 60_000);
    if (resultRes.status === 202) {
      return {
        state: "waiting",
        handle: { taskId, statusUrl, resultUrl, pollErrors: 0 },
        pollAfterSeconds: 3,
      };
    }
    const resultJson = await readBoundedJson(resultRes, MAX_RESULT_JSON_BYTES);
    if (!isRecord(resultJson) || !isRecord(resultJson.results)) {
      throw new ProviderError("INVALID_PROVIDER_OUTPUT");
    }

    const entries = Object.values(resultJson.results).filter(isRecord);
    if (!entries.length) throw new ProviderError("INVALID_PROVIDER_OUTPUT");

    const markdownParts: string[] = [];
    const contentList: Record<string, unknown>[] = [];
    const pages: { width: number; height: number }[] = [];
    const warnings: string[] = [];
    let emittedImages = 0;

    for (const entry of entries) {
      if (typeof entry.md_content !== "string") throw new ProviderError("INVALID_PROVIDER_OUTPUT");
      let entryMd = entry.md_content;

      const parsedList = parseJsonValue(entry.content_list);
      const entryBlocks = Array.isArray(parsedList) ? parsedList.filter(isRecord) : [];

      const middle = parseJsonValue(entry.middle_json);
      if (isRecord(middle) && Array.isArray(middle.pdf_info)) {
        for (const page of middle.pdf_info) {
          if (
            isRecord(page) &&
            Array.isArray(page.page_size) &&
            typeof page.page_size[0] === "number" &&
            typeof page.page_size[1] === "number"
          ) {
            pages.push({ width: page.page_size[0], height: page.page_size[1] });
          }
        }
      }

      const urlMap = new Map<string, string>();
      if (isRecord(entry.images)) {
        for (const [key, dataUri] of Object.entries(entry.images)) {
          if (typeof dataUri !== "string") continue;
          const match = dataUri.match(/^data:image\/([\w.+-]+);base64,([\s\S]+)$/);
          if (!match?.[1] || !match[2]) continue;
          if (emittedImages >= MAX_EXTRACTED_IMAGES) {
            warnings.push(`提取图片超过 ${MAX_EXTRACTED_IMAGES} 张上限，部分图片未单独保存。`);
            break;
          }
          const bytes = Buffer.from(match[2], "base64");
          const fmt = detectImageFormat(bytes);
          if (!fmt) continue;
          emittedImages += 1;
          const { assetId } = await context.emit({
            kind: "image",
            filename: `extracted-${emittedImages}.${fmt.ext}`,
            mimeType: fmt.mime,
            body: bytes,
          });
          urlMap.set(key, `/api/v1/assets/${assetId}/download`);
        }
      }

      for (const [key, url] of urlMap) {
        entryMd = entryMd.replaceAll(`images/${key}`, url);
      }
      for (const block of entryBlocks) {
        if (typeof block.img_path === "string") {
          const bareKey = block.img_path.replace(/^images\//, "");
          const mapped = urlMap.get(bareKey);
          if (mapped) {
            contentList.push({ ...block, img_url: mapped });
            continue;
          }
        }
        contentList.push(block);
      }
      if (entryMd.trim()) markdownParts.push(entryMd);
    }

    const markdown = markdownParts.join("\n\n---\n\n");
    await context.emit({
      kind: "document",
      filename: "document.md",
      mimeType: "text/markdown",
      body: new TextEncoder().encode(markdown),
    });
    await context.emit({
      kind: "json",
      filename: "document-structure.json",
      mimeType: "application/json",
      body: new TextEncoder().encode(
        JSON.stringify({ schemaVersion: 1, pages, contentList }, null, 2),
      ),
    });

    return { state: "completed", warnings };
  },
};

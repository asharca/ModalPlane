import type { Json } from "@modalplane/core/types";
import { Check, Copy, Download, Mic, MicOff, Radio, Send, Square, Volume2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import { errorCodeMessage, formatBytes } from "@/lib/api.ts";
import { useToast } from "@/lib/toast.tsx";

function wsBaseOrigin(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}`;
}

function buildWavBlob(chunks: Uint8Array[], sampleRate: number): Blob {
  let pcmLength = 0;
  for (const c of chunks) pcmLength += c.byteLength;
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmLength, true);
  const parts: BlobPart[] = [header];
  for (const chunk of chunks) {
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    parts.push(copy.buffer);
  }
  return new Blob(parts, { type: "audio/wav" });
}

function downsampleToInt16(input: Float32Array, fromRate: number, toRate: number): Uint8Array {
  if (fromRate === toRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return new Uint8Array(out.buffer);
  }
  const ratio = fromRate / toRate;
  const targetLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(targetLen);
  for (let i = 0; i < targetLen; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += input[j];
      count += 1;
    }
    const sample = count > 0 ? sum / count : (input[start] ?? 0);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return new Uint8Array(out.buffer);
}

function streamErrorLabel(code: string | undefined): string {
  if (!code) return "实时连接异常，请稍后重试。";
  return errorCodeMessage(code) ?? `流式请求失败：${code}`;
}

export function RealtimeTtsBar({
  deploymentId,
  text,
  instruction,
  promptText,
  refText,
  hasReferenceAudio,
  resolveReferenceAssetId,
  parameters,
  disabled,
}: {
  deploymentId: string;
  text: string;
  instruction?: string;
  promptText?: string;
  refText?: string;
  hasReferenceAudio?: boolean;
  resolveReferenceAssetId?: () => Promise<string>;
  parameters: Record<string, Json>;
  disabled?: boolean;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<"idle" | "connecting" | "streaming" | "done" | "error">(
    "idle",
  );
  const [ttfaMs, setTtfaMs] = useState<number | null>(null);
  const [totalBytes, setTotalBytes] = useState(0);
  const [segments, setSegments] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [downloadName, setDownloadName] = useState("stream-speech.wav");

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const nextPlayTimeRef = useRef(0);
  const chunksRef = useRef<Uint8Array[]>([]);
  const formatRef = useRef<"pcm_s16le" | "wav" | "mp3">("pcm_s16le");
  const sampleRateRef = useRef(24_000);
  const downloadUrlRef = useRef<string | null>(null);
  const carryByteRef = useRef<number | null>(null);

  const revokeDownload = useCallback(() => {
    if (downloadUrlRef.current) {
      URL.revokeObjectURL(downloadUrlRef.current);
      downloadUrlRef.current = null;
    }
    setDownloadUrl(null);
  }, []);

  const stop = useCallback((resetState = false) => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "cancel" }));
        ws.close();
      } catch {
        /* Ignore close errors. */
      }
    }
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx) void ctx.close().catch(() => undefined);
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current = null;
    }
    nextPlayTimeRef.current = 0;
    carryByteRef.current = null;
    if (resetState) setStatus("idle");
  }, []);

  useEffect(() => {
    return () => {
      stop(false);
      revokeDownload();
    };
  }, [revokeDownload, stop]);

  const schedulePcmChunk = (bytes: Uint8Array) => {
    let data = bytes;
    if (carryByteRef.current !== null) {
      const merged = new Uint8Array(bytes.byteLength + 1);
      merged[0] = carryByteRef.current;
      merged.set(bytes, 1);
      data = merged;
      carryByteRef.current = null;
    }
    if (data.byteLength % 2 !== 0) {
      carryByteRef.current = data[data.byteLength - 1];
      data = data.subarray(0, data.byteLength - 1);
    }
    if (data.byteLength < 2) return;

    chunksRef.current.push(new Uint8Array(data));
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const sampleCount = data.byteLength / 2;
    const buffer = ctx.createBuffer(1, sampleCount, sampleRateRef.current);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      channel[i] = view.getInt16(i * 2, true) / 32_768;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const startAt = Math.max(nextPlayTimeRef.current, ctx.currentTime + 0.04);
    source.start(startAt);
    nextPlayTimeRef.current = startAt + buffer.duration;
  };

  const startStreaming = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      toast.error("请先输入朗读文本");
      return;
    }
    stop(false);
    revokeDownload();
    setErrorText(null);
    setTtfaMs(null);
    setTotalBytes(0);
    setSegments(0);
    chunksRef.current = [];
    carryByteRef.current = null;
    formatRef.current = "pcm_s16le";
    sampleRateRef.current = 24_000;
    setStatus("connecting");

    let referenceAssetId: string | undefined;
    if (hasReferenceAudio && resolveReferenceAssetId) {
      try {
        referenceAssetId = await resolveReferenceAssetId();
      } catch (err) {
        const desc = err instanceof Error ? err.message : "参考音频上传失败，请重试。";
        setErrorText(desc);
        setStatus("error");
        toast.error("参考音频准备失败", desc);
        return;
      }
    }

    const ctx = new AudioContext();
    audioCtxRef.current = ctx;
    nextPlayTimeRef.current = ctx.currentTime;
    const startedAt = performance.now();
    let gotFirstChunk = false;

    const ws = new WebSocket(`${wsBaseOrigin()}/api/v1/ws/tts`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    ws.onopen = () => {
      const startPayload: Record<string, unknown> = {
        type: "start",
        deploymentId,
        parameters,
      };
      if (instruction?.trim()) startPayload.instruction = instruction.trim();
      if (promptText?.trim()) startPayload.promptText = promptText.trim();
      if (refText?.trim()) startPayload.refText = refText.trim();
      if (referenceAssetId) startPayload.referenceAssetId = referenceAssetId;
      ws.send(JSON.stringify(startPayload));
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      if (typeof event.data === "string") {
        let msg: {
          type?: string;
          format?: "pcm_s16le" | "wav" | "mp3";
          sampleRate?: number;
          code?: string;
          index?: number;
        };
        try {
          msg = JSON.parse(event.data) as typeof msg;
        } catch {
          return;
        }
        if (msg.type === "ready") {
          setStatus("streaming");
          ws.send(JSON.stringify({ type: "text", text: trimmed }));
          ws.send(JSON.stringify({ type: "end" }));
        } else if (msg.type === "audio_meta") {
          if (msg.format) formatRef.current = msg.format;
          if (msg.sampleRate) sampleRateRef.current = msg.sampleRate;
        } else if (msg.type === "segment_end") {
          setSegments((prev) => prev + 1);
        } else if (msg.type === "done") {
          setStatus("done");
          if (chunksRef.current.length > 0) {
            let blob: Blob;
            let filename: string;
            if (formatRef.current === "pcm_s16le") {
              blob = buildWavBlob(chunksRef.current, sampleRateRef.current);
              filename = "stream-speech.wav";
            } else {
              const parts: BlobPart[] = chunksRef.current.map((chunk) => {
                const copy = new Uint8Array(chunk.byteLength);
                copy.set(chunk);
                return copy.buffer;
              });
              const isMp3 = formatRef.current === "mp3";
              blob = new Blob(parts, { type: isMp3 ? "audio/mpeg" : "audio/wav" });
              filename = isMp3 ? "stream-speech.mp3" : "stream-speech.wav";
            }
            const url = URL.createObjectURL(blob);
            downloadUrlRef.current = url;
            setDownloadUrl(url);
            setDownloadName(filename);
            if (formatRef.current !== "pcm_s16le") {
              const audio = new Audio(url);
              audioElRef.current = audio;
              void audio.play().catch(() => undefined);
            }
          }
          wsRef.current = null;
        } else if (msg.type === "error") {
          const desc = streamErrorLabel(msg.code);
          setErrorText(desc);
          setStatus("error");
          toast.error("流式合成失败", desc);
          stop(false);
        }
        return;
      }

      const bytes = new Uint8Array(event.data as ArrayBuffer);
      if (!gotFirstChunk) {
        gotFirstChunk = true;
        setTtfaMs(Math.round(performance.now() - startedAt));
      }
      setTotalBytes((prev) => prev + bytes.byteLength);
      if (formatRef.current === "pcm_s16le") {
        schedulePcmChunk(bytes);
      } else {
        chunksRef.current.push(new Uint8Array(bytes));
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      setErrorText("WebSocket 连接失败，请检查网络或服务状态。");
      setStatus("error");
      stop(false);
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        setStatus((curr) => (curr === "streaming" || curr === "connecting" ? "done" : curr));
      }
    };
  };

  const active = status === "connecting" || status === "streaming";

  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Volume2 className="size-3.5 text-accent" />
          <span className="text-xs font-medium text-foreground">实时流式播报（WebSocket）</span>
          {status !== "idle" && (
            <AnimatedBadge
              size="sm"
              status={status === "error" ? "danger" : status === "done" ? "success" : "loading"}
              pulse={active}
            >
              {status === "connecting"
                ? "连接中"
                : status === "streaming"
                  ? "合成播报中"
                  : status === "done"
                    ? "播报完成"
                    : "出错"}
            </AnimatedBadge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {downloadUrl && !active && (
            <a
              href={downloadUrl}
              download={downloadName}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/60"
            >
              <Download className="size-3.5" />
              保存音频
            </a>
          )}
          {active ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => stop(true)}>
              <Square className="size-3.5" />
              停止播报
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !text.trim()}
              onClick={startStreaming}
            >
              <Radio className="size-3.5" />
              实时流式播报
            </Button>
          )}
        </div>
      </div>

      {(ttfaMs !== null || totalBytes > 0 || errorText) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
          {ttfaMs !== null && <span>首包延迟 {ttfaMs} ms</span>}
          {totalBytes > 0 && <span>已接收 {formatBytes(totalBytes)}</span>}
          {segments > 0 && <span>完成 {segments} 段</span>}
          {errorText && <span className="text-destructive">{errorText}</span>}
        </div>
      )}
    </div>
  );
}

export function RealtimeAsrPanel({
  deploymentId,
  parameters,
  disabled,
  onUseText,
}: {
  deploymentId: string;
  parameters: Record<string, Json>;
  disabled?: boolean;
  onUseText: (text: string) => void;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<"idle" | "connecting" | "listening" | "closing" | "error">(
    "idle",
  );
  const [modeLabel, setModeLabel] = useState<string>("");
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const [finalText, setFinalText] = useState("");
  const [partialText, setPartialText] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const procRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);

  const teardownMedia = useCallback(() => {
    if (procRef.current) {
      procRef.current.onaudioprocess = null;
      try {
        procRef.current.disconnect();
      } catch {
        /* Ignore disconnect errors. */
      }
      procRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.disconnect();
      } catch {
        /* Ignore disconnect errors. */
      }
      sourceRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setLevel(0);
    setSpeaking(false);
  }, []);

  const stopAll = useCallback(
    (graceful: boolean) => {
      teardownMedia();
      const ws = wsRef.current;
      if (!ws) {
        setStatus("idle");
        return;
      }
      if (graceful && ws.readyState === WebSocket.OPEN) {
        setStatus("closing");
        try {
          ws.send(JSON.stringify({ type: "end" }));
          return;
        } catch {
          /* Fall through to close. */
        }
      }
      wsRef.current = null;
      try {
        ws.close();
      } catch {
        /* Ignore close errors. */
      }
      setStatus("idle");
    },
    [teardownMedia],
  );

  useEffect(() => {
    return () => stopAll(false);
  }, [stopAll]);

  const startListening = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("当前浏览器不支持麦克风采集");
      return;
    }
    stopAll(false);
    setErrorText(null);
    setPartialText("");
    setStatus("connecting");

    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      setStatus("error");
      setErrorText("无法访问麦克风，请检查浏览器权限。");
      return;
    }
    streamRef.current = media;

    const ws = new WebSocket(`${wsBaseOrigin()}/api/v1/ws/asr`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: "start",
          deploymentId,
          sampleRate: 16_000,
          channels: 1,
          encoding: "pcm_s16le",
          parameters,
        }),
      );
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws || typeof event.data !== "string") return;
      let msg: {
        type?: string;
        mode?: string;
        text?: string;
        code?: string;
      };
      try {
        msg = JSON.parse(event.data) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "ready") {
        setModeLabel(msg.mode === "native" ? "原生流式" : "VAD 智能断句");
        setStatus("listening");
        const ctx = new AudioContext();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(media);
        sourceRef.current = source;
        const proc = ctx.createScriptProcessor(4096, 1, 1);
        procRef.current = proc;
        proc.onaudioprocess = (ev) => {
          const input = ev.inputBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < input.length; i += 1) sum += input[i] * input[i];
          const rms = Math.sqrt(sum / Math.max(1, input.length));
          setLevel(Math.min(1, rms * 8));
          if (ws.readyState === WebSocket.OPEN) {
            const pcm = downsampleToInt16(input, ctx.sampleRate, 16_000);
            ws.send(pcm);
          }
        };
        source.connect(proc);
        proc.connect(ctx.destination);
      } else if (msg.type === "speech_start") {
        setSpeaking(true);
      } else if (msg.type === "speech_end") {
        setSpeaking(false);
      } else if (msg.type === "partial") {
        setPartialText(msg.text ?? "");
      } else if (msg.type === "final") {
        const piece = (msg.text ?? "").trim();
        if (piece) setFinalText((prev) => `${prev}${piece}`);
        setPartialText("");
      } else if (msg.type === "done") {
        wsRef.current = null;
        teardownMedia();
        setPartialText("");
        setStatus("idle");
      } else if (msg.type === "error") {
        const desc = streamErrorLabel(msg.code);
        setErrorText(desc);
        setStatus("error");
        teardownMedia();
        wsRef.current = null;
        try {
          ws.close();
        } catch {
          /* Ignore close error. */
        }
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      setErrorText("WebSocket 连接失败，请检查网络或服务状态。");
      setStatus("error");
      teardownMedia();
      wsRef.current = null;
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        teardownMedia();
        setStatus("idle");
      }
    };
  };

  const commitSegment = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "commit" }));
    }
  };

  const copyTranscript = async () => {
    const combined = `${finalText}${partialText}`.trim();
    if (!combined) return;
    try {
      await navigator.clipboard.writeText(combined);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("复制失败");
    }
  };

  const active = status === "connecting" || status === "listening" || status === "closing";
  const combined = `${finalText}${partialText}`.trim();

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Mic className="size-4 text-accent" />
          <span className="text-xs font-medium text-foreground">实时麦克风流式转写</span>
          {modeLabel && status === "listening" && (
            <span className="rounded bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {modeLabel}
            </span>
          )}
          {active && (
            <AnimatedBadge size="sm" status={speaking ? "success" : "loading"} pulse>
              {status === "connecting"
                ? "连接中"
                : status === "closing"
                  ? "收尾中"
                  : speaking
                    ? "检测到说话"
                    : "监听中"}
            </AnimatedBadge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {status === "listening" && (
            <Button type="button" variant="outline" size="sm" onClick={commitSegment}>
              立即断句
            </Button>
          )}
          {active ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => stopAll(true)}>
              <MicOff className="size-3.5" />
              停止录音
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void startListening()}
            >
              <Mic className="size-3.5" />
              开始实时转写
            </Button>
          )}
        </div>
      </div>

      {status === "listening" && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-background/80">
          <div
            className="h-full rounded-full bg-accent transition-all duration-75"
            style={{ width: `${Math.max(4, Math.round(level * 100))}%` }}
          />
        </div>
      )}

      {(finalText || partialText || errorText) && (
        <div className="space-y-2 rounded-lg border border-border bg-background/80 p-3 text-xs leading-6">
          {errorText && <p className="text-destructive">{errorText}</p>}
          {(finalText || partialText) && (
            <p className="whitespace-pre-wrap text-foreground">
              {finalText}
              {partialText && <span className="italic text-muted-foreground">{partialText}</span>}
            </p>
          )}
          {combined && (
            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFinalText("");
                  setPartialText("");
                }}
              >
                清空
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void copyTranscript()}
              >
                {copied ? (
                  <Check className="size-3.5 text-emerald-500" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                {copied ? "已复制" : "复制文本"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onUseText(combined)}
              >
                <Send className="size-3.5" />
                送入工作台
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

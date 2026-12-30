import type { MLCEngineInterface } from "@mlc-ai/web-llm";
import {
  buildCandidateEmbeddingText,
  buildCaptureSuggestionPrompt,
  type CaptureLinkSuggestion,
  type CaptureSuggestionDraftSnapshot,
  type CasaOpsGraph,
  collectEligibleCaptureCandidates,
  DEFAULT_MAX_CAPTURE_SUGGESTIONS,
  type EntityId,
  type ExternalSuggestionProposal,
  parseCaptureLlmResponse,
  suggestCaptureLinks,
  validateAndHydrateExternalSuggestions,
} from "../../../domain";

export type LocalSuggestionEngineId =
  "deterministic" | "webllm" | "embeddings" | "chrome_ai" | "ollama";

export interface LocalModelPreset {
  readonly id: string;
  readonly label: string;
  readonly sizeHint: string;
}

export const WEBLLM_MODEL_PRESETS: readonly LocalModelPreset[] = [
  {
    id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
    label: "Qwen2.5 0.5B Instruct (Multilingual)",
    sizeHint: "~945 MB VRAM",
  },
  {
    id: "SmolLM2-360M-Instruct-q4f16_1-MLC",
    label: "SmolLM2 360M Instruct (Fastest)",
    sizeHint: "~376 MB VRAM",
  },
  {
    id: "gemma3-1b-it-q4f16_1-MLC",
    label: "Gemma 3 1B Instruct",
    sizeHint: "~711 MB VRAM",
  },
  {
    id: "Llama-3.2-1B-Instruct-q4f16_1-MLC",
    label: "Llama 3.2 1B Instruct",
    sizeHint: "~879 MB VRAM",
  },
  {
    id: "Qwen2.5-1.5B-Instruct-q4f16_1-MLC",
    label: "Qwen2.5 1.5B Instruct (Best Multilingual)",
    sizeHint: "~1.6 GB VRAM",
  },
];

export const EMBEDDING_MODEL_PRESETS: readonly LocalModelPreset[] = [
  {
    id: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
    label: "Multilingual MiniLM-L12 (EN + PT + 50 langs)",
    sizeHint: "~118 MB ONNX",
  },
  {
    id: "Xenova/all-MiniLM-L6-v2",
    label: "all-MiniLM-L6 (Ultra-fast EN)",
    sizeHint: "~23 MB ONNX",
  },
];

export interface LocalEngineRunResult {
  readonly engineId: LocalSuggestionEngineId;
  readonly modelLabel: string;
  readonly suggestions: readonly CaptureLinkSuggestion[];
  readonly latencyMs: number;
  readonly rawOutput: string | null;
  readonly error: string | null;
}

export interface EngineLoadProgress {
  readonly progress: number; // 0..1
  readonly text: string;
}

export interface LocalEngineConfig {
  readonly webLlmModelId: string;
  readonly embeddingModelId: string;
  readonly embeddingThreshold: number;
  readonly ollamaBaseUrl: string;
  readonly ollamaModel: string;
  readonly enableDeterministicTypos: boolean;
}

export const DEFAULT_LOCAL_ENGINE_CONFIG: LocalEngineConfig = {
  webLlmModelId: WEBLLM_MODEL_PRESETS[0]?.id ?? "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
  embeddingModelId:
    EMBEDDING_MODEL_PRESETS[0]?.id ?? "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  embeddingThreshold: 0.36,
  ollamaBaseUrl: "http://localhost:11434",
  ollamaModel: "qwen2.5:1.5b",
  enableDeterministicTypos: true,
};

interface ChromeLanguageModelSession {
  prompt(input: string, options?: { readonly signal?: AbortSignal }): Promise<string>;
  destroy?: () => void;
}

interface ChromeLanguageModelApi {
  availability?: () => Promise<string>;
  capabilities?: () => Promise<{ readonly available?: string }>;
  create: (options?: {
    readonly systemPrompt?: string;
    readonly initialPrompts?: readonly { readonly role: string; readonly content: string }[];
    readonly monitor?: (target: EventTarget) => void;
  }) => Promise<ChromeLanguageModelSession>;
}

interface FeatureExtractorCallable {
  (
    input: string | string[],
    options: { readonly pooling: "mean"; readonly normalize: true },
  ): Promise<{ readonly data: Float32Array | number[]; readonly dims: readonly number[] }>;
  dispose?: () => Promise<void>;
}

// Persistent session-level engine caches so models stay warm across drawer opens
let cachedWebLlmEngine: MLCEngineInterface | null = null;
let cachedWebLlmModelId: string | null = null;

let cachedEmbedder: FeatureExtractorCallable | null = null;
let cachedEmbedderModelId: string | null = null;
const embeddingVectorCache = new Map<string, Float32Array>();

let cachedChromeSession: ChromeLanguageModelSession | null = null;

export function hasWebGpuSupport(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    "gpu" in navigator && (navigator as Navigator & { readonly gpu?: unknown }).gpu !== undefined
  );
}

function getChromeLanguageModelApi(): ChromeLanguageModelApi | null {
  if (typeof window === "undefined") return null;
  const globalObj = window as unknown as Record<string, unknown>;
  const standardApi = globalObj.LanguageModel;
  if (
    typeof standardApi === "object" &&
    standardApi !== null &&
    typeof (standardApi as Record<string, unknown>).create === "function"
  ) {
    return standardApi as ChromeLanguageModelApi;
  }
  const legacyAi = globalObj.ai;
  if (typeof legacyAi === "object" && legacyAi !== null) {
    const legacyLm = (legacyAi as Record<string, unknown>).languageModel;
    if (
      typeof legacyLm === "object" &&
      legacyLm !== null &&
      typeof (legacyLm as Record<string, unknown>).create === "function"
    ) {
      return legacyLm as ChromeLanguageModelApi;
    }
  }
  return null;
}

export async function checkChromeAiAvailability(): Promise<{
  readonly supported: boolean;
  readonly state: string;
}> {
  const api = getChromeLanguageModelApi();
  if (api === null) {
    return { supported: false, state: "unavailable" };
  }
  try {
    if (typeof api.availability === "function") {
      const state = await api.availability();
      return { supported: state !== "unavailable" && state !== "no", state };
    }
    if (typeof api.capabilities === "function") {
      const caps = await api.capabilities();
      const state = caps.available ?? "unknown";
      return { supported: state !== "no" && state !== "unavailable", state };
    }
    return { supported: true, state: "available" };
  } catch {
    return { supported: false, state: "error" };
  }
}

export function getLoadedModelState(): {
  readonly webLlmModelId: string | null;
  readonly embeddingModelId: string | null;
  readonly chromeAiReady: boolean;
} {
  return {
    webLlmModelId: cachedWebLlmModelId,
    embeddingModelId: cachedEmbedderModelId,
    chromeAiReady: cachedChromeSession !== null,
  };
}

export async function loadWebLlmModel(
  modelId: string,
  onProgress?: (report: EngineLoadProgress) => void,
): Promise<void> {
  if (!hasWebGpuSupport()) {
    throw new Error(
      "WebGPU is not available in this browser. Use Chrome/Edge/Safari with WebGPU, or switch to Embeddings (WASM CPU) or Ollama.",
    );
  }
  if (cachedWebLlmEngine !== null && cachedWebLlmModelId === modelId) {
    return;
  }
  if (cachedWebLlmEngine !== null) {
    await cachedWebLlmEngine.unload();
    cachedWebLlmEngine = null;
    cachedWebLlmModelId = null;
  }

  onProgress?.({ progress: 0.02, text: "Loading WebLLM runtime..." });
  const webllm = await import("@mlc-ai/web-llm");
  const engine = await webllm.CreateMLCEngine(modelId, {
    initProgressCallback: (report) => {
      onProgress?.({
        progress: Number.isFinite(report.progress) ? report.progress : 0,
        text: report.text,
      });
    },
  });
  cachedWebLlmEngine = engine;
  cachedWebLlmModelId = modelId;
}

export async function unloadWebLlmModel(): Promise<void> {
  if (cachedWebLlmEngine !== null) {
    await cachedWebLlmEngine.unload();
    cachedWebLlmEngine = null;
    cachedWebLlmModelId = null;
  }
}

export async function loadEmbeddingModel(
  modelId: string,
  onProgress?: (report: EngineLoadProgress) => void,
): Promise<void> {
  if (cachedEmbedder !== null && cachedEmbedderModelId === modelId) {
    return;
  }
  if (cachedEmbedder?.dispose !== undefined) {
    await cachedEmbedder.dispose();
  }
  cachedEmbedder = null;
  cachedEmbedderModelId = null;
  embeddingVectorCache.clear();

  onProgress?.({ progress: 0.05, text: "Loading Transformers.js ONNX runtime..." });
  const transformers = await import("@huggingface/transformers");
  transformers.env.allowLocalModels = false;

  const extractor = await transformers.pipeline("feature-extraction", modelId, {
    dtype: "q8",
    progress_callback: (info: {
      readonly status?: string;
      readonly progress?: number;
      readonly file?: string;
    }) => {
      const pct = typeof info.progress === "number" ? info.progress / 100 : 0;
      const fileLabel = info.file !== undefined ? ` (${info.file})` : "";
      onProgress?.({
        progress: Math.max(0, Math.min(1, pct)),
        text: `${info.status ?? "loading"}${fileLabel}`,
      });
    },
  });

  cachedEmbedder = extractor as unknown as FeatureExtractorCallable;
  cachedEmbedderModelId = modelId;
}

export async function unloadEmbeddingModel(): Promise<void> {
  if (cachedEmbedder?.dispose !== undefined) {
    await cachedEmbedder.dispose();
  }
  cachedEmbedder = null;
  cachedEmbedderModelId = null;
  embeddingVectorCache.clear();
}

export async function loadChromeAiSession(
  onProgress?: (report: EngineLoadProgress) => void,
): Promise<void> {
  const api = getChromeLanguageModelApi();
  if (api === null) {
    throw new Error(
      "Chrome Built-in AI (LanguageModel) is not enabled in this browser. Enable chrome://flags/#prompt-api-for-gemini-nano in Chrome desktop, or pick WebLLM / Embeddings / Ollama.",
    );
  }
  if (cachedChromeSession !== null) {
    return;
  }
  onProgress?.({ progress: 0.1, text: "Initializing Chrome on-device Gemini Nano..." });
  cachedChromeSession = await api.create({
    monitor: (target) => {
      target.addEventListener("downloadprogress", (event: Event) => {
        const progressEvent = event as Event & {
          readonly loaded?: number;
          readonly total?: number;
        };
        const ratio =
          typeof progressEvent.loaded === "number" &&
          typeof progressEvent.total === "number" &&
          progressEvent.total > 0
            ? progressEvent.loaded / progressEvent.total
            : typeof progressEvent.loaded === "number"
              ? progressEvent.loaded
              : 0;
        onProgress?.({
          progress: Math.max(0, Math.min(1, ratio)),
          text: `Downloading Gemini Nano (${Math.round(ratio * 100)}%)...`,
        });
      });
    },
  });
}

export function unloadChromeAiSession(): void {
  cachedChromeSession?.destroy?.();
  cachedChromeSession = null;
}

export async function fetchOllamaModels(baseUrl: string): Promise<readonly string[]> {
  const cleaned = baseUrl.replace(/\/+$/, "");
  const response = await fetch(`${cleaned}/api/tags`);
  if (!response.ok) {
    throw new Error(`Ollama returned HTTP ${response.status}`);
  }
  const data: unknown = await response.json();
  if (
    typeof data !== "object" ||
    data === null ||
    !Array.isArray((data as Record<string, unknown>).models)
  ) {
    return [];
  }
  const models: string[] = [];
  for (const item of (data as { readonly models: readonly unknown[] }).models) {
    if (typeof item === "object" && item !== null) {
      const name = (item as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim() !== "") {
        models.push(name.trim());
      }
    }
  }
  return models;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return sum;
}

async function embedSingleText(
  extractor: FeatureExtractorCallable,
  text: string,
  cacheKey?: string,
): Promise<Float32Array> {
  if (cacheKey !== undefined) {
    const cached = embeddingVectorCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }
  const output = await extractor(text, { pooling: "mean", normalize: true });
  const vec =
    output.data instanceof Float32Array
      ? new Float32Array(output.data)
      : Float32Array.from(output.data);
  if (cacheKey !== undefined) {
    embeddingVectorCache.set(cacheKey, vec);
  }
  return vec;
}

export interface RunSuggestionEngineInput {
  readonly engineId: LocalSuggestionEngineId;
  readonly config: LocalEngineConfig;
  readonly graph: CasaOpsGraph;
  readonly draft: CaptureSuggestionDraftSnapshot;
  readonly previewGraph?: CasaOpsGraph;
  readonly draftEntityId?: EntityId;
  readonly dismissedKeys: ReadonlySet<string>;
  readonly maxSuggestions?: number;
  readonly signal?: AbortSignal;
}

export async function runLocalSuggestionEngine(
  input: RunSuggestionEngineInput,
): Promise<LocalEngineRunResult> {
  const maxSuggestions = input.maxSuggestions ?? DEFAULT_MAX_CAPTURE_SUGGESTIONS;
  const startMs = performance.now();

  if (input.engineId === "deterministic") {
    const suggestions = suggestCaptureLinks(input.graph, input.draft, {
      previewGraph: input.previewGraph,
      draftEntityId: input.draftEntityId,
      dismissedKeys: input.dismissedKeys,
      maxSuggestions,
      enableTypoTolerance: input.config.enableDeterministicTypos,
    });
    return {
      engineId: "deterministic",
      modelLabel: input.config.enableDeterministicTypos
        ? "Deterministic (Lexical + Fixtures + Typos)"
        : "Deterministic (Lexical + Fixtures)",
      suggestions,
      latencyMs: Number((performance.now() - startMs).toFixed(2)),
      rawOutput: null,
      error: null,
    };
  }

  const trimmedQuery = [input.draft.title.trim(), input.draft.description.trim()]
    .filter(Boolean)
    .join(" — ");
  if (trimmedQuery.length < 3) {
    return {
      engineId: input.engineId,
      modelLabel: input.engineId,
      suggestions: [],
      latencyMs: 0,
      rawOutput: null,
      error: null,
    };
  }

  const candidates = collectEligibleCaptureCandidates(input.graph, input.draft, {
    previewGraph: input.previewGraph,
    draftEntityId: input.draftEntityId,
    dismissedKeys: input.dismissedKeys,
  });

  if (candidates.length === 0) {
    return {
      engineId: input.engineId,
      modelLabel: input.engineId,
      suggestions: [],
      latencyMs: Number((performance.now() - startMs).toFixed(2)),
      rawOutput: null,
      error: null,
    };
  }

  try {
    if (input.engineId === "embeddings") {
      if (cachedEmbedder === null || cachedEmbedderModelId !== input.config.embeddingModelId) {
        return {
          engineId: "embeddings",
          modelLabel: input.config.embeddingModelId,
          suggestions: [],
          latencyMs: 0,
          rawOutput: null,
          error: 'Click "Load Model" to initialize the in-browser embedding model.',
        };
      }

      const queryVec = await embedSingleText(cachedEmbedder, trimmedQuery);
      const proposals: ExternalSuggestionProposal[] = [];
      const debugLines: string[] = [];

      for (const candidate of candidates) {
        if (input.signal?.aborted) {
          throw new Error("aborted");
        }
        const candText = buildCandidateEmbeddingText(candidate);
        const cacheKey = `${cachedEmbedderModelId}::${candidate.key}::${candText}`;
        const candVec = await embedSingleText(cachedEmbedder, candText, cacheKey);
        const similarity = dotProduct(queryVec, candVec);
        debugLines.push(`${similarity.toFixed(3)} [${candidate.linkKind}] ${candidate.title}`);
        if (similarity >= input.config.embeddingThreshold) {
          proposals.push({
            targetId: candidate.targetId,
            linkKind: candidate.linkKind,
            score: similarity,
            reason: `Semantic cosine ${similarity.toFixed(2)}`,
          });
        }
      }

      debugLines.sort((a, b) => Number.parseFloat(b) - Number.parseFloat(a));
      const validated = validateAndHydrateExternalSuggestions(input.graph, input.draft, proposals, {
        previewGraph: input.previewGraph,
        draftEntityId: input.draftEntityId,
        dismissedKeys: input.dismissedKeys,
        maxSuggestions,
      });

      return {
        engineId: "embeddings",
        modelLabel: cachedEmbedderModelId,
        suggestions: validated,
        latencyMs: Math.round(performance.now() - startMs),
        rawOutput: debugLines.slice(0, 8).join("\n"),
        error: null,
      };
    }

    const builtPrompt = buildCaptureSuggestionPrompt(input.draft, candidates, maxSuggestions);

    if (input.engineId === "webllm") {
      if (cachedWebLlmEngine === null || cachedWebLlmModelId !== input.config.webLlmModelId) {
        return {
          engineId: "webllm",
          modelLabel: input.config.webLlmModelId,
          suggestions: [],
          latencyMs: 0,
          rawOutput: null,
          error: 'Click "Load Model" to download/cache the WebGPU LLM in your browser.',
        };
      }

      let rawContent = "";
      try {
        const completion = await cachedWebLlmEngine.chat.completions.create({
          messages: [
            { role: "system", content: builtPrompt.systemPrompt },
            { role: "user", content: builtPrompt.userPrompt },
          ],
          temperature: 0,
          max_tokens: 180,
          response_format: { type: "json_object" },
        });
        rawContent = completion.choices[0]?.message?.content ?? "";
      } catch {
        const completion = await cachedWebLlmEngine.chat.completions.create({
          messages: [
            { role: "system", content: builtPrompt.systemPrompt },
            { role: "user", content: builtPrompt.userPrompt },
          ],
          temperature: 0,
          max_tokens: 180,
        });
        rawContent = completion.choices[0]?.message?.content ?? "";
      }

      const proposals = parseCaptureLlmResponse(rawContent, builtPrompt.aliasToCandidate);
      const validated = validateAndHydrateExternalSuggestions(input.graph, input.draft, proposals, {
        previewGraph: input.previewGraph,
        draftEntityId: input.draftEntityId,
        dismissedKeys: input.dismissedKeys,
        maxSuggestions,
      });

      return {
        engineId: "webllm",
        modelLabel: cachedWebLlmModelId,
        suggestions: validated,
        latencyMs: Math.round(performance.now() - startMs),
        rawOutput: rawContent,
        error: null,
      };
    }

    if (input.engineId === "chrome_ai") {
      if (cachedChromeSession === null) {
        await loadChromeAiSession();
      }
      if (cachedChromeSession === null) {
        throw new Error("Chrome Built-in AI session could not be initialized.");
      }

      const combinedPrompt = `${builtPrompt.systemPrompt}\n\n${builtPrompt.userPrompt}`;
      const rawContent = await cachedChromeSession.prompt(
        combinedPrompt,
        input.signal !== undefined ? { signal: input.signal } : undefined,
      );
      const proposals = parseCaptureLlmResponse(rawContent, builtPrompt.aliasToCandidate);
      const validated = validateAndHydrateExternalSuggestions(input.graph, input.draft, proposals, {
        previewGraph: input.previewGraph,
        draftEntityId: input.draftEntityId,
        dismissedKeys: input.dismissedKeys,
        maxSuggestions,
      });

      return {
        engineId: "chrome_ai",
        modelLabel: "Chrome Built-in AI (Gemini Nano)",
        suggestions: validated,
        latencyMs: Math.round(performance.now() - startMs),
        rawOutput: rawContent,
        error: null,
      };
    }

    // Ollama local server
    const baseUrl = input.config.ollamaBaseUrl.replace(/\/+$/, "");
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: input.signal,
      body: JSON.stringify({
        model: input.config.ollamaModel,
        stream: false,
        format: "json",
        options: {
          temperature: 0,
          num_predict: 180,
        },
        messages: [
          { role: "system", content: builtPrompt.systemPrompt },
          { role: "user", content: builtPrompt.userPrompt },
        ],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(`Ollama HTTP ${response.status}: ${errBody.slice(0, 120)}`);
    }

    const payload: unknown = await response.json();
    const rawContent =
      typeof payload === "object" &&
      payload !== null &&
      typeof (payload as Record<string, unknown>).message === "object" &&
      (payload as Record<string, unknown>).message !== null &&
      typeof (payload as { readonly message: Record<string, unknown> }).message.content === "string"
        ? (payload as { readonly message: { readonly content: string } }).message.content
        : "";

    const proposals = parseCaptureLlmResponse(rawContent, builtPrompt.aliasToCandidate);
    const validated = validateAndHydrateExternalSuggestions(input.graph, input.draft, proposals, {
      previewGraph: input.previewGraph,
      draftEntityId: input.draftEntityId,
      dismissedKeys: input.dismissedKeys,
      maxSuggestions,
    });

    return {
      engineId: "ollama",
      modelLabel: `Ollama (${input.config.ollamaModel})`,
      suggestions: validated,
      latencyMs: Math.round(performance.now() - startMs),
      rawOutput: rawContent,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const friendlyError =
      input.engineId === "ollama" && /failed to fetch|networkerror|cors/i.test(message)
        ? `Cannot reach ${input.config.ollamaBaseUrl}. Start Ollama with: OLLAMA_ORIGINS="*" ollama serve`
        : message;
    return {
      engineId: input.engineId,
      modelLabel: input.engineId,
      suggestions: [],
      latencyMs: Math.round(performance.now() - startMs),
      rawOutput: null,
      error: friendlyError,
    };
  }
}

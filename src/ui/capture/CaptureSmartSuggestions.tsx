import { Cpu, Loader2, Play, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type CaptureLinkSuggestion,
  type CaptureSuggestionLinkKind,
  type CasaOpsGraph,
  type EntityId,
  suggestCaptureLinks,
} from "../../domain";
import styles from "./CaptureSmartSuggestions.module.css";
import {
  checkChromeAiAvailability,
  DEFAULT_LOCAL_ENGINE_CONFIG,
  EMBEDDING_MODEL_PRESETS,
  type EngineLoadProgress,
  fetchOllamaModels,
  getLoadedModelState,
  hasWebGpuSupport,
  type LocalEngineConfig,
  type LocalEngineRunResult,
  type LocalSuggestionEngineId,
  loadChromeAiSession,
  loadEmbeddingModel,
  loadWebLlmModel,
  runLocalSuggestionEngine,
  unloadChromeAiSession,
  unloadEmbeddingModel,
  unloadWebLlmModel,
  WEBLLM_MODEL_PRESETS,
} from "./llm/localLlmEngines";
import type { CaptureDraft } from "./quickCaptureLogic";

const ENGINE_OPTIONS: readonly {
  readonly id: LocalSuggestionEngineId;
  readonly label: string;
}[] = [
  { id: "deterministic", label: "Deterministic" },
  { id: "webllm", label: "WebLLM (WebGPU)" },
  { id: "embeddings", label: "Embeddings (ONNX)" },
  { id: "chrome_ai", label: "Chrome AI" },
  { id: "ollama", label: "Ollama" },
];

const SAMPLE_PROMPTS: readonly { readonly label: string; readonly title: string }[] = [
  { label: "Exact EN", title: "Fix failing floor in Primary Bath" },
  { label: "Semantic PT-BR", title: "Consertar vazamento na pia do banheiro" },
  { label: "Role + Quote", title: "Ask electrician about kitchen panel quote" },
  { label: "Fixture -> Space", title: "Fix dishwasher drainage leak" },
  { label: "Typo", title: "Inspect kitchne cabinets" },
  { label: "Blocked Gate", title: "Install island pendants after city permit" },
];

const LINK_KIND_LABEL: Readonly<Record<CaptureSuggestionLinkKind, string>> = {
  in_space: "Location",
  in_bundle: "Bundle",
  has_contact: "Contact",
  fulfills: "Delivers",
  advances: "Pushes",
  depends_on: "Blocked by",
};

export function applyCaptureSuggestionToDraft(
  draft: CaptureDraft,
  suggestion: CaptureLinkSuggestion,
): CaptureDraft {
  switch (suggestion.linkKind) {
    case "in_space":
      return draft.spaceIds.includes(suggestion.targetId)
        ? draft
        : { ...draft, spaceIds: [...draft.spaceIds, suggestion.targetId] };
    case "in_bundle":
      return draft.bundleIds.includes(suggestion.targetId)
        ? draft
        : { ...draft, bundleIds: [...draft.bundleIds, suggestion.targetId] };
    case "has_contact":
      return draft.contactIds.includes(suggestion.targetId)
        ? draft
        : { ...draft, contactIds: [...draft.contactIds, suggestion.targetId] };
    case "fulfills":
      return draft.fulfillsDeliverableId !== null
        ? draft
        : { ...draft, fulfillsDeliverableId: suggestion.targetId };
    case "advances":
      return draft.advancesGateId !== null
        ? draft
        : { ...draft, advancesGateId: suggestion.targetId };
    case "depends_on":
      return draft.blockedByIds.includes(suggestion.targetId)
        ? draft
        : { ...draft, blockedByIds: [...draft.blockedByIds, suggestion.targetId] };
  }
}

export interface CaptureAiLabToggleProps {
  readonly open: boolean;
  readonly onToggle: () => void;
}

export function CaptureAiLabToggle({ open, onToggle }: CaptureAiLabToggleProps): React.JSX.Element {
  return (
    <button
      type="button"
      className={`${styles.headerToggleBtn} ${open ? styles.headerToggleBtnActive : ""}`}
      aria-expanded={open}
      onClick={onToggle}
    >
      <Cpu size={14} aria-hidden="true" />
      <span>AI Lab</span>
    </button>
  );
}

export interface CaptureSmartSuggestionsProps {
  readonly graph: CasaOpsGraph;
  readonly draft: CaptureDraft;
  readonly previewGraph: CasaOpsGraph;
  readonly draftEntityId: EntityId;
  readonly dismissedKeys: ReadonlySet<string>;
  readonly labOpen: boolean;
  readonly onAcceptSuggestion: (suggestion: CaptureLinkSuggestion) => void;
  readonly onDismissSuggestion: (key: string) => void;
  readonly onApplySampleTitle: (title: string) => void;
}

function SuggestionChip({
  suggestion,
  onAccept,
  onDismiss,
}: {
  readonly suggestion: CaptureLinkSuggestion;
  readonly onAccept: (s: CaptureLinkSuggestion) => void;
  readonly onDismiss: (key: string) => void;
}): React.JSX.Element {
  const relationLabel = LINK_KIND_LABEL[suggestion.linkKind];
  const fullLabel = `${relationLabel}: ${suggestion.targetTitle}`;
  return (
    <span className={styles.suggestionChip} title={suggestion.reason}>
      <button
        type="button"
        className={styles.suggestionAcceptButton}
        aria-label={`Add suggested ${fullLabel}`}
        onClick={() => onAccept(suggestion)}
      >
        <Plus size={14} aria-hidden="true" />
        <span>{fullLabel}</span>
      </button>
      <button
        type="button"
        className={styles.suggestionDismissButton}
        aria-label={`Dismiss suggestion ${fullLabel}`}
        onClick={() => onDismiss(suggestion.key)}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </span>
  );
}

export function CaptureSmartSuggestions({
  graph,
  draft,
  previewGraph,
  draftEntityId,
  dismissedKeys,
  labOpen,
  onAcceptSuggestion,
  onDismissSuggestion,
  onApplySampleTitle,
}: CaptureSmartSuggestionsProps): React.JSX.Element | null {
  const [engineId, setEngineId] = useState<LocalSuggestionEngineId>("deterministic");
  const [compareSideBySide, setCompareSideBySide] = useState(true);
  const [config, setConfig] = useState<LocalEngineConfig>(DEFAULT_LOCAL_ENGINE_CONFIG);
  const [loadedState, setLoadedState] = useState(() => getLoadedModelState());
  const [loadProgress, setLoadProgress] = useState<EngineLoadProgress | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoadingModel, setIsLoadingModel] = useState(false);

  const [chromeAiStatus, setChromeAiStatus] = useState<string>("checking...");
  const [ollamaModels, setOllamaModels] = useState<readonly string[]>([]);
  const [ollamaStatus, setOllamaStatus] = useState<string | null>(null);

  const [aiResult, setAiResult] = useState<LocalEngineRunResult | null>(null);
  const [isRunningAi, setIsRunningAi] = useState(false);
  const runCounterRef = useRef(0);

  const webGpuAvailable = useMemo(() => hasWebGpuSupport(), []);

  useEffect(() => {
    if (!labOpen) return;
    let active = true;
    void checkChromeAiAvailability().then((res) => {
      if (active) {
        setChromeAiStatus(
          res.supported ? `Available (${res.state})` : `Unavailable (${res.state})`,
        );
      }
    });
    return () => {
      active = false;
    };
  }, [labOpen]);

  // Synchronous deterministic baseline (always available, <1ms)
  const deterministicResult = useMemo<LocalEngineRunResult>(() => {
    const start = performance.now();
    const suggestions = suggestCaptureLinks(graph, draft, {
      previewGraph,
      draftEntityId,
      dismissedKeys,
      enableTypoTolerance: config.enableDeterministicTypos,
    });
    return {
      engineId: "deterministic",
      modelLabel: config.enableDeterministicTypos
        ? "Deterministic (Lexical + Fixtures + Typos)"
        : "Deterministic (Lexical + Fixtures)",
      suggestions,
      latencyMs: Number((performance.now() - start).toFixed(2)),
      rawOutput: null,
      error: null,
    };
  }, [config.enableDeterministicTypos, dismissedKeys, draft, draftEntityId, graph, previewGraph]);

  const executeAiEngine = useCallback(
    async (signal?: AbortSignal) => {
      if (engineId === "deterministic") {
        setAiResult(null);
        setIsRunningAi(false);
        return;
      }

      const trimmed = `${draft.title.trim()} ${draft.description.trim()}`.trim();
      if (trimmed.length < 3) {
        setAiResult(null);
        setIsRunningAi(false);
        return;
      }

      const currentRun = ++runCounterRef.current;
      setIsRunningAi(true);
      const res = await runLocalSuggestionEngine({
        engineId,
        config,
        graph,
        draft,
        previewGraph,
        draftEntityId,
        dismissedKeys,
        signal,
      });
      if (currentRun === runCounterRef.current && !signal?.aborted) {
        setAiResult(res);
        setIsRunningAi(false);
      }
    },
    [config, dismissedKeys, draft, draftEntityId, engineId, graph, previewGraph],
  );

  // Debounced auto-run for active local AI engine
  useEffect(() => {
    if (engineId === "deterministic") {
      setAiResult(null);
      setIsRunningAi(false);
      return;
    }

    const controller = new AbortController();
    const delayMs = engineId === "embeddings" ? 160 : 420;
    const timer = window.setTimeout(() => {
      void executeAiEngine(controller.signal);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [engineId, executeAiEngine]);

  const handleLoadModel = async () => {
    setLoadError(null);
    setIsLoadingModel(true);
    setLoadProgress({ progress: 0.02, text: "Starting..." });
    try {
      if (engineId === "webllm") {
        await loadWebLlmModel(config.webLlmModelId, setLoadProgress);
      } else if (engineId === "embeddings") {
        await loadEmbeddingModel(config.embeddingModelId, setLoadProgress);
      } else if (engineId === "chrome_ai") {
        await loadChromeAiSession(setLoadProgress);
      }
      setLoadedState(getLoadedModelState());
      setLoadProgress(null);
      void executeAiEngine();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
      setLoadProgress(null);
    } finally {
      setIsLoadingModel(false);
    }
  };

  const handleUnloadModel = async () => {
    setLoadError(null);
    if (engineId === "webllm") {
      await unloadWebLlmModel();
    } else if (engineId === "embeddings") {
      await unloadEmbeddingModel();
    } else if (engineId === "chrome_ai") {
      unloadChromeAiSession();
    }
    setLoadedState(getLoadedModelState());
    setAiResult(null);
  };

  const handleRefreshOllama = async () => {
    setOllamaStatus("Checking Ollama...");
    try {
      const models = await fetchOllamaModels(config.ollamaBaseUrl);
      setOllamaModels(models);
      if (models.length > 0) {
        const first = models[0];
        if (first !== undefined && !models.includes(config.ollamaModel)) {
          setConfig((prev) => ({ ...prev, ollamaModel: first }));
        }
        setOllamaStatus(`Found ${models.length} model(s)`);
      } else {
        setOllamaStatus("Connected, but no models pulled yet (run: ollama pull qwen2.5:1.5b)");
      }
    } catch {
      setOllamaStatus('Cannot connect. Start Ollama with: OLLAMA_ORIGINS="*" ollama serve');
    }
  };

  const primarySuggestions =
    engineId === "deterministic" ? deterministicResult.suggestions : (aiResult?.suggestions ?? []);

  const showPrimaryStrip =
    (!labOpen || !compareSideBySide || engineId === "deterministic") &&
    (primarySuggestions.length > 0 || (engineId !== "deterministic" && isRunningAi));

  if (!labOpen && !showPrimaryStrip) {
    return null;
  }

  const isSelectedEngineLoaded =
    engineId === "webllm"
      ? loadedState.webLlmModelId === config.webLlmModelId
      : engineId === "embeddings"
        ? loadedState.embeddingModelId === config.embeddingModelId
        : engineId === "chrome_ai"
          ? loadedState.chromeAiReady
          : true;

  return (
    <div className={styles.root}>
      {/* Compact inline suggestion strip */}
      {showPrimaryStrip ? (
        <section className={styles.strip} aria-label="Suggested links">
          <div className={styles.stripHeader}>
            <span className={styles.stripTitle}>
              <Sparkles size={13} aria-hidden="true" />
              <span>
                Suggested links
                {engineId !== "deterministic" ? ` (${engineId})` : ""}
              </span>
            </span>
            {isRunningAi ? (
              <span className={styles.latencyTag}>Running…</span>
            ) : (
              <span className={styles.latencyTag}>
                {engineId === "deterministic"
                  ? `${deterministicResult.latencyMs} ms`
                  : `${aiResult?.latencyMs ?? 0} ms`}
              </span>
            )}
          </div>
          {primarySuggestions.length > 0 ? (
            <div className={styles.chipRow}>
              {primarySuggestions.map((suggestion) => (
                <SuggestionChip
                  key={suggestion.key}
                  suggestion={suggestion}
                  onAccept={onAcceptSuggestion}
                  onDismiss={onDismissSuggestion}
                />
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Prototype Local LLM & Benchmark Lab Panel */}
      {labOpen ? (
        <section className={styles.labPanel} aria-label="Local LLM suggestion prototype">
          <div className={styles.labHeader}>
            <h3 className={styles.labTitle}>
              <Cpu size={14} aria-hidden="true" />
              <span>Local LLM Suggestion Lab</span>
            </h3>
            <span className={styles.labBadge}>Prototype</span>
          </div>

          <div className={styles.engineButtons}>
            {ENGINE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`${styles.labButton} ${
                  engineId === opt.id ? styles.labButtonActive : ""
                }`}
                onClick={() => {
                  setEngineId(opt.id);
                  setLoadError(null);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Engine-specific controls */}
          {engineId === "deterministic" ? (
            <div className={styles.labControlRow}>
              <label className={styles.labCheckboxLabel}>
                <input
                  type="checkbox"
                  checked={config.enableDeterministicTypos}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      enableDeterministicTypos: e.target.checked,
                    }))
                  }
                />
                <span>Bounded 1-edit typo tolerance (&gt;= 5 chars)</span>
              </label>
            </div>
          ) : null}

          {engineId === "webllm" ? (
            <>
              <div className={styles.labControlRow}>
                <select
                  aria-label="WebLLM model"
                  className={styles.labSelect}
                  value={config.webLlmModelId}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, webLlmModelId: e.target.value }))
                  }
                >
                  {WEBLLM_MODEL_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label} ({preset.sizeHint})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={styles.labButton}
                  disabled={isLoadingModel || !webGpuAvailable}
                  onClick={() => void handleLoadModel()}
                >
                  {isLoadingModel ? <Loader2 size={13} aria-hidden="true" /> : null}
                  <span>{isSelectedEngineLoaded ? "Loaded" : "Load Model"}</span>
                </button>
                {loadedState.webLlmModelId !== null ? (
                  <button
                    type="button"
                    className={styles.labButton}
                    onClick={() => void handleUnloadModel()}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Unload</span>
                  </button>
                ) : null}
              </div>
              <p className={styles.statusText}>
                WebGPU: {webGpuAvailable ? "Detected" : "Not available in this browser"} · Weights
                are downloaded directly by your browser and cached locally.
              </p>
            </>
          ) : null}

          {engineId === "embeddings" ? (
            <>
              <div className={styles.labControlRow}>
                <select
                  aria-label="Embedding model"
                  className={styles.labSelect}
                  value={config.embeddingModelId}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, embeddingModelId: e.target.value }))
                  }
                >
                  {EMBEDDING_MODEL_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label} ({preset.sizeHint})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={styles.labButton}
                  disabled={isLoadingModel}
                  onClick={() => void handleLoadModel()}
                >
                  {isLoadingModel ? <Loader2 size={13} aria-hidden="true" /> : null}
                  <span>{isSelectedEngineLoaded ? "Loaded" : "Load Model"}</span>
                </button>
                {loadedState.embeddingModelId !== null ? (
                  <button
                    type="button"
                    className={styles.labButton}
                    onClick={() => void handleUnloadModel()}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    <span>Unload</span>
                  </button>
                ) : null}
              </div>
              <div className={styles.labControlRow}>
                <label htmlFor="embed-threshold">
                  Cosine threshold: <strong>{config.embeddingThreshold.toFixed(2)}</strong>
                </label>
                <input
                  id="embed-threshold"
                  type="range"
                  min="0.20"
                  max="0.70"
                  step="0.02"
                  value={config.embeddingThreshold}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      embeddingThreshold: Number.parseFloat(e.target.value),
                    }))
                  }
                />
              </div>
            </>
          ) : null}

          {engineId === "chrome_ai" ? (
            <div className={styles.labControlRow}>
              <span className={styles.statusText}>Chrome Prompt API: {chromeAiStatus}</span>
              <button
                type="button"
                className={styles.labButton}
                disabled={isLoadingModel}
                onClick={() => void handleLoadModel()}
              >
                <span>{loadedState.chromeAiReady ? "Ready" : "Init Gemini Nano"}</span>
              </button>
              {loadedState.chromeAiReady ? (
                <button
                  type="button"
                  className={styles.labButton}
                  onClick={() => void handleUnloadModel()}
                >
                  <span>Reset</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {engineId === "ollama" ? (
            <>
              <div className={styles.labControlRow}>
                <input
                  type="text"
                  aria-label="Ollama base URL"
                  className={styles.labInput}
                  value={config.ollamaBaseUrl}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, ollamaBaseUrl: e.target.value }))
                  }
                  placeholder="http://localhost:11434"
                />
                {ollamaModels.length > 0 ? (
                  <select
                    aria-label="Ollama model"
                    className={styles.labSelect}
                    value={config.ollamaModel}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, ollamaModel: e.target.value }))
                    }
                  >
                    {ollamaModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    aria-label="Ollama model name"
                    className={styles.labInput}
                    value={config.ollamaModel}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, ollamaModel: e.target.value }))
                    }
                    placeholder="qwen2.5:1.5b"
                  />
                )}
                <button
                  type="button"
                  className={styles.labButton}
                  onClick={() => void handleRefreshOllama()}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>List Models</span>
                </button>
              </div>
              {ollamaStatus !== null ? <p className={styles.statusText}>{ollamaStatus}</p> : null}
            </>
          ) : null}

          {loadProgress !== null ? (
            <div className={styles.progressWrap}>
              <div className={styles.progressTrack}>
                <div
                  className={styles.progressFill}
                  style={{ width: `${Math.round(loadProgress.progress * 100)}%` }}
                />
              </div>
              <p className={styles.progressText}>
                {Math.round(loadProgress.progress * 100)}% — {loadProgress.text}
              </p>
            </div>
          ) : null}

          {loadError !== null ? <p className={styles.errorText}>{loadError}</p> : null}

          {/* Benchmark mode toggle + manual trigger */}
          {engineId !== "deterministic" ? (
            <div className={styles.labControlRow}>
              <label className={styles.labCheckboxLabel}>
                <input
                  type="checkbox"
                  checked={compareSideBySide}
                  onChange={(e) => setCompareSideBySide(e.target.checked)}
                />
                <span>Side-by-side vs. Deterministic</span>
              </label>
              <button
                type="button"
                className={styles.labButton}
                disabled={isRunningAi}
                onClick={() => void executeAiEngine()}
              >
                <Play size={12} aria-hidden="true" />
                <span>{isRunningAi ? "Running…" : "Run Now"}</span>
              </button>
            </div>
          ) : null}

          {/* One-click test prompts */}
          <div className={styles.samplePromptsWrap}>
            <span className={styles.samplePromptsLabel}>Quick test prompts:</span>
            <div className={styles.samplePromptsRow}>
              {SAMPLE_PROMPTS.map((sample) => (
                <button
                  key={sample.label}
                  type="button"
                  className={styles.samplePromptButton}
                  onClick={() => onApplySampleTitle(sample.title)}
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          {/* Side-by-side benchmark comparison cards */}
          {engineId !== "deterministic" && compareSideBySide ? (
            <div className={styles.benchmarkGrid}>
              <div className={styles.benchmarkCard}>
                <div className={styles.benchmarkCardHeader}>
                  <span>Deterministic Baseline</span>
                  <span className={styles.latencyTag}>{deterministicResult.latencyMs} ms</span>
                </div>
                {deterministicResult.suggestions.length === 0 ? (
                  <p className={styles.statusText}>No matches</p>
                ) : (
                  <div className={styles.chipRow}>
                    {deterministicResult.suggestions.map((s) => (
                      <div key={s.key} className={styles.benchmarkItem}>
                        <SuggestionChip
                          suggestion={s}
                          onAccept={onAcceptSuggestion}
                          onDismiss={onDismissSuggestion}
                        />
                        <span className={styles.reasonText}>
                          {s.score.toFixed(2)} · {s.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className={styles.benchmarkCard}>
                <div className={styles.benchmarkCardHeader}>
                  <span>Local AI ({engineId})</span>
                  <span className={styles.latencyTag}>
                    {isRunningAi ? "Running…" : `${aiResult?.latencyMs ?? 0} ms`}
                  </span>
                </div>
                {aiResult?.error !== null && aiResult?.error !== undefined ? (
                  <p className={styles.errorText}>{aiResult.error}</p>
                ) : (aiResult?.suggestions.length ?? 0) === 0 ? (
                  <p className={styles.statusText}>
                    {isRunningAi ? "Evaluating..." : "No matches"}
                  </p>
                ) : (
                  <div className={styles.chipRow}>
                    {aiResult?.suggestions.map((s) => (
                      <div key={s.key} className={styles.benchmarkItem}>
                        <SuggestionChip
                          suggestion={s}
                          onAccept={onAcceptSuggestion}
                          onDismiss={onDismissSuggestion}
                        />
                        <span className={styles.reasonText}>
                          {s.score.toFixed(2)} · {s.reason}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {aiResult?.rawOutput !== null && aiResult?.rawOutput !== undefined ? (
                  <details className={styles.rawDetails}>
                    <summary>Raw output / scores</summary>
                    <pre className={styles.rawPre}>{aiResult.rawOutput}</pre>
                  </details>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

import Anthropic from "@anthropic-ai/sdk";
import { createMeter } from "../vendor/ai-costs/index.js";
import { DevinBridge, devinAvailable } from "./devin-bridge.js";

// Provider order: Devin ACP, Ollama, then the optional other AI providers endpoint.
// Devin uses `devin acp --agent-type summarizer`; GENUI_DEVIN=0 disables it.
const nonEmpty = (value) => (typeof value === "string" && value.trim() ? value : null);
const hasExplicitOpenRouter = Boolean(
  nonEmpty(process.env.OPENROUTER_API_KEY) || nonEmpty(process.env.OPENROUTER_BASE_URL),
);
const OPENROUTER_BASE = (
  hasExplicitOpenRouter
    ? (nonEmpty(process.env.OPENROUTER_BASE_URL) ?? "https://openrouter.ai/api/v1")
    : (nonEmpty(process.env.LLM_BASE_URL) ?? "https://openrouter.ai/api/v1")
).replace(/\/$/, "");
const OPENROUTER_KEY =
  (hasExplicitOpenRouter
    ? (nonEmpty(process.env.OPENROUTER_API_KEY) ?? nonEmpty(process.env.LLM_API_KEY))
    : (nonEmpty(process.env.LLM_API_KEY) ??
      nonEmpty(process.env.OPENROUTER_API_KEY))) ?? "";
const LLM_PROVIDER = hasExplicitOpenRouter ? "openrouter" : "openai-compatible";
const OLLAMA_BASE = (
  nonEmpty(process.env.OLLAMA_BASE_URL) ?? "http://localhost:11434"
).replace(/\/$/, "");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "";
const GENUI_DEVIN = process.env.GENUI_DEVIN !== "0";
const DEVIN_TIMEOUT_MS = Number(process.env.GENUI_DEVIN_TIMEOUT_MS ?? 180000);
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL;

function logSafeMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll("\r", " ").replaceAll("\n", " ");
}

let anthropic;
function getAnthropic() {
  if (!anthropic) anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropic;
}

const meter = createMeter({
  dbPath: process.env.AI_COSTS_DB ?? "ai-costs.sqlite",
  limits: { "genui-spec": Number(process.env.GENUI_DAILY_BUDGET_USD ?? 5) },
  onAlert: (a) =>
    console.error(
      `AI budget alert: ${a.feature} at ${(a.pct * 100).toFixed(0)}% ($${a.spent.toFixed(2)} of $${a.limit}/day)`,
    ),
});

const FREE_MODELS_TTL_MS = 600_000;
let freeModelsCache = { at: 0, models: [] };

async function openrouterFreeModels() {
  if (Date.now() - freeModelsCache.at < FREE_MODELS_TTL_MS)
    return freeModelsCache.models;
  let models = [];
  try {
    const res = await fetch(`${OPENROUTER_BASE}/models`, {
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()).data ?? [];
    models = data
      .filter(
        (m) =>
          typeof m?.id === "string" &&
          !m.id.toLowerCase().includes("toolcall") &&
          m.pricing?.prompt === "0" &&
          m.pricing?.completion === "0" &&
          (m.architecture?.modality ?? "")
            .split("->")
            .pop()
            .split("+")
            .includes("text"),
      )
      .map((m) => m.id)
      .sort((a, b) =>
        a === "openrouter/free" ? -1 : b === "openrouter/free" ? 1 : a.localeCompare(b),
      );
  } catch {}
  freeModelsCache = { at: Date.now(), models };
  return models;
}

async function openrouterModel() {
  const env = nonEmpty(process.env.LLM_MODELS) ?? nonEmpty(process.env.LLM_MODEL);
  if (env)
    return (
      env
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)[0] ?? null
    );
  return (await openrouterFreeModels())[0] ?? null;
}

async function ollamaModel() {
  if (OLLAMA_MODEL) return OLLAMA_MODEL;
  const res = await fetch(`${OLLAMA_BASE}/api/tags`, {
    signal: AbortSignal.timeout(2000),
  });
  return (await res.json()).models?.[0]?.name ?? null;
}

async function postJson(url, body, headers = {}, timeoutMs = 60000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`LLM request failed: ${res.status} ${text.slice(0, 300)}`);
  }
  return res.json();
}

function parseJsonSpec(raw) {
  const cleaned = raw.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1)
    throw new Error("No JSON object found in LLM response");
  return JSON.parse(cleaned.slice(start, end + 1));
}

let devinBridge;
function getDevinBridge() {
  if (!devinBridge || !devinBridge.alive) devinBridge = new DevinBridge(process.cwd());
  return devinBridge;
}

function acpUsage(usage) {
  if (!usage) return null;
  return {
    inputTokens: usage.inputTokens ?? usage.input_tokens ?? 0,
    outputTokens: usage.outputTokens ?? usage.output_tokens ?? 0,
    cacheWriteTokens: usage.cachedWriteTokens ?? usage.cached_write_tokens ?? 0,
    cacheReadTokens: usage.cachedReadTokens ?? usage.cached_read_tokens ?? 0,
  };
}

// generateUISpec — calls an LLM to produce a JSON layout spec for the Angular GenUI renderer.
// The spec tells the frontend: which steps to show, which coverages to highlight, and
// what personalized copy to display. This is the heart of Generative UI.
export async function generateUISpec(context) {
  const { lineOfBusiness, priorClaims, commuteDistance, vehicleAge } = context;

  const instructions = `You are an AI assistant for an insurance quoting platform.
Given a client's profile, return a JSON UI specification that personalizes the quote wizard for them.

Return ONLY valid JSON matching this exact shape (no markdown, no explanation):
{
  "layout": "focused" | "expanded",
  "steps": [array of step ids from: "lob-select", "vehicle-info", "home-info", "life-info", "coverage-selection", "driver-info", "applicant-info", "summary"],
  "highlight": [array of coverage IDs to emphasize],
  "hiddenFields": [array of field names to hide as irrelevant],
  "copy": {
    "headline": "personalized headline string",
    "subheadline": "one sentence context",
    "coverageHint": "short AI recommendation about which coverages matter most for this client"
  },
  "theme": {
    "primaryColor": "hex color matching the LOB palette",
    "accentColor": "hex color for highlights"
  }
}

Coverage IDs available: liability, collision, comprehensive, uninsured, medical-pay (auto), dwelling, personal-prop, liability-home, flood, earthquake (home), term-life, whole-life, critical-ill, disability (life).
Step IDs to include based on LOB: always include "lob-select", "coverage-selection", "applicant-info", "summary". Add LOB-specific steps only.`;

  const profile = `Client profile:
- Line of business: ${lineOfBusiness}
- Prior claims in last 3 years: ${priorClaims ?? "unknown"}
- Daily commute distance (miles): ${commuteDistance ?? "unknown"}
- Vehicle age (years, auto only): ${vehicleAge ?? "N/A"}`;

  const customer = context.sessionId ?? context.callId ?? null;
  const messages = [
    { role: "system", content: instructions },
    { role: "user", content: profile },
  ];

  const providers = [
    {
      name: "devin",
      enabled: GENUI_DEVIN && devinAvailable(),
      run: async () => {
        const bridge = getDevinBridge();
        await bridge.ensureSession();
        const text = `${instructions}\n\n${profile}`;
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: "devin",
          model: bridge.model ?? "devin",
          requestBody: { prompt: text },
          execute: () => bridge.prompt(text, DEVIN_TIMEOUT_MS),
          usageFn: (r) => acpUsage(r.usage),
        });
        if (!result.reply) throw new Error("LLM returned empty content");
        return result.reply;
      },
    },
    {
      name: "ollama",
      enabled: true,
      run: async () => {
        const model = await ollamaModel();
        if (!model) throw new Error("no Ollama model installed");
        const params = {
          model,
          stream: false,
          think: false,
          options: { num_predict: 1024 },
          messages,
        };
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: "ollama",
          model,
          requestBody: params,
          execute: () => postJson(`${OLLAMA_BASE}/api/chat`, params),
          usageFn: (r) => ({
            inputTokens: r.prompt_eval_count ?? 0,
            outputTokens: r.eval_count ?? 0,
            cacheWriteTokens: 0,
            cacheReadTokens: 0,
          }),
        });
        const raw = result.message?.content;
        if (!raw) throw new Error("LLM returned empty content");
        return raw;
      },
    },
    {
      name: LLM_PROVIDER,
      enabled: Boolean(
        OPENROUTER_KEY ||
          nonEmpty(process.env.LLM_BASE_URL) ||
          nonEmpty(process.env.OPENROUTER_BASE_URL),
      ),
      run: async () => {
        const model = await openrouterModel();
        if (!model) throw new Error("no OpenRouter model found");
        const params = { model, max_tokens: 1024, messages };
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: LLM_PROVIDER,
          model,
          requestBody: params,
          execute: () =>
            postJson(`${OPENROUTER_BASE}/chat/completions`, params, {
              ...(OPENROUTER_KEY
                ? { Authorization: `Bearer ${OPENROUTER_KEY}` }
                : {}),
            }),
        });
        const raw = result.choices?.[0]?.message?.content;
        if (!raw) throw new Error("LLM returned empty content");
        return raw;
      },
    },
    {
      name: "anthropic",
      enabled: Boolean(nonEmpty(process.env.ANTHROPIC_API_KEY) && ANTHROPIC_MODEL),
      run: async () => {
        const params = {
          model: ANTHROPIC_MODEL,
          max_tokens: 1024,
          system: instructions,
          messages: [{ role: "user", content: profile }],
        };
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: "anthropic",
          model: ANTHROPIC_MODEL,
          requestBody: params,
          execute: () => getAnthropic().messages.create(params),
          usageFn: (r) => ({
            inputTokens: r.usage?.input_tokens ?? 0,
            outputTokens: r.usage?.output_tokens ?? 0,
            cacheWriteTokens: r.usage?.cache_creation_input_tokens ?? 0,
            cacheReadTokens: r.usage?.cache_read_input_tokens ?? 0,
          }),
        });
        const raw = result.content?.[0]?.text;
        if (!raw) throw new Error("LLM returned empty content");
        return raw.trim();
      },
    },
  ];

  for (const p of providers) {
    if (!p.enabled) continue;
    try {
      return parseJsonSpec(await p.run());
    } catch (err) {
      console.error(`GenUI ${p.name} error:`, logSafeMessage(err));
    }
  }
  // Static spec when every provider fails or the feature budget is spent.
  return getDefaultSpec(lineOfBusiness);
}

function getDefaultSpec(lob) {
  const defaults = {
    auto: {
      layout: "focused",
      steps: [
        "lob-select",
        "vehicle-info",
        "coverage-selection",
        "driver-info",
        "applicant-info",
        "summary",
      ],
      highlight: ["liability", "collision"],
      hiddenFields: [],
      copy: {
        headline: "Your personalized auto insurance quote",
        subheadline:
          "Comprehensive coverage tailored to your vehicle and driving habits.",
        coverageHint:
          "Liability and Collision are the most common coverages for drivers.",
      },
      theme: { primaryColor: "#3B82F6", accentColor: "#6366F1" },
    },
    home: {
      layout: "expanded",
      steps: [
        "lob-select",
        "home-info",
        "coverage-selection",
        "applicant-info",
        "summary",
      ],
      highlight: ["dwelling", "personal-prop"],
      hiddenFields: [],
      copy: {
        headline: "Protect your home with confidence",
        subheadline: "Coverage built around your property and belongings.",
        coverageHint: "Dwelling and Personal Property are essential for any homeowner.",
      },
      theme: { primaryColor: "#10B981", accentColor: "#14B8A6" },
    },
    life: {
      layout: "focused",
      steps: [
        "lob-select",
        "life-info",
        "coverage-selection",
        "applicant-info",
        "summary",
      ],
      highlight: ["term-life", "critical-ill"],
      hiddenFields: [],
      copy: {
        headline: "Secure your family's future today",
        subheadline: "Life coverage designed around your needs and budget.",
        coverageHint:
          "Term Life is the most affordable way to protect your loved ones.",
      },
      theme: { primaryColor: "#8B5CF6", accentColor: "#EC4899" },
    },
  };
  return defaults[lob] ?? defaults.auto;
}

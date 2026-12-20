import { createMeter } from "@devartslab/ai-costs";
import { DevinBridge, devinAvailable } from "./devin-bridge.js";

// LLM provider chain (foundation D15 companion tier; mirrors session-voice):
// 1. OpenRouter free catalog: LLM_BASE_URL (default
//    https://openrouter.ai/api/v1) + LLM_API_KEY or OPENROUTER_API_KEY.
//    LLM_MODEL(S) override; otherwise free models auto-discovered from /models.
// 2. Ollama local: OLLAMA_BASE_URL (default http://localhost:11434), native
//    /api/chat with think:false; OLLAMA_MODEL or first model from /api/tags.
// 3. Devin free session via `devin acp` when the CLI is installed;
//    GENUI_DEVIN=0 disables.
// Paid Anthropic/OpenAI APIs are not used.
const OPENROUTER_BASE = (
  process.env.LLM_BASE_URL ?? "https://openrouter.ai/api/v1"
).replace(/\/$/, "");
const OPENROUTER_KEY = process.env.LLM_API_KEY ?? process.env.OPENROUTER_API_KEY ?? "";
const OLLAMA_BASE = (process.env.OLLAMA_BASE_URL ?? "http://localhost:11434").replace(
  /\/$/,
  "",
);
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "";
const GENUI_DEVIN = process.env.GENUI_DEVIN !== "0";
const DEVIN_TIMEOUT_MS = Number(process.env.GENUI_DEVIN_TIMEOUT_MS ?? 180000);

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
  const env = process.env.LLM_MODELS ?? process.env.LLM_MODEL;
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
  if (!devinBridge) devinBridge = new DevinBridge(process.cwd());
  return devinBridge;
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
      name: "openrouter",
      enabled: Boolean(OPENROUTER_KEY),
      run: async () => {
        const model = await openrouterModel();
        if (!model) throw new Error("no free OpenRouter model found");
        const params = { model, max_tokens: 1024, messages };
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: "openrouter",
          model,
          requestBody: params,
          execute: () =>
            postJson(`${OPENROUTER_BASE}/chat/completions`, params, {
              Authorization: `Bearer ${OPENROUTER_KEY}`,
            }),
        });
        const raw = result.choices?.[0]?.message?.content;
        if (!raw) throw new Error("LLM returned empty content");
        return raw;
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
      name: "devin",
      enabled: GENUI_DEVIN && devinAvailable(),
      run: async () => {
        const bridge = getDevinBridge();
        const text = `${instructions}\n\n${profile}`;
        const { result } = await meter.call({
          feature: "genui-spec",
          customer,
          provider: "devin",
          model: bridge.model ?? "devin",
          requestBody: { prompt: text },
          execute: () => bridge.prompt(text, DEVIN_TIMEOUT_MS),
        });
        if (!result.reply) throw new Error("LLM returned empty content");
        return result.reply;
      },
    },
  ];

  for (const p of providers) {
    if (!p.enabled) continue;
    try {
      return parseJsonSpec(await p.run());
    } catch (err) {
      console.error(`GenUI ${p.name} error:`, err.message);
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

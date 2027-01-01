// Local call ledger. One sqlite file per app (gitignored).
// Every provider call writes one row: feature, model, tokens, computed cost.
// The schema below is the shared contract across language ports.
import { DatabaseSync } from "node:sqlite";
// Ledger schema contract version.
export const SCHEMA_VERSION = 1;
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS ai_calls (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  feature TEXT NOT NULL,
  customer TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_write_tokens INTEGER DEFAULT 0,
  cache_read_tokens INTEGER DEFAULT 0,
  cost_usd REAL,
  cache_hit INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'ok',
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_calls_feature_ts ON ai_calls(feature, ts);

CREATE TABLE IF NOT EXISTS response_cache (
  key TEXT PRIMARY KEY,
  feature TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);
`;
export function openLedger(path = "ai-costs.sqlite") {
    const db = new DatabaseSync(path);
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (version > SCHEMA_VERSION) {
        db.close();
        throw new Error(`ai-costs ledger schema v${version} is newer than this port implements (v${SCHEMA_VERSION})`);
    }
    db.exec(SCHEMA);
    if (version === 0)
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    const insert = db.prepare(`
    INSERT INTO ai_calls
      (feature, customer, provider, model, input_tokens, output_tokens,
       cache_write_tokens, cache_read_tokens, cost_usd, cache_hit,
       latency_ms, status, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return {
        db,
        record(e) {
            insert.run(e.feature, e.customer ?? null, e.provider, e.model, e.inputTokens ?? null, e.outputTokens ?? null, e.cacheWriteTokens ?? 0, e.cacheReadTokens ?? 0, e.costUsd ?? null, e.cacheHit ? 1 : 0, e.latencyMs ?? null, e.status ?? "ok", e.error ?? null);
        },
        // USD spent by one feature since local midnight.
        spendToday(feature) {
            const row = db
                .prepare(`SELECT COALESCE(SUM(cost_usd),0) AS s FROM ai_calls
           WHERE feature = ? AND date(ts) = date('now')`)
                .get(feature);
            return row.s;
        },
        // Rank features by cost over a window. The step-2 report.
        report({ days = 7 } = {}) {
            return db
                .prepare(`SELECT feature,
                  COUNT(*) AS calls,
                  SUM(input_tokens) AS input_tokens,
                  SUM(output_tokens) AS output_tokens,
                  SUM(cost_usd) AS cost_usd,
                  SUM(cache_hit) AS cache_hits
           FROM ai_calls
           WHERE ts >= datetime('now', '-' || ? || ' days')
           GROUP BY feature ORDER BY cost_usd DESC`)
                .all(days);
        },
        close() {
            db.close();
        },
    };
}

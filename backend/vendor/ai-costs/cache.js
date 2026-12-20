// Response cache for identical requests, stored in the ledger db.
// Key: sha256(provider | model | normalized request body).
// Normalized form: JSON with sorted keys and no whitespace.
import { createHash } from "node:crypto";
export function cacheKey(provider, model, requestBody) {
  const normalized =
    typeof requestBody === "string" ? requestBody : stableStringify(requestBody);
  return createHash("sha256")
    .update(`${provider}|${model}|${normalized}`)
    .digest("hex");
}
function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const obj = v;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}
export function createResponseCache(db, { ttlSeconds = 86400 } = {}) {
  const get = db.prepare(`SELECT body FROM response_cache
     WHERE key = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  const set = db.prepare(`INSERT OR REPLACE INTO response_cache
       (key, feature, provider, model, body, expires_at)
     VALUES (?, ?, ?, ?, ?, datetime('now', '+' || ? || ' seconds'))`);
  return {
    get(key) {
      const row = get.get(key);
      return row ? JSON.parse(row.body) : undefined;
    },
    set(key, { feature, provider, model, body }) {
      set.run(key, feature, provider, model, JSON.stringify(body), ttlSeconds);
    },
  };
}
// Anthropic prompt caching: mark repeated instruction blocks cacheable.
export function cacheableSystem(text) {
  return [{ type: "text", text, cache_control: { type: "ephemeral" } }];
}

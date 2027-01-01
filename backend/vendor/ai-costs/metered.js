// The wrapper every AI call goes through.
// Flow: budget check -> response cache -> execute -> extract usage ->
// compute cost -> record -> return.
import { openLedger } from "./ledger.js";
import { createBudgets } from "./budget.js";
import { createResponseCache, cacheKey } from "./cache.js";
import { extractUsage } from "./usage.js";
import { computeCost } from "./pricing.js";
export class BudgetExceededError extends Error {
    feature;
    spent;
    limit;
    constructor(feature, spent, limit) {
        super(`AI budget exceeded for feature "${feature}": $${spent.toFixed(4)} of $${limit}`);
        this.name = "BudgetExceededError";
        this.feature = feature;
        this.spent = spent;
        this.limit = limit;
    }
}
export function createMeter({ dbPath = "ai-costs.sqlite", limits = {}, alertAt = 0.8, onAlert, cacheTtlSeconds = 86400, } = {}) {
    const ledger = openLedger(dbPath);
    const budgets = createBudgets(ledger, { limits, alertAt, onAlert });
    const responseCache = createResponseCache(ledger.db, { ttlSeconds: cacheTtlSeconds });
    return {
        ledger,
        budgets,
        responseCache,
        async call({ feature, customer, provider, model, requestBody, cacheable = true, execute, usageFn, }) {
            const gate = budgets.check(feature);
            if (!gate.allowed)
                throw new BudgetExceededError(feature, gate.spent, gate.limit);
            const key = cacheable && requestBody != null ? cacheKey(provider, model, requestBody) : null;
            if (key) {
                const hit = responseCache.get(key);
                if (hit !== undefined) {
                    ledger.record({
                        feature,
                        customer,
                        provider,
                        model,
                        cacheHit: true,
                        inputTokens: 0,
                        outputTokens: 0,
                        costUsd: 0,
                    });
                    return { result: hit, cached: true, usage: null, costUsd: 0 };
                }
            }
            const started = Date.now();
            try {
                const response = await execute();
                const usage = usageFn ? usageFn(response) : extractUsage(provider, response);
                const costUsd = usage ? computeCost(model, usage) : null;
                ledger.record({
                    feature,
                    customer,
                    provider,
                    model,
                    ...(usage ?? {}),
                    costUsd,
                    latencyMs: Date.now() - started,
                });
                if (key)
                    responseCache.set(key, { feature, provider, model, body: response });
                return { result: response, cached: false, usage, costUsd };
            }
            catch (err) {
                ledger.record({
                    feature,
                    customer,
                    provider,
                    model,
                    status: "error",
                    error: String(err instanceof Error ? err.message : err).slice(0, 500),
                    latencyMs: Date.now() - started,
                });
                throw err;
            }
        },
        close() {
            ledger.close();
        },
    };
}

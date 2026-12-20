// Per-feature daily USD budgets. Check before dispatch; alert at 80%,
// block at 100%. Alert fires once per feature per day.
export function createBudgets(ledger, { limits = {}, alertAt = 0.8, onAlert, } = {}) {
    const alerted = new Set(); // `${feature}|${date}`
    return {
        check(feature) {
            const limit = limits[feature];
            if (limit == null)
                return { allowed: true, spent: null, limit: null, pct: null };
            const spent = ledger.spendToday(feature);
            const pct = limit > 0 ? spent / limit : 1;
            const key = `${feature}|${new Date().toISOString().slice(0, 10)}`;
            if (pct >= alertAt && !alerted.has(key)) {
                alerted.add(key);
                onAlert?.({ feature, spent, limit, pct });
            }
            return { allowed: spent < limit, spent, limit, pct };
        },
        setLimit(feature, usdPerDay) {
            limits[feature] = usdPerDay;
        },
    };
}

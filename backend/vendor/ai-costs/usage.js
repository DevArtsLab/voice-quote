// Normalize token usage from provider response shapes into one record.
// cacheWrite/cacheRead are separate counts (not included in inputTokens).
function isObject(v) {
    return typeof v === "object" && v !== null;
}
function fromAnthropic(u) {
    if (!isObject(u))
        return null;
    const s = u;
    return {
        inputTokens: s.input_tokens ?? 0,
        outputTokens: s.output_tokens ?? 0,
        cacheWriteTokens: s.cache_creation_input_tokens ?? 0,
        cacheReadTokens: s.cache_read_input_tokens ?? 0,
    };
}
function fromOpenAI(u) {
    if (!isObject(u))
        return null;
    const s = u;
    return {
        inputTokens: (s.prompt_tokens ?? 0) - (s.prompt_tokens_details?.cached_tokens ?? 0),
        outputTokens: s.completion_tokens ?? 0,
        cacheWriteTokens: 0,
        cacheReadTokens: s.prompt_tokens_details?.cached_tokens ?? 0,
    };
}
export function extractUsage(provider, response) {
    if (!isObject(response))
        return null;
    if (provider === "anthropic")
        return fromAnthropic(response.usage);
    if (provider === "openai")
        return fromOpenAI(response.usage);
    return fromOpenAI(response.usage) ?? fromAnthropic(response.usage);
}

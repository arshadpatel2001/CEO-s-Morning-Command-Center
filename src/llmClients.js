require("dotenv").config();
const { z } = require("zod");
const { analyzeMessages } = require("./analysis");
const {
  buildAnalysisSystemPrompt,
  buildAnalysisUserPrompt,
  buildValidationRetryPrompt,
  buildMessageAnalysisSystemPrompt,
  buildMessageAnalysisUserPrompt,
  buildMessageAnalysisRetryPrompt,
  buildBriefingSynthesisSystemPrompt,
  buildBriefingSynthesisUserPrompt,
  buildBriefingSynthesisRetryPrompt
} = require("../prompts/analysisPrompt");
const {
  chunkMessages,
  runConcurrentBatches,
  mergeBatchResults,
  buildSynthesisInput
} = require("./batcher");

// Define Zod Schema for Structured LLM Outputs
const ClaimTypeSchema = z.enum(["fact", "inference", "recommendation"]);
const CategorySchema = z.enum(["ignore", "delegate", "decide"]);
const UrgencySchema = z.enum(["low", "medium", "high", "critical"]);
const FlagKindSchema = z.enum(["security", "deadline", "revenue", "operational", "people", "contradiction", "decision", "schedule", "superseded"]);

const FlagSchema = z.object({
  id: z.string(),
  kind: FlagKindSchema,
  label: z.string(),
  severity: UrgencySchema,
  sourceMessageIds: z.array(z.string()),
  evidence: z.array(z.string())
});

const EvidenceBackedClaimSchema = z.object({
  claim: z.string(),
  type: ClaimTypeSchema,
  sourceMessageIds: z.array(z.string()),
  evidence: z.array(z.string())
});

const SuggestedOptionSchema = z.object({
  label: z.string(),
  draft: z.string()
});

const AnalyzedMessageSchema = z.object({
  id: z.string(),
  category: CategorySchema,
  summary: z.string(),
  reason: z.string(),
  draftedResponse: z.string(),
  suggestedOwner: z.string().optional().nullable(),
  urgency: UrgencySchema,
  flags: z.array(FlagSchema),
  relatedMessageIds: z.array(z.string()),
  evidence: z.array(EvidenceBackedClaimSchema),
  suggestedOptions: z.array(SuggestedOptionSchema).optional(),
  // Input-passthrough fields — not required in LLM output, merged back from source after parse
  channel: z.string().optional().nullable(),
  channelName: z.string().optional().nullable(),
  from: z.string().optional().nullable(),
  to: z.string().optional().nullable(),
  subject: z.string().optional().nullable(),
  body: z.string().optional().nullable(),
  timestamp: z.string().optional().nullable(),
  text: z.string().optional().nullable()
});

const BriefItemSchema = z.object({
  id: z.string(),
  messageId: z.string().optional().nullable(),
  title: z.string(),
  summary: z.string(),
  urgency: UrgencySchema,
  sourceMessageIds: z.array(z.string()),
  evidence: z.array(EvidenceBackedClaimSchema),
  action: z.string(),
  owner: z.string().optional().nullable(),
  flags: z.array(FlagSchema).optional()
});

const ThreadSummarySchema = z.object({
  id: z.string(),
  topic: z.string(),
  messageIds: z.array(z.string()),
  currentState: z.string(),
  supersededMessageIds: z.array(z.string()),
  sourceMessageIds: z.array(z.string()),
  evidence: z.array(z.string())
});

const AnalysisResultSchema = z.object({
  provider: z.string().optional(),
  generatedAt: z.string().optional(),
  isCached: z.boolean().optional(),
  briefing: z.object({
    headline: z.string(),
    summaryParagraph: z.string(),
    executiveSummary: z.array(EvidenceBackedClaimSchema),
    decisions: z.array(BriefItemSchema),
    risks: z.array(BriefItemSchema),
    delegations: z.array(BriefItemSchema),
    conflicts: z.array(BriefItemSchema).optional(),
    suggestedFocusOrder: z.array(z.string())
  }),
  messages: z.array(AnalyzedMessageSchema),
  threads: z.array(ThreadSummarySchema)
});

const BatchAnalysisResultSchema = z.object({
  messages: z.array(AnalyzedMessageSchema),
  threads: z.array(ThreadSummarySchema)
});

const BriefingSynthesisSchema = z.object({
  briefing: z.object({
    headline: z.string(),
    summaryParagraph: z.string(),
    executiveSummary: z.array(EvidenceBackedClaimSchema),
    decisions: z.array(BriefItemSchema),
    risks: z.array(BriefItemSchema),
    delegations: z.array(BriefItemSchema),
    conflicts: z.array(BriefItemSchema).optional(),
    suggestedFocusOrder: z.array(z.string())
  }),
  threads: z.array(ThreadSummarySchema)
});

// Configure batch size and concurrency from environment variables
const BATCH_SIZE = Number(process.env.LLM_BATCH_SIZE || 20);
const CONCURRENCY = Number(process.env.LLM_CONCURRENCY || 2);

/**
 * Retries an async function with exponential backoff and jitter.
 * Inspired by tenacity.
 */
async function retryWithBackoff(fn, options = {}) {
  const {
    maxAttempts = 3,
    initialDelayMs = 1000,
    backoffFactor = 2,
    jitter = true,
    shouldRetry = (err) => true
  } = options;

  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt++;
    try {
      return await fn();
    } catch (error) {
      const isLastAttempt = attempt >= maxAttempts;
      const isRetryable = shouldRetry(error);

      if (isLastAttempt || !isRetryable) {
        throw error;
      }

      // For rate-limit errors, honour the suggested retry-after time from the message
      const retryAfterMatch = error.message && error.message.match(/try again in (\d+(?:\.\d+)?)s/i);
      let delay = retryAfterMatch
        ? Math.ceil(parseFloat(retryAfterMatch[1]) * 1000) + 500
        : initialDelayMs * Math.pow(backoffFactor, attempt - 1);
      if (jitter && !retryAfterMatch) {
        delay += Math.random() * 150;
      }

      console.warn(`[API Attempt ${attempt} failed]: ${error.message}. Retrying in ${Math.round(delay)}ms...`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function createLLMClient(providerName) {
  const provider = String(providerName || "mock").toLowerCase();

  if (provider === "openai") return { analyzeMessages: analyzeWithOpenAIOuter };
  if (provider === "anthropic" || provider === "claude") return { analyzeMessages: analyzeWithAnthropicOuter };
  if (provider === "ollama") return { analyzeMessages: analyzeWithOllamaOuter };

  return { analyzeMessages };
}

function coerceEvidenceItem(e) {
  if (typeof e === "string") return { claim: e, type: "fact", sourceMessageIds: [], evidence: [e] };
  if (e && typeof e === "object") {
    if (Array.isArray(e.sourceMessageIds)) e.sourceMessageIds = e.sourceMessageIds.map(String);
    if (Array.isArray(e.evidence)) e.evidence = e.evidence.map(String);
  }
  return e;
}

function normalizeBatchOutput(parsed) {
  if (!parsed || typeof parsed !== "object") return parsed;
  if (Array.isArray(parsed.messages)) {
    parsed.messages = parsed.messages.map(msg => {
      if (msg.id !== undefined) msg.id = String(msg.id);
      if (Array.isArray(msg.evidence)) msg.evidence = msg.evidence.map(coerceEvidenceItem);
      if (Array.isArray(msg.relatedMessageIds)) msg.relatedMessageIds = msg.relatedMessageIds.map(String);
      if (Array.isArray(msg.supersededMessageIds)) msg.supersededMessageIds = msg.supersededMessageIds.map(String);
      if (Array.isArray(msg.flags)) {
        msg.flags = msg.flags.map(f => ({
          ...f,
          id: f.id !== undefined ? String(f.id) : f.id,
          sourceMessageIds: Array.isArray(f.sourceMessageIds) ? f.sourceMessageIds.map(String) : f.sourceMessageIds
        }));
      }
      return msg;
    });
  }
  if (Array.isArray(parsed.threads)) {
    parsed.threads = parsed.threads.map(t => ({
      ...t,
      id: t.id !== undefined ? String(t.id) : t.id,
      messageIds: Array.isArray(t.messageIds) ? t.messageIds.map(String) : t.messageIds,
      supersededMessageIds: Array.isArray(t.supersededMessageIds) ? t.supersededMessageIds.map(String) : t.supersededMessageIds,
      sourceMessageIds: Array.isArray(t.sourceMessageIds) ? t.sourceMessageIds.map(String) : t.sourceMessageIds
    }));
  }
  return parsed;
}

async function parseAndValidateBatch(text, batchMessages, provider, clientFn, retryCount = 0) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (jsonErr) {
    console.error(`[JSON parse failed for Batch Analysis - ${provider}]:`, jsonErr.message);
    if (retryCount === 0) {
      console.log(`[Retrying Batch Analysis for ${provider} with error feedback...]`);
      try {
        const correctedText = await clientFn(batchMessages, buildMessageAnalysisRetryPrompt(jsonErr.message));
        return await parseAndValidateBatch(correctedText, batchMessages, provider, clientFn, 1);
      } catch (retryErr) {
        console.error(`[Retry request failed for Batch Analysis - ${provider}]:`, retryErr.message);
      }
    }
    throw jsonErr;
  }

  parsed = normalizeBatchOutput(parsed);

  try {
    const validated = BatchAnalysisResultSchema.parse(parsed);

    // Hard check: every source message in this batch must be represented in this batch's output
    const sourceIds = new Set(batchMessages.map((m) => String(m.id)));
    const analyzedIds = new Set(validated.messages.map((m) => String(m.id)));
    for (const id of sourceIds) {
      if (!analyzedIds.has(id)) {
        throw new Error(`Message ID ${id} is missing from LLM analysis output.`);
      }
    }

    // Re-merge input-passthrough fields from source messages (not echoed by LLM to save tokens)
    const sourceById = Object.fromEntries(batchMessages.map((m) => [String(m.id), m]));
    validated.messages = validated.messages.map((msg) => {
      const src = sourceById[String(msg.id)];
      if (!src) return msg;
      return {
        ...msg,
        channel: src.channel ?? msg.channel ?? null,
        channelName: src.channelName ?? msg.channelName ?? null,
        from: src.from ?? msg.from ?? null,
        to: src.to ?? msg.to ?? null,
        subject: src.subject ?? msg.subject ?? null,
        body: src.body ?? msg.body ?? null,
        timestamp: src.timestamp ?? msg.timestamp ?? null,
        text: src.text ?? msg.text ?? null
      };
    });

    return validated;
  } catch (structuralErr) {
    console.error(`[Structural validation failed for Batch Analysis - ${provider}]:`, structuralErr.message);
    if (retryCount === 0) {
      console.log(`[Retrying Batch Analysis for ${provider} with error feedback...]`);
      try {
        const correctedText = await clientFn(batchMessages, buildMessageAnalysisRetryPrompt(structuralErr.message));
        return await parseAndValidateBatch(correctedText, batchMessages, provider, clientFn, 1);
      } catch (retryErr) {
        console.error(`[Retry request failed for Batch Analysis - ${provider}]:`, retryErr.message);
      }
    }
    throw structuralErr;
  }
}

async function parseAndValidateSynthesis(text, synthesisInput, provider, clientFn, retryCount = 0) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (jsonErr) {
    console.error(`[JSON parse failed for Briefing Synthesis - ${provider}]:`, jsonErr.message);
    if (retryCount === 0) {
      console.log(`[Retrying Briefing Synthesis for ${provider} with error feedback...]`);
      try {
        const correctedText = await clientFn(synthesisInput, buildBriefingSynthesisRetryPrompt(jsonErr.message));
        return await parseAndValidateSynthesis(correctedText, synthesisInput, provider, clientFn, 1);
      } catch (retryErr) {
        console.error(`[Retry request failed for Briefing Synthesis - ${provider}]:`, retryErr.message);
      }
    }
    throw jsonErr;
  }

  try {
    const validated = BriefingSynthesisSchema.parse(parsed);
    return validated;
  } catch (structuralErr) {
    console.error(`[Structural validation failed for Briefing Synthesis - ${provider}]:`, structuralErr.message);
    if (retryCount === 0) {
      console.log(`[Retrying Briefing Synthesis for ${provider} with error feedback...]`);
      try {
        const correctedText = await clientFn(synthesisInput, buildBriefingSynthesisRetryPrompt(structuralErr.message));
        return await parseAndValidateSynthesis(correctedText, synthesisInput, provider, clientFn, 1);
      } catch (retryErr) {
        console.error(`[Retry request failed for Briefing Synthesis - ${provider}]:`, retryErr.message);
      }
    }
    throw structuralErr;
  }
}

async function runBatchedAnalysis(messages, provider, batchCall, synthesisCall) {
  // Batch Analysis: classification
  const batches = chunkMessages(messages, BATCH_SIZE);
  console.log(`[Batch Analysis] Processing ${messages.length} messages in ${batches.length} batches (batch size: ${BATCH_SIZE}, concurrency: ${CONCURRENCY}) using provider '${provider}'...`);

  const batchResults = await runConcurrentBatches(batches, async (batch, index, total) => {
    console.log(`[Batch Analysis - ${provider}] Running batch ${index + 1}/${total} (${batch.length} messages)...`);

    const clientFn = async (msgs, errorFeedback) => {
      return await batchCall(msgs, errorFeedback, messages);
    };

    const rawText = await clientFn(batch, "");
    const validated = await parseAndValidateBatch(rawText, batch, provider, clientFn);
    console.log(`[Batch Analysis - ${provider}] Batch ${index + 1}/${total} complete.`);
    return validated;
  }, CONCURRENCY);

  // Merge batch Results
  const mergedResults = mergeBatchResults(batchResults);
  console.log(`[Batch Analysis - ${provider}] Merged all batch results. Total messages: ${mergedResults.messages.length}, Local threads: ${mergedResults.threads.length}`);

  // Briefing Synthesis
  console.log(`[Briefing Synthesis - ${provider}] Synthesizing executive briefing...`);
  const synthesisInput = buildSynthesisInput(mergedResults.messages, mergedResults.threads);

  const synthesisClientFn = async (input, errorFeedback) => {
    return await synthesisCall(input, errorFeedback);
  };

  const rawText2 = await synthesisClientFn(synthesisInput, "");
  const synthesisResult = await parseAndValidateSynthesis(rawText2, synthesisInput, provider, synthesisClientFn);
  console.log(`[Briefing Synthesis - ${provider}] Synthesis complete.`);

  // Combine batch messages and synthesized briefing + threads
  const finalResult = {
    provider: provider,
    generatedAt: new Date().toISOString(),
    briefing: synthesisResult.briefing,
    messages: mergedResults.messages,
    threads: synthesisResult.threads
  };

  // Run a final validation check of the entire structure
  try {
    AnalysisResultSchema.parse(finalResult);
  } catch (err) {
    console.error(`[Final validation failed for ${provider}]:`, err.message);
    throw err;
  }

  // Soft check: evidence grounding
  validateEvidenceGrounding(finalResult, messages);

  return finalResult;
}

function validateEvidenceGrounding(result, sourceMessages) {
  const sourceById = new Map(sourceMessages.map((message, index) => {
    const id = String(message.id ?? index + 1);
    return [id, normalizeForMatch(sourceText(message))];
  }));
  const issues = [];

  const checkEvidence = (label, sourceMessageIds, evidence) => {
    const ids = (sourceMessageIds || []).map(String);
    if (!ids.length) {
      issues.push(`${label}: missing sourceMessageIds`);
      return;
    }

    const unknownIds = ids.filter((id) => !sourceById.has(id));
    if (unknownIds.length) {
      issues.push(`${label}: unknown sourceMessageIds ${unknownIds.join(", ")}`);
      return;
    }

    const snippets = (evidence || []).map(String).map((item) => item.trim()).filter(Boolean);
    if (!snippets.length) {
      issues.push(`${label}: empty evidence`);
      return;
    }

    for (const snippet of snippets) {
      const normalizedSnippet = normalizeForMatch(stripQuoteWrapper(snippet));
      if (!normalizedSnippet) {
        issues.push(`${label}: blank evidence snippet`);
        continue;
      }

      // Primary: exact substring match
      const exactMatch = ids.some((id) => sourceById.get(id).includes(normalizedSnippet));
      if (exactMatch) continue;

      // Fallback: significant word overlap (≥60% of words from the snippet found in the source)
      const snippetWords = normalizedSnippet.split(/\s+/).filter((w) => w.length > 3);
      if (snippetWords.length > 0) {
        const wordMatch = ids.some((id) => {
          const src = sourceById.get(id);
          const matchedWords = snippetWords.filter((w) => src.includes(w));
          return matchedWords.length / snippetWords.length >= 0.6;
        });
        if (wordMatch) continue;
      }

      issues.push(`${label}: evidence not found in cited sources: "${snippet.slice(0, 90)}"`);
    }
  };

  const checkClaim = (label, item) => {
    checkEvidence(label, item?.sourceMessageIds, item?.evidence);
  };

  const checkFlags = (label, flags = []) => {
    flags.forEach((flag, index) => checkEvidence(`${label}.flags[${index}] ${flag.label || flag.id}`, flag.sourceMessageIds, flag.evidence));
  };

  (result.briefing.executiveSummary || []).forEach((item, index) => checkClaim(`briefing.executiveSummary[${index}]`, item));
  ["decisions", "risks", "delegations", "conflicts"].forEach((section) => {
    (result.briefing[section] || []).forEach((item, index) => {
      const itemLabel = `briefing.${section}[${index}] ${item.id || item.title}`;
      checkEvidence(itemLabel, item.sourceMessageIds, item.evidence.flatMap((claim) => claim.evidence));
      item.evidence.forEach((claimItem, claimIndex) => checkClaim(`${itemLabel}.evidence[${claimIndex}]`, claimItem));
      checkFlags(itemLabel, item.flags || []);
    });
  });

  result.messages.forEach((message) => {
    const label = `message ${message.id}`;
    message.evidence.forEach((claimItem, index) => checkClaim(`${label}.evidence[${index}]`, claimItem));
    checkFlags(label, message.flags);
  });

  result.threads.forEach((thread) => {
    checkEvidence(`thread ${thread.id}`, thread.sourceMessageIds, thread.evidence);
  });

  // Evidence grounding is a soft/advisory check — warn but never discard a structurally valid result
  if (issues.length) {
    console.warn(`[Evidence grounding warnings (${issues.length})]: ${issues.slice(0, 5).join("; ")}${issues.length > 5 ? `; +${issues.length - 5} more` : ""}`);
  }
}

function sourceText(message) {
  return [
    message.subject,
    message.body,
    message.text,
    message.from,
    message.to,
    message.channel,
    message.channel_name || message.channelName,
    message.timestamp
  ].filter(Boolean).join(" ");
}

function normalizeForMatch(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[“”]/g, "\"")
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripQuoteWrapper(value) {
  return String(value || "")
    .trim()
    .replace(/^["']+|["']+$/g, "");
}

async function callOpenAI(systemContent, userContent, jsonSchema) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is missing");

  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";

  // Use json_object mode when no schema is provided (batch analysis) to avoid
  // the schema-overhead token cost of strict structured output mode.
  // Use json_schema strict mode only for synthesis where the schema is simpler.
  const responseFormat = jsonSchema
    ? { type: "json_schema", json_schema: { name: "chief_of_staff_analysis", strict: true, schema: jsonSchema } }
    : { type: "json_object" };

  return retryWithBackoff(async () => {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: "system", content: systemContent },
          { role: "user", content: userContent }
        ],
        response_format: responseFormat,
        max_tokens: 16000,
        temperature: 0.1
      })
    });

    const data = await response.json();
    if (!response.ok) {
      const err = new Error(data.error?.message || `OpenAI API error (HTTP ${response.status})`);
      err.status = response.status;
      throw err;
    }

    return data.choices?.[0]?.message?.content || "";
  }, {
    shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500
  });
}

function batchAnalysisJsonSchema() {
  const stringOrNull = { anyOf: [{ type: "string" }, { type: "null" }] };
  const flag = {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind", "label", "severity", "sourceMessageIds", "evidence"],
    properties: {
      id: { type: "string" },
      kind: { enum: ["security", "deadline", "revenue", "operational", "people", "contradiction", "decision", "schedule", "superseded"] },
      label: { type: "string" },
      severity: { enum: ["low", "medium", "high", "critical"] },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };
  const evidenceBackedClaim = {
    type: "object",
    additionalProperties: false,
    required: ["claim", "type", "sourceMessageIds", "evidence"],
    properties: {
      claim: { type: "string" },
      type: { enum: ["fact", "inference", "recommendation"] },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };
  const suggestedOption = {
    type: "object",
    additionalProperties: false,
    required: ["label", "draft"],
    properties: {
      label: { type: "string" },
      draft: { type: "string" }
    }
  };
  const analyzedMessage = {
    type: "object",
    additionalProperties: false,
    required: ["id", "category", "summary", "reason", "draftedResponse", "suggestedOwner", "urgency", "flags", "relatedMessageIds", "evidence", "suggestedOptions"],
    properties: {
      id: { type: "string" },
      category: { enum: ["ignore", "delegate", "decide"] },
      summary: { type: "string" },
      reason: { type: "string" },
      draftedResponse: { type: "string" },
      suggestedOwner: stringOrNull,
      urgency: { enum: ["low", "medium", "high", "critical"] },
      flags: { type: "array", items: flag },
      relatedMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: evidenceBackedClaim },
      suggestedOptions: { type: "array", items: suggestedOption }
    }
  };
  const threadSummary = {
    type: "object",
    additionalProperties: false,
    required: ["id", "topic", "messageIds", "currentState", "supersededMessageIds", "sourceMessageIds", "evidence"],
    properties: {
      id: { type: "string" },
      topic: { type: "string" },
      messageIds: { type: "array", items: { type: "string" } },
      currentState: { type: "string" },
      supersededMessageIds: { type: "array", items: { type: "string" } },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };

  return {
    type: "object",
    additionalProperties: false,
    required: ["messages", "threads"],
    properties: {
      messages: { type: "array", items: analyzedMessage },
      threads: { type: "array", items: threadSummary }
    }
  };
}

function briefingSynthesisJsonSchema() {
  const stringOrNull = { anyOf: [{ type: "string" }, { type: "null" }] };
  const flag = {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind", "label", "severity", "sourceMessageIds", "evidence"],
    properties: {
      id: { type: "string" },
      kind: { enum: ["security", "deadline", "revenue", "operational", "people", "contradiction", "decision", "schedule", "superseded"] },
      label: { type: "string" },
      severity: { enum: ["low", "medium", "high", "critical"] },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };
  const evidenceBackedClaim = {
    type: "object",
    additionalProperties: false,
    required: ["claim", "type", "sourceMessageIds", "evidence"],
    properties: {
      claim: { type: "string" },
      type: { enum: ["fact", "inference", "recommendation"] },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };
  const briefItem = {
    type: "object",
    additionalProperties: false,
    required: ["id", "messageId", "title", "summary", "urgency", "sourceMessageIds", "evidence", "action", "owner", "flags"],
    properties: {
      id: { type: "string" },
      messageId: stringOrNull,
      title: { type: "string" },
      summary: { type: "string" },
      urgency: { enum: ["low", "medium", "high", "critical"] },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: evidenceBackedClaim },
      action: { type: "string" },
      owner: stringOrNull,
      flags: { type: "array", items: flag }
    }
  };
  const threadSummary = {
    type: "object",
    additionalProperties: false,
    required: ["id", "topic", "messageIds", "currentState", "supersededMessageIds", "sourceMessageIds", "evidence"],
    properties: {
      id: { type: "string" },
      topic: { type: "string" },
      messageIds: { type: "array", items: { type: "string" } },
      currentState: { type: "string" },
      supersededMessageIds: { type: "array", items: { type: "string" } },
      sourceMessageIds: { type: "array", items: { type: "string" } },
      evidence: { type: "array", items: { type: "string" } }
    }
  };

  return {
    type: "object",
    additionalProperties: false,
    required: ["briefing", "threads"],
    properties: {
      briefing: {
        type: "object",
        additionalProperties: false,
        required: ["headline", "summaryParagraph", "executiveSummary", "decisions", "risks", "delegations", "conflicts", "suggestedFocusOrder"],
        properties: {
          headline: { type: "string" },
          summaryParagraph: { type: "string" },
          executiveSummary: { type: "array", items: evidenceBackedClaim },
          decisions: { type: "array", items: briefItem },
          risks: { type: "array", items: briefItem },
          delegations: { type: "array", items: briefItem },
          conflicts: { type: "array", items: briefItem },
          suggestedFocusOrder: { type: "array", items: { type: "string" } }
        }
      },
      threads: { type: "array", items: threadSummary }
    }
  };
}

async function analyzeWithOpenAIOuter(messages) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return withFallbackNotice(analyzeMessages(messages), "OPENAI_API_KEY is missing; used mock provider.");

  return await runBatchedAnalysis(
    messages,
    "openai",
    async (batch, errorFeedback, allMessages) => {
      const systemContent = buildMessageAnalysisSystemPrompt(errorFeedback);
      const userContent = buildMessageAnalysisUserPrompt(batch, allMessages);
      return await callOpenAI(systemContent, userContent, null);
    },
    async (input, errorFeedback) => {
      const systemContent = buildBriefingSynthesisSystemPrompt(errorFeedback);
      const userContent = buildBriefingSynthesisUserPrompt(input);
      return await callOpenAI(systemContent, userContent, briefingSynthesisJsonSchema());
    }
  );
}

async function callAnthropic(systemContent, userContent) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is missing");

  const model = process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest";

  return retryWithBackoff(async () => {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: model,
        max_tokens: 8192,
        temperature: 0.1,
        system: systemContent,
        messages: [
          { role: "user", content: userContent }
        ]
      })
    });

    const data = await response.json();
    if (!response.ok) {
      const err = new Error(data.error?.message || `Anthropic API error (HTTP ${response.status})`);
      err.status = response.status;
      throw err;
    }

    return data.content?.map((part) => part.text || "").join("\n") || "";
  }, {
    shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500
  });
}

async function analyzeWithAnthropicOuter(messages) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return withFallbackNotice(analyzeMessages(messages), "ANTHROPIC_API_KEY is missing; used mock provider.");

  return await runBatchedAnalysis(
    messages,
    "anthropic",
    async (batch, errorFeedback, allMessages) => {
      const systemContent = buildMessageAnalysisSystemPrompt(errorFeedback);
      const userContent = buildMessageAnalysisUserPrompt(batch, allMessages);
      return await callAnthropic(systemContent, userContent);
    },
    async (input, errorFeedback) => {
      const systemContent = buildBriefingSynthesisSystemPrompt(errorFeedback);
      const userContent = buildBriefingSynthesisUserPrompt(input);
      return await callAnthropic(systemContent, userContent);
    }
  );
}

async function callOllama(systemContent, userContent) {
  const baseUrl = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
  const model = process.env.OLLAMA_MODEL || "llama3.1";

  return retryWithBackoff(async () => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: model,
        stream: false,
        format: "json",
        messages: [
          { role: "system", content: systemContent },
          { role: "user", content: userContent }
        ]
      })
    });

    const data = await response.json();
    if (!response.ok) {
      const err = new Error(data.error?.message || `Ollama API error (HTTP ${response.status})`);
      err.status = response.status;
      throw err;
    }

    return data.message?.content || "";
  }, {
    shouldRetry: (err) => !err.status || err.status === 429 || err.status >= 500
  });
}

async function analyzeWithOllamaOuter(messages) {
  return await runBatchedAnalysis(
    messages,
    "ollama",
    async (batch, errorFeedback, allMessages) => {
      const systemContent = buildMessageAnalysisSystemPrompt(errorFeedback);
      const userContent = buildMessageAnalysisUserPrompt(batch, allMessages);
      return await callOllama(systemContent, userContent);
    },
    async (input, errorFeedback) => {
      const systemContent = buildBriefingSynthesisSystemPrompt(errorFeedback);
      const userContent = buildBriefingSynthesisUserPrompt(input);
      return await callOllama(systemContent, userContent);
    }
  );
}

function withFallbackNotice(analysis, notice) {
  return {
    ...analysis,
    provider: "mock",
    notice
  };
}

module.exports = {
  createLLMClient
};

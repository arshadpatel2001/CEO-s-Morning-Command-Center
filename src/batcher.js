/**
 * batcher.js — Provider-agnostic message batching utilities.
 *
 * Splits large message arrays into manageable chunks for parallel LLM processing,
 * runs batches concurrently with a configurable semaphore, and merges results.
 * No external dependencies — uses plain async/await.
 */

/**
 * Splits messages into chunks of at most `batchSize`.
 * @param {Array} messages
 * @param {number} batchSize
 * @returns {Array[]}
 */
function chunkMessages(messages, batchSize) {
  const chunks = [];
  for (let i = 0; i < messages.length; i += batchSize) {
    chunks.push(messages.slice(i, i + batchSize));
  }
  return chunks;
}

/**
 * Runs an async function over each batch with at most `concurrencyLimit` running
 * simultaneously. Results are returned in the same order as the input batches.
 * Equivalent to p-limit but without the npm dependency.
 *
 * @param {Array[]} batches
 * @param {(batch: Array, index: number, total: number) => Promise} asyncFn
 * @param {number} concurrencyLimit
 * @returns {Promise<Array>}
 */
async function runConcurrentBatches(batches, asyncFn, concurrencyLimit) {
  const results = new Array(batches.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < batches.length) {
      const index = nextIndex++;
      results[index] = await asyncFn(batches[index], index, batches.length);
    }
  }

  // Spawn up to concurrencyLimit workers; each picks the next available batch
  const workers = [];
  for (let i = 0; i < Math.min(concurrencyLimit, batches.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  return results;
}

/**
 * Merges per-batch results into a single flat messages array.
 * - Later batches override earlier ones if the same message ID appears twice.
 * - Thread records with the same id are merged (messageIds union'd).
 *
 * @param {Array<{ messages: Array, threads: Array }>} batchResults
 * @returns {{ messages: Array, threads: Array }}
 */
function mergeBatchResults(batchResults) {
  const messageMap = new Map();
  const threadMap = new Map();

  for (const result of batchResults) {
    for (const msg of (result.messages || [])) {
      messageMap.set(String(msg.id), msg);
    }
    for (const thread of (result.threads || [])) {
      if (!threadMap.has(thread.id)) {
        threadMap.set(thread.id, { ...thread });
      } else {
        // Merge thread message IDs from different batches
        const existing = threadMap.get(thread.id);
        existing.messageIds = [...new Set([...existing.messageIds, ...thread.messageIds])];
        existing.sourceMessageIds = [...new Set([...existing.sourceMessageIds, ...thread.sourceMessageIds])];
        existing.evidence = [...new Set([...existing.evidence, ...thread.evidence])];
        // Prefer the most informative currentState
        if (thread.currentState && thread.currentState.length > (existing.currentState || "").length) {
          existing.currentState = thread.currentState;
        }
      }
    }
  }

  return {
    messages: [...messageMap.values()],
    threads: [...threadMap.values()]
  };
}

/**
 * Builds a compact synthesis input from analyzed messages.
 * Strips raw body/text fields (already processed) to keep the payload small
 * for the briefing synthesis call. At scale (1000 msgs) this saves ~95% of tokens.
 *
 * @param {Array} analyzedMessages
 * @param {Array} localThreads - threads detected across batches
 * @returns {{ messages: Array, threads: Array }}
 */
function buildSynthesisInput(analyzedMessages, localThreads = []) {
  const compactMessages = analyzedMessages.map((msg) => ({
    id: msg.id,
    category: msg.category,
    summary: msg.summary,
    reason: msg.reason,
    urgency: msg.urgency,
    suggestedOwner: msg.suggestedOwner || null,
    flags: msg.flags,
    relatedMessageIds: msg.relatedMessageIds,
    evidence: msg.evidence,
    channel: msg.channel || null,
    channelName: msg.channelName || null,
    from: msg.from || null,
    subject: msg.subject || null,
    timestamp: msg.timestamp || null
    // body and text intentionally omitted — raw content already analysed in initial classification
  }));

  return { messages: compactMessages, threads: localThreads };
}

module.exports = {
  chunkMessages,
  runConcurrentBatches,
  mergeBatchResults,
  buildSynthesisInput
};

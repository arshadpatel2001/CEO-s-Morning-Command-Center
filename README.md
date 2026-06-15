# Morning Command Centre Dashboard

A polished executive dashboard that turns a CEO's morning communications (emails, Slack, WhatsApp) into a fast operating view — readable in under 2 minutes.

The core promise: **Ignore | Delegate | Decide.** No review queue, no fourth bucket.

---

## Quick Start

**Requires Node.js 18 or later.**

> **Before you start:** Place your message feed at `input/messages.json` — a JSON array of message objects with the following shape:
>
> ```json
> [
>   {
>     "id": "1",
>     "channel": "email",
>     "from": "Alice <alice@example.com>",
>     "subject": "Q3 budget sign-off needed",
>     "body": "Hi, we need a decision on the Q3 budget by Friday...",
>     "timestamp": "2024-09-10T08:15:00Z"
>   }
> ]
> ```
>
> Supported `channel` values: `email`, `slack`, `whatsapp`. All fields except `id` and `body` are optional.
>
> Once the file is in place, pre-generate the analysis cache:
>
> ```bash
> npm run pregenerate
> ```
>
> This writes `input/analysis_cache.json` so the dashboard loads instantly. Without this step, the first load will trigger live LLM analysis which can take 60–90 seconds on a real provider (mock mode is immediate either way).

```bash
npm install
npm run pregenerate   # populate the cache from input/messages.json
npm start
```

Open **http://127.0.0.1:4173** in your browser.

Default mode runs without any API keys. The mock provider uses a pre-built rule engine so the demo works instantly.

To change the port: `PORT=4175 npm start`

To test a different communications feed, replace `input/messages.json` with another JSON array using the same message shape, then restart the server or click Refresh in the UI.

Run the browser smoke test with:

```bash
npm run test:e2e          # headless
npm run test:e2e:headed   # opens a visible browser window
```

---

## Pre-generating the Analysis Cache

For a real LLM provider (OpenAI, Anthropic, Ollama), the first dashboard load triggers live LLM analysis which takes ~60–90 seconds. To eliminate that wait entirely, pre-generate the cache before the CEO opens the dashboard:

```bash
# With your provider and key set in .env
npm run pregenerate
```

This runs the full batched analysis pipeline against `input/messages.json` and writes the result to `input/analysis_cache.json`. When the server starts and finds a warm cache matching the current message feed and provider, **the UI loads instantaneously** — no buffering, no spinner, no wait.

### Force a fresh analysis

To bypass the cache and re-run live analysis (e.g. after updating messages), either:
- Delete `input/analysis_cache.json` and run `npm run pregenerate` again, or
- Hit the **Refresh** button in the UI (triggers `?force=true` on the API)

### Production: schedule with cron

In a production environment this script is assumed to be triggered by a **scheduled cron job** — not run manually. A typical setup would run it once each morning just before the CEO's work day starts, ensuring the dashboard is always warm and ready by the time it's opened:

```cron
# Run pre-generation every weekday at 7:00 AM
0 7 * * 1-5 cd /path/to/app && npm run pregenerate >> /var/log/pregenerate.log 2>&1
```

The cron job pulls the latest message feed, runs the analysis, and writes the cache. The server never needs restarting — the next incoming request simply reads from the freshly written file.

---

## Switch LLM Providers

Set the provider via environment variable:

```bash
LLM_PROVIDER=mock npm start          # default, no keys needed
LLM_PROVIDER=openai OPENAI_API_KEY=sk-... npm start
LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=sk-... npm start
LLM_PROVIDER=ollama npm start        # needs Ollama running locally
```

Copy `.env.example` to `.env` and fill in the values you need. Everything defaults to mock if keys are missing.

---

## Environment Variables

All variables are optional. The server runs without a `.env` file in mock mode.

### Core

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_PROVIDER` | `mock` | Which LLM backend to use: `mock`, `openai`, `anthropic`, or `ollama`. |
| `PORT` | `4173` | HTTP port the server listens on. |
| `HOST` | `127.0.0.1` | Bind address. Set to `0.0.0.0` to expose on the local network. |

### OpenAI

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENAI_API_KEY` | — | Required when `LLM_PROVIDER=openai`. |
| `OPENAI_MODEL` | `gpt-4o-mini` | Model name. Swap for `gpt-4o` for higher quality at higher cost. |

### Anthropic

| Variable | Default | Description |
|----------|---------|-------------|
| `ANTHROPIC_API_KEY` | — | Required when `LLM_PROVIDER=anthropic`. |
| `ANTHROPIC_MODEL` | `claude-3-5-haiku-latest` | Model name. Swap for `claude-sonnet-4-6` for higher quality. |

### Ollama (local)

| Variable | Default | Description |
|----------|---------|-------------|
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Base URL of your running Ollama instance. |
| `OLLAMA_MODEL` | `llama3.1` | Model to pull and use. Must already be pulled locally (`ollama pull llama3.1`). |

### Batching (non-mock providers only)

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_BATCH_SIZE` | `20` | Messages per LLM batch. The demo dataset is ~20 messages, so the default keeps everything in one batch and avoids cross-batch context loss. Reduce if you hit token limits. |
| `LLM_CONCURRENCY` | `2` | Concurrent batch calls. Keep at 2 on standard OpenAI Tier 1 keys (200k TPM). Each batch uses ~50–70k tokens; more than 2–3 concurrent batches will saturate the TPM limit on larger feeds and cause retries. Increase only on higher-tier keys. |

### SMTP (delegation email sending)

Without SMTP configured, clicking **Send** opens a pre-filled `mailto:` draft in your default email client. To send directly from the dashboard, set all five variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_HOST` | — | SMTP server hostname, e.g. `smtp.gmail.com`. |
| `SMTP_PORT` | `587` | SMTP port. `587` for STARTTLS (recommended), `465` for SSL. |
| `SMTP_USER` | — | SMTP login username (usually your full email address). |
| `SMTP_PASS` | — | SMTP password or app password (see below). |
| `SMTP_FROM` | value of `SMTP_USER` | From address on outgoing emails. Defaults to `SMTP_USER` if not set. |

**Gmail users:** Google blocks plain passwords for SMTP. You need an App Password:
1. Enable 2-Step Verification on your Google account.
2. Go to **Google Account → Security → App Passwords**.
3. Create a new app password for "Mail" and copy the 16-character code.
4. Set `SMTP_PASS` to that code (spaces are optional and ignored).

Outlook/Office 365: use `smtp.office365.com`, port `587`, and your normal Microsoft 365 credentials (or an app password if your admin requires MFA).

---

---

## What It Does

Opens directly into the CEO dashboard. No login, no setup screen.

**Morning Brief** — one page, under 2 minutes:
- Decisions needing personal CEO sign-off
- Active risks and flags
- Schedule conflicts
- Delegated items (grouped by owner)
- Informational noise (FYI-only feed)
- Suggested focus order for the next 30 minutes

![Morning Brief](images/Briefing.png)

**Decision Queue** — each card shows:
- Why the CEO is specifically needed
- Business impact
- Suggested options (A/B where applicable)
- Editable draft response
- Source evidence (fact / inference / recommendation)

![Decision Queue](images/Decisions.png)

**Delegation Board** — grouped by owner lane (COO, CTO, Head of People, etc.):
- Generated delegation email drafts
- Send via SMTP or mailto fallback
- Drag items between lanes

![Delegation Board](images/Delegation.png)

**Triage Board** — three-column drag-and-drop: Ignore / Delegate / Decide

![Triage Board](images/Triage.png)

**Message Drawer** — opens from any item, shows original message, flags, evidence, and quick category actions

---

## Drag-and-Drop

Three surfaces across the dashboard support drag-and-drop, each with a different purpose. All changes are persisted to `localStorage` and survive page reloads.

### Triage Board — re-categorise a message

The Triage Board has three columns: **Ignore**, **Delegate**, and **Decide**.

- Drag any card from one column and drop it onto a different column to override the AI-assigned category.
- The card moves immediately and the rest of the dashboard updates: Decision Queue and Delegation Board reflect the change automatically.
- A toast confirms the new assignment.

### Delegation Board — reassign the owner

The Delegation Board groups delegated items into owner lanes (COO, CTO, Head of People, etc.) plus an **Others** catch-all.

- Drag a delegation card from one lane and drop it onto a different owner lane to reassign it.
- The delegation email draft updates to address the new owner.
- Dragging a card from a non-delegate column (Ignore / Decide) and dropping it onto an owner lane also re-categorises it as **Delegate** and assigns the owner in one step.

### Decision Queue — re-order priority

The Decision Queue lists items that need the CEO's personal sign-off. The initial order is AI-suggested by urgency.

- Drag a decision card and drop it **onto another card** to insert it directly before that card — promoting or demoting items to reflect your actual priority.
- Drop a card onto the **empty list area** (below all cards) to append it to the end of the queue.
- The reordered sequence is saved and restored on reload, independent of the AI's original suggestion.

---

## Triage Logic

Every message is classified into exactly one of three buckets:

| Bucket | When | Example |
|--------|------|---------|
| **Decide** | CEO must personally choose or sign off | Checkout rollback vs hotfix, deal terms, investor meeting slot |
| **Delegate** | Another named owner can handle it | Phishing → Security/IT, candidates → Head of People |
| **Ignore** | No CEO action evidenced in the source messages | Newsletters, resolved threads, personal messages |

**No review queue.** Ambiguous items are still forced into one of the three. If the system is uncertain, it narrows the wording to only what's evidenced, or delegates clarification to the right person.

The classifier runs in two layers:
1. **Deterministic rules** (code-based): phishing URL detection, deadline phrases, money/ARR extraction, superseding phrases ("ignore my earlier message"), decision requests ("do we accept or push back?"), schedule conflict detection.
2. **Thread context**: messages in the same thread are grouped, superseded messages are downgraded to Ignore, contradictions are flagged (e.g. "no blockers" → "live checkout failures").

---

## Hallucination & Trust Strategy

> No source, no claim.

Every CEO-facing statement must be grounded in the original messages. The trust pipeline:

```
Raw messages
→ normalization
→ deterministic extraction (code-based)
→ mock/LLM analysis
→ Zod schema validation
→ evidence validation
→ contradiction / supersession checks
→ safe final output
→ UI
```

**Evidence-backed outputs**: Every briefing item, flag, triage reason, and draft response carries `sourceMessageIds` and `evidence` snippets. Claims are explicitly typed as `fact`, `inference`, or `recommendation`.

**Conservative drafting**: Draft responses never invent dates, numbers, commitments, or decisions not supported by source messages.

**No autonomous sending**: The system drafts responses but never sends them. Every draft is editable and copy-pasteable. Email sending requires explicit CEO confirmation.

**Fallback on LLM failure**: If Zod validation fails after one retry, or if API keys are missing, the server falls back to the deterministic mock analyzer. The app never shows malformed or unverified output.

**Retry logic**: API failures (429 rate limits, 5xx errors) are retried with exponential backoff and jitter. Fast failure on client errors (4xx).

---

## Architecture

```text
server.js                 Plain Node.js HTTP server — no framework
src/
  analysis.js             Core triage pipeline: normalization, thread grouping,
                          flag detection, briefing builder
  llmClients.js           Provider abstraction (mock/openai/anthropic/ollama)
                          + Zod validation + retry engine
  batcher.js              Batching utilities: chunking, concurrent runner,
                          batch result merging, compact synthesis input builder
  pregenerate.js          Offline cache pre-generation script (run via cron in prod)
  trust/
    ruleFlags.js          Deterministic extractors: phishing, deadlines, money,
                          superseding phrases, decision requests, schedule conflicts
prompts/
  analysisPrompt.js       All LLM prompts: message analysis, briefing synthesis,
                          and retry prompt builders
public/
  index.html              Single-page shell
  app.js                  UI renderer + event coordinator
  js/
    config.js             UI constants
    state.js              Browser state and localStorage-backed defaults
    selectors.js          Shared selectors, stats, formatting helpers
  styles.css              Executive design system
input/
  messages.json           CEO morning message feed
  analysis_cache.json     Pre-generated analysis cache (written by pregenerate.js)
.env.example              Environment variable reference
```

**LLM provider abstraction**: All providers implement the same interface — `{ analyzeMessages(messages) }`. Switch by changing one env variable.

**Frontend**: Vanilla JS, no build step, no bundler. `npm start` runs the server and serves the static files. Nothing to compile. The frontend is split into small ordered scripts so the demo remains easy to inspect without a build system.

**Persistence**: All user overrides (category changes, draft edits, pin state, decision order) are stored in `localStorage` and survive page reloads. Refreshing analysis fetches a fresh run without wiping user choices.

---

## Assumptions

- The message feed (`input/messages.json`) represents a single morning's communications.
- Message IDs are unique strings.
- "CEO" is the only person using the dashboard. Multi-user state is not handled.
- Because the dashboard is designed for CEO use, cost profile is not considered a primary constraint. If cost becomes an issue, alternate options may be considered.
- The assumed daily volume is around 20 communications, so RAG or Graph-RAG is unnecessary; communications are used directly as the analysis context. If volume becomes much larger and hallucination risk becomes an issue, implementing Graph-RAG would be the next ideal step.
- Thread grouping uses keyword matching, not actual email/Slack thread IDs. This works well for the demo dataset.
- The mock provider knows the demo dataset deeply. Switching to a real LLM on a different dataset may need prompt tuning.
- **Cache pre-generation is handled by a cron job in production.** The `npm run pregenerate` script is assumed to run automatically each morning (e.g. 7:00 AM weekdays) so the analysis cache is always warm before the CEO opens the dashboard. Once warm, the UI loads instantaneously with no buffering.

---

## Limitations

- **No live integrations**: Messages are loaded from `input/messages.json`. Gmail, Slack, and WhatsApp OAuth are not wired up.
- **Keyword-based thread grouping**: Works for the demo data. A production system would use native thread/conversation IDs. Without reliable thread IDs and cross-message entity relationships, graph-based contextual analysis was not implemented (see Future Improvements).
- **LLM output not human-verified**: Real LLM providers go through Zod validation and evidence checks, but can still produce subtly wrong summaries. The trust layer reduces but does not eliminate hallucination risk.
- **No multi-tenancy**: All state is per-browser. No server-side user sessions.
- **SMTP email sending**: Works when configured, but relies on the CEO's server credentials — not a full email integration.

---

## Future Improvements

- **Live channel integrations**: Gmail API, Slack API, WhatsApp Business API.
- **Persistent server-side state**: Database-backed message overrides and decision history.
- **LLM-powered thread grouping**: Use embeddings or conversation IDs instead of keyword matching.
- **Notification push**: Alert CEO to new critical messages via push notification or SMS.
- **Multi-CEO / team mode**: Separate views per executive, with shared delegation board.
- **Analytics**: Track which messages the CEO actually decided on vs delegated, to tune the classifier over time.
- **Custom triage rules**: Let the CEO add company-specific keywords or sender rules via the UI.
- **Communication graph (NER + graph-based context)**: The current pipeline processes messages largely in isolation, with thread grouping done by keyword matching rather than true relational context. Given reliable thread IDs and cross-message relationships, Named Entity Recognition (NER) could extract the people, organisations, projects, and dates referenced across all communications, and a communication graph could be built from these entities — linking senders, recipients, topics, and decision chains. This graph would give the classifier richer context: knowing that "Sarah" in message 1 and "Sarah Chen" in message 18 are the same person from Meridian Ventures, or that the "Northwind deal" referenced in five separate messages forms a single negotiation thread. The result would be more accurate triage, better-resolved thread groupings, and a more coherent briefing. This was not implemented due to the absence of reliable message and thread IDs in the current demo dataset; it is the natural next architectural step at higher communication volumes or with a production message source.

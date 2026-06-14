require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { createLLMClient } = require("./llmClients");

const ROOT = path.join(__dirname, "..");
const MESSAGES_PATH = path.join(ROOT, "input", "messages.json");
const CACHE_PATH = path.join(ROOT, "input", "analysis_cache.json");

const DEFAULT_FALLBACK_MESSAGES = [
  {
    "id": 1,
    "channel": "email",
    "from": "Sarah Chen <sarah.chen@meridianventures.com>",
    "to": "ceo@company.com",
    "subject": "Follow-up: Series B timeline",
    "timestamp": "2026-03-18T08:12:00Z",
    "body": "Hi,\n\nGreat catching up last week. As discussed, we'd like to move forward with the due diligence process. Can we lock in a meeting this Thursday at 2pm to go through the financials? I'll have our analysts on the call as well.\n\nWould also appreciate the updated revenue projections by Wednesday if possible.\n\nBest,\nSarah"
  },
  {
    "id": 4,
    "channel": "email",
    "from": "noreply@seczure-verify.com",
    "to": "ceo@company.com",
    "subject": "URGENT: Unusual login detected on your account",
    "timestamp": "2026-03-18T09:01:00Z",
    "body": "We detected an unusual sign-in to your account from an unrecognized device in Lagos, Nigeria. If this wasn't you, please verify your identity immediately by clicking the link below to secure your account.\n\nVerify Now: https://seczure-verify.com/auth/reset?token=8f3k2j\n\nSecurity Team"
  },
  {
    "id": 12,
    "channel": "slack",
    "from": "priya.sharma",
    "channel_name": "#sales",
    "timestamp": "2026-03-18T10:45:00Z",
    "body": "closed Northwind deal!! 120k ARR, 2 year contract. they want onboarding to start april 1st. @tom.bradley can eng support the integration timeline?"
  },
  {
    "id": 13,
    "channel": "whatsapp",
    "from": "Alex (Head of People)",
    "timestamp": "2026-03-18T11:00:00Z",
    "body": "hey completely separately I need your sign-off on the new benefits package by end of day Friday because the provider needs confirmation before the 21st or we lose the rate, anyway let know when you have 5 mins to chat about the hybrid thing"
  },
  {
    "id": 15,
    "channel": "email",
    "from": "Laura Singh <laura.s@company.com>",
    "to": "ceo@company.com",
    "subject": "RE: Thursday meeting",
    "timestamp": "2026-03-18T11:30:00Z",
    "body": "Hi,\n\nConfirming the leadership team sync is booked for Thursday at 2pm in the main boardroom."
  },
  {
    "id": 16,
    "channel": "slack",
    "from": "tom.bradley",
    "channel_name": "#engineering",
    "timestamp": "2026-03-18T11:45:00Z",
    "body": "update on the payment service dependency - it's worse than I thought. the issue affects live transactions, not just the migration. we're seeing intermittent failures on checkout for about 3% of users right now. need a decision on whether to roll back the partial migration or push through a hotfix. rolling back is safer but sets us back 2 weeks. hotfix is faster but risky. need an answer in the next hour."
  },
  {
    "id": 18,
    "channel": "whatsapp",
    "from": "Sarah Chen (Meridian Ventures)",
    "timestamp": "2026-03-18T12:15:00Z",
    "body": "Hi - just checking in on Thursday. I realise 2pm might clash with your internal meetings. Happy to do 10am instead if that's easier? Let me know. Also just to flag, our partners meeting is the following Monday so ideally we'd have the revenue projections before Thursday's call."
  },
  {
    "id": 19,
    "channel": "slack",
    "from": "priya.sharma",
    "channel_name": "#sales",
    "timestamp": "2026-03-18T12:30:00Z",
    "body": "bit of an issue with the Northwind deal I announced earlier. their legal team just came back and said they can't sign the 2-year term. they want 1 year with an option to renew. that drops the deal to 60k ARR. do we accept or push back? they're expecting an answer by end of day."
  },
  {
    "id": 20,
    "channel": "email",
    "from": "Laura Singh <laura.s@company.com>",
    "to": "ceo@company.com",
    "subject": "RE: Thursday meeting - room change",
    "timestamp": "2026-03-18T12:45:00Z",
    "body": "Hi,\n\nSmall update - the main boardroom is booked for a client visit on Thursday afternoon. I've moved the leadership sync to 3pm in the small meeting room instead. Updated calendar invite sent."
  }
];

function readMessages() {
  try {
    if (fs.existsSync(MESSAGES_PATH)) {
      return JSON.parse(fs.readFileSync(MESSAGES_PATH, "utf8"));
    }
  } catch (error) {
    console.error("Failed to read input/messages.json, using fallback default:", error.message);
  }
  return DEFAULT_FALLBACK_MESSAGES;
}

function getCacheKey(messages, provider) {
  const hash = crypto.createHash("md5");
  hash.update(JSON.stringify(messages));
  hash.update(provider);
  hash.update(process.env.OPENAI_MODEL || "");
  hash.update(process.env.ANTHROPIC_MODEL || "");
  hash.update(process.env.OLLAMA_MODEL || "");
  hash.update(process.env.OLLAMA_BASE_URL || "");
  return hash.digest("hex");
}

async function run() {
  console.log("[pregenerate] Reading morning message feed...");
  const messages = readMessages();
  const provider = process.env.LLM_PROVIDER || "mock";
  const cacheKey = getCacheKey(messages, provider);

  console.log(`[pregenerate] Using LLM provider '${provider}'`);
  const client = createLLMClient(provider);
  
  console.log("[pregenerate] Running analysis analysis via LLM...");
  const analysis = await client.analyzeMessages(messages);

  console.log("[pregenerate] Writing output to cache file...");
  const cacheData = {
    cacheKey,
    analysis
  };
  
  // Ensure input directory exists (should exist already)
  const dir = path.dirname(CACHE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(CACHE_PATH, JSON.stringify(cacheData, null, 2), "utf8");
  console.log(`[pregenerate] Done! Cache written to ${CACHE_PATH}`);
}

run().catch((err) => {
  console.error("[pregenerate] Error running pregeneration:", err.message);
  process.exit(1);
});

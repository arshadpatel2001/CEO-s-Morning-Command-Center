const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const crypto = require("crypto");
const os = require("os");
const { createLLMClient } = require("./src/llmClients");
const {
  buildDelegationEmailSystemPrompt,
  buildDelegationEmailUserPrompt
} = require("./prompts/delegationEmailPrompt");

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const MESSAGES_PATH = path.join(ROOT, "input", "messages.json");
const AUDIO_DIR = path.join(PUBLIC_DIR, "audio");

// Ensure audio cache dir exists
try { if (!fs.existsSync(AUDIO_DIR)) fs.mkdirSync(AUDIO_DIR, { recursive: true }); } catch {}

const AUDIO_VOICES = { female: "Samantha", male: "Daniel" };
const generatingFiles = new Set();

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".jsx": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
};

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

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(payload, null, 2));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 2_000_000) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

const CACHE_PATH = path.join(ROOT, "input", "analysis_cache.json");
const activeAnalyses = new Map();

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

function readCache(cacheKey) {
  try {
    if (fs.existsSync(CACHE_PATH)) {
      const cacheData = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
      if (cacheData.cacheKey === cacheKey) {
        return {
          ...cacheData.analysis,
          isCached: true
        };
      }
    }
  } catch (err) {
    console.error("[cache] Failed to read analysis cache:", err.message);
  }
  return null;
}

function writeCache(cacheKey, analysis) {
  try {
    const cacheData = {
      cacheKey,
      analysis
    };
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cacheData, null, 2), "utf8");
  } catch (err) {
    console.error("[cache] Failed to write analysis cache:", err.message);
  }
}

async function getAnalysis(messages, provider, forceRefresh = false) {
  const cacheKey = getCacheKey(messages, provider);

  if (!forceRefresh) {
    const cached = readCache(cacheKey);
    if (cached) {
      console.log(`[cache] Cache hit for provider '${provider}'`);
      return cached;
    }
  }

  if (activeAnalyses.has(cacheKey)) {
    console.log(`[cache] Waiting for active analysis for key ${cacheKey} to complete...`);
    const analysis = await activeAnalyses.get(cacheKey);
    return { ...analysis, isCached: true };
  }

  const promise = (async () => {
    try {
      console.log(`[cache] Cache miss or force reload. Running live LLM analysis using provider '${provider}'...`);
      const client = createLLMClient(provider);
      const analysis = await client.analyzeMessages(messages);
      writeCache(cacheKey, analysis);
      return analysis;
    } finally {
      activeAnalyses.delete(cacheKey);
    }
  })();

  activeAnalyses.set(cacheKey, promise);

  const analysis = await promise;
  return { ...analysis, isCached: false };
}

function warmCacheOnStartup() {
  setTimeout(async () => {
    try {
      console.log("[cache] Checking/warming analysis cache on startup...");
      const messages = readMessages();
      const provider = process.env.LLM_PROVIDER || "mock";
      const cacheKey = getCacheKey(messages, provider);

      const cached = readCache(cacheKey);
      if (cached) {
        console.log("[cache] Startup warm-up skipped: cache is already valid.");
        return;
      }

      console.log(`[cache] Startup warm-up: pre-generating analysis for provider '${provider}'...`);
      await getAnalysis(messages, provider, false);
      console.log("[cache] Startup warm-up successfully primed cache.");
    } catch (err) {
      console.error("[cache] Startup warm-up failed:", err.message);
    }
  }, 1000);
}

async function handleGenerateAudio(req, res) {
  // Only available on macOS (uses the built-in `say` command)
  if (process.platform !== "darwin") {
    return sendJson(res, 200, { url: null, reason: "platform-unsupported" });
  }

  const { text, gender = "female", cacheKey } = JSON.parse(await readRequestBody(req));
  if (!text) return sendJson(res, 400, { error: "text required" });

  const voice = AUDIO_VOICES[gender] || "Samantha";
  const hashInput = cacheKey ? `${cacheKey}::${voice}` : `${text}::${voice}`;
  const hash = crypto.createHash("md5").update(hashInput).digest("hex").slice(0, 14);
  const filename = `herald_${hash}.wav`;
  const outPath = path.join(AUDIO_DIR, filename);

  // Cache hit
  if (fs.existsSync(outPath)) return sendJson(res, 200, { url: `/audio/${filename}` });

  // Already generating this file — return null, client falls back to Web Speech API
  if (generatingFiles.has(filename)) return sendJson(res, 200, { url: null });

  generatingFiles.add(filename);
  const tmpTxt = path.join(os.tmpdir(), `herald_${hash}.txt`);
  fs.writeFileSync(tmpTxt, text, "utf8");

  return new Promise(resolve => {
    execFile("say", ["-v", voice, "-f", tmpTxt, "-o", outPath, "--file-format=WAVE", "--data-format=LEI16@22050"],
      { timeout: 30000 },
      err => {
        generatingFiles.delete(filename);
        try { fs.unlinkSync(tmpTxt); } catch {}
        if (err) {
          console.error("[audio]", err.message);
          resolve(sendJson(res, 200, { url: null }));
        } else {
          resolve(sendJson(res, 200, { url: `/audio/${filename}` }));
        }
      }
    );
  });
}

async function handleApi(req, res) {
  if (req.url === "/api/messages" && req.method === "GET") {
    return sendJson(res, 200, { messages: readMessages() });
  }

  if (req.url.startsWith("/api/analyze") && (req.method === "GET" || req.method === "POST")) {
    const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const forceRefresh = urlObj.searchParams.get("force") === "true";

    const body = req.method === "POST" ? await readRequestBody(req) : "";
    const parsed = body ? JSON.parse(body) : {};
    const messages = Array.isArray(parsed.messages) ? parsed.messages : readMessages();
    const provider = parsed.provider || process.env.LLM_PROVIDER || "mock";

    const analysis = await getAnalysis(messages, provider, forceRefresh);
    return sendJson(res, 200, analysis);
  }

  if (req.url === "/api/generate-delegation-email" && req.method === "POST") {
    const raw = await readRequestBody(req);
    const { message, ownerName, ownerEmail, ownerBackground, ceoName, company, responseTone } = JSON.parse(raw);
    const provider = process.env.LLM_PROVIDER || "mock";

    const systemPromptText = buildDelegationEmailSystemPrompt({
      ceoName,
      company,
      responseTone,
      urgency: message.urgency,
      ownerName,
      ownerBackground
    });
    const userContent = buildDelegationEmailUserPrompt({ message, ownerName });

    let emailBody = "";

    try {
      if (provider === "openai") {
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey) throw new Error("OPENAI_API_KEY not set");
        const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
        const r = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, messages: [{ role: "system", content: systemPromptText }, { role: "user", content: userContent }], temperature: 0.7 })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error?.message || `OpenAI API error (HTTP ${r.status})`);
        emailBody = d.choices?.[0]?.message?.content?.trim() || "";
      } else if (provider === "anthropic" || provider === "claude") {
        const apiKey = process.env.ANTHROPIC_API_KEY;
        if (!apiKey) throw new Error("ANTHROPIC_API_KEY not set");
        const model = process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
          body: JSON.stringify({ model, max_tokens: 600, temperature: 0.7, system: systemPromptText, messages: [{ role: "user", content: userContent }] })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error?.message || `Anthropic API error (HTTP ${r.status})`);
        emailBody = d.content?.map(p => p.text || "").join("\n").trim() || "";
      } else if (provider === "ollama") {
        const baseUrl = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
        const model = process.env.OLLAMA_MODEL || "llama3.1";
        const r = await fetch(`${baseUrl}/api/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, stream: false, messages: [{ role: "system", content: systemPromptText }, { role: "user", content: userContent }] })
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `Ollama API error (HTTP ${r.status})`);
        emailBody = d.message?.content?.trim() || "";
      } else {
        // mock provider — return a clear placeholder prompting the user to configure a real LLM
        emailBody = `Hi ${ownerName},\n\nI'm passing this over to you: ${message.summary}.\n\n${message.reason}\n\nPlease handle and let me know if you need anything from me.\n\nThanks,\n${ceoName || "CEO"}\n\n(Configure a real LLM provider in .env for AI-written emails.)`;
      }

      if (!emailBody.trim()) {
        throw new Error(`${provider} returned an empty email draft`);
      }
    } catch (llmErr) {
      console.error("[generate-delegation-email] LLM call failed:", llmErr.message);
      return sendJson(res, 500, { error: llmErr.message });
    }

    return sendJson(res, 200, { emailBody });
  }

  if (req.url === "/api/send-email" && req.method === "POST") {
    const raw = await readRequestBody(req);
    const { to, subject, body, fromName } = JSON.parse(raw);

    const smtpHost = process.env.SMTP_HOST;
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const smtpFrom = process.env.SMTP_FROM || smtpUser;
    const smtpPort = Number(process.env.SMTP_PORT || 587);

    if (!smtpHost || !smtpUser || !smtpPass) {
      // Signal to client to use mailto: fallback
      return sendJson(res, 200, { fallback: true });
    }

    const nodemailer = require("nodemailer");
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass }
    });

    await transporter.sendMail({
      from: `"${fromName || "CEO"}" <${smtpFrom}>`,
      to,
      subject,
      text: body
    });

    return sendJson(res, 200, { sent: true });
  }

  if (req.url === "/api/generate-audio" && req.method === "POST") {
    return handleGenerateAudio(req, res);
  }

  return sendJson(res, 404, { error: "Unknown API route." });
}

function serveStatic(req, res) {
  const requested = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(filePath);
    res.writeHead(200, {
      "content-type": CONTENT_TYPES[ext] || "application/octet-stream",
      "cache-control": "no-store"
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url.startsWith("/api/")) {
      await handleApi(req, res);
      return;
    }

    serveStatic(req, res);
  } catch (error) {
    console.error(error);
    sendJson(res, 500, {
      error: "The analysis could not be completed.",
      detail: error.message
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AI Chief of Staff running at http://${HOST}:${PORT}`);
  console.log(`LLM provider: ${process.env.LLM_PROVIDER || "mock"}`);
  warmCacheOnStartup();
});

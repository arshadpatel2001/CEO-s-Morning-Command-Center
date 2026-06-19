/* ── Theme engine ────────────────────────────────────────────────────────── */
const ACCENT_PRESETS = {
  iris:    { light: ["#6d4aff","#9a86ff","#4d7cff","#ede9ff","#5733e0","rgba(109,74,255,0.20)"],
             dark:  ["#8b6dff","#b6a4ff","#5b8cff","rgba(139,109,255,0.16)","#b6a4ff","rgba(139,109,255,0.50)"] },
  blue:    { light: ["#3361ff","#7d9bff","#22a8ff","#e7eeff","#2647d6","rgba(51,97,255,0.20)"],
             dark:  ["#5b8cff","#9db8ff","#39c0ff","rgba(91,140,255,0.16)","#9db8ff","rgba(91,140,255,0.50)"] },
  violet:  { light: ["#9333ea","#c084fc","#6d4aff","#f4e9ff","#7a26c9","rgba(147,51,234,0.20)"],
             dark:  ["#b070ff","#d4adff","#8b6dff","rgba(176,112,255,0.16)","#d4adff","rgba(176,112,255,0.50)"] },
  emerald: { light: ["#0f9d6b","#4fd6a0","#2f8fff","#e3fbf1","#0a7a52","rgba(15,157,107,0.20)"],
             dark:  ["#2fd9a0","#7af0c6","#5b8cff","rgba(47,217,160,0.16)","#7af0c6","rgba(47,217,160,0.50)"] },
};
const ACCENT_COLORS = { iris:"#6d4aff", blue:"#3361ff", violet:"#9333ea", emerald:"#0f9d6b" };
const ACCENT_NAMES  = { iris:"Iris", blue:"Blue", violet:"Violet", emerald:"Emerald" };

function applyTheme() {
  const mode = state.darkMode ? "dark" : "light";
  const key  = state.accentKey || "iris";
  const a = (ACCENT_PRESETS[key] || ACCENT_PRESETS.iris)[mode];
  const r = document.documentElement;
  r.style.setProperty("--accent",      a[0]);
  r.style.setProperty("--accent-2",    a[1]);
  r.style.setProperty("--accent-3",    a[2]);
  r.style.setProperty("--accent-soft", a[3]);
  r.style.setProperty("--accent-ink",  a[4]);
  r.style.setProperty("--glow",        a[5]);
  r.style.setProperty("--teal",        a[0]);
  r.style.setProperty("--teal-soft",   a[3]);
  r.style.setProperty("--teal-ink",    a[4]);
  r.style.setProperty("--scan",        a[5].replace(/[\d.]+\)$/, "0.05)"));
  document.body.classList.toggle("dark-mode", state.darkMode);
}

async function init() {
  applyTheme();
  bindGlobalKeys();
  ["click", "keydown", "touchstart"].forEach(e =>
    document.addEventListener(e, onFirstAudioInteraction)
  );
  await loadAnalysis();
}

async function loadAnalysis(options = {}) {
  const force = options && options.force === true;
  const localCache = localStorage.getItem("ceo_cached_analysis");
  let hasRenderedCache = false;

  if (!force && localCache) {
    try {
      state.analysis = JSON.parse(localCache);
      applyAnalysisState();
      render();
      prepareBriefingAudio();
      hasRenderedCache = true;
    } catch (e) {
      console.warn("Failed to parse local cached analysis:", e);
    }
  }

  // Show loading screen if we don't have a cache yet, or if we are forcing a live refresh
  if (!hasRenderedCache || force) {
    renderLoading();
  }

  try {
    const response = await fetch(force ? "/api/analyze?force=true" : "/api/analyze");
    if (!response.ok) throw new Error("Analysis request failed.");
    const newAnalysis = await response.json();

    if (hasRenderedCache && !force) {
      const oldGeneratedAt = state.analysis?.generatedAt;
      const newGeneratedAt = newAnalysis.generatedAt;
      if (oldGeneratedAt !== newGeneratedAt) {
        state.pendingAnalysis = newAnalysis;
        state.hasUpdate = true;
        render();
      }
    } else {
      state.analysis = newAnalysis;
      localStorage.setItem("ceo_cached_analysis", JSON.stringify(newAnalysis));
      applyAnalysisState();
      render();
      prepareBriefingAudio();
    }
  } catch (error) {
    if (!hasRenderedCache || force) {
      renderError(error);
    } else {
      console.error("Background analysis fetch failed:", error);
      toastMessage("Failed to fetch latest briefing updates.");
    }
  }
}

function sanitiseCeoVoice(text, names) {
  let result = text;
  for (const name of names) {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result
      .replace(new RegExp(`\\bThe\\s+${n}\\s+(must|need|needs|should|has to|will)\\b`, "gi"), "I")
      .replace(new RegExp(`\\b${n}\\s+(must|need|needs|should|has to|will)\\b`, "gi"), "I")
      .replace(new RegExp(`\\bThe\\s+${n}'s\\b`, "gi"), "My")
      .replace(new RegExp(`\\b${n}'s\\b`, "gi"), "my");
  }
  return result;
}

function clearStaleMessageState(currentSignature) {
  const stored = localStorage.getItem("ceo_analysis_signature");
  if (stored === currentSignature) return;
  [
    "ceo_delegation_email_drafts",
    "ceo_delegation_email_sent",
    "ceo_delegation_email_draft_opened",
    "ceo_message_categories",
    "ceo_drafted_responses",
    "ceo_decision_order",
    "ceo_pinned_flags"
  ].forEach(key => localStorage.removeItem(key));
  // Reset in-memory flag set — state.pinnedFlags is seeded from localStorage at init
  // so it still holds stale IDs after the key is removed
  if (state.pinnedFlags) state.pinnedFlags.clear();
  localStorage.setItem("ceo_analysis_signature", currentSignature);
}

function applyAnalysisState() {
  if (!state.analysis) return;

  clearStaleMessageState(state.analysis.generatedAt || "unknown");

  // Cache original AI-generated drafts BEFORE any user overrides are applied
  state.analysis.messages.forEach((message) => {
    state.originalDrafts[message.id] = message.draftedResponse ?? "";
  });

  // Personalise {boss} placeholders in all LLM-generated text fields now,
  // so every downstream render naturally shows the CEO's real first name.
  state.analysis.messages.forEach((message) => {
    if (message.draftedResponse) message.draftedResponse = personalise(message.draftedResponse);
    if (message.summary) message.summary = personalise(message.summary);
    if (message.reason) message.reason = personalise(message.reason);
    if (Array.isArray(message.suggestedOptions)) {
      message.suggestedOptions.forEach(opt => {
        if (opt.draft) opt.draft = personalise(opt.draft);
      });
    }
  });

  // Strip any third-person CEO name references from draftedResponse bodies.
  // The LLM may pick up the CEO's real name from message content and use it
  // possessively ("Arshad Patel's application") even though the prompt instructs
  // first-person voice. This is the safety-net pass.
  const ceoFullName = (state.profile?.name || "").trim();
  if (ceoFullName) {
    const ceoFirstName = ceoFullName.split(/\s+/)[0];
    const namesToFix = [...new Set([ceoFullName, ceoFirstName].filter(n => n.length > 2))];
    state.analysis.messages.forEach((message) => {
      if (message.draftedResponse) {
        message.draftedResponse = sanitiseCeoVoice(message.draftedResponse, namesToFix);
      }
    });
  }

  const briefing = state.analysis.briefing;
  if (briefing) {
    if (briefing.headline) briefing.headline = personalise(briefing.headline);
    if (briefing.summaryParagraph) briefing.summaryParagraph = personalise(briefing.summaryParagraph);
    if (Array.isArray(briefing.suggestedFocusOrder)) {
      briefing.suggestedFocusOrder = briefing.suggestedFocusOrder.map(personalise);
    }
    // Defensively personalise BriefItem fields in case the LLM included {boss} there
    ["decisions", "delegations", "risks", "conflicts"].forEach(section => {
      if (Array.isArray(briefing[section])) {
        briefing[section].forEach(item => {
          if (item.title) item.title = personalise(item.title);
          if (item.summary) item.summary = personalise(item.summary);
          if (item.action) item.action = personalise(item.action);
        });
      }
    });
  }

  // Apply stored category overrides
  const overrides = JSON.parse(localStorage.getItem("ceo_message_categories") || "{}");
  state.analysis.messages.forEach((message) => {
    if (overrides[message.id]) {
      message.category = overrides[message.id];
    }
  });

  // Apply stored draft response overrides
  const savedDrafts = JSON.parse(localStorage.getItem("ceo_drafted_responses") || "{}");
  state.analysis.messages.forEach((message) => {
    if (savedDrafts[message.id] !== undefined) {
      message.draftedResponse = savedDrafts[message.id];
    }
  });

  const savedOrder = localStorage.getItem("ceo_decision_order");
  if (savedOrder) {
    state.decisionOrder = JSON.parse(savedOrder);
  } else {
    state.decisionOrder = state.analysis.messages
      .filter((message) => message.category === "decide")
      .sort(sortByUrgency)
      .map((message) => message.id);
  }
}


function renderLoading() {
  app.innerHTML = `
    <main class="loading-screen">
      ${buildHeraldOrb(false)}
      <p style="margin-top:16px;font-size:11px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)">Preparing morning brief…</p>
    </main>
  `;
}

function renderError(error) {
  app.innerHTML = `
    <main class="loading-screen error-state">
      <p class="eyebrow">Analysis failed</p>
      <h1>${escapeHtml(error.message)}</h1>
      <button class="button primary" data-action="reload">Try again</button>
    </main>
  `;
  app.querySelector("[data-action='reload']").addEventListener("click", loadAnalysis);
}

let isTransitioning = false;
function render() {
  if (document.startViewTransition && !isTransitioning) {
    isTransitioning = true;
    document.startViewTransition(() => {
      executeRender();
      isTransitioning = false;
    });
  } else {
    executeRender();
  }
}

function executeRender() {
  const stats = liveStats();
  const selected = getSelectedMessage();

  app.innerHTML = `
    <div class="app-shell">
      ${renderHeader(stats)}
      ${renderNotice()}
      <main class="main-stage">
        ${renderActiveView()}
      </main>
      ${selected ? renderDrawer(selected) : ""}
      ${state.paletteOpen ? renderPalette() : ""}
      ${state.profileOpen ? renderProfileModal() : ""}
      ${state.manageLanesOpen ? renderManageLanesModal() : ""}
      ${state.sendConfirm ? renderSendConfirmModal() : ""}
    </div>
  `;

  bindEvents();
}

function renderHeader(stats) {
  const provider = state.analysis.provider || "mock";
  const generated = state.analysis.generatedAt ? formatTime(state.analysis.generatedAt) : "now";
  const initials = (state.profile.name || "AP")
    .trim().split(/\s+/).filter(Boolean).map((n) => n[0]).join("").slice(0, 2).toUpperCase() || "A";
  const total = state.analysis.messages.length;

  return `
    <header class="topbar">
      <div class="brand-block">
        <div class="brand-mark">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
            <path d="M12 2l1.6 5.4L19 9l-5.4 1.6L12 16l-1.6-5.4L5 9l5.4-1.6L12 2z" fill="currentColor"/>
            <path d="M19 14l.7 2.3L22 17l-2.3.7L19 20l-.7-2.3L16 17l2.3-.7L19 14z" fill="currentColor" opacity="0.6"/>
          </svg>
        </div>
        <div>
          <p class="eyebrow">${state.profile.company ? `${escapeHtml(state.profile.company)} · ` : ""}Chief of Staff</p>
          <h1>Morning Command Center</h1>
        </div>
      </div>
      <nav class="view-tabs" aria-label="Views">
        ${tabButton("brief", "Brief", undefined, true)}
        ${tabButton("decisions", "Decisions", stats.decide)}
        ${tabButton("delegation", "Delegation", stats.delegate)}
        ${tabButton("triage", "Triage", total)}
      </nav>
      <div class="top-actions">
        <span class="provider-pill">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M4 7l8 6 8-6"/></svg>
          <strong>${total}</strong> <span>new</span>
        </span>
        <button class="button ghost search-btn" data-action="open-palette">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.2-3.2"/></svg>
          Search
          <span class="search-kbd">⌘K</span>
        </button>
        <button class="button primary icon-btn" data-action="refresh" aria-label="Refresh brief">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>
          Refresh
        </button>
        <button class="ceo-profile-widget" data-action="open-profile" aria-label="Executive Profile">
          <div class="ceo-avatar-placeholder">${escapeHtml(initials)}</div>
          <div class="ceo-profile-info">
            <span class="ceo-name">${escapeHtml(state.profile.name)}</span>
            <span class="ceo-company">${escapeHtml(provider)} · ${escapeHtml(generated)}</span>
          </div>
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="var(--muted)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 19a6.5 6.5 0 0 1 13 0"/></svg>
        </button>
      </div>
    </header>
  `;
}

function renderNotice() {
  let html = "";
  if (state.analysis && state.analysis.notice) {
    html += `<div class="notice">${escapeHtml(state.analysis.notice)}</div>`;
  }
  if (state.hasUpdate) {
    html += `
      <div class="update-banner">
        <span>A newer morning briefing is available.</span>
        <button class="button primary xs" data-action="apply-update" style="margin-left: 12px; padding: 4px 8px; font-size: 11px;">Load Update</button>
      </div>
    `;
  }
  return html;
}


function tabButton(view, label, count, showIcon) {
  const badge = showIcon
    ? BRIEF_ICON
    : count !== undefined
      ? `<span class="tab-count-badge count-${view}">${count}</span>`
      : "";
  return `
    <button class="tab ${state.view === view ? "active" : ""}" data-view="${view}">
      <span class="tab-label">${escapeHtml(label)}</span>
      ${badge}
    </button>
  `;
}

function renderActiveView() {
  if (state.view === "decisions") return renderDecisionQueue();
  if (state.view === "delegation") return renderDelegationBoard();
  if (state.view === "triage") return renderTriageBoard();
  return renderBrief();
}

function getBossFirstName() {
  return (state.profile.name || "Boss").split(" ")[0];
}

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

function personalise(text) {
  return text.replace(/\{boss\}/gi, getBossFirstName());
}

// ── Audio Engine ──────────────────────────────────────────────────────────────
//
// Primary path:  server generates WAV files with macOS `say` command.
// Fallback path: Web Speech API (works on all platforms).
// Never blocks UI — all audio is optional and fails silently.

const VOICE_PREFS = {
  female: ["Google UK English Female", "Samantha", "Karen", "Moira", "Microsoft Zira Desktop", "Microsoft Zira"],
  male: ["Google UK English Male", "Daniel", "Alex", "Microsoft David Desktop", "Microsoft David", "Fred"]
};

// Browser autoplay requires a prior user gesture. These two flags coordinate:
// prep fires when WAV files are ready; interaction fires on first click/key/touch.
// tryAutoPlay() plays only when both are true, ensuring we never hit the block.
let _audioPrepReady = false;
let _audioInteractionReady = false;

function tryAutoPlay() {
  if (audio.hasAutoPlayed || audio.muted) return;
  if (_audioPrepReady && _audioInteractionReady && state.view === "brief") {
    playBriefing();
  }
}

function onFirstAudioInteraction() {
  if (_audioInteractionReady) return;
  _audioInteractionReady = true;
  ["click", "keydown", "touchstart"].forEach(e =>
    document.removeEventListener(e, onFirstAudioInteraction)
  );
  // Defer to next tick — lets any button handler on this same event complete first,
  // preventing the race where auto-play starts and the button handler stops it.
  setTimeout(tryAutoPlay, 0);
}

// Module-level audio state — intentionally NOT in `state` to avoid full re-renders
const audio = {
  muted: localStorage.getItem("ceo_audio_muted") === "true",
  hasAutoPlayed: false,   // reset each page load — never re-fires on tab switches
  introUrl: null,    // pre-generated WAV for the greeting line
  briefingUrl: null,    // pre-generated WAV for the briefing paragraph
  closingUrl: null,    // pre-generated WAV for the outro summary
  preparing: false,   // server generation in flight
  el: null,    // current HTMLAudioElement
  playing: false
};

// ── Web Speech API fallback helpers ──────────────────────────────────────────

function getEnglishVoices() {
  return (window.speechSynthesis?.getVoices() || []).filter(v => v.lang.startsWith("en"));
}

function getBestVoice(gender) {
  const voices = getEnglishVoices();
  for (const name of (VOICE_PREFS[gender] || VOICE_PREFS.female)) {
    const v = voices.find(v => v.name === name);
    if (v) return v;
  }
  const hint = gender === "female" ? /female|woman/i : /male|man/i;
  return voices.find(v => hint.test(v.name)) || voices[0] || null;
}

function synthSpeak(text) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis) return resolve();
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    const v = getBestVoice(state.profile.voiceGender || "female");
    if (v) utt.voice = v;
    utt.rate = 0.92 * (state.profile.voiceSpeed || 1); utt.pitch = 1.0;
    utt.onend = utt.onerror = () => resolve();
    const speak = () => window.speechSynthesis.speak(utt);
    if (getEnglishVoices().length === 0) {
      window.speechSynthesis.onvoiceschanged = speak;
    } else {
      speak();
    }
  });
}

// ── Intro chime (Web Audio API — no file, no network) ────────────────────────

function playIntroChime() {
  return new Promise(resolve => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return resolve();
      const ctx = new Ctx();

      const master = ctx.createGain();
      master.gain.value = 0.11;
      master.connect(ctx.destination);

      // Ascending major-7 arpeggio: C5 E5 G5 B5 then C6 resolution
      [[523.25, 0.00], [659.25, 0.30], [783.99, 0.60], [987.77, 0.90], [1046.5, 1.30]]
        .forEach(([freq, delay]) => {
          const osc = ctx.createOscillator();
          const env = ctx.createGain();
          osc.connect(env); env.connect(master);
          osc.type = "sine";
          osc.frequency.value = freq;
          const t = ctx.currentTime + delay;
          env.gain.setValueAtTime(0, t);
          env.gain.linearRampToValueAtTime(freq > 900 ? 0.7 : 1, t + 0.07);
          env.gain.setValueAtTime(freq > 900 ? 0.5 : 0.85, t + 0.45);
          env.gain.exponentialRampToValueAtTime(0.001, t + 2.4);
          osc.start(t); osc.stop(t + 2.5);
        });

      setTimeout(() => { try { ctx.close(); } catch { } resolve(); }, 3200);
    } catch { resolve(); }
  });
}

// ── Outro line (built from live stats so counts are always current) ───────────

function buildOutroLine(stats) {
  const d = stats.decide;
  const g = stats.delegate;
  const decideStr = `${d} ${d === 1 ? "decision" : "decisions"} to make`;
  const delegateStr = `${g} ${g === 1 ? "delegation" : "delegations"} to review and approve`;
  return `That's it for today. You have ${decideStr}, and ${delegateStr}. I'd ignore the rest of the communications, but if you want to check, everything else is in the Triage tab. Have a great day ahead!`;
}

// ── Core playback ─────────────────────────────────────────────────────────────

function playAudioUrl(url) {
  return new Promise((resolve, reject) => {
    const el = new Audio(url);
    audio.el = el;
    el.playbackRate = state.profile.voiceSpeed || 1;
    el.onended = resolve;
    el.onerror = () => reject(new Error(`audio load failed: ${url}`));
    el.play().catch(reject);
  });
}

async function playBriefing() {
  if (audio.playing || audio.muted) return;
  audio.hasAutoPlayed = true;
  audio.playing = true;
  updateAudioButtons();

  try {
    await playIntroChime();
    if (!audio.playing) return;

    const stats = liveStats();
    const outroTxt = buildOutroLine(stats);

    if (audio.introUrl && audio.briefingUrl) {
      // Pre-generated server WAV files — instant, natural quality
      await playAudioUrl(audio.introUrl);
      if (!audio.playing) return;
      await playAudioUrl(audio.briefingUrl);
      if (!audio.playing) return;
      // Outro: use pre-generated WAV if ready, otherwise synthesise inline
      if (audio.closingUrl) {
        await playAudioUrl(audio.closingUrl);
      } else {
        await synthSpeak(outroTxt);
      }
    } else {
      // Fallback: Web Speech API inline synthesis
      const name = getBossFirstName();
      const intro = `${getGreeting()} ${name}! I am your assistant ${state.profile.assistantName}. Here is your briefing for today.`;
      const briefing = buildAssistantIntel(name, stats);
      await synthSpeak(intro);
      if (!audio.playing) return;
      await synthSpeak(briefing);
      if (!audio.playing) return;
      await synthSpeak(outroTxt);
    }
  } catch { /* silent — never block UI */ } finally {
    audio.playing = false;
    audio.el = null;
    updateAudioButtons();
  }
}

function stopAudio() {
  audio.playing = false;
  if (audio.el) { audio.el.pause(); audio.el.src = ""; audio.el = null; }
  try { window.speechSynthesis?.cancel(); } catch { }
  updateAudioButtons();
}

function toggleMute() {
  audio.muted = !audio.muted;
  localStorage.setItem("ceo_audio_muted", audio.muted);
  if (audio.muted) stopAudio();
  updateAudioButtons();
}

// Targeted DOM update — no full re-render needed
function updateAudioButtons() {
  const playBtn = document.querySelector("[data-action='play-briefing']");
  const muteBtn = document.querySelector("[data-action='toggle-mute']");
  if (playBtn) {
    playBtn.classList.toggle("playing", audio.playing);
    playBtn.classList.toggle("preparing", audio.preparing && !audio.playing);
    if (audio.playing) {
      playBtn.innerHTML = `<svg viewBox="0 0 20 20" fill="currentColor"><rect x="4" y="3" width="4" height="14" rx="1"/><rect x="12" y="3" width="4" height="14" rx="1"/></svg><span>Stop</span>`;
      playBtn.title = "Stop";
    } else if (audio.preparing) {
      playBtn.innerHTML = `<svg viewBox="0 0 20 20" fill="currentColor" class="spin"><path d="M10 3a7 7 0 1 1-7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg><span>Preparing…</span>`;
      playBtn.title = "Preparing audio";
    } else {
      playBtn.innerHTML = `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M6 4a1 1 0 0 0-1 1v10a1 1 0 0 0 1.5.87l8-5a1 1 0 0 0 0-1.74l-8-5A1 1 0 0 0 6 4z"/></svg><span>${audio.introUrl ? "Replay" : "Play"}</span>`;
      playBtn.title = audio.introUrl ? "Replay briefing" : "Play briefing";
    }
  }
  if (muteBtn) {
    muteBtn.classList.toggle("muted", audio.muted);
    muteBtn.title = audio.muted ? "Unmute" : "Mute";
    muteBtn.innerHTML = audio.muted
      ? `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M11 3L6 8H2v4h4l5 5V3z"/><line x1="17" y1="9" x2="23" y2="15" stroke="currentColor" stroke-width="2"/><line x1="23" y1="9" x2="17" y2="15" stroke="currentColor" stroke-width="2"/></svg>`
      : `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M11 3L6 8H2v4h4l5 5V3z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/><path d="M18.07 5.93a9 9 0 0 1 0 12.14" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>`;
  }
}

// ── Pre-generation (runs in background after analysis loads) ──────────────────

async function prepareBriefingAudio() {
  if (audio.preparing) return;
  audio.preparing = true;
  updateAudioButtons();

  const gender = state.profile.voiceGender || "female";
  const name = getBossFirstName();
  const greeting = getGreeting();
  const asst = state.profile.assistantName;
  const stats = liveStats();
  const introTxt = `${greeting} ${name}! I am your assistant ${asst}. Here is your briefing for today.`;
  const briefTxt = buildAssistantIntel(name, stats);
  const outroTxt = buildOutroLine(stats);

  // Stable cache key for intro — only regenerates when name/assistant/greeting/gender changes
  const introKey = `intro_${gender}_${greeting}_${name}_${asst}`.toLowerCase().replace(/\s+/g, "_");

  try {
    const [introRes, briefRes, closingRes] = await Promise.all([
      fetch("/api/generate-audio", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: introTxt, gender, cacheKey: introKey })
      }).then(r => r.json()).catch(() => null),

      fetch("/api/generate-audio", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: briefTxt, gender })
      }).then(r => r.json()).catch(() => null),

      fetch("/api/generate-audio", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: outroTxt, gender })
      }).then(r => r.json()).catch(() => null)
    ]);

    audio.introUrl = introRes?.url || null;
    audio.briefingUrl = briefRes?.url || null;
    audio.closingUrl = closingRes?.url || null;
  } catch { /* silent */ } finally {
    audio.preparing = false;
    _audioPrepReady = true;
    updateAudioButtons();
    tryAutoPlay();
  }
}

// ── End Audio Engine ──────────────────────────────────────────────────────────

// Strips LLM formatting artefacts so claims read as natural prose.
// Em dashes between two clauses become a comma; trailing/leading ones are dropped.
// Other odd unicode punctuation is simplified.
function cleanClaim(text) {
  if (!text) return "";
  return text
    .replace(/\s*—\s*/g, ", ")       // em dash → comma with spaces
    .replace(/\s*–\s*/g, ", ")       // en dash → comma
    .replace(/\s*\|\s*/g, ", ")      // pipe separators → comma
    .replace(/\*\*/g, "")            // bold markdown
    .replace(/\*/g, "")              // italic markdown
    .replace(/`/g, "")               // code ticks
    .replace(/,\s*,/g, ",")          // double commas from substitution
    .replace(/,\s*\./g, ".")         // comma before period
    .replace(/\s{2,}/g, " ")         // multiple spaces
    .trim();
}

function bestFact(decision) {
  const fact = decision.evidence?.find(e => e.type === "fact");
  return cleanClaim((fact ? fact.claim : decision.summary).replace(/\.$/, ""));
}

function buildAssistantIntel(name, stats) {
  const briefing = state.analysis.briefing;
  if (!briefing || !briefing.summaryParagraph) {
    return "Your briefing is ready.";
  }
  return briefing.summaryParagraph.replace(/\{boss\}/gi, name);
}

function buildAssistantChips() {
  const chips = [];
  const decisions = orderedDecisions();
  const conflicts = state.analysis.briefing.conflicts || [];

  // Critical decision — detail from evidence
  const critical = decisions.find(d => d.urgency === "critical");
  if (critical) {
    chips.push({ label: "Critical decision", detail: bestFact(critical).split(".")[0], tone: "critical" });
  }

  // Schedule conflict — detail from data
  if (conflicts.length > 0) {
    chips.push({ label: "Schedule clash", detail: conflicts[0].title || conflicts[0].summary?.split(".")[0] || "Calendar clash", tone: "warning" });
  }

  // Revenue contradiction — detail from the flag label, not hardcoded
  const revenueMsg = state.analysis.messages.find(m =>
    m.category === "decide" && m.flags.some(f => f.kind === "contradiction" && f.label.toLowerCase().includes("revenue"))
  );
  if (revenueMsg) {
    const flag = revenueMsg.flags.find(f => f.kind === "contradiction" && f.label.toLowerCase().includes("revenue"));
    chips.push({ label: "Deal terms changed", detail: flag?.label || revenueMsg.summary?.split(".")[0] || "Terms revised", tone: "warning" });
  }

  // Security threat — owner from data
  const phishing = state.analysis.messages.find(m => m.flags.some(f => f.kind === "security"));
  if (phishing) {
    const owner = phishing.suggestedOwner || "Security";
    chips.push({ label: "Threat caught", detail: `Delegated to ${owner}`, tone: "muted" });
  }

  // Any resolved thread (superseded messages exist, currentState signals resolution)
  const resolvedThread = state.analysis.threads?.find(t =>
    t.supersededMessageIds?.length > 0 &&
    (t.currentState?.toLowerCase().includes("resolved") || t.currentState?.toLowerCase().includes("no action"))
  );
  if (resolvedThread) {
    chips.push({ label: `${resolvedThread.topic || "Thread"} resolved`, detail: "No action needed", tone: "success" });
  }

  return chips;
}

function buildHeraldOrb(speaking) {
  const waveBars = Array.from({length: 14}, (_, i) => `<span></span>`).join("");
  return `
    <div class="herald-orb">
      <div class="herald-halo"></div>
      <div class="herald-ring-wrap herald-ring-0"><div class="herald-ring-face"></div></div>
      <div class="herald-ring-wrap herald-ring-1"><div class="herald-ring-face"></div></div>
      <div class="herald-ring-wrap herald-ring-2"><div class="herald-ring-face"></div></div>
      <div class="herald-arc-1"></div>
      <div class="herald-arc-2"></div>
      <div class="herald-sphere${speaking ? " talking" : ""}">
        <div class="herald-nebula"></div>
        <div class="herald-highlight"></div>
        <div class="herald-scan-ring"></div>
      </div>
      ${speaking ? `<div class="herald-pulse"></div><div class="herald-pulse"></div><div class="herald-pulse"></div>` : ""}
    </div>
  `;
}

function renderBrief() {
  const stats = liveStats();
  const pinned = pinnedFlags();
  const fyiItems = suppressedMessages();
  const name = getBossFirstName();
  const greeting = getGreeting();
  const intel = buildAssistantIntel(name, stats);
  const headline = state.analysis.briefing?.headline || "";
  const chips = buildAssistantChips();
  const speaking = audio.playing;
  const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const waveBars = Array.from({length: 14}, () => `<span></span>`).join("");

  return `
    <div class="command-hero">
      <div class="command-hero-body">
        <div class="herald-panel-left">
          ${buildHeraldOrb(speaking)}
          <div class="herald-speaking${speaking ? " active" : ""}">
            <span class="herald-speaking-label">briefing you</span>
            <div class="herald-wave${speaking && !audio.muted ? " active" : ""}">${waveBars}</div>
          </div>
        </div>
        <div class="command-hero-text">
          <div class="herald-status">
            <span class="herald-badge">
              <span class="herald-badge-dot"></span>
              ${escapeHtml(state.profile.assistantName)}
            </span>
            <span class="herald-online">${speaking ? "" : "online"}</span>
            <span class="herald-time">${ts}</span>
          </div>
          <h2 class="command-greeting">${escapeHtml(greeting)}, <span>${escapeHtml(name)}!</span></h2>
          ${headline ? `<p class="command-headline">${escapeHtml(headline)}</p>` : ""}
          <p class="command-intel">${escapeHtml(intel)}</p>
          ${chips.length ? `
            <div class="command-chips">
              ${chips.map(c => `<span class="command-chip ${c.tone}"><span class="command-chip-label">${escapeHtml(c.label)}</span><span class="command-chip-detail">${escapeHtml(c.detail)}</span></span>`).join("")}
            </div>
          ` : ""}
        </div>
      </div>
      <div class="audio-controls">
        <button class="audio-btn play-btn${speaking ? " playing" : audio.preparing ? " preparing" : ""}"
                data-action="play-briefing"
                title="${speaking ? "Stop" : audio.preparing ? "Preparing audio" : audio.introUrl ? "Replay briefing" : "Play briefing"}">
          ${speaking
      ? `<svg viewBox="0 0 20 20" fill="currentColor"><rect x="4" y="3" width="4" height="14" rx="1"/><rect x="12" y="3" width="4" height="14" rx="1"/></svg><span>Stop</span>`
      : audio.preparing
        ? `<svg viewBox="0 0 20 20" fill="currentColor" style="animation:spin 1s linear infinite"><path d="M10 3a7 7 0 1 1-7 7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg><span>Preparing…</span>`
        : `<svg viewBox="0 0 20 20" fill="currentColor"><path d="M6 4a1 1 0 0 0-1 1v10a1 1 0 0 0 1.5.87l8-5a1 1 0 0 0 0-1.74l-8-5A1 1 0 0 0 6 4z"/></svg><span>${audio.introUrl ? "Replay" : "Play"}</span>`
    }
        </button>
        <button class="audio-btn mute-btn${audio.muted ? " muted" : ""}"
                data-action="toggle-mute"
                title="${audio.muted ? "Unmute" : "Mute"}">
          ${audio.muted
      ? `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3L7 9H3v6h4l6 6V3z"/><line x1="17" y1="9" x2="22" y2="14" stroke="currentColor" stroke-width="2.5" stroke-linecap="butt"/><line x1="22" y1="9" x2="17" y2="14" stroke="currentColor" stroke-width="2.5" stroke-linecap="butt"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 3L7 9H3v6h4l6 6V3z"/><path d="M17.5 7.5a7 7 0 0 1 0 9" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/><path d="M20 5a11 11 0 0 1 0 14" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>`
    }
        </button>
      </div>
    </div>

    <div class="metric-grid">
      ${metricCard("Decisions", stats.decide, "decide")}
      ${metricCard("Delegations", stats.delegate, "delegate")}
      ${metricCard("Risks", stats.risks, "warning")}
      ${metricCard("Conflicts", stats.conflicts, "conflict")}
      ${metricCard("Ignored", stats.ignore, "ignore")}
    </div>

    ${pinned.length ? `<section class="pinned-strip">${pinned.map(renderPinnedFlag).join("")}</section>` : ""}

    ${renderConflictStrip()}

    <section class="brief-grid">
      ${briefPanel(`Your Call, ${name}`, orderedDecisions().map((message) => briefItemFromMessage(message)), "decision")}
      ${briefPanel("I Flagged These", currentRisks(), "risk")}
      ${briefPanel("I've Handed These Off", delegatedMessages().slice(0, 6).map((message) => briefItemFromMessage(message)), "delegation")}
      ${renderFocusPanel(name)}
    </section>

    ${fyiItems.length ? `
      <section class="fyi-section">
        <div class="panel-head">
          <h3>I Kept These Off Your Desk</h3>
          <span>${fyiItems.length}</span>
        </div>
        <div class="fyi-grid">
          ${fyiItems.map(renderFyiRow).join("")}
        </div>
      </section>
    ` : ""}

    <footer class="brief-footer">
      <span class="brief-footer-dot"></span>
      Herald watched <strong>${state.analysis.messages.length}</strong> signals
      · surfaced <strong>${stats.decide + stats.delegate}</strong>
      · silenced <strong>${stats.ignore}</strong>
    </footer>
  `;
}

function renderDecisionQueue() {
  const decisions = orderedDecisions();

  return `
    <section class="section-head">
      <div>
        <p class="eyebrow">${escapeHtml("CEO-only")}</p>
        <h2>Decision Queue</h2>
      </div>
      <span class="count-pill">${decisions.length} active</span>
    </section>
    <section class="decision-list" data-drop-decision-list="true">
      ${decisions.length ? decisions.map(renderDecisionCard).join("") : emptyState("No CEO decisions remain.")}
    </section>
  `;
}

function renderDelegationBoard() {
  const allDelegated = delegatedMessages();
  const matchedIds = new Set();
  state.owners.forEach(ownerObj => {
    allDelegated.forEach(msg => {
      const resolved = getOwnerByName(msg.suggestedOwner || "EA / Assistant");
      if (resolved && resolved.id === ownerObj.id) matchedIds.add(msg.id);
    });
  });
  const unmatched = allDelegated.filter(m => !matchedIds.has(m.id));

  return `
    <section class="section-head">
      <div>
        <p class="eyebrow">Owner lanes</p>
        <h2>Delegation Board</h2>
      </div>
      <div style="display: flex; align-items: center; gap: 8px;">
        <button class="button ghost" data-action="open-manage-lanes">Manage Board</button>
        <span class="count-pill">${allDelegated.length} delegated</span>
      </div>
    </section>
    <section class="owner-board">
      ${state.owners.map((o) => renderOwnerLane(o)).join("")}
      ${unmatched.length > 0 ? renderOthersLane(unmatched) : ""}
    </section>
  `;
}

function renderTriageBoard() {
  return `
    <section class="section-head">
      <div>
        <p class="eyebrow">All communications</p>
        <h2>Triage Board</h2>
      </div>
      <span class="count-pill">${state.analysis.messages.length} messages</span>
    </section>
    <section class="triage-board">
      ${Object.keys(CATEGORY).map(renderCategoryColumn).join("")}
    </section>
  `;
}

function metricSubtext(tone, stats) {
  const conflicts = state.analysis.briefing.conflicts || [];
  switch (tone) {
    case "decide":
      if (stats.decide === 0) return "Your queue is clear";
      if (stats.decide === 1) return "One call only you can make";
      return "Only you can make these calls";
    case "delegate":
      if (stats.delegate === 0) return "Nothing to hand off";
      if (stats.delegate === 1) return "I've routed this to the right person";
      return "I've routed these to the right people";
    case "warning":
      if (stats.risks === 0) return "Nothing flagged";
      if (stats.risks === 1) return "One thing needs your eye";
      return "Pulled from source messages";
    case "conflict":
      if (conflicts.length === 0) return "Calendar is clear";
      if (conflicts.length === 1) return conflicts[0].title || "One clash to sort";
      return `${conflicts.length} calendar clashes`;
    case "ignore":
      if (stats.ignore === 0) return "Inbox is clean";
      if (stats.ignore === 1) return "I kept this off your desk";
      return "I kept these off your desk";
    default:
      return "";
  }
}

function metricCard(label, value, tone) {
  const subtext = metricSubtext(tone, liveStats());
  return `
    <article class="metric-card ${tone}">
      <div class="metric-card-header">
        <span class="metric-card-dot"></span>
        <span class="metric-card-label">${escapeHtml(label)}</span>
      </div>
      <strong>${value}</strong>
      <small>${escapeHtml(subtext)}</small>
    </article>
  `;
}

const CHANNEL_ICONS = {
  slack:    `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"/></svg>`,
  whatsapp: `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/></svg>`,
  email:    `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.908 1.528-1.145C21.69 2.28 24 3.434 24 5.457z"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5C3.89 3 3.01 3.9 3.01 5L3 19c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z"/></svg>`,
  phone:    `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>`,
  sms:      `<svg viewBox="0 0 24 24" width="13" height="13" fill="white"><path d="M20 2H4C2.9 2 2 2.9 2 4v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM9 11H7V9h2v2zm4 0h-2V9h2v2zm4 0h-2V9h2v2z"/></svg>`,
};

function briefChannelIcon(channel) {
  const icon = CHANNEL_ICONS[channel];
  if (icon) return `<span class="brief-ch-icon ${escapeHtml(channel)}">${icon}</span>`;
  return `<span class="urgency-dot" style="margin-top:6px;width:8px;height:8px"></span>`;
}

function briefPanel(title, items, type) {
  const panelTone = { decision: "decide", risk: "warning", delegation: "delegate", focus: "accent" }[type] || "";
  return `
    <article class="panel ${type}">
      <div class="panel-head">
        <div class="panel-head-inner">
          <span class="panel-dot"></span>
          <h3>${escapeHtml(title)}</h3>
        </div>
        <span>${items.length}</span>
      </div>
      <div class="panel-list">
        ${items.length ? items.map(renderBriefRow).join("") : emptyState("Clear.")}
      </div>
    </article>
  `;
}

function renderBriefRow(item) {
  const msgCount = (item.sourceMessageIds || [item.messageId]).filter(Boolean).length;
  const countHint = msgCount > 1 ? `<span class="brief-row-count">${msgCount} msgs</span>` : "";
  const channel = item.channel || "";
  return `
    <button class="brief-row" data-open-message="${escapeHtml(item.messageId || item.sourceMessageIds?.[0] || "")}">
      ${briefChannelIcon(channel)}
      <span>
        <strong>${escapeHtml(item.title)}</strong>
        <small>${escapeHtml(item.summary || item.action || "")}</small>
        ${countHint}
      </span>
    </button>
  `;
}

function renderFocusPanel(name) {
  const firstName = name || getBossFirstName();
  return `
    <article class="panel focus">
      <div class="panel-head">
        <h3>My Recommended Order for You</h3>
        <span>${state.analysis.briefing.suggestedFocusOrder.length}</span>
      </div>
      <p class="focus-voice-label">Here's how I'd prioritise your morning, ${escapeHtml(firstName)}:</p>
      <ol class="focus-list">
        ${state.analysis.briefing.suggestedFocusOrder.map((item) => `<li>${escapeHtml(personalise(item))}</li>`).join("")}
      </ol>
    </article>
  `;
}

function renderConflictStrip() {
  const conflicts = state.analysis.briefing.conflicts || [];
  if (!conflicts.length) return "";

  return `
    <section class="conflict-strip">
      <span class="conflict-strip-label">Schedule Conflicts</span>
      ${conflicts.map(c => `
        <button class="conflict-chip" data-open-message="${escapeHtml(c.messageId || c.sourceMessageIds?.[0] || "")}">
          <span class="conflict-time">${escapeHtml(c.title)}</span>
          <span class="conflict-desc">${escapeHtml(c.summary)}</span>
        </button>
      `).join("")}
    </section>
  `;
}

function renderOptionButton(label, draft, messageId) {
  let innerHtml = label;
  if (label.startsWith("Option A: ")) {
    innerHtml = `<span class="option-letter label-a">A</span> <span class="option-text">${escapeHtml(label.slice(10))}</span>`;
  } else if (label.startsWith("Option B: ")) {
    innerHtml = `<span class="option-letter label-b">B</span> <span class="option-text">${escapeHtml(label.slice(10))}</span>`;
  } else {
    innerHtml = escapeHtml(label);
  }

  const chosenOptions = JSON.parse(localStorage.getItem("ceo_chosen_options") || "{}");
  const isChosen = chosenOptions[messageId] === label;
  const selectedClass = isChosen ? "selected" : "";

  return `
    <button class="option-btn ${selectedClass}" data-set-draft="${escapeHtml(draft)}" data-id="${escapeHtml(messageId)}" data-label="${escapeHtml(label)}">
      ${innerHtml}
      ${isChosen ? `<span class="option-check-icon">✓</span>` : ""}
    </button>
  `;
}

function renderDecisionCard(message) {
  const impactFlag = message.flags.find(f => ["revenue", "operational", "people"].includes(f.kind));
  const impactText = impactFlag ? `${impactFlag.label} (${impactFlag.severity} severity)` : "Standard CEO review";
  const isPinned = isMessagePinned(message);

  let optionsHtml = "";
  if (message.suggestedOptions?.length >= 2) {
    // LLM-provided options — render directly from data
    optionsHtml = `
      <div class="decision-options">
        <span class="option-title">Suggested Actions:</span>
        ${message.suggestedOptions.map(o => renderOptionButton(o.label, o.draft, message.id)).join("")}
      </div>
    `;
  } else if (message.text?.includes("rollback") || message.text?.includes("hotfix")) {
    // Mock fallback for checkout incident
    optionsHtml = `
      <div class="decision-options">
        <span class="option-title">Suggested Actions:</span>
        ${renderOptionButton("Option A: Rollback (2 weeks delay)", "Option A: Rollback partial migration (Revert payment dependency to stable state, delay is 2 weeks)", message.id)}
        ${renderOptionButton("Option B: Hotfix (Immediate)", "Option B: Push through a hotfix immediately (High risk of further checkout issues, but keeps timeline)", message.id)}
      </div>
    `;
  } else if (message.text?.includes("northwind") || message.text?.includes("60k arr")) {
    // Mock fallback for Northwind deal
    optionsHtml = `
      <div class="decision-options">
        <span class="option-title">Suggested Actions:</span>
        ${renderOptionButton("Option A: Accept revised terms", "Option A: Accept 1-year contract with renewal option.", message.id)}
        ${renderOptionButton("Option B: Push back on terms", "Option B: Push back and insist on original 2-year terms.", message.id)}
      </div>
    `;
  } else if (message.text?.includes("thursday") || message.text?.includes("10am")) {
    // Mock fallback for scheduling
    optionsHtml = `
      <div class="decision-options">
        <span class="option-title">Suggested Actions:</span>
        ${renderOptionButton("Option A: Confirm Thursday 10am", "Option A: Confirm Thursday at 10am. Reschedule the leadership sync.", message.id)}
        ${renderOptionButton("Option B: Keep Thursday 2pm", "Option B: Keep the 2pm slot and propose an alternative to the investor.", message.id)}
      </div>
    `;
  } else if (message.suggestedOptions?.length === 1) {
    // Single LLM option — still show it
    optionsHtml = `
      <div class="decision-options">
        <span class="option-title">Suggested Actions:</span>
        ${renderOptionButton(message.suggestedOptions[0].label, message.suggestedOptions[0].draft, message.id)}
      </div>
    `;
  } else {
    optionsHtml = `
      <div class="decision-options placeholder">
        <span class="option-title">Suggested Actions:</span>
        <div class="no-options-box">Review and edit the draft response below.</div>
      </div>
    `;
  }

  const deadlineFlag = message.flags.find(f => f.kind === "deadline");
  const deadlineText = deadlineFlag ? deadlineFlag.label : "No hard deadline";

  return `
    <article class="message-card decision-card ${message.urgency} ${isPinned ? 'pinned' : ''}" draggable="true" data-message-id="${message.id}" data-decision-target="${message.id}" style="view-transition-name: card-${message.id}">
      <div class="card-top">
        ${channelBadge(message)}
        <div class="card-badges">
          ${urgencyBadge(message.urgency)}
          <span class="deadline-chip">${escapeHtml(deadlineText)}</span>
        </div>
      </div>
      
      <div class="card-body">
        <h3>${escapeHtml(message.summary)}</h3>
        
        <div class="decision-meta-grid">
          <div class="meta-item">
            <strong>Why ${escapeHtml("CEO")} is needed:</strong>
            <p>${escapeHtml(message.reason)}</p>
          </div>
          <div class="meta-item">
            <strong>Business Impact:</strong>
            <p>${escapeHtml(impactText)}</p>
          </div>
        </div>
        
        ${optionsHtml}
        
        <div class="draft-response-container">
          <div class="draft-response-header">
            <span>Drafted Response (Preserves edits)</span>
            <button class="copy-icon-btn" data-copy-response="${message.id}" title="Copy response">Copy Draft</button>
          </div>
          <textarea class="draft-response-textarea" data-draft-textarea="${message.id}" rows="3">${escapeHtml(message.draftedResponse)}</textarea>
        </div>
      </div>
      
      <div class="card-evidence-section">
        <strong>Source Evidence:</strong>
        <div class="card-evidence-list">
          ${message.evidence.map(e => `
            <div class="card-evidence-item">
              <span class="claim-type-tag ${e.type}">${e.type}</span>
              <p>"${escapeHtml(e.claim)}"</p>
              ${sourcePills(e.sourceMessageIds)}
            </div>
          `).join("")}
        </div>
      </div>

      <div class="card-actions">
        <button class="button compact primary" data-open-message="${message.id}">Open details</button>
        <button class="button compact ghost" data-action="archive-decision" data-id="${message.id}">Archive</button>
      </div>
    </article>
  `;
}

function getOwnerByName(name) {
  if (!name) return null;
  const lowerName = name.toLowerCase().trim();

  // 1. Exact match
  let found = state.owners.find(o => o.name.toLowerCase() === lowerName || o.id.toLowerCase() === lowerName);
  if (found) return found;

  // 2. Substring match (e.g. "CTO" matches "CTO / Engineering", "Security" matches "Security / IT")
  found = state.owners.find(o => {
    const ownerLower = o.name.toLowerCase();
    return ownerLower.includes(lowerName) || lowerName.includes(ownerLower);
  });
  if (found) return found;

  // 3. Word-by-word intersection (e.g. "Engineering" matches "CTO / Engineering")
  const nameWords = lowerName.split(/[\s/]+/);
  found = state.owners.find(o => {
    const ownerWords = o.name.toLowerCase().split(/[\s/]+/);
    return nameWords.some(nw => nw && ownerWords.includes(nw));
  });
  return found || null;
}

function renderOthersLane(items) {
  return `
    <article class="owner-lane others-lane" data-drop-owner="__others__">
      <div class="lane-head">
        <div class="lane-head-left">
          <h3>Other / Unassigned</h3>
          <span class="lane-email-missing">Add a matching lane in Manage Board to assign</span>
        </div>
        <span>${items.length}</span>
      </div>
      <div class="lane-list">
        ${items.map(m => renderCompactCard(m, "")).join("")}
      </div>
    </article>
  `;
}

function renderOwnerLane(ownerObj) {
  const ownerName = ownerObj.name;
  const ownerEmail = ownerObj.email || "";
  const items = delegatedMessages().filter((message) => {
    const resolved = getOwnerByName(message.suggestedOwner || "EA / Assistant");
    return resolved ? resolved.id === ownerObj.id : (message.suggestedOwner || "EA / Assistant") === ownerName;
  });

  return `
    <article class="owner-lane" data-drop-owner="${escapeHtml(ownerName)}">
      <div class="lane-head">
        <div class="lane-head-left">
          <h3>${escapeHtml(ownerName)}</h3>
          ${ownerEmail ? `<span class="lane-email-pill">${escapeHtml(ownerEmail)}</span>` : `<span class="lane-email-missing">No email set</span>`}
        </div>
        <span>${items.length}</span>
      </div>
      <div class="lane-list">
        ${items.length ? items.map(m => renderCompactCard(m, ownerEmail)).join("") : emptyState("Nothing assigned.")}
      </div>
    </article>
  `;
}

function renderCategoryColumn(category) {
  const items = state.analysis.messages.filter((message) => message.category === category);
  const sorted = sortMessages(items);

  return `
    <article class="triage-column ${CATEGORY[category].tone}" data-drop-category="${category}">
      <div class="lane-head">
        <h3>${CATEGORY[category].label}</h3>
        <span>${sorted.length}</span>
      </div>
      <div class="lane-list">
        ${sorted.length ? sorted.map(m => renderCompactCard(m)).join("") : emptyState("Empty")}
      </div>
    </article>
  `;
}

function getSavedEmailDraft(messageId) {
  const saved = JSON.parse(localStorage.getItem("ceo_delegation_email_drafts") || "{}");
  return saved[messageId] !== undefined ? saved[messageId] : null;
}

function saveEmailDraft(messageId, text) {
  const saved = JSON.parse(localStorage.getItem("ceo_delegation_email_drafts") || "{}");
  saved[messageId] = text;
  localStorage.setItem("ceo_delegation_email_drafts", JSON.stringify(saved));
}

function isDelegationEmailSent(messageId) {
  const sent = JSON.parse(localStorage.getItem("ceo_delegation_email_sent") || "{}");
  if (sent[messageId]) return "sent";
  const opened = JSON.parse(localStorage.getItem("ceo_delegation_email_draft_opened") || "{}");
  if (opened[messageId]) return "opened";
  return null;
}

async function generateEmailDraft(messageId, ownerName, ownerEmail, ownerBackground = "") {
  const message = getMessage(messageId);
  if (!message) return;

  // Show spinner on the button
  const genBtn = app.querySelector(`[data-generate-email="${messageId}"]`);
  if (genBtn) {
    genBtn.disabled = true;
    genBtn.textContent = "Writing...";
  }

  try {
    const res = await fetch("/api/generate-delegation-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          id: message.id,
          summary: message.summary,
          reason: message.reason,
          from: message.from,
          urgency: message.urgency,
          draftedResponse: message.draftedResponse,
          channel: message.channel,
          body: message.body
        },
        ownerName,
        ownerEmail,
        ownerBackground,
        ceoName: state.profile.name || "CEO",
        company: state.profile.company || "",
        responseTone: state.profile.responseTone || "direct"
      })
    });

    if (!res.ok) throw new Error("Server error generating email");
    const { emailBody } = await res.json();

    saveEmailDraft(messageId, emailBody);
    toastMessage("Email draft generated");
    render();
  } catch (err) {
    toastMessage("Could not generate email — check your LLM config");
    if (genBtn) {
      genBtn.disabled = false;
      genBtn.textContent = "✦ Generate with AI";
    }
  }
}

function renderCompactCard(message, ownerEmail) {
  const isDelegateCard = message.category === "delegate";
  const resolvedOwner = getOwnerByName(message.suggestedOwner || "EA / Assistant");
  const resolvedOwnerEmail = ownerEmail || (resolvedOwner ? (resolvedOwner.email || "") : "");
  const ownerBackground = resolvedOwner ? (resolvedOwner.background || "") : "";

  const handoffText = message.draftedResponse ? `"${escapeHtml(message.draftedResponse)}"` : `<em>No handoff draft needed</em>`;
  const handoffHtml = isDelegateCard ? `
    <div class="handoff-preview">
      <strong>Handoff:</strong>
      <p>${handoffText}</p>
    </div>
  ` : "";

  const emailStatus = isDelegationEmailSent(message.id);
  const ownerName = message.suggestedOwner || "EA / Assistant";
  const savedDraft = isDelegateCard ? getSavedEmailDraft(message.id) : null;
  const hasDraft = savedDraft !== null;
  const emailSubject = `Action Required: ${message.summary}`;

  const emailPanelHtml = isDelegateCard ? `
    <div class="delegation-email-panel">
      <div class="delegation-email-header">
        <span class="delegation-email-label">📧 Delegation Email</span>
        ${emailStatus === "sent" ? `<span class="email-sent-badge">✓ Sent</span>` : emailStatus === "opened" ? `<span class="email-sent-badge draft">✓ Draft Opened</span>` : ""}
      </div>
      ${resolvedOwnerEmail ? `
        <div class="delegation-email-to">To: <strong>${escapeHtml(resolvedOwnerEmail)}</strong></div>
        <div class="delegation-email-subject">Subject: ${escapeHtml(emailSubject)}</div>
        ${hasDraft ? `
          <textarea class="delegation-email-textarea" data-email-textarea="${message.id}" rows="6">${escapeHtml(savedDraft)}</textarea>
          <div class="delegation-email-actions">
            <button class="button compact ghost" data-copy-email="${message.id}">Copy</button>
            <button class="button compact ghost" data-generate-email="${message.id}"
              data-owner-name="${escapeHtml(ownerName)}"
              data-owner-email="${escapeHtml(resolvedOwnerEmail)}"
              data-owner-background="${escapeHtml(ownerBackground)}">↺ Regenerate</button>
            <button class="button compact primary send-email-btn"
              data-send-email="${message.id}"
              data-owner-name="${escapeHtml(ownerName)}"
              data-owner-email="${escapeHtml(resolvedOwnerEmail)}"
              data-email-subject="${escapeHtml(emailSubject)}"
              ${emailStatus ? 'data-resend="true"' : ''}>
              ${emailStatus ? "↺ Resend" : "Send to " + escapeHtml(ownerName) + " →"}
            </button>
          </div>
        ` : `
          <div class="delegation-email-generate">
            <p class="delegation-email-hint">Let AI write a natural, contextual delegation email to ${escapeHtml(ownerName)}.</p>
            <button class="button primary" data-generate-email="${message.id}"
              data-owner-name="${escapeHtml(ownerName)}"
              data-owner-email="${escapeHtml(resolvedOwnerEmail)}"
              data-owner-background="${escapeHtml(ownerBackground)}">✦ Generate with AI</button>
          </div>
        `}
      ` : `
        <p class="delegation-email-no-email">Add an email address for this lane in <strong>Manage Board</strong> to enable email drafting.</p>
      `}
    </div>
  ` : "";

  const firstFlag = message.flags[0];
  const isPinned = isMessagePinned(message);
  const pinLabel = isPinned ? "Pinned" : "Pin";
  const pinClass = isPinned ? "primary" : "ghost";

  const hasSecurityFlag = message.flags && message.flags.some(f => f.kind === "security");
  const securityWarningHtml = hasSecurityFlag ? `
    <div class="security-warning-banner">
      <span class="warning-icon">⚠</span>
      <span>POTENTIAL PHISHING THREAT</span>
    </div>
  ` : "";

  return `
    <article class="message-card compact-card ${message.urgency} ${isPinned ? 'pinned' : ''} ${hasSecurityFlag ? 'security-threat' : ''}" draggable="true" data-message-id="${message.id}" style="view-transition-name: card-${message.id}">
      <div class="card-top">
        ${channelBadge(message)}
        ${urgencyBadge(message.urgency)}
      </div>
      ${securityWarningHtml}
      <h3>${escapeHtml(message.summary)}</h3>
      <p>${escapeHtml(message.reason)}</p>
      ${handoffHtml}
      ${flagChips(message.flags.slice(0, 3))}
      ${emailPanelHtml}
      <div class="card-actions">
        <button class="button compact ghost" data-open-message="${message.id}">Open</button>
        ${firstFlag ? `<button class="button compact ${pinClass}" data-pin-first-flag="${message.id}">${pinLabel}</button>` : ""}
        ${isDelegateCard ? `<button class="button compact ghost" data-action="archive-compact" data-id="${message.id}">Archive</button>` : ""}
        ${message.category === "ignore" ? `<button class="button compact ghost" data-action="restore-to-decide" data-id="${message.id}">Restore</button>` : ""}
      </div>
    </article>
  `;
}

function renderFyiRow(item) {
  return `
    <button class="fyi-row" data-open-message="${escapeHtml(item.id)}">
      <div class="fyi-row-top">
        ${channelBadge(item)}
        <span class="fyi-from">${escapeHtml(item.from)}</span>
      </div>
      <strong>${escapeHtml(item.summary)}</strong>
      <p>${escapeHtml(item.reason)}</p>
    </button>
  `;
}

function renderDrawer(message) {
  const hasSecurityFlag = message.flags && message.flags.some(f => f.kind === "security");
  const securityWarningHtml = hasSecurityFlag ? `
    <div class="security-warning-banner drawer-alert">
      <span class="warning-icon">⚠</span>
      <div>
        <strong>CRITICAL SECURITY ALERT: SUSPECTED PHISHING</strong>
        <p>This message has been flagged as a potential security risk. Do not click any links, enter any credentials, or comply with the requests in this email.</p>
      </div>
    </div>
  ` : "";

  return `
    <aside class="drawer ${hasSecurityFlag ? 'security-threat' : ''}" aria-label="Message detail">
      <div class="drawer-head">
        <div>
          <div class="drawer-channel-info">
            ${channelBadge(message)}
            ${message.channelName ? `<span class="channel-subname">· #${escapeHtml(message.channelName.replace('#', ''))}</span>` : ""}
          </div>
          <h2>${escapeHtml(message.summary)}</h2>
        </div>
        <button class="icon-button" data-action="close-drawer" aria-label="Close">x</button>
      </div>

      ${securityWarningHtml}

      <div class="drawer-meta">
        ${categoryBadge(message.category)}
        ${urgencyBadge(message.urgency)}
        <span>${escapeHtml(message.from)}</span>
        <span>${formatTime(message.timestamp)}</span>
      </div>

      <section class="drawer-section">
        <h3>Why</h3>
        <p>${escapeHtml(message.reason)}</p>
      </section>

      <section class="drawer-section">
        <h3>Source Evidence</h3>
        ${message.evidence.map(renderEvidence).join("")}
      </section>

      <section class="drawer-section">
        <h3>Draft Response</h3>
        <div class="draft-box">${message.draftedResponse ? escapeHtml(message.draftedResponse) : "<em>No draft response / handoff draft</em>"}</div>
        ${message.draftedResponse ? `<button class="button primary full" data-copy-response="${message.id}">Copy draft</button>` : ""}
      </section>

      <section class="drawer-section">
        <h3>Flags</h3>
        <div class="flag-stack">
          ${message.flags.length ? message.flags.map(renderDrawerFlag).join("") : "<p>No flags.</p>"}
        </div>
      </section>

      <section class="drawer-section">
        <h3>Original Message</h3>
        <div class="original-message">
          ${message.subject ? `<strong>${escapeHtml(message.subject)}</strong>` : ""}
          <p>${escapeHtml(message.body)}</p>
        </div>
      </section>

      <div class="drawer-actions">
        ${Object.keys(CATEGORY).map((category) => `
          <button class="button ${message.category === category ? "primary" : "ghost"}" data-set-category="${category}" data-id="${message.id}">
            ${CATEGORY[category].label}
          </button>
        `).join("")}
      </div>
    </aside>
    <button class="drawer-backdrop" data-action="close-drawer" aria-label="Close drawer"></button>
  `;
}

function renderEvidence(item) {
  return `
    <div class="evidence-box">
      <div class="evidence-top">
        <span class="claim-type-tag ${item.type}">${escapeHtml(item.type)}</span>
        ${sourcePills(item.sourceMessageIds)}
      </div>
      <strong>${escapeHtml(item.claim)}</strong>
      ${item.evidence.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
    </div>
  `;
}

function renderDrawerFlag(flag) {
  const isPinned = state.pinnedFlags.has(flag.id);
  const pinIcon = isPinned ? "★" : "☆";
  return `
    <button class="flag-row" data-pin-flag="${escapeHtml(flag.id)}" style="${isPinned ? 'border-color: var(--teal); background: var(--teal-soft);' : ''}">
      <div style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
        <span class="flag-chip ${escapeHtml(flag.severity)}">${escapeHtml(flag.label)}</span>
        <span style="font-size: 13px; font-weight: 900; color: var(--teal);">${pinIcon}</span>
      </div>
      ${flag.sourceMessageIds?.length ? `<small class="flag-src-hint">${flag.sourceMessageIds.slice(0, 4).map(id => `msg ${escapeHtml(String(id))}`).join(", ")}</small>` : ""}
    </button>
  `;
}


function renderPinnedFlag(flag) {
  return `
    <button class="pinned-flag" data-open-message="${escapeHtml(flag.sourceMessageIds[0])}">
      <span class="flag-chip ${escapeHtml(flag.severity)}">${escapeHtml(flag.label)}</span>
      <strong>${escapeHtml(flag.evidence[0] || flag.label)}</strong>
    </button>
  `;
}

function renderProfileModal() {
  return `
    <div class="profile-backdrop" data-action="close-profile">
      <section class="profile-modal" role="dialog" aria-modal="true" aria-label="Executive Profile">
        <header class="profile-modal-header">
          <h2>Executive Profile Settings</h2>
          <button class="button ghost icon-only" data-action="close-profile" aria-label="Close modal">&times;</button>
        </header>
        <form id="profile-form" class="profile-form">
          <div class="form-group">
            <label for="profile-name">Your Name</label>
            <input type="text" id="profile-name" name="name" value="${escapeHtml(state.profile.name)}" required placeholder="e.g. Arshad Patel" />
          </div>
          <div class="form-group">
            <label for="profile-company">Company Name</label>
            <input type="text" id="profile-company" name="company" value="${escapeHtml(state.profile.company)}" placeholder="e.g. Acme Corp" />
          </div>
          <div class="form-group">
            <label for="profile-assistant-name">Assistant Name</label>
            <input type="text" id="profile-assistant-name" name="assistantName" value="${escapeHtml(state.profile.assistantName)}" placeholder="e.g. HERALD, ATLAS, NEXUS" maxlength="20" />
            <span class="form-hint">This is how your assistant identifies itself.</span>
          </div>
          <div class="form-group">
            <label for="profile-voice-gender">Briefing Voice</label>
            <select id="profile-voice-gender" name="voiceGender">
              <option value="female" ${state.profile.voiceGender === "female" ? "selected" : ""}>Female — Natural English</option>
              <option value="male"   ${state.profile.voiceGender === "male" ? "selected" : ""}>Male — Natural English</option>
            </select>
            <span class="form-hint" id="voice-hint"></span>
          </div>
          <div class="form-group">
            <label for="profile-voice-speed">Briefing Speed</label>
            <select id="profile-voice-speed" name="voiceSpeed">
              <option value="1"   ${state.profile.voiceSpeed === 1 ? "selected" : ""}>1× — Normal</option>
              <option value="1.1" ${state.profile.voiceSpeed === 1.1 ? "selected" : ""}>1.1× — Gently faster</option>
              <option value="1.2" ${state.profile.voiceSpeed === 1.2 ? "selected" : ""}>1.2× — Slightly faster</option>
              <option value="1.3" ${state.profile.voiceSpeed === 1.3 ? "selected" : ""}>1.3× — Brisk</option>
              <option value="1.4" ${state.profile.voiceSpeed === 1.4 ? "selected" : ""}>1.4× — Fast</option>
              <option value="1.5" ${state.profile.voiceSpeed === 1.5 ? "selected" : ""}>1.5× — Maximum</option>
            </select>
          </div>
          <div class="form-group">
            <label for="profile-meeting-pref">Preferred Meeting Time</label>
            <select id="profile-meeting-pref" name="meetingPreference">
              <option value="mornings" ${state.profile.meetingPreference === "mornings" ? "selected" : ""}>Mornings (8 AM - 12 PM)</option>
              <option value="afternoons" ${state.profile.meetingPreference === "afternoons" ? "selected" : ""}>Afternoons (12 PM - 5 PM)</option>
              <option value="evenings" ${state.profile.meetingPreference === "evenings" ? "selected" : ""}>Evenings (5 PM - 8 PM)</option>
            </select>
          </div>
          <div class="form-group">
            <label for="profile-response-tone">Draft Response Tone</label>
            <select id="profile-response-tone" name="responseTone">
              <option value="direct" ${state.profile.responseTone === "direct" ? "selected" : ""}>Direct & Decisive</option>
              <option value="casual" ${state.profile.responseTone === "casual" ? "selected" : ""}>Casual & Friendly</option>
              <option value="diplomatic" ${state.profile.responseTone === "diplomatic" ? "selected" : ""}>Diplomatic & Softened</option>
            </select>
          </div>
          <div class="form-group appearance-section">
            <p class="appearance-label">Appearance</p>
            <div class="appearance-row">
              <div class="accent-swatches">
                ${["iris","blue","violet","emerald"].map(k => `
                  <button type="button" class="accent-swatch ${state.accentKey === k ? "active" : ""}"
                    data-accent="${k}" title="${ACCENT_NAMES[k]}" aria-label="${ACCENT_NAMES[k]}"
                    style="background: ${ACCENT_COLORS[k]}"></button>
                `).join("")}
              </div>
              <button type="button" class="button ghost mode-toggle-btn" data-action="toggle-dark-mode">
                ${state.darkMode
                  ? `<svg viewBox="0 0 24 24" width="16" height="16" fill="none"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="currentColor"/></svg> Dark Mode`
                  : `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg> Light Mode`}
              </button>
            </div>
          </div>
          <div class="form-actions">
            <button type="button" class="button ghost" data-action="close-profile">Cancel</button>
            <button type="submit" class="button primary">Save Profile</button>
          </div>
        </form>
      </section>
    </div>
  `;
}

function renderManageLanesModal() {
  const list = state.tempOwners || [];
  return `
    <div class="profile-backdrop" data-action="close-manage-lanes">
      <section class="profile-modal" style="width: min(680px, calc(100vw - 32px));" role="dialog" aria-modal="true" aria-label="Manage Delegation Lanes">
        <header class="profile-modal-header">
          <h2>Manage Delegation Lanes</h2>
          <button class="button ghost icon-only" data-action="close-manage-lanes" aria-label="Close modal">&times;</button>
        </header>
        <div class="lanes-editor-container">
          <p class="form-help-text">Configure each delegation lane. The <strong>background</strong> field tells the AI what this person handles — it's used when writing delegation emails to make them contextually accurate.</p>
          <form id="lanes-form" class="profile-form">
            <div class="lanes-list-inputs">
              ${list.map((owner) => `
                <div class="lane-input-block" data-id="${owner.id}">
                  <div class="lane-input-row">
                    <input type="text" name="owner-${owner.id}" value="${escapeHtml(owner.name)}" required placeholder="e.g. Head of Sales" />
                    <input type="email" name="owner-email-${owner.id}" value="${escapeHtml(owner.email || "")}" placeholder="e.g. sales@company.com" />
                    <button type="button" class="button ghost icon-only delete-lane-btn" data-delete-id="${owner.id}" title="Delete Lane">&times;</button>
                  </div>
                  <textarea name="owner-bg-${owner.id}" class="lane-background-input" rows="2" placeholder="What does this person handle? The AI uses this when writing delegation emails.">${escapeHtml(owner.background || "")}</textarea>
                </div>
              `).join("")}
            </div>
            <button type="button" class="button ghost full" id="add-lane-btn" style="margin-bottom: 12px;">+ Add New Person / Lane</button>
            <div class="form-actions">
              <button type="button" class="button ghost" data-action="close-manage-lanes">Cancel</button>
              <button type="submit" class="button primary">Save Lanes</button>
            </div>
          </form>
        </div>
      </section>
    </div>
  `;
}

function syncTempOwners() {
  if (!state.tempOwners) return;
  state.tempOwners.forEach((owner) => {
    const nameInput = app.querySelector(`input[name="owner-${owner.id}"]`);
    const emailInput = app.querySelector(`input[name="owner-email-${owner.id}"]`);
    const bgInput = app.querySelector(`textarea[name="owner-bg-${owner.id}"]`);
    if (nameInput) owner.name = nameInput.value.trim();
    if (emailInput) owner.email = emailInput.value.trim();
    if (bgInput) owner.background = bgInput.value.trim();
  });
}

function renderSendConfirmModal() {
  const { ownerName, ownerEmail, subject, body } = state.sendConfirm;
  const preview = body.length > 200 ? body.slice(0, 200) + "..." : body;
  return `
    <div class="profile-backdrop" data-action="cancel-send-confirm">
      <section class="profile-modal send-confirm-modal" role="dialog" aria-modal="true" aria-label="Confirm send email">
        <header class="profile-modal-header">
          <h2>Send Delegation Email?</h2>
          <button class="button ghost icon-only" data-action="cancel-send-confirm" aria-label="Cancel">&times;</button>
        </header>
        <div class="send-confirm-body">
          <div class="send-confirm-meta">
            <div class="send-confirm-row"><span>To</span><strong>${escapeHtml(ownerName)} &lt;${escapeHtml(ownerEmail)}&gt;</strong></div>
            <div class="send-confirm-row"><span>Subject</span><strong>${escapeHtml(subject)}</strong></div>
          </div>
          <div class="send-confirm-preview">
            <p class="send-confirm-preview-label">Email preview:</p>
            <pre class="send-confirm-preview-text">${escapeHtml(preview)}</pre>
          </div>
          <p class="send-confirm-note">This will be sent on your behalf. You can still cancel.</p>
          <div class="form-actions">
            <button class="button ghost" data-action="cancel-send-confirm">Cancel</button>
            <button class="button primary" data-action="confirm-send-email">Confirm &amp; Send &rarr;</button>
          </div>
        </div>
      </section>
    </div>
  `;
}

function renderPalette() {
  const results = searchResults();

  return `
    <div class="palette-backdrop" data-action="close-palette">
      <section class="palette" role="dialog" aria-modal="true" aria-label="Search">
        <input id="palette-input" value="${escapeHtml(state.query)}" placeholder="Search messages, flags, owners" autocomplete="off" />
        <div class="palette-results">
          ${results.length ? results.map((message) => `
            <button class="palette-result" data-open-message="${message.id}">
              <strong>${escapeHtml(message.summary)}</strong>
              <small>${escapeHtml(message.from)} · ${CATEGORY[message.category].label}</small>
            </button>
          `).join("") : emptyState("No matches.")}
        </div>
      </section>
    </div>
  `;
}

function bindEvents() {
  app.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      // Stop audio when leaving Brief tab; don't resume when switching back
      if (button.dataset.view !== "brief") stopAudio();
      state.view = button.dataset.view;
      render();
    });
  });

  app.querySelectorAll("[data-action='refresh']").forEach((button) => button.addEventListener("click", () => loadAnalysis({ force: true })));

  app.querySelectorAll("[data-action='apply-update']").forEach((button) => {
    button.addEventListener("click", () => {
      if (state.pendingAnalysis) {
        state.analysis = state.pendingAnalysis;
        localStorage.setItem("ceo_cached_analysis", JSON.stringify(state.analysis));
        state.pendingAnalysis = null;
        state.hasUpdate = false;
        applyAnalysisState();
        render();
        prepareBriefingAudio();
        toastMessage("Morning brief updated to latest.");
      }
    });
  });
  app.querySelectorAll("[data-action='open-palette']").forEach((button) => button.addEventListener("click", openPalette));
  app.querySelectorAll("[data-action='close-palette']").forEach((button) => button.addEventListener("click", closePalette));
  app.querySelectorAll("[data-action='close-drawer']").forEach((button) => button.addEventListener("click", closeDrawer));
  app.querySelectorAll("[data-action='open-profile']").forEach((button) => button.addEventListener("click", openProfile));
  app.querySelectorAll("[data-action='close-profile']").forEach((button) => button.addEventListener("click", closeProfile));

  // Accent picker swatches (live preview — no save needed, applied immediately)
  app.querySelectorAll(".accent-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.accent;
      if (!key) return;
      state.accentKey = key;
      localStorage.setItem("ceo_accent", key);
      applyTheme();
      // Update active state on swatches
      app.querySelectorAll(".accent-swatch").forEach(b => b.classList.toggle("active", b.dataset.accent === key));
    });
  });

  // Dark mode toggle
  app.querySelectorAll("[data-action='toggle-dark-mode']").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.darkMode = !state.darkMode;
      localStorage.setItem("ceo_dark", state.darkMode);
      applyTheme();
      render();
    });
  });

  // Audio control buttons
  app.querySelectorAll("[data-action='play-briefing']").forEach(btn =>
    btn.addEventListener("click", () => audio.playing ? stopAudio() : playBriefing())
  );
  app.querySelectorAll("[data-action='toggle-mute']").forEach(btn =>
    btn.addEventListener("click", toggleMute)
  );

  // Voice hint in profile modal — show exact voice name available on this device
  const voiceHint = app.querySelector("#voice-hint");
  const voiceSelect = app.querySelector("#profile-voice-gender");
  if (voiceHint && voiceSelect) {
    const updateHint = () => {
      const voice = getBestVoice(voiceSelect.value);
      voiceHint.textContent = voice ? `Voice: ${voice.name}` : "No matching voice on this device — will use system default.";
    };
    if (getEnglishVoices().length > 0) updateHint();
    else if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = updateHint;
    voiceSelect.addEventListener("change", updateHint);
  }

  // Prevent backdrop clicks when clicking inside modal / palette dialogs
  app.querySelectorAll(".profile-modal, .palette").forEach((el) => {
    el.addEventListener("click", (event) => {
      event.stopPropagation();
    });
  });

  const profileForm = app.querySelector("#profile-form");
  if (profileForm) {
    profileForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const formData = new FormData(profileForm);
      const name = formData.get("name").trim();
      const company = formData.get("company").trim();
      const meetingPreference = formData.get("meetingPreference");
      const responseTone = formData.get("responseTone");
      const assistantName = (formData.get("assistantName") || "").trim() || "HERALD";
      const voiceGender = formData.get("voiceGender") || "female";
      const voiceSpeed = parseFloat(formData.get("voiceSpeed") || "1");

      if (name) localStorage.setItem("ceo_name", name);
      localStorage.setItem("ceo_company", company);
      if (meetingPreference) localStorage.setItem("ceo_meeting_pref", meetingPreference);
      if (responseTone) localStorage.setItem("ceo_response_tone", responseTone);
      localStorage.setItem("ceo_assistant_name", assistantName);
      localStorage.setItem("ceo_voice_gender", voiceGender);
      localStorage.setItem("ceo_voice_speed", voiceSpeed);

      state.profile = { name, company, meetingPreference, responseTone, assistantName, voiceGender, voiceSpeed };
      state.profileOpen = false;
      toastMessage("Executive Profile updated!");
      render();
      // Invalidate intro & closing so they regenerate with the new name/assistant
      audio.introUrl = null;
      audio.closingUrl = null;
      if (state.analysis?.messages?.length) prepareBriefingAudio().catch(() => { });
    });
  }

  app.querySelectorAll("[data-action='open-manage-lanes']").forEach((button) => {
    button.addEventListener("click", () => {
      state.tempOwners = JSON.parse(JSON.stringify(state.owners));
      state.manageLanesOpen = true;
      render();
    });
  });

  app.querySelectorAll("[data-action='close-manage-lanes']").forEach((button) => {
    button.addEventListener("click", () => {
      state.manageLanesOpen = false;
      state.tempOwners = null;
      render();
    });
  });

  const addLaneBtn = app.querySelector("#add-lane-btn");
  if (addLaneBtn) {
    addLaneBtn.addEventListener("click", () => {
      syncTempOwners();
      state.tempOwners.push({
        id: "owner_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
        name: ""
      });
      render();
    });
  }

  app.querySelectorAll(".delete-lane-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      syncTempOwners();
      const deleteId = btn.dataset.deleteId;
      state.tempOwners = state.tempOwners.filter(o => o.id !== deleteId);
      render();
    });
  });

  const lanesForm = app.querySelector("#lanes-form");
  if (lanesForm) {
    lanesForm.addEventListener("submit", (event) => {
      event.preventDefault();
      syncTempOwners();

      const validOwners = state.tempOwners.filter(o => o.name.trim().length > 0);
      if (validOwners.length === 0) {
        toastMessage("Error: At least one delegation lane is required.");
        return;
      }

      const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      const badEmails = validOwners.filter(o => o.email && !emailRe.test(o.email.trim()));
      if (badEmails.length > 0) {
        toastMessage(`Fix invalid email for: ${badEmails.map(o => o.name || "unnamed lane").join(", ")}`);
        return;
      }

      const renameMap = new Map();
      const deletedNames = new Set();

      state.owners.forEach((oldOwner) => {
        const stillExists = validOwners.find(o => o.id === oldOwner.id);
        if (!stillExists) {
          deletedNames.add(oldOwner.name);
        }
      });

      validOwners.forEach((newOwner) => {
        const oldOwner = state.owners.find(o => o.id === newOwner.id);
        if (oldOwner && oldOwner.name !== newOwner.name) {
          renameMap.set(oldOwner.name, newOwner.name);
        }
      });

      if (state.analysis && state.analysis.messages) {
        state.analysis.messages.forEach((message) => {
          if (message.category === "delegate") {
            const currentOwner = message.suggestedOwner || "EA / Assistant";
            if (renameMap.has(currentOwner)) {
              message.suggestedOwner = renameMap.get(currentOwner);
            } else if (deletedNames.has(currentOwner)) {
              message.suggestedOwner = validOwners[0].name;
            }
          }
        });
      }

      state.owners = validOwners;
      localStorage.setItem("ceo_owners_v2", JSON.stringify(validOwners));
      state.manageLanesOpen = false;
      state.tempOwners = null;
      toastMessage("Board lanes updated successfully!");
      render();
    });
  }

  app.querySelectorAll("[data-open-message]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = button.dataset.openMessage;
      if (id) openMessage(id);
    });
  });

  app.querySelectorAll("[data-copy-response]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      copyDraft(button.dataset.copyResponse);
    });
  });

  app.querySelectorAll("[data-set-category]").forEach((button) => {
    button.addEventListener("click", () => updateCategory(button.dataset.id, button.dataset.setCategory));
  });

  app.querySelectorAll("[data-pin-flag]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      togglePinnedFlag(button.dataset.pinFlag);
    });
  });

  app.querySelectorAll("[data-pin-first-flag]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      pinFirstFlag(button.dataset.pinFirstFlag);
    });
  });

  // Preservation of response draft edits in textarea
  app.querySelectorAll("textarea[data-draft-textarea]").forEach((textarea) => {
    textarea.addEventListener("input", () => {
      const id = textarea.dataset.draftTextarea;
      const message = getMessage(id);
      if (message) {
        message.draftedResponse = textarea.value;

        const savedDrafts = JSON.parse(localStorage.getItem("ceo_drafted_responses") || "{}");
        savedDrafts[id] = textarea.value;
        localStorage.setItem("ceo_drafted_responses", JSON.stringify(savedDrafts));

        const chosenOptions = JSON.parse(localStorage.getItem("ceo_chosen_options") || "{}");
        delete chosenOptions[id];
        localStorage.setItem("ceo_chosen_options", JSON.stringify(chosenOptions));

        const card = textarea.closest(".decision-card");
        if (card) {
          card.querySelectorAll(".option-btn.selected").forEach((btn) => {
            btn.classList.remove("selected");
            const check = btn.querySelector(".option-check-icon");
            if (check) check.remove();
          });
        }
      }
    });
  });

  // Suggested actions (Option buttons) in Decision Queue — with toggle deselection
  app.querySelectorAll(".option-btn").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = btn.dataset.id;
      const template = btn.dataset.setDraft;
      const label = btn.dataset.label;
      const message = getMessage(id);
      if (message) {
        const chosenOptions = JSON.parse(localStorage.getItem("ceo_chosen_options") || "{}");
        const alreadySelected = chosenOptions[id] === label;

        if (alreadySelected) {
          // --- Deselect: clear chosen option and reset draft ---
          delete chosenOptions[id];
          localStorage.setItem("ceo_chosen_options", JSON.stringify(chosenOptions));

          // Restore original AI-generated draft (remove user override)
          const savedDrafts = JSON.parse(localStorage.getItem("ceo_drafted_responses") || "{}");
          delete savedDrafts[id];
          localStorage.setItem("ceo_drafted_responses", JSON.stringify(savedDrafts));

          // Restore the original AI-generated draft from cache
          const originalDraft = state.originalDrafts[id] ?? "";
          message.draftedResponse = originalDraft;

          const textarea = app.querySelector(`textarea[data-draft-textarea="${id}"]`);
          if (textarea) textarea.value = originalDraft;

          toastMessage("Selection cleared — draft reset to AI suggestion");
        } else {
          // --- Select: apply chosen option draft ---
          message.draftedResponse = template;

          const textarea = app.querySelector(`textarea[data-draft-textarea="${id}"]`);
          if (textarea) textarea.value = template;

          const savedDrafts = JSON.parse(localStorage.getItem("ceo_drafted_responses") || "{}");
          savedDrafts[id] = template;
          localStorage.setItem("ceo_drafted_responses", JSON.stringify(savedDrafts));

          chosenOptions[id] = label;
          localStorage.setItem("ceo_chosen_options", JSON.stringify(chosenOptions));

          toastMessage("Response draft updated with option");
        }

        render();
      }
    });
  });

  // Archive decision action (Decide cards)
  app.querySelectorAll("[data-action='archive-decision']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = button.dataset.id;
      updateCategory(id, "ignore");
      toastMessage("Decision archived — moved to Ignore");
    });
  });

  // Archive compact card action (Delegate cards)
  app.querySelectorAll("[data-action='archive-compact']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = button.dataset.id;
      updateCategory(id, "ignore");
      toastMessage("Archived — moved to Ignore");
    });
  });

  // Restore ignored card back to Decide
  app.querySelectorAll("[data-action='restore-to-decide']").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const id = button.dataset.id;
      updateCategory(id, "decide");
      toastMessage("Restored — moved back to Decide");
    });
  });

  // Delegation email: generate with AI
  app.querySelectorAll("[data-generate-email]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      generateEmailDraft(btn.dataset.generateEmail, btn.dataset.ownerName, btn.dataset.ownerEmail, btn.dataset.ownerBackground || "");
    });
  });

  // Delegation email: persist textarea edits to localStorage
  app.querySelectorAll("textarea[data-email-textarea]").forEach((textarea) => {
    textarea.addEventListener("input", () => {
      saveEmailDraft(textarea.dataset.emailTextarea, textarea.value);
    });
  });

  // Delegation email: copy draft to clipboard
  app.querySelectorAll("[data-copy-email]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const textarea = app.querySelector(`textarea[data-email-textarea="${btn.dataset.copyEmail}"]`);
      const text = textarea ? textarea.value : getSavedEmailDraft(btn.dataset.copyEmail) || "";
      navigator.clipboard.writeText(text).then(() => toastMessage("Email draft copied"));
    });
  });

  // Delegation email: send button → open confirmation modal
  app.querySelectorAll("[data-send-email]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      const messageId = btn.dataset.sendEmail;
      const textarea = app.querySelector(`textarea[data-email-textarea="${messageId}"]`);
      const body = textarea ? textarea.value : getSavedEmailDraft(messageId) || "";
      state.sendConfirm = {
        messageId,
        ownerName: btn.dataset.ownerName,
        ownerEmail: btn.dataset.ownerEmail,
        subject: btn.dataset.emailSubject,
        body
      };
      render();
    });
  });

  // Send confirm modal: Cancel
  app.querySelectorAll("[data-action='cancel-send-confirm']").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.sendConfirm = null;
      render();
    });
  });

  // Send confirm modal: Confirm & Send
  const confirmSendBtn = app.querySelector("[data-action='confirm-send-email']");
  if (confirmSendBtn) {
    confirmSendBtn.addEventListener("click", async () => {
      const { messageId, ownerName, ownerEmail, subject, body } = state.sendConfirm;
      confirmSendBtn.disabled = true;
      confirmSendBtn.textContent = "Sending...";

      try {
        const res = await fetch("/api/send-email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ to: ownerEmail, subject, body, fromName: state.profile.name || "CEO" })
        });
        const data = await res.json();

        if (data.fallback) {
          // SMTP not configured — open mailto: instead
          const mailtoUrl = `mailto:${encodeURIComponent(ownerEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
          window.open(mailtoUrl, "_blank");
          const opened = JSON.parse(localStorage.getItem("ceo_delegation_email_draft_opened") || "{}");
          opened[messageId] = true;
          localStorage.setItem("ceo_delegation_email_draft_opened", JSON.stringify(opened));
          toastMessage(`Email draft opened for ${ownerName}`);
        } else if (data.sent) {
          const sent = JSON.parse(localStorage.getItem("ceo_delegation_email_sent") || "{}");
          sent[messageId] = true;
          localStorage.setItem("ceo_delegation_email_sent", JSON.stringify(sent));
          toastMessage(`Email sent to ${ownerName}`);
        } else {
          throw new Error(data.error || "Email was not sent");
        }

      } catch (err) {
        toastMessage("Send failed — check server logs");
      }

      state.sendConfirm = null;
      render();
    });
  }

  bindDragAndDrop();

  bindTouchGestures();
  bindPaletteInput();
}

function bindDragAndDrop() {
  app.querySelectorAll("[draggable='true']").forEach((card) => {
    card.addEventListener("dragstart", (event) => {
      state.draggingId = card.dataset.messageId;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", state.draggingId);
      card.classList.add("dragging");
    });

    card.addEventListener("dragend", () => {
      state.draggingId = null;
      card.classList.remove("dragging");
      app.querySelectorAll(".drag-over").forEach((node) => node.classList.remove("drag-over"));
    });
  });

  app.querySelectorAll("[data-drop-category]").forEach((zone) => {
    zone.addEventListener("dragover", allowDrop);
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      updateCategory(draggedId(event), zone.dataset.dropCategory);
    });
  });

  app.querySelectorAll("[data-drop-owner]").forEach((zone) => {
    zone.addEventListener("dragover", allowDrop);
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      const id = draggedId(event);
      const message = getMessage(id);
      if (!message) return;
      message.category = "delegate";
      message.suggestedOwner = zone.dataset.dropOwner;
      removeFromDecisionOrder(id);
      toastMessage(`Delegated to ${zone.dataset.dropOwner}`);
      render();
    });
  });

  app.querySelectorAll("[data-decision-target]").forEach((target) => {
    target.addEventListener("dragover", allowDrop);
    target.addEventListener("drop", (event) => {
      event.preventDefault();
      const fromId = draggedId(event);
      const toId = target.dataset.decisionTarget;
      moveDecisionBefore(fromId, toId);
    });
  });

  const list = app.querySelector("[data-drop-decision-list]");
  if (list) {
    list.addEventListener("dragover", allowDrop);
    list.addEventListener("drop", (event) => {
      event.preventDefault();
      const id = draggedId(event);
      updateCategory(id, "decide", { silent: true });
      if (!state.decisionOrder.includes(id)) state.decisionOrder.push(id);
      render();
    });
  }
}

function allowDrop(event) {
  event.preventDefault();
  event.currentTarget.classList.add("drag-over");
}

function draggedId(event) {
  return event.dataTransfer.getData("text/plain") || state.draggingId;
}

function bindTouchGestures() {
  app.querySelectorAll("[data-message-id]").forEach((card) => {
    let startX = 0;
    let startY = 0;
    let pressTimer;

    card.addEventListener("touchstart", (event) => {
      startX = event.changedTouches[0].clientX;
      startY = event.changedTouches[0].clientY;

      // Touch long press to open drawer (600ms)
      pressTimer = window.setTimeout(() => {
        openMessage(card.dataset.messageId);
      }, 600);
    }, { passive: true });

    card.addEventListener("touchmove", (event) => {
      const dx = event.changedTouches[0].clientX - startX;
      const dy = event.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        clearTimeout(pressTimer);
      }
    }, { passive: true });

    card.addEventListener("touchend", (event) => {
      clearTimeout(pressTimer);
      const dx = event.changedTouches[0].clientX - startX;
      const dy = event.changedTouches[0].clientY - startY;
      if (Math.abs(dx) < 90 || Math.abs(dx) < Math.abs(dy) * 1.4) return;

      // Swipe right to delegate, swipe left to ignore
      updateCategory(card.dataset.messageId, dx > 0 ? "delegate" : "ignore");
    }, { passive: true });
  });
}

function bindPaletteInput() {
  const input = document.getElementById("palette-input");
  if (!input) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener("input", () => {
    state.query = input.value;
    render();
  });
}

function bindGlobalKeys() {
  document.addEventListener("keydown", (event) => {
    const activeTag = document.activeElement?.tagName?.toLowerCase();
    const isTyping = activeTag === "input" || activeTag === "textarea";

    if (event.key === "Escape") {
      if (state.paletteOpen) closePalette();
      else if (state.profileOpen) closeProfile();
      else if (state.manageLanesOpen) {
        state.manageLanesOpen = false;
        state.tempOwners = null;
        render();
      }
      else if (state.selectedId) closeDrawer();
      return;
    }

    if (event.key === "/" && !isTyping) {
      event.preventDefault();
      openPalette();
      return;
    }

    if (isTyping || !state.selectedId) return;

    const key = event.key.toLowerCase();
    if (key === "d") updateCategory(state.selectedId, "decide");
    if (key === "g") updateCategory(state.selectedId, "delegate");
    if (key === "i") updateCategory(state.selectedId, "ignore");
    if (key === "p") pinFirstFlag(state.selectedId);
    if (key === "c") copyDraft(state.selectedId);
  });
}

function openPalette() {
  state.paletteOpen = true;
  state.query = "";
  render();
}

function closePalette() {
  state.paletteOpen = false;
  state.query = "";
  render();
}

function openProfile() {
  state.profileOpen = true;
  render();
}

function closeProfile() {
  state.profileOpen = false;
  render();
}

function openMessage(id) {
  state.selectedId = String(id);
  state.paletteOpen = false;
  render();
}

function closeDrawer() {
  state.selectedId = null;
  render();
}

function updateCategory(id, category, options = {}) {
  const message = getMessage(id);
  if (!message || !CATEGORY[category]) return;

  message.category = category;
  if (category === "decide") {
    if (!state.decisionOrder.includes(message.id)) state.decisionOrder.push(message.id);
  } else {
    removeFromDecisionOrder(message.id);
  }

  if (category === "delegate" && !message.suggestedOwner) {
    message.suggestedOwner = "EA / Assistant";
  }

  // Persist category override and order
  const overrides = JSON.parse(localStorage.getItem("ceo_message_categories") || "{}");
  overrides[id] = category;
  localStorage.setItem("ceo_message_categories", JSON.stringify(overrides));
  localStorage.setItem("ceo_decision_order", JSON.stringify(state.decisionOrder));

  if (!options.silent) toastMessage(`Moved to ${CATEGORY[category].label}`);
  render();
}

function moveDecisionBefore(fromId, toId) {
  const message = getMessage(fromId);
  if (!message) return;
  message.category = "decide";

  const nextOrder = state.decisionOrder.filter((id) => id !== fromId);
  const targetIndex = nextOrder.indexOf(toId);
  if (targetIndex === -1) nextOrder.push(fromId);
  else nextOrder.splice(targetIndex, 0, fromId);

  state.decisionOrder = nextOrder;

  // Persist category override and custom order
  const overrides = JSON.parse(localStorage.getItem("ceo_message_categories") || "{}");
  overrides[fromId] = "decide";
  localStorage.setItem("ceo_message_categories", JSON.stringify(overrides));
  localStorage.setItem("ceo_decision_order", JSON.stringify(state.decisionOrder));

  toastMessage("Decision priority updated");
  render();
}

function removeFromDecisionOrder(id) {
  state.decisionOrder = state.decisionOrder.filter((item) => item !== id);
}

async function copyDraft(id) {
  const message = getMessage(id);
  if (!message) return;

  try {
    await navigator.clipboard.writeText(message.draftedResponse);
    toastMessage("Draft copied");
  } catch {
    toastMessage("Draft ready in detail panel");
  }
}

function togglePinnedFlag(flagId) {
  if (state.pinnedFlags.has(flagId)) {
    state.pinnedFlags.delete(flagId);
    toastMessage("Flag unpinned");
  } else {
    state.pinnedFlags.add(flagId);
    toastMessage("Flag pinned");
  }
  localStorage.setItem("ceo_pinned_flags", JSON.stringify([...state.pinnedFlags]));
  render();
}

function pinFirstFlag(id) {
  const message = getMessage(id);
  if (!message || !message.flags.length) {
    toastMessage("No flag to pin");
    return;
  }
  const flagId = message.flags[0].id;
  if (state.pinnedFlags.has(flagId)) {
    state.pinnedFlags.delete(flagId);
    toastMessage("Flag unpinned");
  } else {
    state.pinnedFlags.add(flagId);
    toastMessage("Flag pinned");
  }
  localStorage.setItem("ceo_pinned_flags", JSON.stringify([...state.pinnedFlags]));
  render();
}

function toastMessage(message) {
  toast.textContent = message;
  toast.classList.add("show");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => toast.classList.remove("show"), 1800);
}

init();

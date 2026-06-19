function liveStats() {
  const stats = { decide: 0, delegate: 0, ignore: 0, critical: 0, risks: 0, conflicts: 0 };
  state.analysis.messages.forEach((message) => {
    stats[message.category] += 1;
    if (message.urgency === "critical") stats.critical += 1;
    
    // Risks are count of high/critical severity flags in non-ignored messages
    if (message.category !== "ignore" && message.flags.some((flag) => ["critical", "high"].includes(flag.severity))) {
      stats.risks += 1;
    } else if (message.category === "ignore" && message.flags.some((flag) => flag.kind === "security")) {
      stats.risks += 1; // Always track security risks
    }
  });
  stats.conflicts = state.analysis.briefing.conflicts ? state.analysis.briefing.conflicts.length : 0;
  return stats;
}

function isMessagePinned(message) {
  if (!message || !message.flags || !message.flags.length) return false;
  return message.flags.some((flag) => state.pinnedFlags.has(flag.id));
}

function sortMessages(list) {
  return [...list].sort((a, b) => {
    const aPinned = isMessagePinned(a);
    const bPinned = isMessagePinned(b);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;
    return sortByUrgency(a, b);
  });
}

function orderedDecisions() {
  const decisions = state.analysis.messages.filter((message) => message.category === "decide");
  const byId = Object.fromEntries(decisions.map((message) => [message.id, message]));
  const ordered = state.decisionOrder.map((id) => byId[id]).filter(Boolean);
  const missing = decisions.filter((message) => !state.decisionOrder.includes(message.id)).sort(sortByUrgency);
  const combined = [...ordered, ...missing];
  return combined.sort((a, b) => {
    const aPinned = isMessagePinned(a);
    const bPinned = isMessagePinned(b);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;
    return 0;
  });
}

function delegatedMessages() {
  const delegated = state.analysis.messages.filter((message) => message.category === "delegate");
  return sortMessages(delegated);
}

function suppressedMessages() {
  return state.analysis.messages
    .filter((message) => message.category === "ignore" && !message.flags.some((flag) => flag.kind === "personal"));
}

function currentRisks() {
  const risks = [...state.analysis.briefing.risks];
  risks.sort((a, b) => {
    const aPinned = state.pinnedFlags.has(a.id);
    const bPinned = state.pinnedFlags.has(b.id);
    if (aPinned && !bPinned) return -1;
    if (!aPinned && bPinned) return 1;
    return 0;
  });
  return risks;
}

function pinnedFlags() {
  return state.analysis.messages
    .flatMap((message) => message.flags)
    .filter((flag) => state.pinnedFlags.has(flag.id));
}

function briefItemFromMessage(message) {
  return {
    messageId: message.id,
    title: message.summary,
    summary: message.reason,
    urgency: message.urgency,
    channel: message.channel || "",
    sourceMessageIds: [message.id, ...message.relatedMessageIds]
  };
}

function searchResults() {
  const query = state.query.trim().toLowerCase();
  if (!query) return state.analysis.messages.slice(0, 8);

  return state.analysis.messages
    .filter((message) => {
      const haystack = [
        message.summary,
        message.reason,
        message.from,
        message.body,
        message.suggestedOwner,
        ...message.flags.map((flag) => flag.label)
      ].join(" ").toLowerCase();
      return haystack.includes(query);
    })
    .slice(0, 10);
}

function getSelectedMessage() {
  return state.selectedId ? getMessage(state.selectedId) : null;
}

function getMessage(id) {
  return state.analysis?.messages.find((message) => message.id === String(id));
}

function sortByUrgency(a, b) {
  return (URGENCY_RANK[b.urgency] || 0) - (URGENCY_RANK[a.urgency] || 0);
}

function categoryBadge(category) {
  return `<span class="category-badge ${CATEGORY[category].tone}">${CATEGORY[category].label}</span>`;
}

function urgencyBadge(urgency) {
  return `<span class="urgency-badge ${escapeHtml(urgency)}">${escapeHtml(urgency)}</span>`;
}

function channelBadge(message) {
  const channel = String(message.channel).toLowerCase();
  let icon = "";
  if (channel === "slack") {
    icon = `<svg class="channel-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2447.6 2452.5" width="12" height="12"><path fill="#36c5f0" d="m897.4 0c-135.3.1-244.8 109.9-244.7 245.2-.1 135.3 109.5 245.1 244.8 245.2h244.8v-245.1c.1-135.3-109.5-245.1-244.9-245.3.1 0 .1 0 0 0m0 654h-652.6c-135.3.1-244.9 109.9-244.8 245.2-.2 135.3 109.4 245.1 244.7 245.3h652.7c135.3-.1 244.9-109.9 244.8-245.2.1-135.4-109.5-245.2-244.8-245.3z"/><path fill="#2eb67d" d="m2447.6 899.2c.1-135.3-109.5-245.1-244.8-245.2-135.3.1-244.9 109.9-244.8 245.2v245.3h244.8c135.3-.1 244.9-109.9 244.8-245.3zm-652.7 0v-654c.1-135.2-109.4-245-244.7-245.2-135.3.1-244.9 109.9-244.8 245.2v654c-.2 135.3 109.4 245.1 244.7 245.3 135.3-.1 244.9-109.9 244.8-245.3z"/><path fill="#ecb22e" d="m1550.1 2452.5c135.3-.1 244.9-109.9 244.8-245.2.1-135.3-109.5-245.1-244.8-245.2h-244.8v245.2c-.1 135.2 109.5 245 244.8 245.2zm0-654.1h652.7c135.3-.1 244.9-109.9 244.8-245.2.2-135.3-109.4-245.1-244.7-245.3h-652.7c-135.3.1-244.9 109.9-244.8 245.2-.1 135.4 109.4 245.2 244.7 245.3z"/><path fill="#e01e5a" d="m0 1553.2c-.1 135.3 109.5 245.1 244.8 245.2 135.3-.1 244.9-109.9 244.8-245.2v-245.2h-244.8c-135.3.1-244.9 109.9-244.8 245.2zm652.7 0v654c-.2 135.3 109.4 245.1 244.7 245.3 135.3-.1 244.9-109.9 244.8-245.2v-653.9c.2-135.3-109.4-245.1-244.7-245.3-135.4 0-244.9 109.8-244.8 245.1 0 0 0 .1 0 0"/></svg>`;
  } else if (channel === "whatsapp") {
    icon = `<svg class="channel-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" fill="currentColor" width="12" height="12"><path d="M380.9 97.1C339 55.1 283.2 32 223.9 32c-122.4 0-222 99.6-222 222 0 39.1 10.2 77.3 29.6 111L0 480l117.7-30.9c32.4 17.7 68.9 27 106.1 27h.1c122.3 0 224.1-99.6 224.1-222 0-59.3-25.2-115-67.1-157zm-157 341.6c-33.2 0-65.7-8.9-94-25.7l-6.7-4-69.8 18.3L72 359.2l-4.4-7c-18.5-29.4-28.2-63.3-28.2-98.2 0-101.7 82.8-184.5 184.6-184.5 49.3 0 95.6 19.2 130.4 54.1 34.8 34.9 56.2 81.2 56.1 130.5 0 101.8-84.9 184.6-186.6 184.6zm101.2-138.2c-5.5-2.8-32.8-16.2-37.9-18-5.1-1.9-8.8-2.8-12.5 2.8-3.7 5.6-14.3 18-17.6 21.8-3.2 3.7-6.5 4.2-12 1.4-32.6-16.3-54-29.1-75.5-66-5.7-9.8 5.7-9.1 16.3-30.3 1.8-3.7.9-6.9-.5-9.7-1.4-2.8-12.5-30.1-17.1-41.2-4.5-10.8-9.1-9.3-12.5-9.5-3.2-.2-6.9-.2-10.6-.2-3.7 0-9.7 1.4-14.8 6.9-5.1 5.6-19.4 19-19.4 46.3 0 27.3 19.9 53.7 22.6 57.4 2.8 3.7 39.1 59.7 94.8 83.8 35.2 15.2 49 16.5 66.6 13.9 10.7-1.6 32.8-13.4 37.4-26.4 4.6-13 4.6-24.1 3.2-26.4-1.3-2.5-5-3.9-10.5-6.6z"/></svg>`;
  } else {
    icon = `<svg class="channel-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" width="12" height="12"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>`;
  }
  return `<span class="channel-badge ${channel}">${icon} <span>${escapeHtml(message.channel)}</span></span>`;
}

function flagChips(flags) {
  if (!flags.length) return "";
  return `<div class="flag-chips">${flags.map((flag) => `<span class="flag-chip ${escapeHtml(flag.severity)}">${escapeHtml(flag.label)}</span>`).join("")}</div>`;
}

function sourcePills(ids = []) {
  const uniqueIds = [...new Set(ids.filter(Boolean).map(String))];
  if (!uniqueIds.length) return "";
  return `<span class="source-pills">${uniqueIds.slice(0, 4).map((id) => `<button class="source-pill" data-open-message="${escapeHtml(id)}">src ${escapeHtml(id)}</button>`).join("")}</span>`;
}

function emptyState(text) {
  return `<div class="empty-state">${escapeHtml(text)}</div>`;
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(value) {
  const name = (state.profile && state.profile.name) ? state.profile.name.trim() : "";
  const firstName = name.split(/\s+/)[0] || "CEO";

  const personalized = String(value ?? "")
    // Replace "the CEO's" / "The CEO's" → "Arshad's" (drop the article)
    .replace(/\bthe CEO's\b/gi, firstName + "'s")
    // Replace "the CEO [noun]" / "CEO [noun]" → "Arshad's [noun]" (possessive)
    .replace(/\b(?:the\s+)?CEO\s+(involvement|approval|action|decision|input|sign-off|review|presence|authorization|confirmation|attention|direction|consent|feedback|response|oversight|permission|participation)\b/gi, firstName + "'s $1")
    // Replace "the CEO" / "The CEO" → "Arshad" (drop the article)
    .replace(/\bthe CEO\b/gi, firstName)
    // Replace bare "CEO's" / "CEO" in case the article wasn't there
    .replace(/\bCEO's\b/gi, firstName + "'s")
    .replace(/\bCEO\b/gi, firstName)
    .replace(/\{boss\}/gi, firstName || "Boss");

  return personalized
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

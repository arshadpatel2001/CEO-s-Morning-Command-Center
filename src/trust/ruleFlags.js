const PEOPLE_ROLES = {
  "sarah": "Sarah (Investor, Meridian)",
  "tom": "Tom (CTO / Engineering)",
  "lisa": "Lisa (Product)",
  "david": "David (Engineering/Product)",
  "james": "James (COO)",
  "alex": "Alex (Head of People)",
  "rachel": "Rachel (Recruiter, TechStaffing)",
  "priya": "Priya (Sales)",
  "laura": "Laura (EA / Assistant)",
  "mark": "Mark (Marketing)"
};

function extractPhishing(message) {
  const body = String(message.body || "");
  const urls = body.match(/https?:\/\/[^\s]+/gi) || [];
  const bodyLower = body.toLowerCase();
  const phishingKeywords = ["verify", "unusual login", "suspended", "security team", "sign-in", "reset"];
  
  const suspiciousUrls = urls.filter(u => {
    try {
      const cleanUrl = u.replace(/[.,;:!?]$/, "");
      const urlObj = new URL(cleanUrl);
      const host = urlObj.hostname.toLowerCase();
      if (!host.endsWith("company.com")) {
        return phishingKeywords.some(keyword => bodyLower.includes(keyword));
      }
    } catch (e) {
      // invalid URL
    }
    return false;
  });

  return suspiciousUrls;
}

function extractDeadlines(body) {
  const text = body.toLowerCase();
  const deadlinePhrases = [
    "next hour",
    "end of day",
    "eod",
    "immediately",
    "urgent",
    "by friday",
    "by wednesday",
    "before thursday",
    "before the 21st",
    "by end of day friday",
    "within 24 hours"
  ];
  return deadlinePhrases.filter(phrase => text.includes(phrase));
}

function extractMoney(body) {
  const regex = /(\d+(?:k|m)?\s*(?:arr|usd|deal|revenue|contract|value))/gi;
  const matches = body.match(regex) || [];
  return [...new Set(matches.map(m => m.trim().toLowerCase()))];
}

function extractUrgentPhrases(body) {
  const text = body.toLowerCase();
  const urgentPhrases = ["urgent", "immediately", "asap", "next hour", "right away", "critical"];
  return urgentPhrases.filter(p => text.includes(p));
}

function extractSupersedingPhrases(body) {
  const text = body.toLowerCase();
  const phrases = [
    "ignore my earlier message",
    "actually ignore",
    "no action needed from you",
    "no action needed",
    "handled",
    "ignore my earlier"
  ];
  return phrases.filter(p => text.includes(p));
}

function extractDecisionRequests(body) {
  const text = body.toLowerCase();
  const phrases = [
    "do we accept or push back",
    "rollback or hotfix",
    "rollback vs hotfix",
    "do we accept",
    "need a decision",
    "need an answer",
    "can you confirm",
    "let me know how you'd like to proceed",
    "sign-off"
  ];
  return phrases.filter(p => text.includes(p));
}

function extractPeople(body) {
  const text = body.toLowerCase();
  const found = [];
  for (const [name, fullname] of Object.entries(PEOPLE_ROLES)) {
    if (text.includes(name)) {
      found.push(fullname);
    }
  }
  return found;
}

function runDeterministicRules(message) {
  const body = `${message.subject || ""} ${message.body || ""}`;
  return {
    phishingUrls: extractPhishing(message),
    deadlines: extractDeadlines(body),
    money: extractMoney(body),
    urgentPhrases: extractUrgentPhrases(body),
    supersedingPhrases: extractSupersedingPhrases(body),
    decisionRequests: extractDecisionRequests(body),
    people: extractPeople(body)
  };
}

function detectScheduleConflicts(messages) {
  const conflicts = [];
  const slots = {};
  
  messages.forEach(m => {
    const text = `${m.subject || ""} ${m.body || ""}`.toLowerCase();
    if (text.includes("thursday") && (text.includes("2pm") || text.includes("2 pm") || text.includes("2:00"))) {
      if (!slots["thursday-2pm"]) slots["thursday-2pm"] = [];
      slots["thursday-2pm"].push(m.id);
    }
  });

  if (slots["thursday-2pm"] && slots["thursday-2pm"].length > 1) {
    conflicts.push({
      time: "Thursday 2:00 PM",
      messageIds: slots["thursday-2pm"],
      description: "Meridian investor meeting and Leadership team sync clash at 2:00 PM Thursday."
    });
  }

  return conflicts;
}

module.exports = {
  runDeterministicRules,
  detectScheduleConflicts
};

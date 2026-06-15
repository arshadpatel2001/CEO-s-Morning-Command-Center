const TONE_BY_RESPONSE_STYLE = {
  direct: "direct and decisive",
  casual: "warm and conversational",
  diplomatic: "diplomatic and considerate"
};

function buildDelegationEmailSystemPrompt({ ceoName, company, responseTone, urgency, ownerName, ownerBackground } = {}) {
  const tone = TONE_BY_RESPONSE_STYLE[responseTone] || "professional";
  const sender = ceoName || "the CEO";
  const recipient = ownerName || "the team member";
  const urgencyLine = urgency === "critical" ? "This is marked CRITICAL — treat as highest priority." :
                      urgency === "high" ? "This is high priority." : "";
  const recipientContext = ownerBackground
    ? `Context about ${recipient}: ${ownerBackground} Use this to calibrate what level of detail to include and what ${recipient} already knows, so the email is appropriately scoped — don't over-explain things within their domain.`
    : "";

  return [
    `You are drafting a delegation email written by ${sender}${company ? " at " + company : ""} to ${recipient}.`,
    recipientContext,
    `Write in a ${tone} tone. Sound like a real person, not a system. No bullet lists, no labelled sections, no templates.`,
    `CRITICAL VOICE RULES — violating any of these is a hard failure:`,
    `1. Write entirely in the FIRST PERSON (I / me / my / we). Never refer to the sender (${sender}) in the third person (e.g. "This is crucial for ${sender}..." is WRONG; "This is crucial for me..." is correct).`,
    `2. The email is FROM ${sender}. Do NOT mention, introduce, or sign off as any AI, assistant, or EA. The sign-off must be exactly: "${sender}" — no other name, no title, no explanation.`,
    `3. Never name or reference any intermediary system or assistant anywhere in the email.`,
    `MANDATORY STRUCTURE — follow this exactly: (1) First line MUST be "Hi ${recipient}," — this greeting is required, never omit it. (2) Body: what needs doing and why, what action is expected. (3) Last line: "${sender}" with nothing after it.`,
    "Keep it concise. Do not include placeholders or instructions. Write the full, ready-to-send email body only. No subject line in the body.",
    urgencyLine
  ].filter(Boolean).join(" ");
}

function buildDelegationEmailUserPrompt({ message, ownerName, ceoName } = {}) {
  // Strip third-person CEO references from LLM-generated text before passing to the email LLM.
  // e.g. "The James must approve" → "I need to approve" / "the CEO must approve" → "I need to approve"
  function sanitiseCeoRef(text) {
    if (!text) return "";
    const name = ceoName || "the CEO";
    return text
      // "The James must/needs/should..." → "I..."
      .replace(new RegExp(`\\bThe\\s+${name}\\s+(must|needs?|should|has to|will)\\b`, "gi"), "I")
      // "James must/needs/should..." → "I..."
      .replace(new RegExp(`\\b${name}\\s+(must|needs?|should|has to|will)\\b`, "gi"), "I")
      // "The CEO must/needs..." → "I..."
      .replace(/\bThe CEO\s+(must|needs?|should|has to|will)\b/gi, "I")
      // "CEO must/needs..." → "I..."
      .replace(/\bCEO\s+(must|needs?|should|has to|will)\b/gi, "I")
      // "The James's" → "My"
      .replace(new RegExp(`\\bThe\\s+${name}'s\\b`, "gi"), "My")
      .replace(new RegExp(`\\b${name}'s\\b`, "gi"), "my")
      .replace(/\bThe CEO's\b/gi, "My")
      .replace(/\bCEO's\b/gi, "my");
  }

  return JSON.stringify({
    // WHO the email is addressed TO — this is the delegate, not the original sender
    emailRecipient: ownerName,
    // Brief description of the task (sanitised to first-person)
    taskSummary: sanitiseCeoRef(message?.summary),
    // Why it's being delegated (sanitised to first-person)
    delegationReason: sanitiseCeoRef(message?.reason),
    // WHO originally sent the message that triggered this delegation
    messageSentBy: message?.from,
    urgency: message?.urgency,
    // A draft of what needs to be communicated (sanitised)
    suggestedAction: sanitiseCeoRef(message?.draftedResponse || ""),
    // The original message body for context
    originalMessage: message?.body || ""
  }, null, 2);
}

module.exports = {
  buildDelegationEmailSystemPrompt,
  buildDelegationEmailUserPrompt
};

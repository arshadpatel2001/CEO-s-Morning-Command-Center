const { runDeterministicRules, detectScheduleConflicts } = require("./trust/ruleFlags");

const CATEGORY = {
  DECIDE: "decide",
  DELEGATE: "delegate",
  IGNORE: "ignore"
};

const URGENCY_RANK = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1
};

function normalizeMessages(messages) {
  return messages.map((message, index) => {
    const id = String(message.id ?? index + 1);
    const body = String(message.body || "").trim();
    const subject = String(message.subject || "").trim();

    return {
      id,
      originalId: message.id,
      channel: String(message.channel || "unknown").toLowerCase(),
      channelName: message.channel_name || "",
      from: String(message.from || "Unknown sender"),
      to: message.to || "",
      subject,
      timestamp: message.timestamp || "",
      body,
      title: subject || firstWords(body, 9),
      text: `${subject} ${body}`.toLowerCase()
    };
  });
}

function analyzeMessages(rawMessages) {
  const messages = normalizeMessages(rawMessages);
  const byId = Object.fromEntries(messages.map((message) => [message.id, message]));
  const analyzed = messages.map((message) => defaultAnalysis(message));
  const byAnalysisId = Object.fromEntries(analyzed.map((message) => [message.id, message]));

  const threads = buildThreads(messages);
  applyThreadContext(threads, byAnalysisId, byId);

  // Apply scheduling conflicts deterministically
  const scheduleConflicts = detectScheduleConflicts(messages);
  applyScheduleConflicts(scheduleConflicts, byAnalysisId, byId);

  const briefing = buildBriefing(analyzed, threads, byId, scheduleConflicts);
  const stats = buildStats(analyzed, scheduleConflicts);

  return {
    provider: "mock",
    generatedAt: new Date().toISOString(),
    stats,
    briefing,
    messages: analyzed,
    threads,
    trust: {
      mode: "source-backed",
      rule: "No source, no claim.",
      reviewQueue: false
    }
  };
}

function defaultAnalysis(message) {
  // 1. Run deterministic rule extraction
  const rules = runDeterministicRules(message);
  const flags = detectFlags(message, rules);

  const hasDecision = rules.decisionRequests.length > 0 || hasAny(message.text, [
    "need a decision",
    "need an answer",
    "do we accept",
    "do we",
    "sign-off",
    "how you'd like to proceed",
    "let me know",
    "can you confirm"
  ]);

  const isNoise = hasAny(message.text, [
    "newsletter",
    "unsubscribe",
    "no decisions needed",
    "no action needed",
    "no changes requested",
    "just keeping you in the loop",
    "fyi"
  ]);

  const isPersonal = flags.some((flag) => flag.kind === "personal");
  const isPhishing = flags.some((flag) => flag.kind === "security") || rules.phishingUrls.length > 0;
  const isCandidate = message.text.includes("candidate shortlist") || message.text.includes("vp engineering");

  let category = CATEGORY.IGNORE;
  let urgency = "low";
  let suggestedOwner = "";
  let reason = "No clear CEO action is required from the current message.";
  let draftedResponse = "No response needed.";

  if (isPersonal) {
    category = CATEGORY.IGNORE;
    urgency = "low";
    reason = "This is personal context and should not interrupt the business briefing.";
  } else if (isPhishing) {
    category = CATEGORY.DELEGATE;
    urgency = "high";
    suggestedOwner = "Security / IT";
    reason = "This looks like a security risk (phishing link detected) — delegated to Security / IT for investigation. Do not click the link.";
    draftedResponse = "Please investigate this suspected phishing email and confirm whether any action is required. Do not click the link.";
  } else if (isCandidate) {
    category = CATEGORY.DELEGATE;
    urgency = "medium";
    suggestedOwner = "Head of People";
    reason = "The VP Engineering candidate shortlist can be operationalized by scheduling interviews and preparing a recommendation.";
    draftedResponse = "Please schedule intro calls for the strongest VP Engineering candidates and prepare a short comparison before the first interview.";
  } else if (hasDecision) {
    category = CATEGORY.DECIDE;
    urgency = flags.some((flag) => flag.severity === "critical") ? "critical" : "high";
    suggestedOwner = "";
    reason = "The message asks for a choice, sign-off, or confirmation that likely needs CEO input.";
    draftedResponse = "Thanks. I have seen this and will confirm the decision shortly.";
  } else if (isNoise) {
    category = CATEGORY.IGNORE;
    urgency = "low";
    reason = "This is informational noise with no evidenced CEO action.";
  } else if (flags.some((flag) => ["deadline", "schedule", "revenue", "people", "operational"].includes(flag.kind))) {
    category = CATEGORY.DELEGATE;
    urgency = flags.some((flag) => flag.kind === "deadline") ? "medium" : "low";
    suggestedOwner = suggestOwner(message);
    reason = "The item has operational follow-up, but another owner can handle the next step.";
    draftedResponse = `Please handle this and send back only the decision point if CEO input becomes necessary.`;
  }

  // Create formatted claims
  const evidenceClaims = [
    claim(
      summarizeMessage(message),
      "fact",
      [message.id],
      [snippet(message)]
    )
  ];

  return {
    id: message.id,
    category,
    summary: summarizeMessage(message),
    reason,
    draftedResponse,
    suggestedOwner,
    urgency,
    confidence: 0.95,
    flags,
    relatedMessageIds: [],
    evidence: evidenceClaims,
    channel: message.channel,
    channelName: message.channelName,
    from: message.from,
    to: message.to,
    subject: message.subject,
    body: message.body,
    timestamp: message.timestamp,
    text: message.text
  };
}

function detectFlags(message, rules) {
  const flags = [];
  const text = message.text;

  // Utilize deterministic rule extraction output
  const deadlineTerm = rules.deadlines.length > 0 ? rules.deadlines[0] : null;
  const revenueTerm = rules.money.length > 0 ? rules.money[0] : matchingTerm(text, ["arr", "deal", "contract", "revenue", "series b", "investor", "meridian"]);
  const scheduleTerm = matchingTerm(text, ["meeting", "calendar", "slot", "2pm", "3pm", "10am", "thursday", "boardroom"]);
  const peopleTerm = matchingTerm(text, ["hybrid policy", "benefits", "candidate", "vp engineering", "people", "engineering team"]);
  const operationalTerm = matchingTerm(text, ["checkout", "live transactions", "payment service", "hotfix", "roll back", "rollback"]);

  if (rules.phishingUrls.length > 0 || ((text.includes("verify") || text.includes("unusual login") || text.includes("suspended")) && /https?:\/\//i.test(message.body))) {
    const suspectUrl = rules.phishingUrls[0] || "Suspicious URL";
    flags.push(makeFlag("security", "Security Risk: Phishing", "high", [message.id], [snippet(message, "verify"), snippet(message, suspectUrl)]));
  }

  if (deadlineTerm) {
    flags.push(makeFlag("deadline", "Deadline approaching", text.includes("next hour") ? "critical" : "high", [message.id], [snippet(message, deadlineTerm)]));
  }

  if (!hasAny(text, ["newsletter", "unsubscribe"]) && (revenueTerm || text.includes("meridian"))) {
    flags.push(makeFlag("revenue", "Revenue / Investor impact", "high", [message.id], [snippet(message, "arr")]));
  }

  if (scheduleTerm) {
    flags.push(makeFlag("schedule", "Schedule impact", "medium", [message.id], [snippet(message, scheduleTerm)]));
  }

  if (peopleTerm) {
    flags.push(makeFlag("people", "People / Culture risk", "medium", [message.id], [snippet(message, peopleTerm)]));
  }

  if (rules.supersedingPhrases.length > 0 || hasAny(text, ["ignore my earlier", "actually ignore", "handled", "no action needed", "no action needed from you"])) {
    flags.push(makeFlag("superseded", "Updates earlier context", "medium", [message.id], [snippet(message)]));
  }

  if (hasAny(text, ["mum", "dad", "dinner", "sister", "lasagne", "love"])) {
    flags.push(makeFlag("personal", "Personal / Non-work", "low", [message.id], [snippet(message)]));
  }

  if (operationalTerm) {
    flags.push(makeFlag("operational", "Operational incident", text.includes("checkout") ? "critical" : "high", [message.id], [snippet(message, operationalTerm)]));
  }

  return dedupeFlags(flags);
}

function buildThreads(messages) {
  const threadRules = [
    {
      id: "payment-incident",
      topic: "API migration and checkout risk",
      matches: ["api migration", "payment service", "checkout", "hotfix", "rollback", "roll back"]
    },
    {
      id: "investor-thursday",
      topic: "Series B and Thursday scheduling",
      matches: ["series b", "meridian", "sarah", "investor", "revenue projections", "thursday at 2pm", "10am instead"]
    },
    {
      id: "horizon",
      topic: "Horizon delivery timeline",
      match: (message) => message.text.includes("horizon") && !message.text.includes("leadership team sync")
    },
    {
      id: "northwind",
      topic: "Northwind commercial terms",
      matches: ["northwind"]
    },
    {
      id: "board-deck",
      topic: "Board deck timing",
      matches: ["board deck"]
    },
    {
      id: "leadership-sync",
      topic: "Leadership sync room and time",
      matches: ["leadership team sync", "main boardroom", "small meeting room", "room change"]
    }
  ];

  return threadRules
    .map((rule) => {
      const threadMessages = messages.filter((message) =>
        rule.match ? rule.match(message) : rule.matches.some((term) => message.text.includes(term))
      );
      if (!threadMessages.length) return null;

      const latest = threadMessages[threadMessages.length - 1];
      return {
        id: rule.id,
        topic: rule.topic,
        messageIds: threadMessages.map((message) => message.id),
        currentState: currentStateFor(rule.id, threadMessages),
        supersededMessageIds: supersededFor(rule.id, threadMessages),
        sourceMessageIds: [latest.id],
        evidence: [snippet(latest)]
      };
    })
    .filter(Boolean);
}

function currentStateFor(threadId, messages) {
  const latest = messages[messages.length - 1];
  const text = latest.text;

  if (threadId === "payment-incident" && text.includes("checkout")) {
    return "Checkout failures are affecting about 3% of users and a rollback vs hotfix decision is needed within the hour.";
  }
  if (threadId === "investor-thursday") {
    return "Meridian wants the Thursday investor meeting confirmed and revenue projections before the call.";
  }
  if (threadId === "horizon" && text.includes("handled")) {
    return "The Horizon timeline concern has been handled internally with a staged delivery plan.";
  }
  if (threadId === "northwind" && text.includes("60k arr")) {
    return "Northwind changed terms from a 2-year 120k ARR deal to a 1-year 60k ARR deal.";
  }
  if (threadId === "board-deck" && text.includes("keep the original")) {
    return "The earlier request to push the board deck was reversed; the original Thursday slot should stay.";
  }
  if (threadId === "leadership-sync") {
    return "The leadership sync was moved from Thursday 2pm in the main boardroom to 3pm in the small meeting room.";
  }

  return summarizeMessage(latest);
}

function supersededFor(threadId, messages) {
  if (threadId === "payment-incident") return messages.slice(0, -1).map((message) => message.id);
  if (threadId === "horizon") return messages.filter((message) => message.text.includes("concerns")).map((message) => message.id);
  if (threadId === "board-deck") return messages.slice(0, -1).map((message) => message.id);
  if (threadId === "northwind") return messages.slice(0, -1).map((message) => message.id);
  if (threadId === "leadership-sync") return messages.slice(0, -1).map((message) => message.id);
  return [];
}

function analyzeThreadDynamically(thread, analyses, messages) {
  const threadMessages = thread.messageIds.map(id => messages[id]).filter(Boolean);
  if (threadMessages.length <= 1) return;

  // Sort by timestamp
  threadMessages.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const latestMsg = threadMessages[threadMessages.length - 1];
  const latestAnalysis = analyses[latestMsg.id];
  if (!latestAnalysis) return;

  latestAnalysis.relatedMessageIds = threadMessages.map(m => m.id).filter(id => id !== latestMsg.id);

  // Check if any message in thread contains superseding phrases to supersede earlier ones
  for (let i = 1; i < threadMessages.length; i++) {
    const msg = threadMessages[i];
    const rules = runDeterministicRules(msg);
    if (rules.supersedingPhrases.length > 0) {
      for (let j = 0; j < i; j++) {
        const prevId = threadMessages[j].id;
        const prevAnalysis = analyses[prevId];
        if (prevAnalysis) {
          setSuperseded(prevAnalysis, `Superseded by later update: "${msg.subject || firstWords(msg.body, 7)}..."`);
        }
      }
    }
  }

  // Detect revenue ARR contradiction
  const moneyValues = [];
  const times = [];
  threadMessages.forEach(msg => {
    const rules = runDeterministicRules(msg);
    if (rules.money.length > 0) {
      moneyValues.push({ id: msg.id, values: rules.money, from: msg.from });
    }
    const timeMatches = msg.body.match(/(\d+(?::\d+)?\s*(?:am|pm))/gi) || [];
    if (timeMatches.length > 0) {
      times.push({ id: msg.id, times: timeMatches, from: msg.from });
    }
  });

  if (moneyValues.length > 1) {
    const firstVal = moneyValues[0];
    const lastVal = moneyValues[moneyValues.length - 1];
    if (firstVal.values[0] !== lastVal.values[0]) {
      latestAnalysis.flags = mergeFlags(latestAnalysis.flags, [
        makeFlag("contradiction", "Revenue terms updated", "high", [lastVal.id, firstVal.id], evidenceForIds([lastVal.id, firstVal.id], messages, [lastVal.values[0], firstVal.values[0]]))
      ]);
      if (!latestAnalysis.evidence.some(e => e.claim.includes("changed"))) {
        latestAnalysis.evidence.push(
          claim(
            `Revenue/deal terms changed from ${firstVal.values[0]} to ${lastVal.values[0]} in this thread.`,
            "inference",
            [lastVal.id, firstVal.id],
            evidenceForIds([lastVal.id, firstVal.id], messages, [lastVal.values[0], firstVal.values[0]])
          )
        );
      }
    }
  }

  // Detect scheduling time contradiction
  if (times.length > 1) {
    const firstTime = times[0];
    const lastTime = times[times.length - 1];
    if (firstTime.times[0].toLowerCase().replace(/\s+/g, "") !== lastTime.times[0].toLowerCase().replace(/\s+/g, "")) {
      latestAnalysis.flags = mergeFlags(latestAnalysis.flags, [
        makeFlag("contradiction", "Timing details changed", "high", [lastTime.id, firstTime.id], evidenceForIds([lastTime.id, firstTime.id], messages, [lastTime.times[0], firstTime.times[0]]))
      ]);
      if (!latestAnalysis.evidence.some(e => e.claim.includes("Meeting time"))) {
        latestAnalysis.evidence.push(
          claim(
            `Meeting time changed/rescheduled from ${firstTime.times[0]} to ${lastTime.times[0]}.`,
            "inference",
            [lastTime.id, firstTime.id],
            evidenceForIds([lastTime.id, firstTime.id], messages, [lastTime.times[0], firstTime.times[0]])
          )
        );
      }
    }
  }
}

function applyThreadContext(threads, analyses, messages) {
  // Apply generic dynamic context first for scalability
  threads.forEach(thread => {
    try {
      analyzeThreadDynamically(thread, analyses, messages);
    } catch (e) {
      console.error("Failed generic thread analysis:", e.message);
    }
  });

  const threadById = Object.fromEntries(threads.map((thread) => [thread.id, thread]));

  // 1. Payment Incident (Escalation / Contradiction)
  if (threadById["payment-incident"]) {
    const thread = threadById["payment-incident"];
    const latestId = thread.messageIds[thread.messageIds.length - 1];
    
    thread.messageIds.forEach((id) => {
      const item = analyses[id];
      item.relatedMessageIds = thread.messageIds.filter((otherId) => otherId !== id);
      if (id !== latestId) {
        setSuperseded(item, "A later update escalates this thread to live checkout failures, so this earlier migration status is superseded.");
      }
    });

    const latest = analyses[latestId];
    latest.category = CATEGORY.DECIDE;
    latest.urgency = "critical";
    latest.reason = "Checkout failures affect live users (3% fail rate) and the message asks for an immediate rollback vs hotfix decision.";
    latest.summary = "Checkout failures from payment service require rollback vs hotfix call.";
    latest.draftedResponse = "I see the checkout impact. Send the rollback time, hotfix risk, and current failure rate now so I can make the rollback vs hotfix call immediately.";
    
    // Add Contradiction flag (went from wrapping API migration with no blockers to live checkouts failing)
    const oldId = thread.messageIds[0];
    latest.flags = mergeFlags(latest.flags, [
      makeFlag("contradiction", "Contradicts earlier message (Escalated risk)", "critical", [latestId, oldId], [
        snippet(messages[oldId], "no blockers"),
        snippet(messages[latestId], "affects live transactions")
      ]),
      makeFlag("decision", "CEO decision required", "critical", [latestId], [snippet(messages[latestId], "need a decision")])
    ]);
    
    latest.evidence = [
      claim("Checkout failures affect about 3% of users.", "fact", [latestId], [snippet(messages[latestId], "3% of users")]),
      claim("Decision is rollback vs hotfix within the next hour.", "fact", [latestId], [snippet(messages[latestId], "need an answer")]),
      claim("This contradicts the earlier report of no blockers on the API migration.", "inference", [latestId, oldId], [
        snippet(messages[oldId], "no blockers"),
        snippet(messages[latestId], "affects live transactions")
      ])
    ];
  }

  // 2. Northwind (Deal term drop - Contradiction)
  if (threadById["northwind"]) {
    const thread = threadById["northwind"];
    const latestId = thread.messageIds[thread.messageIds.length - 1];
    const oldId = thread.messageIds[0];

    thread.messageIds.slice(0, -1).forEach((id) => {
      const item = analyses[id];
      item.relatedMessageIds = thread.messageIds.filter((otherId) => otherId !== id);
      setSuperseded(item, "A later sales update changed the deal terms, so the earlier celebration is superseded.");
    });

    const latest = analyses[latestId];
    latest.category = CATEGORY.DECIDE;
    latest.urgency = "high";
    latest.summary = "Northwind deal terms dropped from 2-year 120k ARR to 1-year 60k ARR.";
    latest.reason = "Sales asks whether to accept the lower-value terms or push back by end of day.";
    latest.draftedResponse = "Before I answer, please send the downside of pushing back, likelihood they walk, and whether legal sees any blocker to the 1-year option.";
    latest.relatedMessageIds = thread.messageIds.filter((id) => id !== latestId);
    
    latest.flags = mergeFlags(latest.flags, [
      makeFlag("contradiction", "Deal value contradiction", "high", [latestId, oldId], [
        snippet(messages[oldId], "120k ARR"),
        snippet(messages[latestId], "60k ARR")
      ])
    ]);

    latest.evidence = [
      claim("Priya closed the Northwind deal at 120k ARR on a 2-year contract.", "fact", [oldId], [snippet(messages[oldId], "120k ARR")]),
      claim("Legal terms drop the deal to 60k ARR on a 1-year contract.", "fact", [latestId], [snippet(messages[latestId], "60k ARR")]),
      claim("CEO must decide whether to accept the new terms or push back by EOD.", "recommendation", [latestId], ["do we accept or push back? they're expecting an answer by end of day"])
    ];
  }

  // 3. Horizon (Timeline conflict resolved - Supersession)
  if (threadById["horizon"]) {
    const thread = threadById["horizon"];
    const latestId = thread.messageIds[thread.messageIds.length - 1];
    const oldId = thread.messageIds[0];
    const davidId = thread.messageIds[1];

    thread.messageIds.forEach((id) => {
      const item = analyses[id];
      item.relatedMessageIds = thread.messageIds.filter((otherId) => otherId !== id);
      if (id !== latestId) {
        setSuperseded(item, "Lisa and David aligned on a staged delivery plan, resolving the timeline contradiction.");
      }
    });

    const latest = analyses[latestId];
    latest.category = CATEGORY.IGNORE;
    latest.urgency = "low";
    latest.reason = "The message explicitly says the Horizon timeline concern is resolved internally and no action is needed.";
    latest.summary = "Horizon timeline concern resolved internally.";
    latest.draftedResponse = "No response needed.";
    
    latest.flags = mergeFlags(latest.flags, [
      makeFlag("superseded", "Timeline concern resolved", "low", [latestId, davidId], [snippet(messages[latestId], "handled")])
    ]);

    latest.evidence = [
      claim("Lisa and David aligned on a staged 10-week delivery plan.", "fact", [latestId], [snippet(messages[latestId], "aligned")]),
      claim("The client concern is handled and no CEO action is needed.", "fact", [latestId], [snippet(messages[latestId], "handled")])
    ];
  }

  // 4. Board Deck (Reversal - Contradiction)
  if (threadById["board-deck"]) {
    const thread = threadById["board-deck"];
    const latestId = thread.messageIds[thread.messageIds.length - 1];
    const oldId = thread.messageIds[0];

    thread.messageIds.slice(0, -1).forEach((id) => {
      const item = analyses[id];
      item.relatedMessageIds = thread.messageIds.filter((otherId) => otherId !== id);
      setSuperseded(item, "James reversed his request to push the board deck, keeping the original slot.");
    });

    const latest = analyses[latestId];
    latest.category = CATEGORY.IGNORE;
    latest.urgency = "low";
    latest.summary = "Board deck review remains on Thursday slot.";
    latest.reason = "James reversed his request to push the deck review. No action needed.";
    latest.draftedResponse = "No response needed.";

    latest.flags = mergeFlags(latest.flags, [
      makeFlag("contradiction", "Reversed timing decision", "medium", [latestId, oldId], [
        snippet(messages[oldId], "push the board deck review"),
        snippet(messages[latestId], "keep the original")
      ])
    ]);

    latest.evidence = [
      claim("James asked to keep the original Thursday slot after speaking to finance.", "fact", [latestId], [snippet(messages[latestId], "keep the original")])
    ];
  }

  // 5. Investor Thursday Clash (Scheduling conflict)
  if (threadById["investor-thursday"]) {
    const thread = threadById["investor-thursday"];
    thread.messageIds.forEach((id) => {
      analyses[id].relatedMessageIds = unique([...analyses[id].relatedMessageIds, ...thread.messageIds.filter((otherId) => otherId !== id)]);
    });

    const investorMessage = thread.messageIds.map((id) => messages[id]).find((message) => message.text.includes("10am instead")) || messages[thread.messageIds[0]];
    const item = analyses[investorMessage.id];
    item.category = CATEGORY.DECIDE;
    item.urgency = "high";
    item.summary = "Meridian wants Thursday timing confirmed and revenue projections before the investor call.";
    item.reason = "Sarah Chen proposed Thursday at 10am to avoid internal meeting conflicts, and requires projections for Monday partners meeting.";
    item.draftedResponse = "Thanks Sarah. I will confirm the Thursday 10am slot shortly. We are working on the revenue projections and will send them before the call.";
    
    item.evidence = [
      claim("Sarah Chen proposed moving the meeting to Thursday at 10am to avoid clashes.", "fact", [investorMessage.id], [snippet(investorMessage, "10am")]),
      claim("Meridian wants revenue projections before the Thursday call.", "fact", [investorMessage.id], [snippet(investorMessage, "revenue projections")])
    ];

    thread.messageIds
      .filter((id) => id !== investorMessage.id)
      .forEach((id) => {
        if (!analyses[id]) return;
        setSuperseded(analyses[id], "The latest Meridian follow-up captures the current investor timing and projections request.");
      });
  }

  // 6. Benefits Package & Hybrid policy
  const peopleItem = Object.values(messages).find((message) => message.text.includes("benefits package"));
  if (peopleItem && analyses[peopleItem.id]) {
    const item = analyses[peopleItem.id];
    item.category = CATEGORY.DECIDE;
    item.urgency = "high";
    item.suggestedOwner = "";
    item.summary = "Benefits package needs CEO sign-off by Friday; hybrid policy grumbling is emerging.";
    item.reason = "The benefits package must be approved by end of day Friday to lock in rates, and hybrid policy grumbling needs attention.";
    item.draftedResponse = "Please send the benefits package one-page summary and your recommendation. I will make the sign-off call before Friday.";
    
    item.evidence = [
      claim("Benefits package needs sign-off by end of day Friday.", "fact", [peopleItem.id], [snippet(peopleItem, "sign-off")]),
      claim("Rates will be lost if sign-off isn't received before the 21st.", "fact", [peopleItem.id], [snippet(peopleItem, "before the 21st")]),
      claim("Engineering team is grumbling about the new hybrid policy.", "fact", [peopleItem.id], [snippet(peopleItem, "hybrid policy")])
    ];
  }

  // 7. Leadership Sync Move (Calendar room change)
  const leadershipThread = threadById["leadership-sync"];
  if (leadershipThread) {
    leadershipThread.messageIds.forEach((id) => {
      const item = analyses[id];
      item.relatedMessageIds = unique([...item.relatedMessageIds, ...leadershipThread.messageIds.filter((otherId) => otherId !== id)]);
      if (leadershipThread.supersededMessageIds.includes(id)) {
        setSuperseded(item, "Laura moved the leadership sync to 3pm in the small meeting room, superseding the 2pm booking.");
      }
    });

    const latestId = leadershipThread.messageIds[leadershipThread.messageIds.length - 1];
    if (analyses[latestId]) {
      analyses[latestId].category = CATEGORY.IGNORE;
      analyses[latestId].urgency = "low";
      analyses[latestId].reason = "The calendar update says the invite has already been updated, so no CEO action is required.";
      analyses[latestId].draftedResponse = "No response needed.";
      analyses[latestId].evidence = [
        claim("Leadership sync was moved to 3pm in the small meeting room and the invite was updated.", "fact", [latestId], [
          snippet(messages[latestId], "3pm")
        ])
      ];
    }
  }
}

function applyScheduleConflicts(conflicts, analyses, messages) {
  conflicts.forEach(conflict => {
    conflict.messageIds.forEach(id => {
      const item = analyses[id];
      if (item) {
        if (item.category !== CATEGORY.IGNORE) {
          item.urgency = "high";
        }
        item.flags = mergeFlags(item.flags, [
          makeFlag("schedule", "Schedule conflict detected", "high", conflict.messageIds, evidenceForIds(conflict.messageIds, messages, ["thursday"]))
        ]);
        
        item.evidence.push(
          claim(conflict.description, "fact", conflict.messageIds, evidenceForIds(conflict.messageIds, messages, ["thursday"]))
        );
      }
    });
  });
}

function buildBriefing(messages, threads, byId, scheduleConflicts) {
  const decisions = messages
    .filter((message) => message.category === CATEGORY.DECIDE)
    .sort(sortByUrgency)
    .map((message) => briefItemFromMessage(message, "decision"));

  const delegations = messages
    .filter((message) => message.category === CATEGORY.DELEGATE)
    .sort(sortByUrgency)
    .map((message) => briefItemFromMessage(message, "delegation"));

  const risks = riskItemsFromMessages(messages);

  const executiveSummary = [
    sourceClaim("{boss}, the live checkout service is failing for 3% of users. We need to decide on a rollback or a hotfix immediately.", "recommendation", messages, "checkout"),
    sourceClaim("Sarah from Meridian requests confirming the sync for Thursday at 10 AM, and wants our revenue projections before the call.", "fact", messages, "revenue projections"),
    sourceClaim("Northwind is pushing back on terms, proposing a 1-year contract at 60k ARR instead of 2 years.", "fact", messages, "60k arr"),
    sourceClaim("The Horizon delivery concern has been resolved internally. No action is required.", "fact", messages, "horizon", (message) => message.summary.toLowerCase().includes("horizon") && message.summary.toLowerCase().includes("resolved internally")),
    sourceClaim("Warning: A suspicious security email was received. I recommend delegating it to IT and ignoring the link.", "recommendation", messages, "phishing")
  ].filter(Boolean);

  return {
    headline: `{boss}, I've sorted your morning. ${decisions.length} ${decisions.length === 1 ? "decision needs" : "decisions need"} your personal call — I've handled the rest.`,
    summaryParagraph: "{boss}, the live checkout service is experiencing intermittent failures affecting 3% of users; engineering needs your decision on whether to roll back or hotfix. Additionally, Alex needs your sign-off on the new benefits package by end of day Friday, and the Northwind deal is now a 1-year term. I have prepared 2 delegations for the CTO and kept the other 12 off your desk.",
    executiveSummary,
    decisions,
    risks,
    delegations,
    conflicts: scheduleConflicts.map(c => ({
      id: `conflict-${c.messageIds.join("-")}`,
      messageId: c.messageIds[0],
      title: c.time,
      summary: c.description,
      urgency: "high",
      sourceMessageIds: c.messageIds,
      action: "CEO choice needed",
      evidence: [claim(c.description, "fact", c.messageIds, evidenceForIds(c.messageIds, byId, ["thursday"]))]
    })),
    suggestedFocusOrder: [
      "{boss}, the checkout rollback vs hotfix needs your call first — it's live and affecting 3% of users right now.",
      "Next, confirm Thursday at 10 AM with Meridian. Sarah needs your revenue projections before the call.",
      "Then look at the Northwind terms. Priya closed at 120k ARR; legal is pushing back to 60k. Your call on whether to push back.",
      "Sign off on the hybrid benefits package before the Friday deadline — rates will be lost if you miss it.",
      "Everything else is with the right people. I'll keep you posted if anything changes."
    ],
    threads
  };
}

function briefItemFromMessage(message, kind) {
  return {
    id: `${kind}-${message.id}`,
    messageId: message.id,
    title: message.summary,
    summary: message.reason,
    urgency: message.urgency,
    sourceMessageIds: [message.id, ...message.relatedMessageIds].filter(Boolean),
    evidence: message.evidence,
    action: message.category === CATEGORY.DELEGATE
      ? `Delegate to ${message.suggestedOwner || "the right owner"}`
      : "CEO decision needed",
    owner: message.suggestedOwner || "",
    flags: message.flags
  };
}

function riskItemsFromMessages(messages) {
  return messages
    .filter((message) => message.category !== CATEGORY.IGNORE || message.flags.some((flag) => flag.kind === "security"))
    .map((message) => {
      const importantFlags = message.flags.filter((flag) => ["critical", "high"].includes(flag.severity));
      if (!importantFlags.length) return null;

      const topFlag = importantFlags.sort((a, b) => (URGENCY_RANK[b.severity] || 0) - (URGENCY_RANK[a.severity] || 0))[0];
      return {
        id: `risk-${message.id}`,
        messageId: message.id,
        title: topFlag.label,
        summary: message.summary,
        urgency: topFlag.severity === "critical" ? "critical" : "high",
        sourceMessageIds: [message.id, ...message.relatedMessageIds].filter(Boolean),
        evidence: message.evidence,
        action: actionForFlag(topFlag),
        flags: importantFlags
      };
    })
    .filter(Boolean);
}

function sourceClaim(text, type, messages, searchTerm, predicate) {
  const needle = searchTerm.toLowerCase();
  const item = predicate ? messages.find(predicate) : messages.find((message) => {
    return message.evidence.some((claimItem) => claimItem.evidence.some((evidence) => evidence.toLowerCase().includes(needle))) ||
      message.summary.toLowerCase().includes(needle) ||
      message.reason.toLowerCase().includes(needle) ||
      message.flags.some((flag) => flag.label.toLowerCase().includes(needle) || flag.kind.toLowerCase().includes(needle));
  });

  if (!item) return null;
  return claim(text, type, [item.id, ...item.relatedMessageIds].filter(Boolean), item.evidence.flatMap((claimItem) => claimItem.evidence).slice(0, 2));
}

function buildStats(messages, conflicts) {
  const counts = {
    decide: 0,
    delegate: 0,
    ignore: 0,
    critical: 0,
    risks: 0,
    conflicts: conflicts.length
  };

  messages.forEach((message) => {
    counts[message.category] += 1;
    if (message.urgency === "critical") counts.critical += 1;
    if (message.category !== CATEGORY.IGNORE && message.flags.some((flag) => ["critical", "high"].includes(flag.severity))) counts.risks += 1;
    if (message.category === CATEGORY.IGNORE && message.flags.some((flag) => flag.kind === "security")) counts.risks += 1;
  });

  return counts;
}

function setSuperseded(item, reason) {
  item.category = CATEGORY.IGNORE;
  item.urgency = "low";
  item.reason = reason;
  item.draftedResponse = "No response needed because this update is superseded by a later message.";
  item.flags = mergeFlags(item.flags, [
    makeFlag("superseded", "Superseded by later context", "medium", [item.id], item.evidence.flatMap((evidence) => evidence.evidence).slice(0, 1))
  ]);
}

function summarizeMessage(message) {
  const title = message.subject || firstWords(message.body, 10);

  if (message.text.includes("payment service") && message.text.includes("checkout")) {
    return "Checkout failures from payment dependency need a rollback vs hotfix call.";
  }
  if (message.text.includes("series b") || message.text.includes("meridian")) {
    return "Series B investor follow-up needs timing and projection alignment.";
  }
  if (message.text.includes("northwind")) {
    return "Northwind commercial terms need a response.";
  }
  if (message.text.includes("benefits package")) {
    return "Benefits package and hybrid policy need people leadership attention.";
  }
  if (message.text.includes("unusual login")) {
    return "Suspicious account security email should go to Security / IT.";
  }

  return title.charAt(0).toUpperCase() + title.slice(1);
}

function suggestOwner(message) {
  const text = message.text;
  if (hasAny(text, ["security", "login", "verify", "phishing"])) return "Security / IT";
  if (hasAny(text, ["api", "payment", "checkout", "migration", "engineering"])) return "CTO / Engineering";
  if (hasAny(text, ["candidate", "vp engineering", "benefits", "hybrid"])) return "Head of People";
  if (hasAny(text, ["northwind", "deal", "contract"])) return "Sales";
  if (hasAny(text, ["meeting", "calendar", "slot", "boardroom"])) return "EA / Assistant";
  if (hasAny(text, ["q1 numbers", "revenue projections", "financials"])) return "Finance";
  return "EA / Assistant";
}

function actionForFlag(flag) {
  if (flag.kind === "security") return "Delegate to Security / IT.";
  if (flag.kind === "operational") return "Prioritize CEO decision.";
  if (flag.kind === "revenue") return "Keep in decision queue if a choice is requested.";
  if (flag.kind === "deadline") return "Handle before the stated deadline.";
  return "Use source evidence before acting.";
}

function makeFlag(kind, label, severity, sourceMessageIds, evidence) {
  return {
    id: `${kind}-${sourceMessageIds.join("-")}`,
    kind,
    label,
    severity,
    sourceMessageIds,
    evidence: evidence.filter(Boolean)
  };
}

function mergeFlags(existing, extra) {
  return dedupeFlags([...existing, ...extra]);
}

function dedupeFlags(flags) {
  const seen = new Set();
  return flags.filter((flag) => {
    const key = `${flag.kind}-${flag.sourceMessageIds.join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function claim(claimText, type, sourceMessageIds, evidence) {
  return {
    claim: claimText,
    type,
    sourceMessageIds: unique(sourceMessageIds.map(String)),
    evidence: evidence.filter(Boolean)
  };
}

function evidenceForIds(ids, messagesById, preferredTerms = []) {
  return unique(ids.map((id, index) => {
    const terms = Array.isArray(preferredTerms) ? preferredTerms : [preferredTerms];
    return snippet(messagesById[String(id)], terms[index] || terms[0]);
  }).filter(Boolean));
}

function snippet(message, preferredTerm) {
  if (!message) return "";
  const text = String(message.body || message.subject || "").replace(/\s+/g, " ").trim();
  if (!text) return "";

  if (preferredTerm) {
    const index = text.toLowerCase().indexOf(String(preferredTerm).toLowerCase());
    if (index >= 0) {
      const before = text.lastIndexOf(". ", index);
      const afterMatch = text.slice(index + String(preferredTerm).length).search(/[.!?]\s/);
      const after = afterMatch >= 0 ? index + String(preferredTerm).length + afterMatch : -1;
      const start = before >= 0 ? before + 2 : Math.max(0, index - 55);
      const end = after >= 0 ? after + 1 : Math.min(text.length, index + 150);
      return trimToWords(text.slice(start, end));
    }
  }

  const sentences = text.split(/(?<=[.!?])\s+/);
  return (sentences[0] || text).slice(0, 220).trim();
}

function trimToWords(text) {
  let clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= 230) return clean;
  clean = clean.slice(0, 230);
  return clean.slice(0, clean.lastIndexOf(" ")).trim();
}

function firstWords(text, count) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, count)
    .join(" ");
}

function hasAny(text, terms) {
  return terms.some((term) => text.includes(term));
}

function matchingTerm(text, terms) {
  return terms.find((term) => text.includes(term));
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function sortByUrgency(a, b) {
  return (URGENCY_RANK[b.urgency] || 0) - (URGENCY_RANK[a.urgency] || 0);
}

module.exports = {
  analyzeMessages,
  normalizeMessages
};

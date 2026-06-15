const CATEGORY = {
  decide: { label: "Decide", tone: "decide" },
  delegate: { label: "Delegate", tone: "delegate" },
  ignore: { label: "Ignore", tone: "ignore" }
};

const DEFAULT_OWNERS = [
  { id: "coo",      name: "COO",              email: "", background: "Handles day-to-day operations, vendor and partner negotiations, cross-functional coordination, and operational decisions that don't require CEO sign-off." },
  { id: "cto",      name: "CTO / Engineering", email: "", background: "Owns all technical decisions, engineering roadmap, infrastructure, security posture, and system reliability. Escalates architecture trade-offs that have significant cost or strategic impact." },
  { id: "people",   name: "Head of People",    email: "", background: "Manages recruiting, onboarding, employee relations, benefits, performance reviews, and HR compliance. Point of contact for people-related issues and reference requests." },
  { id: "sales",    name: "Sales",             email: "", background: "Owns pipeline, deal progression, customer negotiations, and revenue targets. Handles inbound sales inquiries and manages relationships with existing accounts." },
  { id: "ea",       name: "EA / Assistant",     email: "", background: "Manages the CEO's calendar, travel, meeting logistics, correspondence, and administrative tasks. Handles scheduling conflicts and routine coordination that doesn't require domain expertise." },
  { id: "finance",  name: "Finance",           email: "", background: "Responsible for budgeting, forecasting, financial reporting, invoicing, and expense approvals. Reviews contracts with financial implications and manages relationships with auditors and banks." },
  { id: "legal",    name: "Legal",             email: "", background: "Reviews contracts, NDAs, compliance obligations, and regulatory requirements. Advises on IP, employment law, and any communications that may create legal liability." },
  { id: "security", name: "Security / IT",     email: "", background: "Manages endpoint security, access control, phishing investigations, data protection, and IT infrastructure. First responder for suspected security incidents or suspicious communications." }
];

const URGENCY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };

const BRIEF_ICON = `<svg class="tab-brief-icon" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" width="13" height="13"><path d="M9 1L3 9h5l-1 6 6-8H8L9 1z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

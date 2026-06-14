const CATEGORY = {
  decide: { label: "Decide", tone: "decide" },
  delegate: { label: "Delegate", tone: "delegate" },
  ignore: { label: "Ignore", tone: "ignore" }
};

const DEFAULT_OWNERS = [
  { id: "coo",      name: "COO",              email: "" },
  { id: "cto",      name: "CTO / Engineering", email: "" },
  { id: "people",   name: "Head of People",    email: "" },
  { id: "sales",    name: "Sales",             email: "" },
  { id: "ea",       name: "EA / Assistant",     email: "" },
  { id: "finance",  name: "Finance",           email: "" },
  { id: "legal",    name: "Legal",             email: "" },
  { id: "security", name: "Security / IT",     email: "" }
];

const URGENCY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };

const BRIEF_ICON = `<svg class="tab-brief-icon" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" width="13" height="13"><path d="M9 1L3 9h5l-1 6 6-8H8L9 1z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>`;

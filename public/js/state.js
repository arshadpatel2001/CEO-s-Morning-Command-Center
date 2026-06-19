const state = {
  view: "brief",
  analysis: null,
  pendingAnalysis: null,
  hasUpdate: false,
  selectedId: null,
  draggingId: null,
  decisionOrder: [],
  pinnedFlags: new Set(JSON.parse(localStorage.getItem("ceo_pinned_flags") || "[]")),
  paletteOpen: false,
  query: "",
  profile: {
    name: localStorage.getItem("ceo_name") || "Arshad Patel",
    company: localStorage.getItem("ceo_company") || "",
    meetingPreference: localStorage.getItem("ceo_meeting_pref") || "mornings",
    responseTone: localStorage.getItem("ceo_response_tone") || "direct",
    assistantName: localStorage.getItem("ceo_assistant_name") || "HERALD",
    voiceGender: localStorage.getItem("ceo_voice_gender") || "female",
    voiceSpeed: parseFloat(localStorage.getItem("ceo_voice_speed") || "1")
  },
  profileOpen: false,
  accentKey: localStorage.getItem("ceo_accent") || "iris",
  darkMode: localStorage.getItem("ceo_dark") === "true",
  owners: JSON.parse(localStorage.getItem("ceo_owners_v2")) || DEFAULT_OWNERS,
  manageLanesOpen: false,
  tempOwners: null,
  // Cache of original AI-generated drafts keyed by message id, populated once on load
  originalDrafts: {},
  // Confirmation modal state for delegation email sending
  sendConfirm: null   // { messageId, ownerName, ownerEmail, subject, body }
};

const app = document.getElementById("app");
const toast = document.getElementById("toast");



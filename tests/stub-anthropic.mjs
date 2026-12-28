export default class Anthropic {
  constructor() { this.messages = { stream: (req) => { globalThis.__AI_REQ = req;
    if (req.tools?.[0]?.name === "record_log_items") return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_log_items", input: {
      notes: "Add the DOI once published.", items: [
        { category: "teaching", title: "Guest lecture on hydrogen storage, CHEG 470", details: "42 students", role: "instructor", date: "", status: "completed", amount: 0 },
        { category: "service", title: "Reviewer, Fuel (Elsevier)", details: "", role: "reviewer", date: "2026-12-20", status: "completed", amount: 0 },
        { category: "nonsense", title: "drop", details: "", role: "", date: "", status: "", amount: 0 }] } }] }) };
    if (req.tools?.[0]?.name === "record_news_items") return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_news_items", input: { items: [
      { area: "research", category: "award", title: "2026 ACS CES Award for Incorporating Sustainability into Chemical Education", date: "2026-08", details: "American Chemical Society", evidence: "Dr. Okolie received the 2026 ACS CES Award", source_url: "" },
      { area: "research", category: "presentation", title: "Invited talk at a seminar by someone else", date: "2026", details: "", evidence: "Prof. Smith spoke", source_url: "" }] } }] }) };
    if (req.tools?.[0]?.name === "record_issues") { const rec = JSON.parse(req.messages[0].content.split("<record>")[1].split("</record>")[0]); const dup = rec.filter((e) => /Hydrothermal/i.test(e.title)); return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_issues", input: { issues: [
      ...(dup.length > 1 ? [{ activity_id: dup[1].id, problem: "Duplicate of another entry for the same paper.", severity: "high", fix: {} }] : []),
      { activity_id: rec[0].id, problem: "Reviewing for a journal is service, not teaching.", severity: "medium", fix: { area: "service", bogus: 1 } },
      { activity_id: 999999, problem: "nonexistent", severity: "low", fix: {} }] } }] }) }; }
    if (req.tools?.[0]?.name === "record_verdicts" && req.messages[0].content.includes("<proposed_edits>")) { const props = JSON.parse(req.messages[0].content.split("<proposed_edits>")[1].split("</proposed_edits>")[0]); return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_verdicts", input: { verdicts:
      props.map((p) => ({ id: p.id, keep: !/INVENTED/.test(JSON.stringify(p)) })) } }] }) }; }
    if (req.tools?.[0]?.name === "record_review") { const rec = JSON.parse(req.messages[0].content.split("<record>")[1].split("</record>")[0]); const t = rec.find((e) => e.area === "teaching") || rec[0]; const r = rec.find((e) => e.area === "research") || rec[0];
      globalThis.__REVIEW_PROMPT = req.messages[0].content;
      return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_review", input: {
        overall: "Research is on track for superior; teaching evidence is thin.",
        areas: { teaching: { rating: "reasonable", summary: "Courses taught, but no evaluations.", strengths: ["Mentoring"], gaps: ["No course evaluation scores"] },
                 research: { rating: "superior", summary: "Strong publication record.", strengths: ["Fuel paper"], gaps: [] },
                 service: { rating: "bogus", summary: "Too little to judge." } },
        priorities: ["Add teaching evaluations", "Document student outcomes"],
        questions: [{ area: "teaching", activity_id: t.id, question: "What were your course evaluation scores?", why: "Committees weigh evaluations.", priority: "high" },
                    { area: "service", activity_id: null, question: "Which departmental committees have you served on?", why: "Service is thin.", priority: "medium" },
                    { area: "teaching", question: "", why: "empty" }],
        edits: [{ activity_id: r.id, changes: { details: "Corresponding author; work on food-waste valorisation.", nonsense_field: "x" }, why: "State your role", priority: "high" },
                { activity_id: r.id, changes: { title: "INVENTED award-winning paper with 500 citations" }, why: "sounds better" },
                { activity_id: 999999, changes: { title: "x" }, why: "missing entry" }] } }] }) }; }
    if (req.tools?.[0]?.name === "record_draft_edits") { const d = req.messages[0].content.split("<draft>")[1].split("</draft>")[0]; const line = d.split("\n").find((x) => x.startsWith("- ")) || d.slice(0, 20);
      return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_draft_edits", input: {
        overall: "Lists activity; say what it achieved.", comments: ["Add evaluation evidence"],
        edits: [{ find: line, replace: line + " (improved)", comment: "State the impact.", priority: "high" },
                { find: "text that is not in the draft", replace: "x", comment: "no match" },
                { find: line, replace: "INVENTED claim", comment: "fabricated" }] } }] }) }; }
    if (req.tools?.[0]?.name === "record_verdicts") { const props = JSON.parse(req.messages[0].content.split("<proposals>")[1].split("</proposals>")[0]); return { finalMessage: async () => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", name: "record_verdicts", input: { verdicts:
      props.map((p) => ({ id: p.id, keep: !/someone else/.test(JSON.stringify(p.proposed_new_entry || "")), note: "ok" })) } }] }) }; }
    if (!req.tools) return { finalMessage: async () => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "# Weekly report\n\n## Teaching\n- Guest lecture (AI-written)" }] }) };
if (req.tools?.[0]?.name === "record_protocol") return { finalMessage: async () => ({
    stop_reason: "tool_use", usage: {},
    content: [{ type: "tool_use", name: "record_protocol", input: {
      title: "Western blot for p53", project: "", experiment: "EXP-031",
      objective: "<p>Detect p53 after treatment.</p>",
      materials: "<table><tr><th>Reagent</th><th>Amount</th></tr><tr><td>RIPA</td><td>100 µL</td></tr></table>",
      equipment: "<p>Gel tank</p><img src=x onerror=alert(1)>", steps: "<ol><li onclick=\"x()\">Lyse on ice 30 min</li><li>Spin 14,000 × g</li></ol><script>alert(1)</script>",
      safety: "<p>Gloves</p>", notes: "", missing_info: ["Primary antibody dilution", "Blocking time"] } }] }) };
    return { finalMessage: async () => ({
    stop_reason: "tool_use", usage: { input_tokens: 5000, output_tokens: 900 },
    content: [{ type: "tool_use", name: "record_activities", input: { notes: "Check grant end date.", activities: [
      { category: "publication", title: "Paper in JACS", details: "", role: "corresponding author", start_date: "2025", end_date: "", amount: 0, status: "published", link: "https://doi.org/10.1/x" },
      { category: "grant", title: "NIH R01: New methods", details: "NIGMS", role: "PI", start_date: "2023-07", end_date: "2028-06", amount: 1800000, status: "funded", link: "" },
      { category: "teaching", title: "CHEM 341 Physical Chemistry", details: "Fall 2022, Fall 2023", role: "instructor", start_date: "2022-08-20", end_date: "", amount: 0, status: "completed", link: "javascript:alert(1)" },
      { category: "bogus", title: "drop me", details: "", role: "", start_date: "", end_date: "", amount: 0, status: "", link: "" },
    ] } }],
  }) }; } };
  }
}

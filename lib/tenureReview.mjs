// AI reviewer for tenure & promotion.
//  - Record review: reads the whole record (and recent daily logs) the way a tenure committee would, against the
//    faculty member's guidelines (McGill Faculty of Engineering by default). It rates Teaching, Research and
//    Service, lists strengths and gaps, and turns the gaps into prompts: questions asking for missing evidence,
//    and edits that make existing entries clearer for a committee.
//  - Draft review: reads a report or dossier draft and proposes specific text edits with a comment for each.
// A second agent checks every proposed edit and drops any that would add facts not in the record.
// Nothing is changed until the faculty member accepts it.
import Anthropic from "@anthropic-ai/sdk";
import { db } from "./backup.mjs";
import { AI_MODEL } from "./tenureAi.mjs";
import { tenureSettings, CATEGORIES, AREAS } from "./tenureLog.mjs";
import { guidelinesFor } from "./tenurePresets.mjs";

export const RATINGS = ["superior", "reasonable", "needs_work", "not_enough_evidence"];
const tkey = (t) => String(t || "").toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const PATCH_FIELDS = ["area", "category", "title", "details", "role", "start_date", "end_date", "status", "link", "amount"];

async function askTool(tool, prompt, maxTokens = 12000) {
  const msg = await new Anthropic().messages.stream({ model: AI_MODEL, max_tokens: maxTokens, tools: [tool], tool_choice: { type: "auto" },
    messages: [{ role: "user", content: prompt }] }).finalMessage();
  let out = msg.content.find((b) => b.type === "tool_use")?.input;
  if (!out) {
    const txt = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    try { out = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { out = null; }
  }
  return out;
}
const normDate = (v) => {
  const m = String(v || "").match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return m ? `${m[1]}-${m[2] || "01"}-${m[3] || "01"}` : null;
};
function cleanPatch(fix, entry) {
  const out = {};
  for (const f of PATCH_FIELDS) {
    if (!(f in (fix || {}))) continue;
    let v = fix[f];
    if (f === "area" && !AREAS.includes(v)) continue;
    if (f === "category" && !CATEGORIES.includes(v)) continue;
    if (f.endsWith("_date")) { v = normDate(v); if (!v) continue; }
    if (f === "link" && v && !/^https?:\/\//.test(v)) continue;
    if (f === "amount") { v = Number(v); if (!(v > 0)) continue; }
    if (["title", "details", "role", "status"].includes(f)) { v = String(v ?? "").slice(0, f === "details" ? 3000 : 400); if (f === "title" && !v.trim()) continue; }
    const cur = f.endsWith("_date") ? (entry[f] ? String(entry[f]).slice(0, 10) : null) : entry[f];
    if (String(cur ?? "") !== String(v ?? "")) out[f] = v;
  }
  return out;
}

const area = { type: "object", properties: {
  rating: { type: "string", enum: RATINGS, description: "Against the guidelines' standard for this area" },
  summary: { type: "string", description: "2-3 sentences, as a committee member would write them" },
  strengths: { type: "array", items: { type: "string" } },
  gaps: { type: "array", items: { type: "string" }, description: "What a committee would find missing or weak" },
}, required: ["rating", "summary"] };
const REVIEW_TOOL = {
  name: "record_review",
  description: "Record the committee-style review of the tenure & promotion record.",
  input_schema: { type: "object", properties: {
    overall: { type: "string", description: "Overall readiness against the standard, 3-5 sentences, honest and specific" },
    areas: { type: "object", properties: { teaching: area, research: area, service: area }, required: ["teaching", "research", "service"] },
    priorities: { type: "array", items: { type: "string" }, description: "The 3-6 most valuable things to do before the dossier is due, most important first" },
    questions: { type: "array", description: "Questions asking the faculty member for missing evidence or details", items: { type: "object", properties: {
      area: { type: "string", enum: AREAS }, activity_id: { type: ["integer", "null"], description: "The entry the question is about, or null for something not yet in the record" },
      question: { type: "string" }, why: { type: "string", description: "Why a committee would care" }, priority: { type: "string", enum: ["high", "medium", "low"] },
    }, required: ["area", "question", "why"] } },
    edits: { type: "array", description: "Changes to existing entries that make them clearer or more complete for a committee, using only facts already in the record", items: { type: "object", properties: {
      activity_id: { type: "integer" }, changes: { type: "object", description: `Fields to change: ${PATCH_FIELDS.join(", ")}` },
      why: { type: "string" }, priority: { type: "string", enum: ["high", "medium", "low"] },
    }, required: ["activity_id", "changes", "why"] } },
  }, required: ["overall", "areas"] },
};
const DRAFT_TOOL = {
  name: "record_draft_edits",
  description: "Record the review of a report draft.",
  input_schema: { type: "object", properties: {
    overall: { type: "string", description: "2-4 sentences on how the draft reads to a committee" },
    edits: { type: "array", items: { type: "object", properties: {
      find: { type: "string", description: "Exact text copied from the draft (a sentence or short passage), unique in the draft" },
      replace: { type: "string", description: "The improved text; an empty string removes it" },
      comment: { type: "string", description: "Why, as a reviewer's margin comment" },
      priority: { type: "string", enum: ["high", "medium", "low"] },
    }, required: ["find", "replace", "comment"] } },
    comments: { type: "array", items: { type: "string" }, description: "General points that are not a single text change" },
  }, required: ["overall"] },
};
const CHECK_TOOL = {
  name: "record_verdicts",
  description: "Keep or drop each proposed edit.",
  input_schema: { type: "object", properties: { verdicts: { type: "array", items: { type: "object", properties: {
    id: { type: "string" }, keep: { type: "boolean" }, reason: { type: "string" } }, required: ["id", "keep"] } } }, required: ["verdicts"] },
};
// Second agent: an edit may reword and reorganise, never invent.
async function verify(proposals, sourceLabel, source) {
  if (!proposals.length) return { kept: [], dropped: 0 };
  const ver = await askTool(CHECK_TOOL, `You are checking edits that an AI reviewer proposed for a faculty member's tenure & promotion ${sourceLabel}.
Keep an edit only if it is accurate: it may reword, reorganise, tighten, correct spelling, move an entry to the right area, or make an existing fact clearer. Drop any edit that adds a fact, number, name, date, outcome or claim that is not in the source below, that changes meaning, or that makes the text worse. Call record_verdicts once with a verdict for every id.

<proposed_edits>
${JSON.stringify(proposals.map((p) => p.view)).slice(0, 150000)}
</proposed_edits>
<source>
${source.slice(0, 150000)}
</source>`, 8000);
  const v = new Map((ver?.verdicts || []).map((x) => [String(x.id), x]));
  const kept = proposals.filter((p) => v.get(p.view.id)?.keep !== false);
  return { kept, dropped: proposals.length - kept.length };
}

async function save(sql, c, p) {
  const [row] = await sql`
    INSERT INTO tenure_suggestions (owner_id, check_id, kind, activity_id, report_id, item, patch, reason, severity, source, area, key)
    VALUES (${c.owner_id}, ${c.id}, ${p.kind}, ${p.activity_id || null}, ${p.report_id || null}, ${p.item ? JSON.stringify(p.item) : null}::jsonb,
            ${p.patch ? JSON.stringify(p.patch) : null}::jsonb, ${p.reason.slice(0, 1000)}, ${p.severity || null}, 'AI reviewer', ${p.area || null}, ${p.key.slice(0, 300)})
    ON CONFLICT (owner_id, key) DO NOTHING RETURNING id`;
  return !!row;
}

export async function runReview(c) {
  const sql = db();
  if (c.status !== "pending") return;
  await sql`UPDATE tenure_checks SET status = 'running' WHERE id = ${c.id}`;
  const s = await tenureSettings(c.owner_id);
  const name = s.display_name || c.full_name || "the faculty member";
  const summary = {};
  try {
    if (c.kind === "draft") await reviewDraft(sql, c, s, name, summary);
    else await reviewRecord(sql, c, s, name, summary);
    await sql`UPDATE tenure_checks SET status = 'done', finished_at = NOW(), summary = ${JSON.stringify(summary)}::jsonb WHERE id = ${c.id}`;
  } catch (e) {
    console.error("AI review failed", e);
    const m = String(e?.message || e);
    await sql`UPDATE tenure_checks SET status = 'error', finished_at = NOW(),
      error = ${m.includes("credit") ? "Your Netlify AI credits ran out." : m.slice(0, 400)} WHERE id = ${c.id}`;
  }
}

async function reviewRecord(sql, c, s, name, summary) {
  const record = await sql`SELECT id, area, category, title, details, role, start_date::text AS start_date, end_date::text AS end_date, status, link, amount
                           FROM pi_activities WHERE owner_id = ${c.owner_id} ORDER BY area, start_date DESC NULLS LAST, id`;
  const logs = await sql`SELECT log_date::text AS day, body FROM tenure_logs WHERE owner_id = ${c.owner_id} AND log_date > NOW() - INTERVAL '120 days' ORDER BY log_date DESC LIMIT 60`;
  let mentees = null, protocols = null;
  try {
    [{ mentees, protocols }] = await sql`SELECT
      (SELECT COUNT(DISTINCT lm.member_id)::int FROM lab_members lm
         WHERE lm.lab_id IN (SELECT lab_id FROM lab_members WHERE member_id = ${c.owner_id} AND role = 'owner') AND lm.member_id <> ${c.owner_id}) AS mentees,
      (SELECT COUNT(*)::int FROM protocols p WHERE p.lab_id IN (SELECT lab_id FROM lab_members WHERE member_id = ${c.owner_id} AND role = 'owner') AND p.status = 'approved') AS protocols`;
  } catch { /* context only */ }
  const today = new Date().toISOString().slice(0, 10);
  const out = await askTool(REVIEW_TOOL, `You are an experienced member of a tenure & promotion committee giving ${name}${s.institution ? ` (${s.institution})` : ""} a candid, constructive mid-course review of their record, so they know exactly what to strengthen and what to document better. Today is ${today}.
${s.career_stage ? `Career stage: ${s.career_stage}\n` : ""}
Their institution's guidelines (judge against these, and use their language):
${guidelinesFor(s).slice(0, 12000)}

How to review:
- Rate Teaching, Research and Service against the guidelines' standard. Use "not_enough_evidence" when the record is too thin to judge, rather than guessing. Be honest; do not inflate.
- Strengths and gaps must point to specific entries or to what is missing (for example: no teaching evaluations, no evidence of impact, no external letters' likely referees, no sole-PI funding, missing student outcomes, service only internal).
- Questions: ask for the evidence a committee would want that is not in the record (scores, enrolment, outcomes, citations, role, amounts, student placements, invited vs contributed). Attach activity_id when a question is about one entry. At most 15, most valuable first.
- Edits: improve existing entries only with facts already in them: clearer titles, details rewritten to state role and impact, misfiled area or type corrected, inconsistent status fixed. Never invent numbers, names, outcomes or dates. At most 15.
- Lab context from the app: ${mentees ?? "unknown"} lab members mentored in their lab space, ${protocols ?? "unknown"} approved lab protocols.
Call record_review once.

<record>
${JSON.stringify(record.slice(0, 600))}
</record>
<recent_daily_logs>
${JSON.stringify(logs).slice(0, 30000)}
</recent_daily_logs>`, 16000);
  if (!out) throw new Error("The reviewer didn't return a review. Try again.");
  const areas = {};
  for (const a of AREAS) {
    const x = out.areas?.[a] || {};
    areas[a] = { rating: RATINGS.includes(x.rating) ? x.rating : "not_enough_evidence", summary: String(x.summary || "").slice(0, 1500),
      strengths: (x.strengths || []).map(String).slice(0, 8), gaps: (x.gaps || []).map(String).slice(0, 8) };
  }
  Object.assign(summary, { overall: String(out.overall || "").slice(0, 3000), areas, priorities: (out.priorities || []).map(String).slice(0, 8),
    entries: record.length, questions: 0, edits: 0, dropped_by_verifier: 0 });

  const byId = new Map(record.map((e) => [e.id, e]));
  const sev = (p) => (["high", "medium", "low"].includes(p) ? p : "medium");
  for (const q of (out.questions || []).slice(0, 15)) {
    const text = String(q.question || "").trim();
    if (!text) continue;
    const e = byId.get(Number(q.activity_id));
    if (await save(sql, c, { kind: "question", activity_id: e?.id, area: e?.area || (AREAS.includes(q.area) ? q.area : null), item: { question: text.slice(0, 600) },
      reason: String(q.why || "").slice(0, 600) || "A committee would look for this.", severity: sev(q.priority),
      key: `q:${e?.id || "x"}:${tkey(text).slice(0, 80)}` })) summary.questions++;
  }
  const proposals = [];
  for (const [i, ed] of (out.edits || []).slice(0, 15).entries()) {
    const e = byId.get(Number(ed.activity_id));
    if (!e) continue;
    const patch = cleanPatch(ed.changes, e);
    if (!Object.keys(patch).length) continue;
    proposals.push({ kind: "edit", activity_id: e.id, area: patch.area || e.area, patch, reason: String(ed.why || "Clearer for a committee.").slice(0, 600), severity: sev(ed.priority),
      key: `edit:${e.id}:${Object.keys(patch).sort().join(",")}:${tkey(JSON.stringify(patch)).slice(0, 60)}`,
      view: { id: `e${i}`, entry: e, proposed_changes: patch, why: ed.why } });
  }
  const { kept, dropped } = await verify(proposals, "record", JSON.stringify(record));
  summary.dropped_by_verifier = dropped;
  for (const p of kept) if (await save(sql, c, p)) summary.edits++;
}

async function reviewDraft(sql, c, s, name, summary) {
  const [r] = await sql`SELECT id, kind, title, content, period_start::text AS period_start, period_end::text AS period_end FROM tenure_reports WHERE id = ${c.report_id} AND owner_id = ${c.owner_id}`;
  if (!r?.content) throw new Error("That report has no text to review yet.");
  const record = await sql`SELECT id, area, category, title, details, role, start_date::text AS start_date, status, amount FROM pi_activities WHERE owner_id = ${c.owner_id} ORDER BY id`;
  const out = await askTool(DRAFT_TOOL, `You are a senior colleague on a tenure & promotion committee reading a draft ${r.kind} document by ${name}${s.institution ? ` (${s.institution})` : ""}. Give the margin edits that would most improve how it reads to a committee: stronger and clearer claims backed by the record, impact stated rather than activity listed, Teaching / Research / Service kept distinct, the guidelines' criteria addressed explicitly, vague or repetitive wording tightened, mistakes fixed.
Rules: each "find" must be copied exactly from the draft. Use only facts in the draft or the record; never invent numbers, names or outcomes. If evidence is missing, say so in "comments" instead. At most 20 edits, most important first. Call record_draft_edits once.

Guidelines:
${guidelinesFor(s).slice(0, 8000)}

<draft>
${r.content.slice(0, 120000)}
</draft>
<record>
${JSON.stringify(record.slice(0, 500)).slice(0, 60000)}
</record>`, 16000);
  if (!out) throw new Error("The reviewer didn't return a review. Try again.");
  Object.assign(summary, { overall: String(out.overall || "").slice(0, 2000), comments: (out.comments || []).map(String).slice(0, 10), edits: 0, dropped_by_verifier: 0 });
  const proposals = [];
  for (const [i, ed] of (out.edits || []).slice(0, 20).entries()) {
    const find = String(ed.find || ""), replace = String(ed.replace ?? "");
    if (find.length < 3 || find === replace || r.content.split(find).length !== 2) continue; // must match exactly once
    proposals.push({ kind: "draft_edit", report_id: r.id, item: { find: find.slice(0, 4000), replace: replace.slice(0, 6000) }, reason: String(ed.comment || "").slice(0, 600) || "Reads better.",
      severity: ["high", "medium", "low"].includes(ed.priority) ? ed.priority : "medium", key: `draft:${r.id}:${c.id}:${i}`,
      view: { id: `d${i}`, find, replace, comment: ed.comment } });
  }
  const { kept, dropped } = await verify(proposals, "report draft", `${r.content}\n\n<record>${JSON.stringify(record)}</record>`);
  summary.dropped_by_verifier = dropped;
  for (const p of kept) if (await save(sql, c, p)) summary.edits++;
}

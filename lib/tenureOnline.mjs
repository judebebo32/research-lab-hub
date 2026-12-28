// Weekly online check of a faculty member's tenure record.
//  1. Collect: their works from ORCID, OpenAlex and Crossref (matched by ORCID iD, so namesakes are excluded),
//     citation metrics from OpenAlex, and talks/awards/news from pages they choose to watch.
//  2. Compare with the record: new items, and corrections to existing entries (DOI, year, status).
//  3. Auditor agent (AI): reviews the whole record for mistakes, duplicates, misfiled areas, missing details.
//  4. Verifier agent (AI): independently checks every proposed change against its source and drops anything
//     not supported.
// Nothing is changed automatically: each finding becomes a suggestion to accept or dismiss.
import Anthropic from "@anthropic-ai/sdk";
import { db } from "./backup.mjs";
import { AI_MODEL } from "./tenureAi.mjs";
import { tenureSettings, CATEGORIES, AREAS, defaultArea } from "./tenureLog.mjs";
import { guidelinesFor } from "./tenurePresets.mjs";

const UA = "ResearchLabHub/1.0 (+https://github.com/judebebo32/research-lab-hub)";
export const ORCID_RE = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;
const normDoi = (d) => String(d || "").trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, "").replace(/^doi:\s*/, "") || null;
const tkey = (t) => String(t || "").toLowerCase().replace(/<[^>]+>/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const doiIn = (s) => { const m = String(s || "").match(/10\.\d{4,9}\/[^\s"<>]+/i); return m ? m[0].replace(/[.,;)]+$/, "").toLowerCase() : null; };

async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return res.json();
}

// ---------- 1. collect ----------
async function fromOpenAlex(orcid) {
  const works = [];
  let cursor = "*";
  for (let page = 0; page < 5 && cursor; page++) {
    const j = await getJson(`https://api.openalex.org/works?filter=author.orcid:${orcid}&per-page=200&cursor=${encodeURIComponent(cursor)}`);
    for (const w of j.results || []) {
      works.push({
        doi: normDoi(w.doi), title: w.title || w.display_name, year: w.publication_year, date: w.publication_date,
        type: w.type, venue: w.primary_location?.source?.display_name || null,
        volume: w.biblio?.volume || null, issue: w.biblio?.issue || null,
        pages: w.biblio?.first_page ? `${w.biblio.first_page}${w.biblio.last_page ? "–" + w.biblio.last_page : ""}` : null,
        authors: (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean),
        cited_by: w.cited_by_count ?? null, source: "OpenAlex", url: w.doi || w.id,
      });
    }
    cursor = j.meta?.next_cursor;
    if (!j.results?.length) break;
  }
  let metrics = null;
  try {
    const a = await getJson(`https://api.openalex.org/authors/orcid:${orcid}`);
    metrics = { works: a.works_count, citations: a.cited_by_count, h_index: a.summary_stats?.h_index ?? null, i10_index: a.summary_stats?.i10_index ?? null };
  } catch { /* optional */ }
  return { works, metrics };
}
async function fromCrossref(orcid) {
  const j = await getJson(`https://api.crossref.org/works?filter=orcid:${orcid}&rows=500&select=DOI,title,container-title,issued,type,volume,issue,page,author`);
  return (j.message?.items || []).map((w) => ({
    doi: normDoi(w.DOI), title: (w.title || [])[0], year: w.issued?.["date-parts"]?.[0]?.[0] || null, type: w.type,
    venue: (w["container-title"] || [])[0] || null, volume: w.volume || null, issue: w.issue || null, pages: w.page || null,
    authors: (w.author || []).map((a) => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean), source: "Crossref",
    url: w.DOI ? `https://doi.org/${w.DOI}` : null,
  }));
}
async function fromOrcid(orcid) {
  const j = await getJson(`https://pub.orcid.org/v3.0/${orcid}/works`);
  const out = [];
  for (const g of j.group || []) {
    const s = g["work-summary"]?.[0];
    if (!s) continue;
    const ids = s["external-ids"]?.["external-id"] || [];
    const doi = normDoi(ids.find((x) => x["external-id-type"] === "doi")?.["external-id-value"]);
    out.push({ doi, title: s.title?.title?.value, year: Number(s["publication-date"]?.year?.value) || null, type: s.type,
      venue: s["journal-title"]?.value || null, authors: [], source: "ORCID", url: doi ? `https://doi.org/${doi}` : `https://orcid.org/${orcid}` });
  }
  return out;
}
// Merge the three sources: one record per DOI (or per title when there's no DOI); richer fields win.
export function mergeWorks(lists) {
  const map = new Map();
  for (const w of lists.flat()) {
    if (!w?.title) continue;
    const k = w.doi || `t:${tkey(w.title).slice(0, 80)}`;
    const cur = map.get(k);
    if (!cur) { map.set(k, { ...w, sources: [w.source] }); continue; }
    for (const f of ["doi", "year", "date", "venue", "volume", "issue", "pages", "type", "url"]) if (!cur[f] && w[f]) cur[f] = w[f];
    if (!cur.authors?.length && w.authors?.length) cur.authors = w.authors;
    if (w.cited_by != null) cur.cited_by = w.cited_by;
    if (!cur.sources.includes(w.source)) cur.sources.push(w.source);
  }
  const withDoi = new Set([...map.values()].filter((w) => w.doi).map((w) => tkey(w.title).slice(0, 80)));
  return [...map.values()].filter((w) => w.doi || !withDoi.has(tkey(w.title).slice(0, 80)));
}
export function citation(w) {
  const names = w.authors?.length ? (w.authors.length > 8 ? w.authors.slice(0, 8).join(", ") + ", et al." : w.authors.join(", ")) : "";
  const venue = [w.venue, w.volume ? `${w.volume}${w.issue ? `(${w.issue})` : ""}` : null].filter(Boolean).join(" ");
  return `${names ? names + " " : ""}${w.year ? `(${w.year}) ` : ""}${w.title}.${venue ? ` ${venue}` : ""}${w.pages ? `:${w.pages}` : ""}`.replace(/\s+/g, " ").trim();
}

// Watched pages (news, conference listings): plain text for the AI to read.
async function pageText(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" } });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  const html = await res.text();
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim().slice(0, 40000);
}

// ---------- AI agents ----------
async function askTool(tool, prompt, maxTokens = 8000) {
  const msg = await new Anthropic().messages.stream({ model: AI_MODEL, max_tokens: maxTokens, tools: [tool], tool_choice: { type: "auto" },
    messages: [{ role: "user", content: prompt }] }).finalMessage();
  let out = msg.content.find((b) => b.type === "tool_use")?.input;
  if (!out) {
    const txt = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    try { out = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { out = null; }
  }
  return out;
}
const NEWS_TOOL = {
  name: "record_news_items",
  description: "List talks, presentations, awards, grants and outreach by the named faculty member found on the web page.",
  input_schema: { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object",
    required: ["area", "category", "title", "date", "details", "evidence", "source_url"],
    properties: {
      area: { type: "string", enum: AREAS }, category: { type: "string", enum: CATEGORIES },
      title: { type: "string", description: "Dossier-style entry title, e.g. 'Invited talk, “…”, Penn State Chemical Engineering seminar'." },
      date: { type: "string", description: "YYYY-MM-DD, YYYY-MM or YYYY; empty if not stated." },
      details: { type: "string" }, evidence: { type: "string", description: "A short quote (under 25 words) from the page showing it is about the faculty member." },
      source_url: { type: "string" },
    } } } } },
};
const AUDIT_TOOL = {
  name: "record_issues",
  description: "Report problems found in the tenure record.",
  input_schema: { type: "object", required: ["issues"], properties: { issues: { type: "array", items: { type: "object",
    required: ["activity_id", "problem", "severity", "fix"],
    properties: {
      activity_id: { type: "integer", description: "id of the record entry with the problem" },
      problem: { type: "string", description: "One or two plain sentences: what is wrong and why it matters for the dossier." },
      severity: { type: "string", enum: ["high", "medium", "low"] },
      fix: { type: "object", description: "Field changes that would fix it, using only facts given. Empty object if the faculty member must decide or delete the entry.",
        properties: { area: { type: "string", enum: AREAS }, category: { type: "string", enum: CATEGORIES }, title: { type: "string" }, details: { type: "string" }, role: { type: "string" },
          start_date: { type: "string" }, end_date: { type: "string" }, status: { type: "string" }, link: { type: "string" }, amount: { type: "number" } } },
    } } } } },
};
const VERIFY_TOOL = {
  name: "record_verdicts",
  description: "Decide which proposed changes are supported by the evidence.",
  input_schema: { type: "object", required: ["verdicts"], properties: { verdicts: { type: "array", items: { type: "object",
    required: ["id", "keep", "note"], properties: { id: { type: "string" }, keep: { type: "boolean" }, note: { type: "string", description: "Why kept or dropped, one sentence." } } } } } },
};

const normDate = (s) => { const t = String(s || "").trim(); return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : /^\d{4}-\d{2}$/.test(t) ? `${t}-01` : /^\d{4}$/.test(t) ? `${t}-01-01` : null; };
const PATCH_FIELDS = ["area", "category", "title", "details", "role", "start_date", "end_date", "status", "link", "amount"];
function cleanPatch(fix, entry) {
  const out = {};
  for (const f of PATCH_FIELDS) {
    if (!(f in (fix || {}))) continue;
    let v = fix[f];
    if (f === "area" && !AREAS.includes(v)) continue;
    if (f === "category" && !CATEGORIES.includes(v)) continue;
    if (f === "start_date" || f === "end_date") { v = normDate(v); if (!v) continue; }
    if (f === "link" && v && !/^https?:\/\//.test(v)) continue;
    if (f === "amount") { v = Number(v); if (!(v > 0)) continue; }
    if (["title", "details", "role", "status"].includes(f)) { v = String(v ?? "").slice(0, f === "details" ? 2000 : 400); if (f === "title" && !v.trim()) continue; }
    const cur = f.endsWith("_date") ? (entry[f] ? String(entry[f]).slice(0, 10) : null) : entry[f];
    if (String(cur ?? "") !== String(v ?? "")) out[f] = v;
  }
  return out;
}

// ---------- the check ----------
export async function runCheck(checkId) {
  const sql = db();
  const [c] = await sql`SELECT c.*, m.full_name, m.email FROM tenure_checks c JOIN members m ON m.id = c.owner_id WHERE c.id = ${checkId}`;
  if (!c || c.status !== "pending") return;
  if (c.kind === "review" || c.kind === "draft") return (await import("./tenureReview.mjs")).runReview(c);
  await sql`UPDATE tenure_checks SET status = 'running' WHERE id = ${c.id}`;
  const s = await tenureSettings(c.owner_id);
  const name = s.display_name || c.full_name || "the faculty member";
  const summary = { sources: {}, new: 0, corrections: 0, issues: 0, dropped_by_verifier: 0, metrics: null, works_found: 0 };
  try {
    const record = await sql`SELECT id, area, category, title, details, role, start_date::text AS start_date, end_date::text AS end_date, status, link, amount
                             FROM pi_activities WHERE owner_id = ${c.owner_id} ORDER BY id`;
    const proposals = [];

    // 1–2. Scholarly databases, matched by ORCID iD
    let works = [];
    if (ORCID_RE.test(s.orcid || "")) {
      const [oa, cr, oc] = await Promise.allSettled([fromOpenAlex(s.orcid), fromCrossref(s.orcid), fromOrcid(s.orcid)]);
      summary.sources.OpenAlex = oa.status === "fulfilled" ? oa.value.works.length : `unavailable (${oa.reason?.message})`;
      summary.sources.Crossref = cr.status === "fulfilled" ? cr.value.length : `unavailable (${cr.reason?.message})`;
      summary.sources.ORCID = oc.status === "fulfilled" ? oc.value.length : `unavailable (${oc.reason?.message})`;
      if (oa.status === "fulfilled") summary.metrics = oa.value.metrics;
      works = mergeWorks([oa.value?.works || [], cr.value || [], oc.value || []]);
      summary.works_found = works.length;
      const byDoi = new Map(), byTitle = new Map();
      for (const e of record) {
        const d = doiIn(e.link) || doiIn(e.details) || doiIn(e.title);
        if (d) byDoi.set(d, e);
        if (e.category === "publication") byTitle.set(tkey(e.title), e);
      }
      const findEntry = (w) => {
        if (w.doi && byDoi.has(w.doi)) return byDoi.get(w.doi);
        const t = tkey(w.title);
        if (t.length < 20) return null;
        for (const [k, e] of byTitle) if (k.includes(t.slice(0, 60)) || t.includes(k.slice(0, 60))) return e;
        return null;
      };
      for (const w of works) {
        if (!w.year || w.year < 1980) continue;
        const e = findEntry(w);
        const src = w.sources.join(" + ");
        const link = w.doi ? `https://doi.org/${w.doi}` : (w.url || "");
        if (!e) {
          proposals.push({ kind: "new", item: { area: "research", category: "publication", title: citation(w),
            details: [w.type ? w.type.replace(/-/g, " ") : null, w.cited_by != null ? `cited ${w.cited_by} times (OpenAlex)` : null].filter(Boolean).join(" · "),
            role: "", start_date: w.date || `${w.year}-01-01`, end_date: null, status: "published", link, amount: null },
            reason: `Listed under your ORCID iD in ${src} but not in your record.`, source: src, source_url: link, key: `new:${w.doi || tkey(w.title).slice(0, 80)}` });
          continue;
        }
        const fix = {}, why = [];
        if (w.doi && !doiIn(e.link)) { fix.link = link; why.push("adds the DOI link"); }
        const y = e.start_date ? Number(e.start_date.slice(0, 4)) : null;
        if (y && y !== w.year && Math.abs(y - w.year) <= 3) { fix.start_date = w.date || `${w.year}-01-01`; why.push(`the publication year is ${w.year}, not ${y}`); }
        if (!y) { fix.start_date = w.date || `${w.year}-01-01`; why.push(`adds the publication date (${w.year})`); }
        if (/(under review|submitted|in review|accepted|in press)/i.test(e.status || "")) { fix.status = "published"; why.push(`it is now published${w.venue ? ` in ${w.venue}` : ""}`); }
        const patch = cleanPatch(fix, e);
        if (Object.keys(patch).length) {
          proposals.push({ kind: "correction", activity_id: e.id, patch, reason: `${src}: ${why.join("; ")}.`, source: src, source_url: link,
            key: `fix:${e.id}:${Object.entries(patch).map(([k, v]) => `${k}=${v}`).join("|")}` });
        }
      }
    } else {
      summary.sources.note = "Add your ORCID iD in Settings to check publication databases.";
    }

    // Watched pages: talks, awards, outreach and news
    const pages = (s.watch_urls || []).filter((u) => /^https?:\/\//.test(u)).slice(0, 8);
    for (const url of pages) {
      const host = new URL(url).host;
      try {
        const text = await pageText(url);
        const out = await askTool(NEWS_TOOL, `Faculty member: ${name}${s.name_variants ? ` (also written as: ${s.name_variants})` : ""}${s.institution ? `, ${s.institution}` : ""}.
Below is the text of ${url}. List ONLY talks, presentations, awards and honors, grants, outreach or media items that are explicitly about this person (they gave the talk, received the award, led the activity). Ignore other people with similar names and anything not clearly about them. Each item needs a short quote from the page as evidence. Call record_news_items once (an empty list is fine).

<page url="${url}">
${text}
</page>`, 6000);
        let n = 0;
        for (const it of out?.items || []) {
          if (!CATEGORIES.includes(it.category) || !String(it.title || "").trim()) continue;
          const k = tkey(it.title).slice(0, 80);
          if (record.some((e) => { const t = tkey(e.title); return t.includes(k.slice(0, 40)) || k.includes(t.slice(0, 40)); })) continue;
          proposals.push({ kind: "new", item: { area: AREAS.includes(it.area) ? it.area : defaultArea(it.category), category: it.category, title: String(it.title).slice(0, 300),
            details: String(it.details || "").slice(0, 1000), role: "", start_date: normDate(it.date), end_date: null, status: "", link: /^https?:\/\//.test(it.source_url || "") ? it.source_url : url, amount: null },
            reason: `Found on ${host}: “${String(it.evidence || "").slice(0, 200)}”`, source: host, source_url: url, key: `news:${k}`, evidence: it.evidence });
          n++;
        }
        summary.sources[host] = n;
      } catch (e) { summary.sources[host] = `unavailable (${e.message})`; }
    }

    // 3. Auditor agent: reviews everything already in the record against the database facts.
    if (record.length) {
      const facts = works.slice(0, 400).map((w) => ({ doi: w.doi, title: w.title, year: w.year, venue: w.venue, type: w.type }));
      const audit = await askTool(AUDIT_TOOL, `You are auditing the tenure & promotion record of ${name}${s.institution ? ` (${s.institution})` : ""} before it goes into a dossier organised as Teaching, Research and Service.
Their institution's guidelines: ${guidelinesFor(s).slice(0, 4000)}

Find real problems only:
- duplicates (the same paper, course, grant or role entered twice; say which id to keep),
- entries that contradict the scholarly database facts below (wrong year, journal or title),
- publications that do not appear to be authored by this person,
- entries filed under the wrong area (Teaching / Research / Service) or wrong type,
- impossible or inconsistent values (end before start, "current" grants that ended long ago, future dates for completed work, funded grants with no amount, missing role),
- spelling mistakes in titles.
Use only the information given. Do not report style preferences. Propose a "fix" only when the correct value is clear from the data; otherwise leave fix empty and explain. Call record_issues once (an empty list is fine).

<record>
${JSON.stringify(record.slice(0, 500))}
</record>
<scholarly_database_facts source="ORCID, OpenAlex, Crossref (matched by ORCID iD ${s.orcid || "not set"})">
${JSON.stringify(facts)}
</scholarly_database_facts>`, 12000);
      const byId = new Map(record.map((e) => [e.id, e]));
      for (const is of audit?.issues || []) {
        const e = byId.get(Number(is.activity_id));
        if (!e || !String(is.problem || "").trim()) continue;
        const patch = cleanPatch(is.fix, e);
        proposals.push({ kind: "issue", activity_id: e.id, patch: Object.keys(patch).length ? patch : null, reason: String(is.problem).slice(0, 600),
          severity: ["high", "medium", "low"].includes(is.severity) ? is.severity : "medium", source: "AI review",
          key: `issue:${e.id}:${tkey(is.problem).slice(0, 60)}` });
      }
    }

    // 4. Verifier agent: an independent second look at every proposal; unsupported ones are dropped.
    const open = proposals.map((p, i) => ({ ...p, pid: `p${i}` }));
    let kept = open;
    if (open.length) {
      const view = open.map((p) => ({ id: p.pid, kind: p.kind, entry: p.activity_id ? record.find((e) => e.id === p.activity_id) : null,
        proposed_new_entry: p.item || null, proposed_changes: p.patch || null, reason: p.reason, source: p.source, evidence: p.evidence || null }));
      const ver = await askTool(VERIFY_TOOL, `You are a careful second reviewer checking proposed updates to ${name}'s tenure record before they are shown to them.
Keep a proposal only if it is accurate and supported: new publications must come from the scholarly databases (matched by ORCID iD); news items must have evidence that clearly refers to this person; corrections must not introduce errors; issues must be real problems, not preferences. Drop speculative, duplicate or wrong proposals. Call record_verdicts once with a verdict for every id.

<proposals>
${JSON.stringify(view).slice(0, 150000)}
</proposals>
<scholarly_database_facts>
${JSON.stringify(works.slice(0, 300).map((w) => ({ doi: w.doi, title: w.title, year: w.year, venue: w.venue })))}
</scholarly_database_facts>`, 8000);
      const verdict = new Map((ver?.verdicts || []).map((v) => [String(v.id), v]));
      kept = open.filter((p) => {
        const v = verdict.get(p.pid);
        if (v && v.keep === false) { summary.dropped_by_verifier++; return false; }
        return true;
      });
    }

    for (const p of kept) {
      const [row] = await sql`
        INSERT INTO tenure_suggestions (owner_id, check_id, kind, activity_id, item, patch, reason, severity, source, source_url, key)
        VALUES (${c.owner_id}, ${c.id}, ${p.kind}, ${p.activity_id || null}, ${p.item ? JSON.stringify(p.item) : null}::jsonb,
                ${p.patch ? JSON.stringify(p.patch) : null}::jsonb, ${p.reason}, ${p.severity || null}, ${p.source || null}, ${p.source_url || null}, ${p.key.slice(0, 300)})
        ON CONFLICT (owner_id, key) DO NOTHING RETURNING id`;
      if (row) summary[p.kind === "new" ? "new" : p.kind === "correction" ? "corrections" : "issues"]++;
    }
    await sql`UPDATE tenure_checks SET status = 'done', finished_at = NOW(), summary = ${JSON.stringify(summary)}::jsonb WHERE id = ${c.id}`;
  } catch (e) {
    console.error("online check failed", e);
    const m = String(e?.message || e);
    await sql`UPDATE tenure_checks SET status = 'error', finished_at = NOW(), summary = ${JSON.stringify(summary)}::jsonb,
      error = ${m.includes("credit") ? "Your Netlify AI credits ran out." : m.slice(0, 400)} WHERE id = ${c.id}`;
  }
}

// Daily tenure logs, reminders and reports (weekly, monthly, annual, dossier).
// AI (Claude through Netlify AI Gateway) sorts free-text logs into record entries and writes reports;
// emails go out through the faculty member's own connected Gmail, or Resend when the platform has it.
import Anthropic from "@anthropic-ai/sdk";
import { db, getSetting, setSetting, googleAccessToken, internalSecret } from "./backup.mjs";
import { aiInputs, AI_MODEL } from "./tenureAi.mjs";
import { DEFAULT_PRESET, guidelinesFor, dossierOutlineFor } from "./tenurePresets.mjs";

export const CATEGORIES = ["publication", "grant", "teaching", "service", "mentoring", "presentation", "award", "outreach", "other"];
export const CATEGORY_LABEL = {
  publication: "Publications", grant: "Grants & funding", teaching: "Teaching", service: "Service", mentoring: "Mentoring & advising",
  presentation: "Presentations", award: "Awards & honors", outreach: "Outreach", other: "Other",
};
export const AREAS = ["teaching", "research", "service"];
export const AREA_LABEL = { teaching: "Teaching", research: "Research", service: "Service" };
export const defaultArea = (c) => (["teaching", "mentoring"].includes(c) ? "teaching" : ["service", "outreach"].includes(c) ? "service" : "research");
export const tkey = (memberId) => `tenure:${memberId}`;
const env = (k) => globalThis.Netlify?.env?.get(k) ?? process.env[k];
export const DEFAULT_SETTINGS = {
  reminder: true, reminder_time: "17:00", reminder_days: [1, 2, 3, 4, 5], timezone: "America/New_York",
  weekly: true, monthly: true, email: null, guidelines: "", preset: DEFAULT_PRESET,
  online_check: true, orcid: "", name_variants: "", institution: "", watch_urls: [],
  ai_review: true, career_stage: "",
};
export async function tenureSettings(memberId) {
  return { ...DEFAULT_SETTINGS, ...((await getSetting(tkey(memberId))) || {}) };
}

// ---------- dates in a person's own time zone ----------
export function localParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export function previousWeek(today) { // Monday–Sunday before the week containing `today`
  const wd = new Date(today + "T12:00:00Z").getUTCDay();
  const thisMonday = addDays(today, -((wd + 6) % 7));
  return [addDays(thisMonday, -7), addDays(thisMonday, -1)];
}
export function previousMonth(today) {
  const [y, m] = today.split("-").map(Number);
  const start = new Date(Date.UTC(m === 1 ? y - 1 : y, (m + 10) % 12, 1)).toISOString().slice(0, 10);
  const end = addDays(`${today.slice(0, 7)}-01`, -1);
  return [start, end];
}
const fmtDay = (d) => new Date(String(d).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const fmtRange = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);

// ---------- email ----------
const b64url = (s) => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encHeader = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`);
const oneLine = (v) => String(v || "").replace(/[\r\n]+/g, " ").trim();
export const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// The member's own Gmail connection (made in Scheduling), from any lab where they connected it.
async function gmailFor(memberId) {
  const sql = db();
  const rows = await sql`SELECT key, value FROM app_settings WHERE key LIKE ${"gmail:%:" + memberId}`;
  for (const r of rows) {
    const labId = Number(r.key.split(":")[1]);
    const lab = (await getSetting(`google:${labId}`)) || {};
    if (r.value?.refresh_token && lab.client_id && r.value.client_id === lab.client_id) {
      try { return { token: await googleAccessToken({ ...lab, refresh_token: r.value.refresh_token }), email: r.value.email }; } catch { /* try next */ }
    }
  }
  return null;
}
export async function emailChannel(memberId) {
  if (env("RESEND_API_KEY") && env("EMAIL_FROM")) return "resend";
  const g = await gmailFor(memberId);
  return g ? "gmail" : null;
}
// Sends an email to the member themself. Returns the channel used, or throws.
export async function emailMember(memberId, to, { subject, text, html }) {
  if (env("RESEND_API_KEY") && env("EMAIL_FROM")) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env("EMAIL_FROM"), to, subject, text, html }),
    });
    if (!res.ok) throw new Error(`Email service error (${res.status})`);
    return "resend";
  }
  const g = await gmailFor(memberId);
  if (!g) throw new Error("No email connection. Connect Gmail in Scheduling to get emails.");
  const boundary = "b" + crypto.randomUUID().replace(/-/g, "");
  const raw = [`To: <${oneLine(to)}>`, `Subject: ${encHeader(oneLine(subject))}`, "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(text, "utf8").toString("base64"),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", Buffer.from(html, "utf8").toString("base64"),
    `--${boundary}--`, ""].join("\r\n");
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST", headers: { Authorization: `Bearer ${g.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw: b64url(raw) }),
  });
  if (!res.ok) throw new Error(`Gmail didn't send the email (${res.status})`);
  return "gmail";
}
function emailShell(heading, bodyHtml, button, footer) {
  return `<!doctype html><html><body style="margin:0;background:#f5f4ef;font-family:Arial,Helvetica,sans-serif;color:#1d2b26">
<div style="max-width:640px;margin:0 auto;padding:24px 16px"><div style="background:#fff;border:1px solid #e3e1d9;border-radius:12px;padding:24px">
<h2 style="margin:0 0 14px;font-size:20px">${escHtml(heading)}</h2>${bodyHtml}
${button ? `<p style="margin:22px 0 4px"><a href="${escHtml(button.url)}" style="background:#1f6f54;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">${escHtml(button.text)}</a></p>` : ""}
</div><p style="font-size:12px;color:#8a918c;text-align:center;margin-top:14px">${escHtml(footer)}</p></div></body></html>`;
}
// Small Markdown-to-HTML for emails (headings, bold, italics, bullets, paragraphs).
export function mdToHtml(md) {
  const inline = (s) => escHtml(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  const out = []; let list = null;
  for (const line of String(md || "").split("\n")) {
    const h = line.match(/^(#{1,4})\s+(.*)$/), li = line.match(/^\s*[-*]\s+(.*)$/), ol = line.match(/^\s*\d+\.\s+(.*)$/);
    if ((li || ol) && !list) { list = li ? "ul" : "ol"; out.push(`<${list} style="margin:0 0 12px;padding-left:20px">`); }
    if (!(li || ol) && list) { out.push(`</${list}>`); list = null; }
    if (h) out.push(`<h${Math.min(4, h[1].length + 1)} style="margin:18px 0 8px">${inline(h[2])}</h${Math.min(4, h[1].length + 1)}>`);
    else if (li || ol) out.push(`<li style="margin:0 0 4px">${inline((li || ol)[1])}</li>`);
    else if (line.trim()) out.push(`<p style="margin:0 0 10px;line-height:1.5">${inline(line)}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return out.join("\n");
}

// ---------- sorting a daily log into record entries ----------
const LOG_TOOL = {
  name: "record_log_items",
  description: "Turn a faculty member's daily work log into tenure-and-promotion record entries.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            area: { type: "string", enum: ["teaching", "research", "service"], description: "Dossier area. Teaching: courses, curriculum, advising and mentoring students. Research: publications, grants, presentations, research awards, research mentoring of lab students. Service: department/university/professional service, reviewing, editorial work, outreach." },
            category: { type: "string", enum: CATEGORIES },
            title: { type: "string", description: "Short, specific entry title as it would appear in a dossier, e.g. 'Guest lecture on hydrogen storage, CHEG 470' or 'Reviewer, Fuel (Elsevier)'." },
            details: { type: "string", description: "Concrete specifics from the log: people, numbers, venue, outcome. Empty if none." },
            role: { type: "string", description: "The faculty member's role (PI, instructor, advisor, reviewer, chair, presenter…) or empty." },
            date: { type: "string", description: "YYYY-MM-DD of the activity; the log date unless the text says otherwise." },
            status: { type: "string", description: "e.g. submitted, completed, in progress, accepted, funded; empty if unclear." },
            amount: { type: "number", description: "Grant dollars if stated, else 0." },
          },
          required: ["area", "category", "title", "details", "role", "date", "status", "amount"],
        },
      },
      notes: { type: "string", description: "Short note on anything unclear or worth recording later (e.g. 'Add the DOI once published'). Empty if none." },
    },
    required: ["items", "notes"],
  },
};
const normDate = (s, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? s : fallback);

export async function runLogJob(jobId) {
  const sql = db();
  const [job] = await sql`SELECT j.*, m.full_name, m.email FROM ai_jobs j JOIN members m ON m.id = j.owner_id WHERE j.id = ${jobId}`;
  if (!job || job.status !== "pending" || job.kind !== "log") return;
  await sql`UPDATE ai_jobs SET status = 'running' WHERE id = ${jobId}`;
  try {
    const input = await aiInputs().get(String(jobId), { type: "json" });
    if (!input) throw new Error("The log was not found");
    const msg = await new Anthropic().messages.stream({
      model: AI_MODEL, max_tokens: 8000, tools: [LOG_TOOL], tool_choice: { type: "auto" },
      messages: [{ role: "user", content: `This is a daily work log written on ${input.date} by ${job.full_name || job.email}, a faculty member keeping a tenure and promotion record.
${input.context ? `Their institution's tenure criteria emphasise: ${input.context}\n` : ""}Their dossier has three areas: Teaching, Research and Service. Give every entry the area it belongs in.
<log>
${input.text}
</log>

Turn every distinct accomplishment or activity that would belong in a tenure dossier (teaching, scholarship, grants, mentoring, service, presentations, awards, outreach) into one record entry. Merge fragments about the same activity; skip routine chores that would never appear in a dossier (email, errands). Do not invent facts that are not in the log. Respond by calling the record_log_items tool exactly once.` }],
    }).finalMessage();
    let out = msg.content.find((b) => b.type === "tool_use")?.input;
    if (!out?.items) {
      const txt = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
      try { out = JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { out = null; }
    }
    if (!out?.items) throw new Error("The AI didn't return any entries. Please try again.");
    const items = out.items.filter((a) => a && CATEGORIES.includes(a.category) && String(a.title || "").trim()).map((a) => ({
      area: AREAS.includes(a.area) ? a.area : defaultArea(a.category),
      category: a.category, title: String(a.title).trim().slice(0, 300), details: String(a.details || "").slice(0, 2000), role: String(a.role || "").slice(0, 120),
      start_date: normDate(a.date, input.date), end_date: null, status: String(a.status || "").slice(0, 60),
      amount: a.category === "grant" && Number(a.amount) > 0 ? Number(a.amount) : null, link: "",
    }));
    await sql`UPDATE ai_jobs SET status = 'done', finished_at = NOW(), result = ${JSON.stringify({ items, notes: out.notes || "", log_id: input.log_id })}::jsonb WHERE id = ${jobId}`;
  } catch (e) {
    console.error("log AI job failed", e);
    const m = String(e?.message || e);
    await sql`UPDATE ai_jobs SET status = 'error', finished_at = NOW(), error = ${m.includes("credit") ? "Your Netlify AI credits ran out." : m.slice(0, 500)} WHERE id = ${jobId}`;
  } finally {
    try { await aiInputs().delete(String(jobId)); } catch { /* ignore */ }
  }
}

// ---------- reports ----------
const DOSSIER_AREAS = "exactly three areas, in this order: Teaching (courses, curriculum, advising and mentoring students); Research (publications, grants, presentations, research awards, research mentoring); Service (department, university and professional service, reviewing, outreach). Each record entry's \"area\" field says where it goes; awards and other items go under the area they relate to.";
const KIND_TITLE = { weekly: "Weekly report", monthly: "Monthly report", annual: "Annual activity report", dossier: "Tenure & promotion dossier draft", custom: "Activity report" };

async function reportData(ownerId, start, end) {
  const sql = db();
  const acts = await sql`
    SELECT COALESCE(area, CASE WHEN category IN ('teaching','mentoring') THEN 'teaching' WHEN category IN ('service','outreach') THEN 'service' ELSE 'research' END) AS area,
      category, title, details, role, start_date::text AS start_date, end_date::text AS end_date, amount, status, link FROM pi_activities
    WHERE owner_id = ${ownerId} AND (
      COALESCE(start_date, created_at::date) BETWEEN ${start} AND ${end}
      OR (start_date <= ${end} AND (end_date IS NULL OR end_date >= ${start}) AND category IN ('grant', 'teaching', 'service', 'mentoring'))
    ) ORDER BY COALESCE(start_date, created_at::date)`;
  const logs = await sql`SELECT log_date::text AS log_date, body FROM tenure_logs WHERE owner_id = ${ownerId} AND log_date BETWEEN ${start} AND ${end} ORDER BY log_date, id`;
  return { acts, logs };
}
// The plain compiled report (also the fallback when AI is off or the allowance is used up).
function compiledReport(r, { acts, logs }) {
  const lines = [`# ${r.title}`, `*${fmtRange(String(r.period_start).slice(0, 10), String(r.period_end).slice(0, 10))}*`, ""];
  if (!acts.length && !logs.length) return lines.concat("No activities or daily logs were recorded in this period.").join("\n");
  lines.push(`**At a glance:** ${acts.length} record entr${acts.length === 1 ? "y" : "ies"}, ${logs.length} daily log${logs.length === 1 ? "" : "s"}.`, "");
  for (const area of AREAS) {
    const inArea = acts.filter((a) => a.area === area);
    lines.push(`## ${AREA_LABEL[area]}`);
    if (!inArea.length) { lines.push("*Nothing recorded in this period.*", ""); continue; }
    for (const c of CATEGORIES) {
      const list = inArea.filter((a) => a.category === c);
      if (!list.length) continue;
      lines.push(`### ${CATEGORY_LABEL[c]}`);
      for (const a of list) {
        const bits = [a.role, a.status, a.amount ? `$${Number(a.amount).toLocaleString("en-US")}` : null, a.start_date ? fmtDay(a.start_date) : null].filter(Boolean).join(" · ");
        lines.push(`- **${a.title}**${bits ? ` (${bits})` : ""}${a.details ? ` ${a.details}` : ""}`);
      }
    }
    lines.push("");
  }
  if (logs.length && ["weekly", "monthly"].includes(r.kind)) {
    lines.push("## Daily log");
    for (const l of logs) lines.push(`- **${fmtDay(l.log_date)}:** ${l.body.replace(/\s*\n\s*/g, " ")}`);
  }
  return lines.join("\n");
}

// Has this lab used up its monthly AI allowance? (AI jobs, AI-written reports and online checks all count.)
export async function aiRoomLeft(labId) {
  if (!labId) return true;
  const sql = db();
  const [lab] = await sql`SELECT ai_monthly_limit FROM labs WHERE id = ${labId}`;
  if (!lab || lab.ai_monthly_limit == null) return true;
  const [{ n }] = await sql`SELECT
      (SELECT COUNT(*) FROM ai_jobs WHERE lab_id = ${labId} AND created_at >= date_trunc('month', NOW()))
    + (SELECT COUNT(*) FROM tenure_reports WHERE lab_id = ${labId} AND use_ai AND created_at >= date_trunc('month', NOW()))
    + (SELECT COUNT(*) FROM tenure_checks WHERE lab_id = ${labId} AND created_at >= date_trunc('month', NOW())) AS n`;
  return Number(n) < lab.ai_monthly_limit;
}
async function aiAllowed(r) {
  if (!r.use_ai) return false;
  return aiRoomLeft(r.lab_id);
}

export async function runReport(reportId, siteUrl) {
  const sql = db();
  const [r] = await sql`SELECT r.*, r.period_start::text AS period_start, r.period_end::text AS period_end, m.full_name, m.email
                        FROM tenure_reports r JOIN members m ON m.id = r.owner_id WHERE r.id = ${reportId}`;
  if (!r || r.status !== "pending") return;
  await sql`UPDATE tenure_reports SET status = 'running' WHERE id = ${r.id}`;
  const start = r.period_start, end = r.period_end;
  const data = await reportData(r.owner_id, start, end);
  const settings = await tenureSettings(r.owner_id);
  let content = compiledReport({ ...r, period_start: start, period_end: end }, data), usedAi = false, aiNote = "";
  try {
    if ((data.acts.length || data.logs.length) && (await aiAllowed(r))) {
      const facts = JSON.stringify({ record_entries: data.acts, daily_logs: data.logs.map((l) => ({ date: l.log_date, text: l.body })) });
      const brief = {
        weekly: "a short weekly summary (about 150–300 words): highlights first, then what was done under each dossier area, then 2–4 concrete suggestions for next week (e.g. items to follow up, evidence to collect).",
        monthly: "a monthly progress report (about 300–600 words): highlights, progress under each dossier area with specifics, quiet areas to watch, and a short 'For the dossier' list of evidence to file (syllabi, letters, DOIs, evaluations).",
        annual: "an annual faculty activity report organised by the dossier areas, with an opening summary, a section per area listing every relevant activity with specifics and impact, and a brief 'Goals for next year' section.",
        dossier: dossierOutlineFor(settings) || "a draft tenure and promotion dossier: for each dossier area, a reflective narrative (first person, professional, evidence-based) followed by an itemised record of activities. Close with a section 'Evidence still to gather' listing gaps against the criteria.",
        custom: "a clear activity report organised by the dossier areas, with a short summary at the top.",
      }[r.kind];
      const msg = await new Anthropic().messages.stream({
        model: AI_MODEL, max_tokens: r.kind === "dossier" || r.kind === "annual" ? 16000 : 6000,
        messages: [{ role: "user", content: `You are helping ${r.full_name || r.email}, a faculty member, prepare tenure and promotion documentation.
Write ${brief}
Period: ${fmtRange(start, end)}.
Organise it with "## Teaching", "## Research" and "## Service" sections: ${DOSSIER_AREAS}
${guidelinesFor(settings) ? `\nTheir institution's tenure guidelines (align with these, use their wording for criteria):\n<guidelines>\n${guidelinesFor(settings).slice(0, 30000)}\n</guidelines>\n` : ""}${r.instructions ? `\nExtra instructions from the faculty member: ${r.instructions}\n` : ""}
Use ONLY the facts below. Never invent publications, numbers, names, dates or outcomes; if something important is missing, say so in the suggestions rather than guessing. Write in Markdown with "## " section headings, starting with a "# " title line.

<facts>
${facts.slice(0, 180000)}
</facts>` }],
      }).finalMessage();
      const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      if (text) { content = text; usedAi = true; }
    } else if (r.use_ai && (data.acts.length || data.logs.length)) {
      aiNote = "\n\n*AI writing was skipped because your lab's monthly AI allowance is used up. This is the compiled list.*";
    }
  } catch (e) {
    console.error("report AI failed", e);
    aiNote = "\n\n*The AI couldn't write this report, so this is the compiled list.*";
  }
  content += aiNote;
  if (r.kind === "weekly" || r.kind === "monthly") {
    const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM tenure_suggestions WHERE owner_id = ${r.owner_id} AND status = 'open'`;
    if (n) content += `\n\n## From the weekly online check\n${n} suggested update${n === 1 ? "" : "s"} to your record (new publications, corrections or issues found by the AI review) ${n === 1 ? "is" : "are"} waiting for your approval in Tenure & promotion → Updates.`;
  }
  await sql`UPDATE tenure_reports SET status = 'done', content = ${content}, use_ai = ${usedAi}, finished_at = NOW() WHERE id = ${r.id}`;
  if (r.send_email) {
    try {
      const to = settings.email || r.email;
      const url = `${siteUrl || ""}/tenure/reports/${r.id}`;
      await emailMember(r.owner_id, to, {
        subject: `${r.title}: ${fmtRange(start, end)}`,
        text: `${content}\n\nOpen in the lab app: ${url}`,
        html: emailShell(r.title, mdToHtml(content.replace(/^# .*\n/, "")), { text: "Open in the lab app", url }, "Private tenure & promotion record · Research Lab Hub"),
      });
      await sql`UPDATE tenure_reports SET emailed_at = NOW(), email_error = NULL WHERE id = ${r.id}`;
    } catch (e) {
      await sql`UPDATE tenure_reports SET email_error = ${String(e.message || e).slice(0, 300)} WHERE id = ${r.id}`;
    }
  }
}

export async function triggerTenureWork(siteUrl, payload) {
  const res = await fetch(new URL("/.netlify/functions/tenure-ai", siteUrl), {
    method: "POST", headers: { "x-labhub-secret": await internalSecret(), "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  return res.status < 400;
}

// Which lab's AI allowance a member's automatic reports use: the first lab they own (or are an admin of).
async function homeLab(memberId) {
  const sql = db();
  const [l] = await sql`SELECT lab_id FROM lab_members WHERE member_id = ${memberId} AND active AND role IN ('owner', 'admin') ORDER BY (role = 'owner') DESC, lab_id LIMIT 1`;
  return l?.lab_id || null;
}

// ---------- the hourly clock: reminders and automatic reports ----------
export async function hourlyTick(siteUrl, now = new Date()) {
  const sql = db();
  const rows = await sql`
    SELECT DISTINCT m.id, m.email, m.full_name FROM members m JOIN lab_members lm ON lm.member_id = m.id AND lm.active
    WHERE m.active AND (lm.role = 'owner' OR (lm.role = 'admin' AND 'tenure' = ANY(lm.permissions)))`;
  const done = { reminders: 0, reports: 0 };
  for (const m of rows) {
    const s = await tenureSettings(m.id);
    const tz = s.timezone || "America/New_York";
    let local;
    try { local = localParts(now, tz); } catch { continue; }
    const remindHour = Number(String(s.reminder_time || "17:00").split(":")[0]);
    // Daily reminder, only on chosen days and only if nothing was logged today.
    if (s.reminder && (s.reminder_days || []).includes(local.weekday) && local.hour === remindHour && s.last_reminder !== local.day) {
      const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM tenure_logs WHERE owner_id = ${m.id} AND log_date = ${local.day}`;
      if (!n && (await emailChannel(m.id))) {
        try {
          const url = `${siteUrl}/tenure/log`;
          await emailMember(m.id, s.email || m.email, {
            subject: "What did you get done today?",
            text: `Take a minute to log today's work for your tenure record: teaching, research, mentoring, service, anything.\n\nWrite today's log: ${url}`,
            html: emailShell("What did you get done today?", `<p style="line-height:1.5">Take a minute to log today's work for your tenure record: classes taught, papers and proposals, students mentored, reviews, committees, talks. A few rough lines are enough; the AI turns them into record entries.</p>`,
              { text: "Write today's log", url }, "You get this because daily reminders are on in Tenure & promotion → Settings."),
          });
          s.last_reminder = local.day;
          await setSetting(tkey(m.id), s);
          done.reminders++;
        } catch (e) { console.error("reminder failed", m.id, e.message); }
      }
    }
    // Weekly online check, Monday 5 AM local (before the weekly report).
    if (s.online_check && local.weekday === 1 && local.hour === 5 && (s.orcid || (s.watch_urls || []).length)) {
      const [recent] = await sql`SELECT id FROM tenure_checks WHERE owner_id = ${m.id} AND kind = 'online' AND automatic AND created_at > NOW() - INTERVAL '5 days'`;
      const lab = await homeLab(m.id);
      if (!recent && (await aiRoomLeft(lab))) {
        const [c] = await sql`INSERT INTO tenure_checks (owner_id, lab_id, automatic) VALUES (${m.id}, ${lab}, TRUE) RETURNING id`;
        await triggerTenureWork(siteUrl, { checkId: c.id });
        done.checks = (done.checks || 0) + 1;
      }
    }
    // Automatic reports at 7 AM local: weekly on Mondays (last week), monthly on the 1st (last month).
    // Monthly AI review (1st of the month, 6 AM local), only if there is something to review
    if (s.ai_review && local.hour === 6 && local.day.endsWith("-01")) {
      const [recent] = await sql`SELECT id FROM tenure_checks WHERE owner_id = ${m.id} AND kind = 'review' AND automatic AND created_at > NOW() - INTERVAL '20 days'`;
      const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM pi_activities WHERE owner_id = ${m.id}`;
      const lab = await homeLab(m.id);
      if (!recent && n > 0 && (await aiRoomLeft(lab))) {
        const [c] = await sql`INSERT INTO tenure_checks (owner_id, lab_id, automatic, kind) VALUES (${m.id}, ${lab}, TRUE, 'review') RETURNING id`;
        await triggerTenureWork(siteUrl, { checkId: c.id });
        done.reviews = (done.reviews || 0) + 1;
      }
    }
    if (local.hour === 7) {
      const due = [];
      if (s.weekly && local.weekday === 1) due.push(["weekly", ...previousWeek(local.day)]);
      if (s.monthly && local.day.endsWith("-01")) due.push(["monthly", ...previousMonth(local.day)]);
      for (const [kind, start, end] of due) {
        const [r] = await sql`
          INSERT INTO tenure_reports (owner_id, lab_id, kind, period_start, period_end, title, use_ai, automatic, send_email)
          VALUES (${m.id}, ${await homeLab(m.id)}, ${kind}, ${start}, ${end}, ${KIND_TITLE[kind]}, TRUE, TRUE, TRUE)
          ON CONFLICT DO NOTHING RETURNING id`;
        if (r) { await triggerTenureWork(siteUrl, { reportId: r.id }); done.reports++; }
      }
    }
  }
  return done;
}

export { KIND_TITLE, homeLab };

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { api, fmtDate, fmtDateTime } from "../api.js";
import { useApi, Loading, ErrorMsg, PageHead, Empty, Modal } from "../ui.jsx";
import { AREAS, CATS, areaOf, TenureTabs } from "./Tenure.jsx";
import { ZONES, browserZone } from "../time.js";

const dayLabel = (d) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const addDays = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// ---------- daily log ----------
export function DailyLog() {
  const settings = useApi("/tenure/settings");
  const { data, error, reload } = useApi("/tenure/logs");
  const today = settings.data?.today || new Date().toISOString().slice(0, 10);
  const [day, setDay] = useState(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [reviewing, setReviewing] = useState(null); // log id whose AI suggestions are shown
  const logs = data?.logs || [];
  const todays = logs.filter((l) => l.log_date === (day || today));
  const save = async () => {
    setSaving(true); setErr("");
    try {
      const log = await api.post("/tenure/logs", { body: text, log_date: day || today });
      setText(""); reload();
      if (log.ai_job_id) setReviewing(log.id);
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const byDay = useMemo(() => {
    const g = new Map();
    for (const l of logs) { if (!g.has(l.log_date)) g.set(l.log_date, []); g.get(l.log_date).push(l); }
    return [...g.entries()];
  }, [logs]);

  return (
    <>
      <PageHead title="Tenure & promotion" sub="A few lines a day. The AI files them under Teaching, Research or Service for you." />
      <TenureTabs />
      <div className="card form daily-card">
        <div className="row between">
          <h3>{(day || today) === today ? "What did you do today?" : `What did you do on ${dayLabel(day)}?`}</h3>
          <input type="date" value={day || today} max={today} onChange={(e) => setDay(e.target.value || null)} aria-label="Log date" />
        </div>
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={"Rough notes are fine, e.g.\n• Taught CHEG 470 – lecture on hydrogen storage, 42 students\n• Revised the ACS PRF progress report\n• Met Amy about thesis chapter 2\n• Reviewed a manuscript for Fuel"} />
        <ErrorMsg error={err} />
        <div className="row between">
          <span className="small muted">{data?.stats ? `Logged ${data.stats.last7} of the last 7 days · ${data.stats.days_logged} days in total` : ""}</span>
          <button onClick={save} disabled={saving || !text.trim()}>{saving ? "Saving…" : "Save & sort with AI"}</button>
        </div>
        {todays.length > 0 && <p className="small ok-text">✓ {todays.length} log{todays.length === 1 ? "" : "s"} saved for this day. You can add more.</p>}
      </div>
      {settings.data && !settings.data.reminder && <p className="small muted">Daily reminders are off. <Link to="/tenure/settings">Turn them on</Link>.</p>}
      {settings.data && settings.data.reminder && !settings.data.email_channel && (
        <p className="small notice">To get your daily reminder and reports by email, connect your Gmail once in <Link to="/scheduling">Scheduling</Link>.</p>
      )}

      {reviewing && <Suggestions logId={reviewing} onClose={() => { setReviewing(null); reload(); }} />}

      <h3 className="section-title">Your log</h3>
      <ErrorMsg error={error} />
      {!data ? <Loading /> : !logs.length ? <Empty>Nothing logged yet. Write your first entry above.</Empty> : byDay.map(([d, list]) => (
        <div key={d} className="log-day">
          <h4>{dayLabel(d)}</h4>
          {list.map((l) => <LogItem key={l.id} log={l} onReview={() => setReviewing(l.id)} onChanged={reload} />)}
        </div>
      ))}
    </>
  );
}

function LogItem({ log, onReview, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(log.body);
  const [err, setErr] = useState("");
  const save = async () => { try { await api.put(`/tenure/logs/${log.id}`, { body: text }); setEditing(false); onChanged(); } catch (e) { setErr(e.message); } };
  const sort = async () => { try { await api.post(`/tenure/logs/${log.id}/sort`); onReview(); } catch (e) { setErr(e.message); } };
  const del = async () => { if (confirm("Delete this log? Entries already added to your record stay.")) { await api.del(`/tenure/logs/${log.id}`); onChanged(); } };
  return (
    <div className="log-item">
      {editing ? (
        <div className="form">
          <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row"><button className="small" onClick={save}>Save</button><button className="ghost small" onClick={() => setEditing(false)}>Cancel</button></div>
        </div>
      ) : <div className="pre">{log.body}</div>}
      <ErrorMsg error={err} />
      {!editing && (
        <div className="log-actions small">
          {log.added_count > 0 ? <span className="ok-text">✓ {log.added_count} added to record</span>
            : log.ai_status === "pending" || log.ai_status === "running" ? <button className="link small" onClick={onReview}>AI is sorting… view</button>
            : log.ai_status === "done" ? <button className="link small" onClick={onReview}>Review AI suggestions</button>
            : <button className="link small" onClick={sort}>✨ Sort with AI</button>}
          <button className="link small" onClick={() => setEditing(true)}>Edit</button>
          <button className="link small danger" onClick={del}>Delete</button>
        </div>
      )}
    </div>
  );
}

function Suggestions({ logId, onClose }) {
  const [state, setState] = useState(null);
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let stop = false, t;
    const poll = async () => {
      try {
        const r = await api.get(`/tenure/logs/${logId}/suggestions`);
        if (stop) return;
        setState(r);
        if (r.status === "done") setItems((r.result?.items || []).map((x, i) => ({ ...x, _id: i, _on: true })));
        else if (r.status === "pending" || r.status === "running") t = setTimeout(poll, 2500);
      } catch (e) { setErr(e.message); }
    };
    poll();
    return () => { stop = true; clearTimeout(t); };
  }, [logId]);
  const upd = (id, patch) => setItems((xs) => xs.map((x) => (x._id === id ? { ...x, ...patch } : x)));
  const add = async () => {
    setBusy(true);
    try { await api.post(`/tenure/logs/${logId}/accept`, { items: items.filter((x) => x._on) }); onClose(); }
    catch (e) { setErr(e.message); setBusy(false); }
  };
  const working = !state || state.status === "pending" || state.status === "running";
  return (
    <Modal title="Add to your tenure record" onClose={onClose} wide>
      {working ? <p className="muted">✨ Sorting your log into Teaching, Research and Service… (usually 10–20 seconds)</p>
        : state.status === "error" ? <p className="error">{state.error}</p>
        : !items?.length ? <p className="muted">Nothing in this log looks like a dossier item. That's fine: the log itself still feeds your weekly and monthly reports.</p> : (
          <div className="form">
            {state.result?.notes && <p className="small notice">💡 {state.result.notes}</p>}
            {items.map((x) => (
              <div key={x._id} className={`sugg ${x._on ? "" : "off"}`}>
                <label className="check"><input type="checkbox" checked={x._on} onChange={(e) => upd(x._id, { _on: e.target.checked })} /></label>
                <div className="sugg-body">
                  <div className="row">
                    <select value={areaOf(x)} onChange={(e) => upd(x._id, { area: e.target.value })} aria-label="Area">
                      {Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                    <select value={x.category} onChange={(e) => upd(x._id, { category: e.target.value })} aria-label="Type">
                      {Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v.one}</option>)}
                    </select>
                    <input type="date" value={x.start_date || ""} onChange={(e) => upd(x._id, { start_date: e.target.value })} aria-label="Date" />
                  </div>
                  <input value={x.title} onChange={(e) => upd(x._id, { title: e.target.value })} aria-label="Title" />
                  {x.details && <div className="small muted">{x.details}{x.role ? ` · ${x.role}` : ""}</div>}
                </div>
              </div>
            ))}
            <ErrorMsg error={err} />
            <div className="row end"><button className="ghost" onClick={onClose}>Not now</button><button onClick={add} disabled={busy || !items.some((x) => x._on)}>Add {items.filter((x) => x._on).length} to my record</button></div>
          </div>
        )}
    </Modal>
  );
}

// ---------- reports ----------
const KINDS = {
  weekly: { label: "Weekly report", hint: "Last week (Monday–Sunday)" },
  monthly: { label: "Monthly report", hint: "Last calendar month" },
  annual: { label: "Annual activity report", hint: "For your annual review" },
  dossier: { label: "Tenure & promotion dossier draft", hint: "Narratives for Teaching, Research and Service, plus your itemised record" },
  custom: { label: "Custom period", hint: "Any dates you choose" },
};
function defaultPeriod(kind, today) {
  const d = new Date(today + "T12:00:00Z");
  if (kind === "weekly") { const mon = addDays(today, -((d.getUTCDay() + 6) % 7)); return [addDays(mon, -7), addDays(mon, -1)]; }
  if (kind === "monthly") { const first = today.slice(0, 8) + "01"; const end = addDays(first, -1); return [end.slice(0, 8) + "01", end]; }
  if (kind === "annual") return [`${d.getUTCFullYear()}-01-01`, today];
  if (kind === "dossier") return [`${d.getUTCFullYear() - 6}-01-01`, today];
  return [addDays(today, -30), today];
}

export function Reports() {
  const { id } = useParams();
  if (id) return <ReportView id={id} />;
  return <ReportList />;
}

function ReportList() {
  const nav = useNavigate();
  const settings = useApi("/tenure/settings");
  const { data, error } = useApi("/tenure/reports");
  const today = settings.data?.today || new Date().toISOString().slice(0, 10);
  const [kind, setKind] = useState("annual");
  const [range, setRange] = useState(null);
  const [instructions, setInstructions] = useState("");
  const [useAi, setUseAi] = useState(true);
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [start, end] = range || defaultPeriod(kind, today);
  const go = async () => {
    setBusy(true); setErr("");
    try { const r = await api.post("/tenure/reports", { kind, period_start: start, period_end: end, instructions, use_ai: useAi, send_email: email }); nav(`/tenure/reports/${r.id}`); }
    catch (e) { setErr(e.message); setBusy(false); }
  };
  return (
    <>
      <PageHead title="Tenure & promotion" sub="Reports written from your record and daily logs, structured as Teaching, Research and Service." />
      <TenureTabs />
      <div className="card form">
        <h3>Create a report</h3>
        <div className="kind-picker">
          {Object.entries(KINDS).map(([k, v]) => (
            <button type="button" key={k} className={`kind ${kind === k ? "on" : ""}`} onClick={() => { setKind(k); setRange(null); }}>
              <strong>{v.label}</strong><span className="small muted">{v.hint}</span>
            </button>
          ))}
        </div>
        <div className="grid-form">
          <label>From<input type="date" value={start} onChange={(e) => setRange([e.target.value, end])} /></label>
          <label>To<input type="date" value={end} onChange={(e) => setRange([start, e.target.value])} /></label>
        </div>
        <label>Instructions for the AI (optional)
          <textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. Emphasise undergraduate research mentoring; keep the teaching narrative under 500 words." />
        </label>
        <label className="check"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} /> Have the AI write it (otherwise a compiled list)</label>
        <label className="check"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Email it to me when it's ready</label>
        <ErrorMsg error={err} />
        <div className="row end"><button onClick={go} disabled={busy || !start || !end}>{busy ? "Starting…" : "Create report"}</button></div>
      </div>
      {settings.data && <p className="small muted">Automatic reports: weekly {settings.data.weekly ? "on (Mondays, 7 AM)" : "off"} · monthly {settings.data.monthly ? "on (1st of the month, 7 AM)" : "off"}. <Link to="/tenure/settings">Change</Link></p>}
      <h3 className="section-title">Your reports</h3>
      <ErrorMsg error={error} />
      {!data ? <Loading /> : !data.length ? <Empty>No reports yet. Your first weekly report arrives next Monday.</Empty> : (
        <div className="table-wrap">
          <table className="stack-mobile">
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => nav(`/tenure/reports/${r.id}`)}>
                  <td><span className="strong">{r.title}</span>{r.automatic && <span className="badge">auto</span>}<div className="small muted">{fmtDate(r.period_start)} – {fmtDate(r.period_end)}</div></td>
                  <td className="small">{r.status === "done" ? (r.emailed_at ? `Emailed ${fmtDate(r.emailed_at)}` : "Ready") : r.status === "error" ? <span className="error">Failed</span> : "Writing…"}</td>
                  <td className="small muted nowrap">{fmtDate(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ReportView({ id }) {
  const nav = useNavigate();
  const { data, error, reload } = useApi(`/tenure/reports/${id}`);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const timer = useRef();
  useEffect(() => {
    if (data && (data.status === "pending" || data.status === "running")) timer.current = setTimeout(reload, 3000);
    return () => clearTimeout(timer.current);
  }, [data, reload]);
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(data?.content || "")), [data]);
  if (!data) return error ? <ErrorMsg error={error} /> : <Loading />;
  const downloadWord = () => {
    const doc = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${data.title}</title>
<style>body{font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.4}h1{font-size:18pt}h2{font-size:14pt;margin-top:18pt}h3{font-size:12pt}</style></head><body>${html}</body></html>`;
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob(["\ufeff", doc], { type: "application/msword" })), download: `${data.title.replace(/[^\w -]+/g, "")}.doc` });
    a.click();
  };
  const act = async (fn, ok) => { setErr(""); setMsg(""); try { await fn(); setMsg(ok); reload(); } catch (e) { setErr(e.message); } };
  return (
    <>
      <p className="small no-print"><Link to="/tenure/reports">← Reports</Link></p>
      <div className="no-print"><TenureTabs /></div>
      {msg && <p className="ok no-print">{msg}</p>}
      <ErrorMsg error={err || (data.status === "error" ? data.error : "")} />
      {data.status !== "done" ? (
        <div className="card"><p className="muted">✨ Writing your {data.title.toLowerCase()}… this takes 20 seconds to a couple of minutes for a full dossier. You can leave this page; it'll be here when you come back.</p></div>
      ) : (
        <>
          <div className="row no-print report-actions">
            <button className="small" onClick={downloadWord}>Download for Word</button>
            <button className="ghost small" onClick={() => window.print()}>Print / PDF</button>
            <button className="ghost small" onClick={() => navigator.clipboard?.writeText(data.content).then(() => setMsg("Copied as text."))}>Copy</button>
            <button className="ghost small" onClick={() => act(() => api.post(`/tenure/reports/${id}/email`), "Emailed to you.")}>Email me</button>
            <button className="ghost small" onClick={() => { setText(data.content); setEditing(true); }}>Edit</button>
            <button className="ghost small danger" onClick={() => confirm("Delete this report?") && api.del(`/tenure/reports/${id}`).then(() => nav("/tenure/reports"))}>Delete</button>
          </div>
          {data.email_error && <p className="small warn-text no-print">Email not sent: {data.email_error}</p>}
          {editing ? (
            <div className="form">
              <textarea rows={24} value={text} onChange={(e) => setText(e.target.value)} className="mono" />
              <div className="row end"><button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
                <button onClick={() => act(async () => { await api.put(`/tenure/reports/${id}`, { content: text }); setEditing(false); }, "Saved.")}>Save</button></div>
            </div>
          ) : <article className="card report-doc" dangerouslySetInnerHTML={{ __html: html }} />}
          <p className="fine no-print">{data.use_ai ? "Written by AI from your record and logs. Check every detail before you submit it." : "Compiled from your record and logs."} Created {fmtDateTime(data.created_at)}.</p>
        </>
      )}
    </>
  );
}


// ---------- weekly online check ----------
const FIELD_LABEL = { area: "Area", category: "Type", title: "Title", details: "Details", role: "Role", start_date: "Date", end_date: "End", status: "Status", link: "Link", amount: "Amount" };
const showVal = (f, v) => (v == null || v === "" ? "—" : f === "area" ? AREAS[v]?.label || v : f === "category" ? CATS[v]?.one || v : f === "amount" ? `$${Number(v).toLocaleString()}` : String(v));

export function Updates() {
  const { data, error, reload } = useApi("/tenure/updates");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const timer = useRef();
  const running = data?.last_check && ["pending", "running"].includes(data.last_check.status);
  useEffect(() => { if (running) timer.current = setTimeout(reload, 4000); return () => clearTimeout(timer.current); }, [running, data, reload]);
  const run = async () => { setBusy(true); setErr(""); try { await api.post("/tenure/updates/run"); reload(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
  const act = async (id, path, body, ok) => { setErr(""); try { await api.post(`/tenure/suggestions/${id}/${path}`, body); setMsg(ok); reload(); } catch (e) { setErr(e.message); } };
  const sg = data?.suggestions || [];
  const groups = [["new", "New items found online"], ["correction", "Corrections to your record"], ["issue", "Issues found by the AI review"]];
  const sum = data?.last_check?.summary;
  return (
    <>
      <PageHead title="Tenure & promotion" sub="Every week the app checks publication databases and your watched pages, and two AI reviewers check your record for mistakes. Nothing changes until you approve it." />
      <TenureTabs />
      {!data ? <ErrorMsg error={error} /> || <Loading /> : (
        <>
          <div className="card check-card">
            <div className="row between">
              <div>
                <strong>Weekly online check</strong>
                <div className="small muted">
                  {running ? "Checking now… (about 1–2 minutes)" : data.last_check ? `Last checked ${fmtDateTime(data.last_check.finished_at || data.last_check.created_at)}${data.last_check.automatic ? " (automatic)" : ""}` : "Not run yet"}
                  {data.online_check ? " · runs every Monday at 5 AM" : " · weekly check is off"}
                </div>
              </div>
              <button className="small" onClick={run} disabled={busy || running || !data.configured}>{running ? "Checking…" : "Check now"}</button>
            </div>
            {!data.configured && <p className="small notice">Add your ORCID iD and any news pages to watch in <Link to="/tenure/settings">Settings</Link> to turn this on.</p>}
            {data.last_check?.status === "error" && <p className="small error">{data.last_check.error}</p>}
            {sum && data.last_check.status === "done" && (
              <div className="small muted check-sum">
                {sum.metrics && <span className="metric"><b>{sum.metrics.citations?.toLocaleString()}</b> citations · h-index <b>{sum.metrics.h_index}</b> · i10 <b>{sum.metrics.i10_index}</b> (OpenAlex)</span>}
                <span>Sources: {Object.entries(sum.sources || {}).filter(([k]) => k !== "note").map(([k, v]) => `${k} ${typeof v === "number" ? `(${v})` : `– ${v}`}`).join(" · ") || "none"}</span>
                {sum.dropped_by_verifier > 0 && <span>The verifier rejected {sum.dropped_by_verifier} proposal{sum.dropped_by_verifier === 1 ? "" : "s"} it couldn't confirm.</span>}
              </div>
            )}
          </div>
          <ErrorMsg error={err} />
          {msg && <p className="ok">{msg}</p>}
          {!sg.length ? <Empty>{data.last_check ? "Your record is up to date. Nothing waiting for review." : "Run the first check to compare your record with what's online."}</Empty> : groups.map(([kind, label]) => {
            const list = sg.filter((x) => x.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind}>
                <h3 className="section-title">{label} ({list.length})</h3>
                {list.map((x) => <SuggestionCard key={x.id} s={x} onAct={act} />)}
              </div>
            );
          })}
        </>
      )}
    </>
  );
}

function SuggestionCard({ s, onAct }) {
  const [item, setItem] = useState(s.item);
  const e = s.entry;
  return (
    <div className={`card sugg-card ${s.severity ? `sev-${s.severity}` : ""}`}>
      <div className="small muted sugg-meta">
        {s.severity && <span className={`badge sev ${s.severity}`}>{s.severity}</span>}
        {s.source}{s.source_url && <> · <a href={s.source_url} target="_blank" rel="noopener noreferrer">source</a></>}
      </div>
      <p className="sugg-reason">{s.reason}</p>
      {s.kind === "new" && item && (
        <div className="form compact-form">
          <div className="row">
            <select value={item.area} onChange={(ev) => setItem({ ...item, area: ev.target.value })} aria-label="Area">{Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
            <select value={item.category} onChange={(ev) => setItem({ ...item, category: ev.target.value })} aria-label="Type">{Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v.one}</option>)}</select>
            <input type="date" value={item.start_date || ""} onChange={(ev) => setItem({ ...item, start_date: ev.target.value })} aria-label="Date" />
          </div>
          <textarea rows={3} value={item.title} onChange={(ev) => setItem({ ...item, title: ev.target.value })} aria-label="Title" />
          {item.details && <div className="small muted">{item.details}</div>}
        </div>
      )}
      {s.kind !== "new" && e && (
        <div className="sugg-entry">
          <div className="small"><span className={`badge area-${e.area}`}>{AREAS[e.area]?.label}</span> <strong>{e.title}</strong></div>
          {s.patch && (
            <table className="diff">
              <tbody>
                {Object.entries(s.patch).map(([f, v]) => (
                  <tr key={f}><th>{FIELD_LABEL[f] || f}</th><td className="was">{showVal(f, e[f])}</td><td>→</td><td className="now">{showVal(f, v)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      <div className="row end">
        <button className="ghost small" onClick={() => onAct(s.id, "dismiss", {}, "Dismissed. It won't be suggested again.")}>Dismiss</button>
        {s.kind === "issue" && !s.patch && <button className="ghost small danger" onClick={() => confirm("Delete this entry from your record?") && onAct(s.id, "accept", { delete_entry: true }, "Entry deleted.")}>Delete entry</button>}
        {s.kind === "issue" && !s.patch && <Link className="btn ghost small" to="/tenure">Edit in record</Link>}
        {s.kind === "issue" && !s.patch ? <button className="small" onClick={() => onAct(s.id, "accept", {}, "Marked as handled.")}>Mark handled</button>
          : <button className="small" onClick={() => onAct(s.id, "accept", s.kind === "new" ? { item } : {}, s.kind === "new" ? "Added to your record." : "Record updated.")}>{s.kind === "new" ? "Add to record" : "Apply fix"}</button>}
      </div>
    </div>
  );
}

// ---------- settings ----------
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function TenureSettings() {
  const { data, reload } = useApi("/tenure/settings");
  const [f, setF] = useState(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => { if (data) setF({ ...data, timezone: data.timezone || browserZone() }); }, [data]);
  if (!f) return <Loading />;
  const set = (k, v) => { setF({ ...f, [k]: v }); setMsg(""); };
  const save = async () => {
    setErr("");
    try {
      await api.put("/tenure/settings", { reminder: f.reminder, reminder_time: f.reminder_time, reminder_days: f.reminder_days, timezone: f.timezone,
        weekly: f.weekly, monthly: f.monthly, email: f.email, guidelines: f.guidelines || "", preset: f.preset || "",
        online_check: !!f.online_check, orcid: f.orcid || "", institution: f.institution || "", name_variants: f.name_variants || "",
        watch_urls: Array.isArray(f.watch_urls) ? f.watch_urls : String(f.watch_urls || "").split(/\s+/).filter(Boolean) });
      setMsg("Saved."); reload();
    } catch (e) { setErr(e.message); }
  };
  return (
    <>
      <PageHead title="Tenure & promotion" sub="Reminders, automatic reports and your institution's guidelines." />
      <TenureTabs />
      <div className="card form">
        <h3>Email</h3>
        {f.email_channel ? <p className="small ok-text">✓ Emails are sent {f.email_channel === "gmail" ? "through the Gmail you connected in Scheduling" : "by the platform"}.</p>
          : <p className="small notice">Connect your Gmail once in <Link to="/scheduling">Scheduling</Link> so reminders and reports can be emailed to you. Until then they're only in the app.</p>}
        <label>Send to<input type="email" value={f.email || ""} onChange={(e) => set("email", e.target.value)} /></label>
      </div>
      <div className="card form">
        <h3>Daily reminder</h3>
        <label className="check"><input type="checkbox" checked={f.reminder} onChange={(e) => set("reminder", e.target.checked)} /> Remind me to write my daily log (skipped on days I've already logged)</label>
        <div className="grid-form">
          <label>Time
            <select value={f.reminder_time} onChange={(e) => set("reminder_time", e.target.value)} disabled={!f.reminder}>
              {Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`).map((t) => (
                <option key={t} value={t}>{new Date(`2000-01-01T${t}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</option>
              ))}
            </select>
          </label>
          <label>Time zone
            <select value={f.timezone} onChange={(e) => set("timezone", e.target.value)}>
              {ZONES.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </label>
        </div>
        <div className="chips">
          {DAYS.map((d, i) => {
            const on = f.reminder_days.includes(i);
            return <button type="button" key={d} className={`chip-btn ${on ? "on" : ""}`} disabled={!f.reminder}
              onClick={() => set("reminder_days", on ? f.reminder_days.filter((x) => x !== i) : [...f.reminder_days, i].sort())}>{d}</button>;
          })}
        </div>
      </div>
      <div className="card form">
        <h3>Automatic reports</h3>
        <label className="check"><input type="checkbox" checked={f.weekly} onChange={(e) => set("weekly", e.target.checked)} /> Weekly report every Monday at 7 AM (last week's work)</label>
        <label className="check"><input type="checkbox" checked={f.monthly} onChange={(e) => set("monthly", e.target.checked)} /> Monthly report on the 1st at 7 AM (last month's work)</label>
        <p className="small muted">Written by AI as Teaching, Research and Service, saved under Reports and emailed to you.</p>
      </div>
      <div className="card form">
        <h3>Weekly online check</h3>
        <label className="check"><input type="checkbox" checked={!!f.online_check} onChange={(e) => set("online_check", e.target.checked)} /> Every Monday, check publication databases and the pages below, and have the AI review my record for mistakes</label>
        <div className="grid-form">
          <label>ORCID iD<input value={f.orcid || ""} onChange={(e) => set("orcid", e.target.value)} placeholder="0000-0000-0000-0000" inputMode="text" /></label>
          <label>Institution<input value={f.institution || ""} onChange={(e) => set("institution", e.target.value)} placeholder="e.g. Bucknell University" /></label>
        </div>
        <label>Other ways your name is written (optional)<input value={f.name_variants || ""} onChange={(e) => set("name_variants", e.target.value)} placeholder="e.g. J. A. Okolie, Jude Okolie" /></label>
        <label>Pages to watch for talks, awards and news (one per line, up to 8)
          <textarea rows={3} value={Array.isArray(f.watch_urls) ? f.watch_urls.join("\n") : f.watch_urls || ""} onChange={(e) => set("watch_urls", e.target.value)} placeholder={"https://judeokolie.com/news\nhttps://www.bucknell.edu/news"} />
        </label>
        <p className="small muted">Publications come from ORCID, OpenAlex and Crossref, matched by your ORCID iD so people with similar names are never mixed in. Everything found is a suggestion under <Link to="/tenure/updates">Updates</Link>; nothing changes until you approve it.</p>
      </div>
      <div className="card form">
        <h3>Tenure guidelines the AI follows</h3>
        <p className="small muted">Used to sort your daily logs, word your reports, structure your dossier draft and point out gaps.</p>
        <label>Guidelines
          <select value={f.guidelines?.trim() ? "custom" : f.preset || ""} onChange={(e) => {
            const v = e.target.value;
            if (v === "custom") setF({ ...f, guidelines: f.guidelines?.trim() ? f.guidelines : (f.presets?.[f.preset]?.text || "") });
            else setF({ ...f, preset: v, guidelines: "" });
            setMsg("");
          }}>
            {Object.entries(f.presets || {}).map(([k, p]) => <option key={k} value={k}>{p.name}{k === "mcgill_engineering" ? " (default)" : ""}</option>)}
            <option value="custom">My own guidelines (paste or edit)</option>
            <option value="">None: general Teaching / Research / Service</option>
          </select>
        </label>
        {f.guidelines?.trim() ? (
          <>
            <textarea rows={10} value={f.guidelines} onChange={(e) => set("guidelines", e.target.value)} placeholder="Paste your department's or university's tenure & promotion criteria…" />
            <p className="small muted">Tip: paste your own department's written tenure criteria here; they take priority over any preset.</p>
          </>
        ) : f.presets?.[f.preset] ? (
          <details className="preset-box">
            <summary>What the {f.presets[f.preset].name} guidelines say (summary)</summary>
            <div className="pre small">{f.presets[f.preset].text}</div>
            <p className="small">Official sources:</p>
            <ul className="small">{f.presets[f.preset].sources.map(([t, u]) => <li key={u}><a href={u} target="_blank" rel="noreferrer">{t}</a></li>)}</ul>
            <p className="small muted">This is a summary to guide the AI, not the official text. Your department also gives you its own written criteria; add them with “My own guidelines”.</p>
          </details>
        ) : <p className="small muted">The AI will use a general Teaching / Research / Service structure.</p>}
      </div>
      <ErrorMsg error={err} />
      <div className="row end sticky-save">{msg && <span className="ok-text small">{msg}</span>}<button onClick={save}>Save settings</button></div>
    </>
  );
}

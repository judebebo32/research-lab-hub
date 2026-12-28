import { useMemo, useState } from "react";
import { NavLink } from "react-router-dom";
import { api, fmtDate, isoDate, downloadCSV, yearOfDate } from "../api.js";
import { useApi, Loading, ErrorMsg, PageHead, Modal, Empty } from "../ui.jsx";
import AiImport from "./AiImport.jsx";

// Dossier areas: every entry sits under Teaching, Research or Service.
export const AREAS = {
  teaching: { label: "Teaching", hint: "Courses, curriculum, advising and mentoring students" },
  research: { label: "Research", hint: "Publications, grants, presentations, research awards" },
  service: { label: "Service", hint: "Department, university and professional service, reviewing, outreach" },
};
export const areaOf = (a) => a.area || (["teaching", "mentoring"].includes(a.category) ? "teaching" : ["service", "outreach"].includes(a.category) ? "service" : "research");

export function TenureTabs() {
  const { data } = useApi("/tenure/updates");
  const n = data?.suggestions?.length || 0;
  return (
    <nav className="subtabs" aria-label="Tenure & promotion">
      <NavLink to="/tenure" end>Record</NavLink>
      <NavLink to="/tenure/review">AI review</NavLink>
      <NavLink to="/tenure/updates">Updates{n > 0 && <span className="nav-badge">{n}</span>}</NavLink>
      <NavLink to="/tenure/log">Daily log</NavLink>
      <NavLink to="/tenure/reports">Reports</NavLink>
      <NavLink to="/tenure/settings">Settings</NavLink>
    </nav>
  );
}

export const CATS = {
  publication: { label: "Publications", one: "Publication", roleHint: "First / corresponding / co-author", statusHint: "Published, in press, under review" },
  grant: { label: "Grants & funding", one: "Grant", roleHint: "PI, co-PI, senior personnel", statusHint: "Submitted, funded, declined" },
  teaching: { label: "Teaching", one: "Course", roleHint: "Instructor, co-instructor", statusHint: "Semester, enrollment" },
  mentoring: { label: "Mentoring", one: "Mentee", roleHint: "Advisor, committee member", statusHint: "Current, graduated" },
  service: { label: "Service", one: "Service role", roleHint: "Chair, member, reviewer", statusHint: "Department, university, profession" },
  presentation: { label: "Presentations", one: "Talk", roleHint: "Invited, contributed, poster", statusHint: "" },
  award: { label: "Awards & honors", one: "Award", roleHint: "", statusHint: "" },
  outreach: { label: "Outreach", one: "Outreach activity", roleHint: "", statusHint: "" },
  other: { label: "Other", one: "Activity", roleHint: "", statusHint: "" },
};
const BLANK = { area: "research", category: "publication", title: "", details: "", role: "", start_date: "", end_date: "", amount: "", status: "", link: "" };
const money = (n) => Number(n || 0).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default function Tenure() {
  const { data, error, loading, reload } = useApi("/pi-activities");
  const summary = useApi("/pi-activities/summary");
  const [cat, setCat] = useState("");
  const [area, setArea] = useState("");
  const [year, setYear] = useState("");
  const [editing, setEditing] = useState(null);
  const [cvView, setCvView] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMsg, setAiMsg] = useState("");

  const yearOf = (a) => yearOfDate(a.start_date || a.created_at);
  const years = useMemo(() => [...new Set((data || []).map(yearOf))].sort((a, b) => b - a), [data]);
  const rows = useMemo(() => (data || []).filter((a) => (!area || areaOf(a) === area) && (!cat || a.category === cat) && (!year || yearOf(a) === Number(year))), [data, area, cat, year]);
  const totals = useMemo(() => {
    const t = { teaching: { n: 0 }, research: { n: 0, funded: 0, pubs: 0 }, service: { n: 0 } };
    for (const a of (data || []).filter((x) => !year || yearOf(x) === Number(year))) {
      const k = areaOf(a);
      t[k].n++;
      if (a.category === "publication") t.research.pubs++;
      if (a.category === "grant" && /fund|award/i.test(a.status || "")) t.research.funded += Number(a.amount || 0);
    }
    return t;
  }, [data, year]);

  const reloadAll = () => { reload(); summary.reload(); };
  const exportCSV = () => downloadCSV(`tenure-record-${isoDate(new Date().toISOString())}.csv`, rows, [
    { label: "Area", value: (r) => AREAS[areaOf(r)].label }, { label: "Type", value: (r) => CATS[r.category]?.one }, { label: "Title", value: "title" }, { label: "Role", value: "role" },
    { label: "Status", value: "status" }, { label: "Start", value: (r) => isoDate(r.start_date) }, { label: "End", value: (r) => isoDate(r.end_date) },
    { label: "Amount (USD)", value: "amount" }, { label: "Details", value: "details" }, { label: "Link", value: "link" },
  ]);

  return (
    <>
      <PageHead title="Tenure & promotion" sub="Private to you. Organised the way your dossier is: Teaching, Research and Service.">
        <button className="ghost" onClick={exportCSV} disabled={!rows.length}>Export CSV</button>
        <button className="ghost" onClick={() => setCvView(true)} disabled={!rows.length}>Dossier view</button>
        <button className="secondary" onClick={() => setAiOpen(true)}>✨ AI import</button>
        <button onClick={() => setEditing({ ...BLANK, area: area || "research" })}>+ Add entry</button>
      </PageHead>
      <TenureTabs />
      {aiMsg && <p className="ok">{aiMsg}</p>}

      <div className="stats area-stats">
        {Object.entries(AREAS).map(([k, v]) => (
          <button key={k} className={`stat ${area === k ? "selected" : ""}`} onClick={() => { setArea(area === k ? "" : k); setCat(""); }}>
            <span className="n">{totals[k].n}</span>
            <span className="label">{v.label}{k === "research" && (totals.research.pubs || totals.research.funded) ? ` · ${totals.research.pubs} publications${totals.research.funded ? ` · ${money(totals.research.funded)} funded` : ""}` : ""}</span>
          </button>
        ))}
      </div>
      {summary.data && (
        <p className="muted small">From the lab hub: {summary.data.labStats.mentees} students in your group · {summary.data.labStats.approvedProtocols} approved lab protocols (evidence of mentoring and research infrastructure).</p>
      )}

      <div className="toolbar">
        <select value={area} onChange={(e) => { setArea(e.target.value); setCat(""); }}>
          <option value="">Teaching, Research & Service</option>
          {Object.entries(AREAS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">All types</option>
          {Object.entries(CATS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <select value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">All years</option>
          {years.map((y) => <option key={y}>{y}</option>)}
        </select>
      </div>

      <ErrorMsg error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? (
        <Empty>No entries{cat || year || area ? " for this filter" : " yet"}. {!cat && !year && !area && <>Fastest start: <button className="link" onClick={() => setAiOpen(true)}>✨ let the AI import your CV</button>, then write a <a href="/tenure/log">daily log</a> each day.</>}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="stack-mobile">
            <thead><tr><th>Date</th><th>Area</th><th>Title</th><th>Role</th><th>Status</th><th>Amount</th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="clickable" onClick={() => setEditing(a)}>
                  <td className="nowrap muted">{a.start_date ? fmtDate(a.start_date) : "—"}</td>
                  <td><span className={`badge area-${areaOf(a)}`}>{AREAS[areaOf(a)].label}</span><div className="small muted">{CATS[a.category]?.one}</div></td>
                  <td><strong>{a.title}</strong>{a.details && <div className="muted small clamp">{a.details}</div>}</td>
                  <td>{a.role || "—"}</td>
                  <td>{a.status || "—"}</td>
                  <td className="nowrap">{a.amount ? money(a.amount) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && <ActivityForm a={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reloadAll(); }} />}
      {cvView && <Dossier rows={rows} onClose={() => setCvView(false)} />}
      {aiOpen && <AiImport onClose={() => setAiOpen(false)} onAdded={(n) => { setAiOpen(false); setAiMsg(`Added ${n} entries to your record.`); reloadAll(); }} />}
    </>
  );
}

function ActivityForm({ a, onClose, onSaved }) {
  const isNew = !a.id;
  const [f, setF] = useState(() => ({ ...BLANK, ...Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v ?? ""])), area: areaOf(a), start_date: isoDate(a.start_date), end_date: isoDate(a.end_date) }));
  const [error, setError] = useState("");
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const c = CATS[f.category];
  const save = async (e) => {
    e.preventDefault(); setError("");
    try { if (isNew) await api.post("/pi-activities", f); else await api.put(`/pi-activities/${a.id}`, f); onSaved(); }
    catch (err) { setError(err.message); }
  };
  const remove = async () => {
    if (!confirm("Delete this entry permanently?")) return;
    try { await api.del(`/pi-activities/${a.id}`); onSaved(); } catch (err) { setError(err.message); }
  };
  return (
    <Modal title={isNew ? "Log an activity" : "Edit activity"} onClose={onClose} wide>
      <form className="form" onSubmit={save}>
        <div className="segmented" role="radiogroup" aria-label="Dossier area">
          {Object.entries(AREAS).map(([k, v]) => (
            <button type="button" key={k} role="radio" aria-checked={f.area === k} className={f.area === k ? "on" : ""} onClick={() => setF({ ...f, area: k })}>{v.label}</button>
          ))}
        </div>
        <p className="small muted">{AREAS[f.area].hint}</p>
        <div className="chips">
          {Object.entries(CATS).map(([k, v]) => (
            <button type="button" key={k} className={`chip ${f.category === k ? "on" : ""}`} onClick={() => setF({ ...f, category: k, area: f.category === k ? f.area : areaOf({ category: k }) })}>{v.one}</button>
          ))}
        </div>
        <label>{f.category === "publication" ? "Citation / title" : "Title"} *<input value={f.title} onChange={set("title")} required autoFocus /></label>
        <div className="grid2">
          <label>Your role<input value={f.role} onChange={set("role")} placeholder={c.roleHint} /></label>
          <label>Status<input value={f.status} onChange={set("status")} placeholder={c.statusHint} /></label>
        </div>
        <div className="grid3">
          <label>Date / start<input type="date" value={f.start_date} onChange={set("start_date")} /></label>
          <label>End (optional)<input type="date" value={f.end_date} onChange={set("end_date")} /></label>
          {f.category === "grant" && <label>Amount (USD)<input type="number" step="any" value={f.amount} onChange={set("amount")} /></label>}
        </div>
        <label>Details<textarea rows={3} value={f.details} onChange={set("details")} placeholder="Journal, agency, co-authors, students involved, impact…" /></label>
        <label>Link (DOI, award page, syllabus)<input type="url" value={f.link} onChange={set("link")} /></label>
        <ErrorMsg error={error} />
        <div className="row end">
          {!isNew && <button type="button" className="ghost danger" onClick={remove}>Delete</button>}
          <button type="button" className="ghost" onClick={onClose}>Cancel</button>
          <button>{isNew ? "Save" : "Save changes"}</button>
        </div>
      </form>
    </Modal>
  );
}

function Dossier({ rows, onClose }) {
  return (
    <Modal title="Dossier view" onClose={onClose} wide>
      <div className="dossier">
        {Object.entries(AREAS).map(([ak, av]) => {
          const inArea = rows.filter((r) => areaOf(r) === ak);
          return (
            <section key={ak}>
              <h2>{av.label}</h2>
              {!inArea.length && <p className="muted small">Nothing recorded yet.</p>}
              {Object.keys(CATS).map((k) => [k, inArea.filter((r) => r.category === k)]).filter(([, r]) => r.length).map(([k, items]) => (
                <div key={k}>
                  <h3>{CATS[k].label} ({items.length})</h3>
                  <ol>
                    {items.map((a) => (
                      <li key={a.id}>
                        <strong>{a.title}</strong>
                        {[a.role, a.status, a.start_date && yearOfDate(a.start_date), a.amount && money(a.amount)].filter(Boolean).length > 0 &&
                          <> — {[a.role, a.status, a.start_date && yearOfDate(a.start_date), a.amount && money(a.amount)].filter(Boolean).join(", ")}</>}
                        {a.details && <div className="muted small">{a.details}</div>}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <div className="row end no-print"><button onClick={() => window.print()}>Print / save as PDF</button></div>
    </Modal>
  );
}

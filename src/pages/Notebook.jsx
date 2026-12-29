import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMe } from "../App.jsx";
import { api, fmtDate, fmtDateTime, who, roleLabel } from "../api.js";
import { useApi, Loading, ErrorMsg, PageHead, Empty, Modal } from "../ui.jsx";
import { RichText, fmtBytes } from "../media.jsx";
import RichEditor from "../RichEditor.jsx";

const staffOf = (me) => me.role === "owner" || me.role === "admin";
const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const monthLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });

// Tabs shared by a student's notebook and folder.
export function StudentTabs({ memberId, mine, active }) {
  const base = mine ? "" : `/${encodeURIComponent(memberId)}`;
  return (
    <nav className="subtabs" aria-label="Student records">
      <Link className={active === "notebook" ? "active" : ""} to={mine ? "/notebook" : `/notebook/person${base}`}>Lab notebook</Link>
      <Link className={active === "files" ? "active" : ""} to={mine ? "/files" : `/files${base}`}>Files</Link>
    </nav>
  );
}

export default function Notebook() {
  const { me } = useMe();
  const { member, id } = useParams();
  if (id) return <Entry id={id} />;
  if (member) return <NotebookList memberId={member} />;
  if (!staffOf(me)) return <NotebookList memberId={me.id} />;
  return <AllNotebooks />;
}

function AllNotebooks() {
  const nav = useNavigate();
  const { data, error, loading } = useApi("/notebooks");
  const [q, setQ] = useState("");
  const { me } = useMe();
  const own = (data || []).find((f) => f.id === me.id);
  const others = (data || []).filter((f) => f.id !== me.id);
  const rows = others.filter((f) => !q || `${f.full_name || ""} ${f.username || ""} ${f.email} ${f.position || ""}`.toLowerCase().includes(q.toLowerCase()));
  const waiting = others.reduce((n, r) => n + r.to_witness, 0);
  return (
    <>
      <PageHead title="Lab notebooks" sub="Each member's dated record of what they did, observed and found. Only they, the PI and lab admins can read it." />
      <Link to={`/notebook/person/${encodeURIComponent(me.id)}`} className="card own-notebook">
        <span className="own-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 3h11a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6z" /><path d="M6 3v18M3.5 7H6M3.5 12H6M3.5 17H6M10 8h5M10 12h5" /></svg></span>
        <span className="own-text"><strong>My lab notebook <span className={`role-tag ${me.role}`}>{roleLabel(me.role)}</span></strong>
          <span className="small muted">{own?.entries ? `${own.entries} ${own.entries === 1 ? "entry" : "entries"}${own.last_entry ? ` · last on ${dayLabel(own.last_entry)}` : ""}` : "Keep your own dated record of experiments, ideas and lab work."}{me.role === "owner" ? " · Private to you." : ""}</span>
        </span>
        <span className="btn small">Open</span>
      </Link>
      <h2 className="section-title">Lab members</h2>
      {waiting > 0 && <p className="notice small">{waiting} signed {waiting === 1 ? "entry is" : "entries are"} waiting for you to witness.</p>}
      <div className="toolbar"><input placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /></div>
      <ErrorMsg error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? <Empty>No students in this lab yet. Invite them from Members.</Empty> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Person</th><th>Entries</th><th>Drafts</th><th>To witness</th><th>Last entry</th></tr></thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id} className={`clickable ${f.active ? "" : "inactive"}`} onClick={() => nav(`/notebook/person/${encodeURIComponent(f.id)}`)}>
                  <td><span className="strong">{who(f)}</span> <span className={`role-tag ${f.role}`}>{roleLabel(f.role, f.role === "student" ? f.position : null)}</span>{f.active ? "" : <div className="small muted">inactive</div>}</td>
                  <td>{f.entries}</td>
                  <td>{f.drafts}</td>
                  <td>{f.to_witness ? <span className="badge warn">{f.to_witness}</span> : "—"}</td>
                  <td className="nowrap">{f.last_entry ? dayLabel(f.last_entry) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function NotebookList({ memberId }) {
  const { me } = useMe();
  const staff = staffOf(me);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [project, setProject] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSearch(q), 300); return () => clearTimeout(t); }, [q]);
  const { data, error, loading } = useApi(`/notebooks/${encodeURIComponent(memberId)}${search ? `?q=${encodeURIComponent(search)}` : ""}`);
  const entries = (data?.entries || []).filter((e) => !project || e.project === project);
  const months = useMemo(() => {
    const m = new Map();
    for (const e of entries) { const k = e.entry_date.slice(0, 7); if (!m.has(k)) m.set(k, []); m.get(k).push(e); }
    return [...m.entries()];
  }, [entries]);
  const mine = memberId === me.id;
  const owner = data?.owner;
  return (
    <>
      {staff && <p className="small"><Link to="/notebook">← All lab notebooks</Link></p>}
      <PageHead title={<>{mine ? "My lab notebook" : `${owner ? who(owner) : "Member"}'s lab notebook`}{owner && <span className={`role-tag ${owner.role} title-tag`}>{roleLabel(owner.role, owner.role === "student" ? owner.position : null)}</span>}</>}
        sub={mine ? (me.role === "owner" ? "Your own dated record of experiments, ideas and lab work. Private to you: lab admins can't open it." : me.role === "admin" ? "Your own dated record of lab work. Sign each entry when it's complete; the PI can read and witness it." : "A dated record of what you did, observed and found. Sign each entry when it's complete; your PI can then witness it.") : "Private to this person, the PI and lab admins. Entries are written and signed by the notebook's owner."}>
        {mine && <button onClick={() => setCreating(true)}>+ New entry</button>}
      </PageHead>
      {!(mine && staff) && <StudentTabs memberId={memberId} mine={mine} active="notebook" />}
      <div className="toolbar">
        <input placeholder="Search entries, tags, results…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search entries" />
        {data?.projects?.length > 0 && (
          <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            {data.projects.map((p) => <option key={p}>{p}</option>)}
          </select>
        )}
      </div>
      <ErrorMsg error={error} />
      {loading && !data ? <Loading /> : !entries.length ? (
        <Empty>{search || project ? "No entries match." : mine ? "No entries yet. Start one for today's work: from a blank page, from a lab protocol, or by copying an earlier entry." : "No entries yet."}</Empty>
      ) : months.map(([m, list]) => (
        <section key={m} className="nb-month">
          <h3 className="nb-month-title">{monthLabel(`${m}-01`)}</h3>
          <div className="nb-list">
            {list.map((e) => (
              <Link key={e.id} to={`/notebook/${e.id}`} className="nb-item card">
                <div className="nb-date"><span className="nb-dow">{new Date(`${e.entry_date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}</span><span className="nb-day">{Number(e.entry_date.slice(8))}</span></div>
                <div className="nb-body">
                  <div className="nb-title">{e.title}</div>
                  <div className="small muted nb-meta">
                    {e.project && <span>{e.project}</span>}
                    {e.protocol_title && <span>Protocol: {e.protocol_title}</span>}
                    {e.addenda > 0 && <span>{e.addenda} addend{e.addenda === 1 ? "um" : "a"}</span>}
                  </div>
                  {e.preview?.trim() && <div className="small nb-preview">{e.preview}</div>}
                  {e.tags?.length > 0 && <div className="nb-tags">{e.tags.map((t) => <span key={t} className="tag">#{t}</span>)}</div>}
                </div>
                <div className="nb-status"><Status e={e} /></div>
              </Link>
            ))}
          </div>
        </section>
      ))}
      {creating && <NewEntry memberId={memberId} entries={data?.entries || []} projects={data?.projects || []} onClose={() => setCreating(false)} />}
    </>
  );
}

function Status({ e }) {
  if (e.witnessed_at) return <span className="badge ok">Witnessed</span>;
  if (e.status === "signed") return <span className="badge info">Signed</span>;
  return <span className="badge">Draft</span>;
}

function NewEntry({ memberId, entries, projects, onClose }) {
  const nav = useNavigate();
  const [from, setFrom] = useState("blank");
  const [f, setF] = useState({ entry_date: today(), title: "", project: "", from_protocol: "", from_entry: entries[0]?.id || "" });
  const [protocols, setProtocols] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get("/protocols?scope=library").then((r) => setProtocols(r.filter((p) => p.status === "approved"))).catch(() => setProtocols([])); }, []);
  const submit = async (e) => {
    e.preventDefault(); setErr(""); setBusy(true);
    try {
      const body = { entry_date: f.entry_date, title: f.title, project: f.project };
      if (from === "protocol") { if (!f.from_protocol) throw new Error("Choose a protocol"); body.from_protocol = f.from_protocol; }
      if (from === "entry") { if (!f.from_entry) throw new Error("Choose an entry to copy"); body.from_entry = f.from_entry; }
      const r = await api.post(`/notebooks/${encodeURIComponent(memberId)}/entries`, body);
      nav(`/notebook/${r.id}?edit=1`);
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <Modal title="New notebook entry" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Date of the work<input type="date" required value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></label>
        <fieldset className="nb-from">
          <legend>Start from</legend>
          <label className="check"><input type="radio" name="from" checked={from === "blank"} onChange={() => setFrom("blank")} /> A blank page</label>
          <label className="check"><input type="radio" name="from" checked={from === "protocol"} onChange={() => setFrom("protocol")} /> A lab protocol (copies its materials and steps)</label>
          <label className="check"><input type="radio" name="from" checked={from === "entry"} onChange={() => setFrom("entry")} disabled={!entries.length} /> One of my earlier entries</label>
        </fieldset>
        {from === "protocol" && (
          <label>Protocol
            <select value={f.from_protocol} onChange={(e) => setF({ ...f, from_protocol: e.target.value })}>
              <option value="">{protocols ? (protocols.length ? "Choose an approved protocol…" : "No approved protocols yet") : "Loading…"}</option>
              {(protocols || []).map((p) => <option key={p.id} value={p.id}>{p.title}{p.project ? ` · ${p.project}` : ""}</option>)}
            </select>
          </label>
        )}
        {from === "entry" && (
          <label>Entry to copy
            <select value={f.from_entry} onChange={(e) => setF({ ...f, from_entry: e.target.value })}>
              {entries.map((x) => <option key={x.id} value={x.id}>{x.entry_date} · {x.title}</option>)}
            </select>
          </label>
        )}
        {from === "blank" && <label>Title<input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Pyrolysis run 3 at 500 °C" /></label>}
        <label>Project (optional)<input list="nb-projects" value={f.project} onChange={(e) => setF({ ...f, project: e.target.value })} placeholder="Groups related entries" /></label>
        <datalist id="nb-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
        <ErrorMsg error={err} />
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button disabled={busy}>{busy ? "Creating…" : "Create entry"}</button></div>
      </form>
    </Modal>
  );
}

function Entry({ id }) {
  const { data: e, error, reload } = useApi(`/notebook/${id}?tz=${encodeURIComponent(tz())}`);
  const [editing, setEditing] = useState(() => new URLSearchParams(location.search).has("edit"));
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const nav = useNavigate();
  if (!e) return error ? <ErrorMsg error={error} /> : <Loading />;
  const act = async (fn, ok) => { setErr(""); setMsg(""); try { await fn(); setMsg(ok); reload(); } catch (x) { setErr(x.message); } };
  const back = e.mine && !e.staff ? "/notebook" : `/notebook/person/${encodeURIComponent(e.student_id)}`;
  if (editing && e.can_edit) return <EntryEditor e={e} back={back} onDone={(saved) => { setEditing(false); if (saved) setMsg("Saved."); reload(); }} />;
  return (
    <>
      <div className="row between no-print nb-nav">
        <Link to={back} className="small">← {e.mine ? "My lab notebook" : `${who(e.owner)}'s notebook`}</Link>
        <span className="row small">
          {e.prev_id && <Link to={`/notebook/${e.prev_id}`}>‹ Earlier</Link>}
          {e.next_id && <Link to={`/notebook/${e.next_id}`}>Later ›</Link>}
        </span>
      </div>
      <article className="card nb-entry">
        <header className="nb-head">
          <div>
            <div className="nb-head-date">{dayLabel(e.entry_date)}{e.project ? ` · ${e.project}` : ""}</div>
            <h1>{e.title}</h1>
            <div className="small muted">{who(e.owner)} <span className={`role-tag ${e.owner?.role}`}>{roleLabel(e.owner?.role, e.owner?.role === "student" ? e.owner?.position : null)}</span>{e.protocol_id && <> · Protocol: <Link to={`/protocols/${e.protocol_id}`}>{e.protocol_title || "removed"}</Link>{e.protocol_version ? ` (v${e.protocol_version})` : ""}</>}</div>
          </div>
          <Status e={e} />
        </header>
        {e.objective && <Section title="Aim">{<p className="pre">{e.objective}</p>}</Section>}
        <Section title="What I did">{e.activities ? <RichText text={e.activities} /> : <p className="muted small">Nothing written.</p>}</Section>
        <Section title="Observations & results">{e.observations ? <RichText text={e.observations} /> : <p className="muted small">Nothing written.</p>}</Section>
        {e.usage?.length > 0 && (
          <Section title="Inventory used that day">
            <ul className="nb-usage">{e.usage.map((u, i) => <li key={i}><span className="mono">{Math.abs(Number(u.change))} {u.unit || ""}</span> {u.name}{u.reason ? <span className="muted"> · {u.reason}</span> : ""}</li>)}</ul>
          </Section>
        )}
        {e.files?.length > 0 && (
          <Section title="Files">
            <ul className="nb-usage">{e.files.map((f) => <li key={f.id}><a href={`/api/student-files/${f.id}`} target="_blank" rel="noreferrer">{f.subfolder ? `${f.subfolder} / ` : ""}{f.filename}</a> <span className="muted small">{fmtBytes(f.size)}</span></li>)}</ul>
          </Section>
        )}
        {e.next_steps && <Section title="Next steps"><p className="pre">{e.next_steps}</p></Section>}
        {e.tags?.length > 0 && <div className="nb-tags">{e.tags.map((t) => <span key={t} className="tag">#{t}</span>)}</div>}
        <footer className="nb-sign small">
          {e.signed_at ? <div>Signed by {who(e.owner)} on {fmtDateTime(e.signed_at)}</div> : <div className="muted">Not signed yet.</div>}
          {e.witnessed_at && <div>Witnessed by {who({ full_name: e.witnessed_by_name, email: e.witnessed_by_email, username: e.witnessed_by_username, show_as: e.witnessed_by_show_as })} on {fmtDateTime(e.witnessed_at)}</div>}
        </footer>
      </article>
      {msg && <p className="ok no-print">{msg}</p>}
      <ErrorMsg error={err} />
      <div className="row no-print nb-actions">
        {e.can_edit && <button onClick={() => setEditing(true)}>Edit</button>}
        {e.can_edit && <button className="secondary" onClick={() => confirm("Sign this entry? After signing it can't be changed; corrections are added as addenda.") && act(() => api.post(`/notebook/${e.id}/sign`), "Signed. The entry is now locked.")}>Sign entry</button>}
        {e.can_witness && <button onClick={() => act(() => api.post(`/notebook/${e.id}/witness`), "Witnessed.")}>Witness entry</button>}
        <button className="ghost" onClick={() => window.print()}>Print / PDF</button>
        {e.can_edit && <button className="ghost danger" onClick={() => confirm("Delete this draft?") && api.del(`/notebook/${e.id}`).then(() => nav(back)).catch((x) => setErr(x.message))}>Delete draft</button>}
      </div>
      <Addenda e={e} onAdded={reload} />
    </>
  );
}

const Section = ({ title, children }) => <section className="nb-section"><h2>{title}</h2>{children}</section>;

function Addenda({ e, onAdded }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const label = e.mine ? "Add an addendum" : "Add a comment";
  const add = async (ev) => {
    ev.preventDefault(); setErr("");
    try { await api.post(`/notebook/${e.id}/addenda`, { body: text }); setText(""); onAdded(); } catch (x) { setErr(x.message); }
  };
  if (!e.addenda.length && e.status === "draft" && e.mine) return null;
  return (
    <section className="card nb-addenda">
      <h2>Addenda & comments</h2>
      {e.addenda.length === 0 && <p className="small muted">{e.mine ? "Signed entries can't be edited. Add corrections or later results here; they're dated and kept with the entry." : "Leave feedback for the student. Comments are dated and kept with the entry."}</p>}
      {e.addenda.map((a) => (
        <div key={a.id} className={`nb-addendum ${a.kind}`}>
          <div className="small muted"><strong>{a.kind === "comment" ? "Comment" : "Addendum"}</strong> · {who({ full_name: a.author_name, email: a.author_email, username: a.username, show_as: a.show_as })} {a.role && <span className={`role-tag ${a.role}`}>{roleLabel(a.role)}</span>} · {fmtDateTime(a.created_at)}</div>
          <p className="pre">{a.body}</p>
        </div>
      ))}
      <form className="form no-print" onSubmit={add}>
        <textarea rows={3} value={text} onChange={(ev) => setText(ev.target.value)} placeholder={e.mine ? "Correction or later result, e.g. Furnace was actually at 480 °C." : `Your comment for ${who(e.owner)}`} aria-label={label} />
        <ErrorMsg error={err} />
        <div className="row end"><button disabled={!text.trim()}>{label}</button></div>
      </form>
    </section>
  );
}

function EntryEditor({ e, back, onDone }) {
  const [f, setF] = useState({
    entry_date: e.entry_date, title: e.title, project: e.project || "", objective: e.objective || "", activities: e.activities || "",
    observations: e.observations || "", next_steps: e.next_steps || "", tags: (e.tags || []).join(", "), protocol_id: e.protocol_id || "", file_ids: e.file_ids || [],
  });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [protocols, setProtocols] = useState([]);
  const { data: folder } = useApi(`/folders/${encodeURIComponent(e.student_id)}`);
  useEffect(() => { api.get("/protocols?scope=library").then((r) => setProtocols(r.filter((p) => p.status === "approved"))).catch(() => {}); }, []);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v?.target ? v.target.value : v }));
  const save = async (sign) => {
    setErr(""); setBusy(true);
    try {
      await api.put(`/notebook/${e.id}`, { ...f, protocol_id: f.protocol_id || null });
      if (sign) await api.post(`/notebook/${e.id}/sign`);
      onDone(true);
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  const toggleFile = (id) => setF((x) => ({ ...x, file_ids: x.file_ids.includes(id) ? x.file_ids.filter((i) => i !== id) : [...x.file_ids, id] }));
  return (
    <>
      <p className="small"><Link to={back}>← Notebook</Link></p>
      <PageHead title="Edit entry" sub="Write it as you work: what you did, amounts and times, what you saw, and anything that went differently." />
      <div className="card form">
        <div className="grid3">
          <label>Date<input type="date" value={f.entry_date} onChange={set("entry_date")} /></label>
          <label style={{ gridColumn: "span 2" }}>Title<input value={f.title} onChange={set("title")} /></label>
        </div>
        <div className="grid2">
          <label>Project<input value={f.project} onChange={set("project")} placeholder="Groups related entries" /></label>
          <label>Protocol followed
            <select value={f.protocol_id} onChange={set("protocol_id")}>
              <option value="">None</option>
              {e.protocol_id && !protocols.some((p) => p.id === e.protocol_id) && <option value={e.protocol_id}>{e.protocol_title || "Current protocol"}</option>}
              {protocols.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
        </div>
        <label>Aim<textarea rows={2} value={f.objective} onChange={set("objective")} placeholder="What were you trying to find out or make today?" /></label>
        <div><div className="label-like">What I did</div><RichEditor value={f.activities} onChange={set("activities")} placeholder="Steps, amounts, settings, times, and any changes from the protocol. Paste photos or tables." /></div>
        <div><div className="label-like">Observations & results</div><RichEditor value={f.observations} onChange={set("observations")} placeholder="What you saw and measured: yields, readings, photos, tables, problems." /></div>
        <label>Next steps<textarea rows={2} value={f.next_steps} onChange={set("next_steps")} /></label>
        <label>Tags (comma separated)<input value={f.tags} onChange={set("tags")} placeholder="e.g. pyrolysis, BET, failed-run" /></label>
        {folder?.files?.length > 0 && (
          <fieldset className="nb-files">
            <legend>Link files from my folder</legend>
            {folder.files.slice(0, 60).map((x) => (
              <label key={x.id} className="check"><input type="checkbox" checked={f.file_ids.includes(x.id)} onChange={() => toggleFile(x.id)} /> {x.subfolder ? `${x.subfolder} / ` : ""}{x.filename} <span className="muted small">· {fmtDate(x.created_at)}</span></label>
            ))}
          </fieldset>
        )}
        <ErrorMsg error={err} />
        <div className="row end">
          <button type="button" className="ghost" onClick={() => onDone(false)} disabled={busy}>Cancel</button>
          <button type="button" className="secondary" onClick={() => save(false)} disabled={busy}>Save draft</button>
          <button type="button" onClick={() => confirm("Save and sign? After signing the entry is locked; corrections go in addenda.") && save(true)} disabled={busy}>Save & sign</button>
        </div>
      </div>
    </>
  );
}

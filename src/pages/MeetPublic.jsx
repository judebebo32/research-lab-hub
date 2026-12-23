import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { browserZone, ZONES, fmtTime, fmtDayLong, fmtFull, zoneLabel, dayKey, googleCalendarLink } from "../time.js";

// Pages for people outside the lab app: no login, reached from an emailed or shared link.
async function pub(method, path, body) {
  const res = await fetch(`/api/public${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || (res.status === 404 ? "This link isn't valid any more. Ask the organizer for a new one." : `Something went wrong (${res.status})`)), { status: res.status });
  return data;
}

function Shell({ children, lab }) {
  return (
    <div className="meet-page">
      <div className="meet-card">{children}</div>
      <p className="meet-foot">{lab ? `${lab} · ` : ""}Scheduling by Research Lab Hub · no account needed · <a href="/privacy">Privacy</a></p>
    </div>
  );
}

export default function MeetPublic() {
  const { token, joinToken } = useParams();
  return joinToken ? <Join token={joinToken} /> : <Availability token={token} />;
}

function Join({ token }) {
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  useEffect(() => { pub("GET", `/join/${token}`).then(setInfo).catch((e) => setError(e.message)); }, [token]);
  const go = async (e) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await pub("POST", `/join/${token}`, { name, email });
      if (r.token) nav(`/meet/${r.token}`, { replace: true });
      else setDone(r);
    } catch (e2) { setError(e2.message); } finally { setBusy(false); }
  };
  if (!info) return <Shell><p className={error ? "error" : "muted"}>{error || "Loading…"}</p></Shell>;
  return (
    <Shell lab={info.lab}>
      <p className="meet-kicker">{info.organizer ? `${info.organizer} is scheduling` : "Scheduling"}</p>
      <h1>{info.title}</h1>
      <p className="muted">{info.duration_min} minutes</p>
      {info.description && <p className="pre">{info.description}</p>}
      {info.status !== "open" ? <p className="notice">This meeting is no longer collecting availability.</p>
        : done ? (
          <p className="notice">{done.resent ? "That email is already on the list, so we've emailed your personal link to it. Check your inbox." : "That email is already on the list. Use the personal link in your invitation email to mark your times."}</p>
        ) : (
          <form className="form" onSubmit={go}>
            <label>Your name<input required value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
            <label>Your email<input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
              <span className="small muted">Used only to send you the meeting invitation.</span></label>
            {error && <p className="error">{error}</p>}
            <button disabled={busy}>{busy ? "One moment…" : "Continue to choose times"}</button>
          </form>
        )}
    </Shell>
  );
}

function Availability({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tz, setTz] = useState(browserZone());
  const [answers, setAnswers] = useState({});
  const [name, setName] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    pub("GET", `/meet/${token}`).then((d) => {
      setData(d);
      setAnswers(d.me.answers || {});
      setName(d.me.name || "");
      setComment(d.me.comment || "");
      if (d.me.timezone) setTz(d.me.timezone);
    }).catch((e) => setError(e.message));
  }, [token]);

  const days = useMemo(() => {
    const g = new Map();
    for (const s of data?.slots || []) {
      const k = dayKey(s.starts_at, tz);
      if (!g.has(k)) g.set(k, []);
      g.get(k).push(s);
    }
    return [...g.values()];
  }, [data, tz]);

  if (!data) return <Shell><p className={error ? "error" : "muted"}>{error || "Loading…"}</p></Shell>;
  const cycle = (id) => { setSaved(false); setAnswers((a) => { const n = { ...a }; if (!n[id]) n[id] = "yes"; else if (n[id] === "yes") n[id] = "maybe"; else delete n[id]; return n; }); };
  const setDay = (list, v) => { setSaved(false); setAnswers((a) => { const n = { ...a }; for (const s of list) { if (v) n[s.id] = v; else delete n[s.id]; } return n; }); };
  const count = Object.keys(answers).length;
  const save = async () => {
    setSaving(true); setError("");
    try { await pub("PUT", `/meet/${token}`, { answers, name, comment, timezone: tz }); setSaved(true); }
    catch (e) { setError(e.message); } finally { setSaving(false); }
  };

  const head = (
    <>
      <p className="meet-kicker">{data.organizer ? `${data.organizer} is scheduling` : "Scheduling"}</p>
      <h1>{data.title}</h1>
      <p className="muted">{data.duration_min} minutes{data.deadline && data.status === "open" ? ` · please reply by ${fmtFull(data.deadline, tz)}` : ""}</p>
      {data.description && <p className="pre">{data.description}</p>}
    </>
  );

  if (data.status === "cancelled") return <Shell lab={data.lab}>{head}<p className="notice">This meeting was cancelled.</p></Shell>;
  if (data.status === "scheduled") {
    const details = [data.meeting_link && `Join: ${data.meeting_link}`, data.meeting_details].filter(Boolean).join("\n\n");
    return (
      <Shell lab={data.lab}>
        {head}
        {data.not_invited ? <p className="notice">A time has been chosen for this meeting. The organizer will contact you if you're needed.</p> : (
          <div className="meet-booked">
            <p className="meet-kicker">Booked</p>
            <p className="meet-when">{fmtFull(data.final_start, tz)}</p>
            {data.meeting_link && <p><a className="btn" href={data.meeting_link} target="_blank" rel="noopener noreferrer">Join the meeting</a></p>}
            {data.meeting_details && <p className="pre small">{data.meeting_details}</p>}
            <p className="small">Add it to your calendar:{" "}
              <a href={googleCalendarLink({ title: data.title, start: data.final_start, end: data.final_end, details, location: data.meeting_link })} target="_blank" rel="noopener noreferrer">Google Calendar</a>
              {" · "}<a href={`/api/public/meet/${token}/invite.ics`}>Apple / Outlook (.ics)</a></p>
          </div>
        )}
        <TzPicker tz={tz} setTz={setTz} />
      </Shell>
    );
  }

  return (
    <Shell lab={data.lab}>
      {head}
      <div className="meet-help">
        <strong>Tap every time that works for you.</strong> Tap once for <span className="chip-demo yes">Yes</span>, again for <span className="chip-demo maybe">If needed</span>, again to clear.
      </div>
      <TzPicker tz={tz} setTz={setTz} />
      <div className="meet-days">
        {days.map((list) => (
          <div className="meet-day" key={list[0].id}>
            <div className="meet-day-head">
              <strong>{fmtDayLong(list[0].starts_at, tz)}</strong>
              <span className="small">
                <button type="button" className="link small" onClick={() => setDay(list, "yes")}>All</button>{" · "}
                <button type="button" className="link small" onClick={() => setDay(list, null)}>None</button>
              </span>
            </div>
            <div className="meet-slots">
              {list.map((s) => (
                <button type="button" key={s.id} className={`slot-chip ${answers[s.id] || ""}`} onClick={() => cycle(s.id)} aria-pressed={!!answers[s.id]}>
                  {fmtTime(s.starts_at, tz)}{answers[s.id] === "maybe" ? " ?" : answers[s.id] ? " ✓" : ""}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="form meet-form">
        <label>Your name<input value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} /></label>
        <label>Anything the organizer should know? (optional)<textarea rows={2} value={comment} onChange={(e) => { setComment(e.target.value); setSaved(false); }} placeholder="e.g. I can only join by phone on Tuesday" /></label>
        {error && <p className="error">{error}</p>}
        {saved ? <p className="ok">Thanks, your times are saved. You can come back to this link any time before the meeting is booked to change them.</p> : null}
        <button onClick={save} disabled={saving}>{saving ? "Saving…" : data.me.responded_at || saved ? `Update my availability (${count} time${count === 1 ? "" : "s"})` : `Save my availability (${count} time${count === 1 ? "" : "s"})`}</button>
        {count === 0 && <p className="small muted">None of these times work? Save with nothing selected and leave a note, so the organizer knows.</p>}
      </div>
    </Shell>
  );
}

let zoneOptions = null;
function TzPicker({ tz, setTz }) {
  if (!zoneOptions) zoneOptions = ZONES.map((z) => [z, zoneLabel(z)]);
  return (
    <label className="tz-picker small">Times shown in{" "}
      <select value={tz} onChange={(e) => setTz(e.target.value)}>
        {(ZONES.includes(tz) ? zoneOptions : [[tz, zoneLabel(tz)], ...zoneOptions]).map(([z, l]) => <option key={z} value={z}>{l}</option>)}
      </select>
    </label>
  );
}

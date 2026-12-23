import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, fmtDate } from "../api.js";
import { useApi, Loading, ErrorMsg, PageHead, Empty, Modal } from "../ui.jsx";
import { browserZone, ZONES, zonedToDate, fmtTime, fmtDayShort, fmtDayLong, fmtFull, zoneLabel, dayKey, daysBetween, weekday, timesOfDay } from "../time.js";

const STATUS = { open: ["Collecting times", "st-warn"], scheduled: ["Booked", "st-ok"], cancelled: ["Cancelled", ""] };
const copy = async (text) => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } };

export default function Scheduling() {
  const { id } = useParams();
  if (id === "new") return <NewMeeting />;
  if (id) return <MeetingDetail id={id} />;
  return <MeetingList />;
}

// ---------- Gmail & Calendar connection ----------
function GoogleCard() {
  const { data, error, reload } = useApi("/scheduling/google");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const params = new URLSearchParams(window.location.search);
  const flash = params.get("google") === "connected" ? "Gmail & Google Calendar connected." :
    params.get("google_error") ? `Google connection didn't finish: ${params.get("google_error").replace(/_/g, " ")}.` : "";
  const connect = async () => {
    setBusy(true); setErr("");
    try { window.location.assign((await api.post("/scheduling/google/connect")).url); } catch (e) { setErr(e.message); setBusy(false); }
  };
  const disconnect = async () => {
    if (!confirm("Disconnect Gmail & Google Calendar? Invitations will then be prepared for you to send yourself.")) return;
    await api.post("/scheduling/google/disconnect"); reload();
  };
  if (!data) return <ErrorMsg error={error} />;
  if (data.connected) {
    return (
      <div className="card google-card compact">
        {flash && <p className={params.get("google_error") ? "error" : "ok"}>{flash}</p>}
        <p className="small">✉️ Emails and calendar invites go out from <strong>{data.email || "your Google account"}</strong>. <button className="link small" onClick={disconnect}>Disconnect</button></p>
      </div>
    );
  }
  return (
    <div className="card google-card">
      {flash && <p className={params.get("google_error") ? "error" : "ok"}>{flash}</p>}
      <h3>Send from your Gmail and Google Calendar</h3>
      <p className="small muted">Optional, but it saves time: invitations and reminders are emailed from your own Gmail, and the booked meeting arrives in everyone's calendar with the Zoom link. Without it, the app prepares each message for you to send yourself.</p>
      {!data.has_client ? (
        data.owner
          ? <p className="small">First set up your lab's Google app: <Link to="/lab-settings">Lab settings → Google Drive backup</Link>, steps 1–7. Then come back here.</p>
          : <p className="small">Your PI needs to set up the lab's Google app first (Lab settings → Google Drive backup).</p>
      ) : (
        <>
          <ol className="small steps">
            <li>In the same Google Cloud project you made for Drive backups, turn on the{" "}
              <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a> and the{" "}
              <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noreferrer">Google Calendar API</a> (open each link and click <strong>Enable</strong>).</li>
            <li>Click <strong>Connect</strong> below and sign in with the Google account you send email from. If Google says it hasn't verified the app, click <strong>Advanced → Go to …</strong>. It's your own lab's app. Tick both boxes (send email, calendar events).</li>
          </ol>
          <ErrorMsg error={err} />
          <button onClick={connect} disabled={busy}>{busy ? "Opening Google…" : "Connect Gmail & Google Calendar"}</button>
          <p className="fine">The app can only send emails you ask it to and manage events it creates. It can't read your inbox or other calendar events.</p>
        </>
      )}
    </div>
  );
}

// ---------- list ----------
function MeetingList() {
  const nav = useNavigate();
  const { data, error, loading } = useApi("/polls");
  return (
    <>
      <PageHead title="Scheduling" sub="Find a meeting time with students, committee members or collaborators. They mark when they're free from a link, without logging in.">
        <button onClick={() => nav("/scheduling/new")}>+ New meeting</button>
      </PageHead>
      <GoogleCard />
      <ErrorMsg error={error} />
      {loading && !data ? <Loading /> : !data?.length ? (
        <Empty>No meetings yet. Create one, choose the time options, add the people, and send the invitations.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Meeting</th><th>Status</th><th>Replies</th><th>When</th></tr></thead>
            <tbody>
              {data.map((p) => (
                <tr key={p.id} className="clickable" onClick={() => nav(`/scheduling/${p.id}`)}>
                  <td><span className="strong">{p.title}</span><div className="small muted">{p.duration_min} min · by {p.organizer_name || p.organizer_email}</div></td>
                  <td><span className={`badge ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span></td>
                  <td>{p.responded} of {p.invited}</td>
                  <td className="small">{p.status === "scheduled" && p.final_start ? fmtFull(p.final_start, p.timezone)
                    : p.first_slot ? `${fmtDayShort(p.first_slot, p.timezone)}${dayKey(p.first_slot, p.timezone) !== dayKey(p.last_slot, p.timezone) ? ` – ${fmtDayShort(p.last_slot, p.timezone)}` : ""}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ---------- time option picker ----------
// A grid of days x times in the organizer's zone; click or drag to switch cells on and off.
function SlotPicker({ tz, duration, value, onChange }) {
  const today = dayKey(new Date(), tz);
  const inWeek = dayKey(new Date(Date.now() + 6 * 864e5), tz);
  const [from, setFrom] = useState(() => (value.length ? dayKey(value[0], tz) : today));
  const [to, setTo] = useState(() => (value.length ? dayKey(value.at(-1), tz) : inWeek));
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [step, setStep] = useState(Math.min(60, duration));
  const [weekdaysOnly, setWeekdaysOnly] = useState(true);
  const drag = useRef(null);

  const days = useMemo(() => daysBetween(from, to).filter((d) => !weekdaysOnly || ![0, 6].includes(weekday(d))), [from, to, weekdaysOnly]);
  const times = useMemo(() => timesOfDay(start, end, Math.max(5, Number(step) || 30), Number(duration) || 30), [start, end, step, duration]);
  const cell = (d, t) => zonedToDate(d, t, tz).toISOString();
  const on = useMemo(() => new Set(value), [value]);
  const set = (iso, v) => {
    const n = new Set(on);
    if (v) n.add(iso); else n.delete(iso);
    onChange([...n].sort());
  };
  const fillAll = () => {
    const n = new Set(on);
    for (const d of days) for (const t of times) { const iso = cell(d, t); if (new Date(iso) > new Date()) n.add(iso); }
    onChange([...n].sort());
  };
  useEffect(() => { const up = () => { drag.current = null; }; window.addEventListener("pointerup", up); return () => window.removeEventListener("pointerup", up); }, []);
  const outside = value.filter((iso) => !days.some((d) => dayKey(iso, tz) === d) || !times.includes(fmtHM(iso, tz)));

  return (
    <div className="slot-picker">
      <div className="grid-form">
        <label>From<input type="date" value={from} min={today} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>To<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        <label>Day starts<input type="time" value={start} step={900} onChange={(e) => setStart(e.target.value)} /></label>
        <label>Day ends<input type="time" value={end} step={900} onChange={(e) => setEnd(e.target.value)} /></label>
        <label>Start times every
          <select value={step} onChange={(e) => setStep(Number(e.target.value))}>
            {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} min</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={weekdaysOnly} onChange={(e) => setWeekdaysOnly(e.target.checked)} /> Weekdays only</label>
      </div>
      <div className="row">
        <button type="button" className="small" onClick={fillAll}>Select all these times</button>
        <button type="button" className="ghost small" onClick={() => onChange([])} disabled={!value.length}>Clear all</button>
        <span className="small muted">{value.length} time option{value.length === 1 ? "" : "s"} selected · click or drag over the grid to change · times in {zoneLabel(tz)}</span>
      </div>
      {days.length && times.length ? (
        <div className="slot-grid-wrap">
          <table className="slot-grid" onPointerLeave={() => { drag.current = null; }}>
            <thead><tr><th />{days.map((d) => <th key={d}>{fmtDayShort(zonedToDate(d, "12:00", tz), tz)}</th>)}</tr></thead>
            <tbody>
              {times.map((t) => (
                <tr key={t}>
                  <th>{fmtTime(zonedToDate(days[0], t, tz), tz)}</th>
                  {days.map((d) => {
                    const iso = cell(d, t);
                    const past = new Date(iso) <= new Date();
                    const isOn = on.has(iso);
                    return (
                      <td key={d} className={`${isOn ? "on" : ""} ${past ? "past" : ""}`}
                        onPointerDown={(e) => { if (past) return; e.preventDefault(); drag.current = !isOn; set(iso, !isOn); }}
                        onPointerEnter={() => { if (drag.current !== null && !past) set(iso, drag.current); }} />
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted small">Choose a date range and a daily time window long enough for the meeting.</p>}
      {outside.length > 0 && <p className="small muted">Also selected outside this view: {outside.map((iso) => `${fmtDayShort(iso, tz)} ${fmtTime(iso, tz)}`).join(", ")}</p>}
    </div>
  );
}
const fmtHM = (iso, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

// ---------- people picker ----------
function parseEmails(text) {
  const out = [];
  for (const part of text.split(/[\n,;]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = s.match(/^(.*?)<([^>]+)>$/);
    if (m) out.push({ name: m[1].trim().replace(/^"|"$/g, ""), email: m[2].trim() });
    else if (/\S+@\S+\.\S+/.test(s)) {
      const em = s.match(/\S+@\S+\.\S+/)[0];
      out.push({ name: s.replace(em, "").trim(), email: em });
    }
  }
  return out;
}
function PeoplePicker({ value, onChange }) {
  const { data } = useApi("/conversations");
  const [text, setText] = useState("");
  const emails = new Set(value.map((v) => v.email.toLowerCase()));
  const add = (list) => onChange([...value, ...list.filter((p) => !emails.has(p.email.toLowerCase()))]);
  const pasted = parseEmails(text);
  return (
    <div className="people-picker">
      {data?.people?.length > 0 && (
        <div>
          <p className="small strong">From your lab</p>
          <div className="chips">
            {data.people.map((p) => {
              const sel = emails.has(p.email.toLowerCase());
              return <button type="button" key={p.id} className={`chip-btn ${sel ? "on" : ""}`}
                onClick={() => sel ? onChange(value.filter((v) => v.email.toLowerCase() !== p.email.toLowerCase())) : add([{ name: p.full_name || "", email: p.email }])}>
                {sel ? "✓ " : "+ "}{p.full_name || p.email}</button>;
            })}
          </div>
        </div>
      )}
      <label>Anyone else (committee members, collaborators…): paste emails, one per line
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Prof. Ada Lee <ada.lee@university.edu>\nsam@example.com"} />
      </label>
      {pasted.length > 0 && <button type="button" className="small" onClick={() => { add(pasted); setText(""); }}>Add {pasted.length} {pasted.length === 1 ? "person" : "people"}</button>}
      {value.length > 0 && (
        <ul className="list compact">
          {value.map((p) => (
            <li key={p.email}><span>{p.name ? <><strong>{p.name}</strong> <span className="muted small">{p.email}</span></> : p.email}</span>
              <button type="button" className="ghost icon small" aria-label="Remove" onClick={() => onChange(value.filter((v) => v.email !== p.email))}>✕</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- create ----------
function NewMeeting() {
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [duration, setDuration] = useState(60);
  const [tz, setTz] = useState(browserZone());
  const [deadline, setDeadline] = useState("");
  const [slots, setSlots] = useState([]);
  const [people, setPeople] = useState([]);
  const [allowPublic, setAllowPublic] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError("");
    try {
      const p = await api.post("/polls", { title, description, duration_min: duration, timezone: tz, slots, invitees: people, allow_public: allowPublic,
        deadline: deadline ? zonedToDate(deadline, "23:59", tz).toISOString() : null });
      nav(`/scheduling/${p.id}?created=1`);
    } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <>
      <p className="small"><Link to="/scheduling">← Scheduling</Link></p>
      <PageHead title="New meeting" sub="Offer some times, add the people, then send each of them a personal link." />
      <div className="card form">
        <h3>1. The meeting</h3>
        <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Thesis committee meeting – Amy Chen" /></label>
        <label>Details for invitees (optional)<textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Agenda, what to prepare…" /></label>
        <div className="grid-form">
          <label>Length
            <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {[15, 20, 30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`.replace("1.5 hours", "1½ hours")}</option>)}
            </select>
          </label>
          <label>Your time zone
            <select value={tz} onChange={(e) => { setTz(e.target.value); setSlots([]); }}>
              {ZONES.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </label>
          <label>Reply by (optional)<input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
        </div>
      </div>
      <div className="card form">
        <h3>2. Time options</h3>
        <p className="small muted">Pick the times you could do. Invitees see them in their own time zone.</p>
        <SlotPicker tz={tz} duration={duration} value={slots} onChange={setSlots} />
      </div>
      <div className="card form">
        <h3>3. People</h3>
        <PeoplePicker value={people} onChange={setPeople} />
        <label className="check"><input type="checkbox" checked={allowPublic} onChange={(e) => setAllowPublic(e.target.checked)} /> Also make a shareable link that anyone can use to add themselves</label>
      </div>
      <ErrorMsg error={error} />
      <div className="row end">
        <button className="ghost" onClick={() => nav("/scheduling")}>Cancel</button>
        <button onClick={save} disabled={busy || !title.trim() || !slots.length}>{busy ? "Creating…" : "Create meeting"}</button>
      </div>
      <p className="fine right">Nothing is sent yet. You'll review and send the invitations on the next screen.</p>
    </>
  );
}

// ---------- one meeting ----------
function MeetingDetail({ id }) {
  const nav = useNavigate();
  const { data, error, loading, reload } = useApi(`/polls/${id}`);
  const [sendOpen, setSendOpen] = useState(null);
  const [book, setBook] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editTimes, setEditTimes] = useState(false);
  const [msg, setMsg] = useState("");
  const [actionErr, setActionErr] = useState("");
  const created = new URLSearchParams(window.location.search).get("created");

  if (loading && !data) return <Loading />;
  if (!data) return <ErrorMsg error={error} />;
  const { poll, slots, invitees, google } = data;
  const tz = poll.timezone;
  const responded = invitees.filter((i) => i.responded_at);
  const notInvited = invitees.filter((i) => !i.invited_at);
  const waiting = invitees.filter((i) => !i.responded_at);
  const byId = Object.fromEntries(invitees.map((i) => [i.id, i]));
  const scored = slots.map((s) => {
    const yes = s.answers.filter((a) => a.answer === "yes").map((a) => byId[a.invitee_id]).filter(Boolean);
    const maybe = s.answers.filter((a) => a.answer === "maybe").map((a) => byId[a.invitee_id]).filter(Boolean);
    return { ...s, yes, maybe, score: yes.length + maybe.length * 0.5 };
  });
  const top = Math.max(0, ...scored.map((s) => s.score));
  const days = [];
  for (const s of scored) {
    const k = dayKey(s.starts_at, tz);
    if (!days.length || days.at(-1).key !== k) days.push({ key: k, list: [] });
    days.at(-1).list.push(s);
  }
  const act = async (fn, ok) => { setActionErr(""); try { await fn(); if (ok) setMsg(ok); reload(); } catch (e) { setActionErr(e.message); } };
  const removePerson = (i) => confirm(`Remove ${i.name || i.email} from this meeting? Their answers are deleted too.`) && act(() => api.del(`/poll-invitees/${i.id}`));

  return (
    <>
      <p className="small"><Link to="/scheduling">← Scheduling</Link></p>
      <PageHead title={poll.title} sub={`${poll.duration_min} minutes · times in ${zoneLabel(tz)}${poll.deadline ? ` · reply by ${fmtDate(poll.deadline)}` : ""}`}>
        <span className={`badge ${STATUS[poll.status][1]}`}>{STATUS[poll.status][0]}</span>
      </PageHead>
      {poll.description && <p className="pre muted">{poll.description}</p>}
      {created && notInvited.length > 0 && poll.status === "open" && <p className="ok">Meeting created. Next: send the invitations.</p>}
      {msg && <p className="ok">{msg}</p>}
      <ErrorMsg error={actionErr} />

      {poll.status === "scheduled" && (
        <div className="card booked-card">
          <p className="meet-kicker">Booked</p>
          <p className="meet-when">{fmtFull(poll.final_start, tz)}</p>
          {poll.meeting_link && <p><a href={poll.meeting_link} target="_blank" rel="noopener noreferrer">{poll.meeting_link}</a></p>}
          {poll.meeting_details && <p className="pre small">{poll.meeting_details}</p>}
          <p className="small muted">{poll.calendar_event_id ? <>Calendar invite sent from Google Calendar{poll.calendar_event_link && <> · <a href={poll.calendar_event_link} target="_blank" rel="noreferrer">Open in Google Calendar</a></>}</> : "No Google Calendar invite was sent. Share the calendar file below."}
            {" · "}<a href={`/api/polls/${poll.id}/invite.ics`} onClick={(e) => { e.preventDefault(); downloadIcs(poll.id); }}>Download calendar file (.ics)</a></p>
          {data.can_manage && (
            <div className="row">
              <button className="small" onClick={() => setBook({ slot_id: slots.find((s) => new Date(s.starts_at).getTime() === new Date(poll.final_start).getTime())?.id || null, rebook: true })}>Edit details / resend invite</button>
              <button className="ghost small" onClick={() => act(() => api.post(`/polls/${poll.id}/reopen`), "Collecting availability again. Pick a new time when ready.")}>Choose a different time</button>
              <button className="ghost small danger" onClick={() => confirm("Cancel this meeting?" + (poll.calendar_event_id ? " Guests get a cancellation from Google Calendar." : "")) && act(() => api.post(`/polls/${poll.id}/cancel`), "Meeting cancelled.")}>Cancel meeting</button>
            </div>
          )}
        </div>
      )}
      {poll.status === "cancelled" && data.can_manage && (
        <div className="card"><p>This meeting was cancelled. <button className="link" onClick={() => act(() => api.post(`/polls/${poll.id}/reopen`), "Meeting reopened.")}>Reopen it</button></p></div>
      )}

      {poll.status === "open" && <GoogleCard />}

      <div className="card">
        <div className="row between">
          <h3>People ({responded.length} of {invitees.length} replied)</h3>
          <div className="row">
            {poll.status === "open" && notInvited.length > 0 && <button className="small" onClick={() => setSendOpen("invite")}>Send invitations ({notInvited.length})</button>}
            {poll.status === "open" && waiting.length > 0 && notInvited.length < invitees.length && <button className="ghost small" onClick={() => setSendOpen("reminder")}>Remind {waiting.length} who haven't replied</button>}
            <button className="ghost small" onClick={() => setAddOpen(true)}>+ Add people</button>
          </div>
        </div>
        {invitees.length === 0 ? <p className="muted small">No one yet. Add people, or share the link below.</p> : (
          <div className="table-wrap">
            <table>
              <tbody>
                {invitees.map((i) => (
                  <tr key={i.id}>
                    <td><span className="strong">{i.name || i.email}</span>{i.name && <div className="small muted">{i.email}</div>}
                      {i.comment && <div className="small pre">💬 {i.comment}</div>}</td>
                    <td className="small">{i.responded_at ? <span className="ok-text">✓ Replied {fmtDate(i.responded_at)}</span>
                      : i.reminded_at ? <span className="muted">Reminded {fmtDate(i.reminded_at)}</span>
                      : i.invited_at ? <span className="muted">Invited {fmtDate(i.invited_at)}</span>
                      : i.self_added ? <span className="muted">Joined from shared link</span> : <span className="warn-text">Not sent yet</span>}
                      {i.timezone && i.timezone !== tz && <div className="muted">{i.timezone.replace(/_/g, " ")}</div>}</td>
                    <td className="nowrap right">
                      <button className="ghost small" onClick={async () => setMsg((await copy(i.link)) ? `Copied ${i.name || i.email}'s personal link.` : i.link)}>Copy link</button>{" "}
                      <button className="ghost small danger" onClick={() => removePerson(i)} aria-label="Remove">✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="share-link">
          <label className="check small"><input type="checkbox" checked={poll.allow_public} onChange={(e) => act(() => api.put(`/polls/${poll.id}`, { allow_public: e.target.checked }))} /> Shareable link (anyone with it can add themselves)</label>
          {poll.allow_public && <div className="row"><code className="small">{poll.public_link}</code><button className="ghost small" onClick={async () => setMsg((await copy(poll.public_link)) ? "Shareable link copied." : poll.public_link)}>Copy</button></div>}
        </div>
      </div>

      <div className="card">
        <div className="row between">
          <h3>Availability</h3>
          {poll.status === "open" && data.can_manage && <button className="ghost small" onClick={() => setEditTimes(true)}>Change time options</button>}
        </div>
        <p className="small muted">Best times are highlighted. {poll.status === "open" && data.can_manage ? "Click Book on a time to choose it." : ""}</p>
        {days.map((d) => (
          <div key={d.key} className="avail-day">
            <h4>{fmtDayLong(d.list[0].starts_at, tz)}</h4>
            {d.list.map((s) => (
              <div key={s.id} className={`avail-row ${top > 0 && s.score === top ? "best" : ""} ${poll.final_start && new Date(poll.final_start).getTime() === new Date(s.starts_at).getTime() ? "chosen" : ""}`}>
                <span className="avail-time">{fmtTime(s.starts_at, tz)}</span>
                <span className="avail-bar"><span className="yes" style={{ width: `${responded.length ? (s.yes.length / responded.length) * 100 : 0}%` }} /><span className="maybe" style={{ width: `${responded.length ? (s.maybe.length / responded.length) * 100 : 0}%` }} /></span>
                <span className="avail-count">{s.yes.length}{s.maybe.length ? ` + ${s.maybe.length}?` : ""}<span className="muted">/{responded.length}</span></span>
                <span className="avail-names small">{s.yes.map((p) => p.name || p.email).join(", ")}{s.maybe.length ? <span className="muted">{s.yes.length ? ", " : ""}{s.maybe.map((p) => `${p.name || p.email} (if needed)`).join(", ")}</span> : null}</span>
                {poll.status === "open" && data.can_manage && <button className="small" onClick={() => setBook({ slot_id: s.id })}>Book</button>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {data.can_manage && <p className="right"><button className="link small danger" onClick={() => confirm("Delete this meeting and everyone's answers? Their links stop working.") && api.del(`/polls/${poll.id}`).then(() => nav("/scheduling"))}>Delete meeting</button></p>}

      {sendOpen && <SendModal kind={sendOpen} poll={poll} google={google} count={sendOpen === "invite" ? notInvited.length : waiting.length}
        onClose={() => setSendOpen(null)} onDone={(m) => { setSendOpen(null); setMsg(m); reload(); }} />}
      {book && <BookModal poll={poll} slots={scored} invitees={invitees} google={google} initial={book} onClose={() => setBook(null)}
        onDone={(m) => { setBook(null); setMsg(m); reload(); }} />}
      {addOpen && <AddPeople pollId={poll.id} onClose={() => setAddOpen(false)} onDone={() => { setAddOpen(false); reload(); }} />}
      {editTimes && <EditTimes poll={poll} slots={slots} onClose={() => setEditTimes(false)} onDone={() => { setEditTimes(false); setMsg("Time options updated."); reload(); }} />}
    </>
  );
}

async function downloadIcs(id) {
  const res = await fetch(`/api/polls/${id}/invite.ics`, { headers: (await import("../config.js")).labHeaders() });
  const blob = await res.blob();
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `meeting-${id}.ics` });
  a.click();
}

function SendModal({ kind, poll, google, count, onClose, onDone }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(null);
  const send = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post(`/polls/${poll.id}/send`, { kind, message });
      if (r.via === "gmail") {
        const failed = r.results.filter((x) => !x.sent);
        onDone(`${r.sent} email${r.sent === 1 ? "" : "s"} sent from your Gmail.${failed.length ? ` Not sent: ${failed.map((f) => f.email).join(", ")}.` : ""}`);
      } else setManual(r.results);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const markSent = async () => { await api.post(`/polls/${poll.id}/send`, { kind, message, mark_sent: true }); onDone("Marked as sent."); };
  if (manual) {
    return (
      <Modal title="Send these messages" onClose={onClose} wide>
        <p className="small">Gmail isn't connected, so send each person their own link from your email. Click <strong>Open email</strong> to start a pre-filled message.</p>
        <ul className="list">
          {manual.map((m) => (
            <li key={m.id}>
              <span><strong>{m.name || m.email}</strong> <span className="small muted">{m.email}</span></span>
              <span className="row">
                <a className="btn small" href={`mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`}>Open email</a>
                <button className="ghost small" onClick={() => copy(m.link)}>Copy link</button>
              </span>
            </li>
          ))}
        </ul>
        <div className="row end"><button className="ghost" onClick={onClose}>Close</button><button onClick={markSent}>I've sent them</button></div>
      </Modal>
    );
  }
  return (
    <Modal title={kind === "invite" ? `Send invitations to ${count} ${count === 1 ? "person" : "people"}` : `Remind ${count} ${count === 1 ? "person" : "people"}`} onClose={onClose}>
      <div className="form">
        <p className="small muted">{google.connected ? `Each person gets an email from ${google.email || "your Gmail"} with their own link to mark when they're free.` : "Gmail isn't connected. The app will prepare each message for you to send from your own email."}</p>
        <label>Personal note (optional)<textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={kind === "invite" ? "e.g. We'll review chapter 2 and the timeline." : "e.g. I'd like to book this by Friday."} /></label>
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={send} disabled={busy}>{busy ? "Sending…" : google.connected ? "Send" : "Prepare messages"}</button></div>
      </div>
    </Modal>
  );
}

function BookModal({ poll, slots, invitees, google, initial, onClose, onDone }) {
  const tz = poll.timezone;
  const [slotId, setSlotId] = useState(initial.slot_id);
  const slot = slots.find((s) => s.id === Number(slotId));
  const [link, setLink] = useState(poll.meeting_link || "");
  const [details, setDetails] = useState(poll.meeting_details || "");
  const [attendees, setAttendees] = useState(() => new Set(initial.rebook ? invitees.filter((i) => i.include_in_invite).map((i) => i.id) : invitees.map((i) => i.id)));
  const [sendCal, setSendCal] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const free = new Set([...(slot?.yes || []), ...(slot?.maybe || [])].map((p) => p.id));
  const toggle = (id) => setAttendees((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.post(`/polls/${poll.id}/schedule`, { slot_id: Number(slotId), meeting_link: link, meeting_details: details, attendee_ids: [...attendees], send_calendar: google.connected && sendCal });
      if (r.calendar) onDone(`Booked. Google Calendar invite sent to ${r.calendar.invited} ${r.calendar.invited === 1 ? "person" : "people"}.`);
      else setResult(r);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (result) {
    const emails = result.attendees.map((a) => a.email).join(",");
    const when = slot ? fmtFull(slot.starts_at, tz) : "";
    const body = `${poll.title}\n${when}\n${link ? `\nJoin: ${link}\n` : ""}${details ? `\n${details}\n` : ""}\nThe calendar file is attached.`;
    return (
      <Modal title="Meeting booked" onClose={() => onDone("Meeting booked.")}>
        <div className="form">
          {result.calendar_error && <p className="error">{result.calendar_error}</p>}
          <p className="small">Send everyone the details. Download the calendar file, then open an email to all {result.attendees.length} guests and attach it.</p>
          <div className="row">
            <button onClick={() => downloadIcs(poll.id)}>1. Download calendar file</button>
            <a className="btn" href={`mailto:?bcc=${encodeURIComponent(emails)}&subject=${encodeURIComponent(`Meeting booked: ${poll.title}`)}&body=${encodeURIComponent(body)}`}>2. Open email to guests</a>
          </div>
          <p className="fine">Guests can also open their personal link: it now shows the time, the Zoom link and "Add to calendar" buttons.</p>
          <div className="row end"><button onClick={() => onDone("Meeting booked.")}>Done</button></div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={initial.rebook ? "Update the booked meeting" : "Book this meeting"} onClose={onClose} wide>
      <div className="form">
        <label>Time
          <select value={slotId || ""} onChange={(e) => setSlotId(e.target.value)}>
            {!slotId && <option value="">Choose…</option>}
            {slots.map((s) => <option key={s.id} value={s.id}>{fmtFull(s.starts_at, tz)} · {s.yes.length} yes{s.maybe.length ? `, ${s.maybe.length} if needed` : ""}</option>)}
          </select>
        </label>
        <label>Zoom link
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://bucknell.zoom.us/j/…" inputMode="url" />
          <span className="small muted">Create the meeting in the Zoom app for {slot ? fmtFull(slot.starts_at, tz) : "this time"} ({poll.duration_min} min), then paste its invite link here. Any video link works (Teams, Meet…), or leave empty for in person.</span>
        </label>
        <label>Other details (optional)<textarea rows={2} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Meeting ID, passcode, room, agenda…" /></label>
        <div>
          <p className="small strong">Who gets the invite</p>
          <ul className="list compact">
            {invitees.map((i) => (
              <li key={i.id}><label className="check"><input type="checkbox" checked={attendees.has(i.id)} onChange={() => toggle(i.id)} />
                {i.name || i.email} {slot && (free.has(i.id) ? <span className="ok-text small">available</span> : i.responded_at ? <span className="warn-text small">not available</span> : <span className="muted small">no reply</span>)}</label></li>
            ))}
          </ul>
        </div>
        {google.connected
          ? <label className="check"><input type="checkbox" checked={sendCal} onChange={(e) => setSendCal(e.target.checked)} /> Send a Google Calendar invite from {google.email || "my calendar"} {initial.rebook ? "(updates the existing invite)" : ""}</label>
          : <p className="small muted">Gmail & Calendar aren't connected, so after booking you'll get a calendar file and a pre-filled email to send.</p>}
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={go} disabled={busy || !slotId || !attendees.size}>{busy ? "Booking…" : google.connected && sendCal ? "Book & send invite" : "Book"}</button></div>
      </div>
    </Modal>
  );
}

function AddPeople({ pollId, onClose, onDone }) {
  const [people, setPeople] = useState([]);
  const [error, setError] = useState("");
  const save = async () => { try { await api.post(`/polls/${pollId}/invitees`, { invitees: people }); onDone(); } catch (e) { setError(e.message); } };
  return (
    <Modal title="Add people" onClose={onClose} wide>
      <div className="form">
        <PeoplePicker value={people} onChange={setPeople} />
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={save} disabled={!people.length}>Add {people.length || ""}</button></div>
        <p className="fine">Then use “Send invitations” to email them their links.</p>
      </div>
    </Modal>
  );
}

function EditTimes({ poll, slots, onClose, onDone }) {
  const [value, setValue] = useState(slots.map((s) => new Date(s.starts_at).toISOString()));
  const [error, setError] = useState("");
  const removed = slots.filter((s) => !value.includes(new Date(s.starts_at).toISOString()) && s.answers.length).length;
  const save = async () => { try { await api.put(`/polls/${poll.id}`, { slots: value }); onDone(); } catch (e) { setError(e.message); } };
  return (
    <Modal title="Change time options" onClose={onClose} wide>
      <div className="form">
        <SlotPicker tz={poll.timezone} duration={poll.duration_min} value={value} onChange={setValue} />
        {removed > 0 && <p className="warn-text small">{removed} removed time{removed === 1 ? " has" : "s have"} answers, which will be deleted.</p>}
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={save} disabled={!value.length}>Save</button></div>
        <p className="fine">People who already replied keep their answers for the times that stay. Send a reminder if you added new times.</p>
      </div>
    </Modal>
  );
}

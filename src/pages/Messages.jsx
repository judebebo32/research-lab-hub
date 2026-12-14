import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMe } from "../App.jsx";
import { api, fmtDate, who } from "../api.js";
import { useApi, ErrorMsg, Modal } from "../ui.jsx";

const POLL_MS = 4000;
const time = (d) => new Date(d).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const dayKey = (d) => new Date(d).toDateString();
const convName = (c) => (c.kind === "channel" ? `# ${c.name}` : who(c.other || {}));

// Plain text with links, **bold** and line breaks. Built from React elements, so nothing is injected as HTML.
function MessageText({ text }) {
  const parts = [];
  const re = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|\*\*([^*\n]+)\*\*/g;
  let last = 0, m, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(m[1] ? <a key={k++} href={m[1]} target="_blank" rel="noopener noreferrer">{m[1]}</a> : <strong key={k++}>{m[2]}</strong>);
    last = re.lastIndex;
  }
  parts.push(text.slice(last));
  return <div className="msg-text">{parts}</div>;
}

export default function Messages({ onRead }) {
  const { me } = useMe();
  const { id } = useParams();
  const nav = useNavigate();
  const { data, error, reload } = useApi("/conversations");
  const [newDm, setNewDm] = useState(false);
  const [newChannel, setNewChannel] = useState(false);
  const [announce, setAnnounce] = useState(false);

  useEffect(() => { const t = setInterval(reload, 15000); return () => clearInterval(t); }, [reload]);
  const convs = data?.conversations || [];
  const channels = convs.filter((c) => c.kind === "channel").sort((a, b) =>
    (a.name === "announcements" ? -2 : a.name === "general" ? -1 : 0) - (b.name === "announcements" ? -2 : b.name === "general" ? -1 : 0) || a.name.localeCompare(b.name));
  const dms = convs.filter((c) => c.kind === "dm" && c.last).sort((a, b) => new Date(b.last.created_at) - new Date(a.last.created_at));
  const current = id ? convs.find((c) => String(c.id) === id) : null;

  // Desktop: open #general by default. Phones show the list first.
  useEffect(() => {
    if (!id && channels.length && window.matchMedia("(min-width: 800px)").matches) {
      nav(`/messages/${(channels.find((c) => c.name === "general") || channels[0]).id}`, { replace: true });
    }
  }, [id, channels, nav]);

  const openDm = async (memberId) => {
    const c = await api.post("/conversations", { kind: "dm", member_id: memberId });
    setNewDm(false);
    await reload();
    nav(`/messages/${c.id}`);
  };

  const item = (c) => (
    <button key={c.id} className={`conv ${String(c.id) === id ? "active" : ""} ${c.unread ? "has-unread" : ""}`} onClick={() => nav(`/messages/${c.id}`)}>
      <span className="conv-name">{convName(c)}</span>
      {c.unread > 0 && <span className="unread-pill">{c.unread}</span>}
    </button>
  );

  return (
    <div className={`messages ${id ? "show-thread" : "show-list"}`}>
      <aside className="conv-list">
        <div className="conv-head">
          <h2>Messages</h2>
          {data?.staff && <button className="small" onClick={() => setAnnounce(true)}>📣 Announce</button>}
        </div>
        <ErrorMsg error={error} />
        <div className="conv-section">Channels {data?.staff && <button className="link small" onClick={() => setNewChannel(true)}>+ New</button>}</div>
        {channels.map(item)}
        <div className="conv-section">Direct messages <button className="link small" onClick={() => setNewDm(true)}>+ New</button></div>
        {dms.length ? dms.map(item) : <p className="small muted conv-empty">Message anyone in the lab privately.</p>}
      </aside>
      <section className="thread-pane">
        {current ? <Thread key={current.id} conv={current} me={me} onBack={() => nav("/messages")} onActivity={() => { reload(); onRead?.(); }} />
          : <div className="thread-empty muted">{data ? "Choose a channel or person." : "Loading…"}</div>}
      </section>
      {newDm && data && (
        <Modal title="New direct message" onClose={() => setNewDm(false)}>
          <PeoplePicker people={data.people} onPick={openDm} />
        </Modal>
      )}
      {newChannel && <NewChannel onClose={() => setNewChannel(false)} onDone={async (c) => { setNewChannel(false); await reload(); nav(`/messages/${c.id}`); }} />}
      {announce && data && <Announce people={data.people} emailConfigured={data.email_configured} onClose={() => setAnnounce(false)}
        onDone={async (cid) => { await reload(); nav(`/messages/${cid}`); }} />}
    </div>
  );
}

function PeoplePicker({ people, onPick }) {
  const [q, setQ] = useState("");
  const list = people.filter((p) => !q || `${p.full_name || ""} ${p.email}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="form">
      <input autoFocus placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="list picker">
        {list.map((p) => (
          <li key={p.id}><button className="link strong" onClick={() => onPick(p.id)}>{p.full_name || p.email}</button>
            <span className="small muted">{p.role === "owner" ? "PI" : p.role === "admin" ? "Admin" : p.position || "Student"}</span></li>
        ))}
        {!list.length && <li className="muted">No one matches.</li>}
      </ul>
    </div>
  );
}

function Thread({ conv, me, onBack, onActivity }) {
  const [msgs, setMsgs] = useState([]);
  const [meta, setMeta] = useState(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState(null);
  const [older, setOlder] = useState(true);
  const lastId = useRef(0);
  const bottom = useRef(null);
  const box = useRef(null);
  const readUpTo = useRef(0);

  const markRead = useCallback(async (upTo) => {
    if (!upTo || upTo <= readUpTo.current) return;
    readUpTo.current = upTo;
    await api.post(`/conversations/${conv.id}/read`, { last_id: upTo }).catch(() => {});
    onActivity();
  }, [conv.id, onActivity]);

  const fetchNew = useCallback(async (first = false) => {
    try {
      const r = await api.get(`/conversations/${conv.id}/messages?after=${lastId.current}`);
      setMeta(r);
      if (first) setOlder(r.messages.length === 100);
      if (r.messages.length) {
        lastId.current = r.messages.at(-1).id;
        setMsgs((m) => [...m, ...r.messages.filter((x) => !m.some((y) => y.id === x.id))]);
        if (document.visibilityState === "visible") markRead(lastId.current);
      }
    } catch (e) { setError(e.message); }
  }, [conv.id, markRead]);

  useEffect(() => {
    fetchNew(true);
    const t = setInterval(() => document.visibilityState === "visible" && fetchNew(), POLL_MS);
    return () => clearInterval(t);
  }, [fetchNew]);
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) bottom.current?.scrollIntoView({ block: "end" });
  }, [msgs.length]);
  useEffect(() => { setTimeout(() => bottom.current?.scrollIntoView({ block: "end" }), 50); }, [meta === null]); // eslint-disable-line

  const loadOlder = async () => {
    const r = await api.get(`/conversations/${conv.id}/messages?before=${msgs[0]?.id || 0}`);
    setOlder(r.messages.length === 100);
    setMsgs((m) => [...r.messages, ...m]);
  };

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true); setError("");
    try { await api.post(`/conversations/${conv.id}/messages`, { body }); setText(""); await fetchNew(); onActivity(); }
    catch (e) { setError(e.message); }
    finally { setSending(false); }
  };
  const saveEdit = async () => {
    try {
      await api.put(`/messages/${editing.id}`, { body: editing.body });
      setMsgs((m) => m.map((x) => (x.id === editing.id ? { ...x, body: editing.body.trim(), edited_at: new Date().toISOString() } : x)));
      setEditing(null);
    } catch (e) { setError(e.message); }
  };
  const remove = async (m) => {
    if (!confirm("Delete this message?")) return;
    try { await api.del(`/messages/${m.id}`); setMsgs((all) => all.map((x) => (x.id === m.id ? { ...x, deleted: true, body: "" } : x))); }
    catch (e) { setError(e.message); }
  };

  const topic = conv.kind === "channel" ? conv.topic : "Private: only the two of you can see this conversation.";
  return (
    <>
      <div className="thread-head">
        <button className="ghost icon back-btn" onClick={onBack} aria-label="Back">←</button>
        <div><h2>{convName(conv)}</h2>{topic && <div className="small muted">{topic}</div>}</div>
      </div>
      <div className="thread" ref={box}>
        {older && msgs.length > 0 && <div className="center"><button className="link small" onClick={loadOlder}>Load earlier messages</button></div>}
        {meta && !msgs.length && <p className="muted center">No messages yet. Say hello 👋</p>}
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
          const grouped = !newDay && prev.author_id === m.author_id && new Date(m.created_at) - new Date(prev.created_at) < 5 * 60000 && !m.is_announcement;
          const mine = m.author_id === me.id;
          return (
            <Fragment key={m.id}>
              {newDay && <div className="day-sep"><span>{fmtDate(m.created_at)}</span></div>}
              <div tabIndex={-1} className={`msg ${grouped ? "grouped" : ""} ${m.is_announcement ? "announcement" : ""}`}>
                {!grouped && <div className="msg-meta"><strong>{who({ full_name: m.author_name, email: m.author_email })}</strong> <span className="small muted">{time(m.created_at)}</span>
                  {m.is_announcement && <span className="badge st-warn">Announcement{m.emailed_count ? ` · emailed to ${m.emailed_count}` : ""}</span>}</div>}
                {m.deleted ? <div className="msg-text muted"><em>Message deleted</em></div>
                  : editing?.id === m.id ? (
                    <div className="form">
                      <textarea rows={3} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
                      <div className="row"><button className="small" onClick={saveEdit}>Save</button><button className="ghost small" onClick={() => setEditing(null)}>Cancel</button></div>
                    </div>
                  ) : <MessageText text={m.body} />}
                {m.edited_at && !m.deleted && <span className="small muted"> (edited)</span>}
                {!m.deleted && editing?.id !== m.id && (mine || (conv.kind === "channel" && meta?.staff)) && (
                  <span className="msg-actions">
                    {mine && <button className="link small" onClick={() => setEditing({ id: m.id, body: m.body })}>Edit</button>}
                    <button className="link small danger" onClick={() => remove(m)}>Delete</button>
                  </span>
                )}
              </div>
            </Fragment>
          );
        })}
        <div ref={bottom} />
      </div>
      <ErrorMsg error={error} />
      {meta && (meta.can_post ? (
        <div className="composer">
          <textarea rows={2} value={text} placeholder={`Message ${convName(conv)}`} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <button onClick={send} disabled={!text.trim() || sending}>Send</button>
        </div>
      ) : <p className="small muted composer-note">Only the PI and lab admins post here.</p>)}
    </>
  );
}

function NewChannel({ onClose, onDone }) {
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [staffOnly, setStaffOnly] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    try { onDone(await api.post("/conversations", { name, topic, staff_only_posting: staffOnly })); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title="New channel" onClose={onClose}>
      <div className="form">
        <p className="small muted">Channels are open to everyone in the lab. Use them for projects, instruments or journal club.</p>
        <label>Name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. hplc, journal-club, project-biochar" /></label>
        <label>Topic (optional)<input value={topic} onChange={(e) => setTopic(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={staffOnly} onChange={(e) => setStaffOnly(e.target.checked)} /> Only the PI and admins can post</label>
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={save} disabled={!name.trim()}>Create</button></div>
      </div>
    </Modal>
  );
}

function Announce({ people, emailConfigured, onClose, onDone }) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [email, setEmail] = useState(true);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const mailto = useMemo(() => {
    if (!result) return "";
    const p = new URLSearchParams({ bcc: result.recipients.join(","), subject, body });
    return `mailto:?${p.toString().replace(/\+/g, "%20")}`;
  }, [result, subject, body]);

  const send = async () => {
    setSending(true); setError("");
    try { setResult(await api.post("/announcements", { subject, body, email })); }
    catch (e) { setError(e.message); }
    finally { setSending(false); }
  };
  if (result) {
    const needMail = email && !result.emailed && result.recipients.length;
    return (
      <Modal title="Announcement posted" onClose={() => onDone(result.conversation_id)}>
        <div className="form">
          <p className="ok">Posted in #announcements for {result.recipients.length} lab member{result.recipients.length === 1 ? "" : "s"}.
            {result.emailed ? ` Emailed to ${result.emailed}.` : ""}</p>
          {result.email_error && <p className="error">Email couldn't be sent: {result.email_error}</p>}
          {needMail ? (
            <>
              <p className="small">To email it as well, open it in your own email app. Everyone is added as BCC, so the message comes from your address.</p>
              <div className="row">
                <a className="btn" href={mailto}>Open in my email app</a>
                <button className="ghost" onClick={() => navigator.clipboard?.writeText(result.recipients.join(", "))}>Copy all addresses</button>
              </div>
            </>
          ) : null}
          <div className="row end"><button onClick={() => onDone(result.conversation_id)}>Done</button></div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Send an announcement" onClose={onClose}>
      <div className="form">
        <p className="small muted">Goes to #announcements for all {people.length} lab member{people.length === 1 ? "" : "s"}, and by email.</p>
        <label>Subject<input autoFocus value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Group meeting moved to Thursday" /></label>
        <label>Message<textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Also email everyone
          {!emailConfigured && <span className="small muted">&nbsp;(opens your own email app with everyone in BCC)</span>}</label>
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button>
          <button onClick={send} disabled={!subject.trim() || !body.trim() || sending}>{sending ? "Sending…" : "Send announcement"}</button></div>
      </div>
    </Modal>
  );
}

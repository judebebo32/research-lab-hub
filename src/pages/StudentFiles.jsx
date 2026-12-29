import { useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMe } from "../App.jsx";
import { api, fmtDate, fmtDateTime, who } from "../api.js";
import { useApi, Loading, ErrorMsg, PageHead, Empty, Modal } from "../ui.jsx";
import { uploadStudentFile, fmtBytes } from "../media.jsx";
import { StudentTabs } from "./Notebook.jsx";

const staffOf = (me) => me.role === "owner" || me.role === "admin";
const ICONS = [[/^image\//, "🖼"], [/^video\//, "🎞"], [/pdf$/, "📕"], [/(sheet|excel|csv)/, "📊"], [/(word|document)/, "📝"], [/(zip|compressed|tar)/, "🗜"]];
const iconFor = (t) => (ICONS.find(([re]) => re.test(t || "")) || [null, "📄"])[1];

export default function StudentFiles() {
  const { me } = useMe();
  const { member } = useParams();
  if (!staffOf(me) || member) return <Folder memberId={member || me.id} />;
  return <FolderList />;
}

function FolderList() {
  const nav = useNavigate();
  const { data, error, loading } = useApi("/folders");
  const [q, setQ] = useState("");
  const rows = (data || []).filter((f) => !q || `${f.full_name || ""} ${f.email} ${f.position || ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <PageHead title="Student folders" sub="Each lab member has a private folder for results, raw data and notes. Only they, you and your lab admins can open it." />
      <div className="toolbar"><input placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <ErrorMsg error={error} />
      {loading && !data ? <Loading /> : rows.length === 0 ? <Empty>No students in this lab yet. Invite them from Members.</Empty> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Person</th><th>Files</th><th>Size</th><th>Last upload</th></tr></thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id} className={`clickable ${f.active ? "" : "inactive"}`} onClick={() => nav(`/files/${f.id}`)}>
                  <td><span className="strong">📁 {f.full_name || f.email}</span><div className="small muted">{[f.role === "admin" ? "Admin" : f.position || "Student", f.email].join(" · ")}{f.active ? "" : " · inactive"}</div></td>
                  <td>{f.files}</td>
                  <td className="nowrap">{fmtBytes(f.bytes)}</td>
                  <td className="nowrap">{f.last_upload ? fmtDate(f.last_upload) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Folder({ memberId }) {
  const { me } = useMe();
  const staff = staffOf(me);
  const mine = memberId === me.id;
  const { data, error, loading, reload } = useApi(`/folders/${encodeURIComponent(memberId)}`);
  const [q, setQ] = useState("");
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState(null);
  const [actionError, setActionError] = useState("");

  const files = useMemo(() => (data?.files || []).filter((f) =>
    !q || `${f.filename} ${f.subfolder || ""} ${f.notes || ""}`.toLowerCase().includes(q.toLowerCase())), [data, q]);
  const groups = useMemo(() => {
    const g = new Map();
    for (const f of files) { const k = f.subfolder || ""; if (!g.has(k)) g.set(k, []); g.get(k).push(f); }
    return [...g.entries()];
  }, [files]);
  const subfolders = useMemo(() => [...new Set((data?.files || []).map((f) => f.subfolder).filter(Boolean))].sort(), [data]);

  const canDelete = (f) => staff || (f.uploaded_by === me.id && Date.now() - new Date(f.created_at).getTime() < 24 * 3600 * 1000);
  const remove = async (f) => {
    if (!confirm(`Delete "${f.filename}"? This can't be undone.`)) return;
    try { setActionError(""); await api.del(`/student-files/${f.id}`); reload(); } catch (e) { setActionError(e.message); }
  };
  const owner = data?.owner;
  const title = mine ? "My lab files" : `${owner ? owner.full_name || owner.email : "Student"}'s folder`;

  return (
    <>
      {staff && <p className="small"><Link to="/files">← All student folders</Link></p>}
      <PageHead title={title}
        sub={mine && !staff ? "Your private folder for lab results, raw data and notes. Only you, the PI and lab admins can see it."
          : "Private to this student, the PI and lab admins."}>
        <button onClick={() => setUploading(true)}>+ Upload files</button>
      </PageHead>
      <StudentTabs memberId={memberId} mine={mine} active="files" />
      <div className="toolbar"><input placeholder="Search files, folders and notes…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <ErrorMsg error={error || actionError} />
      {loading && !data ? <Loading /> : files.length === 0 ? (
        <Empty>{data?.files?.length ? "No files match." : "No files yet. Upload results, spreadsheets, instrument exports, photos or notes."}</Empty>
      ) : groups.map(([name, list]) => (
        <div key={name} className="file-group">
          <h3>{name ? `📁 ${name}` : "Files"}</h3>
          <div className="table-wrap">
            <table>
              <tbody>
                {list.map((f) => (
                  <tr key={f.id}>
                    <td>
                      <a href={`/api/student-files/${f.id}`} target="_blank" rel="noreferrer" className="strong">{iconFor(f.content_type)} {f.filename}</a>
                      {f.notes && <div className="small pre">{f.notes}</div>}
                    </td>
                    <td className="nowrap small muted">{fmtBytes(f.size)}</td>
                    <td className="small muted">{fmtDateTime(f.created_at)}{f.uploaded_by !== memberId && <div>by {who({ full_name: f.uploaded_by_name, email: f.uploaded_by_email })}</div>}</td>
                    <td className="nowrap right">
                      <a className="btn ghost small" href={`/api/student-files/${f.id}?download=1`}>Download</a>{" "}
                      {(staff || f.uploaded_by === me.id) && <button className="ghost small" onClick={() => setEditing(f)}>Edit</button>}{" "}
                      {canDelete(f) && <button className="ghost small danger" onClick={() => remove(f)}>Delete</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {!staff && <p className="fine">You can delete a file yourself within 24 hours of uploading it. After that, ask the PI or a lab admin.</p>}
      {uploading && <UploadModal memberId={memberId} subfolders={subfolders} onClose={() => setUploading(false)} onDone={() => { setUploading(false); reload(); }} />}
      {editing && <EditModal file={editing} subfolders={subfolders} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} />}
    </>
  );
}

function UploadModal({ memberId, subfolders, onClose, onDone }) {
  const [files, setFiles] = useState([]);
  const [subfolder, setSubfolder] = useState("");
  const [notes, setNotes] = useState("");
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const add = (list) => setFiles((f) => [...f, ...Array.from(list || [])]);

  const go = async () => {
    setError("");
    try {
      for (let i = 0; i < files.length; i++) {
        setProgress({ i, name: files[i].name, p: 0 });
        await uploadStudentFile(memberId, files[i], { subfolder, notes }, (p) => setProgress({ i, name: files[i].name, p }));
      }
      onDone();
    } catch (e) { setError(e.message); setProgress(null); }
  };
  return (
    <Modal title="Upload files" onClose={progress ? () => {} : onClose}>
      <div className="form">
        <div className={`dropzone ${over ? "over" : ""}`} onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
          <strong>Drop files here</strong> or tap to choose
          <div className="small muted">Any file type, up to 300 MB each. Files are kept exactly as uploaded.</div>
          <input ref={input} type="file" multiple hidden onChange={(e) => add(e.target.files)} />
        </div>
        {files.length > 0 && (
          <ul className="list">{files.map((f, i) => (
            <li key={i}>{f.name}<span className="small muted">{fmtBytes(f.size)}</span>
              {!progress && <button className="ghost icon small" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Remove">✕</button>}</li>
          ))}</ul>
        )}
        <label>Folder (optional)
          <input list="subfolders" value={subfolder} onChange={(e) => setSubfolder(e.target.value)} placeholder="e.g. HPLC runs, Week 3, Thesis figures" />
          <datalist id="subfolders">{subfolders.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        <label>Notes / details (optional)
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Sample IDs, conditions, what this result shows…" />
        </label>
        <ErrorMsg error={error} />
        {progress && <p className="muted small">Uploading {progress.i + 1} of {files.length}: {progress.name} ({Math.round(progress.p * 100)}%)</p>}
        <div className="row end">
          <button className="ghost" onClick={onClose} disabled={!!progress}>Cancel</button>
          <button onClick={go} disabled={!files.length || !!progress}>{progress ? "Uploading…" : `Upload ${files.length || ""} file${files.length === 1 ? "" : "s"}`}</button>
        </div>
      </div>
    </Modal>
  );
}

function EditModal({ file, subfolders, onClose, onDone }) {
  const [subfolder, setSubfolder] = useState(file.subfolder || "");
  const [notes, setNotes] = useState(file.notes || "");
  const [error, setError] = useState("");
  const save = async () => {
    try { await api.put(`/student-files/${file.id}`, { subfolder, notes }); onDone(); } catch (e) { setError(e.message); }
  };
  return (
    <Modal title={file.filename} onClose={onClose}>
      <div className="form">
        <label>Folder
          <input list="subfolders-edit" value={subfolder} onChange={(e) => setSubfolder(e.target.value)} />
          <datalist id="subfolders-edit">{subfolders.map((s) => <option key={s} value={s} />)}</datalist>
        </label>
        <label>Notes / details<textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        <ErrorMsg error={error} />
        <div className="row end"><button className="ghost" onClick={onClose}>Cancel</button><button onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

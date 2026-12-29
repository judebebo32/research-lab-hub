import { labHeaders } from "./config.js";

// Tiny fetch wrapper. The Netlify Identity cookie (nf_jwt) is sent automatically;
// X-Lab-Id tells the server which of the person's labs this request is for.
async function request(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...labHeaders(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    const e = new Error(data?.error || `Request failed (${res.status})`);
    e.status = res.status;
    e.code = data?.code;
    throw e;
  }
  return data;
}

export const api = {
  get: (p) => request("GET", p),
  post: (p, b = {}) => request("POST", p, b),
  put: (p, b = {}) => request("PUT", p, b),
  del: (p, b) => request("DELETE", p, b),
};

// Calendar dates (from DATE columns: "2026-03-01" or "2026-03-01T00:00:00.000Z") are shown as that day everywhere,
// not shifted a day earlier in time zones west of UTC.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}(T00:00:00(\.000)?Z)?$/;
export const fmtDate = (d) => {
  if (!d) return "—";
  const s = String(d);
  if (DATE_ONLY.test(s)) return new Date(s.slice(0, 10) + "T12:00:00Z").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  return new Date(d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};
export const yearOfDate = (d) => (DATE_ONLY.test(String(d || "")) ? Number(String(d).slice(0, 4)) : new Date(d).getFullYear());
export const fmtDateTime = (d) =>
  d ? new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
export const isoDate = (d) => (d ? String(d).slice(0, 10) : "");
// How a person is shown: their username if they chose that, else their name, else their email.
export const who = (r) => (r?.show_as === "username" && r?.username ? r.username
  : r?.full_name || r?.author_name || r?.username || r?.email || r?.author_email || "Unknown");
// Role tag for a lab member: the PI (lab owner), lab admins, and everyone else by their position.
export const roleLabel = (role, position) => (role === "owner" ? "PI" : role === "admin" ? "Admin" : position || "Student");

export function downloadCSV(filename, rows, columns) {
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map((c) => esc(c.label)).join(",");
  const lines = rows.map((r) => columns.map((c) => esc(typeof c.value === "function" ? c.value(r) : r[c.value])).join(","));
  const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export const STATUS_LABELS = {
  draft: "Draft",
  submitted: "Awaiting review",
  changes_requested: "Changes requested",
  approved: "Approved",
  archived: "Archived",
};

export const ACTION_LABELS = {
  protocol_created: "created protocol",
  protocol_submitted: "submitted for review",
  protocol_edited: "edited protocol",
  protocol_approved: "approved protocol",
  protocol_changes_requested: "requested changes on",
  protocol_commented: "commented on",
  protocol_archived: "archived protocol",
  inventory_added: "added to inventory",
  inventory_edited: "updated item",
  inventory_used: "",
  inventory_restocked: "",
  inventory_removed: "removed item",
  member_updated: "updated member",
  admin_preapproved: "pre-approved admin",
  backup_downloaded: "downloaded",
  media_uploaded: "uploaded",
  drive_connected: "",
  drive_disconnected: "",
  drive_backup_started: "",
  drive_settings: "",
  ai_import_started: "ran AI import on",
  ai_protocol_started: "drafted a protocol with AI from",
  student_file_uploaded: "uploaded lab file",
  meeting_poll_created: "created meeting",
  meeting_poll_deleted: "deleted meeting",
  meeting_invites_sent: "sent meeting invitations for",
  meeting_reminders_sent: "sent meeting reminders for",
  meeting_scheduled: "booked meeting",
  meeting_cancelled: "cancelled meeting",
  google_mail_connected: "connected",
  google_mail_disconnected: "disconnected",
  ai_log_started: "sorted a daily log",
  student_file_deleted: "deleted lab file",
  channel_created: "created channel",
  announcement_sent: "sent announcement",
  notebook_entry_created: "started notebook entry",
  notebook_entry_signed: "signed notebook entry",
  notebook_entry_witnessed: "witnessed notebook entry",
  notebook_addendum: "added an addendum to",
  notebook_comment: "commented on notebook entry",
};

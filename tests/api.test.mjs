// End-to-end API tests against a real local Postgres, with Netlify Identity, Blobs,
// Google and the AI model replaced by stand-ins (see tests/stub-*.mjs).
// Run with: npm test
import { NetlifyDB } from "@netlify/database-dev";
import path from "node:path";
const ROOT = path.resolve(process.argv[2] || ".");
const db = new NetlifyDB();
const cs = await db.start();
await db.applyMigrations(ROOT + "/netlify/database/migrations");
process.env.NETLIFY_DB_URL = cs;
globalThis.Netlify = { env: { get: (k) => (k === "ADMIN_EMAILS" ? "pi@uni.edu" : process.env[k]) } };
const { default: handler } = await import(ROOT + "/netlify/functions/api.mjs");
const PI = { id: "u-pi", email: "PI@uni.edu", name: "Jude Okolie" };
const ST = { id: "u-st", email: "amy@uni.edu", name: "Amy Student" };
const ST2 = { id: "u-st2", email: "bob@uni.edu" };
let LAB = null; // X-Lab-Id sent with requests (null = server picks the user's first lab)
async function raw(user, method, path, body, headers = {}) {
  globalThis.__USER = user;
  return handler(new Request("https://x.test/api" + path, { method, body, headers: { ...(LAB ? { "x-lab-id": String(LAB) } : {}), ...headers } }));
}
async function call(user, method, path, body, lab = LAB) {
  globalThis.__USER = user;
  const r = await handler(new Request("https://x.test/api" + path, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { "content-type": "application/json", ...(lab ? { "x-lab-id": String(lab) } : {}) } }));
  const j = await r.json();
  return { s: r.status, j };
}
const ok = (c, m) => { if (!c) { console.log("FAIL", m); process.exitCode = 1; } else console.log("ok  ", m); };
let r;
r = await call(null, "GET", "/me"); ok(r.s === 401, "anon -> 401");
r = await call(PI, "GET", "/me"); ok(r.j.is_platform_admin === true && r.j.labs.length === 0, "platform admin starts with no lab");
r = await call(PI, "GET", "/dashboard"); ok(r.s === 409 && r.j.code === "no_lab", "no lab yet -> 409");
r = await call(PI, "POST", "/labs/requests", { name: "Okolie Lab", slug: "Okolie Lab!", institution: "Uni", agree: true }); ok(r.s === 201 && r.j.slug === "okolie-lab" && r.j.status === "pending", "lab requested (slug cleaned)");
const LAB1 = r.j.id;
r = await call(PI, "POST", `/platform/labs/${LAB1}/approve`, {}); ok(r.j.status === "active" && r.j.storage_limit_mb === 2048, "platform admin approves lab w/ default limits");
r = await call(PI, "GET", "/me"); ok(r.j.role === "owner" && r.j.can.includes("tenure") && r.j.lab_id === LAB1, "PI is owner w/ all perms");
r = await call(PI, "POST", "/access-grants", { email: "amy@uni.edu" }); ok(r.s === 201 && r.j.link.includes("/join?lab=okolie-lab"), "invite student returns join link");
await call(PI, "POST", "/access-grants", { email: "bob@uni.edu" });
r = await call(ST, "GET", "/me"); ok(r.j.role === "student" && r.j.lab_id === LAB1, "student joins on first sign-in");
await call(ST2, "GET", "/me");
r = await call(ST, "POST", "/protocols", { title: "Western blot", steps: "1. Lyse\n2. Run gel", project: "P53" }); ok(r.s === 201, "create protocol"); const pid = r.j.id;
r = await call(ST2, "GET", "/protocols/" + pid); ok(r.s === 403, "other student can't view draft");
r = await call(ST, "PUT", "/protocols/" + pid, { steps: "1. Lyse\n2. Run gel\n3. Transfer", submit: true }); ok(r.j.version === 2 && r.j.status === "submitted", "edit+submit -> v2 submitted");
r = await call(ST, "POST", `/protocols/${pid}/review`, { decision: "approved" }); ok(r.s === 403, "student can't approve");
r = await call(PI, "GET", "/protocols?scope=all&status=submitted"); ok(r.j.length === 1, "review queue has 1");
r = await call(PI, "POST", `/protocols/${pid}/review`, { decision: "changes_requested", comment: "Add antibody dilution" }); ok(r.s === 200, "request changes");
r = await call(ST, "GET", "/dashboard"); ok(r.j.needsAttention.length === 1, "student sees needs-changes");
r = await call(ST, "POST", `/protocols/${pid}/submit`); ok(r.s === 200, "resubmit");
r = await call(PI, "POST", `/protocols/${pid}/review`, { decision: "approved", comment: "Great" }); ok(r.s === 200, "approve");
r = await call(ST2, "GET", "/protocols/" + pid); ok(r.s === 200 && r.j.comments.length === 2 && r.j.versions.length === 2, "approved visible in library w/ comments+versions");
r = await call(ST2, "GET", "/protocols?scope=library"); ok(r.j.length === 1, "library list");
r = await call(ST, "PUT", "/protocols/" + pid, { notes: "tip" }); ok(r.j.status === "submitted" && r.j.version === 3, "editing approved -> back to review");
r = await call(ST, "GET", `/protocols/${pid}/versions/1`); ok(r.j.snapshot.title === "Western blot", "version snapshot");
r = await call(ST2, "POST", `/protocols/${pid}/duplicate`); ok(r.s === 403, "can't duplicate non-approved others'");
r = await call(ST, "POST", "/inventory", { name: "Ethanol 70%", category: "Chemicals & reagents", quantity: 5, unit: "L", min_quantity: 2, expiry_date: "2026-12-01" }); ok(r.s === 201, "add item"); const iid = r.j.id;
r = await call(ST2, "POST", `/inventory/${iid}/adjust`, { change: -3.5, reason: "cleaning" }); ok(Number(r.j.quantity) === 1.5, "use 3.5");
r = await call(PI, "GET", "/dashboard"); ok(r.j.lowStock.length === 1 && r.j.expiring.length === 1 && r.j.lab.members === 3, "admin dashboard alerts");
r = await call(ST, "PUT", `/inventory/${iid}`, { location: "Flammables cabinet" }); ok(r.j.location === "Flammables cabinet" && Number(r.j.min_quantity) === 2, "edit item keeps fields");
r = await call(ST, "DELETE", `/inventory/${iid}`); ok(r.s === 403, "student can't delete item");
r = await call(PI, "GET", `/inventory/${iid}/transactions`); ok(r.j.length === 1, "transactions");
r = await call(ST, "GET", "/inventory?q=ethanol"); ok(r.j.length === 1, "search inventory");
r = await call(ST, "GET", "/activity"); ok(r.j.every((a) => a.member_id === "u-st"), "student sees only own activity");
r = await call(PI, "GET", "/activity?member=u-st2"); ok(r.j.length >= 1 && r.j.every((a) => a.member_id === "u-st2"), "admin filters by member");
r = await call(ST, "GET", "/members"); ok(r.s === 403, "student can't list members");
r = await call(PI, "GET", "/members"); ok(r.j.length === 3 && r.j.find((m) => m.id === "u-st").approved_count === 0, "members list w/ stats");
r = await call(PI, "PUT", "/members/u-pi", { role: "student" }); ok(r.s === 200 && r.j.role === "owner", "PI demote ignored");
r = await call(PI, "PUT", "/members/u-st2", { active: false, position: "MS student" }); ok(r.j.active === false, "deactivate");
r = await call(ST2, "GET", "/dashboard"); ok(r.s === 409, "removed member has no lab access");
r = await call(ST, "GET", "/pi-activities"); ok(r.s === 403, "student can't see tenure");
r = await call(PI, "POST", "/pi-activities", { category: "grant", title: "NSF CAREER", amount: 550000, status: "Funded", start_date: "2026-07-01", role: "PI" }); ok(r.s === 201, "log grant");
r = await call(PI, "POST", "/pi-activities", { category: "publication", title: "Paper in JACS", start_date: "2025-03-01" }); ok(r.s === 201, "log pub");
r = await call(PI, "POST", "/pi-activities", { category: "nope", title: "x" }); ok(r.s === 400, "bad category rejected");
r = await call(PI, "GET", "/pi-activities?year=2026"); ok(r.j.length === 1, "filter by year");
r = await call(PI, "GET", "/pi-activities/summary"); ok(r.j.byYear.length === 2, "summary");
r = await call(PI, "GET", "/nope"); ok(r.s === 404, "404 route");
// --- admin permissions ---
const CO = { id: "u-co", email: "co@uni.edu", name: "Dr. Co" };
r = await call(ST, "POST", "/access-grants", { email: "co@uni.edu", permissions: ["review_protocols"] }); ok(r.s === 403, "student can't add admins");
r = await call(PI, "POST", "/access-grants", { email: "CO@uni.edu", role: "admin", permissions: ["review_protocols", "bogus"] }); ok(r.s === 201 && r.j.grant.permissions.length === 1, "owner pre-approves admin (bad perm dropped)");
r = await call(CO, "GET", "/me"); ok(r.j.role === "admin" && r.j.can.join() === "review_protocols", "grant applied at first sign-in");
r = await call(PI, "GET", "/access-grants"); ok(r.j.grants.length === 0, "grant consumed");
r = await call(ST, "POST", "/protocols", { title: "PCR", submit: true }); const p2 = r.j.id;
r = await call(ST2, "GET", "/protocols/" + p2); ok(r.s === 403 || r.s === 409, "submitted protocol hidden from other students until approved");
r = await call(CO, "GET", "/protocols/" + p2); ok(r.s === 200 && r.j.can_review === true, "reviewer admin sees it");
r = await call(CO, "POST", `/protocols/${p2}/review`, { decision: "approved" }); ok(r.s === 200, "reviewer admin approves");
r = await call(CO, "PUT", "/protocols/" + p2, { notes: "x" }); ok(r.s === 403, "reviewer without edit perm can't edit");
r = await call(CO, "GET", "/pi-activities"); ok(r.s === 403, "co-admin can't see tenure");
r = await call(CO, "DELETE", `/inventory/${iid}`); ok(r.s === 403, "co-admin can't delete inventory");
r = await call(CO, "GET", "/activity"); ok(r.j.every((a) => a.member_id === "u-co"), "co-admin sees only own activity");
r = await call(CO, "GET", "/members"); ok(r.s === 403, "co-admin can't list members");
r = await call(PI, "PUT", "/members/u-co", { permissions: ["review_protocols", "manage_members", "tenure"] }); ok(r.j.permissions.length === 3, "owner changes admin perms");
r = await call(CO, "PUT", "/members/u-pi", { position: "x" }); ok(r.s === 403, "admin can't edit owner");
r = await call(CO, "PUT", "/members/u-st", { role: "admin", position: "PhD student" }); ok(r.s === 200 && r.j.role === "student" && r.j.position === "PhD student", "manage_members edits student but can't promote");
r = await call(CO, "GET", "/pi-activities"); ok(r.s === 200 && r.j.length === 0, "co-admin's own tenure is separate from PI's");
r = await call(CO, "GET", "/backup"); ok(r.s === 403, "only owner can back up");
r = await call(PI, "GET", "/backup"); ok(r.s === 200 && r.j.tables.protocols.length >= 2 && r.j.tables.members.length === 4, "owner backup has all tables");
r = await call(PI, "POST", "/access-grants", { email: "amy@uni.edu", role: "admin", permissions: ["view_activity"] }); ok(r.j.applied === true, "existing member promoted immediately");
r = await call(ST, "GET", "/me"); ok(r.j.role === "admin" && r.j.can.join() === "view_activity", "promotion visible to member");
r = await call(PI, "PUT", "/members/u-pi", { role: "student" }); ok(r.s === 200 && r.j.role === "owner", "owner can't demote self");
// --- media ---
const SIZE = 7 * 1024 * 1024 + 123;
const vid = new Uint8Array(SIZE); for (let i = 0; i < SIZE; i++) vid[i] = i % 251;
r = await call(ST, "POST", "/media", { filename: "../evil.txt", content_type: "text/plain", size: 10 }); ok(r.s === 400, "non-media rejected");
r = await call(ST, "POST", "/media", { filename: "big.jpg", content_type: "image/jpeg", size: 4 * 1024 * 1024 }); ok(r.s === 400, "oversized photo rejected");
r = await call(ST, "POST", "/media", { filename: "western.mp4", content_type: "video/mp4", size: SIZE }); ok(r.s === 201 && r.j.chunks === 3, "video upload created (3 parts)"); const mv = r.j;
let rr = await raw(ST2, "PUT", `/media/${mv.id}/chunks/0`, vid.slice(0, mv.chunk_size), { "content-type": "application/octet-stream" }); ok(rr.status === 403 || rr.status === 409, "others can't upload into your file");
for (let n = 0; n < 2; n++) { rr = await raw(ST, "PUT", `/media/${mv.id}/chunks/${n}`, vid.slice(n * mv.chunk_size, (n + 1) * mv.chunk_size), { "content-type": "application/octet-stream" }); }
r = await call(ST, "POST", `/media/${mv.id}/complete`); ok(r.s === 400, "incomplete upload can't finish");
rr = await raw(ST, "PUT", `/media/${mv.id}/chunks/2`, vid.slice(2 * mv.chunk_size), { "content-type": "application/octet-stream" }); ok(rr.status === 200, "last part uploaded");
r = await call(ST, "POST", `/media/${mv.id}/complete`); ok(r.j.token === `[[video:${mv.id}]]`, "complete returns token");
rr = await raw(ST, "GET", `/media/${mv.id}`, undefined, { range: "bytes=0-" }); let b = new Uint8Array(await rr.arrayBuffer());
ok(rr.status === 206 && b.length === mv.chunk_size && rr.headers.get("content-range") === `bytes 0-${mv.chunk_size - 1}/${SIZE}`, "range from start returns first part");
rr = await raw(ST, "GET", `/media/${mv.id}`, undefined, { range: `bytes=${SIZE - 100}-` }); b = new Uint8Array(await rr.arrayBuffer());
ok(rr.status === 206 && b.length === 100 && b[0] === (SIZE - 100) % 251, "range near end returns right bytes");
rr = await raw(ST, "GET", `/media/${mv.id}`, undefined, { range: `bytes=${mv.chunk_size - 5}-${mv.chunk_size + 5}` }); b = new Uint8Array(await rr.arrayBuffer());
ok(b.length === 5 && b[4] === (mv.chunk_size - 1) % 251, "range across parts trimmed to one part");
rr = await raw(ST2, "GET", `/media/${mv.id}`); ok(rr.status === 403, "other student can't see unlinked video");
r = await call(ST, "POST", "/protocols", { title: "Gel demo", steps: `1. Load gel\n[[video:${mv.id}]]\n2. Run`, submit: true }); const pv = r.j.id;
rr = await raw(ST2, "GET", `/media/${mv.id}`); ok(rr.status === 403, "still hidden while protocol awaits review");
rr = await raw(CO, "GET", `/media/${mv.id}`); ok(rr.status === 206 || rr.status === 200, "reviewer can watch it");
await call(PI, "POST", `/protocols/${pv}/review`, { decision: "approved" });
const ST3 = { id: "u-st3", email: "cy@uni.edu" }; await call(PI, "POST", "/access-grants", { email: "cy@uni.edu" }); await call(ST3, "GET", "/me");
rr = await raw(ST3, "GET", `/media/${mv.id}`, undefined, { range: "bytes=0-99" }); ok(rr.status === 206, "visible to lab once approved");
r = await call(ST, "POST", "/media", { filename: "gel.jpg", content_type: "image/jpeg", size: 1000 }); const mi = r.j;
await raw(ST, "PUT", `/media/${mi.id}/chunks/0`, new Uint8Array(1000), { "content-type": "application/octet-stream" });
await call(ST, "POST", `/media/${mi.id}/complete`);
rr = await raw(ST, "GET", `/media/${mi.id}`); ok(rr.status === 200 && rr.headers.get("content-type") === "image/jpeg" && (await rr.arrayBuffer()).byteLength === 1000, "photo served whole");
r = await call(PI, "GET", "/backup"); ok(r.j.tables.media.length === 2, "backup lists media");
// --- Google Drive backup (simulated Google) ---
const gcalls = [];
const realFetch = globalThis.fetch;
let mediaUploaded = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("https://oauth2.googleapis.com/token")) { gcalls.push("token"); const b = String(init.body); return Response.json(b.includes("authorization_code") ? { access_token: "at", refresh_token: "rt" } : { access_token: "at" }); }
  if (u.includes("/drive/v3/about")) return Response.json({ user: { emailAddress: "owner@example.com" } });
  if (u.includes("/drive/v3/files?fields")) { gcalls.push("folder"); return Response.json({ id: "fold" + gcalls.length }); }
  if (u.includes("/drive/v3/files/")) return Response.json({ id: "x", trashed: false });
  if (u.includes("uploadType=multipart")) { gcalls.push("json"); return Response.json({ id: "j1", webViewLink: "https://drive.google.com/file/d/j1" }); }
  if (u.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.example/session" } });
  if (u.startsWith("https://upload.example/session")) { const r = init.headers["Content-Range"]; const [, , end, total] = r.match(/bytes (\d+)-(\d+)\/(\d+)/); if (Number(end) + 1 < Number(total)) return new Response(null, { status: 308 }); mediaUploaded++; return Response.json({ id: "m" + mediaUploaded }); }
  if (u.includes("/.netlify/functions/drive-backup")) { gcalls.push("trigger"); return new Response(null, { status: 202 }); }
  return realFetch(url, init);
};
r = await call(CO, "GET", "/drive"); ok(r.s === 403, "only owner sees Drive settings");
r = await call(PI, "GET", "/drive"); ok(r.j.connected === false && r.j.redirect_uri.endsWith("/api/drive/callback"), "drive status (not connected)");
r = await call(PI, "PUT", "/drive/credentials", { client_id: "bad", client_secret: "x" }); ok(r.s === 400, "bad client id rejected");
r = await call(PI, "PUT", "/drive/credentials", { client_id: "123-abc.apps.googleusercontent.com", client_secret: "GOCSPX-secretsecret" }); ok(r.s === 200, "credentials saved");
r = await call(PI, "GET", "/drive"); ok(r.j.has_credentials && !("client_secret" in r.j), "secret never sent back to browser");
r = await call(PI, "POST", "/drive/run"); ok(r.s === 400, "can't run before connecting");
r = await call(PI, "POST", "/drive/connect"); const au = new URL(r.j.url); ok(au.host === "accounts.google.com" && au.searchParams.get("scope").endsWith("drive.file") && au.searchParams.get("access_type") === "offline", "connect URL asks only for app-created files, offline");
const state = au.searchParams.get("state");
let cr = await raw(PI, "GET", `/drive/callback?code=abc&state=WRONG`); ok(cr.status === 302 && cr.headers.get("location").includes("drive_error=expired"), "bad state rejected");
cr = await raw(PI, "GET", `/drive/callback?code=abc&state=${state}`); ok(cr.status === 302 && cr.headers.get("location").includes("drive=connected"), "callback connects");
r = await call(PI, "GET", "/drive"); ok(r.j.connected && r.j.email === "owner@example.com" && r.j.folder_link.includes("drive.google.com"), "connected status shows account + folder");
ok(gcalls.includes("trigger"), "first backup triggered after connecting");
const { runDriveBackup } = await import(ROOT + "/lib/backup.mjs");
const status = await runDriveBackup(LAB1); ok(status.startsWith("OK") && status.includes("copied 2 new"), "backup run uploads data file + 2 media files: " + status);
const again = await runDriveBackup(LAB1); ok(again.includes("copied 0 new"), "second run copies only new media");
r = await call(PI, "GET", "/drive"); ok(r.j.last_ok === true && r.j.media_pending === 0, "status shows last backup OK");
r = await call(PI, "POST", "/drive/disconnect"); r = await call(PI, "GET", "/drive"); ok(!r.j.connected && r.j.has_credentials, "disconnect keeps credentials, drops access");
// --- AI import ---
let triggered = null;
globalThis.fetch = async (url, init = {}) => { if (String(url).includes("/.netlify/functions/tenure-ai")) { triggered = JSON.parse(init.body).jobId; return new Response(null, { status: 202 }); } return realFetch(url, init); };
r = await call(ST3, "POST", "/tenure-ai/jobs", { text: "x" }); ok(r.s === 403, "students can't use AI import");
r = await call(PI, "POST", "/tenure-ai/jobs", { text: "" }); ok(r.s === 400, "empty input rejected");
r = await call(PI, "POST", "/tenure-ai/jobs", { name: "cv.pdf", text: "Okolie CV ...", pdf_base64: "JVBERi0x" }); ok(r.s === 202 && triggered === r.j.id, "job created and background started"); const jid = r.j.id;
const { runTenureJob } = await import(ROOT + "/lib/tenureAi.mjs");
await runTenureJob(jid);
ok(globalThis.__AI_REQ.messages[0].content.some((c) => c.type === "document") && globalThis.__AI_REQ.model === "claude-sonnet-5-5", "PDF sent to Claude as a document");
r = await call(PI, "GET", `/tenure-ai/jobs/${jid}`); const items = r.j.result?.items || [];
ok(r.j.status === "done" && items.length === 3, "3 valid entries returned (bad category dropped)");
ok(items[0].duplicate === true && items[1].duplicate === false, "existing paper flagged as duplicate");
ok(items[0].start_date === "2025-01-01" && items[1].start_date === "2023-07-01", "dates normalised");
ok(items[2].link === "" && items[0].amount === null && items[1].amount === 1800000, "unsafe link removed, amounts only on grants");
r = await call(CO, "GET", `/tenure-ai/jobs/${jid}`); ok(r.s === 404, "other admins can't read your AI job");
const before = (await call(PI, "GET", "/pi-activities")).j.length;
r = await call(PI, "POST", "/pi-activities/bulk", { items: items.filter((x) => !x.duplicate).map(({ duplicate, ...x }) => x) }); ok(r.j.added === 2, "bulk add 2 selected");
const after = (await call(PI, "GET", "/pi-activities")).j; ok(after.length === before + 2 && after.some((a) => a.title.startsWith("NIH R01") && Number(a.amount) === 1800000), "entries saved to tenure record");
globalThis.fetch = realFetch;

// --- AI protocol drafting (admins only) ---
{
  let started = null;
  const rf = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { if (String(url).includes("/.netlify/functions/tenure-ai")) { started = JSON.parse(init.body).jobId; return new Response(null, { status: 202 }); } return rf(url, init); };
  r = await call(ST3, "POST", "/protocol-ai/jobs", { text: "lyse cells" }, LAB1); ok(r.s === 403, "students can't use AI protocol drafting");
  r = await call(PI, "POST", "/protocol-ai/jobs", { text: "" }, LAB1); ok(r.s === 400, "empty input rejected");
  r = await call(PI, "POST", "/protocol-ai/jobs", { files: [{ kind: "image", media_type: "image/svg+xml", data: "x" }] }, LAB1); ok(r.s === 400, "unsupported file type ignored");
  r = await call(PI, "POST", "/protocol-ai/jobs", { text: "lyse RIPA 30 min, spin 14k", instructions: "for new students",
    files: [{ kind: "image", name: "page1.jpg", media_type: "image/jpeg", data: "aGVsbG8=" }, { kind: "pdf", name: "old.pdf", data: "JVBERi0x" }] }, LAB1);
  ok(r.s === 202 && started === r.j.id, "owner starts AI protocol job"); const aj = r.j.id;
  const { runProtocolJob } = await import(ROOT + "/lib/protocolAi.mjs");
  await runProtocolJob(aj);
  const c = globalThis.__AI_REQ.messages[0].content;
  ok(c.some((x) => x.type === "image") && c.some((x) => x.type === "document") && c.some((x) => x.type === "text" && x.text.includes("for new students")), "photos, PDF, notes and instructions all sent to Claude");
  r = await call(PI, "GET", `/protocol-ai/jobs/${aj}`, undefined, LAB1); const dr = r.j.result?.draft;
  ok(r.j.status === "done" && dr.title === "Western blot for p53" && r.j.result.missing.length === 2, "draft + missing-info list returned");
  ok(!/<script|onerror|onclick|<img/i.test(dr.steps + dr.equipment), "unsafe HTML stripped from draft");
  r = await call(CO, "GET", `/protocol-ai/jobs/${aj}`, undefined, LAB1); ok(r.s === 404 || r.s === 403, "others can't read your AI draft");
  r = await call(PI, "GET", `/tenure-ai/jobs/${aj}`); ok(r.s === 404, "protocol job not visible as a tenure job");
  r = await call(PI, "GET", "/protocols?scope=all", undefined, LAB1); ok(!r.j.some((p) => p.title === "Western blot for p53"), "nothing saved automatically");
  globalThis.fetch = rf;
}

// --- full-text protocol search ---
LAB = LAB1;
r = await call(PI, "POST", "/protocols", { title: "Bradford protein assay", materials: "<p>Coomassie <strong>Brilliant Blue</strong> G-250, BSA standards</p>", steps: "<ol><li>Centrifuge lysate at 14,000 × g</li><li>Read absorbance at 595 nm</li></ol>", submit: false });
const pS1 = r.j.id; await call(PI, "POST", `/protocols/${pS1}/review`, { decision: "approved" });
r = await call(ST, "POST", "/protocols", { title: "Draft cell freezing", steps: "<p>Use DMSO 10% in FBS, cool at -1 °C/min</p>" }); const pS2 = r.j.id;
r = await call(PI, "GET", "/protocols/search?q=coomassie"); ok(r.s === 200 && r.j.some((x) => x.id === pS1), "finds word inside Materials (HTML stripped)");
ok(r.j.find((x) => x.id === pS1).snippet.includes("⟦"), "snippet highlights the match");
r = await call(PI, "GET", "/protocols/search?q=" + encodeURIComponent('"absorbance at 595"')); ok(r.j.some((x) => x.id === pS1), "exact phrase search");
r = await call(PI, "GET", "/protocols/search?q=centrif"); ok(r.j.some((x) => x.id === pS1), "partial word (prefix) search");
r = await call(PI, "GET", "/protocols/search?q=centrifuging"); ok(r.j.some((x) => x.id === pS1), "word forms match (stemming)");
r = await call(PI, "GET", "/protocols/search?q=" + encodeURIComponent("coomassie -bsa")); ok(!r.j.some((x) => x.id === pS1), "minus excludes words");
r = await call(PI, "GET", "/protocols/search?q=DMSO"); ok(r.j.some((x) => x.id === pS2), "reviewer finds student draft");
r = await call(ST2 && ST3, "GET", "/protocols/search?q=DMSO"); ok(!r.j.some((x) => x.id === pS2), "other students can't find someone's draft");
r = await call(ST3, "GET", "/protocols/search?q=coomassie"); ok(r.j.some((x) => x.id === pS1), "students find approved protocols");
r = await call(ST, "GET", "/protocols/search?q=DMSO&scope=mine"); ok(r.j.length === 1 && r.j[0].id === pS2, "scope=mine");
r = await call(PI, "GET", "/protocols/search?q=" + encodeURIComponent("amy")); ok(r.j.some((x) => x.id === pS2), "search by author name");
r = await call(PI, "GET", "/protocols/search?q=" + encodeURIComponent("50%_' OR 1=1 --")); ok(r.s === 200, "odd characters are safe");
LAB = null;

// --- multi-lab isolation ---
const P2 = { id: "u-p2", email: "prof2@other.edu", name: "Prof Two" };
r = await call(P2, "POST", "/labs/requests", { name: "Second Lab", slug: "okolie-lab", institution: "Other U", agree: true }); ok(r.s === 400, "taken short name rejected");
r = await call(P2, "POST", "/labs/requests", { name: "Second Lab", slug: "second", institution: "Other U" }); ok(r.s === 400, "must agree to terms");
r = await call(P2, "POST", "/labs/requests", { name: "Second Lab", slug: "second", institution: "Other U", agree: true }); const LAB2 = r.j.id; ok(r.s === 201, "second professor requests a lab");
r = await call(P2, "GET", "/me"); ok(r.j.labs.length === 0 && r.j.requests[0].status === "pending", "request shows as pending");
r = await call(P2, "GET", "/platform/labs"); ok(r.s === 403, "only platform admin sees all labs");
r = await call(PI, "GET", "/platform/labs"); ok(r.j.length === 2 && r.j[0].status === "pending", "platform admin sees pending first");
r = await call(PI, "POST", `/platform/labs/${LAB2}/approve`, {}); ok(r.j.status === "active", "approved");
r = await call(P2, "GET", "/me"); ok(r.j.role === "owner" && r.j.lab.slug === "second", "second professor owns their lab");
r = await call(P2, "GET", "/protocols?scope=all"); ok(r.j.length === 0, "new lab sees none of lab 1's protocols");
r = await call(P2, "GET", `/protocols/${pid}`); ok(r.s === 404, "can't open lab 1 protocol by id");
r = await call(P2, "GET", "/protocols/search?q=coomassie"); ok(r.j.length === 0, "search never crosses labs");
r = await call(P2, "GET", "/inventory", undefined, LAB1); ok(r.s === 409, "can't pick a lab you're not in");
r = await call(P2, "GET", "/pi-activities"); ok(r.j.length === 0, "tenure records are private per person");
rr = await raw(P2, "GET", `/media/${mi.id}`); ok(rr.status === 403, "can't view lab 1 photos");
r = await call(P2, "PUT", "/lab", { name: "Second Lab Hub", slug: "second-lab", department: "ChemE" }); ok(r.j.slug === "second-lab" && r.j.name === "Second Lab Hub", "owner renames lab + short name");
r = await call(ST3, "PUT", "/lab", { name: "Hacked" }); ok(r.s === 403, "students can't rename lab");
r = await call(null, "GET", "/public/labs/second-lab"); ok(r.s === 200 && r.j.name === "Second Lab Hub" && !("status" in r.j), "public lab info for join page");
// co-advised student in both labs
r = await call(P2, "POST", "/access-grants", { email: "cy@uni.edu" }); ok(r.j.applied === true, "existing user added to second lab immediately");
r = await call(ST3, "GET", "/me"); ok(r.j.labs.length === 2, "student sees two labs");
r = await call(ST3, "POST", "/protocols", { title: "Lab2 only" }, LAB2); const pLab2 = r.j.id;
r = await call(ST3, "GET", "/protocols?scope=mine", undefined, LAB1); ok(!r.j.some((x) => x.id === pLab2), "lab switch keeps data separate");
r = await call(P2, "GET", "/protocols?scope=all"); ok(r.j.some((x) => x.id === pLab2), "lab 2 owner sees it");
// limits
await call(PI, "POST", `/platform/labs/${LAB2}/limits`, { storage_limit_mb: 1, ai_monthly_limit: 0 });
r = await call(P2, "POST", "/media", { filename: "big.mp4", content_type: "video/mp4", size: 2 * 1024 * 1024 }); ok(r.s === 413, "storage limit enforced");
r = await call(P2, "POST", "/tenure-ai/jobs", { text: "cv" }); ok(r.s === 429, "AI monthly limit enforced");
r = await call(P2, "POST", "/protocol-ai/jobs", { text: "notes" }); ok(r.s === 429, "AI limit also covers protocol drafting");
r = await call(P2, "GET", "/lab"); ok(r.j.storage_limit_mb === 1 && r.j.ai_monthly_limit === 0, "lab usage/limits visible to owner");
await call(PI, "POST", `/platform/labs/${LAB2}/suspend`, { note: "test" });
r = await call(P2, "GET", "/dashboard"); ok(r.s === 409, "suspended lab is closed");
r = await call(PI, "GET", "/dashboard", undefined, LAB1); ok(r.s === 200, "other labs unaffected");
r = await call(PI, "GET", "/platform/labs"); ok(r.j.every((l) => !("protocols" in l)), "platform view has no content counts");

// --- student folders ---
{
  const L = LAB1, H = { "x-lab-id": String(LAB1) };
  r = await call(ST3, "GET", "/folders", undefined, L); ok(r.j.length === 1 && r.j[0].id === "u-st3", "student sees only their own folder");
  r = await call(PI, "GET", "/folders", undefined, L); ok(r.j.some((f) => f.id === "u-st") && r.j.some((f) => f.id === "u-st3") && !r.j.some((f) => f.id === "u-pi"), "PI sees every student's folder");
  r = await call(ST3, "GET", "/folders/u-st", undefined, L); ok(r.s === 403, "student can't open another student's folder");
  r = await call(ST, "POST", "/folders/u-st/files", { filename: "hplc.csv", content_type: "text/csv", size: 11, subfolder: "HPLC", notes: "Run 1" }, L);
  ok(r.s === 201 && r.j.chunks === 1, "student starts an upload to own folder"); const fid = r.j.id;
  let rr = await raw(ST3, "PUT", `/student-files/${fid}/chunks/0`, new TextEncoder().encode("a,b\n1,2\n3,4"), H); ok(rr.status === 403, "someone else can't write into the upload");
  rr = await raw(ST, "PUT", `/student-files/${fid}/chunks/0`, new TextEncoder().encode("a,b\n1,2\n3,4"), H); ok(rr.status === 200, "upload chunk");
  r = await call(ST, "POST", `/student-files/${fid}/complete`, {}, L); ok(r.s === 200, "upload complete");
  r = await call(ST, "GET", "/folders/u-st", undefined, L); ok(r.j.files.length === 1 && r.j.files[0].subfolder === "HPLC" && r.j.files[0].notes === "Run 1", "file listed with subfolder and notes");
  rr = await raw(ST, "GET", `/student-files/${fid}`, undefined, H); ok(rr.status === 200 && (await rr.text()) === "a,b\n1,2\n3,4" && rr.headers.get("content-disposition").startsWith("attachment"), "student downloads own file (csv as attachment)");
  rr = await raw(CO, "GET", `/student-files/${fid}`, undefined, H); ok(rr.status === 200, "lab admin can open student files");
  rr = await raw(ST3, "GET", `/student-files/${fid}`, undefined, H); ok(rr.status === 403, "other student can't download");
  rr = await raw(P2, "GET", `/student-files/${fid}`); ok(rr.status === 403, "owner of another lab can't download");
  r = await call(PI, "POST", "/folders/u-st/files", { filename: "feedback.txt", content_type: "text/plain", size: 4 }, L); ok(r.s === 201, "PI can add a file to a student's folder");
  r = await call(ST, "PUT", `/student-files/${fid}`, { notes: "Run 1, column B" }, L); ok(r.s === 200, "student edits own notes");
  r = await call(ST3, "DELETE", `/student-files/${fid}`, undefined, L); ok(r.s === 404 || r.s === 403, "other student can't delete");
  await call(PI, "POST", `/platform/labs/${LAB1}/limits`, { storage_limit_mb: 1, ai_monthly_limit: 5 });
  r = await call(ST, "POST", "/folders/u-st/files", { filename: "big.raw", content_type: "application/octet-stream", size: 2 * 1024 * 1024 }, L); ok(r.s === 413, "student files count toward lab storage");
  await call(PI, "POST", `/platform/labs/${LAB1}/limits`, { storage_limit_mb: 2048, ai_monthly_limit: 1000 });
  r = await call(ST, "DELETE", `/student-files/${fid}`, undefined, L); ok(r.s === 200, "student removes own fresh upload");
}
// --- lab notebooks ---
{
  const L = LAB1;
  r = await call(PI, "POST", "/protocols", { title: "Biochar pyrolysis", objective: "Make biochar", materials: "<p>Rice husk</p>", steps: "<ol><li>Dry</li><li>Heat to 500 °C</li></ol>", project: "Biochar", submit: true }, L);
  const nbp = r.j.id;
  await call(PI, "POST", `/protocols/${nbp}/review`, { decision: "approved" }, L);
  r = await call(ST, "POST", "/notebooks/u-st/entries", { entry_date: "2026-12-29", from_protocol: nbp }, L);
  ok(r.s === 201, "student starts an entry from an approved protocol"); const e1 = r.j.id;
  r = await call(ST, "GET", `/notebook/${e1}?tz=America/New_York`, undefined, L);
  ok(r.j.title === "Biochar pyrolysis" && r.j.protocol_id === nbp && /Heat to 500/.test(r.j.activities) && /Changes from the protocol/.test(r.j.activities) && r.j.can_edit, "entry pre-filled from the protocol and linked to it");
  r = await call(PI, "POST", "/notebooks/u-st/entries", { entry_date: "2026-12-29", title: "x" }, L); ok(r.s === 403, "PI can't write in a student's notebook");
  r = await call(ST3, "GET", `/notebook/${e1}`, undefined, L); ok(r.s === 403, "another student can't open it");
  r = await call(P2, "GET", `/notebook/${e1}`);  ok([403, 404, 409].includes(r.s), "another lab can't open it");
  r = await call(ST, "PUT", `/notebook/${e1}`, { entry_date: "29/12/2026" }, L); ok(r.s === 400, "bad date rejected");
  r = await call(ST, "PUT", `/notebook/${e1}`, { observations: "<p>Yield 31%, black powder</p>", tags: "Biochar, yield, biochar", next_steps: "Run BET" }, L); ok(r.s === 200, "student writes observations");
  r = await call(ST, "GET", "/notebooks/u-st?q=yield", undefined, L); ok(r.j.entries.length === 1 && r.j.entries[0].tags.join() === "biochar,yield", "search by text; tags tidied");
  // inventory used that day appears on the entry
  r = await call(ST, "POST", "/inventory", { name: "Nitrogen gas", category: "Chemicals & reagents", quantity: 10, unit: "L" }, L); const gas = r.j.id;
  await call(ST, "POST", `/inventory/${gas}/adjust`, { change: -2, reason: "Pyrolysis purge" }, L);
  r = await call(ST, "GET", `/notebook/${e1}?tz=UTC`, undefined, L);
  const today = new Date().toISOString().slice(0, 10);
  if (today === "2026-12-29") ok(r.j.usage.some((u) => u.name === "Nitrogen gas"), "inventory used that day listed");
  await call(ST, "PUT", `/notebook/${e1}`, { entry_date: today }, L);
  r = await call(ST, "GET", `/notebook/${e1}?tz=UTC`, undefined, L); ok(r.j.usage.some((u) => u.name === "Nitrogen gas" && Number(u.change) === -2), "inventory used on the entry's day listed");
  // sign, lock, addendum, witness
  r = await call(PI, "POST", `/notebook/${e1}/sign`, {}, L); ok(r.s === 403, "only the student signs");
  r = await call(ST, "POST", `/notebook/${e1}/sign`, {}, L); ok(r.s === 200, "student signs");
  r = await call(ST, "PUT", `/notebook/${e1}`, { title: "changed" }, L); ok(r.s === 409, "signed entry is locked");
  r = await call(ST, "DELETE", `/notebook/${e1}`, undefined, L); ok(r.s === 409, "signed entry can't be deleted");
  r = await call(ST, "POST", `/notebook/${e1}/addenda`, { body: "Correction: furnace was at 480 °C" }, L); ok(r.s === 201, "student adds an addendum");
  r = await call(ST3, "POST", `/notebook/${e1}/witness`, {}, L); ok(r.s === 403, "students can't witness");
  r = await call(PI, "POST", `/notebook/${e1}/addenda`, { body: "Good. Repeat at 600 °C." }, L); ok(r.s === 201, "PI comments");
  r = await call(PI, "POST", `/notebook/${e1}/witness`, {}, L); ok(r.s === 200, "PI witnesses");
  r = await call(ST, "GET", `/notebook/${e1}`, undefined, L);
  ok(r.j.witnessed_at && r.j.addenda.map((a) => a.kind).join() === "addendum,comment" && !r.j.can_edit, "witnessed; addendum and comment kept in order");
  // copy an earlier entry, draft delete
  r = await call(ST, "POST", "/notebooks/u-st/entries", { entry_date: today, from_entry: e1 }, L); const e2 = r.j.id;
  r = await call(ST, "GET", `/notebook/${e2}`, undefined, L); ok(r.j.status === "draft" && r.j.title === "Biochar pyrolysis" && !r.j.observations && r.j.prev_id === e1, "copy of an earlier entry starts as a fresh draft");
  r = await call(ST, "POST", `/notebook/${e2}/sign`, {}, L); ok(r.s === 200, "copied entry with activities can be signed");
  r = await call(ST, "POST", "/notebooks/u-st/entries", { entry_date: today, title: "Empty" }, L); const e3 = r.j.id;
  r = await call(ST, "POST", `/notebook/${e3}/sign`, {}, L); ok(r.s === 400, "can't sign an empty entry");
  r = await call(ST, "DELETE", `/notebook/${e3}`, undefined, L); ok(r.s === 200, "draft deleted");
  // PI and lab admins keep their own notebooks
  r = await call(PI, "POST", "/notebooks/u-pi/entries", { entry_date: today, title: "Catalyst screening idea" }, L); ok(r.s === 201, "PI starts own notebook entry"); const pe = r.j.id;
  r = await call(CO, "GET", `/notebook/${pe}`, undefined, L); ok(r.s === 403, "lab admins can't open the PI's notebook");
  r = await call(CO, "GET", "/notebooks/u-pi", undefined, L); ok(r.s === 403, "...or its list");
  r = await call(PI, "GET", "/notebooks", undefined, L); ok(r.j.some((x) => x.id === "u-pi" && x.entries === 1), "PI sees own notebook in the overview");
  r = await call(CO, "GET", "/notebooks", undefined, L); ok(!r.j.some((x) => x.id === "u-pi") && r.j.some((x) => x.id === CO.id), "admin sees own notebook, not the PI's");
  r = await call(CO, "POST", `/notebooks/${CO.id}/entries`, { entry_date: today, title: "Instrument maintenance log" }, L); ok(r.s === 201, "admin starts own entry"); const ae = r.j.id;
  await call(CO, "PUT", `/notebook/${ae}`, { activities: "<p>Replaced the GC septum</p>" }, L);
  r = await call(CO, "POST", `/notebook/${ae}/sign`, {}, L); ok(r.s === 200, "admin signs own entry");
  r = await call(CO, "POST", `/notebook/${ae}/witness`, {}, L); ok(r.s === 403, "can't witness your own entry");
  r = await call(PI, "POST", `/notebook/${ae}/witness`, {}, L); ok(r.s === 200, "PI witnesses the admin's entry");
  r = await call(ST3, "GET", `/notebook/${ae}`, undefined, L); ok(r.s === 403, "students can't open an admin's notebook");
  r = await call(PI, "GET", "/notebooks", undefined, L); const row = r.j.find((x) => x.id === "u-st");
  ok(row.entries === 2 && row.to_witness === 1, "PI's overview counts entries and ones to witness");
  r = await call(ST3, "GET", "/notebooks", undefined, L); ok(r.j.length === 1 && r.j[0].id === "u-st3", "student sees only their own notebook");
  r = await call(PI, "GET", "/notebooks/u-st", undefined, L); ok(r.j.projects.includes("Biochar"), "projects listed");
}
// --- usernames ---
{
  r = await call(PI, "PUT", "/me", { username: "a b" }); ok(r.s === 400, "bad username rejected");
  r = await call(PI, "PUT", "/me", { show_as: "username" }); ok(r.s === 400, "need a username before showing it");
  r = await call(PI, "PUT", "/me", { username: "@JOkolie", show_as: "username" }); ok(r.s === 200, "username saved");
  r = await call(PI, "GET", "/me"); ok(r.j.username === "JOkolie" && r.j.show_as === "username", "username and choice returned");
  r = await call(ST, "PUT", "/me", { username: "jokolie" }); ok(r.s === 409, "usernames are unique (any case)");
  r = await call(PI, "PUT", "/me", { full_name: "Jude Okolie" }); r = await call(PI, "GET", "/me"); ok(r.j.username === "JOkolie" && r.j.full_name === "Jude Okolie", "changing the name keeps the username");
  r = await call(PI, "PUT", "/me", { username: "" }); r = await call(PI, "GET", "/me"); ok(!r.j.username && r.j.show_as === "name", "removing the username goes back to the name");
}
// --- messages ---
{
  const L = LAB1;
  r = await call(ST, "GET", "/conversations", undefined, L);
  const gen = r.j.conversations.find((c) => c.name === "general"), ann = r.j.conversations.find((c) => c.name === "announcements");
  ok(gen && ann && r.j.people.some((p) => p.id === "u-pi"), "default #general and #announcements exist");
  r = await call(ST3, "POST", `/conversations/${gen.id}/messages`, { body: "Hi everyone" }, L); ok(r.s === 201, "student posts in #general");
  r = await call(ST3, "POST", `/conversations/${ann.id}/messages`, { body: "hey" }, L); ok(r.s === 403, "students can't post in #announcements");
  r = await call(PI, "GET", "/messages/unread", undefined, L); ok(r.j.unread === 1, "PI has 1 unread");
  r = await call(PI, "GET", `/conversations/${gen.id}/messages`, undefined, L); ok(r.j.messages.at(-1).body === "Hi everyone", "PI reads #general");
  await call(PI, "POST", `/conversations/${gen.id}/read`, { last_id: r.j.messages.at(-1).id }, L);
  r = await call(PI, "GET", "/messages/unread", undefined, L); ok(r.j.unread === 0, "mark read clears unread");
  r = await call(ST, "POST", "/conversations", { kind: "dm", member_id: "u-st3" }, L); ok(r.s === 201, "student opens DM with another student"); const dm = r.j.id;
  r = await call(ST3, "POST", "/conversations", { kind: "dm", member_id: "u-st" }, L); ok(r.j.id === dm, "same DM reused from the other side");
  await call(ST, "POST", `/conversations/${dm}/messages`, { body: "private note" }, L);
  r = await call(PI, "GET", `/conversations/${dm}/messages`, undefined, L); ok(r.s === 404, "PI can't read students' DMs to each other");
  r = await call(ST3, "GET", `/conversations/${dm}/messages`, undefined, L); ok(r.j.messages[0].body === "private note", "DM participant reads it");
  r = await call(ST3, "POST", "/conversations", { name: "HPLC" }, L); ok(r.s === 403, "students can't create channels");
  r = await call(PI, "POST", "/conversations", { name: "#HPLC Users", topic: "Instrument" }, L); ok(r.s === 201 && r.j.name === "hplc-users", "PI creates a channel");
  r = await call(ST3, "POST", "/announcements", { subject: "x", body: "y" }, L); ok(r.s === 403, "students can't send announcements");
  r = await call(PI, "POST", "/announcements", { subject: "Group meeting moved", body: "Thursday 3pm" }, L);
  ok(r.s === 201 && r.j.recipients.includes("amy@uni.edu") && !r.j.recipients.includes("bob@uni.edu") && r.j.emailed === 0, "announcement posted; recipients exclude inactive members; no email service configured");
  r = await call(ST3, "GET", "/messages/unread", undefined, L); ok(r.j.unread >= 1, "students get the announcement as unread");
  const mid = (await call(ST3, "GET", `/conversations/${gen.id}/messages`, undefined, L)).j.messages.at(-1).id;
  r = await call(ST, "PUT", `/messages/${mid}`, { body: "edited" }, L); ok(r.s === 403, "can't edit others' messages");
  r = await call(CO, "DELETE", `/messages/${mid}`, undefined, L); ok(r.s === 200, "lab admin can remove a channel message");
  r = await call(P2, "GET", `/conversations/${gen.id}/messages`); ok(r.s !== 200, "other lab can't read this lab's channel");
}

// --- meeting scheduling (simulated Gmail + Google Calendar) ---
{
  const L = LAB1, H = { "x-lab-id": String(LAB1) };
  const sentMail = [], events = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://oauth2.googleapis.com/token")) { const b = String(init.body); return Response.json(b.includes("authorization_code") ? { access_token: "mt", refresh_token: "mrt", scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/calendar.events" } : { access_token: "mt" }); }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) return Response.json({ email: "pi.gmail@gmail.com" });
    if (u.startsWith("https://gmail.googleapis.com/")) { sentMail.push(Buffer.from(JSON.parse(init.body).raw, "base64url").toString("utf8")); return Response.json({ id: "g" + sentMail.length }); }
    if (u.startsWith("https://www.googleapis.com/calendar/v3/")) { events.push({ method: init.method, url: u, body: init.body ? JSON.parse(init.body) : null }); return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: "ev1", htmlLink: "https://calendar.google.com/event?eid=ev1" }); }
    return prevFetch(url, init);
  };
  r = await call(ST3, "GET", "/polls", undefined, L); ok(r.s === 403, "students can't use scheduling");
  const day = new Date(Date.now() + 3 * 864e5); day.setUTCHours(14, 0, 0, 0);
  const slots = [0, 1, 2, 24].map((h) => new Date(day.getTime() + h * 3600e3).toISOString());
  r = await call(PI, "POST", "/polls", { title: "Thesis committee meeting", description: "Agenda: chapter 2", duration_min: 60, timezone: "America/New_York",
    slots: [...slots, "not a date"], invitees: [{ name: "Amy Chen", email: "Amy.Chen@example.org" }, { email: "bad-address" }, { name: "Prof Lee", email: "lee@other.edu" }, { email: "amy.chen@example.org" }] }, L);
  ok(r.s === 201, "PI creates a meeting poll"); const pid = r.j.id;
  r = await call(PI, "GET", `/polls/${pid}`, undefined, L);
  ok(r.j.slots.length === 4 && r.j.invitees.length === 2 && r.j.invitees[0].email === "amy.chen@example.org" && r.j.invitees[0].link.includes("/meet/"), "valid slots and de-duplicated invitees saved, personal links made");
  ok(!("public_token" in r.j.poll && r.j.poll.public_token) && r.j.poll.public_link.includes("/meet/join/"), "shareable link returned");
  ok(r.j.google.has_client && !r.j.google.connected, "Google app available but Gmail not connected yet");
  const amyTok = r.j.invitees[0].link.split("/meet/")[1], leeTok = r.j.invitees[1].link.split("/meet/")[1], joinTok = r.j.poll.public_link.split("/meet/join/")[1];
  // Without Gmail: the app hands back ready-to-send messages instead
  r = await call(PI, "POST", `/polls/${pid}/send`, { kind: "invite" }, L);
  ok(r.j.via === "manual" && r.j.results.length === 2 && r.j.results[0].link.includes(amyTok) && r.j.results[0].body.includes("Thesis committee"), "without Gmail: messages prepared for manual sending");
  // Connect Gmail & Calendar
  r = await call(ST3, "POST", "/scheduling/google/connect", undefined, L); ok(r.s === 403, "students can't connect Gmail");
  r = await call(PI, "POST", "/scheduling/google/connect", undefined, L); const gu = new URL(r.j.url);
  ok(gu.searchParams.get("scope").includes("gmail.send") && gu.searchParams.get("scope").includes("calendar.events") && !gu.searchParams.get("scope").includes("drive") && gu.searchParams.get("redirect_uri").endsWith("/api/drive/callback"), "Gmail connect asks only for send + calendar events, reusing the Drive redirect address");
  let cr = await raw(PI, "GET", `/drive/callback?code=x&state=${gu.searchParams.get("state").replace(/\.[^.]+\.mail$/, ".bogus.mail")}`);
  ok(cr.headers.get("location").includes("/scheduling?google_error=expired"), "wrong state rejected");
  cr = await raw(PI, "GET", `/drive/callback?code=x&state=${gu.searchParams.get("state")}`); ok(cr.headers.get("location").includes("/scheduling?google=connected"), "Gmail connected");
  r = await call(PI, "GET", "/scheduling/google", undefined, L); ok(r.j.connected && r.j.email === "pi.gmail@gmail.com", "connection shows Gmail address");
  r = await call(CO, "GET", "/scheduling/google", undefined, L); ok(r.j.connected === false, "each organizer connects their own Gmail");
  r = await call(PI, "POST", `/polls/${pid}/send`, { kind: "invite", message: "Looking forward!" }, L);
  ok(r.j.via === "gmail" && r.j.sent === 2 && sentMail.length === 2 && sentMail[0].includes("To: ") && sentMail[0].includes("amy.chen@example.org"), "invitations emailed through Gmail");
  ok(Buffer.from(sentMail[0].split("base64\r\n\r\n")[1].split("\r\n")[0], "base64").toString().includes(amyTok), "each email carries that person's own link");
  r = await call(PI, "POST", `/polls/${pid}/send`, { kind: "invite" }, L); ok(r.s === 400, "no duplicate invitations");
  // Public page, no login
  r = await call(null, "GET", `/public/meet/${amyTok}`); ok(r.s === 200 && r.j.slots.length === 4 && r.j.organizer === "Jude Okolie" && r.j.me.email === "amy.chen@example.org" && !JSON.stringify(r.j).includes("lee@other.edu"), "invitee page works without login and hides other invitees");
  r = await call(null, "GET", `/public/meet/${"0".repeat(40)}`); ok(r.s === 404, "unknown link -> 404");
  const sl = r.j?.slots; const S = (await call(null, "GET", `/public/meet/${amyTok}`)).j.slots;
  r = await call(null, "PUT", `/public/meet/${amyTok}`, { answers: { [S[0].id]: "yes", [S[1].id]: "maybe", 999999: "yes" }, comment: "Prefer mornings", timezone: "Europe/London" });
  ok(r.s === 200 && r.j.saved === 2, "invitee saves availability (unknown slots ignored)");
  await call(null, "PUT", `/public/meet/${leeTok}`, { answers: { [S[0].id]: "yes", [S[3].id]: "yes" } });
  r = await call(PI, "GET", `/polls/${pid}`, undefined, L);
  ok(r.j.slots[0].answers.length === 2 && r.j.invitees[0].comment === "Prefer mornings" && r.j.invitees[0].timezone === "Europe/London", "organizer sees everyone's answers");
  r = await call(PI, "POST", `/polls/${pid}/send`, { kind: "reminder" }, L); ok(r.s === 400, "no reminders when everyone answered");
  // Shareable link
  r = await call(null, "POST", `/public/join/${joinTok}`, { name: "New Person", email: "new@uni.edu" }); ok(r.s === 201 && r.j.token.length === 40, "anyone with the shareable link can add themselves");
  const before = sentMail.length;
  r = await call(null, "POST", `/public/join/${joinTok}`, { name: "Impostor", email: "amy.chen@example.org" }); ok(r.j.exists && !r.j.token && r.j.resent && sentMail.length === before + 1, "existing email never gets the link on screen; it's re-sent to that inbox");
  r = await call(PI, "POST", `/polls/${pid}/send`, { kind: "reminder" }, L); ok(r.j.sent === 1, "reminder goes only to the person who hasn't answered");
  await call(PI, "PUT", `/polls/${pid}`, { allow_public: false }, L);
  r = await call(null, "GET", `/public/join/${joinTok}`); ok(r.s === 404, "shareable link can be switched off");
  // Book it
  r = await call(CO, "POST", `/polls/${pid}/schedule`, { slot_id: S[0].id }, L); ok(r.s === 403, "only organizer or owner can book");
  r = await call(PI, "POST", `/polls/${pid}/schedule`, { slot_id: S[0].id, meeting_link: "javascript:alert(1)" }, L); ok(r.s === 400, "meeting link must be a web address");
  const amyId = (await call(PI, "GET", `/polls/${pid}`, undefined, L)).j.invitees[0].id, leeId = (await call(PI, "GET", `/polls/${pid}`, undefined, L)).j.invitees[1].id;
  r = await call(PI, "POST", `/polls/${pid}/schedule`, { slot_id: S[0].id, meeting_link: "https://bucknell.zoom.us/j/123456789", meeting_details: "Passcode 4321", attendee_ids: [amyId, leeId] }, L);
  const ev = events.at(-1);
  ok(r.j.calendar?.id === "ev1" && ev.method === "POST" && ev.url.includes("sendUpdates=all") && ev.body.attendees.length === 2 && ev.body.location === "https://bucknell.zoom.us/j/123456789" && ev.body.description.includes("Passcode 4321"), "Google Calendar invite sent with Zoom link to chosen people");
  r = await call(null, "GET", `/public/meet/${amyTok}`); ok(r.j.status === "scheduled" && r.j.meeting_link.includes("zoom.us"), "invitee page shows the booked time and Zoom link");
  const newTok = (await call(PI, "GET", `/polls/${pid}`, undefined, L)).j.invitees.find((i) => i.email === "new@uni.edu").link.split("/meet/")[1];
  r = await call(null, "GET", `/public/meet/${newTok}`); ok(r.j.not_invited && !r.j.meeting_link, "people left off the invite don't see the meeting link");
  let ir = await raw(null, "GET", `/public/meet/${amyTok}/invite.ics`); const ics = await ir.text(); ok(ir.status === 200 && ics.includes("BEGIN:VEVENT") && ics.includes("zoom.us"), "calendar file for Apple/Outlook");
  r = await call(null, "PUT", `/public/meet/${amyTok}`, { answers: {} }); ok(r.s === 400, "answers locked once booked");
  r = await call(PI, "POST", `/polls/${pid}/schedule`, { slot_id: S[3].id, meeting_link: "https://bucknell.zoom.us/j/123456789" }, L); ok(events.at(-1).method === "PATCH", "rescheduling updates the same calendar event");
  r = await call(PI, "POST", `/polls/${pid}/cancel`, {}, L); ok(r.j.calendar_cancelled && events.at(-1).method === "DELETE", "cancel removes the event and notifies guests");
  r = await call(P2, "GET", `/polls/${pid}`); ok(r.s !== 200, "other labs can't see this meeting");
  r = await call(PI, "GET", "/polls", undefined, L); ok(r.j.some((x) => x.id === pid && x.status === "cancelled" && x.invited === 3), "meeting list");
  r = await call(PI, "POST", "/scheduling/google/disconnect", undefined, L); r = await call(PI, "GET", "/scheduling/google", undefined, L); ok(!r.j.connected, "Gmail disconnects");
  r = await call(PI, "DELETE", `/polls/${pid}`, undefined, L); ok(r.s === 200, "meeting deleted");
  r = await call(null, "GET", `/public/meet/${amyTok}`); ok(r.s === 404, "links stop working after delete");
  // Meeting link set up front, and saved email groups
  r = await call(PI, "POST", "/polls", { title: "Lab check-in", duration_min: 30, timezone: "America/New_York", slots, meeting_link: "https://bucknell.zoom.us/j/555", meeting_details: "Passcode 1" }, L);
  const p2 = r.j.id; ok(r.s === 201 && r.j.meeting_link === "https://bucknell.zoom.us/j/555", "Zoom link can be added when creating a meeting");
  r = await call(PI, "POST", "/polls", { title: "x", duration_min: 30, timezone: "America/New_York", slots, meeting_link: "zoom dot us" }, L); ok(r.s === 400, "bad meeting link rejected");
  r = await call(PI, "PUT", `/polls/${p2}`, { meeting_link: "https://bucknell.zoom.us/j/777" }, L);
  r = await call(PI, "GET", `/polls/${p2}`, undefined, L); ok(r.j.poll.meeting_link.endsWith("/777") && r.j.poll.meeting_details === "Passcode 1", "Zoom link can be changed later");
  r = await call(PI, "POST", `/polls/${p2}/schedule`, { slot_id: r.j.slots[0].id, attendee_ids: [] }, L);
  r = await call(PI, "GET", `/polls/${p2}`, undefined, L); ok(r.j.poll.status === "scheduled" && r.j.poll.meeting_link.endsWith("/777"), "booking keeps the saved Zoom link");
  await call(PI, "DELETE", `/polls/${p2}`, undefined, L);
  r = await call(ST3, "GET", "/contact-groups", undefined, L); ok(r.s === 403, "students can't see email groups");
  r = await call(PI, "POST", "/contact-groups", { name: "Amy's committee", people: [{ name: "Ada Lee", email: "Ada.Lee@psu.edu" }, { email: "nope" }, { email: "sam@unam.mx" }] }, L);
  ok(r.s === 201 && r.j.people.length === 2 && r.j.people[0].email === "ada.lee@psu.edu", "email group saved (invalid addresses dropped)"); const gid = r.j.id;
  r = await call(PI, "POST", "/contact-groups", { name: "amy's COMMITTEE", people: [{ email: "a@b.co" }] }, L); ok(r.s === 400, "duplicate group name rejected");
  r = await call(CO, "GET", "/contact-groups", undefined, L); ok(r.j.length === 1, "groups shared with lab admins");
  r = await call(CO, "PUT", `/contact-groups/${gid}`, { people: [{ email: "ada.lee@psu.edu" }] }, L); ok(r.s === 200, "admin edits a group");
  r = await call(P2, "GET", "/contact-groups"); ok(!Array.isArray(r.j) || !r.j.some((g) => g.id === gid), "other labs can't see this lab's groups");
  r = await call(PI, "DELETE", `/contact-groups/${gid}`, undefined, L); ok(r.s === 200, "group deleted");
  globalThis.fetch = prevFetch;
}

// --- daily tenure logs, reminders and reports ---
{
  const L = LAB1;
  const bk = await import(ROOT + "/lib/backup.mjs");
  const tl = await import(ROOT + "/lib/tenureLog.mjs");
  const started = [], mails = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/.netlify/functions/tenure-ai")) { started.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); }
    if (u.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "mt" });
    if (u.startsWith("https://gmail.googleapis.com/")) { mails.push(Buffer.from(JSON.parse(init.body).raw, "base64url").toString("utf8")); return Response.json({ id: "m" }); }
    return prevFetch(url, init);
  };
  r = await call(ST3, "GET", "/tenure/logs", undefined, L); ok(r.s === 403, "students have no tenure log");
  r = await call(PI, "GET", "/tenure/settings", undefined, L);
  ok(r.j.reminder === true && r.j.reminder_time === "17:00" && r.j.weekly && r.j.monthly && r.j.email_channel === null, "default settings: reminders + weekly/monthly reports on, no email connection yet");
  ok(r.j.preset === "mcgill_engineering" && r.j.presets.mcgill_engineering.text.includes("SUPERIOR"), "McGill Engineering guidelines are the default");
  r = await call(PI, "PUT", "/tenure/settings", { reminder_time: "17:30" }, L); ok(r.s === 400, "reminder time must be on the hour");
  r = await call(PI, "PUT", "/tenure/settings", { reminder_time: "18:00", reminder_days: [1, 2, 3, 4, 5, 9], timezone: "America/New_York", guidelines: "Bucknell: teaching, scholarship, service" }, L); ok(r.s === 200, "settings saved");
  r = await call(PI, "POST", "/tenure/logs", { body: "" }, L); ok(r.s === 400, "empty log rejected");
  r = await call(PI, "POST", "/tenure/logs", { log_date: "2026-12-21", body: "Gave guest lecture on hydrogen storage in CHEG 470. Reviewed a paper for Fuel." }, L);
  ok(r.s === 201 && r.j.ai_job_id && started.at(-1).jobId === r.j.ai_job_id, "log saved and AI sorting started"); const lid = r.j.id, ljob = r.j.ai_job_id;
  await tl.runLogJob(ljob);
  r = await call(PI, "GET", `/tenure/logs/${lid}/suggestions`, undefined, L);
  const sug = r.j.result?.items || [];
  ok(r.j.status === "done" && sug.length === 2 && sug[0].start_date === "2026-12-21" && sug[1].start_date === "2026-12-20", "AI turned the log into 2 dated entries (bad category dropped)");
  ok(String(globalThis.__AI_REQ.messages[0].content).includes("Bucknell: teaching"), "AI sees the tenure guidelines");
  r = await call(CO, "GET", `/tenure/logs/${lid}/suggestions`, undefined, L); ok(r.s === 404, "nobody else can see your logs");
  r = await call(PI, "POST", `/tenure/logs/${lid}/accept`, { items: sug }, L); ok(r.j.added === 2, "suggestions added to the tenure record");
  r = await call(PI, "GET", "/pi-activities", undefined, L); ok(r.j.some((a) => a.title.startsWith("Guest lecture on hydrogen") && a.area === "teaching") && r.j.some((a) => a.title.startsWith("Reviewer, Fuel") && a.area === "service"), "entries appear in the record under Teaching / Service");
  ok(r.j.every((a) => ["teaching", "research", "service"].includes(a.area)), "every record entry has a dossier area");
  r = await call(PI, "POST", "/tenure/logs", { log_date: "2026-12-22", body: "Met with Amy about thesis chapter 2.", sort: false }, L); ok(r.s === 201 && !r.j.ai_job_id, "log without AI");
  r = await call(PI, "GET", "/tenure/logs", undefined, L); ok(r.j.logs.length === 2 && r.j.logs[0].log_date.slice(0, 10) === "2026-12-22" && r.j.logs[1].added_count === 2, "log history newest first, with added counts");
  r = await call(CO, "GET", "/tenure/logs", undefined, L); ok(r.s === 403 || (r.j.logs || []).length === 0, "admins don't see the PI's logs");
  // On-demand report
  r = await call(PI, "POST", "/tenure/reports", { kind: "custom", period_start: "2026-12-31", period_end: "2026-12-01" }, L); ok(r.s === 400, "bad range rejected");
  r = await call(PI, "POST", "/tenure/reports", { kind: "dossier", period_start: "2026-01-01", period_end: "2026-12-31", instructions: "Emphasise mentoring" }, L);
  ok(r.s === 202 && started.at(-1).reportId === r.j.id, "dossier draft started"); const rid = r.j.id;
  await tl.runReport(rid, "https://app.example");
  r = await call(PI, "GET", `/tenure/reports/${rid}`, undefined, L);
  ok(r.j.status === "done" && r.j.use_ai && r.j.content.includes("AI-written") && String(globalThis.__AI_REQ.messages[0].content).includes("Emphasise mentoring") && String(globalThis.__AI_REQ.messages[0].content).includes("Guest lecture on hydrogen"), "AI writes the report from the record and logs");
  await call(PI, "PUT", "/tenure/settings", { guidelines: "" }, L);
  r = await call(PI, "POST", "/tenure/reports", { kind: "dossier", period_start: "2026-01-01", period_end: "2026-12-31" }, L); await tl.runReport(r.j.id, "https://app.example");
  ok(String(globalThis.__AI_REQ.messages[0].content).includes("superior performance in two") || String(globalThis.__AI_REQ.messages[0].content).includes("SUPERIOR performance in TWO"), "with no custom text, the dossier follows McGill's standard");
  ok(String(globalThis.__AI_REQ.messages[0].content).includes("Readiness against McGill"), "dossier uses the McGill portfolio outline");
  r = await call(PI, "POST", `/tenure/reports/${rid}/email`, {}, L); ok(r.s === 400 && /Connect Gmail/.test(r.j.error), "emailing needs a connection");
  r = await call(PI, "POST", "/tenure/reports", { kind: "custom", period_start: "2026-12-01", period_end: "2026-12-31", use_ai: false }, L);
  await tl.runReport(r.j.id, "https://app.example");
  r = await call(PI, "GET", `/tenure/reports/${r.j.id}`, undefined, L);
  ok(r.j.content.includes("## Teaching") && r.j.content.includes("## Research") && r.j.content.includes("## Service") && r.j.content.indexOf("## Teaching") < r.j.content.indexOf("## Research") && r.j.content.includes("Guest lecture on hydrogen") && !r.j.use_ai, "plain report organised as Teaching, Research, Service");
  r = await call(PI, "PUT", `/tenure/reports/${rid}`, { content: "# Edited" }, L); ok(r.s === 200, "report can be edited");
  r = await call(CO, "GET", `/tenure/reports/${rid}`, undefined, L); ok(r.s === 404, "reports are private");
  // Gmail connected (from Scheduling) -> reminders and automatic reports by email
  const lab = await bk.getSetting(`google:${LAB1}`);
  await bk.setSetting(`gmail:${LAB1}:u-pi`, { client_id: lab.client_id, refresh_token: "r", email: "pi@gmail.com" });
  r = await call(PI, "GET", "/tenure/settings", undefined, L); ok(r.j.email_channel === "gmail", "uses the Gmail connected in Scheduling");
  // Wed 2026-12-23 18:00 New York = 23:00 UTC; nothing logged that day
  mails.length = 0;
  let res = await tl.hourlyTick("https://app.example", new Date("2026-12-23T23:05:00Z"));
  ok(res.reminders >= 1 && mails.some((m) => m.includes("Subject: What did you get done today?") && m.toLowerCase().includes("pi@uni.edu")), "daily reminder emailed at the chosen local time");
  res = await tl.hourlyTick("https://app.example", new Date("2026-12-23T23:40:00Z")); ok(res.reminders === 0, "only one reminder per day");
  await call(PI, "POST", "/tenure/logs", { log_date: "2026-12-24", body: "Graded finals.", sort: false }, L);
  mails.length = 0; res = await tl.hourlyTick("https://app.example", new Date("2026-12-24T23:05:00Z")); ok(!mails.length, "no reminder on a day you already logged");
  mails.length = 0; res = await tl.hourlyTick("https://app.example", new Date("2026-12-26T23:05:00Z")); ok(!mails.length, "no reminder on days you turned off (Saturday)");
  // Monday 2026-12-28 07:00 New York = 12:00 UTC -> weekly report for Dec 21–27
  started.length = 0;
  res = await tl.hourlyTick("https://app.example", new Date("2026-12-28T12:02:00Z"));
  const myReports = async () => (await call(PI, "GET", "/tenure/reports", undefined, L)).j;
  const wk = { reportId: (await myReports()).find((x) => x.kind === "weekly")?.id };
  ok(res.reports >= 1 && wk.reportId && started.some((x) => x.reportId === wk.reportId), "weekly report created on Monday morning");
  res = await tl.hourlyTick("https://app.example", new Date("2026-12-28T12:30:00Z")); ok(res.reports === 0, "weekly report made only once");
  mails.length = 0; await tl.runReport(wk.reportId, "https://app.example");
  r = await call(PI, "GET", `/tenure/reports/${wk.reportId}`, undefined, L);
  ok(r.j.kind === "weekly" && r.j.period_start.slice(0, 10) === "2026-12-21" && r.j.period_end.slice(0, 10) === "2026-12-27" && r.j.emailed_at && mails.length === 1 && mails[0].includes("Subject: =?UTF-8?B?"), "weekly report written and emailed");
  // 1 Jan 2027 07:00 New York -> monthly report for December
  started.length = 0; res = await tl.hourlyTick("https://app.example", new Date("2027-01-01T12:02:00Z"));
  const mo = { reportId: (await myReports()).find((x) => x.kind === "monthly")?.id }; await tl.runReport(mo.reportId, "https://app.example");
  r = await call(PI, "GET", `/tenure/reports/${mo.reportId}`, undefined, L);
  ok(r.j.kind === "monthly" && r.j.period_start.slice(0, 10) === "2026-12-01" && r.j.period_end.slice(0, 10) === "2026-12-31", "monthly report for last month on the 1st");
  await call(PI, "PUT", "/tenure/settings", { weekly: false, reminder: false }, L);
  started.length = 0; mails.length = 0;
  const before = (await myReports()).length;
  res = await tl.hourlyTick("https://app.example", new Date("2027-01-04T12:02:00Z")); ok((await myReports()).length === before, "weekly reports can be turned off");
  res = await tl.hourlyTick("https://app.example", new Date("2027-01-04T23:05:00Z")); ok(!mails.length, "reminders can be turned off");
  r = await call(PI, "GET", "/tenure/reports", undefined, L); ok(r.j.length >= 4, "report history");

  // --- weekly online check with AI auditor + verifier ---
  {
    const on = await import(ROOT + "/lib/tenureOnline.mjs");
    const inner = globalThis.fetch;
    const W1 = { doi: "https://doi.org/10.1016/j.fuel.2026.131552", title: "Hydrothermal liquefaction of food waste for biocrude", publication_year: 2026, publication_date: "2026-03-01", type: "article",
      primary_location: { source: { display_name: "Fuel" } }, biblio: { volume: "368", first_page: "131552" }, authorships: [{ author: { display_name: "Jude A. Okolie" } }], cited_by_count: 7 };
    const W2 = { doi: "https://doi.org/10.1016/j.biombioe.2025.1", title: "Machine learning for biochar yield prediction from pyrolysis data", publication_year: 2025, publication_date: "2025-06-10", type: "article",
      primary_location: { source: { display_name: "Biomass and Bioenergy" } }, biblio: {}, authorships: [{ author: { display_name: "A. Student" } }, { author: { display_name: "Jude A. Okolie" } }], cited_by_count: 3 };
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.startsWith("https://api.openalex.org/works")) return Response.json({ results: [W1, W2], meta: { next_cursor: null } });
      if (u.startsWith("https://api.openalex.org/authors")) return Response.json({ works_count: 60, cited_by_count: 2400, summary_stats: { h_index: 27, i10_index: 50 } });
      if (u.startsWith("https://api.crossref.org/")) return Response.json({ message: { items: [{ DOI: "10.1016/j.biombioe.2025.1", title: ["Machine learning for biochar yield prediction from pyrolysis data"], issued: { "date-parts": [[2025, 6]] }, "container-title": ["Biomass and Bioenergy"], volume: "190", author: [{ given: "A.", family: "Student" }] }] } });
      if (u.startsWith("https://pub.orcid.org/")) return Response.json({ group: [{ "work-summary": [{ title: { title: { value: "Ancient paper" } }, "publication-date": { year: { value: "1975" } }, "external-ids": { "external-id": [] } }] }] });
      if (u.startsWith("https://news.example.edu/")) return new Response("<html><body><h1>News</h1><p>Dr. Okolie received the 2026 ACS CES Award for Incorporating Sustainability into Chemical Education.</p><p>Prof. Smith spoke at a seminar.</p></body></html>");
      return inner(url, init);
    };
    r = await call(PI, "POST", "/tenure/updates/run", {}, L); ok(r.s === 400, "check needs an ORCID iD or watched pages first");
    r = await call(PI, "PUT", "/tenure/settings", { orcid: "1234" }, L); ok(r.s === 400, "bad ORCID rejected");
    r = await call(PI, "PUT", "/tenure/settings", { watch_urls: "http://insecure.example" }, L); ok(r.s === 400, "watched pages must be https");
    r = await call(PI, "PUT", "/tenure/settings", { orcid: "https://orcid.org/0000-0001-7506-551x", watch_urls: "https://news.example.edu/okolie", institution: "Bucknell University", name_variants: "J. A. Okolie" }, L);
    ok(r.s === 200, "ORCID and watched pages saved");
    r = await call(PI, "GET", "/tenure/settings", undefined, L); ok(r.j.orcid === "0000-0001-7506-551X" && r.j.online_check === true, "ORCID normalised; weekly check on by default");
    // Existing record: the Fuel paper without DOI, still "under review", wrong year; plus a duplicate of it
    await call(PI, "POST", "/pi-activities", { area: "research", category: "publication", title: "Okolie J.A. et al. Hydrothermal liquefaction of food waste for biocrude", status: "under review", start_date: "2025-01-01" }, L);
    await call(PI, "POST", "/pi-activities", { area: "research", category: "publication", title: "Hydrothermal liquefaction of food waste for biocrude (Fuel)", status: "published" }, L);
    r = await call(PI, "POST", "/tenure/updates/run", {}, L); ok(r.s === 202 && started.at(-1).checkId === r.j.id, "check started in the background"); const cid = r.j.id;
    await on.runCheck(cid);
    r = await call(PI, "GET", "/tenure/updates", undefined, L);
    const sg = r.j.suggestions, sum = r.j.last_check.summary;
    ok(r.j.last_check.status === "done" && sum.metrics.h_index === 27 && sum.sources.OpenAlex === 2, "check done with citation metrics");
    const nw = sg.filter((x) => x.kind === "new");
    ok(nw.some((x) => x.item.link === "https://doi.org/10.1016/j.biombioe.2025.1" && x.item.title.includes("(2025)") && x.item.area === "research"), "new publication found by ORCID (not in record)");
    ok(!nw.some((x) => /Ancient/.test(x.item.title)), "very old / dateless items ignored");
    ok(nw.some((x) => /ACS CES Award/.test(x.item.title) && /news\.example\.edu/.test(x.source)), "award found on a watched page");
    ok(!nw.some((x) => /someone else/.test(x.item.title)), "verifier dropped an item about another person");
    const fix = sg.find((x) => x.kind === "correction");
    ok(fix && fix.patch.link === "https://doi.org/10.1016/j.fuel.2026.131552" && fix.patch.start_date === "2026-03-01" && fix.patch.status === "published", "correction: DOI, year and status from the databases");
    ok(sg.some((x) => x.kind === "issue" && /Duplicate/.test(x.reason) && x.severity === "high"), "AI auditor flags the duplicate");
    ok(!sg.some((x) => x.kind === "issue" && x.reason === "nonexistent"), "issues about unknown entries ignored");
    ok(sum.dropped_by_verifier >= 1, "verifier dropped at least one proposal");
    r = await call(CO, "GET", "/tenure/updates", undefined, L); ok(r.s === 403 || !(r.j.suggestions || []).length, "updates are private");
    // Accept / dismiss
    r = await call(PI, "POST", `/tenure/suggestions/${fix.id}/accept`, {}, L); ok(r.s === 200, "correction accepted");
    r = await call(PI, "GET", "/pi-activities", undefined, L);
    const fixed = r.j.find((a) => a.id === fix.activity_id);
    ok(fixed.link === "https://doi.org/10.1016/j.fuel.2026.131552" && String(fixed.start_date).slice(0, 4) === "2026" && fixed.status === "published", "record updated");
    const pub = nw.find((x) => x.item.link?.includes("biombioe"));
    r = await call(PI, "POST", `/tenure/suggestions/${pub.id}/accept`, {}, L); ok(r.s === 200 && r.j.activity_id, "new publication added");
    const award = nw.find((x) => /ACS CES/.test(x.item.title));
    r = await call(PI, "POST", `/tenure/suggestions/${award.id}/dismiss`, {}, L); ok(r.s === 200, "suggestion dismissed");
    const dup = sg.find((x) => x.kind === "issue" && /Duplicate/.test(x.reason));
    r = await call(PI, "POST", `/tenure/suggestions/${dup.id}/accept`, { delete_entry: true }, L); ok(r.j.deleted, "duplicate entry deleted from the issue");
    // Run again: nothing already handled comes back
    r = await call(PI, "POST", "/tenure/updates/run", {}, L); await on.runCheck(r.j.id);
    r = await call(PI, "GET", "/tenure/updates", undefined, L);
    ok(!r.j.suggestions.some((x) => /ACS CES/.test(x.item?.title || "")) && !r.j.suggestions.some((x) => x.item?.link?.includes("biombioe")) && !r.j.suggestions.some((x) => x.kind === "correction"), "dismissed or accepted items are not suggested again");
    // Weekly automatic check Monday 5 AM New York (10:00 UTC)
    started.length = 0;
    const res2 = await tl.hourlyTick("https://app.example", new Date("2027-01-11T10:02:00Z"));
    ok(res2.checks >= 1 && started.some((x) => x.checkId), "weekly online check starts Monday morning");
    const res3 = await tl.hourlyTick("https://app.example", new Date("2027-01-11T10:40:00Z")); ok(!res3.checks, "only one check per week");
    globalThis.fetch = inner;
  }

  // --- AI reviewer: committee-style review of the record and of drafts ---
  {
    const on = await import(ROOT + "/lib/tenureOnline.mjs");
    r = await call(CO, "POST", "/tenure/review/run", {}, L); ok(r.s === 400 || r.s === 403, "review needs a record (or tenure access)");
    await call(PI, "PUT", "/tenure/settings", { career_stage: "Assistant Professor since Aug 2023; dossier due Jul 2028" }, L);
    await call(PI, "POST", "/pi-activities", { area: "teaching", category: "teaching", title: "CHEG 470 Sustainable Energy Systems", status: "completed", start_date: "2026-08-24" }, L);
    r = await call(PI, "POST", "/tenure/review/run", {}, L); ok(r.s === 202 && started.at(-1).checkId === r.j.id, "review started in the background");
    const rid = r.j.id;
    r = await call(PI, "POST", "/tenure/review/run", {}, L); ok(r.j.id === rid, "a running review is reused");
    await on.runCheck(rid);
    ok(/McGill|superior performance/i.test(globalThis.__REVIEW_PROMPT) && /dossier due Jul 2028/.test(globalThis.__REVIEW_PROMPT), "reviewer judges against the guidelines and career stage");
    r = await call(PI, "GET", "/tenure/review", undefined, L);
    const rv = r.j.review.summary;
    ok(r.j.last_run.status === "done" && rv.areas.research.rating === "superior" && rv.areas.service.rating === "not_enough_evidence", "ratings per area (unknown rating normalised)");
    ok(rv.priorities.length === 2 && /thin/.test(rv.overall), "overall verdict and priorities");
    const pr = r.j.prompts;
    const qs = pr.filter((x) => x.kind === "question"), eds = pr.filter((x) => x.kind === "edit");
    ok(qs.length === 2, "two questions (empty one ignored)");
    ok(eds.length === 1 && eds[0].patch.details && !("nonsense_field" in eds[0].patch), "edit kept, unknown field stripped, missing entry ignored");
    ok(!eds.some((x) => /INVENTED/.test(JSON.stringify(x.patch))) && rv.dropped_by_verifier === 1, "verifier dropped the edit that invented facts");
    r = await call(PI, "GET", "/tenure/updates", undefined, L); ok(!r.j.suggestions.some((x) => ["question", "edit"].includes(x.kind)), "review prompts stay out of Updates");
    // answer a question about one entry → added to its details
    const q1 = qs.find((x) => x.activity_id);
    r = await call(PI, "POST", `/tenure/suggestions/${q1.id}/accept`, {}, L); ok(r.s === 400, "an answer is required");
    r = await call(PI, "POST", `/tenure/suggestions/${q1.id}/accept`, { answer: "Mean 4.6/5 (n=31)" }, L); ok(r.s === 200 && r.j.activity_id === q1.activity_id, "answer saved to the entry");
    r = await call(PI, "GET", "/pi-activities", undefined, L); ok(/4\.6\/5/.test(r.j.find((a) => a.id === q1.activity_id).details), "entry details include the answer");
    // a question not about an entry → today's daily log, sorted by AI
    const q2 = qs.find((x) => !x.activity_id);
    r = await call(PI, "POST", `/tenure/suggestions/${q2.id}/accept`, { answer: "Graduate committee 2024-2026; ABET self-study team." }, L);
    ok(r.s === 200 && r.j.log_id, "answer becomes a daily log entry");
    r = await call(PI, "GET", "/tenure/logs", undefined, L); ok(r.j.logs.some((l) => /ABET self-study/.test(l.body)), "log saved");
    // apply an edit (with the user's own wording)
    r = await call(PI, "POST", `/tenure/suggestions/${eds[0].id}/accept`, { patch: { details: "Corresponding author.", title: "sneaky" } }, L); ok(r.s === 200, "edit applied");
    r = await call(PI, "GET", "/pi-activities", undefined, L);
    const edited = r.j.find((a) => a.id === eds[0].activity_id); ok(edited.details === "Corresponding author." && edited.title !== "sneaky", "edited wording used; fields outside the suggestion ignored");
    r = await call(PI, "GET", "/tenure/review", undefined, L); ok(r.j.prompts.length === 0 && r.j.answered === 3, "prompts cleared and counted");
    // draft review
    r = await call(PI, "POST", "/tenure/reports", { kind: "annual", period_start: "2026-01-01", period_end: "2026-12-31", use_ai: false }, L);
    const repId = r.j.id;
    r = await call(PI, "GET", `/tenure/reports/${repId}`, undefined, L);
    if (r.j.status !== "done") { await tl.runReport(repId); r = await call(PI, "GET", `/tenure/reports/${repId}`, undefined, L); }
    const before = r.j.content;
    r = await call(PI, "POST", `/tenure/reports/${repId}/review`, {}, L); ok(r.s === 202, "draft review started");
    await on.runCheck(r.j.id);
    r = await call(PI, "GET", `/tenure/reports/${repId}/review`, undefined, L);
    ok(r.j.last_run.status === "done" && r.j.last_run.summary.comments.length === 1, "draft review with comments");
    ok(r.j.edits.length === 1 && /improved/.test(r.j.edits[0].item.replace), "only exact, verified text edits kept");
    r = await call(PI, "POST", `/tenure/suggestions/${r.j.edits[0].id}/accept`, {}, L); ok(r.s === 200, "text edit applied");
    r = await call(PI, "GET", `/tenure/reports/${repId}`, undefined, L); ok(r.j.content !== before && /\(improved\)/.test(r.j.content), "draft updated");
    r = await call(CO, "GET", `/tenure/reports/${repId}/review`, undefined, L); ok(r.s === 403 || !(r.j.edits || []).length, "draft review is private");
    // monthly automatic review on the 1st, 6 AM New York (11:00 UTC)
    started.length = 0;
    const m1 = await tl.hourlyTick("https://app.example", new Date("2027-02-01T11:03:00Z"));
    ok(m1.reviews >= 1 && started.some((x) => x.checkId), "monthly AI review starts on the 1st");
    const m2 = await tl.hourlyTick("https://app.example", new Date("2027-02-01T11:30:00Z")); ok(!m2.reviews, "only one review a month");
  }
  r = await call(PI, "DELETE", `/tenure/logs/${lid}`, undefined, L); ok(r.s === 200, "log deleted");
  await bk.setSetting(`gmail:${LAB1}:u-pi`, {});
  globalThis.fetch = prevFetch;
}

// --- deleting a lab and accounts ---
await call(PI, "POST", `/platform/labs/${LAB2}/reactivate`, {});
r = await call(ST3, "DELETE", "/lab", { confirm: "second-lab" }, LAB2); ok(r.s === 403, "only the owner can delete a lab");
r = await call(P2, "DELETE", "/lab", { confirm: "wrong" }); ok(r.s === 400, "wrong confirmation rejected");
r = await call(P2, "DELETE", "/lab", { confirm: "second-lab" }); ok(r.s === 200, "owner deletes lab");
r = await call(ST3, "GET", "/me"); ok(r.j.labs.length === 1 && r.j.labs[0].lab_id === LAB1, "members lose the deleted lab only");
r = await call(PI, "GET", "/platform/labs"); ok(!r.j.some((l) => l.id === LAB2), "deleted lab is gone from the platform");
r = await call(PI, "DELETE", "/me", { confirm: "pi@uni.edu" }); ok(r.s === 400, "lab owners must delete their lab before their account");
r = await call(P2, "POST", "/pi-activities", { category: "award", title: "Teaching award" });
r = await call(P2, "DELETE", "/me", { confirm: "nope@x.com" }); ok(r.s === 400, "account delete needs email confirmation");
r = await call(P2, "DELETE", "/me", { confirm: "prof2@other.edu" }); ok(r.s === 200 && globalThis.__DELETED_USERS.includes("u-p2"), "account deleted incl. sign-in");
r = await call(P2, "GET", "/me"); ok(r.s === 403, "deleted account can't be used");
r = await call(ST3, "DELETE", "/me", { confirm: "cy@uni.edu" }); ok(r.s === 200, "student deletes account");
r = await call(PI, "GET", "/members", undefined, LAB1); ok(!r.j.some((m) => m.id === "u-st3"), "removed from lab member list");
await db.stop();
console.log(process.exitCode ? "\nSOME TESTS FAILED" : "\nALL TESTS PASSED");
process.exit(process.exitCode || 0);

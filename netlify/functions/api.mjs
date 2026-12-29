// Single API router for the lab app. Every request is authenticated with
// Netlify Identity and authorized against the `members` table.
import { getUser, admin as identityAdmin } from "@netlify/identity";
import { getDatabase } from "@netlify/database";
import { getStore } from "@netlify/blobs";
import { exportAll, getSetting, setSetting, patchSetting, DRIVE_SCOPE, exchangeCode, googleAccessToken, driveUser,
  createFolder, triggerBackgroundBackup, internalSecret, labName } from "../../lib/backup.mjs";
import { aiInputs } from "../../lib/tenureAi.mjs";
import { PRESETS, guidelinesFor } from "../../lib/tenurePresets.mjs";
import { ORCID_RE } from "../../lib/tenureOnline.mjs";
import { tenureSettings, tkey, aiRoomLeft, DEFAULT_SETTINGS, emailChannel, emailMember, triggerTenureWork, KIND_TITLE, homeLab, localParts, mdToHtml } from "../../lib/tenureLog.mjs";

const db = getDatabase();
const sql = db.sql;

// ---------- helpers ----------
const json = (data, status = 200) => Response.json(data, { status });
const err = (message, status = 400) => json({ error: message }, status);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const deny = (msg = "Forbidden") => { throw new HttpError(403, msg); };
const notFound = () => { throw new HttpError(404, "Not found"); };

const adminEmails = () =>
  (Netlify.env.get("ADMIN_EMAILS") || "")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

const clean = (v) => (v === undefined || v === "" ? null : v);
const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

const slugify = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const DEFAULT_LIMITS = { storage_limit_mb: 2048, ai_monthly_limit: 5 };

// One-time: a single-lab install that was upgraded gets its LAB_NAME as the lab's name.
let legacyChecked = false;
async function renameLegacyLab() {
  if (legacyChecked) return;
  legacyChecked = true;
  const [lab] = await sql`SELECT id FROM labs WHERE legacy_import`;
  if (!lab) return;
  const name = Netlify.env.get("LAB_NAME") || "My Lab";
  let slug = slugify(name);
  if (!SLUG_RE.test(slug)) slug = "my-lab";
  const [taken] = await sql`SELECT 1 FROM labs WHERE slug = ${slug} AND id <> ${lab.id}`;
  if (taken) slug = `${slug.slice(0, 34)}-${lab.id}`;
  await sql`UPDATE labs SET name = ${name}, slug = ${slug}, legacy_import = FALSE WHERE id = ${lab.id}`;
}

// The signed-in person, their labs, and any lab requests they've made.
async function currentUser() {
  const user = await getUser();
  if (!user || !user.email) throw new HttpError(401, "Please log in");
  const email = user.email.toLowerCase();
  const platformAdmin = adminEmails().includes(email);
  const name = user.name || user.userMetadata?.full_name || null;
  await renameLegacyLab();
  const [me] = await sql`
    INSERT INTO members (id, email, full_name, is_platform_admin, last_seen)
    VALUES (${user.id}, ${email}, ${name}, ${platformAdmin}, NOW())
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      full_name = COALESCE(members.full_name, EXCLUDED.full_name),
      is_platform_admin = ${platformAdmin},
      last_seen = NOW()
    RETURNING id, email, full_name, username, show_as, is_platform_admin, active, created_at, last_seen`;
  if (!me.active) throw new HttpError(403, "Your account has been suspended");
  // Lab invitations waiting for this email become memberships.
  const grants = await sql`
    SELECT g.* FROM access_grants g JOIN labs l ON l.id = g.lab_id WHERE g.email = ${email} AND l.status = 'active'`;
  for (const g of grants) {
    await sql`
      INSERT INTO lab_members (lab_id, member_id, role, permissions, active)
      VALUES (${g.lab_id}, ${me.id}, ${g.role}, ${g.permissions}, TRUE)
      ON CONFLICT (lab_id, member_id) DO UPDATE SET
        role = CASE WHEN lab_members.role = 'owner' THEN 'owner' ELSE EXCLUDED.role END,
        permissions = EXCLUDED.permissions, active = TRUE`;
    await sql`DELETE FROM access_grants WHERE lab_id = ${g.lab_id} AND email = ${email}`;
    await sql`INSERT INTO activity_log (member_id, lab_id, action, entity_type, entity_id, summary)
              VALUES (${me.id}, ${g.lab_id}, 'member_joined', 'member', ${me.id}, ${me.full_name || me.email})`;
  }
  me.labs = await sql`
    SELECT lm.lab_id, lm.role, lm.permissions, lm.position, lm.start_date, l.name, l.slug, l.institution, l.department
    FROM lab_members lm JOIN labs l ON l.id = lm.lab_id
    WHERE lm.member_id = ${me.id} AND lm.active AND l.status = 'active'
    ORDER BY (lm.role = 'owner') DESC, l.name`;
  me.requests = await sql`
    SELECT id, name, slug, institution, department, status, decision_note, created_at FROM labs
    WHERE requested_by = ${me.id} AND status IN ('pending', 'rejected') ORDER BY created_at DESC`;
  me.has_tenure = me.labs.some((l) => l.role === "owner" || (l.role === "admin" && l.permissions.includes("tenure")));
  return me;
}

// Attach the lab this request is for (X-Lab-Id header, else the person's first lab).
function inLab(user, labId) {
  const m = user.labs.find((l) => l.lab_id === Number(labId)) || (labId == null ? user.labs[0] : null);
  if (!m) return null;
  const me = { ...user, lab_id: m.lab_id, lab: m, role: m.role, permissions: m.permissions, position: m.position };
  me.can = effectivePerms(me);
  return me;
}

async function log(me, action, entityType, entityId, summary, labId = me.lab_id ?? null) {
  await sql`
    INSERT INTO activity_log (member_id, lab_id, action, entity_type, entity_id, summary)
    VALUES (${me.id}, ${labId}, ${action}, ${entityType}, ${entityId == null ? null : String(entityId)}, ${summary})`;
}

// ---------- permissions ----------
export const PERMISSIONS = {
  review_protocols: "Review & approve protocols (sees all protocols)",
  edit_protocols: "Edit any member's protocol",
  manage_inventory: "Remove inventory items",
  view_activity: "See all members' activity",
  manage_members: "Manage student profiles (position, active)",
  tenure: "Own private tenure & promotion tracker",
};
const ALL_PERMS = Object.keys(PERMISSIONS);
const isOwner = (me) => me.role === "owner";
function effectivePerms(me) {
  if (me.role === "owner") return [...ALL_PERMS, "owner"];
  if (me.role === "admin") return (me.permissions || []).filter((p) => ALL_PERMS.includes(p));
  return [];
}
const can = (me, perm) => (perm === "tenure" ? !!me.has_tenure : effectivePerms(me).includes(perm));
const requirePerm = (me, perm) => { if (!can(me, perm)) deny("You don't have access to this"); };
const requireOwner = (me) => { if (!isOwner(me)) deny("Only the lab owner can do this"); };
const requirePlatformAdmin = (me) => { if (!me.is_platform_admin) deny("Platform admins only"); };
const cleanPerms = (list) => (Array.isArray(list) ? list.filter((p) => ALL_PERMS.includes(p)) : []);
const isStaff = (me) => me.role !== "student";

const PROTOCOL_FIELDS = ["title", "project", "experiment", "objective", "materials", "equipment", "steps", "safety", "notes"];

// ---------- media (photos & videos inside protocols) ----------
const MEDIA_CHUNK = 3 * 1024 * 1024;          // keeps each request/response under the function payload limit
const MEDIA_MAX = { image: MEDIA_CHUNK, video: 300 * 1024 * 1024 }; // photos are resized in the browser first
const MEDIA_TOKEN = /\[\[(image|video):(\d+)\]\]/g;
const mediaStore = () => getStore({ name: "protocol-media", consistency: "strong" });
const MEDIA_SRC = /\/api\/media\/(\d+)/g;
const mediaIdsIn = (obj) => {
  const ids = new Set();
  for (const f of PROTOCOL_FIELDS) {
    const t = String(obj[f] || "");
    for (const m of t.matchAll(MEDIA_TOKEN)) ids.add(Number(m[2]));
    for (const m of t.matchAll(MEDIA_SRC)) ids.add(Number(m[1]));
  }
  return [...ids];
};
// Attach newly uploaded media referenced in a protocol's text to that protocol.
async function linkMedia(me, protocol) {
  const ids = mediaIdsIn(protocol);
  if (!ids.length) return;
  await sql`UPDATE media SET protocol_id = ${protocol.id}
            WHERE id = ANY(${ids}::int[]) AND protocol_id IS NULL AND owner_id = ${me.id} AND lab_id = ${protocol.lab_id}`;
}

async function getProtocol(id, labId) {
  const rows = await sql`
    SELECT p.*, a.full_name AS author_name, a.email AS author_email,
           r.full_name AS reviewer_name
    FROM protocols p
    JOIN members a ON a.id = p.author_id
    LEFT JOIN members r ON r.id = p.reviewed_by
    WHERE p.id = ${id} AND p.lab_id = ${labId}`;
  return rows[0];
}
const seesAll = (me) => can(me, "review_protocols") || can(me, "edit_protocols");
const canView = (me, p) => p.author_id === me.id || p.status === "approved" || seesAll(me);
const canEdit = (me, p) => p.author_id === me.id || can(me, "edit_protocols");

// ---------- route handlers ----------
const routes = [];
// opts.lab: true (default) = needs a lab; false = no lab; "optional". opts.public = no login.
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "/?$");
  routes.push({ method, re, keys, handler, lab: opts.lab ?? true, public: !!opts.public });
};

// --- me ---
route("GET", "/me", async ({ me }) => json(me), { lab: "optional" });
// Appearance: each person's theme follows them across devices; the PI can set a default for the lab.
const THEME_IDS = ["system", "clean", "clean-dark", "field", "night", "contrast", "nord", "dracula", "solarized", "latte", "mocha", "gruvbox"];
route("GET", "/me/prefs", async ({ me }) => {
  const prefs = (await getSetting(`prefs:${me.id}`)) || {};
  const lab = me.lab_id ? (await getSetting(`labtheme:${me.lab_id}`)) || null : null;
  return json({ theme: prefs.theme || "", lab_theme: lab?.theme || "" });
}, { lab: "optional" });
route("PUT", "/me/prefs", async ({ me, body }) => {
  const theme = String(body.theme || "");
  if (theme && !THEME_IDS.includes(theme)) return err("Unknown theme");
  const prefs = (await getSetting(`prefs:${me.id}`)) || {};
  await setSetting(`prefs:${me.id}`, { ...prefs, theme });
  return json({ ok: true, theme });
}, { lab: "optional" });
route("PUT", "/lab/theme", async ({ me, body }) => {
  if (me.role !== "owner") deny("Only the PI can set the lab's default theme");
  const theme = String(body.theme || "");
  if (theme && !THEME_IDS.includes(theme)) return err("Unknown theme");
  await setSetting(`labtheme:${me.lab_id}`, { theme });
  return json({ ok: true, theme });
});
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/i;
route("PUT", "/me", async ({ me, body }) => {
  if ("full_name" in body) await sql`UPDATE members SET full_name = ${clean(String(body.full_name || "").trim().slice(0, 120))} WHERE id = ${me.id}`;
  if ("username" in body) {
    const u = String(body.username || "").trim().replace(/^@/, "");
    if (u && !USERNAME_RE.test(u)) return err("Usernames are 3–30 letters, numbers, dots, dashes or underscores, starting with a letter or number");
    if (u) {
      const [taken] = await sql`SELECT 1 FROM members WHERE lower(username) = lower(${u}) AND id <> ${me.id}`;
      if (taken) return err("That username is taken. Try another.", 409);
    }
    await sql`UPDATE members SET username = ${u || null}, show_as = CASE WHEN ${!u} THEN 'name' ELSE show_as END WHERE id = ${me.id}`;
  }
  if ("show_as" in body) {
    const s = body.show_as === "username" ? "username" : "name";
    const [m] = await sql`SELECT username FROM members WHERE id = ${me.id}`;
    if (s === "username" && !m?.username) return err("Choose a username first");
    await sql`UPDATE members SET show_as = ${s} WHERE id = ${me.id}`;
  }
  if (me.lab_id && "position" in body) {
    await sql`UPDATE lab_members SET position = ${clean(body.position)} WHERE lab_id = ${me.lab_id} AND member_id = ${me.id}`;
  }
  return json({ ok: true });
}, { lab: "optional" });

// --- dashboard ---
route("GET", "/dashboard", async ({ me }) => {
  const admin = can(me, "view_activity");
  const reviewer = can(me, "review_protocols");
  const myCounts = await sql`
    SELECT status, COUNT(*)::int AS n FROM protocols WHERE author_id = ${me.id} AND lab_id = ${me.lab_id} GROUP BY status`;
  const lowStock = await sql`
    SELECT id, name, quantity, unit, min_quantity, location FROM inventory_items
    WHERE lab_id = ${me.lab_id} AND min_quantity IS NOT NULL AND quantity <= min_quantity ORDER BY name LIMIT 20`;
  const expiring = await sql`
    SELECT id, name, expiry_date, location FROM inventory_items
    WHERE lab_id = ${me.lab_id} AND expiry_date IS NOT NULL AND expiry_date <= CURRENT_DATE + INTERVAL '30 days'
    ORDER BY expiry_date LIMIT 20`;
  const recent = admin
    ? await sql`
        SELECT l.*, m.full_name, m.email FROM activity_log l
        LEFT JOIN members m ON m.id = l.member_id
        WHERE l.lab_id = ${me.lab_id}
        ORDER BY l.created_at DESC LIMIT 15`
    : await sql`
        SELECT l.*, m.full_name, m.email FROM activity_log l
        LEFT JOIN members m ON m.id = l.member_id
        WHERE l.member_id = ${me.id} AND l.lab_id = ${me.lab_id} ORDER BY l.created_at DESC LIMIT 10`;
  const needsAttention = reviewer
    ? await sql`
        SELECT p.id, p.title, p.updated_at, m.full_name AS author_name, m.email AS author_email
        FROM protocols p JOIN members m ON m.id = p.author_id
        WHERE p.status = 'submitted' AND p.lab_id = ${me.lab_id} ORDER BY p.updated_at`
    : await sql`
        SELECT id, title, updated_at FROM protocols
        WHERE author_id = ${me.id} AND lab_id = ${me.lab_id} AND status = 'changes_requested' ORDER BY updated_at DESC`;
  let lab = null;
  if (admin || reviewer) {
    const [m] = await sql`SELECT COUNT(*)::int AS n FROM lab_members WHERE lab_id = ${me.lab_id} AND active`;
    const [p] = await sql`SELECT COUNT(*)::int AS n FROM protocols WHERE lab_id = ${me.lab_id} AND status <> 'archived'`;
    const [i] = await sql`SELECT COUNT(*)::int AS n FROM inventory_items WHERE lab_id = ${me.lab_id}`;
    const [a] = await sql`SELECT COUNT(*)::int AS n FROM activity_log WHERE lab_id = ${me.lab_id} AND created_at > NOW() - INTERVAL '7 days'`;
    lab = { members: m.n, protocols: p.n, items: i.n, activity7d: a.n };
  }
  return json({ myCounts, lowStock, expiring, recent, needsAttention, lab, reviewer });
});

// --- protocols ---
route("GET", "/protocols", async ({ me, query }) => {
  const status = query.get("status") || null;
  const scope = query.get("scope") || (seesAll(me) ? "all" : "mine"); // mine | library | all
  let rows;
  if (scope === "mine") {
    rows = await sql`
      SELECT p.id, p.title, p.project, p.experiment, p.status, p.version, p.updated_at,
             m.full_name AS author_name, m.email AS author_email
      FROM protocols p JOIN members m ON m.id = p.author_id
      WHERE p.lab_id = ${me.lab_id} AND p.author_id = ${me.id} AND (${status}::text IS NULL OR p.status = ${status})
      ORDER BY p.updated_at DESC`;
  } else if (scope === "library" || !seesAll(me)) {
    rows = await sql`
      SELECT p.id, p.title, p.project, p.experiment, p.status, p.version, p.updated_at,
             m.full_name AS author_name, m.email AS author_email
      FROM protocols p JOIN members m ON m.id = p.author_id
      WHERE p.lab_id = ${me.lab_id} AND p.status = 'approved'
      ORDER BY p.title`;
  } else {
    rows = await sql`
      SELECT p.id, p.title, p.project, p.experiment, p.status, p.version, p.updated_at,
             m.full_name AS author_name, m.email AS author_email
      FROM protocols p JOIN members m ON m.id = p.author_id
      WHERE p.lab_id = ${me.lab_id} AND (${status}::text IS NULL OR p.status = ${status})
      ORDER BY p.updated_at DESC`;
  }
  return json(rows);
});

// Keyword / phrase search across all sections of the protocols this person may see.
// Supports "exact phrases", OR, and -excluded words; also matches word beginnings and author names.
const PLAIN = (col) => `regexp_replace(coalesce(${col}, ''), '<[^>]+>|\\[\\[(image|video):\\d+\\]\\]|&nbsp;', ' ', 'g')`;
route("GET", "/protocols/search", async ({ me, query }) => {
  const q = String(query.get("q") || "").trim().slice(0, 200);
  if (q.length < 2) return json([]);
  const scope = query.get("scope") || "visible"; // mine | library | visible
  const all = seesAll(me);
  const like = `%${q.replace(/[%_\\]/g, (c) => "\\" + c).replace(/^"|"$/g, "")}%`;
  // Prefix query from the plain words (e.g. "centrif" finds centrifuge).
  // Excluded words (-word) stay excluded; phrases and OR are handled by websearch syntax.
  const tokens = q.toLowerCase().replace(/"[^"]*"/g, " ").split(/\s+/).filter((t) => t && t !== "or");
  const plus = tokens.filter((t) => !t.startsWith("-")).flatMap((t) => t.match(/[a-z0-9]+/g) || []);
  const minus = tokens.filter((t) => t.startsWith("-")).flatMap((t) => t.match(/[a-z0-9]+/g) || []);
  const advanced = /"|\bor\b/i.test(q);
  const prefix = plus.length && !advanced ? [...plus.map((w) => `${w}:*`), ...minus.map((w) => `!${w}`)].join(" & ") : null;
  const body = sql.raw(`${PLAIN("objective")} || ' ' || ${PLAIN("materials")} || ' ' || ${PLAIN("equipment")} || ' ' || ${PLAIN("steps")} || ' ' || ${PLAIN("safety")} || ' ' || ${PLAIN("notes")}`);
  const rows = await sql`
    WITH qq AS (SELECT websearch_to_tsquery('english', ${q}) AS ws,
                       CASE WHEN ${prefix}::text IS NULL THEN NULL ELSE to_tsquery('english', ${prefix}) END AS px)
    SELECT p.id, p.title, p.project, p.experiment, p.status, p.version, p.updated_at,
           m.full_name AS author_name, m.email AS author_email,
           ts_rank(p.search_vector, qq.ws) + 0.5 * COALESCE(ts_rank(p.search_vector, qq.px), 0) AS rank,
           ts_headline('english', ${body}, CASE WHEN numnode(qq.ws) > 0 THEN qq.ws ELSE qq.px END,
             'StartSel=⟦, StopSel=⟧, MaxWords=28, MinWords=10, MaxFragments=2, FragmentDelimiter= … ') AS snippet
    FROM protocols p JOIN members m ON m.id = p.author_id, qq
    WHERE p.lab_id = ${me.lab_id}
      AND (
        CASE ${scope}
          WHEN 'mine' THEN p.author_id = ${me.id}
          WHEN 'library' THEN p.status = 'approved'
          ELSE (${all} OR p.author_id = ${me.id} OR p.status = 'approved')
        END)
      AND (p.status <> 'archived' OR ${all} OR p.author_id = ${me.id})
      AND (
        (numnode(qq.ws) > 0 AND p.search_vector @@ qq.ws)
        OR (qq.px IS NOT NULL AND p.search_vector @@ qq.px)
        OR (${!minus.length && !advanced} AND (p.title ILIKE ${like} OR m.full_name ILIKE ${like} OR m.email ILIKE ${like}))
      )
    ORDER BY rank DESC, p.updated_at DESC
    LIMIT 100`;
  return json(rows);
});

route("POST", "/protocols", async ({ me, body }) => {
  if (!body.title?.trim()) return err("Title is required");
  const status = body.submit ? "submitted" : "draft";
  const [p] = await sql`
    INSERT INTO protocols (lab_id, title, project, experiment, objective, materials, equipment, steps, safety, notes, status, author_id)
    VALUES (${me.lab_id}, ${body.title.trim()}, ${clean(body.project)}, ${clean(body.experiment)}, ${clean(body.objective)},
            ${clean(body.materials)}, ${clean(body.equipment)}, ${clean(body.steps)}, ${clean(body.safety)},
            ${clean(body.notes)}, ${status}, ${me.id})
    RETURNING *`;
  await sql`
    INSERT INTO protocol_versions (protocol_id, version, snapshot, edited_by)
    VALUES (${p.id}, 1, ${JSON.stringify(p)}, ${me.id})`;
  await linkMedia(me, p);
  await log(me, status === "submitted" ? "protocol_submitted" : "protocol_created", "protocol", p.id, p.title);
  return json(p, 201);
});

route("GET", "/protocols/:id", async ({ me, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canView(me, p)) deny();
  const comments = await sql`
    SELECT c.*, m.full_name, m.email,
      (SELECT lm.role FROM lab_members lm WHERE lm.lab_id = ${me.lab_id} AND lm.member_id = c.author_id) AS role
    FROM protocol_comments c
    JOIN members m ON m.id = c.author_id
    WHERE c.protocol_id = ${p.id} ORDER BY c.created_at`;
  const versions = await sql`
    SELECT v.id, v.version, v.created_at, m.full_name, m.email FROM protocol_versions v
    JOIN members m ON m.id = v.edited_by
    WHERE v.protocol_id = ${p.id} ORDER BY v.version DESC`;
  return json({ ...p, comments, versions, can_edit: canEdit(me, p), can_review: can(me, "review_protocols") });
});

route("GET", "/protocols/:id/versions/:v", async ({ me, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canView(me, p)) deny();
  const [v] = await sql`
    SELECT * FROM protocol_versions WHERE protocol_id = ${p.id} AND version = ${Number(params.v)}`;
  if (!v) notFound();
  return json(v);
});

route("PUT", "/protocols/:id", async ({ me, body, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canEdit(me, p)) deny();
  if (p.status === "archived") return err("Archived protocols cannot be edited");
  const next = {};
  for (const f of PROTOCOL_FIELDS) next[f] = f in body ? clean(body[f]) : p[f];
  if (!next.title?.trim()) return err("Title is required");
  // A student editing an approved protocol sends it back for review.
  let status = p.status;
  const reviewer = can(me, "review_protocols");
  if (!reviewer && p.status === "approved") status = "submitted";
  if (body.submit && !reviewer) status = "submitted";
  const [u] = await sql`
    UPDATE protocols SET
      title = ${next.title}, project = ${next.project}, experiment = ${next.experiment},
      objective = ${next.objective}, materials = ${next.materials}, equipment = ${next.equipment},
      steps = ${next.steps}, safety = ${next.safety}, notes = ${next.notes},
      status = ${status}, version = version + 1, updated_at = NOW()
    WHERE id = ${p.id} RETURNING *`;
  await sql`
    INSERT INTO protocol_versions (protocol_id, version, snapshot, edited_by)
    VALUES (${u.id}, ${u.version}, ${JSON.stringify(u)}, ${me.id})`;
  await linkMedia(me, u);
  const by = p.author_id === me.id ? "" : ` (edited by ${me.full_name || me.email})`;
  await log(me, "protocol_edited", "protocol", u.id, `${u.title} → v${u.version}${by}`);
  if (status === "submitted" && p.status !== "submitted") {
    await log(me, "protocol_submitted", "protocol", u.id, u.title);
  }
  return json(u);
});

route("POST", "/protocols/:id/submit", async ({ me, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (p.author_id !== me.id && !can(me, "edit_protocols")) deny();
  if (!["draft", "changes_requested"].includes(p.status)) return err("Only drafts or protocols with requested changes can be submitted");
  await sql`UPDATE protocols SET status = 'submitted', updated_at = NOW() WHERE id = ${p.id}`;
  await log(me, "protocol_submitted", "protocol", p.id, p.title);
  return json({ ok: true });
});

route("POST", "/protocols/:id/review", async ({ me, body, params }) => {
  requirePerm(me, "review_protocols");
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  const decision = body.decision;
  if (!["approved", "changes_requested"].includes(decision)) return err("Decision must be approved or changes_requested");
  await sql`
    UPDATE protocols SET status = ${decision}, reviewed_by = ${me.id}, reviewed_at = NOW(), updated_at = NOW()
    WHERE id = ${p.id}`;
  const label = decision === "approved" ? "Approved" : "Changes requested";
  await sql`
    INSERT INTO protocol_comments (protocol_id, author_id, body, kind)
    VALUES (${p.id}, ${me.id}, ${`${label}${body.comment ? ": " + body.comment : ""}`}, 'review')`;
  await log(me, decision === "approved" ? "protocol_approved" : "protocol_changes_requested", "protocol", p.id,
    `${p.title} (${p.author_name || p.author_email})`);
  return json({ ok: true });
});

route("POST", "/protocols/:id/comments", async ({ me, body, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canView(me, p)) deny();
  if (!body.body?.trim()) return err("Comment is empty");
  const [c] = await sql`
    INSERT INTO protocol_comments (protocol_id, author_id, body) VALUES (${p.id}, ${me.id}, ${body.body.trim()})
    RETURNING *`;
  await log(me, "protocol_commented", "protocol", p.id, p.title);
  return json(c, 201);
});

route("POST", "/protocols/:id/archive", async ({ me, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canEdit(me, p)) deny();
  await sql`UPDATE protocols SET status = 'archived', updated_at = NOW() WHERE id = ${p.id}`;
  await log(me, "protocol_archived", "protocol", p.id, p.title);
  return json({ ok: true });
});

route("POST", "/protocols/:id/duplicate", async ({ me, params }) => {
  const p = await getProtocol(params.id, me.lab_id);
  if (!p) notFound();
  if (!canView(me, p)) deny();
  const [n] = await sql`
    INSERT INTO protocols (lab_id, title, project, experiment, objective, materials, equipment, steps, safety, notes, status, author_id)
    VALUES (${me.lab_id}, ${"Copy of " + p.title}, ${p.project}, ${p.experiment}, ${p.objective}, ${p.materials},
            ${p.equipment}, ${p.steps}, ${p.safety}, ${p.notes}, 'draft', ${me.id})
    RETURNING *`;
  await sql`
    INSERT INTO protocol_versions (protocol_id, version, snapshot, edited_by)
    VALUES (${n.id}, 1, ${JSON.stringify(n)}, ${me.id})`;
  await log(me, "protocol_created", "protocol", n.id, `${n.title} (from #${p.id})`);
  return json(n, 201);
});

// --- inventory ---
route("GET", "/inventory", async ({ me, query }) => {
  const q = query.get("q") ? `%${query.get("q")}%` : null;
  const category = query.get("category") || null;
  const rows = await sql`
    SELECT i.*, m.full_name AS updated_by_name FROM inventory_items i
    LEFT JOIN members m ON m.id = i.updated_by
    WHERE i.lab_id = ${me.lab_id} AND (${q}::text IS NULL OR i.name ILIKE ${q} OR i.catalog_number ILIKE ${q} OR i.location ILIKE ${q} OR i.supplier ILIKE ${q})
      AND (${category}::text IS NULL OR i.category = ${category})
    ORDER BY i.category, i.name`;
  return json(rows);
});

const ITEM_FIELDS = ["name", "category", "unit", "location", "supplier", "catalog_number", "lot_number", "cas_number", "expiry_date", "hazard", "notes"];

route("POST", "/inventory", async ({ me, body }) => {
  if (!body.name?.trim()) return err("Name is required");
  const [i] = await sql`
    INSERT INTO inventory_items (lab_id, name, category, quantity, unit, min_quantity, location, supplier, catalog_number,
      lot_number, cas_number, expiry_date, hazard, notes, created_by, updated_by)
    VALUES (${me.lab_id}, ${body.name.trim()}, ${clean(body.category) || "Other"}, ${num(body.quantity) ?? 0}, ${clean(body.unit)},
      ${num(body.min_quantity)}, ${clean(body.location)}, ${clean(body.supplier)}, ${clean(body.catalog_number)},
      ${clean(body.lot_number)}, ${clean(body.cas_number)}, ${clean(body.expiry_date)}, ${clean(body.hazard)},
      ${clean(body.notes)}, ${me.id}, ${me.id})
    RETURNING *`;
  await log(me, "inventory_added", "inventory", i.id, `${i.name} (${i.quantity} ${i.unit || ""})`.trim());
  return json(i, 201);
});

route("PUT", "/inventory/:id", async ({ me, body, params }) => {
  const [cur] = await sql`SELECT * FROM inventory_items WHERE id = ${params.id} AND lab_id = ${me.lab_id}`;
  if (!cur) notFound();
  const n = {};
  for (const f of ITEM_FIELDS) n[f] = f in body ? clean(body[f]) : cur[f];
  const minq = "min_quantity" in body ? num(body.min_quantity) : cur.min_quantity;
  if (!n.name?.trim()) return err("Name is required");
  const [i] = await sql`
    UPDATE inventory_items SET name = ${n.name}, category = ${n.category || "Other"}, unit = ${n.unit},
      min_quantity = ${minq}, location = ${n.location}, supplier = ${n.supplier}, catalog_number = ${n.catalog_number},
      lot_number = ${n.lot_number}, cas_number = ${n.cas_number}, expiry_date = ${n.expiry_date},
      hazard = ${n.hazard}, notes = ${n.notes}, updated_by = ${me.id}, updated_at = NOW()
    WHERE id = ${cur.id} RETURNING *`;
  await log(me, "inventory_edited", "inventory", i.id, i.name);
  return json(i);
});

route("POST", "/inventory/:id/adjust", async ({ me, body, params }) => {
  const change = num(body.change);
  if (!change) return err("Enter a non-zero amount");
  const [i] = await sql`
    UPDATE inventory_items SET quantity = quantity + ${change}, updated_by = ${me.id}, updated_at = NOW()
    WHERE id = ${params.id} AND lab_id = ${me.lab_id} RETURNING *`;
  if (!i) notFound();
  await sql`
    INSERT INTO inventory_transactions (item_id, member_id, change, reason)
    VALUES (${i.id}, ${me.id}, ${change}, ${clean(body.reason)})`;
  const verb = change < 0 ? "used" : "restocked";
  await log(me, change < 0 ? "inventory_used" : "inventory_restocked", "inventory", i.id,
    `${verb} ${Math.abs(change)} ${i.unit || ""} of ${i.name}${body.reason ? " — " + body.reason : ""}`.replace(/\s+/g, " "));
  return json(i);
});

route("GET", "/inventory/:id/transactions", async ({ me, params }) => {
  const rows = await sql`
    SELECT t.*, m.full_name, m.email FROM inventory_transactions t
    JOIN members m ON m.id = t.member_id
    JOIN inventory_items i ON i.id = t.item_id AND i.lab_id = ${me.lab_id}
    WHERE t.item_id = ${params.id} ORDER BY t.created_at DESC LIMIT 100`;
  return json(rows);
});

route("DELETE", "/inventory/:id", async ({ me, params }) => {
  requirePerm(me, "manage_inventory");
  const [i] = await sql`DELETE FROM inventory_items WHERE id = ${params.id} AND lab_id = ${me.lab_id} RETURNING name`;
  if (!i) notFound();
  await log(me, "inventory_removed", "inventory", params.id, i.name);
  return json({ ok: true });
});

// --- media ---
// Photos/videos in protocols and student-folder files share the lab's storage allowance.
async function storageFull(labId, adding) {
  const [lab] = await sql`SELECT storage_limit_mb FROM labs WHERE id = ${labId}`;
  if (lab?.storage_limit_mb == null) return null;
  const [{ used }] = await sql`
    SELECT (SELECT COALESCE(SUM(size), 0) FROM media WHERE lab_id = ${labId})
         + (SELECT COALESCE(SUM(size), 0) FROM student_files WHERE lab_id = ${labId}) AS used`;
  if (Number(used) + adding <= lab.storage_limit_mb * 1024 * 1024) return null;
  const cap = lab.storage_limit_mb >= 1024 ? lab.storage_limit_mb / 1024 + " GB" : lab.storage_limit_mb + " MB";
  return `Your lab has used its ${cap} of file storage. Ask the platform admin for more space.`;
}
route("POST", "/media", async ({ me, body }) => {
  const type = String(body.content_type || "");
  const kind = type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : null;
  if (!kind) return err("Only photos and videos can be added");
  const size = Number(body.size);
  if (!size || size <= 0) return err("Empty file");
  if (size > MEDIA_MAX[kind]) return err(kind === "image" ? "That photo is too large even after resizing (max 3 MB). Try a JPG." : "That video is too large (max 300 MB). Trim it or upload a shorter clip.");
  const chunks = Math.ceil(size / MEDIA_CHUNK);
  const full = await storageFull(me.lab_id, size);
  if (full) return err(full, 413);
  const [m] = await sql`
    INSERT INTO media (lab_id, owner_id, filename, content_type, kind, size, chunk_size, chunks)
    VALUES (${me.lab_id}, ${me.id}, ${String(body.filename || kind).slice(0, 200)}, ${type}, ${kind}, ${size}, ${MEDIA_CHUNK}, ${chunks})
    RETURNING *`;
  return json(m, 201);
});

route("PUT", "/media/:id/chunks/:n", async ({ me, params, req }) => {
  const [m] = await sql`SELECT * FROM media WHERE id = ${params.id}`;
  if (!m) notFound();
  if (m.owner_id !== me.id) deny();
  if (m.complete) return err("Upload already finished");
  const n = Number(params.n);
  if (!Number.isInteger(n) || n < 0 || n >= m.chunks) return err("Bad chunk number");
  const buf = await req.arrayBuffer();
  const expected = n === m.chunks - 1 ? Number(m.size) - n * m.chunk_size : m.chunk_size;
  if (buf.byteLength !== expected) return err(`Chunk ${n} should be ${expected} bytes, got ${buf.byteLength}`);
  await mediaStore().set(`${m.id}/${n}`, buf);
  return json({ ok: true });
});

route("POST", "/media/:id/complete", async ({ me, params }) => {
  const [m] = await sql`SELECT * FROM media WHERE id = ${params.id}`;
  if (!m) notFound();
  if (m.owner_id !== me.id) deny();
  const { blobs } = await mediaStore().list({ prefix: `${m.id}/` });
  if (blobs.length !== m.chunks) return err(`Upload incomplete (${blobs.length}/${m.chunks} parts)`);
  await sql`UPDATE media SET complete = TRUE WHERE id = ${m.id}`;
  await log(me, "media_uploaded", "media", m.id, `${m.kind}: ${m.filename}`);
  return json({ id: m.id, kind: m.kind, token: `[[${m.kind}:${m.id}]]` });
});

async function canViewMedia(user, m) {
  const me = inLab(user, m.lab_id);
  if (!me) return false; // not a member of the lab that owns this file
  if (m.owner_id === me.id) return true;
  if (m.notebook_entry_id) { // photos in a notebook follow the notebook's privacy
    const [e] = await sql`SELECT student_id FROM notebook_entries WHERE id = ${m.notebook_entry_id} AND lab_id = ${m.lab_id}`;
    return !!e && (await canOpenNotebook(me, e.student_id));
  }
  if (seesAll(me)) return true;
  if (m.protocol_id) {
    const p = await getProtocol(m.protocol_id, m.lab_id);
    if (p && canView(me, p)) return true;
  }
  // Also visible wherever it appears in an approved protocol (e.g. a duplicated protocol).
  const token = `%[[${m.kind}:${m.id}]]%`;
  const src = `%/api/media/${m.id}"%`;
  const [hit] = await sql`
    SELECT 1 FROM protocols WHERE status = 'approved' AND lab_id = ${m.lab_id}
      AND (concat_ws(' ', objective, materials, equipment, steps, safety, notes) LIKE ${token}
        OR concat_ws(' ', objective, materials, equipment, steps, safety, notes) LIKE ${src}) LIMIT 1`;
  return !!hit;
}

// Streams a file with HTTP Range support so videos can play and seek.
async function serveMedia(me, id, req) {
  const [m] = await sql`SELECT * FROM media WHERE id = ${id}`;
  if (!m || !m.complete) notFound();
  if (!(await canViewMedia(me, m))) deny();
  const size = Number(m.size), cs = m.chunk_size;
  let start = 0, end = size - 1, partial = false;
  const range = req.headers.get("range");
  const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (match) {
    partial = true;
    if (match[1] === "") { start = Math.max(0, size - Number(match[2])); }
    else { start = Number(match[1]); if (match[2] !== "") end = Math.min(Number(match[2]), size - 1); }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
  }
  // Never send more than one stored chunk per response.
  const chunk = Math.floor(start / cs);
  const chunkEnd = Math.min((chunk + 1) * cs, size) - 1;
  if (end > chunkEnd) { end = chunkEnd; partial = true; }
  const data = await mediaStore().get(`${m.id}/${chunk}`, { type: "arrayBuffer" });
  if (!data) notFound();
  const body = data.slice(start - chunk * cs, end - chunk * cs + 1);
  const headers = {
    "Content-Type": m.content_type,
    "Content-Length": String(body.byteLength),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=86400",
    "Content-Disposition": `inline; filename="${m.filename.replace(/[^\w.\- ]/g, "_")}"`,
  };
  if (partial) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: partial ? 206 : 200, headers });
}
route("GET", "/media/:id", async ({ me, params, req }) => serveMedia(me, params.id, req), { lab: false });

// --- activity ---
route("GET", "/activity", async ({ me, query }) => {
  const limit = Math.min(Number(query.get("limit")) || 100, 500);
  const member = can(me, "view_activity") ? query.get("member") || null : me.id;
  const since = query.get("since") || null;
  const rows = await sql`
    SELECT l.*, m.full_name, m.email FROM activity_log l
    LEFT JOIN members m ON m.id = l.member_id
    WHERE l.lab_id = ${me.lab_id} AND (${member}::text IS NULL OR l.member_id = ${member})
      AND (${since}::date IS NULL OR l.created_at >= ${since}::date)
    ORDER BY l.created_at DESC LIMIT ${limit}`;
  return json(rows);
});

// --- members of the current lab ---
route("GET", "/members", async ({ me }) => {
  if (!can(me, "manage_members") && !can(me, "view_activity")) deny();
  const rows = await sql`
    SELECT m.id, m.email, m.full_name, m.last_seen, m.created_at,
      lm.role, lm.permissions, lm.position, lm.start_date, lm.active, lm.joined_at,
      (SELECT COUNT(*)::int FROM protocols p WHERE p.lab_id = lm.lab_id AND p.author_id = m.id AND p.status <> 'archived') AS protocol_count,
      (SELECT COUNT(*)::int FROM protocols p WHERE p.lab_id = lm.lab_id AND p.author_id = m.id AND p.status = 'approved') AS approved_count,
      (SELECT COUNT(*)::int FROM activity_log l WHERE l.lab_id = lm.lab_id AND l.member_id = m.id AND l.created_at > NOW() - INTERVAL '30 days') AS activity_30d,
      (SELECT MAX(l.created_at) FROM activity_log l WHERE l.lab_id = lm.lab_id AND l.member_id = m.id) AS last_activity
    FROM lab_members lm JOIN members m ON m.id = lm.member_id
    WHERE lm.lab_id = ${me.lab_id}
    ORDER BY lm.active DESC, (lm.role = 'owner') DESC, (lm.role = 'admin') DESC, m.full_name NULLS LAST, m.email`;
  return json(rows);
});

route("PUT", "/members/:id", async ({ me, body, params }) => {
  requirePerm(me, "manage_members");
  const [cur] = await sql`
    SELECT lm.*, m.full_name, m.email FROM lab_members lm JOIN members m ON m.id = lm.member_id
    WHERE lm.lab_id = ${me.lab_id} AND lm.member_id = ${params.id}`;
  if (!cur) notFound();
  const owner = isOwner(me);
  const self = cur.member_id === me.id;
  // Only the owner can change roles/permissions or touch other admins.
  if (!owner && cur.role !== "student") deny("Only the lab owner can change admin accounts");
  if (cur.role === "owner" && !self) deny("The owner account can't be changed");
  let role = cur.role, permissions = cur.permissions;
  if (owner && !self) {
    if (["admin", "student"].includes(body.role)) role = body.role;
    if ("permissions" in body) permissions = cleanPerms(body.permissions);
    if (role === "student") permissions = [];
  }
  const active = self ? cur.active : typeof body.active === "boolean" ? body.active : cur.active;
  if (owner && "full_name" in body && !self) {
    await sql`UPDATE members SET full_name = ${clean(body.full_name)} WHERE id = ${cur.member_id} AND full_name IS NULL`;
  }
  const [m] = await sql`
    UPDATE lab_members SET
      position = ${"position" in body ? clean(body.position) : cur.position},
      start_date = ${"start_date" in body ? clean(body.start_date) : cur.start_date},
      role = ${role}, permissions = ${permissions}, active = ${active}
    WHERE lab_id = ${me.lab_id} AND member_id = ${cur.member_id} RETURNING *`;
  const who = cur.full_name || cur.email;
  const permNote = m.role === "admin" ? ` [${m.permissions.join(", ") || "no permissions"}]` : "";
  await log(me, "member_updated", "member", cur.member_id, `${who}: ${m.role}${permNote}${m.active ? "" : ", removed from lab"}`);
  return json({ ...m, id: cur.member_id, email: cur.email, full_name: cur.full_name });
});

// --- invitations (owner: students & admins; manage_members: students) ---
const joinLink = (req, lab, email) => {
  const u = new URL("/join", req.url);
  u.searchParams.set("lab", lab.slug);
  u.searchParams.set("email", email);
  return u.href;
};
route("GET", "/access-grants", async ({ me, req }) => {
  if (!isOwner(me) && !can(me, "manage_members")) deny();
  const grants = await sql`SELECT * FROM access_grants WHERE lab_id = ${me.lab_id} ORDER BY created_at DESC`;
  return json({ grants: grants.map((g) => ({ ...g, link: joinLink(req, me.lab, g.email) })), permissions: PERMISSIONS });
});
route("POST", "/access-grants", async ({ me, body, req }) => {
  const role = body.role === "admin" ? "admin" : "student";
  if (role === "admin") requireOwner(me);
  else if (!isOwner(me) && !can(me, "manage_members")) deny();
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err("Enter a valid email");
  const perms = role === "admin" ? cleanPerms(body.permissions) : [];
  const [existing] = await sql`SELECT * FROM members WHERE email = ${email}`;
  const link = joinLink(req, me.lab, email);
  if (existing) {
    const [lm] = await sql`SELECT role FROM lab_members WHERE lab_id = ${me.lab_id} AND member_id = ${existing.id}`;
    if (lm?.role === "owner") return err("That's the lab owner's account");
    await sql`
      INSERT INTO lab_members (lab_id, member_id, role, permissions, active) VALUES (${me.lab_id}, ${existing.id}, ${role}, ${perms}, TRUE)
      ON CONFLICT (lab_id, member_id) DO UPDATE SET role = EXCLUDED.role, permissions = EXCLUDED.permissions, active = TRUE`;
    await log(me, "member_added", "member", existing.id, `${existing.full_name || email} as ${role}${role === "admin" ? ` [${perms.join(", ") || "no permissions"}]` : ""}`);
    return json({ applied: true, link });
  }
  const [g] = await sql`
    INSERT INTO access_grants (lab_id, email, role, permissions, created_by) VALUES (${me.lab_id}, ${email}, ${role}, ${perms}, ${me.id})
    ON CONFLICT (lab_id, email) DO UPDATE SET role = EXCLUDED.role, permissions = EXCLUDED.permissions, created_by = EXCLUDED.created_by, created_at = NOW()
    RETURNING *`;
  await log(me, "member_invited", "member", null, `${email} as ${role}`);
  return json({ applied: false, grant: g, link }, 201);
});
route("DELETE", "/access-grants/:email", async ({ me, params }) => {
  if (!isOwner(me) && !can(me, "manage_members")) deny();
  await sql`DELETE FROM access_grants WHERE lab_id = ${me.lab_id} AND email = ${params.email.toLowerCase()}`;
  return json({ ok: true });
});

// --- labs: public info, requests, settings ---
route("GET", "/public/labs/:slug", async ({ params }) => {
  const [lab] = await sql`SELECT name, slug, institution, department FROM labs WHERE slug = ${params.slug} AND status = 'active'`;
  if (!lab) notFound();
  return json(lab);
}, { public: true });

route("POST", "/labs/requests", async ({ me, body }) => {
  const name = String(body.name || "").trim();
  const slug = slugify(body.slug || name);
  if (name.length < 3) return err("Give your lab a name");
  if (!SLUG_RE.test(slug)) return err("The short name must be 3–40 letters, numbers or dashes");
  if (!String(body.institution || "").trim()) return err("Add your institution");
  if (!body.agree) return err("Please confirm the platform terms");
  const [pending] = await sql`SELECT COUNT(*)::int AS n FROM labs WHERE requested_by = ${me.id} AND status = 'pending'`;
  if (pending.n >= 2) return err("You already have a request waiting for approval");
  const [taken] = await sql`SELECT 1 FROM labs WHERE slug = ${slug}`;
  if (taken) return err(`The short name "${slug}" is taken — try another`);
  const [lab] = await sql`
    INSERT INTO labs (slug, name, institution, department, website, status, requested_by, request_note)
    VALUES (${slug}, ${name}, ${clean(body.institution)}, ${clean(body.department)}, ${clean(body.website)}, 'pending', ${me.id}, ${clean(body.note)})
    RETURNING *`;
  await log(me, "lab_requested", "lab", lab.id, `${name} (${lab.institution || ""})`, lab.id);
  return json(lab, 201);
}, { lab: false });

route("GET", "/lab", async ({ me }) => {
  const [lab] = await sql`SELECT * FROM labs WHERE id = ${me.lab_id}`;
  const [{ used }] = await sql`SELECT ((SELECT COALESCE(SUM(size), 0) FROM media WHERE lab_id = ${me.lab_id})
    + (SELECT COALESCE(SUM(size), 0) FROM student_files WHERE lab_id = ${me.lab_id}))::float AS used`;
  const [{ ai }] = await sql`SELECT COUNT(*)::int AS ai FROM ai_jobs WHERE lab_id = ${me.lab_id} AND created_at >= date_trunc('month', NOW())`;
  return json({ ...lab, storage_used_mb: Math.round(used / 1024 / 1024), ai_used_this_month: ai });
});

route("PUT", "/lab", async ({ me, body }) => {
  requireOwner(me);
  const [cur] = await sql`SELECT * FROM labs WHERE id = ${me.lab_id}`;
  const name = "name" in body ? String(body.name || "").trim() : cur.name;
  const slug = "slug" in body ? slugify(body.slug) : cur.slug;
  if (name.length < 3) return err("Give your lab a name");
  if (!SLUG_RE.test(slug)) return err("The short name must be 3–40 letters, numbers or dashes");
  if (slug !== cur.slug) {
    const [taken] = await sql`SELECT 1 FROM labs WHERE slug = ${slug} AND id <> ${cur.id}`;
    if (taken) return err(`The short name "${slug}" is taken — try another`);
  }
  const [lab] = await sql`
    UPDATE labs SET name = ${name}, slug = ${slug},
      institution = ${"institution" in body ? clean(body.institution) : cur.institution},
      department = ${"department" in body ? clean(body.department) : cur.department},
      website = ${"website" in body ? clean(body.website) : cur.website}
    WHERE id = ${cur.id} RETURNING *`;
  await log(me, "lab_updated", "lab", lab.id, `${lab.name} (${lab.slug})`);
  return json(lab);
});

// Permanently delete a lab and everything in it (owner only; must type the short name).
async function deleteLabFiles(labId) {
  const store = mediaStore();
  const files = await sql`SELECT id, chunks FROM media WHERE lab_id = ${labId}`;
  const keys = files.flatMap((m) => Array.from({ length: m.chunks }, (_, n) => `${m.id}/${n}`));
  for (let i = 0; i < keys.length; i += 25) await Promise.all(keys.slice(i, i + 25).map((k) => store.delete(k).catch(() => {})));
  const sfStore = studentStore();
  const sf = await sql`SELECT id, chunks FROM student_files WHERE lab_id = ${labId}`;
  const sfKeys = sf.flatMap((f) => Array.from({ length: f.chunks }, (_, n) => `${f.id}/${n}`));
  for (let i = 0; i < sfKeys.length; i += 25) await Promise.all(sfKeys.slice(i, i + 25).map((k) => sfStore.delete(k).catch(() => {})));
}
route("DELETE", "/lab", async ({ me, body }) => {
  requireOwner(me);
  if (String(body.confirm || "").trim() !== me.lab.slug) return err(`Type the lab's short name (${me.lab.slug}) to confirm`);
  const g = await getSetting(gkey(me.lab_id));
  if (g?.refresh_token) {
    try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(g.refresh_token)}`, { method: "POST" }); } catch { /* ignore */ }
  }
  await deleteLabFiles(me.lab_id);
  await sql`DELETE FROM app_settings WHERE key = ${gkey(me.lab_id)}`;
  await sql`DELETE FROM app_settings WHERE key = ${`labtheme:${me.lab_id}`}`;
  await sql`DELETE FROM labs WHERE id = ${me.lab_id}`; // cascades to members, protocols, inventory, activity, files, invites
  await log({ id: me.id }, "lab_deleted", "lab", me.lab_id, me.lab.name, null);
  return json({ ok: true });
});

// Delete your own account: sign-in, tenure record, memberships. Lab work stays with the lab as "Former member".
route("DELETE", "/me", async ({ me, body }) => {
  if (String(body.confirm || "").trim().toLowerCase() !== me.email) return err("Type your email address to confirm");
  const [owns] = await sql`SELECT l.name FROM lab_members lm JOIN labs l ON l.id = lm.lab_id
                           WHERE lm.member_id = ${me.id} AND lm.role = 'owner' LIMIT 1`;
  if (owns) return err(`You own "${owns.name}". Delete that lab in Lab settings first (or download its backup and then delete it).`);
  await sql`DELETE FROM pi_activities WHERE owner_id = ${me.id}`;
  await sql`DELETE FROM tenure_logs WHERE owner_id = ${me.id}`;
  await sql`DELETE FROM tenure_reports WHERE owner_id = ${me.id}`;
  await sql`DELETE FROM tenure_suggestions WHERE owner_id = ${me.id}`;
  await sql`DELETE FROM tenure_checks WHERE owner_id = ${me.id}`;
  await setSetting(tkey(me.id), {});
  await sql`DELETE FROM app_settings WHERE key = ${`prefs:${me.id}`}`;
  await sql`DELETE FROM ai_jobs WHERE owner_id = ${me.id}`;
  await sql`DELETE FROM access_grants WHERE email = ${me.email}`;
  await sql`DELETE FROM lab_members WHERE member_id = ${me.id}`;
  await sql`UPDATE labs SET requested_by = NULL WHERE requested_by = ${me.id} AND status <> 'active'`;
  await sql`UPDATE members SET email = ${`deleted+${me.id}@deleted.invalid`}, full_name = 'Former member', active = FALSE, last_seen = NULL
            WHERE id = ${me.id}`;
  try { await identityAdmin.deleteUser(me.id); } catch (e) { console.error("Identity delete failed", e.message); }
  return json({ ok: true });
}, { lab: false });

// --- platform admin (people listed in ADMIN_EMAILS) ---
route("GET", "/platform/labs", async ({ me }) => {
  requirePlatformAdmin(me);
  const labs = await sql`
    SELECT l.*, r.email AS requester_email, r.full_name AS requester_name,
      (SELECT COUNT(*)::int FROM lab_members lm WHERE lm.lab_id = l.id AND lm.active) AS members,
      ((SELECT COALESCE(SUM(size), 0) FROM media md WHERE md.lab_id = l.id)
        + (SELECT COALESCE(SUM(size), 0) FROM student_files sf WHERE sf.lab_id = l.id))::float AS storage_bytes,
      (SELECT COUNT(*)::int FROM ai_jobs j WHERE j.lab_id = l.id AND j.created_at >= date_trunc('month', NOW())) AS ai_this_month,
      (SELECT string_agg(m.email, ', ') FROM lab_members lm JOIN members m ON m.id = lm.member_id WHERE lm.lab_id = l.id AND lm.role = 'owner') AS owners
    FROM labs l LEFT JOIN members r ON r.id = l.requested_by
    ORDER BY (l.status = 'pending') DESC, l.created_at DESC`;
  return json(labs);
}, { lab: false });

route("POST", "/platform/labs/:id/:action", async ({ me, params, body }) => {
  requirePlatformAdmin(me);
  const [lab] = await sql`SELECT * FROM labs WHERE id = ${params.id}`;
  if (!lab) notFound();
  const action = params.action;
  if (action === "approve") {
    if (!["pending", "rejected"].includes(lab.status)) return err("Only pending requests can be approved");
    await sql`
      UPDATE labs SET status = 'active', decided_at = NOW(), decided_by = ${me.id}, decision_note = ${clean(body.note)},
        storage_limit_mb = COALESCE(storage_limit_mb, ${DEFAULT_LIMITS.storage_limit_mb}),
        ai_monthly_limit = COALESCE(ai_monthly_limit, ${DEFAULT_LIMITS.ai_monthly_limit})
      WHERE id = ${lab.id}`;
    if (lab.requested_by) {
      await sql`
        INSERT INTO lab_members (lab_id, member_id, role, permissions, active) VALUES (${lab.id}, ${lab.requested_by}, 'owner', '{}', TRUE)
        ON CONFLICT (lab_id, member_id) DO UPDATE SET role = 'owner', active = TRUE`;
    }
  } else if (action === "reject") {
    if (lab.status !== "pending") return err("Only pending requests can be declined");
    await sql`UPDATE labs SET status = 'rejected', decided_at = NOW(), decided_by = ${me.id}, decision_note = ${clean(body.note)} WHERE id = ${lab.id}`;
  } else if (action === "suspend") {
    await sql`UPDATE labs SET status = 'suspended', decided_at = NOW(), decided_by = ${me.id}, decision_note = ${clean(body.note)} WHERE id = ${lab.id}`;
  } else if (action === "reactivate") {
    await sql`UPDATE labs SET status = 'active', decided_at = NOW(), decided_by = ${me.id} WHERE id = ${lab.id}`;
  } else if (action === "limits") {
    const lim = (v) => (v === null || v === "" || v === undefined ? null : Math.max(0, Math.round(Number(v))));
    await sql`UPDATE labs SET storage_limit_mb = ${lim(body.storage_limit_mb)}, ai_monthly_limit = ${lim(body.ai_monthly_limit)} WHERE id = ${lab.id}`;
  } else return err("Unknown action");
  await log(me, `lab_${action}`, "lab", lab.id, `${lab.name}${body.note ? " — " + body.note : ""}`, lab.id);
  const [updated] = await sql`SELECT * FROM labs WHERE id = ${lab.id}`;
  return json(updated);
}, { lab: false });

// --- full backup (owner only) ---
route("GET", "/backup", async ({ me }) => {
  requireOwner(me);
  const data = await exportAll(me.lab_id);
  await log(me, "backup_downloaded", null, null, "Full lab data backup");
  return json(data);
});

// --- Google Drive backup (owner only) ---
const driveRedirect = (req) => new URL("/api/drive/callback", req.url).href;
const gkey = (labId) => `google:${labId}`;
route("GET", "/drive", async ({ me, req }) => {
  requireOwner(me);
  const g = (await getSetting(gkey(me.lab_id))) || {};
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM media WHERE lab_id = ${me.lab_id} AND complete AND drive_file_id IS NULL`;
  return json({
    has_credentials: !!(g.client_id && g.client_secret), client_id: g.client_id || "",
    connected: !!g.refresh_token, email: g.email || null, folder_link: g.folder_link || null,
    last_run: g.last_run || null, last_status: g.last_status || null, last_ok: g.last_ok ?? null,
    last_file_link: g.last_file_link || null, running: !!g.running_since && Date.now() - Date.parse(g.running_since) < 16 * 60 * 1000,
    media_pending: n, redirect_uri: driveRedirect(req),
  });
});
route("PUT", "/drive/credentials", async ({ me, body }) => {
  requireOwner(me);
  const client_id = String(body.client_id || "").trim(), client_secret = String(body.client_secret || "").trim();
  if (!/\.apps\.googleusercontent\.com$/.test(client_id)) return err("The Client ID should end in .apps.googleusercontent.com");
  if (client_secret.length < 10) return err("Paste the Client secret too");
  const g = (await getSetting(gkey(me.lab_id))) || {};
  await setSetting(gkey(me.lab_id), { ...g, client_id, client_secret, refresh_token: g.client_id === client_id ? g.refresh_token : null });
  await log(me, "drive_settings", null, null, "Saved Google Drive app credentials");
  return json({ ok: true });
});
route("POST", "/drive/connect", async ({ me, req }) => {
  requireOwner(me);
  const g = await getSetting(gkey(me.lab_id));
  if (!g?.client_id) return err("Save your Google Client ID and secret first");
  const state = `${me.lab_id}.${crypto.randomUUID()}`;
  await patchSetting(gkey(me.lab_id), { oauth_state: state, oauth_state_at: Date.now() });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: g.client_id, redirect_uri: driveRedirect(req), response_type: "code", scope: DRIVE_SCOPE,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state,
  }).toString();
  return json({ url: url.href });
});
route("GET", "/drive/callback", async ({ me: user, req, query }) => {
  if (String(query.get("state") || "").endsWith(".mail")) return mailCallback(user, req, query);
  const back = (q) => Response.redirect(new URL(`/lab-settings?${q}`, req.url).href, 302);
  try {
    const labId = Number(String(query.get("state") || "").split(".")[0]);
    const me = inLab(user, labId);
    if (!me) return back("drive_error=expired");
    requireOwner(me);
    const g = (await getSetting(gkey(labId))) || {};
    if (query.get("error")) return back(`drive_error=${encodeURIComponent(query.get("error"))}`);
    if (!g.oauth_state || query.get("state") !== g.oauth_state || Date.now() - g.oauth_state_at > 15 * 60 * 1000) {
      return back("drive_error=expired");
    }
    const tokens = await exchangeCode(g, query.get("code"), driveRedirect(req));
    if (!tokens.refresh_token) return back("drive_error=no_refresh_token");
    const next = { ...g, refresh_token: tokens.refresh_token, oauth_state: null };
    const token = await googleAccessToken(next);
    const gUser = await driveUser(token);
    const folder = await createFolder(token, `${me.lab.name} Backups`);
    const mediaFolder = await createFolder(token, "Photos & videos", folder.id);
    await sql`UPDATE media SET drive_file_id = NULL WHERE lab_id = ${labId}`;
    await setSetting(gkey(labId), { ...next, email: gUser?.emailAddress || null, folder_id: folder.id, media_folder_id: mediaFolder.id,
      folder_link: `https://drive.google.com/drive/folders/${folder.id}` });
    await log(me, "drive_connected", null, null, `Google Drive backup connected (${gUser?.emailAddress || "account"})`);
    await triggerBackgroundBackup(new URL(req.url).origin, labId);
    return back("drive=connected");
  } catch (e) {
    console.error(e);
    return back(`drive_error=${encodeURIComponent(e.message || "failed")}`);
  }
}, { lab: false });
route("POST", "/drive/run", async ({ me, req }) => {
  requireOwner(me);
  const g = await getSetting(gkey(me.lab_id));
  if (!g?.refresh_token) return err("Connect Google Drive first");
  await triggerBackgroundBackup(new URL(req.url).origin, me.lab_id);
  await log(me, "drive_backup_started", null, null, "Started a Google Drive backup");
  return json({ ok: true });
});
route("POST", "/drive/disconnect", async ({ me }) => {
  requireOwner(me);
  const g = (await getSetting(gkey(me.lab_id))) || {};
  if (g.refresh_token) {
    try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(g.refresh_token)}`, { method: "POST" }); } catch { /* ignore */ }
  }
  await setSetting(gkey(me.lab_id), { client_id: g.client_id, client_secret: g.client_secret });
  await log(me, "drive_disconnected", null, null, "Google Drive backup disconnected");
  return json({ ok: true });
});

// --- PI activities (tenure & promotion; admin only, private to owner) ---
const PI_CATEGORIES = ["publication", "grant", "teaching", "service", "mentoring", "presentation", "award", "outreach", "other"];

route("GET", "/pi-activities", async ({ me, query }) => {
  requirePerm(me, "tenure");
  const category = query.get("category") || null;
  const year = query.get("year") ? Number(query.get("year")) : null;
  const rows = await sql`
    SELECT * FROM pi_activities
    WHERE owner_id = ${me.id}
      AND (${category}::text IS NULL OR category = ${category})
      AND (${year}::int IS NULL OR EXTRACT(YEAR FROM COALESCE(start_date, created_at::date)) = ${year})
    ORDER BY COALESCE(start_date, created_at::date) DESC, id DESC`;
  return json(rows);
}, { lab: false });

route("GET", "/pi-activities/summary", async ({ me }) => {
  requirePerm(me, "tenure");
  const byYear = await sql`
    SELECT EXTRACT(YEAR FROM COALESCE(start_date, created_at::date))::int AS year, category,
           COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::float AS amount
    FROM pi_activities WHERE owner_id = ${me.id}
    GROUP BY 1, 2 ORDER BY 1 DESC, 2`;
  const [mentees] = await sql`
    SELECT COUNT(DISTINCT s.member_id)::int AS n FROM lab_members o
    JOIN lab_members s ON s.lab_id = o.lab_id AND s.role = 'student' AND s.active
    WHERE o.member_id = ${me.id} AND o.role = 'owner'`;
  const [approved] = await sql`
    SELECT COUNT(*)::int AS n FROM protocols p JOIN lab_members o ON o.lab_id = p.lab_id AND o.member_id = ${me.id} AND o.role = 'owner'
    WHERE p.status = 'approved'`;
  return json({ byYear, labStats: { mentees: mentees.n, approvedProtocols: approved.n } });
}, { lab: false });

// Dossier areas: every entry sits under Teaching, Research or Service.
const AREAS = ["teaching", "research", "service"];
const defaultArea = (c) => (["teaching", "mentoring"].includes(c) ? "teaching" : ["service", "outreach"].includes(c) ? "service" : "research");
const piValues = (b) => {
  if (!PI_CATEGORIES.includes(b.category)) throw new HttpError(400, "Pick a category");
  if (!b.title?.trim()) throw new HttpError(400, "Title is required");
  return {
    area: AREAS.includes(b.area) ? b.area : defaultArea(b.category),
    category: b.category, title: b.title.trim(), details: clean(b.details), role: clean(b.role),
    start_date: clean(b.start_date), end_date: clean(b.end_date), amount: num(b.amount),
    status: clean(b.status), link: clean(b.link),
  };
};

route("POST", "/pi-activities", async ({ me, body }) => {
  requirePerm(me, "tenure");
  const v = piValues(body);
  const [a] = await sql`
    INSERT INTO pi_activities (owner_id, area, category, title, details, role, start_date, end_date, amount, status, link)
    VALUES (${me.id}, ${v.area}, ${v.category}, ${v.title}, ${v.details}, ${v.role}, ${v.start_date}, ${v.end_date},
            ${v.amount}, ${v.status}, ${v.link})
    RETURNING *`;
  return json(a, 201);
}, { lab: false });

route("PUT", "/pi-activities/:id", async ({ me, body, params }) => {
  requirePerm(me, "tenure");
  const v = piValues(body);
  const [a] = await sql`
    UPDATE pi_activities SET area = ${v.area}, category = ${v.category}, title = ${v.title}, details = ${v.details}, role = ${v.role},
      start_date = ${v.start_date}, end_date = ${v.end_date}, amount = ${v.amount}, status = ${v.status},
      link = ${v.link}, updated_at = NOW()
    WHERE id = ${params.id} AND owner_id = ${me.id} RETURNING *`;
  if (!a) notFound();
  return json(a);
}, { lab: false });

route("POST", "/pi-activities/bulk", async ({ me, body }) => {
  requirePerm(me, "tenure");
  const items = Array.isArray(body.items) ? body.items.slice(0, 1000) : [];
  if (!items.length) return err("Nothing selected");
  let added = 0;
  for (const it of items) {
    let v;
    try { v = piValues(it); } catch { continue; }
    await sql`
      INSERT INTO pi_activities (owner_id, area, category, title, details, role, start_date, end_date, amount, status, link)
      VALUES (${me.id}, ${v.area}, ${v.category}, ${v.title}, ${v.details}, ${v.role}, ${v.start_date}, ${v.end_date}, ${v.amount}, ${v.status}, ${v.link})`;
    added++;
  }
  return json({ added });
}, { lab: false });

// Lab's monthly AI allowance (shared by tenure import and protocol drafting).
async function checkAiLimit(me) {
  const labId = me.lab_id || (await homeLab(me.id));
  if (!labId) return null;
  const [lab] = await sql`SELECT ai_monthly_limit FROM labs WHERE id = ${labId}`;
  if (!lab || lab.ai_monthly_limit == null) return null;
  const [{ n }] = await sql`SELECT (
      (SELECT COUNT(*) FROM ai_jobs WHERE lab_id = ${labId} AND created_at >= date_trunc('month', NOW()))
    + (SELECT COUNT(*) FROM tenure_reports WHERE lab_id = ${labId} AND use_ai AND created_at >= date_trunc('month', NOW()))
    + (SELECT COUNT(*) FROM tenure_checks WHERE lab_id = ${labId} AND created_at >= date_trunc('month', NOW())))::int AS n`;
  return n >= lab.ai_monthly_limit
    ? err(`Your lab has used its ${lab.ai_monthly_limit} AI requests for this month. They reset on the 1st, or ask the platform admin for more.`, 429)
    : null;
}
async function startAiJob(req, jobId) {
  const res = await fetch(new URL("/.netlify/functions/tenure-ai", req.url), {
    method: "POST", headers: { "x-labhub-secret": await internalSecret(), "Content-Type": "application/json" },
    body: JSON.stringify({ jobId }),
  });
  return res.status < 400;
}

// --- AI protocol drafting (lab owner and admins only, never students) ---
const requireLabAdmin = (me) => { if (me.role === "student") deny("AI protocol drafting is for lab admins"); };
route("POST", "/protocol-ai/jobs", async ({ me, body, req }) => {
  requireLabAdmin(me);
  const files = Array.isArray(body.files) ? body.files.slice(0, 8) : [];
  const text = typeof body.text === "string" ? body.text.slice(0, 200000) : "";
  const instructions = typeof body.instructions === "string" ? body.instructions.slice(0, 4000) : "";
  const clean = [];
  let bytes = 0;
  for (const f of files) {
    if (f?.kind === "pdf" && typeof f.data === "string") clean.push({ kind: "pdf", name: String(f.name || "").slice(0, 200), data: f.data });
    else if (f?.kind === "image" && typeof f.data === "string" && /^image\/(jpeg|png|webp|gif)$/.test(f.media_type)) clean.push({ kind: "image", name: String(f.name || "").slice(0, 200), media_type: f.media_type, data: f.data });
    else if (f?.kind === "text" && typeof f.text === "string") clean.push({ kind: "text", name: String(f.name || "").slice(0, 200), text: f.text.slice(0, 200000) });
    bytes += (f?.data?.length || 0) + (f?.text?.length || 0);
  }
  if (!clean.length && !text.trim()) return err("Upload a document or paste your notes first");
  if (bytes > 4.4 * 1024 * 1024) return err("Those files are too large together (about 3 MB max). Upload fewer pages or paste the text.");
  const limited = await checkAiLimit(me);
  if (limited) return limited;
  const name = clean.map((f) => f.name).filter(Boolean).join(", ") || "pasted notes";
  const [job] = await sql`INSERT INTO ai_jobs (owner_id, lab_id, kind, source_name) VALUES (${me.id}, ${me.lab_id}, 'protocol', ${name.slice(0, 200)}) RETURNING id`;
  await aiInputs().setJSON(String(job.id), { files: clean, text, instructions });
  if (!(await startAiJob(req, job.id))) return err("Couldn't start the AI assistant. Try again in a minute.", 502);
  await log(me, "ai_protocol_started", null, null, name);
  return json({ id: job.id }, 202);
});
route("GET", "/protocol-ai/jobs/:id", async ({ me, params }) => {
  requireLabAdmin(me);
  const [job] = await sql`SELECT id, status, source_name, result, error, created_at FROM ai_jobs
                          WHERE id = ${params.id} AND owner_id = ${me.id} AND lab_id = ${me.lab_id} AND kind = 'protocol'`;
  if (!job) notFound();
  if (job.status === "pending" && Date.now() - new Date(job.created_at).getTime() > 5 * 60 * 1000) {
    job.status = "error"; job.error = "The assistant never started. Please try again.";
  }
  return json(job);
});

// --- AI import assistant ---
route("POST", "/tenure-ai/jobs", async ({ me, body, req }) => {
  requirePerm(me, "tenure");
  const text = typeof body.text === "string" ? body.text.slice(0, 400000) : "";
  const pdf = typeof body.pdf_base64 === "string" ? body.pdf_base64 : "";
  if (!text.trim() && !pdf) return err("Upload a file or paste some text first");
  if (pdf.length > 4.3 * 1024 * 1024) return err("That PDF is too large (max about 3 MB). Try pasting the text instead.");
  const limited = await checkAiLimit(me);
  if (limited) return limited;
  const [job] = await sql`INSERT INTO ai_jobs (owner_id, lab_id, source_name) VALUES (${me.id}, ${me.lab_id}, ${String(body.name || "pasted text").slice(0, 200)}) RETURNING id`;
  await aiInputs().setJSON(String(job.id), { name: body.name || "", text, pdf_base64: pdf || null });
  const res = await fetch(new URL("/.netlify/functions/tenure-ai", req.url), {
    method: "POST", headers: { "x-labhub-secret": await internalSecret(), "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: job.id }),
  });
  if (res.status >= 400) return err("Couldn't start the AI assistant. Try again in a minute.", 502);
  await log(me, "ai_import_started", null, null, body.name || "pasted text");
  return json({ id: job.id }, 202);
});
route("GET", "/tenure-ai/jobs/:id", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [job] = await sql`SELECT id, status, source_name, result, error, created_at, finished_at FROM ai_jobs WHERE id = ${params.id} AND owner_id = ${me.id} AND kind = 'tenure'`;
  if (!job) notFound();
  if (job.status === "pending" && Date.now() - new Date(job.created_at).getTime() > 5 * 60 * 1000) {
    job.status = "error"; job.error = "The assistant never started. Please try again.";
  }
  return json(job);
}, { lab: false });


// --- daily logs, reminders and reports (private to each faculty member) ---
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const todayIn = (tz) => { try { return localParts(new Date(), tz).day; } catch { return new Date().toISOString().slice(0, 10); } };

route("GET", "/tenure/settings", async ({ me }) => {
  requirePerm(me, "tenure");
  const s = await tenureSettings(me.id);
  return json({ ...s, last_reminder: undefined, email: s.email || me.email, email_channel: await emailChannel(me.id), today: todayIn(s.timezone),
    presets: Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { name: p.name, sources: p.sources, text: p.text }])) });
}, { lab: false });
route("PUT", "/tenure/settings", async ({ me, body }) => {
  requirePerm(me, "tenure");
  const cur = await tenureSettings(me.id);
  const next = { ...cur };
  if ("reminder" in body) next.reminder = !!body.reminder;
  if ("weekly" in body) next.weekly = !!body.weekly;
  if ("monthly" in body) next.monthly = !!body.monthly;
  if ("reminder_time" in body) {
    if (!/^([01]\d|2[0-3]):00$/.test(String(body.reminder_time))) return err("Choose a reminder time on the hour");
    next.reminder_time = body.reminder_time;
  }
  if ("reminder_days" in body) next.reminder_days = [...new Set((Array.isArray(body.reminder_days) ? body.reminder_days : []).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
  if ("timezone" in body) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: String(body.timezone) }); next.timezone = String(body.timezone); } catch { return err("Unknown time zone"); }
  }
  if ("email" in body) {
    const e = String(body.email || "").trim().toLowerCase();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return err("Enter a valid email address");
    next.email = e || null;
  }
  if ("guidelines" in body) next.guidelines = String(body.guidelines || "").slice(0, 60000);
  if ("preset" in body) next.preset = PRESETS[body.preset] ? body.preset : "";
  if ("online_check" in body) next.online_check = !!body.online_check;
  if ("ai_review" in body) next.ai_review = !!body.ai_review;
  if ("career_stage" in body) next.career_stage = String(body.career_stage || "").slice(0, 400);
  if ("orcid" in body) {
    const o = String(body.orcid || "").trim().replace(/^https?:\/\/orcid\.org\//i, "").toUpperCase();
    if (o && !ORCID_RE.test(o)) return err("That doesn't look like an ORCID iD (format 0000-0000-0000-0000)");
    next.orcid = o;
  }
  if ("name_variants" in body) next.name_variants = String(body.name_variants || "").slice(0, 300);
  if ("institution" in body) next.institution = String(body.institution || "").slice(0, 200);
  if ("watch_urls" in body) {
    const urls = (Array.isArray(body.watch_urls) ? body.watch_urls : String(body.watch_urls || "").split(/\s+/)).map((x) => String(x).trim()).filter(Boolean);
    const bad = urls.find((x) => !/^https:\/\/[^\s/]+\.[^\s]+$/i.test(x));
    if (bad) return err(`Not a web address: ${bad}`);
    if (urls.length > 8) return err("Up to 8 pages can be watched");
    next.watch_urls = urls;
  }
  await setSetting(tkey(me.id), next);
  return json({ ok: true });
}, { lab: false });

route("GET", "/tenure/logs", async ({ me, query }) => {
  requirePerm(me, "tenure");
  const before = DAY_RE.test(query.get("before") || "") ? query.get("before") : null;
  const rows = await sql`
    SELECT l.id, l.log_date::text AS log_date, l.body, l.ai_job_id, l.added_count, l.created_at, l.updated_at, j.status AS ai_status
    FROM tenure_logs l LEFT JOIN ai_jobs j ON j.id = l.ai_job_id
    WHERE l.owner_id = ${me.id} AND (${before}::date IS NULL OR l.log_date < ${before})
    ORDER BY l.log_date DESC, l.id DESC LIMIT 60`;
  const [stats] = await sql`
    SELECT COUNT(DISTINCT log_date)::int AS days_logged,
      COUNT(DISTINCT log_date) FILTER (WHERE log_date >= CURRENT_DATE - 6)::int AS last7,
      COUNT(DISTINCT log_date) FILTER (WHERE log_date >= CURRENT_DATE - 29)::int AS last30
    FROM tenure_logs WHERE owner_id = ${me.id}`;
  return json({ logs: rows, stats });
}, { lab: false });

async function startLogAi(me, log, req) {
  const limited = await checkAiLimit(me);
  if (limited) return null;
  const s = await tenureSettings(me.id);
  const [job] = await sql`INSERT INTO ai_jobs (owner_id, lab_id, kind, source_name) VALUES (${me.id}, ${me.lab_id || (await homeLab(me.id))}, 'log', ${`Daily log ${String(log.log_date).slice(0, 10)}`}) RETURNING id`;
  await aiInputs().setJSON(String(job.id), { text: log.body, date: String(log.log_date instanceof Date ? log.log_date.toISOString() : log.log_date).slice(0, 10), log_id: log.id, context: guidelinesFor(s).slice(0, 3000) });
  await sql`UPDATE tenure_logs SET ai_job_id = ${job.id} WHERE id = ${log.id}`;
  if (!(await startAiJob(req, job.id))) return null;
  return job.id;
}
route("POST", "/tenure/logs", async ({ me, body, req }) => {
  requirePerm(me, "tenure");
  const text = String(body.body || "").trim();
  if (!text) return err("Write what you did first");
  if (text.length > 20000) return err("That's a very long log; please split it into a few entries");
  const s = await tenureSettings(me.id);
  const day = DAY_RE.test(body.log_date || "") ? body.log_date : todayIn(s.timezone);
  const [log] = await sql`INSERT INTO tenure_logs (owner_id, log_date, body) VALUES (${me.id}, ${day}, ${text}) RETURNING *`;
  let job = null;
  if (body.sort !== false) job = await startLogAi(me, log, req);
  return json({ ...log, ai_job_id: job }, 201);
}, { lab: false });
route("PUT", "/tenure/logs/:id", async ({ me, params, body }) => {
  requirePerm(me, "tenure");
  const text = String(body.body || "").trim();
  if (!text) return err("A log can't be empty");
  const day = DAY_RE.test(body.log_date || "") ? body.log_date : null;
  const [log] = await sql`UPDATE tenure_logs SET body = ${text.slice(0, 20000)}, log_date = COALESCE(${day}::date, log_date), updated_at = NOW()
                          WHERE id = ${params.id} AND owner_id = ${me.id} RETURNING *`;
  if (!log) notFound();
  return json(log);
}, { lab: false });
route("DELETE", "/tenure/logs/:id", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [log] = await sql`DELETE FROM tenure_logs WHERE id = ${params.id} AND owner_id = ${me.id} RETURNING id`;
  if (!log) notFound();
  return json({ ok: true });
}, { lab: false });
// Ask the AI (again) to sort a log into record entries.
route("POST", "/tenure/logs/:id/sort", async ({ me, params, req }) => {
  requirePerm(me, "tenure");
  const [log] = await sql`SELECT * FROM tenure_logs WHERE id = ${params.id} AND owner_id = ${me.id}`;
  if (!log) notFound();
  const limited = await checkAiLimit(me);
  if (limited) return limited;
  const job = await startLogAi(me, log, req);
  if (!job) return err("Couldn't start the AI assistant. Try again in a minute.", 502);
  return json({ ai_job_id: job }, 202);
}, { lab: false });
route("GET", "/tenure/logs/:id/suggestions", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [row] = await sql`SELECT l.id, l.added_count, j.status, j.result, j.error, j.created_at FROM tenure_logs l
                          LEFT JOIN ai_jobs j ON j.id = l.ai_job_id AND j.owner_id = ${me.id}
                          WHERE l.id = ${params.id} AND l.owner_id = ${me.id}`;
  if (!row) notFound();
  if (row.status === "pending" && Date.now() - new Date(row.created_at).getTime() > 5 * 60 * 1000) { row.status = "error"; row.error = "The assistant never started. Please try again."; }
  return json(row);
}, { lab: false });
route("POST", "/tenure/logs/:id/accept", async ({ me, params, body }) => {
  requirePerm(me, "tenure");
  const [log] = await sql`SELECT id FROM tenure_logs WHERE id = ${params.id} AND owner_id = ${me.id}`;
  if (!log) notFound();
  const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
  let added = 0;
  for (const it of items) {
    let v;
    try { v = piValues(it); } catch { continue; }
    await sql`INSERT INTO pi_activities (owner_id, area, category, title, details, role, start_date, end_date, amount, status, link)
      VALUES (${me.id}, ${v.area}, ${v.category}, ${v.title}, ${v.details}, ${v.role}, ${v.start_date}, ${v.end_date}, ${v.amount}, ${v.status}, ${v.link})`;
    added++;
  }
  await sql`UPDATE tenure_logs SET added_count = added_count + ${added} WHERE id = ${log.id}`;
  return json({ added });
}, { lab: false });


// Weekly online check: suggestions from scholarly databases, watched pages and the AI reviewers.
route("GET", "/tenure/updates", async ({ me }) => {
  requirePerm(me, "tenure");
  const [last] = await sql`SELECT id, status, automatic, summary, error, created_at, finished_at FROM tenure_checks WHERE owner_id = ${me.id} AND kind = 'online' ORDER BY created_at DESC LIMIT 1`;
  const suggestions = await sql`
    SELECT s.id, s.kind, s.activity_id, s.item, s.patch, s.reason, s.severity, s.source, s.source_url, s.created_at,
      CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id', a.id, 'area', a.area, 'category', a.category, 'title', a.title, 'details', a.details,
        'role', a.role, 'start_date', a.start_date::text, 'end_date', a.end_date::text, 'status', a.status, 'link', a.link, 'amount', a.amount) END AS entry
    FROM tenure_suggestions s LEFT JOIN pi_activities a ON a.id = s.activity_id
    WHERE s.owner_id = ${me.id} AND s.status = 'open' AND s.kind IN ('new', 'correction', 'issue') ORDER BY CASE s.kind WHEN 'new' THEN 0 WHEN 'correction' THEN 1 ELSE 2 END,
      CASE s.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, s.id`;
  const s = await tenureSettings(me.id);
  return json({ last_check: last || null, suggestions, configured: !!(s.orcid || (s.watch_urls || []).length), online_check: s.online_check });
}, { lab: false });
route("POST", "/tenure/updates/run", async ({ me, req }) => {
  requirePerm(me, "tenure");
  const s = await tenureSettings(me.id);
  if (!s.orcid && !(s.watch_urls || []).length) return err("Add your ORCID iD (and any pages to watch) in Settings first");
  const [running] = await sql`SELECT id FROM tenure_checks WHERE owner_id = ${me.id} AND kind = 'online' AND status IN ('pending', 'running') AND created_at > NOW() - INTERVAL '15 minutes'`;
  if (running) return json({ id: running.id }, 202);
  const lab = me.lab_id || (await homeLab(me.id));
  if (!(await aiRoomLeft(lab))) return err("Your lab has used its AI requests for this month. They reset on the 1st.", 429);
  const [c] = await sql`INSERT INTO tenure_checks (owner_id, lab_id) VALUES (${me.id}, ${lab}) RETURNING id`;
  if (!(await triggerTenureWork(new URL(req.url).origin, { checkId: c.id }))) return err("Couldn't start the check. Try again in a minute.", 502);
  return json({ id: c.id }, 202);
}, { lab: false });
async function ownSuggestion(me, id) {
  const [s] = await sql`SELECT * FROM tenure_suggestions WHERE id = ${id} AND owner_id = ${me.id} AND status = 'open'`;
  if (!s) notFound();
  return s;
}
route("POST", "/tenure/suggestions/:id/accept", async ({ me, params, body, req }) => {
  requirePerm(me, "tenure");
  const sg = await ownSuggestion(me, params.id);
  const close = () => sql`UPDATE tenure_suggestions SET status = 'accepted', resolved_at = NOW() WHERE id = ${sg.id}`;
  if (sg.kind === "draft_edit") {
    const [r] = await sql`SELECT id, content FROM tenure_reports WHERE id = ${sg.report_id} AND owner_id = ${me.id}`;
    if (!r) notFound();
    const { find, replace } = sg.item || {};
    if (!find || !String(r.content || "").includes(find)) {
      await sql`UPDATE tenure_suggestions SET status = 'dismissed', resolved_at = NOW() WHERE id = ${sg.id}`;
      return err("That passage has changed since the review, so the edit can't be applied");
    }
    const replacement = typeof body.replace === "string" ? body.replace : replace;
    await sql`UPDATE tenure_reports SET content = ${r.content.replace(find, () => replacement)} WHERE id = ${r.id}`;
    await close();
    return json({ ok: true });
  }
  if (sg.kind === "question") {
    const answer = String(body.answer || "").trim();
    if (!answer) return err("Type your answer first");
    if (answer.length > 5000) return err("Please keep the answer under 5,000 characters");
    await sql`UPDATE tenure_suggestions SET answer = ${answer} WHERE id = ${sg.id}`;
    if (sg.activity_id) {
      const [e] = await sql`SELECT id, details FROM pi_activities WHERE id = ${sg.activity_id} AND owner_id = ${me.id}`;
      if (e) {
        await sql`UPDATE pi_activities SET details = ${[e.details, answer].filter(Boolean).join("\n").slice(0, 8000)}, updated_at = NOW() WHERE id = ${e.id}`;
        await close();
        return json({ ok: true, activity_id: e.id });
      }
    }
    // Not about one entry: it becomes today's daily log, which the AI sorts into entries.
    const s = await tenureSettings(me.id);
    const day = localParts(new Date(), s.timezone || "America/New_York").day;
    const text = `${sg.item?.question || ""}\n${answer}`;
    const [log] = await sql`INSERT INTO tenure_logs (owner_id, log_date, body) VALUES (${me.id}, ${day}, ${text}) RETURNING *`;
    const job = await startLogAi(me, log, req);
    await close();
    return json({ ok: true, log_id: log.id, ai_job_id: job || null });
  }
  if (sg.kind === "new") {
    const v = piValues({ ...sg.item, ...(body.item || {}) });
    const [a] = await sql`INSERT INTO pi_activities (owner_id, area, category, title, details, role, start_date, end_date, amount, status, link)
      VALUES (${me.id}, ${v.area}, ${v.category}, ${v.title}, ${v.details}, ${v.role}, ${v.start_date}, ${v.end_date}, ${v.amount}, ${v.status}, ${v.link}) RETURNING id`;
    await sql`UPDATE tenure_suggestions SET status = 'accepted', resolved_at = NOW(), activity_id = ${a.id} WHERE id = ${sg.id}`;
    return json({ ok: true, activity_id: a.id });
  }
  const [e] = await sql`SELECT *, start_date::text AS start_date, end_date::text AS end_date FROM pi_activities WHERE id = ${sg.activity_id} AND owner_id = ${me.id}`;
  if (!e) { await sql`UPDATE tenure_suggestions SET status = 'dismissed', resolved_at = NOW() WHERE id = ${sg.id}`; return err("That entry no longer exists"); }
  if (body.delete_entry && sg.kind === "issue") {
    await sql`DELETE FROM pi_activities WHERE id = ${e.id} AND owner_id = ${me.id}`;
    return json({ ok: true, deleted: true });
  }
  const patch = sg.kind === "edit" && body.patch && typeof body.patch === "object"
    ? Object.fromEntries(Object.entries(body.patch).filter(([k]) => k in (sg.patch || {}))) : sg.patch || {};
  if (Object.keys(patch).length) {
    const v = piValues({ ...e, ...patch });
    await sql`UPDATE pi_activities SET area = ${v.area}, category = ${v.category}, title = ${v.title}, details = ${v.details}, role = ${v.role},
      start_date = ${v.start_date}, end_date = ${v.end_date}, amount = ${v.amount}, status = ${v.status}, link = ${v.link}, updated_at = NOW()
      WHERE id = ${e.id} AND owner_id = ${me.id}`;
  }
  await sql`UPDATE tenure_suggestions SET status = 'accepted', resolved_at = NOW() WHERE id = ${sg.id}`;
  return json({ ok: true });
}, { lab: false });
// AI reviewer: committee-style review of the record, and of report drafts.
async function startReview(me, req, kind, reportId = null) {
  const [running] = await sql`SELECT id FROM tenure_checks WHERE owner_id = ${me.id} AND kind = ${kind} AND status IN ('pending', 'running')
    AND report_id IS NOT DISTINCT FROM ${reportId} AND created_at > NOW() - INTERVAL '15 minutes'`;
  if (running) return json({ id: running.id }, 202);
  const lab = me.lab_id || (await homeLab(me.id));
  if (!(await aiRoomLeft(lab))) return err("Your lab has used its AI requests for this month. They reset on the 1st.", 429);
  const [c] = await sql`INSERT INTO tenure_checks (owner_id, lab_id, kind, report_id) VALUES (${me.id}, ${lab}, ${kind}, ${reportId}) RETURNING id`;
  if (!(await triggerTenureWork(new URL(req.url).origin, { checkId: c.id }))) return err("Couldn't start the reviewer. Try again in a minute.", 502);
  return json({ id: c.id }, 202);
}
route("GET", "/tenure/review", async ({ me }) => {
  requirePerm(me, "tenure");
  const [last] = await sql`SELECT id, status, automatic, summary, error, created_at, finished_at FROM tenure_checks
                           WHERE owner_id = ${me.id} AND kind = 'review' ORDER BY created_at DESC LIMIT 1`;
  const [done] = await sql`SELECT id, summary, finished_at, automatic FROM tenure_checks WHERE owner_id = ${me.id} AND kind = 'review' AND status = 'done' ORDER BY created_at DESC LIMIT 1`;
  const prompts = await sql`SELECT s.id, s.kind, s.activity_id, s.report_id, s.item, s.patch, s.reason, s.severity, s.area, s.created_at,
  CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id', a.id, 'area', a.area, 'category', a.category, 'title', a.title, 'details', a.details,
    'role', a.role, 'start_date', a.start_date::text, 'end_date', a.end_date::text, 'status', a.status, 'link', a.link, 'amount', a.amount) END AS entry
    FROM tenure_suggestions s LEFT JOIN pi_activities a ON a.id = s.activity_id
    WHERE s.owner_id = ${me.id} AND s.status = 'open' AND s.kind IN ('question', 'edit')
    ORDER BY CASE s.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, s.id`;
  const [{ answered }] = await sql`SELECT COUNT(*)::int AS answered FROM tenure_suggestions WHERE owner_id = ${me.id} AND kind IN ('question', 'edit') AND status = 'accepted'`;
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM pi_activities WHERE owner_id = ${me.id}`;
  const s = await tenureSettings(me.id);
  return json({ last_run: last || null, review: done || null, prompts, answered, entries: n, ai_review: s.ai_review, career_stage: s.career_stage || "" });
}, { lab: false });
route("POST", "/tenure/review/run", async ({ me, req }) => {
  requirePerm(me, "tenure");
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM pi_activities WHERE owner_id = ${me.id}`;
  if (!n) return err("Add some entries to your record first (or import your CV), then ask for a review");
  return startReview(me, req, "review");
}, { lab: false });
route("GET", "/tenure/reports/:id/review", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [last] = await sql`SELECT id, status, summary, error, created_at, finished_at FROM tenure_checks
                           WHERE owner_id = ${me.id} AND kind = 'draft' AND report_id = ${params.id} ORDER BY created_at DESC LIMIT 1`;
  const edits = await sql`SELECT s.id, s.kind, s.activity_id, s.report_id, s.item, s.patch, s.reason, s.severity, s.area, s.created_at,
  CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id', a.id, 'area', a.area, 'category', a.category, 'title', a.title, 'details', a.details,
    'role', a.role, 'start_date', a.start_date::text, 'end_date', a.end_date::text, 'status', a.status, 'link', a.link, 'amount', a.amount) END AS entry
    FROM tenure_suggestions s LEFT JOIN pi_activities a ON a.id = s.activity_id
    WHERE s.owner_id = ${me.id} AND s.status = 'open' AND s.kind = 'draft_edit' AND s.report_id = ${params.id}
    ORDER BY CASE s.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, s.id`;
  return json({ last_run: last || null, edits });
}, { lab: false });
route("POST", "/tenure/reports/:id/review", async ({ me, params, req }) => {
  requirePerm(me, "tenure");
  const [r] = await sql`SELECT id, status, content FROM tenure_reports WHERE id = ${params.id} AND owner_id = ${me.id}`;
  if (!r) notFound();
  if (r.status !== "done" || !String(r.content || "").trim()) return err("Wait until the report is written, then ask for a review");
  return startReview(me, req, "draft", r.id);
}, { lab: false });
route("POST", "/tenure/suggestions/:id/dismiss", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const sg = await ownSuggestion(me, params.id);
  await sql`UPDATE tenure_suggestions SET status = 'dismissed', resolved_at = NOW() WHERE id = ${sg.id}`;
  return json({ ok: true });
}, { lab: false });

// Reports
route("GET", "/tenure/reports", async ({ me }) => {
  requirePerm(me, "tenure");
  return json(await sql`SELECT id, kind, period_start::text AS period_start, period_end::text AS period_end, title, status, use_ai, automatic, emailed_at, email_error, created_at
                        FROM tenure_reports WHERE owner_id = ${me.id} ORDER BY created_at DESC LIMIT 200`);
}, { lab: false });
route("GET", "/tenure/reports/:id", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [r] = await sql`SELECT *, period_start::text AS period_start, period_end::text AS period_end FROM tenure_reports WHERE id = ${params.id} AND owner_id = ${me.id}`;
  if (!r) notFound();
  if (r.status === "pending" && Date.now() - new Date(r.created_at).getTime() > 5 * 60 * 1000) { r.status = "error"; r.error = "The report never started. Please try again."; }
  return json(r);
}, { lab: false });
route("POST", "/tenure/reports", async ({ me, body, req }) => {
  requirePerm(me, "tenure");
  const kind = ["weekly", "monthly", "annual", "dossier", "custom"].includes(body.kind) ? body.kind : "custom";
  if (!DAY_RE.test(body.period_start || "") || !DAY_RE.test(body.period_end || "") || body.period_start > body.period_end) return err("Choose a valid date range");
  const useAi = body.use_ai !== false;
  if (useAi) { const limited = await checkAiLimit(me); if (limited) return limited; }
  const title = String(body.title || "").trim().slice(0, 150) || KIND_TITLE[kind];
  const [r] = await sql`INSERT INTO tenure_reports (owner_id, lab_id, kind, period_start, period_end, title, instructions, use_ai, send_email)
    VALUES (${me.id}, ${me.lab_id || (await homeLab(me.id))}, ${kind}, ${body.period_start}, ${body.period_end}, ${title},
            ${clean(String(body.instructions || "").slice(0, 4000))}, ${useAi}, ${!!body.send_email}) RETURNING id`;
  if (!(await triggerTenureWork(new URL(req.url).origin, { reportId: r.id }))) return err("Couldn't start the report. Try again in a minute.", 502);
  return json({ id: r.id }, 202);
}, { lab: false });
route("PUT", "/tenure/reports/:id", async ({ me, params, body }) => {
  requirePerm(me, "tenure");
  const [r] = await sql`UPDATE tenure_reports SET content = ${String(body.content ?? "").slice(0, 400000)},
      title = COALESCE(${body.title ? String(body.title).slice(0, 150) : null}, title)
    WHERE id = ${params.id} AND owner_id = ${me.id} AND status = 'done' RETURNING id`;
  if (!r) notFound();
  return json({ ok: true });
}, { lab: false });
route("POST", "/tenure/reports/:id/email", async ({ me, params, req }) => {
  requirePerm(me, "tenure");
  const [r] = await sql`SELECT * FROM tenure_reports WHERE id = ${params.id} AND owner_id = ${me.id} AND status = 'done'`;
  if (!r) notFound();
  const s = await tenureSettings(me.id);
  const url = `${new URL(req.url).origin}/tenure/reports/${r.id}`;
  try {
    await emailMember(me.id, s.email || me.email, { subject: r.title, text: `${r.content}\n\nOpen in the lab app: ${url}`,
      html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto;color:#1d2b26">${mdToHtml(r.content)}<p><a href="${url}">Open in the lab app</a></p></div>` });
  } catch (e) { return err(e.message); }
  await sql`UPDATE tenure_reports SET emailed_at = NOW(), email_error = NULL WHERE id = ${r.id}`;
  return json({ ok: true });
}, { lab: false });
route("DELETE", "/tenure/reports/:id", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [r] = await sql`DELETE FROM tenure_reports WHERE id = ${params.id} AND owner_id = ${me.id} RETURNING id`;
  if (!r) notFound();
  return json({ ok: true });
}, { lab: false });

route("DELETE", "/pi-activities/:id", async ({ me, params }) => {
  requirePerm(me, "tenure");
  const [a] = await sql`DELETE FROM pi_activities WHERE id = ${params.id} AND owner_id = ${me.id} RETURNING id`;
  if (!a) notFound();
  return json({ ok: true });
}, { lab: false });


// ---------- student folders ----------
// One private folder per student per lab: the student, the lab owner and lab admins can open it.
const STUDENT_FILE_MAX = 300 * 1024 * 1024;
const studentStore = () => getStore({ name: "student-files", consistency: "strong" });
const isLabStaff = (me) => me.role === "owner" || me.role === "admin";
const canOpenFolder = (me, studentId) => me.id === studentId || isLabStaff(me);
// Formats a browser may show inline without risk; everything else downloads.
const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp)|application\/pdf|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|wav|webm)|text\/plain)$/;

async function folderOwner(labId, memberId) {
  const [m] = await sql`
    SELECT m.id, m.email, m.full_name, m.username, m.show_as, lm.role, lm.position, lm.active FROM lab_members lm JOIN members m ON m.id = lm.member_id
    WHERE lm.lab_id = ${labId} AND lm.member_id = ${memberId}`;
  return m;
}

// ---------- lab notebooks ----------
// Each student's dated record of what they did, saw and found. Private to the student, the PI and lab admins.
const NB_TEXT = { title: 300, project: 120, objective: 4000, next_steps: 4000, activities: 200000, observations: 200000 };
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const nbMediaIds = (e) => { const ids = new Set(); for (const f of ["activities", "observations"]) for (const m of String(e[f] || "").matchAll(MEDIA_SRC)) ids.add(Number(m[1])); return [...ids]; };
// Who can open a person's notebook: the person; the PI and lab admins for everyone except the PI,
// whose own notebook is private to them.
async function canOpenNotebook(me, personId) {
  if (me.id === personId) return true;
  if (!isLabStaff(me)) return false;
  const [m] = await sql`SELECT role FROM lab_members WHERE lab_id = ${me.lab_id} AND member_id = ${personId}`;
  return !!m && m.role !== "owner";
}
async function nbEntry(me, id) {
  const [e] = await sql`SELECT e.*, e.entry_date::text AS entry_date, w.full_name AS witnessed_by_name, w.email AS witnessed_by_email, w.username AS witnessed_by_username, w.show_as AS witnessed_by_show_as,
      p.title AS protocol_title, p.status AS protocol_status
    FROM notebook_entries e LEFT JOIN members w ON w.id = e.witnessed_by LEFT JOIN protocols p ON p.id = e.protocol_id
    WHERE e.id = ${id} AND e.lab_id = ${me.lab_id}`;
  if (!e) notFound();
  if (!(await canOpenNotebook(me, e.student_id))) deny("Only the notebook's owner, the PI and lab admins can open this notebook");
  return e;
}
async function nbClean(me, studentId, body, cur = {}) {
  const out = {};
  for (const [f, max] of Object.entries(NB_TEXT)) if (f in body) out[f] = body[f] == null ? null : String(body[f]).slice(0, max);
  if ("title" in out && !String(out.title || "").trim()) throw new HttpError(400, "Give the entry a title");
  if ("entry_date" in body) {
    if (!DATE_ONLY.test(body.entry_date || "")) throw new HttpError(400, "Choose the date of the work");
    out.entry_date = body.entry_date;
  }
  if ("tags" in body) out.tags = [...new Set((Array.isArray(body.tags) ? body.tags : String(body.tags || "").split(","))
    .map((t) => String(t).trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 12);
  if ("protocol_id" in body) {
    if (!body.protocol_id) { out.protocol_id = null; out.protocol_version = null; }
    else {
      const p = await getProtocol(Number(body.protocol_id), me.lab_id);
      if (!p || !canView(me, p)) throw new HttpError(400, "That protocol isn't available");
      out.protocol_id = p.id; out.protocol_version = p.version;
    }
  }
  if ("file_ids" in body) {
    const ids = (Array.isArray(body.file_ids) ? body.file_ids : []).map(Number).filter(Number.isInteger).slice(0, 50);
    const ok = ids.length ? await sql`SELECT id FROM student_files WHERE id = ANY(${ids}::int[]) AND lab_id = ${me.lab_id} AND student_id = ${studentId} AND complete` : [];
    out.file_ids = ok.map((r) => r.id);
  }
  return out;
}
async function nbLinkMedia(me, e) {
  const ids = nbMediaIds(e);
  if (ids.length) await sql`UPDATE media SET notebook_entry_id = ${e.id} WHERE id = ANY(${ids}::int[]) AND owner_id = ${me.id} AND lab_id = ${me.lab_id} AND notebook_entry_id IS NULL AND protocol_id IS NULL`;
}

// Notebooks in the lab: staff see everyone's, a student sees their own.
route("GET", "/notebooks", async ({ me }) => {
  const rows = await sql`
    SELECT m.id, m.email, m.full_name, m.username, m.show_as, lm.role, lm.position, lm.active,
      COUNT(e.id)::int AS entries, COUNT(e.id) FILTER (WHERE e.status = 'draft')::int AS drafts,
      COUNT(e.id) FILTER (WHERE e.status = 'signed' AND e.witnessed_at IS NULL)::int AS to_witness,
      MAX(e.entry_date)::text AS last_entry
    FROM lab_members lm JOIN members m ON m.id = lm.member_id
    LEFT JOIN notebook_entries e ON e.lab_id = lm.lab_id AND e.student_id = m.id
    WHERE lm.lab_id = ${me.lab_id} AND (lm.role <> 'owner' OR m.id = ${me.id}) AND (${isLabStaff(me)} OR m.id = ${me.id})
    GROUP BY m.id, m.email, m.full_name, m.username, m.show_as, lm.role, lm.position, lm.active
    ORDER BY lm.active DESC, MAX(e.entry_date) DESC NULLS LAST, m.full_name NULLS LAST`;
  return json(rows);
});

route("GET", "/notebooks/:member", async ({ me, params, query }) => {
  if (!(await canOpenNotebook(me, params.member))) deny("Only the notebook's owner, the PI and lab admins can open this notebook");
  const owner = await folderOwner(me.lab_id, params.member);
  if (!owner) notFound();
  const q = String(query.get("q") || "").trim().slice(0, 100);
  const like = `%${q}%`;
  const entries = await sql`
    SELECT e.id, e.entry_date::text AS entry_date, e.title, e.project, e.tags, e.status, e.signed_at, e.witnessed_at, e.protocol_id,
      p.title AS protocol_title, e.updated_at,
      left(regexp_replace(coalesce(e.objective, '') || ' ' || regexp_replace(coalesce(e.activities, ''), '<[^>]+>', ' ', 'g'), '\s+', ' ', 'g'), 220) AS preview,
      (SELECT COUNT(*)::int FROM notebook_addenda a WHERE a.entry_id = e.id) AS addenda
    FROM notebook_entries e LEFT JOIN protocols p ON p.id = e.protocol_id
    WHERE e.lab_id = ${me.lab_id} AND e.student_id = ${params.member}
      AND (${q} = '' OR e.title ILIKE ${like} OR e.project ILIKE ${like} OR e.objective ILIKE ${like} OR e.activities ILIKE ${like}
           OR e.observations ILIKE ${like} OR e.next_steps ILIKE ${like} OR ${q.toLowerCase()} = ANY(e.tags))
    ORDER BY e.entry_date DESC, e.id DESC LIMIT 500`;
  const projects = (await sql`SELECT DISTINCT project FROM notebook_entries WHERE lab_id = ${me.lab_id} AND student_id = ${params.member} AND project IS NOT NULL ORDER BY project`).map((r) => r.project);
  return json({ owner, entries, projects, staff: isLabStaff(me), mine: me.id === params.member });
});

// New entry: blank, from a protocol, or copied from an earlier entry. Only the student writes their own notebook.
route("POST", "/notebooks/:member/entries", async ({ me, params, body }) => {
  if (me.id !== params.member) deny("Only the notebook's owner writes entries in it. You can comment on and witness entries.");
  let base = {};
  if (body.from_entry) {
    const src = await nbEntry(me, Number(body.from_entry));
    if (src.student_id !== me.id) deny();
    base = { title: src.title, project: src.project, objective: src.objective, activities: src.activities, protocol_id: src.protocol_id, tags: src.tags };
  } else if (body.from_protocol) {
    const p = await getProtocol(Number(body.from_protocol), me.lab_id);
    if (!p || !canView(me, p)) return err("That protocol isn't available");
    const sec = (h, t) => (t ? `<h3>${h}</h3>${t}` : "");
    base = { title: p.title, project: p.project, objective: p.objective, protocol_id: p.id,
      activities: [sec("Materials", p.materials), sec("Equipment", p.equipment), sec("Procedure followed", p.steps),
        "<h3>Changes from the protocol</h3><p></p>"].join("") };
  }
  const v = await nbClean(me, me.id, { entry_date: body.entry_date, title: body.title || base.title || "Untitled entry", ...base,
    ...Object.fromEntries(Object.entries(body).filter(([k]) => ["project", "objective", "tags"].includes(k) && body[k] != null && body[k] !== "")) });
  const [e] = await sql`
    INSERT INTO notebook_entries (lab_id, student_id, entry_date, title, project, protocol_id, protocol_version, objective, activities, tags)
    VALUES (${me.lab_id}, ${me.id}, ${v.entry_date}, ${v.title}, ${v.project ?? null}, ${v.protocol_id ?? null}, ${v.protocol_version ?? null},
            ${v.objective ?? null}, ${v.activities ?? null}, ${v.tags ?? []})
    RETURNING id`;
  await log(me, "notebook_entry_created", "notebook", e.id, v.title);
  return json({ id: e.id }, 201);
});

route("GET", "/notebook/:id", async ({ me, params, query }) => {
  const e = await nbEntry(me, params.id);
  const owner = await folderOwner(me.lab_id, e.student_id);
  const addenda = await sql`SELECT a.id, a.kind, a.body, a.created_at, a.author_id, m.full_name AS author_name, m.email AS author_email, m.username, m.show_as,
      (SELECT role FROM lab_members WHERE lab_id = ${me.lab_id} AND member_id = a.author_id) AS role
    FROM notebook_addenda a LEFT JOIN members m ON m.id = a.author_id WHERE a.entry_id = ${e.id} ORDER BY a.id`;
  const files = e.file_ids.length ? await sql`SELECT id, filename, content_type, size, subfolder FROM student_files WHERE id = ANY(${e.file_ids}::int[]) AND complete` : [];
  // Inventory this student logged on the day of the entry (in their time zone).
  let tz = String(query.get("tz") || "UTC");
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { tz = "UTC"; }
  const usage = await sql`SELECT t.change, t.reason, t.created_at, i.name, i.unit FROM inventory_transactions t JOIN inventory_items i ON i.id = t.item_id
    WHERE i.lab_id = ${me.lab_id} AND t.member_id = ${e.student_id} AND t.change < 0 AND (t.created_at AT TIME ZONE ${tz})::date = ${e.entry_date}::date ORDER BY t.created_at`;
  const [prev] = await sql`SELECT id FROM notebook_entries WHERE lab_id = ${me.lab_id} AND student_id = ${e.student_id} AND (entry_date, id) < (${e.entry_date}::date, ${e.id}) ORDER BY entry_date DESC, id DESC LIMIT 1`;
  const [next] = await sql`SELECT id FROM notebook_entries WHERE lab_id = ${me.lab_id} AND student_id = ${e.student_id} AND (entry_date, id) > (${e.entry_date}::date, ${e.id}) ORDER BY entry_date, id LIMIT 1`;
  return json({ ...e, owner, addenda, files, usage, prev_id: prev?.id || null, next_id: next?.id || null,
    can_edit: me.id === e.student_id && e.status === "draft", can_witness: isLabStaff(me) && e.status === "signed" && !e.witnessed_at && me.id !== e.student_id,
    staff: isLabStaff(me), mine: me.id === e.student_id });
});

route("PUT", "/notebook/:id", async ({ me, params, body }) => {
  const e = await nbEntry(me, params.id);
  if (me.id !== e.student_id) deny("Only the student edits their notebook entries");
  if (e.status !== "draft") return err("This entry is signed, so it can't be changed. Add an addendum instead.", 409);
  const v = await nbClean(me, e.student_id, body, e);
  const n = { ...e, ...v };
  await sql`UPDATE notebook_entries SET entry_date = ${n.entry_date}, title = ${n.title}, project = ${n.project}, protocol_id = ${n.protocol_id},
    protocol_version = ${n.protocol_version}, objective = ${n.objective}, activities = ${n.activities}, observations = ${n.observations},
    next_steps = ${n.next_steps}, tags = ${n.tags}, file_ids = ${n.file_ids}, updated_at = NOW() WHERE id = ${e.id}`;
  await nbLinkMedia(me, n);
  return json({ ok: true });
});

route("POST", "/notebook/:id/sign", async ({ me, params }) => {
  const e = await nbEntry(me, params.id);
  if (me.id !== e.student_id) deny("Only the student signs their own entries");
  if (e.status === "signed") return json({ ok: true });
  if (!String(e.activities || "").replace(/<[^>]+>/g, "").trim() && !String(e.observations || "").replace(/<[^>]+>/g, "").trim())
    return err("Write what you did or observed before signing");
  await sql`UPDATE notebook_entries SET status = 'signed', signed_at = NOW(), updated_at = NOW() WHERE id = ${e.id}`;
  await log(me, "notebook_entry_signed", "notebook", e.id, e.title);
  return json({ ok: true });
});

route("POST", "/notebook/:id/witness", async ({ me, params }) => {
  const e = await nbEntry(me, params.id);
  if (!isLabStaff(me)) deny("Only the PI or a lab admin can witness entries");
  if (me.id === e.student_id) deny("You can't witness your own entry");
  if (e.status !== "signed") return err("The student signs the entry first");
  if (e.witnessed_at) return json({ ok: true });
  await sql`UPDATE notebook_entries SET witnessed_by = ${me.id}, witnessed_at = NOW() WHERE id = ${e.id}`;
  await log(me, "notebook_entry_witnessed", "notebook", e.id, e.title);
  return json({ ok: true });
});

route("POST", "/notebook/:id/addenda", async ({ me, params, body }) => {
  const e = await nbEntry(me, params.id);
  const text = String(body.body || "").trim();
  if (!text) return err("Write the addendum first");
  if (text.length > 8000) return err("Please keep it under 8,000 characters");
  const kind = me.id === e.student_id ? "addendum" : "comment";
  const [a] = await sql`INSERT INTO notebook_addenda (entry_id, author_id, kind, body) VALUES (${e.id}, ${me.id}, ${kind}, ${text}) RETURNING id`;
  await log(me, kind === "addendum" ? "notebook_addendum" : "notebook_comment", "notebook", e.id, e.title);
  return json({ id: a.id }, 201);
});

route("DELETE", "/notebook/:id", async ({ me, params }) => {
  const e = await nbEntry(me, params.id);
  if (me.id !== e.student_id) deny("Only the student can delete their own draft entries");
  if (e.status !== "draft") return err("Signed entries are part of the record and can't be deleted", 409);
  await sql`DELETE FROM notebook_entries WHERE id = ${e.id}`;
  return json({ ok: true });
});

route("GET", "/folders", async ({ me }) => {
  if (!isLabStaff(me)) {
    const [mine] = await sql`SELECT COUNT(*)::int AS files, COALESCE(SUM(size), 0)::float AS bytes, MAX(created_at) AS last_upload
      FROM student_files WHERE lab_id = ${me.lab_id} AND student_id = ${me.id} AND complete`;
    return json([{ id: me.id, email: me.email, full_name: me.full_name, role: me.role, position: me.position, active: true, ...mine }]);
  }
  const rows = await sql`
    SELECT m.id, m.email, m.full_name, lm.role, lm.position, lm.active,
      COUNT(f.id)::int AS files, COALESCE(SUM(f.size), 0)::float AS bytes, MAX(f.created_at) AS last_upload
    FROM lab_members lm JOIN members m ON m.id = lm.member_id
    LEFT JOIN student_files f ON f.lab_id = lm.lab_id AND f.student_id = m.id AND f.complete
    WHERE lm.lab_id = ${me.lab_id} AND lm.role <> 'owner'
    GROUP BY m.id, m.email, m.full_name, lm.role, lm.position, lm.active
    ORDER BY lm.active DESC, m.full_name NULLS LAST, m.email`;
  return json(rows);
});

route("GET", "/folders/:member", async ({ me, params }) => {
  if (!canOpenFolder(me, params.member)) deny("Only this student, the PI and lab admins can open this folder");
  const owner = await folderOwner(me.lab_id, params.member);
  if (!owner) notFound();
  const files = await sql`
    SELECT f.id, f.subfolder, f.filename, f.content_type, f.size, f.notes, f.created_at, f.uploaded_by,
           u.full_name AS uploaded_by_name, u.email AS uploaded_by_email
    FROM student_files f LEFT JOIN members u ON u.id = f.uploaded_by
    WHERE f.lab_id = ${me.lab_id} AND f.student_id = ${params.member} AND f.complete
    ORDER BY f.subfolder NULLS FIRST, f.created_at DESC`;
  return json({ owner, files, staff: isLabStaff(me) });
});

route("POST", "/folders/:member/files", async ({ me, params, body }) => {
  if (!canOpenFolder(me, params.member)) deny("Only this student, the PI and lab admins can add files here");
  const owner = await folderOwner(me.lab_id, params.member);
  if (!owner) notFound();
  const size = Number(body.size);
  if (!size || size <= 0) return err("Empty file");
  if (size > STUDENT_FILE_MAX) return err("That file is too large (max 300 MB). Split or compress it first.");
  const full = await storageFull(me.lab_id, size);
  if (full) return err(full, 413);
  const type = String(body.content_type || "").slice(0, 120) || "application/octet-stream";
  const sub = clean(String(body.subfolder || "").trim().slice(0, 80));
  const [f] = await sql`
    INSERT INTO student_files (lab_id, student_id, uploaded_by, subfolder, filename, content_type, size, chunk_size, chunks, notes)
    VALUES (${me.lab_id}, ${params.member}, ${me.id}, ${sub}, ${String(body.filename || "file").slice(0, 200)}, ${type},
            ${size}, ${MEDIA_CHUNK}, ${Math.ceil(size / MEDIA_CHUNK)}, ${clean(String(body.notes || "").slice(0, 4000))})
    RETURNING id, chunk_size, chunks`;
  return json(f, 201);
});

async function ownUpload(me, id) {
  const [f] = await sql`SELECT * FROM student_files WHERE id = ${id} AND lab_id = ${me.lab_id}`;
  if (!f) notFound();
  if (f.uploaded_by !== me.id) deny();
  if (f.complete) throw new HttpError(400, "Upload already finished");
  return f;
}
route("PUT", "/student-files/:id/chunks/:n", async ({ me, params, req }) => {
  const f = await ownUpload(me, params.id);
  const n = Number(params.n);
  if (!Number.isInteger(n) || n < 0 || n >= f.chunks) return err("Bad chunk number");
  const buf = await req.arrayBuffer();
  const expected = n === f.chunks - 1 ? Number(f.size) - n * f.chunk_size : f.chunk_size;
  if (buf.byteLength !== expected) return err(`Chunk ${n} should be ${expected} bytes, got ${buf.byteLength}`);
  await studentStore().set(`${f.id}/${n}`, buf);
  return json({ ok: true });
});
route("POST", "/student-files/:id/complete", async ({ me, params }) => {
  const f = await ownUpload(me, params.id);
  const { blobs } = await studentStore().list({ prefix: `${f.id}/` });
  if (blobs.length !== f.chunks) return err(`Upload incomplete (${blobs.length}/${f.chunks} parts)`);
  await sql`UPDATE student_files SET complete = TRUE WHERE id = ${f.id}`;
  const owner = await folderOwner(me.lab_id, f.student_id);
  await log(me, "student_file_uploaded", "student_file", f.id,
    `${f.filename}${f.student_id === me.id ? "" : ` (to ${owner?.full_name || owner?.email}'s folder)`}`);
  return json({ id: f.id });
});

route("GET", "/student-files/:id", async ({ me: user, params, req, query }) => {
  const [f] = await sql`SELECT * FROM student_files WHERE id = ${params.id}`;
  if (!f || !f.complete) notFound();
  const me = inLab(user, f.lab_id);
  if (!me || !canOpenFolder(me, f.student_id)) deny();
  const size = Number(f.size), cs = f.chunk_size;
  let start = 0, end = size - 1, partial = false;
  const match = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get("range") || "").trim());
  if (match) {
    partial = true;
    if (match[1] === "") start = Math.max(0, size - Number(match[2]));
    else { start = Number(match[1]); if (match[2] !== "") end = Math.min(Number(match[2]), size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  const chunk = Math.floor(start / cs);
  const chunkEnd = Math.min((chunk + 1) * cs, size) - 1;
  if (end > chunkEnd) { end = chunkEnd; partial = true; }
  const data = await studentStore().get(`${f.id}/${chunk}`, { type: "arrayBuffer" });
  if (!data) notFound();
  const out = data.slice(start - chunk * cs, end - chunk * cs + 1);
  const inline = INLINE_TYPES.test(f.content_type) && query.get("download") !== "1";
  const safeName = f.filename.replace(/[^\w.\- ]/g, "_");
  const headers = {
    "Content-Type": inline ? f.content_type : "application/octet-stream",
    "Content-Length": String(out.byteLength),
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; media-src 'self'",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
  };
  if (partial) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(out, { status: partial ? 206 : 200, headers });
}, { lab: false });

route("PUT", "/student-files/:id", async ({ me, params, body }) => {
  const [f] = await sql`SELECT * FROM student_files WHERE id = ${params.id} AND lab_id = ${me.lab_id} AND complete`;
  if (!f) notFound();
  if (!(isLabStaff(me) || f.uploaded_by === me.id)) deny();
  await sql`UPDATE student_files SET
      notes = ${"notes" in body ? clean(String(body.notes || "").slice(0, 4000)) : f.notes},
      subfolder = ${"subfolder" in body ? clean(String(body.subfolder || "").trim().slice(0, 80)) : f.subfolder}
    WHERE id = ${f.id}`;
  return json({ ok: true });
});

// Students can remove their own upload for 24 hours (to fix a mistake); after that, only the PI or an admin can.
route("DELETE", "/student-files/:id", async ({ me, params }) => {
  const [f] = await sql`SELECT * FROM student_files WHERE id = ${params.id} AND lab_id = ${me.lab_id}`;
  if (!f) notFound();
  const fresh = Date.now() - new Date(f.created_at).getTime() < 24 * 3600 * 1000;
  if (!(isLabStaff(me) || (f.uploaded_by === me.id && (fresh || !f.complete)))) {
    deny("Files can be removed by the student within 24 hours of uploading; after that, ask the PI or a lab admin");
  }
  const store = studentStore();
  await Promise.all(Array.from({ length: f.chunks }, (_, n) => store.delete(`${f.id}/${n}`).catch(() => {})));
  await sql`DELETE FROM student_files WHERE id = ${f.id}`;
  if (f.complete) await log(me, "student_file_deleted", "student_file", f.id, f.filename);
  return json({ ok: true });
});

// ---------- messages ----------
// Channels are open to everyone in the lab; direct messages only to their two participants
// (the PI cannot read students' direct messages to each other).
const MSG_MAX = 5000;
async function ensureDefaultChannels(labId) {
  await sql`INSERT INTO conversations (lab_id, kind, name, topic)
            VALUES (${labId}, 'channel', 'general', 'Group chat for the whole lab')
            ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO conversations (lab_id, kind, name, topic, staff_only_posting)
            VALUES (${labId}, 'channel', 'announcements', 'Announcements from the PI and lab admins (also sent by email)', TRUE)
            ON CONFLICT DO NOTHING`;
}
async function getConversation(me, id) {
  const [c] = await sql`SELECT * FROM conversations WHERE id = ${id} AND lab_id = ${me.lab_id}`;
  if (!c) notFound();
  if (c.kind === "dm") {
    const [p] = await sql`SELECT 1 FROM conversation_participants WHERE conversation_id = ${c.id} AND member_id = ${me.id}`;
    if (!p) notFound();
  }
  return c;
}
// Conversations this person can see in the current lab, with unread counts and the latest message.
async function myConversations(me) {
  return sql`
    SELECT c.id, c.kind, c.name, c.topic, c.staff_only_posting, c.archived,
      (SELECT json_build_object('id', m.id, 'body', left(m.body, 140), 'created_at', m.created_at, 'author_id', m.author_id)
         FROM messages m WHERE m.conversation_id = c.id AND NOT m.deleted ORDER BY m.id DESC LIMIT 1) AS last,
      (SELECT COUNT(*)::int FROM messages m WHERE m.conversation_id = c.id AND NOT m.deleted
         AND m.id > COALESCE(r.last_read_id, 0) AND m.author_id IS DISTINCT FROM ${me.id}) AS unread,
      (SELECT json_build_object('id', o.id, 'full_name', o.full_name, 'email', o.email)
         FROM conversation_participants op JOIN members o ON o.id = op.member_id
         WHERE op.conversation_id = c.id AND op.member_id <> ${me.id} LIMIT 1) AS other
    FROM conversations c
    LEFT JOIN message_reads r ON r.conversation_id = c.id AND r.member_id = ${me.id}
    WHERE c.lab_id = ${me.lab_id} AND (
      (c.kind = 'channel' AND NOT c.archived) OR
      (c.kind = 'dm' AND EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id = c.id AND p.member_id = ${me.id})))`;
}

route("GET", "/conversations", async ({ me }) => {
  await ensureDefaultChannels(me.lab_id);
  const conversations = await myConversations(me);
  const people = await sql`
    SELECT m.id, m.full_name, m.email, lm.role, lm.position FROM lab_members lm JOIN members m ON m.id = lm.member_id
    WHERE lm.lab_id = ${me.lab_id} AND lm.active AND m.id <> ${me.id} ORDER BY m.full_name NULLS LAST, m.email`;
  const email = !!(Netlify.env.get("RESEND_API_KEY") && Netlify.env.get("EMAIL_FROM"));
  return json({ conversations, people, staff: isLabStaff(me), email_configured: email });
});

route("GET", "/messages/unread", async ({ me }) => {
  const [r] = await sql`
    SELECT COALESCE(SUM((SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND NOT m.deleted
        AND m.id > COALESCE(rd.last_read_id, 0) AND m.author_id IS DISTINCT FROM ${me.id})), 0)::int AS unread
    FROM conversations c LEFT JOIN message_reads rd ON rd.conversation_id = c.id AND rd.member_id = ${me.id}
    WHERE c.lab_id = ${me.lab_id} AND (
      (c.kind = 'channel' AND NOT c.archived) OR
      (c.kind = 'dm' AND EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id = c.id AND p.member_id = ${me.id})))`;
  return json(r);
});

route("POST", "/conversations", async ({ me, body }) => {
  if (body.kind === "dm") {
    const other = String(body.member_id || "");
    if (!other || other === me.id) return err("Choose someone to message");
    const [m] = await sql`SELECT 1 FROM lab_members WHERE lab_id = ${me.lab_id} AND member_id = ${other} AND active`;
    if (!m) return err("That person isn't an active member of this lab");
    const key = `${me.lab_id}:${[me.id, other].sort().join(":")}`;
    let [c] = await sql`SELECT * FROM conversations WHERE dm_key = ${key}`;
    if (!c) {
      [c] = await sql`INSERT INTO conversations (lab_id, kind, dm_key, created_by) VALUES (${me.lab_id}, 'dm', ${key}, ${me.id})
                      ON CONFLICT (dm_key) DO UPDATE SET dm_key = EXCLUDED.dm_key RETURNING *`;
      await sql`INSERT INTO conversation_participants (conversation_id, member_id) VALUES (${c.id}, ${me.id}), (${c.id}, ${other})
                ON CONFLICT DO NOTHING`;
    }
    return json(c, 201);
  }
  if (!isLabStaff(me)) deny("Only the PI and lab admins can create channels");
  const name = String(body.name || "").toLowerCase().replace(/^#/, "").replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  if (!name) return err("Give the channel a name");
  const [dup] = await sql`SELECT id FROM conversations WHERE lab_id = ${me.lab_id} AND kind = 'channel' AND lower(name) = ${name}`;
  if (dup) return err(`#${name} already exists`);
  const [c] = await sql`
    INSERT INTO conversations (lab_id, kind, name, topic, staff_only_posting, created_by)
    VALUES (${me.lab_id}, 'channel', ${name}, ${clean(String(body.topic || "").slice(0, 200))}, ${!!body.staff_only_posting}, ${me.id}) RETURNING *`;
  await log(me, "channel_created", "conversation", c.id, `#${name}`);
  return json(c, 201);
});

route("PUT", "/conversations/:id", async ({ me, params, body }) => {
  const c = await getConversation(me, params.id);
  if (c.kind !== "channel" || !isLabStaff(me)) deny();
  if (["general", "announcements"].includes(c.name) && body.archived) return err(`#${c.name} can't be archived`);
  await sql`UPDATE conversations SET
      topic = ${"topic" in body ? clean(String(body.topic || "").slice(0, 200)) : c.topic},
      archived = ${"archived" in body ? !!body.archived : c.archived}
    WHERE id = ${c.id}`;
  return json({ ok: true });
});

route("GET", "/conversations/:id/messages", async ({ me, params, query }) => {
  const c = await getConversation(me, params.id);
  const after = Number(query.get("after")) || 0;
  const before = Number(query.get("before")) || null;
  const rows = await sql`
    SELECT m.id, m.body, m.author_id, m.is_announcement, m.emailed_count, m.edited_at, m.deleted, m.created_at,
           a.full_name AS author_name, a.email AS author_email
    FROM messages m LEFT JOIN members a ON a.id = m.author_id
    WHERE m.conversation_id = ${c.id} AND m.id > ${after} AND (${before}::int IS NULL OR m.id < ${before})
    ORDER BY m.id DESC LIMIT 100`;
  for (const r of rows) if (r.deleted) r.body = "";
  const can_post = !c.archived && (!c.staff_only_posting || isLabStaff(me));
  return json({ conversation: c, messages: rows.reverse(), can_post, staff: isLabStaff(me) });
});

route("POST", "/conversations/:id/read", async ({ me, params, body }) => {
  const c = await getConversation(me, params.id);
  const last = Number(body.last_id) || 0;
  await sql`INSERT INTO message_reads (conversation_id, member_id, last_read_id) VALUES (${c.id}, ${me.id}, ${last})
            ON CONFLICT (conversation_id, member_id) DO UPDATE SET last_read_id = GREATEST(message_reads.last_read_id, EXCLUDED.last_read_id)`;
  return json({ ok: true });
});

async function postMessage(me, c, text, announcement = false) {
  const [m] = await sql`
    INSERT INTO messages (conversation_id, author_id, body, is_announcement) VALUES (${c.id}, ${me.id}, ${text}, ${announcement})
    RETURNING *`;
  await sql`INSERT INTO message_reads (conversation_id, member_id, last_read_id) VALUES (${c.id}, ${me.id}, ${m.id})
            ON CONFLICT (conversation_id, member_id) DO UPDATE SET last_read_id = GREATEST(message_reads.last_read_id, EXCLUDED.last_read_id)`;
  return m;
}
route("POST", "/conversations/:id/messages", async ({ me, params, body }) => {
  const c = await getConversation(me, params.id);
  if (c.archived) return err("This channel is archived");
  if (c.staff_only_posting && !isLabStaff(me)) deny(`Only the PI and lab admins can post in #${c.name}`);
  const text = String(body.body || "").trim();
  if (!text) return err("Write a message first");
  if (text.length > MSG_MAX) return err(`Messages can be up to ${MSG_MAX} characters`);
  return json(await postMessage(me, c, text), 201);
});

route("PUT", "/messages/:id", async ({ me, params, body }) => {
  const [m] = await sql`SELECT m.*, c.lab_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ${params.id}`;
  if (!m || m.lab_id !== me.lab_id || m.deleted) notFound();
  if (m.author_id !== me.id) deny("You can only edit your own messages");
  const text = String(body.body || "").trim();
  if (!text || text.length > MSG_MAX) return err("Message can't be empty or longer than 5000 characters");
  await sql`UPDATE messages SET body = ${text}, edited_at = NOW() WHERE id = ${m.id}`;
  return json({ ok: true });
});

route("DELETE", "/messages/:id", async ({ me, params }) => {
  const [m] = await sql`SELECT m.*, c.lab_id, c.kind FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ${params.id}`;
  if (!m || m.lab_id !== me.lab_id) notFound();
  if (m.kind === "dm") await getConversation(me, m.conversation_id);
  if (!(m.author_id === me.id || (m.kind === "channel" && isLabStaff(me)))) deny();
  await sql`UPDATE messages SET deleted = TRUE, body = '' WHERE id = ${m.id}`;
  return json({ ok: true });
});

// Email through Resend (https://resend.com) when RESEND_API_KEY and EMAIL_FROM are set.
async function sendEmail({ to, bcc, subject, text, replyTo }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Netlify.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: Netlify.env.get("EMAIL_FROM"), to, bcc, subject, text, reply_to: replyTo }),
  });
  if (!res.ok) throw new Error(`Email service error (${res.status}): ${(await res.text()).slice(0, 200)}`);
}

// An announcement goes in #announcements and to everyone's inbox.
route("POST", "/announcements", async ({ me, body, req }) => {
  if (!isLabStaff(me)) deny("Only the PI and lab admins can send announcements");
  const subject = String(body.subject || "").trim().slice(0, 150);
  const text = String(body.body || "").trim();
  if (!subject || !text) return err("Add a subject and a message");
  if (text.length > MSG_MAX) return err(`Announcements can be up to ${MSG_MAX} characters`);
  await ensureDefaultChannels(me.lab_id);
  const [c] = await sql`SELECT * FROM conversations WHERE lab_id = ${me.lab_id} AND kind = 'channel' AND name = 'announcements'`;
  const m = await postMessage(me, c, `**${subject}**\n\n${text}`, true);
  const recipients = (await sql`
    SELECT m.email FROM lab_members lm JOIN members m ON m.id = lm.member_id
    WHERE lm.lab_id = ${me.lab_id} AND lm.active AND m.active AND m.id <> ${me.id}`).map((r) => r.email);
  let emailed = 0, email_error = null;
  if (body.email !== false && recipients.length && Netlify.env.get("RESEND_API_KEY") && Netlify.env.get("EMAIL_FROM")) {
    const site = new URL(req.url).origin;
    const footer = `\n\n— ${me.full_name || me.email}, ${me.lab.name}\nRead and reply in the lab app: ${site}/messages/${c.id}`;
    try {
      for (let i = 0; i < recipients.length; i += 45) {
        await sendEmail({ to: me.email, bcc: recipients.slice(i, i + 45), subject: `[${me.lab.name}] ${subject}`, text: text + footer, replyTo: me.email });
        emailed += recipients.slice(i, i + 45).length;
      }
    } catch (e) { email_error = e.message; console.error(e); }
    await sql`UPDATE messages SET emailed_count = ${emailed} WHERE id = ${m.id}`;
  }
  await log(me, "announcement_sent", "message", m.id, subject);
  return json({ message: m, conversation_id: c.id, recipients, emailed, email_error }, 201);
});


// ---------- meeting scheduling ----------
// The organizer (lab owner or admin) offers time options; invitees mark when they're free through a
// personal link without logging in; the organizer books a time and sends a calendar invite with the
// meeting link. Emails and invites go out from the organizer's own Gmail / Google Calendar when connected.
const MAIL_SCOPES = ["openid", "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/calendar.events"].join(" ");
const mkey = (labId, memberId) => `gmail:${labId}:${memberId}`;
const newToken = () => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const MAX_SLOTS = 400, MAX_INVITEES = 300;
// A meeting link must be a plain web address (Zoom, Teams, Meet…); empty means in person / not decided yet.
function meetingLink(v) {
  const link = String(v || "").trim();
  if (link && !/^https?:\/\/[^\s<>"']+$/i.test(link)) throw new HttpError(400, "The meeting link should be a web address starting with https://");
  return link || null;
}
const requireScheduler = (me) => { if (!isLabStaff(me)) deny("Only the PI and lab admins can schedule meetings"); };
const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

async function mailAccount(me) {
  const lab = (await getSetting(gkey(me.lab_id))) || {};
  const m = (await getSetting(mkey(me.lab_id, me.id))) || {};
  return { client_id: lab.client_id, client_secret: lab.client_secret, has_client: !!(lab.client_id && lab.client_secret),
    refresh_token: lab.client_id && m.client_id === lab.client_id ? m.refresh_token : null, email: m.email || null, raw: m };
}
async function mailToken(me) {
  const a = await mailAccount(me);
  if (!a.refresh_token) return null;
  try { return await googleAccessToken(a); }
  catch { throw new HttpError(400, "Your Google connection expired or was removed. Reconnect Gmail & Calendar in Scheduling."); }
}

route("GET", "/scheduling/google", async ({ me, req }) => {
  requireScheduler(me);
  const a = await mailAccount(me);
  return json({ has_client: a.has_client, connected: !!a.refresh_token, email: a.email, owner: me.role === "owner", redirect_uri: driveRedirect(req) });
});
route("POST", "/scheduling/google/connect", async ({ me, req }) => {
  requireScheduler(me);
  const a = await mailAccount(me);
  if (!a.has_client) return err("The lab owner needs to set up the Google app first (Lab settings → Google Drive backup, steps 1–7)");
  const state = `${me.lab_id}.${crypto.randomUUID()}.mail`;
  await setSetting(mkey(me.lab_id, me.id), { ...a.raw, oauth_state: state, oauth_state_at: Date.now() });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: a.client_id, redirect_uri: driveRedirect(req), response_type: "code", scope: MAIL_SCOPES,
    access_type: "offline", prompt: "consent", state,
  }).toString();
  return json({ url: url.href });
});
async function mailCallback(user, req, query) {
  const back = (q) => Response.redirect(new URL(`/scheduling?${q}`, req.url).href, 302);
  try {
    const me = inLab(user, Number(String(query.get("state")).split(".")[0]));
    if (!me || !isLabStaff(me)) return back("google_error=expired");
    if (query.get("error")) return back(`google_error=${encodeURIComponent(query.get("error"))}`);
    const a = await mailAccount(me);
    if (!a.raw.oauth_state || query.get("state") !== a.raw.oauth_state || Date.now() - a.raw.oauth_state_at > 15 * 60 * 1000) return back("google_error=expired");
    const tokens = await exchangeCode(a, query.get("code"), driveRedirect(req));
    if (!tokens.refresh_token) return back("google_error=no_refresh_token");
    const granted = String(tokens.scope || MAIL_SCOPES);
    if (!granted.includes("gmail.send") || !granted.includes("calendar.events")) return back("google_error=missing_permissions");
    let email = null;
    try {
      const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      email = (await r.json()).email || null;
    } catch { /* ignore */ }
    await setSetting(mkey(me.lab_id, me.id), { client_id: a.client_id, refresh_token: tokens.refresh_token, email });
    await log(me, "google_mail_connected", null, null, `Gmail & Google Calendar connected (${email || "account"})`);
    return back("google=connected");
  } catch (e) {
    console.error(e);
    return back(`google_error=${encodeURIComponent(e.message || "failed")}`);
  }
}
route("POST", "/scheduling/google/disconnect", async ({ me }) => {
  requireScheduler(me);
  const a = await mailAccount(me);
  if (a.raw.refresh_token) {
    try { await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(a.raw.refresh_token)}`, { method: "POST" }); } catch { /* ignore */ }
  }
  await setSetting(mkey(me.lab_id, me.id), {});
  await log(me, "google_mail_disconnected", null, null, "Gmail & Google Calendar disconnected");
  return json({ ok: true });
});

// --- email through the organizer's Gmail ---
const b64url = (str) => Buffer.from(str, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encHeader = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`);
const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cleanHeader = (v) => String(v || "").replace(/[\r\n]+/g, " ").trim();
async function gmailSend(token, { to, toName, subject, text, html, replyTo }) {
  const boundary = "b" + crypto.randomUUID().replace(/-/g, "");
  const lines = [
    `To: ${toName ? `${encHeader(`"${cleanHeader(toName).replace(/"/g, "")}"`)} ` : ""}<${cleanHeader(to)}>`,
    replyTo ? `Reply-To: ${cleanHeader(replyTo)}` : null,
    `Subject: ${encHeader(cleanHeader(subject))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from(text, "utf8").toString("base64"),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from(html, "utf8").toString("base64"),
    `--${boundary}--`, "",
  ].filter((l) => l !== null);
  // No From header: Gmail sends from the connected account under its usual name.
  const raw = lines.join("\r\n");
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: b64url(raw) }),
  });
  if (!res.ok) {
    const t = await res.text();
    if (res.status === 403 && /has not been used|disabled/i.test(t)) throw new HttpError(400, "Turn on the Gmail API in your Google Cloud project (see the setup steps in Scheduling), then try again.");
    throw new HttpError(502, `Gmail didn't send the message (${res.status}). ${t.slice(0, 160)}`);
  }
  return res.json();
}

function emailHtml({ heading, intro, buttonText, buttonUrl, after, lab }) {
  const p = (t) => `<p style="margin:0 0 14px;line-height:1.5">${escHtml(t).replace(/\n/g, "<br>")}</p>`;
  return `<!doctype html><html><body style="margin:0;background:#f5f4ef;font-family:Arial,Helvetica,sans-serif;color:#1d2b26">
<div style="max-width:560px;margin:0 auto;padding:24px 16px"><div style="background:#fff;border:1px solid #e3e1d9;border-radius:12px;padding:24px">
<h2 style="margin:0 0 14px;font-size:20px">${escHtml(heading)}</h2>${intro.map(p).join("")}
${buttonUrl ? `<p style="margin:22px 0"><a href="${escHtml(buttonUrl)}" style="background:#1f6f54;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block">${escHtml(buttonText)}</a></p>
<p style="margin:0 0 14px;font-size:12px;color:#6b756f">Or copy this link: ${escHtml(buttonUrl)}</p>` : ""}${(after || []).map(p).join("")}
</div><p style="font-size:12px;color:#8a918c;text-align:center;margin-top:14px">${escHtml(lab)} · sent with Research Lab Hub. No account or login is needed.</p></div></body></html>`;
}

// --- dates ---
const fmtWhen = (d, tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(d));
const fmtDay = (d, tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(new Date(d));
const icsDate = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (v) => String(v || "").replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (c) => "\\" + c);
function icsFor(poll, organizer, method = "PUBLISH") {
  const fold = (line) => line.match(/.{1,73}/g).join("\r\n ");
  const desc = [poll.description, poll.meeting_link && `Join: ${poll.meeting_link}`, poll.meeting_details].filter(Boolean).join("\n\n");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Research Lab Hub//Scheduling//EN", `METHOD:${method}`, "BEGIN:VEVENT",
    `UID:meeting-${poll.id}@research-lab-hub`, `DTSTAMP:${icsDate(new Date())}`, `DTSTART:${icsDate(poll.final_start)}`, `DTEND:${icsDate(poll.final_end)}`,
    `SUMMARY:${icsText(poll.title)}`, desc && `DESCRIPTION:${icsText(desc)}`, poll.meeting_link && `LOCATION:${icsText(poll.meeting_link)}`,
    poll.meeting_link && `URL:${icsText(poll.meeting_link)}`,
    organizer?.email && `ORGANIZER;CN=${icsText(organizer.full_name || organizer.email)}:mailto:${organizer.email}`,
    `STATUS:${poll.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`, "END:VEVENT", "END:VCALENDAR", ""]
    .filter(Boolean).map(fold).join("\r\n");
}

// --- polls (organizer side) ---
async function getPoll(me, id) {
  const [p] = await sql`SELECT * FROM meeting_polls WHERE id = ${id} AND lab_id = ${me.lab_id}`;
  if (!p) notFound();
  return p;
}
const canManagePoll = (me, p) => p.organizer_id === me.id || me.role === "owner";
async function cleanInvitees(list) {
  const out = [], seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const email = String(raw?.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email) || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name: clean(String(raw?.name || "").trim().slice(0, 120)) });
  }
  return out;
}
function cleanSlots(list) {
  const out = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    const d = new Date(v);
    if (!isNaN(d) && d.getTime() > Date.now() - 24 * 3600e3 && d.getTime() < Date.now() + 400 * 24 * 3600e3) out.add(d.toISOString());
  }
  return [...out].sort();
}
async function addInvitees(pollId, labId, list) {
  for (const inv of list) {
    const [mem] = await sql`SELECT m.id FROM members m JOIN lab_members lm ON lm.member_id = m.id AND lm.lab_id = ${labId} WHERE lower(m.email) = ${inv.email}`;
    await sql`INSERT INTO poll_invitees (poll_id, name, email, token, member_id) VALUES (${pollId}, ${inv.name}, ${inv.email}, ${newToken()}, ${mem?.id || null})
              ON CONFLICT (poll_id, email) DO NOTHING`;
  }
}

route("GET", "/polls", async ({ me }) => {
  requireScheduler(me);
  const rows = await sql`
    SELECT p.id, p.title, p.status, p.duration_min, p.timezone, p.final_start, p.deadline, p.created_at, p.organizer_id,
      o.full_name AS organizer_name, o.email AS organizer_email,
      (SELECT COUNT(*)::int FROM poll_invitees i WHERE i.poll_id = p.id) AS invited,
      (SELECT COUNT(*)::int FROM poll_invitees i WHERE i.poll_id = p.id AND i.responded_at IS NOT NULL) AS responded,
      (SELECT MIN(starts_at) FROM poll_slots s WHERE s.poll_id = p.id) AS first_slot,
      (SELECT MAX(starts_at) FROM poll_slots s WHERE s.poll_id = p.id) AS last_slot
    FROM meeting_polls p LEFT JOIN members o ON o.id = p.organizer_id
    WHERE p.lab_id = ${me.lab_id}
    ORDER BY (p.status = 'open') DESC, COALESCE(p.final_start, p.created_at) DESC`;
  return json(rows);
});

route("POST", "/polls", async ({ me, body }) => {
  requireScheduler(me);
  const title = String(body.title || "").trim().slice(0, 150);
  const duration = Math.round(Number(body.duration_min));
  const tz = String(body.timezone || "");
  const slots = cleanSlots(body.slots);
  const invitees = await cleanInvitees(body.invitees);
  if (!title) return err("Give the meeting a title");
  if (!(duration >= 5 && duration <= 480)) return err("Meeting length must be between 5 minutes and 8 hours");
  if (!validZone(tz)) return err("Unknown time zone");
  if (!slots.length) return err("Add at least one time option");
  if (slots.length > MAX_SLOTS) return err(`Up to ${MAX_SLOTS} time options per meeting`);
  if (invitees.length > MAX_INVITEES) return err(`Up to ${MAX_INVITEES} people per meeting`);
  const link = meetingLink(body.meeting_link);
  const deadline = body.deadline ? new Date(body.deadline) : null;
  const [p] = await sql`
    INSERT INTO meeting_polls (lab_id, organizer_id, title, description, duration_min, timezone, public_token, allow_public, deadline, meeting_link, meeting_details)
    VALUES (${me.lab_id}, ${me.id}, ${title}, ${clean(String(body.description || "").slice(0, 4000))}, ${duration}, ${tz}, ${newToken()},
            ${body.allow_public !== false}, ${deadline && !isNaN(deadline) ? deadline.toISOString() : null}, ${link}, ${clean(String(body.meeting_details || "").trim().slice(0, 2000))})
    RETURNING *`;
  for (const t of slots) await sql`INSERT INTO poll_slots (poll_id, starts_at) VALUES (${p.id}, ${t}) ON CONFLICT DO NOTHING`;
  await addInvitees(p.id, me.lab_id, invitees);
  await log(me, "meeting_poll_created", "meeting_poll", p.id, title);
  return json(p, 201);
});

route("GET", "/polls/:id", async ({ me, params, req }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  const origin = new URL(req.url).origin;
  const slots = await sql`
    SELECT s.id, s.starts_at,
      COALESCE(json_agg(json_build_object('invitee_id', a.invitee_id, 'answer', a.answer)) FILTER (WHERE a.invitee_id IS NOT NULL), '[]') AS answers
    FROM poll_slots s LEFT JOIN poll_answers a ON a.slot_id = s.id
    WHERE s.poll_id = ${p.id} GROUP BY s.id ORDER BY s.starts_at`;
  const invitees = await sql`
    SELECT id, name, email, token, member_id, self_added, timezone, comment, invited_at, reminded_at, responded_at, include_in_invite
    FROM poll_invitees WHERE poll_id = ${p.id} ORDER BY created_at, id`;
  for (const i of invitees) { i.link = `${origin}/meet/${i.token}`; delete i.token; }
  const [org] = await sql`SELECT full_name, email FROM members WHERE id = ${p.organizer_id}`;
  const a = await mailAccount(me);
  return json({ poll: { ...p, public_link: `${origin}/meet/join/${p.public_token}`, public_token: undefined }, slots, invitees,
    organizer: org || null, can_manage: canManagePoll(me, p), google: { has_client: a.has_client, connected: !!a.refresh_token, email: a.email } });
});

route("PUT", "/polls/:id", async ({ me, params, body }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!canManagePoll(me, p)) deny("Only the organizer or the lab owner can change this meeting");
  const title = "title" in body ? String(body.title || "").trim().slice(0, 150) : p.title;
  if (!title) return err("Give the meeting a title");
  let duration = p.duration_min;
  if ("duration_min" in body) {
    duration = Math.round(Number(body.duration_min));
    if (!(duration >= 5 && duration <= 480)) return err("Meeting length must be between 5 minutes and 8 hours");
  }
  const deadline = "deadline" in body ? (body.deadline ? new Date(body.deadline) : null) : p.deadline;
  await sql`UPDATE meeting_polls SET title = ${title},
      description = ${"description" in body ? clean(String(body.description || "").slice(0, 4000)) : p.description},
      duration_min = ${duration}, allow_public = ${"allow_public" in body ? !!body.allow_public : p.allow_public},
      deadline = ${deadline && !isNaN(new Date(deadline)) ? new Date(deadline).toISOString() : null},
      meeting_link = ${"meeting_link" in body ? meetingLink(body.meeting_link) : p.meeting_link},
      meeting_details = ${"meeting_details" in body ? clean(String(body.meeting_details || "").trim().slice(0, 2000)) : p.meeting_details},
      updated_at = NOW()
    WHERE id = ${p.id}`;
  if (Array.isArray(body.slots)) {
    const want = cleanSlots(body.slots);
    if (!want.length) return err("Keep at least one time option");
    if (want.length > MAX_SLOTS) return err(`Up to ${MAX_SLOTS} time options per meeting`);
    const have = await sql`SELECT id, starts_at FROM poll_slots WHERE poll_id = ${p.id}`;
    const keep = new Set(want);
    for (const h of have) if (!keep.has(new Date(h.starts_at).toISOString())) await sql`DELETE FROM poll_slots WHERE id = ${h.id}`;
    for (const t of want) await sql`INSERT INTO poll_slots (poll_id, starts_at) VALUES (${p.id}, ${t}) ON CONFLICT DO NOTHING`;
  }
  return json({ ok: true });
});

route("DELETE", "/polls/:id", async ({ me, params }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!canManagePoll(me, p)) deny("Only the organizer or the lab owner can delete this meeting");
  await sql`DELETE FROM meeting_polls WHERE id = ${p.id}`;
  await log(me, "meeting_poll_deleted", "meeting_poll", p.id, p.title);
  return json({ ok: true });
});

route("POST", "/polls/:id/invitees", async ({ me, params, body }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  const list = await cleanInvitees(body.invitees);
  if (!list.length) return err("Add at least one valid email address");
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM poll_invitees WHERE poll_id = ${p.id}`;
  if (n + list.length > MAX_INVITEES) return err(`Up to ${MAX_INVITEES} people per meeting`);
  await addInvitees(p.id, me.lab_id, list);
  return json({ ok: true });
});
route("PUT", "/poll-invitees/:id", async ({ me, params, body }) => {
  requireScheduler(me);
  const [i] = await sql`SELECT i.* FROM poll_invitees i JOIN meeting_polls p ON p.id = i.poll_id WHERE i.id = ${params.id} AND p.lab_id = ${me.lab_id}`;
  if (!i) notFound();
  await sql`UPDATE poll_invitees SET include_in_invite = ${"include_in_invite" in body ? !!body.include_in_invite : i.include_in_invite},
    name = ${"name" in body ? clean(String(body.name || "").trim().slice(0, 120)) : i.name} WHERE id = ${i.id}`;
  return json({ ok: true });
});
route("DELETE", "/poll-invitees/:id", async ({ me, params }) => {
  requireScheduler(me);
  const [i] = await sql`SELECT i.id FROM poll_invitees i JOIN meeting_polls p ON p.id = i.poll_id WHERE i.id = ${params.id} AND p.lab_id = ${me.lab_id}`;
  if (!i) notFound();
  await sql`DELETE FROM poll_invitees WHERE id = ${i.id}`;
  return json({ ok: true });
});

// Email each person their personal link: the first invitation, or a reminder to those who haven't answered.
route("POST", "/polls/:id/send", async ({ me, params, body, req }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (p.status !== "open") return err("This meeting is no longer collecting availability");
  const kind = body.kind === "reminder" ? "reminder" : "invite";
  const ids = Array.isArray(body.invitee_ids) ? body.invitee_ids.map(Number) : null;
  let list = await sql`SELECT * FROM poll_invitees WHERE poll_id = ${p.id} ORDER BY id`;
  if (ids) list = list.filter((i) => ids.includes(i.id));
  else if (kind === "invite") list = list.filter((i) => !i.invited_at);
  else list = list.filter((i) => !i.responded_at);
  if (!list.length) return err(kind === "invite" ? "Everyone has already been sent an invitation" : "Everyone has already answered");
  const origin = new URL(req.url).origin;
  const token = await mailToken(me);
  const note = String(body.message || "").trim().slice(0, 2000);
  const [org] = await sql`SELECT full_name, email FROM members WHERE id = ${me.id}`;
  const fromName = org.full_name || org.email;
  const [first] = await sql`SELECT MIN(starts_at) AS a, MAX(starts_at) AS b FROM poll_slots WHERE poll_id = ${p.id}`;
  const range = first.a ? (fmtDay(first.a, p.timezone) === fmtDay(first.b, p.timezone) ? fmtDay(first.a, p.timezone) : `${fmtDay(first.a, p.timezone)} – ${fmtDay(first.b, p.timezone)}`) : "";
  const results = [];
  for (const i of list) {
    const link = `${origin}/meet/${i.token}`;
    const subject = kind === "invite" ? `When are you free? ${p.title}` : `Reminder: please share your availability for ${p.title}`;
    const hello = i.name ? `Hi ${i.name.split(" ")[0]},` : "Hello,";
    const intro = [hello,
      kind === "invite"
        ? `${fromName} would like to find a time for "${p.title}" (${p.duration_min} minutes)${range ? `, between ${range}` : ""}. Please mark the times that work for you. It takes about a minute and you don't need an account.`
        : `This is a reminder to mark when you're free for "${p.title}"${p.deadline ? ` by ${fmtWhen(p.deadline, p.timezone)}` : ""}.`];
    if (note) intro.push(note);
    if (p.description && kind === "invite") intro.push(p.description);
    const after = [p.deadline && kind === "invite" ? `Please reply by ${fmtWhen(p.deadline, p.timezone)}.` : null, `Thank you,\n${fromName}`].filter(Boolean);
    if (token) {
      try {
        await gmailSend(token, { to: i.email, toName: i.name, subject, fromName, replyTo: org.email,
          text: `${intro.join("\n\n")}\n\nChoose your times: ${link}\n\n${after.join("\n\n")}`,
          html: emailHtml({ heading: p.title, intro, buttonText: "Choose the times that work for me", buttonUrl: link, after, lab: me.lab.name }) });
        results.push({ id: i.id, email: i.email, sent: true });
        if (kind === "invite") await sql`UPDATE poll_invitees SET invited_at = NOW() WHERE id = ${i.id}`;
        else await sql`UPDATE poll_invitees SET reminded_at = NOW() WHERE id = ${i.id}`;
      } catch (e) {
        if (e instanceof HttpError && e.status === 400) throw e;
        results.push({ id: i.id, email: i.email, sent: false, error: e.message });
      }
    } else {
      results.push({ id: i.id, email: i.email, name: i.name, sent: false, link, subject, body: `${intro.join("\n\n")}\n\nChoose your times: ${link}\n\n${after.join("\n\n")}` });
    }
  }
  if (!token && body.mark_sent) {
    const sentIds = results.map((r) => r.id);
    if (kind === "invite") await sql`UPDATE poll_invitees SET invited_at = NOW() WHERE id = ANY(${sentIds})`;
    else await sql`UPDATE poll_invitees SET reminded_at = NOW() WHERE id = ANY(${sentIds})`;
  }
  const sent = results.filter((r) => r.sent).length;
  if (sent) await log(me, kind === "invite" ? "meeting_invites_sent" : "meeting_reminders_sent", "meeting_poll", p.id, `${p.title} (${sent})`);
  return json({ via: token ? "gmail" : "manual", sent, results });
});

// Book the chosen time: Google Calendar invite with the meeting link when connected, otherwise an .ics file.
route("POST", "/polls/:id/schedule", async ({ me, params, body, req }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!canManagePoll(me, p)) deny("Only the organizer or the lab owner can book this meeting");
  let start = body.start ? new Date(body.start) : null;
  if (body.slot_id) {
    const [s] = await sql`SELECT starts_at FROM poll_slots WHERE id = ${body.slot_id} AND poll_id = ${p.id}`;
    if (!s) return err("That time option isn't part of this meeting");
    start = new Date(s.starts_at);
  }
  if (!start || isNaN(start)) return err("Choose a time");
  const link = "meeting_link" in body ? meetingLink(body.meeting_link) : p.meeting_link;
  const end = new Date(start.getTime() + p.duration_min * 60000);
  if (Array.isArray(body.attendee_ids)) {
    const ids = body.attendee_ids.map(Number);
    await sql`UPDATE poll_invitees SET include_in_invite = (id = ANY(${ids})) WHERE poll_id = ${p.id}`;
  }
  const [poll] = await sql`
    UPDATE meeting_polls SET status = 'scheduled', final_start = ${start.toISOString()}, final_end = ${end.toISOString()},
      meeting_link = ${link}, meeting_details = ${"meeting_details" in body ? clean(String(body.meeting_details || "").trim().slice(0, 2000)) : p.meeting_details}, updated_at = NOW()
    WHERE id = ${p.id} RETURNING *`;
  const attendees = await sql`SELECT name, email FROM poll_invitees WHERE poll_id = ${p.id} AND include_in_invite ORDER BY id`;
  let calendar = null, calendar_error = null;
  if (body.send_calendar !== false) {
    const token = await mailToken(me);
    if (token) {
      const origin = new URL(req.url).origin;
      const event = {
        summary: poll.title,
        description: [poll.description, poll.meeting_link && `Join: ${poll.meeting_link}`, poll.meeting_details,
          `Scheduled with Research Lab Hub: ${origin}`].filter(Boolean).join("\n\n"),
        location: poll.meeting_link || undefined,
        start: { dateTime: poll.final_start.toISOString ? poll.final_start.toISOString() : poll.final_start, timeZone: poll.timezone },
        end: { dateTime: poll.final_end.toISOString ? poll.final_end.toISOString() : poll.final_end, timeZone: poll.timezone },
        attendees: attendees.map((a) => ({ email: a.email, displayName: a.name || undefined })),
        reminders: { useDefault: true },
      };
      const base = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
      const url = p.calendar_event_id ? `${base}/${encodeURIComponent(p.calendar_event_id)}?sendUpdates=all` : `${base}?sendUpdates=all`;
      const res = await fetch(url, { method: p.calendar_event_id ? "PATCH" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(event) });
      if (res.ok) {
        const ev = await res.json();
        await sql`UPDATE meeting_polls SET calendar_event_id = ${ev.id}, calendar_event_link = ${ev.htmlLink || null} WHERE id = ${p.id}`;
        calendar = { id: ev.id, link: ev.htmlLink || null, invited: attendees.length };
      } else {
        const t = await res.text();
        calendar_error = res.status === 403 && /has not been used|disabled/i.test(t)
          ? "Turn on the Google Calendar API in your Google Cloud project, then press Send invite again."
          : `Google Calendar didn't accept the invite (${res.status}).`;
        console.error("calendar", res.status, t.slice(0, 300));
      }
    }
  }
  await log(me, "meeting_scheduled", "meeting_poll", p.id, `${poll.title}: ${fmtWhen(start, poll.timezone)}`);
  return json({ ok: true, calendar, calendar_error, attendees });
});

route("POST", "/polls/:id/cancel", async ({ me, params, body }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!canManagePoll(me, p)) deny("Only the organizer or the lab owner can cancel this meeting");
  let calendar_cancelled = false;
  if (p.calendar_event_id && body.notify !== false) {
    const token = await mailToken(me);
    if (token) {
      const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(p.calendar_event_id)}?sendUpdates=all`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      calendar_cancelled = res.ok || res.status === 410 || res.status === 404;
    }
  }
  await sql`UPDATE meeting_polls SET status = 'cancelled', calendar_event_id = ${calendar_cancelled ? null : p.calendar_event_id}, updated_at = NOW() WHERE id = ${p.id}`;
  await log(me, "meeting_cancelled", "meeting_poll", p.id, p.title);
  return json({ ok: true, calendar_cancelled });
});
// Back to collecting availability (e.g. to pick another time). Any Google invite stays until rebooked or cancelled.
route("POST", "/polls/:id/reopen", async ({ me, params }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!canManagePoll(me, p)) deny();
  await sql`UPDATE meeting_polls SET status = 'open', updated_at = NOW() WHERE id = ${p.id}`;
  return json({ ok: true });
});
route("GET", "/polls/:id/invite.ics", async ({ me, params }) => {
  requireScheduler(me);
  const p = await getPoll(me, params.id);
  if (!p.final_start) notFound();
  const [org] = await sql`SELECT full_name, email FROM members WHERE id = ${p.organizer_id}`;
  return new Response(icsFor(p, org), { headers: { "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": `attachment; filename="meeting-${p.id}.ics"` } });
});


// --- saved email groups (shared by the lab owner and admins) ---
route("GET", "/contact-groups", async ({ me }) => {
  requireScheduler(me);
  return json(await sql`SELECT g.id, g.name, g.people, g.updated_at, m.full_name AS created_by_name
    FROM contact_groups g LEFT JOIN members m ON m.id = g.created_by WHERE g.lab_id = ${me.lab_id} ORDER BY lower(g.name)`);
});
async function groupInput(body) {
  const name = clean(String(body.name || "").trim().slice(0, 80));
  const people = await cleanInvitees(body.people);
  if (!name) throw new HttpError(400, "Give the group a name");
  if (!people.length) throw new HttpError(400, "Add at least one valid email address");
  if (people.length > MAX_INVITEES) throw new HttpError(400, `Up to ${MAX_INVITEES} people per group`);
  return { name, people };
}
route("POST", "/contact-groups", async ({ me, body }) => {
  requireScheduler(me);
  const { name, people } = await groupInput(body);
  const [dup] = await sql`SELECT id FROM contact_groups WHERE lab_id = ${me.lab_id} AND lower(name) = lower(${name})`;
  if (dup) return err(`A group called "${name}" already exists`);
  const [g] = await sql`INSERT INTO contact_groups (lab_id, name, people, created_by) VALUES (${me.lab_id}, ${name}, ${JSON.stringify(people)}::jsonb, ${me.id}) RETURNING *`;
  return json(g, 201);
});
route("PUT", "/contact-groups/:id", async ({ me, params, body }) => {
  requireScheduler(me);
  const [g] = await sql`SELECT * FROM contact_groups WHERE id = ${params.id} AND lab_id = ${me.lab_id}`;
  if (!g) notFound();
  const { name, people } = await groupInput({ name: body.name ?? g.name, people: body.people ?? g.people });
  const [dup] = await sql`SELECT id FROM contact_groups WHERE lab_id = ${me.lab_id} AND lower(name) = lower(${name}) AND id <> ${g.id}`;
  if (dup) return err(`A group called "${name}" already exists`);
  await sql`UPDATE contact_groups SET name = ${name}, people = ${JSON.stringify(people)}::jsonb, updated_at = NOW() WHERE id = ${g.id}`;
  return json({ ok: true });
});
route("DELETE", "/contact-groups/:id", async ({ me, params }) => {
  requireScheduler(me);
  const [g] = await sql`DELETE FROM contact_groups WHERE id = ${params.id} AND lab_id = ${me.lab_id} RETURNING id`;
  if (!g) notFound();
  return json({ ok: true });
});

// --- public pages (no login): personal availability links and the shareable sign-up link ---
async function publicPoll(p) {
  const [org] = await sql`SELECT full_name, email FROM members WHERE id = ${p.organizer_id}`;
  const [lab] = await sql`SELECT name FROM labs WHERE id = ${p.lab_id}`;
  const slots = await sql`SELECT id, starts_at FROM poll_slots WHERE poll_id = ${p.id} ORDER BY starts_at`;
  return { title: p.title, description: p.description, duration_min: p.duration_min, timezone: p.timezone, deadline: p.deadline,
    status: p.status, organizer: org ? org.full_name || org.email : null, lab: lab?.name || null, slots };
}
async function inviteeByToken(token) {
  if (!/^[a-f0-9]{40}$/.test(token)) notFound();
  const [i] = await sql`SELECT i.*, row_to_json(p) AS poll FROM poll_invitees i JOIN meeting_polls p ON p.id = i.poll_id WHERE i.token = ${token}`;
  if (!i) notFound();
  return i;
}
route("GET", "/public/meet/:token", async ({ params }) => {
  const i = await inviteeByToken(params.token);
  const p = i.poll;
  const answers = await sql`SELECT slot_id, answer FROM poll_answers WHERE invitee_id = ${i.id}`;
  const out = await publicPoll(p);
  if (p.status === "scheduled" && i.include_in_invite) {
    Object.assign(out, { final_start: p.final_start, final_end: p.final_end, meeting_link: p.meeting_link, meeting_details: p.meeting_details });
  } else if (p.status === "scheduled") {
    out.final_start = p.final_start; // a time was chosen, but this person isn't on the invite
    out.not_invited = true;
  }
  return json({ ...out, me: { name: i.name, email: i.email, comment: i.comment, timezone: i.timezone, responded_at: i.responded_at,
    answers: Object.fromEntries(answers.map((a) => [a.slot_id, a.answer])) } });
}, { public: true });

route("PUT", "/public/meet/:token", async ({ params, body }) => {
  const i = await inviteeByToken(params.token);
  if (i.poll.status !== "open") return err(i.poll.status === "scheduled" ? "A time has already been chosen for this meeting" : "This meeting was cancelled");
  const slotIds = new Set((await sql`SELECT id FROM poll_slots WHERE poll_id = ${i.poll_id}`).map((s) => s.id));
  const answers = Object.entries(body.answers && typeof body.answers === "object" ? body.answers : {})
    .map(([k, v]) => [Number(k), v === "maybe" ? "maybe" : "yes"]).filter(([k, v]) => slotIds.has(k) && v);
  await sql`DELETE FROM poll_answers WHERE invitee_id = ${i.id}`;
  for (const [slot, answer] of answers) await sql`INSERT INTO poll_answers (invitee_id, slot_id, answer) VALUES (${i.id}, ${slot}, ${answer})`;
  const tz = body.timezone && validZone(String(body.timezone)) ? String(body.timezone) : i.timezone;
  await sql`UPDATE poll_invitees SET responded_at = NOW(), timezone = ${tz},
      comment = ${clean(String(body.comment || "").trim().slice(0, 1000))},
      name = ${body.name ? String(body.name).trim().slice(0, 120) : i.name} WHERE id = ${i.id}`;
  return json({ ok: true, saved: answers.length });
}, { public: true });

route("GET", "/public/meet/:token/invite.ics", async ({ params }) => {
  const i = await inviteeByToken(params.token);
  if (i.poll.status !== "scheduled" || !i.include_in_invite) notFound();
  const [org] = await sql`SELECT full_name, email FROM members WHERE id = ${i.poll.organizer_id}`;
  return new Response(icsFor(i.poll, org), { headers: { "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": `attachment; filename="meeting.ics"` } });
}, { public: true });

async function pollByPublicToken(token) {
  if (!/^[a-f0-9]{40}$/.test(token)) notFound();
  const [p] = await sql`SELECT * FROM meeting_polls WHERE public_token = ${token}`;
  if (!p || !p.allow_public) notFound();
  return p;
}
route("GET", "/public/join/:token", async ({ params }) => {
  const p = await pollByPublicToken(params.token);
  const out = await publicPoll(p);
  delete out.slots;
  return json(out);
}, { public: true });
// Someone with the shareable link adds themselves and gets their own personal link.
// An email already on the list never gets that person's link back here: it is re-sent to that inbox instead.
route("POST", "/public/join/:token", async ({ params, body, req }) => {
  const p = await pollByPublicToken(params.token);
  if (p.status !== "open") return err("This meeting is no longer collecting availability");
  const email = String(body.email || "").trim().toLowerCase();
  const name = String(body.name || "").trim().slice(0, 120);
  if (!name) return err("Please enter your name");
  if (!EMAIL_RE.test(email)) return err("Please enter a valid email address");
  const [existing] = await sql`SELECT * FROM poll_invitees WHERE poll_id = ${p.id} AND email = ${email}`;
  if (existing) {
    let resent = false;
    const [org] = await sql`SELECT m.id, m.full_name, m.email, lm.role FROM members m JOIN lab_members lm ON lm.member_id = m.id AND lm.lab_id = ${p.lab_id} WHERE m.id = ${p.organizer_id}`;
    if (org) {
      try {
        const token = await mailToken({ id: org.id, lab_id: p.lab_id });
        if (token) {
          const link = `${new URL(req.url).origin}/meet/${existing.token}`;
          const [lab] = await sql`SELECT name FROM labs WHERE id = ${p.lab_id}`;
          await gmailSend(token, { to: email, toName: existing.name, subject: `Your link for ${p.title}`, fromName: org.full_name || org.email, replyTo: org.email,
            text: `Here is your personal link to mark your availability for "${p.title}": ${link}`,
            html: emailHtml({ heading: p.title, intro: ["Here is your personal link to mark when you're free."], buttonText: "Choose my times", buttonUrl: link, after: [], lab: lab?.name || "" }) });
          resent = true;
        }
      } catch (e) { console.error(e); }
    }
    return json({ exists: true, resent }, 200);
  }
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM poll_invitees WHERE poll_id = ${p.id}`;
  if (n >= MAX_INVITEES) return err("This meeting is full");
  const [mem] = await sql`SELECT m.id FROM members m JOIN lab_members lm ON lm.member_id = m.id AND lm.lab_id = ${p.lab_id} WHERE lower(m.email) = ${email}`;
  const [i] = await sql`INSERT INTO poll_invitees (poll_id, name, email, token, member_id, self_added) VALUES (${p.id}, ${name}, ${email}, ${newToken()}, ${mem?.id || null}, TRUE)
                        RETURNING token`;
  return json({ token: i.token }, 201);
}, { public: true });

// ---------- entry point ----------
export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/(\.netlify\/functions\/)?api/, "") || "/";
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = path.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let me = null;
      if (!r.public) {
        const user = await currentUser();
        const header = req.headers.get("x-lab-id");
        if (r.lab === false) me = user;
        else {
          me = inLab(user, header || null) || (r.lab === "optional" ? user : null);
          if (!me) return json({ error: "Choose or join a lab first", code: "no_lab" }, 409);
        }
      }
      let body = {};
      if (["POST", "PUT", "DELETE"].includes(req.method) && (req.headers.get("content-type") || "").includes("application/json")) {
        try { body = await req.json(); } catch { body = {}; }
      }
      return await r.handler({ me, body, params, query: url.searchParams, req });
    }
    return err("Not found", 404);
  } catch (e) {
    if (e instanceof HttpError) return err(e.message, e.status);
    console.error(e);
    return err("Server error", 500);
  }
};

export const config = { path: "/api/*" };

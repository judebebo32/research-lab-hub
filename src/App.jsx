import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { Routes, Route, NavLink, Navigate, useLocation } from "react-router-dom";
import { getUser, logout, onAuthChange } from "@netlify/identity";
import { api, who } from "./api.js";
import { PLATFORM_NAME, getLabId, setLabId } from "./config.js";
import Login from "./pages/Login.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Protocols from "./pages/Protocols.jsx";
import ProtocolEditor from "./pages/ProtocolEditor.jsx";
import ProtocolView from "./pages/ProtocolView.jsx";
import Inventory from "./pages/Inventory.jsx";
import Activity from "./pages/Activity.jsx";
import Members from "./pages/Members.jsx";
import Tenure from "./pages/Tenure.jsx";
import Profile from "./pages/Profile.jsx";
import LabSettings from "./pages/LabSettings.jsx";
import Platform from "./pages/Platform.jsx";
import Welcome from "./pages/Welcome.jsx";
import Privacy from "./pages/Privacy.jsx";
import Landing from "./pages/Landing.jsx";
import StudentFiles from "./pages/StudentFiles.jsx";
import Notebook from "./pages/Notebook.jsx";
import Messages from "./pages/Messages.jsx";
import Scheduling from "./pages/Scheduling.jsx";
import { DailyLog, Reports, TenureSettings, Updates, Review } from "./pages/TenureLog.jsx";
import MeetPublic from "./pages/MeetPublic.jsx";
import { InstallButton } from "./install.jsx";
import Icon from "./icons.jsx";
import { applyTheme, rememberChoice, savedChoice } from "./theme.js";

const MeContext = createContext(null);
export const useMe = () => useContext(MeContext);

export default function App() {
  const [authUser, setAuthUser] = useState(undefined); // undefined = loading
  const [me, setMe] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  // Password-reset links log the user in; keep them on the "new password" form until done.
  const [recovering, setRecovering] = useState(() => window.location.hash.includes("recovery_token"));
  // Logged-out visitors see the project homepage unless they arrived via a sign-in/invite/confirmation link.
  const [authView, setAuthView] = useState(() =>
    window.location.pathname === "/join" || window.location.pathname === "/login" || /_token=/.test(window.location.hash) ? "login" : null);

  useEffect(() => {
    getUser().then((u) => setAuthUser(u || null)).catch(() => setAuthUser(null));
    return onAuthChange((_e, u) => setAuthUser(u || null));
  }, []);

  const loadMe = useCallback(async () => {
    try {
      setLoadError("");
      // Arriving from an invitation link: open that lab.
      const join = new URLSearchParams(window.location.search).get("lab");
      let m = await api.get("/me");
      const wanted = join ? m.labs.find((l) => l.slug === join) : null;
      const current = wanted || m.labs.find((l) => String(l.lab_id) === getLabId()) || m.labs[0];
      if (current && String(current.lab_id) !== String(m.lab_id)) {
        setLabId(current.lab_id);
        m = await api.get("/me");
      } else if (current) setLabId(current.lab_id);
      else setLabId(null);
      setMe({ ...m, can: m.can || [] });
    } catch (e) {
      setMe(null);
      if (e.status === 401) {
        // Browser thinks it's signed in but the server has no session: start a clean sign-in.
        try { await logout(); } catch { /* ignore */ }
        setAuthUser(null);
        return;
      }
      setLoadError(e.message);
    }
  }, []);

  useEffect(() => {
    if (authUser) loadMe();
    else setMe(null);
  }, [authUser, loadMe]);

  useEffect(() => setMenuOpen(false), [location.pathname]);

  // On phones, tables become stacked cards; each cell gets its column name as a label (data-label),
  // so no column is hidden off the right edge of the screen.
  useEffect(() => {
    const label = () => {
      for (const table of document.querySelectorAll(".table-wrap table")) {
        const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
        if (!heads.length) continue;
        for (const tr of table.querySelectorAll("tbody tr")) {
          [...tr.children].forEach((td, i) => { if (heads[i] && td.dataset.label !== heads[i]) td.dataset.label = heads[i]; });
        }
      }
    };
    label();
    const obs = new MutationObserver(label);
    obs.observe(document.body, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);

  // Unread message count for the sidebar badge (and the app icon on phones that support it).
  const [unread, setUnread] = useState(0);
  const labId = me?.lab_id;
  const refreshUnread = useCallback(async () => {
    if (!labId || document.visibilityState !== "visible") return;
    try {
      const r = await api.get("/messages/unread");
      setUnread(r.unread);
      if ("setAppBadge" in navigator) (r.unread ? navigator.setAppBadge(r.unread) : navigator.clearAppBadge()).catch(() => {});
    } catch { /* ignore */ }
  }, [labId]);
  useEffect(() => {
    refreshUnread();
    const t = setInterval(refreshUnread, 30000);
    document.addEventListener("visibilitychange", refreshUnread);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", refreshUnread); };
  }, [refreshUnread, location.pathname]);

  // Theme: the person's own choice (saved with their account), else the lab's default.
  useEffect(() => {
    if (!me) return;
    api.get("/me/prefs").then((p) => {
      if (p.theme) { if (p.theme !== savedChoice()) rememberChoice(p.theme); }
      else if (!savedChoice()) applyTheme(p.lab_theme || "clean");
    }).catch(() => {});
  }, [me?.id, me?.lab_id]);

  const switchLab = (id) => { setLabId(id); window.location.assign("/"); };

  // Availability pages for invitees: no login, even if someone happens to be signed in on this browser.
  if (location.pathname.startsWith("/meet/")) {
    return (
      <Routes>
        <Route path="/meet/join/:joinToken" element={<MeetPublic />} />
        <Route path="/meet/:token" element={<MeetPublic />} />
      </Routes>
    );
  }
  if (location.pathname === "/privacy" && !me) return <Privacy standalone />;
  if (authUser === undefined) return <div className="splash">Loading…</div>;
  if (recovering) return <Login recovering onDone={() => setRecovering(false)} />;
  if (!authUser) {
    if (!authView) return <Landing onSignIn={() => setAuthView("login")} onSignUp={() => setAuthView("signup")} />;
    return <Login startMode={authView} onBack={() => setAuthView(null)} />;
  }
  if (!me) {
    return (
      <div className="splash">
        {loadError ? (
          <div className="card narrow">
            <h2>Couldn't load your account</h2>
            <p className="muted">{loadError}</p>
            <div className="row">
              <button onClick={loadMe}>Try again</button>
              <button className="ghost" onClick={() => logout()}>Log out</button>
            </div>
          </div>
        ) : "Loading your lab…"}
      </div>
    );
  }

  const inLab = !!me.lab_id;
  const has = (p) => me.can?.includes(p);
  const seesMembers = inLab && (has("manage_members") || has("view_activity") || me.role === "owner");
  const roleLabel = me.role === "owner" ? "PI / Owner" : me.role === "admin" ? "Admin" : me.role === "student" ? "Student" : "";
  const nav = inLab ? [
    ["/", "Dashboard", 0, "dashboard"],
    ["/messages", "Messages", unread, "messages"],
    ["/notebook", me.role === "student" ? "My lab notebook" : "Lab notebooks", 0, "notebook"],
    ["/files", me.role === "student" ? "My lab files" : "Student folders", 0, "folder"],
    ["/protocols", "Protocols", 0, "protocols"],
    ...(me.role === "owner" || me.role === "admin" ? [["/scheduling", "Scheduling", 0, "calendar"]] : []),
    ["/inventory", "Inventory", 0, "inventory"],
    ["/activity", has("view_activity") ? "Lab activity" : "My activity", 0, "activity"],
    ...(seesMembers ? [["/members", "Members", 0, "members"]] : []),
    ...(me.role === "owner" ? [["/lab-settings", "Lab settings", 0, "settings"]] : []),
  ] : [["/", "Get started", 0, "start"]];
  if (me.has_tenure) nav.push(["/tenure", "Tenure & promotion", 0, "tenure"]);
  if (me.is_platform_admin) nav.push(["/platform", "Platform admin", 0, "platform"]);

  return (
    <MeContext.Provider value={{ me, reloadMe: loadMe, switchLab }}>
      <div className="shell">
        <header className={`topbar ${me.labs.length > 1 ? "has-switch" : ""}`}>
          <button className="menu-btn ghost" aria-label="Menu" onClick={() => setMenuOpen((o) => !o)}>☰</button>
          <div className="brand">
            <span className="logo" aria-hidden><Icon name="flask" size={18} /></span>
            <span className="brand-name">{inLab ? me.lab.name : PLATFORM_NAME}</span>
          </div>
          {me.labs.length > 1 && (
            <select className="lab-switch" value={me.lab_id || ""} onChange={(e) => switchLab(e.target.value)} aria-label="Switch lab">
              {me.labs.map((l) => <option key={l.lab_id} value={l.lab_id}>{l.name}</option>)}
            </select>
          )}
          <NavLink to="/profile" className="me-chip">
            <span className="me-name">{who(me)}</span>
            {roleLabel && <span className={`role-tag ${me.role}`}>{roleLabel}</span>}
          </NavLink>
        </header>
        <nav className={`sidebar ${menuOpen ? "open" : ""}`}>
          <div className="side-brand"><span className="logo"><Icon name="flask" size={18} /></span><span>{inLab ? me.lab.name : PLATFORM_NAME}</span></div>
          {nav.map(([to, label, badge, icon]) => (
            <NavLink key={to} to={to} end={to === "/"} onClick={() => setMenuOpen(false)}><Icon name={icon} /><span className="nav-label">{label}</span>{badge > 0 && <span className="nav-badge">{badge > 99 ? "99+" : badge}</span>}</NavLink>
          ))}
          <div className="spacer" />
          <InstallButton className="ghost install-link" label={<><Icon name="download" /><span className="nav-label">Install app</span></>} />
          {inLab && <NavLink to="/start" onClick={() => setMenuOpen(false)}><Icon name="start" /><span className="nav-label">Start another lab</span></NavLink>}
          <NavLink to="/profile#appearance" onClick={() => setMenuOpen(false)} className="theme-link"><Icon name="palette" /><span className="nav-label">Theme</span></NavLink>
          <NavLink to="/profile" end onClick={() => setMenuOpen(false)}><Icon name="profile" /><span className="nav-label">My profile</span></NavLink>
          <button className="ghost logout" onClick={() => logout()}><Icon name="logout" /><span className="nav-label">Log out</span></button>
          <div className="platform-foot">{PLATFORM_NAME} · <NavLink to="/privacy">Privacy & security</NavLink> · <a href="https://github.com/judebebo32/research-lab-hub/blob/main/CODE_OF_CONDUCT.md" target="_blank" rel="noreferrer">Code of Conduct</a> · <a href="https://github.com/judebebo32/research-lab-hub" target="_blank" rel="noreferrer">Open source</a></div>
        </nav>
        <main className={`content ${location.pathname.startsWith("/messages") ? "content-full" : ""}`}>
          <Routes>
            {inLab ? (
              <>
                <Route path="/" element={<Dashboard />} />
                <Route path="/messages" element={<Messages onRead={refreshUnread} />} />
                <Route path="/messages/:id" element={<Messages onRead={refreshUnread} />} />
                <Route path="/files" element={<StudentFiles />} />
                <Route path="/files/:member" element={<StudentFiles />} />
                <Route path="/notebook" element={<Notebook />} />
                <Route path="/notebook/person/:member" element={<Notebook />} />
                <Route path="/notebook/:id" element={<Notebook />} />
                {(me.role === "owner" || me.role === "admin") && <Route path="/scheduling" element={<Scheduling />} />}
                {(me.role === "owner" || me.role === "admin") && <Route path="/scheduling/:id" element={<Scheduling />} />}
                <Route path="/protocols" element={<Protocols />} />
                <Route path="/protocols/new" element={<ProtocolEditor />} />
                <Route path="/protocols/:id" element={<ProtocolView />} />
                <Route path="/protocols/:id/edit" element={<ProtocolEditor />} />
                <Route path="/inventory" element={<Inventory />} />
                <Route path="/activity" element={<Activity />} />
                {seesMembers && <Route path="/members" element={<Members />} />}
                {me.role === "owner" && <Route path="/lab-settings" element={<LabSettings />} />}
                <Route path="/start" element={<Welcome another />} />
              </>
            ) : (
              <Route path="/" element={<Welcome />} />
            )}
            <Route path="/profile" element={<Profile />} />
            <Route path="/privacy" element={<Privacy />} />
            {me.has_tenure && <Route path="/tenure" element={<Tenure />} />}
            {me.has_tenure && <Route path="/tenure/log" element={<DailyLog />} />}
            {me.has_tenure && <Route path="/tenure/updates" element={<Updates />} />}
            {me.has_tenure && <Route path="/tenure/review" element={<Review />} />}
            {me.has_tenure && <Route path="/tenure/reports" element={<Reports />} />}
            {me.has_tenure && <Route path="/tenure/reports/:id" element={<Reports />} />}
            {me.has_tenure && <Route path="/tenure/settings" element={<TenureSettings />} />}
            {me.is_platform_admin && <Route path="/platform" element={<Platform />} />}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </MeContext.Provider>
  );
}

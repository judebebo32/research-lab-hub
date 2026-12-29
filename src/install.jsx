import { useEffect, useState } from "react";
import { Modal } from "./ui.jsx";

// Android/desktop Chrome fire this event; we keep it so a button can show the native install dialog.
let deferredPrompt = null;
const listeners = new Set();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredPrompt = e; listeners.forEach((f) => f()); });
  window.addEventListener("appinstalled", () => { deferredPrompt = null; listeners.forEach((f) => f()); });
}

export const isStandalone = () =>
  window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isAndroid = () => /android/i.test(navigator.userAgent);
export const isDesktop = () => typeof navigator !== "undefined" && !isIOS() && !isAndroid() && !/mobi/i.test(navigator.userAgent);
const isMac = () => /Macintosh|Mac OS X/.test(navigator.userAgent);
const isEdge = () => /Edg\//.test(navigator.userAgent);
const isFirefox = () => /Firefox\//.test(navigator.userAgent);
const isSafari = () => /Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent);

export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((n) => n + 1); listeners.add(f); return () => listeners.delete(f); }, []);
  return { canPrompt: !!deferredPrompt, installed: isStandalone() };
}

// Button + help dialog. Hidden once the person is already using the installed app.
export function InstallButton({ className = "", label }) {
  label = label || (isDesktop() ? "💻 Install app" : "📲 Install app");
  const { canPrompt, installed } = useInstall();
  const [open, setOpen] = useState(false);
  if (installed) return null;
  const click = async () => {
    if (canPrompt && deferredPrompt) {
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch { /* ignore */ }
      deferredPrompt = null;
      listeners.forEach((f) => f());
      return;
    }
    setOpen(true);
  };
  return (
    <>
      <button type="button" className={className} onClick={click}>{label}</button>
      {open && <InstallHelp onClose={() => setOpen(false)} />}
    </>
  );
}

function DesktopSteps() {
  const mac = isMac(), edge = isEdge(), safari = isSafari(), firefox = isFirefox();
  return (
    <section>
      <h4>{mac ? "Mac" : "Windows, Mac & Linux"}</h4>
      {safari ? (
        <ol>
          <li>In Safari, open the <strong>File</strong> menu (or the Share button <span className="kbd">⬆︎</span>).</li>
          <li>Choose <strong>Add to Dock</strong>, then <strong>Add</strong>.</li>
          <li>Open <em>Lab Hub</em> from the Dock or Launchpad. Needs macOS Sonoma (14) or later.</li>
        </ol>
      ) : edge ? (
        <ol>
          <li>Click the install icon <span className="kbd">⊕</span> at the right end of the address bar, or open the <strong>⋯</strong> menu.</li>
          <li>Choose <strong>Apps</strong> → <strong>Install this site as an app</strong>, then <strong>Install</strong>.</li>
          <li>Pin it to the taskbar or Start menu when Edge asks.</li>
        </ol>
      ) : firefox ? (
        <p>Firefox can't install web apps. Open this site in <strong>Chrome</strong> or <strong>Edge</strong> (or <strong>Safari</strong> on a Mac) and install it from there.</p>
      ) : (
        <ol>
          <li>Click the install icon <span className="kbd">⊕</span> at the right end of the address bar, or open the <strong>⋮</strong> menu.</li>
          <li>Choose <strong>Cast, save and share</strong> → <strong>Install page as app…</strong>, then <strong>Install</strong>.</li>
          <li>It opens in its own window{mac ? " and appears in the Dock and Launchpad" : " and appears in the Start menu or app launcher"}. Right-click its icon to pin it.</li>
        </ol>
      )}
    </section>
  );
}

function InstallHelp({ onClose }) {
  const ios = isIOS(), android = isAndroid(), desktop = isDesktop();
  return (
    <Modal title={desktop ? "Install the app on this computer" : "Install the app on your phone"} onClose={onClose}>
      <div className="install-help">
        {desktop && <DesktopSteps />}
        {(ios || (!ios && !android && !desktop)) && (
          <section>
            <h4>iPhone / iPad</h4>
            <ol>
              <li>Open this site in <strong>Safari</strong>.</li>
              <li>Tap the <strong>Share</strong> button <span className="kbd">⬆︎</span> (bottom of the screen, or top on iPad).</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
            </ol>
          </section>
        )}
        {(android || (!ios && !android && !desktop)) && (
          <section>
            <h4>Android</h4>
            <ol>
              <li>Open this site in <strong>Chrome</strong>.</li>
              <li>Tap the <strong>⋮</strong> menu (top right).</li>
              <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>), then <strong>Install</strong>.</li>
            </ol>
          </section>
        )}
        {desktop && <p className="muted small">On your phone too? Open this site there and use <strong>Add to Home Screen</strong> (iPhone, Safari) or <strong>Install app</strong> (Android, Chrome).</p>}
        <p className="muted small">The app opens in its own window with its own icon and always runs the latest version. For privacy, lab data isn't stored on the device, so you'll need an internet connection.</p>
      </div>
      <div className="row end"><button type="button" onClick={onClose}>Got it</button></div>
    </Modal>
  );
}

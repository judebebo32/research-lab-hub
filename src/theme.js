// Theme choice. Applied to <html data-theme> before the app draws (see index.html), saved in this browser
// and in the person's account so it follows them to other devices.
import "@fontsource-variable/inter";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource-variable/fraunces";

// swatches: [background, panel, accent, sidebar]
export const THEMES = [
  { id: "clean", name: "Clean lab", group: "Lab Hub", note: "Bright and modern (default)", swatches: ["#f5f7fb", "#ffffff", "#4257d8", "#0f172a"] },
  { id: "clean-dark", name: "Clean lab dark", group: "Lab Hub", dark: true, note: "The default look, at night", swatches: ["#0b1120", "#131c2e", "#7b8cff", "#070b16"] },
  { id: "field", name: "Field notebook", group: "Lab Hub", note: "Warm paper and green, serif headings", swatches: ["#f4f1ea", "#ffffff", "#1f4d3a", "#fbfaf6"] },
  { id: "night", name: "Night bench", group: "Lab Hub", dark: true, note: "Dark, for instrument rooms", swatches: ["#0e1114", "#13171b", "#7ee0c3", "#0e1114"] },
  { id: "contrast", name: "High contrast", group: "Lab Hub", note: "Strongest contrast for low vision", swatches: ["#ffffff", "#ffffff", "#0033cc", "#000000"] },
  { id: "nord", name: "Nord", group: "Open source", dark: true, note: "Arctic, north-bluish", credit: "Arctic Ice Studio · MIT", url: "https://www.nordtheme.com", swatches: ["#2e3440", "#3b4252", "#88c0d0", "#272c36"] },
  { id: "dracula", name: "Dracula", group: "Open source", dark: true, note: "Purple and pink on dark", credit: "Dracula Theme · MIT", url: "https://draculatheme.com", swatches: ["#21222c", "#282a36", "#bd93f9", "#191a21"] },
  { id: "solarized", name: "Solarized Light", group: "Open source", note: "Low-glare cream", credit: "Ethan Schoonover · MIT", url: "https://ethanschoonover.com/solarized/", swatches: ["#fdf6e3", "#fffcf2", "#1f6fae", "#002b36"] },
  { id: "latte", name: "Catppuccin Latte", group: "Open source", note: "Soft pastels, light", credit: "Catppuccin · MIT", url: "https://catppuccin.com", swatches: ["#eff1f5", "#ffffff", "#7136d6", "#dce0e8"] },
  { id: "mocha", name: "Catppuccin Mocha", group: "Open source", dark: true, note: "Soft pastels, dark", credit: "Catppuccin · MIT", url: "https://catppuccin.com", swatches: ["#1e1e2e", "#262637", "#cba6f7", "#181825"] },
  { id: "gruvbox", name: "Gruvbox Dark", group: "Open source", dark: true, note: "Retro, warm and earthy", credit: "Pavel Pertsev · MIT", url: "https://github.com/morhetz/gruvbox", swatches: ["#1d2021", "#282828", "#fabd2f", "#1d2021"] },
];
export const THEME_IDS = THEMES.map((t) => t.id);
const KEY = "labhub-theme";

const prefersDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
// "system" follows the device: Clean lab by day, Clean lab dark by night.
export const resolve = (choice) => (choice === "system" ? (prefersDark() ? "clean-dark" : "clean") : THEME_IDS.includes(choice) ? choice : "clean");

export function applyTheme(choice) {
  const id = resolve(choice);
  const el = document.documentElement;
  if (id === "clean") el.removeAttribute("data-theme"); else el.setAttribute("data-theme", id);
  const bar = getComputedStyle(el).getPropertyValue("--top-bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bar || "#ffffff");
  return id;
}
export const savedChoice = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };
export function rememberChoice(choice) {
  try { choice ? localStorage.setItem(KEY, choice) : localStorage.removeItem(KEY); } catch { /* private mode */ }
  applyTheme(choice);
}
if (typeof window !== "undefined") {
  applyTheme(savedChoice());
  matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", () => applyTheme(savedChoice()));
}

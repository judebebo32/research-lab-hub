import { THEMES, resolve } from "./theme.js";

// A grid of theme cards. value "" = no personal choice (use the lab default), "system" = follow the device.
export default function ThemePicker({ value, onChange, allowLab, labTheme, allowSystem = true }) {
  const groups = ["Lab Hub", "Open source"];
  const labName = THEMES.find((t) => t.id === labTheme)?.name;
  return (
    <div className="theme-picker">
      <div className="theme-modes" role="radiogroup" aria-label="Theme mode">
        {allowLab && <ModeChip on={value === ""} onClick={() => onChange("")} label={`Lab default${labName ? ` (${labName})` : ""}`} />}
        {allowSystem && <ModeChip on={value === "system"} onClick={() => onChange("system")} label="Match my device (light / dark)" />}
      </div>
      {groups.map((g) => (
        <div key={g}>
          <h4 className="theme-group">{g === "Open source" ? "Open-source themes" : "Lab Hub themes"}</h4>
          {g === "Open source" && <p className="small muted">Free, openly licensed colour schemes used by developers and scientists worldwide.</p>}
          <div className="theme-grid" role="radiogroup" aria-label={g}>
            {THEMES.filter((t) => t.group === g).map((t) => {
              const on = value === t.id;
              const [bg, panel, accent, side] = t.swatches;
              return (
                <button type="button" key={t.id} role="radio" aria-checked={on} className={`theme-card ${on ? "on" : ""}`} onClick={() => onChange(t.id)}>
                  <span className="theme-preview" style={{ background: bg }} aria-hidden="true">
                    <span className="tp-side" style={{ background: side }} />
                    <span className="tp-card" style={{ background: panel }}>
                      <span className="tp-line" style={{ background: accent }} />
                      <span className="tp-line short" style={{ background: t.dark ? "#ffffff55" : "#00000022" }} />
                    </span>
                    <span className="tp-btn" style={{ background: accent }} />
                  </span>
                  <span className="theme-name">{t.name}{t.dark && <span className="tag-dark">dark</span>}</span>
                  <span className="theme-note">{t.note}</span>
                  {t.credit && <span className="theme-credit">{t.credit}</span>}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
function ModeChip({ on, onClick, label }) {
  return <button type="button" role="radio" aria-checked={on} className={`mode-chip ${on ? "on" : ""}`} onClick={onClick}>{label}</button>;
}
export const themeLabel = (id) => (id === "system" ? "Match device" : THEMES.find((t) => t.id === resolve(id))?.name || "Clean lab");

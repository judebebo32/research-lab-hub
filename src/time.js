// Time-zone helpers for scheduling. Slots are stored as UTC instants; people see them in a zone of their choice.

export const browserZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
};

export const ZONES = (() => {
  try { return Intl.supportedValuesOf("timeZone"); } catch { return ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Africa/Lagos", "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "Australia/Sydney"]; }
})();

// Offset (ms) of `tz` from UTC at instant `t`.
function offsetAt(t, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}

// "2026-12-28" + "14:30" in `tz` -> Date (UTC instant).
export function zonedToDate(day, hm, tz) {
  const [y, m, d] = day.split("-").map(Number);
  const [h, min] = hm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz); // second pass settles daylight-saving edges
  return new Date(t);
}

const fmt = (opts) => (d, tz) => new Intl.DateTimeFormat(undefined, { timeZone: tz, ...opts }).format(new Date(d));
export const fmtTime = fmt({ hour: "numeric", minute: "2-digit" });
export const fmtDayLong = fmt({ weekday: "long", month: "long", day: "numeric" });
export const fmtDayShort = fmt({ weekday: "short", month: "short", day: "numeric" });
export const fmtFull = fmt({ weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
export const zoneLabel = (tz, d = new Date()) => {
  try {
    const name = new Intl.DateTimeFormat(undefined, { timeZone: tz, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value;
    return `${tz.replace(/_/g, " ")}${name ? ` (${name})` : ""}`;
  } catch { return tz; }
};
// Calendar day key of instant `d` in `tz`, e.g. "2026-12-28".
export const dayKey = (d, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));

// Days from `from` to `to` inclusive, as "YYYY-MM-DD".
export function daysBetween(from, to) {
  const out = [];
  if (!from || !to) return out;
  let t = Date.UTC(...from.split("-").map((v, i) => (i === 1 ? v - 1 : +v)));
  const end = Date.UTC(...to.split("-").map((v, i) => (i === 1 ? v - 1 : +v)));
  while (t <= end && out.length < 62) { out.push(new Date(t).toISOString().slice(0, 10)); t += 864e5; }
  return out;
}
export const weekday = (day) => new Date(day + "T12:00:00Z").getUTCDay(); // 0 = Sunday

// Times of day from `start` to `end` every `step` minutes, as "HH:MM"; the last start leaves room for `len` minutes.
export function timesOfDay(start, end, step, len) {
  const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const out = [];
  for (let t = toMin(start); t + len <= toMin(end); t += step) out.push(`${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`);
  return out;
}

// Google Calendar "add event" link for invitees without Google sign-in.
export function googleCalendarLink({ title, start, end, details, location }) {
  const f = (d) => new Date(d).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const p = new URLSearchParams({ action: "TEMPLATE", text: title, dates: `${f(start)}/${f(end)}`, details: details || "", location: location || "" });
  return `https://calendar.google.com/calendar/render?${p}`;
}

// Every hour: daily tenure-log reminders (at each person's chosen local time) and the automatic
// weekly (Mondays) and monthly (1st) reports at 7 AM local time.
import { hourlyTick } from "../../lib/tenureLog.mjs";

export default async (req, context) => {
  const site = Netlify.env.get("URL") || context.site?.url;
  console.log("tenure hourly:", await hourlyTick(site));
};

export const config = { schedule: "2 * * * *" };

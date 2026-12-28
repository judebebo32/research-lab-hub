// Background job (up to 15 min): tenure-record import, protocol drafting, sorting a daily log,
// or writing a tenure report (then emailing it when asked).
import { internalSecret, db } from "../../lib/backup.mjs";
import { runTenureJob } from "../../lib/tenureAi.mjs";
import { runProtocolJob } from "../../lib/protocolAi.mjs";
import { runLogJob, runReport } from "../../lib/tenureLog.mjs";
import { runCheck } from "../../lib/tenureOnline.mjs";

export default async (req, context) => {
  if (req.headers.get("x-labhub-secret") !== (await internalSecret())) return;
  const body = await req.json();
  if (body.checkId) return runCheck(Number(body.checkId));
  if (body.reportId) return runReport(Number(body.reportId), Netlify.env.get("URL") || context?.site?.url || new URL(req.url).origin);
  const jobId = Number(body.jobId);
  const [job] = await db()`SELECT kind FROM ai_jobs WHERE id = ${jobId}`;
  if (job?.kind === "protocol") await runProtocolJob(jobId);
  else if (job?.kind === "log") await runLogJob(jobId);
  else await runTenureJob(jobId);
};

export const config = { background: true };

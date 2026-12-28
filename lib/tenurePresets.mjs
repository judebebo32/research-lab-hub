// Ready-made tenure guideline presets. The AI uses the chosen preset when sorting daily logs and writing
// reports and dossier drafts, unless the faculty member pastes their own guidelines in Settings.
// Text is a summary in our own words; always check the official documents linked in `sources`.

export const PRESETS = {
  mcgill_engineering: {
    name: "McGill University – Faculty of Engineering",
    short: "McGill Engineering",
    sources: [
      ["Regulations Relating to the Employment of Tenure Track and Tenured Academic Staff (McGill Secretariat)", "https://mcgill.ca/secretariat/files/secretariat/employment_of_tenure_track_and_tenured_academic_staff_regs_relating_to.pdf"],
      ["Tenure consideration (McGill Academic Personnel Office)", "https://www.mcgill.ca/apo/node/698"],
      ["Career development for tenure-track staff (McGill Faculty of Engineering)", "https://mcgill.ca/engineering/node/840"],
    ],
    // Summary used by the AI.
    text: `McGill University tenure criteria (Faculty of Engineering follows the university Regulations; departments add written criteria given to the candidate).

THREE CATEGORIES OF ACADEMIC DUTIES (Regulations s. 4.1)
1. Teaching: graduate and undergraduate courses, supervision of students (undergraduate research, MEng, MSc/MASc, PhD, postdocs) and assessment of their work.
2. Research: research and other original scholarly activity, and professional activities.
3. Other contributions to the University and scholarly communities (service).

STANDARD FOR TENURE (s. 7.11.1)
Minimum: SUPERIOR performance in TWO of the three categories and at least REASONABLE performance in the remaining one. Assessment is of performance, not promise. In Engineering, research is normally expected to be one of the two superior categories (sustained externally funded program, graduate supervision, peer-reviewed output).

DOSSIER CONTENTS (s. 7.12)
(a) CV; (b) personal statement; (c) record of research, scholarship and professional activities; (d) record of teaching incl. supervision, prepared per Appendix A (teaching portfolio); (e) record of general contributions to the University and scholarly communities; (f) other materials. External reviewers receive the same package without the teaching information. Dossier due September 1 of the year of consideration.

TEACHING PORTFOLIO (Appendix A)
Teaching statement (about 5–10 pages): (1) teaching approach: methods, learning goals, how learning is assessed, integration of research into teaching, future plans; (2) responsibilities: courses taught with dates, level, enrolment and format, new courses developed, graduate and undergraduate supervision, advising; (3) evidence of effectiveness: course-evaluation results compared with department/faculty norms, supervision outcomes (theses, student publications, awards, placements), optional peer observations, awards, letters; (4) teaching development and educational leadership: innovations, mentoring colleagues and TAs, pedagogical publications. Appendices up to 10 pages.

RESEARCH PORTFOLIO (Appendix B, advisory)
Research statement (about 5–7 pages): (1) research program: themes and questions, why they matter, methods, audiences inside and outside academia, five-year goals linked to past work; (2) accomplishments, recognition and impact: publications, funding as PI or collaborator (e.g. NSERC, FRQ, CFI, industry), patents and innovation, open science; recognition at local, national and international levels (invited talks, peer review, prizes, society roles); impact (citations, uptake in practice or industry, knowledge mobilization). Appendix: full publication list with links.

SERVICE PORTFOLIO (Appendix C, advisory)
Statement (about 4 pages) organised as (i) department and faculty, (ii) University, (iii) wider scholarly and professional community. For each role: mandate, term, work done and impact. Shows citizenship, initiative and leadership, the community's confidence in the candidate's judgment, and reach; expectations grow with career stage. Examples: committees, working groups, student support and mentoring, Senate or university committees, conference organisation, journal editing and peer review, professional engineering bodies, community engagement. Informal service is valued.`,
    // Outline for the AI-written dossier draft.
    dossier: `Write it as a McGill tenure dossier draft with these parts:
1. "## Personal statement": an overview of performance in all three categories and how they connect.
2. "## Teaching" as the Teaching Portfolio (Appendix A): teaching approach; responsibilities (table-like list of courses with term, level, enrolment; supervision of graduate and undergraduate students); evidence of effectiveness; teaching development and leadership.
3. "## Research" as the Research Portfolio (Appendix B): research program and five-year goals; accomplishments (publications, funding, patents); recognition; impact.
4. "## Service" as the Service Portfolio (Appendix C), subdivided into Department & Faculty, University, and Wider scholarly community; for each role give mandate, term, work done and impact.
5. "## Readiness against McGill's standard": for each category, state whether the evidence currently supports "superior" or "reasonable" performance (superior in two, reasonable in the third is required), and list the evidence still to gather.`,
  },
};

export const DEFAULT_PRESET = "mcgill_engineering";

// The guideline text the AI should use for a person's settings.
export function guidelinesFor(settings) {
  if (settings?.guidelines && settings.guidelines.trim()) return settings.guidelines;
  const p = PRESETS[settings?.preset ?? DEFAULT_PRESET];
  return p ? p.text : "";
}
export function dossierOutlineFor(settings) {
  if (settings?.guidelines && settings.guidelines.trim()) return null;
  return PRESETS[settings?.preset ?? DEFAULT_PRESET]?.dossier || null;
}

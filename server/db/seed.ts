/** Fictional sample data so the workspace is useful on first run. */
import { get, run, tx } from "./index";

const DAY = 86_400_000;
const iso = (daysFromNow: number) => new Date(Date.now() + daysFromNow * DAY).toISOString();
const date = (daysFromNow: number) => iso(daysFromNow).slice(0, 10);

const COMPANIES: [string, string, string, string, string][] = [
  ["Lumen Analytics", "lumenanalytics.example", "Software", "51-200", "Austin"],
  ["Brightwater Logistics", "brightwater.example", "Logistics", "201-500", "Rotterdam"],
  ["Cedar & Pine Health", "cedarpine.example", "Healthcare", "501-1000", "Denver"],
  ["Orbital Freight", "orbitalfreight.example", "Logistics", "1000+", "Singapore"],
  ["Kestrel Robotics", "kestrelrobotics.example", "Manufacturing", "51-200", "Munich"],
  ["Tidewell Energy", "tidewell.example", "Energy", "201-500", "Houston"],
  ["Quillon Legal", "quillon.example", "Legal", "11-50", "London"],
  ["Harborview Hotels", "harborview.example", "Hospitality", "1000+", "Lisbon"],
  ["Mosaic Learning", "mosaiclearning.example", "Education", "51-200", "Toronto"],
  ["Fernhill Foods", "fernhill.example", "Food & Beverage", "201-500", "Dublin"],
  ["Atlas Ridge Capital", "atlasridge.example", "Finance", "11-50", "New York"],
  ["Pinecrest Software", "pinecrest.example", "Software", "11-50", "Bangalore"],
];

// first, last, title, companyIndex, status, score, tags, lastContactedDaysAgo|null, source
const CONTACTS: [string, string, string, number, string, number, string[], number | null, string][] = [
  ["Maya", "Okafor", "VP Data", 0, "customer", 82, ["champion", "analytics"], 3, "referral"],
  ["Daniel", "Reyes", "CTO", 0, "customer", 74, ["technical"], 12, "referral"],
  ["Sofia", "Lindqvist", "Head of Operations", 1, "prospect", 68, ["operations"], 20, "event"],
  ["Tom", "Brennan", "Procurement Lead", 1, "prospect", 55, ["procurement"], 31, "event"],
  ["Priya", "Natarajan", "Director of IT", 2, "prospect", 77, ["security", "technical"], 9, "inbound"],
  ["Grace", "Holloway", "COO", 2, "lead", 61, ["executive"], null, "inbound"],
  ["Kenji", "Watanabe", "VP Supply Chain", 3, "prospect", 88, ["executive", "champion"], 18, "outbound"],
  ["Amara", "Diallo", "Logistics Analyst", 3, "lead", 47, ["analytics"], null, "webinar"],
  ["Lukas", "Brandt", "Head of Engineering", 4, "customer", 79, ["technical", "champion"], 5, "partner"],
  ["Elena", "Petrova", "Finance Director", 4, "customer", 58, ["finance"], 40, "partner"],
  ["Marcus", "Hale", "Energy Trading Lead", 5, "prospect", 72, ["executive"], 16, "outbound"],
  ["Hannah", "Cole", "IT Manager", 5, "lead", 81, ["technical"], null, "inbound"],
  ["Oliver", "Grant", "Managing Partner", 6, "lead", 64, ["executive", "legal"], 45, "event"],
  ["Ines", "Moreau", "Practice Manager", 6, "lead", 52, ["operations"], null, "inbound"],
  ["Rafael", "Costa", "Director of Guest Experience", 7, "prospect", 70, ["hospitality"], 8, "referral"],
  ["Chloe", "Bennett", "CFO", 7, "prospect", 66, ["finance", "executive"], 27, "referral"],
  ["Ethan", "Park", "Chief Learning Officer", 8, "customer", 85, ["champion", "executive"], 2, "inbound"],
  ["Zara", "Ahmed", "Product Lead", 8, "customer", 63, ["product"], 34, "inbound"],
  ["Liam", "O'Connor", "Operations Director", 9, "lead", 79, ["operations"], null, "trade show"],
  ["Aoife", "Murphy", "Head of Digital", 9, "lead", 58, ["digital"], 60, "trade show"],
  ["Nathan", "Wolfe", "Principal", 10, "prospect", 73, ["finance", "executive"], 22, "outbound"],
  ["Isabel", "Ruiz", "Analyst", 10, "lead", 41, ["analytics"], null, "webinar"],
  ["Arjun", "Mehta", "Founder & CEO", 11, "prospect", 90, ["executive", "champion"], 15, "partner"],
  ["Meera", "Iyer", "Engineering Manager", 11, "lead", 69, ["technical"], null, "partner"],
  ["Felix", "Schneider", "Plant Manager", 4, "lead", 76, ["operations"], null, "webinar"],
  ["Nora", "Kim", "Data Platform Lead", 0, "customer", 71, ["technical", "analytics"], 6, "referral"],
];

// title, companyIndex, contactIndex, value, stage, closeInDays, stageChangedDaysAgo, owner, nextStep
const DEALS: [string, number, number, number, string, number, number, string, string][] = [
  ["Lumen — Enterprise renewal", 0, 0, 96000, "negotiation", 10, 6, "Alex", "Send revised order form"],
  ["Lumen — Data platform expansion", 0, 25, 42000, "proposal", 30, 9, "Alex", "Technical deep-dive"],
  ["Brightwater — Fleet visibility pilot", 1, 2, 38000, "qualified", 45, 21, "Sam", "Scope pilot sites"],
  ["Brightwater — Procurement suite", 1, 3, 54000, "proposal", 25, 33, "Sam", "Answer security questionnaire"],
  ["Cedar & Pine — Patient ops platform", 2, 4, 120000, "negotiation", 18, 16, "Alex", "Legal review of MSA"],
  ["Orbital — Global routing optimisation", 3, 6, 210000, "proposal", 40, 19, "Jordan", "Exec sponsor meeting"],
  ["Orbital — Analytics seats", 3, 7, 18000, "lead", 60, 4, "Jordan", "Discovery call"],
  ["Kestrel — Robotics telemetry", 4, 8, 64000, "won", -12, 12, "Sam", "Kickoff"],
  ["Kestrel — Plant rollout phase 2", 4, 24, 88000, "qualified", 50, 26, "Sam", "Site visit"],
  ["Tidewell — Trading risk dashboard", 5, 10, 76000, "negotiation", 7, 24, "Jordan", "Pricing approval"],
  ["Tidewell — IT service desk", 5, 11, 22000, "lead", 70, 2, "Jordan", "Qualify budget"],
  ["Quillon — Matter management", 6, 12, 31000, "qualified", 35, 48, "Alex", "Reconnect after quiet period"],
  ["Harborview — Guest insights", 7, 14, 145000, "proposal", 28, 11, "Sam", "ROI model review"],
  ["Harborview — Finance automation", 7, 15, 58000, "lost", -20, 20, "Sam", "—"],
  ["Mosaic — Learning analytics", 8, 16, 47000, "won", -30, 30, "Alex", "Expansion plan"],
  ["Mosaic — Product insights add-on", 8, 17, 15000, "proposal", 21, 17, "Alex", "Demo for product team"],
  ["Fernhill — Supply forecasting", 9, 18, 69000, "qualified", 42, 3, "Jordan", "Data access request"],
  ["Atlas Ridge — Portfolio monitoring", 10, 20, 99000, "negotiation", 14, 29, "Jordan", "Redlines from counsel"],
  ["Pinecrest — Platform partnership", 11, 22, 132000, "proposal", 33, 7, "Alex", "Partnership terms draft"],
  ["Pinecrest — Engineering seats", 11, 23, 24000, "lead", 55, 1, "Alex", "Intro call"],
  ["Cedar & Pine — Security add-on", 2, 4, 26000, "won", -5, 5, "Alex", "Onboarding"],
  ["Fernhill — Digital storefront", 9, 19, 34000, "lost", -45, 45, "Jordan", "—"],
];

// type, subject, body, contactIndex, dealIndex|null, createdDaysAgo, dueInDays|null, completed
const ACTIVITIES: [string, string, string, number, number | null, number, number | null, boolean][] = [
  ["meeting", "Renewal kickoff", "Maya confirmed budget; wants multi-year pricing.", 0, 0, 6, null, true],
  ["email", "Revised pricing", "Sent 3-year pricing options.", 0, 0, 3, null, true],
  ["call", "Pilot scoping", "Sofia keen on 3 depots; needs IT sign-off.", 2, 2, 20, null, true],
  ["note", "Security questionnaire", "Tom sent a 140-question security review.", 3, 3, 33, null, true],
  ["meeting", "MSA review", "Priya's legal team reviewing liability cap.", 4, 4, 16, null, true],
  ["call", "Exec alignment", "Kenji wants routing ROI by region.", 6, 5, 19, null, true],
  ["email", "Kickoff agenda", "Shared onboarding plan for telemetry.", 8, 7, 5, null, true],
  ["call", "Pricing discussion", "Marcus pushing for 15% discount.", 10, 9, 24, null, true],
  ["meeting", "ROI workshop", "Rafael and Chloe walked through guest insights ROI.", 14, 12, 8, null, true],
  ["meeting", "QBR", "Ethan happy; interested in product insights add-on.", 16, 14, 2, null, true],
  ["call", "Partnership terms", "Arjun wants co-marketing in the deal.", 22, 18, 7, null, true],
  ["task", "Send ROI model to Kenji", "", 6, 5, 10, -3, false],
  ["task", "Follow up on security questionnaire", "", 3, 3, 15, -6, false],
  ["task", "Prepare redline responses for Atlas Ridge", "", 20, 17, 8, -1, false],
  ["task", "Book plant site visit with Felix", "", 24, 8, 4, 3, false],
  ["task", "Draft renewal order form", "", 0, 0, 2, 2, false],
  ["task", "Check in with Oliver at Quillon", "", 12, 11, 30, -14, false],
  ["task", "Prep demo for Mosaic product team", "", 17, 15, 3, 5, false],
  ["task", "Send onboarding survey", "", 9, 7, 12, -2, true],
];

const MISSIONS: [string, string, number | null][] = [
  [
    "Daily pipeline sweep",
    "Review the pipeline for deals with no activity in 14+ days and overdue tasks. For each stale deal, draft a short, specific follow-up email (do not send) and create a follow-up task due in 2 days. Finish with a dashboard summarising what you found and did.",
    1440,
  ],
  [
    "Hot lead first touch",
    "Find leads with score >= 75 that have never been contacted. For each, draft a personalised first-touch email (do not send) and create a call task for tomorrow. Finish with a list of the drafts for my review.",
    null,
  ],
  [
    "Import partner portal leads",
    "Use the browser to log in to the partner portal at {portal_url} (credentials are shown on the login page), read the 'New leads' table, and create any leads that are not already in the CRM as contacts with status 'lead', source 'partner portal' and the right company (create the company if missing). Then show me what you imported.",
    null,
  ],
];

export function seedIfEmpty(): boolean {
  const existing = get<{ n: number }>(`SELECT COUNT(*) AS n FROM companies`);
  if (existing && existing.n > 0) return false;
  tx(() => {
    const companyIds: number[] = [];
    for (const [name, domain, industry, size, city] of COMPANIES) {
      const created = iso(-200 - companyIds.length * 7);
      companyIds.push(
        run(
          `INSERT INTO companies (name, domain, industry, size, city, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
          name,
          domain,
          industry,
          size,
          city,
          created,
          created,
        ).lastInsertRowid,
      );
    }
    const contactIds: number[] = [];
    CONTACTS.forEach(([first, last, title, ci, status, score, tags, lastContacted, source], i) => {
      const domain = COMPANIES[ci][1];
      const email = `${first}.${last}`.toLowerCase().replace(/[^a-z.]/g, "") + `@${domain}`;
      const created = iso(-150 + i * 3);
      contactIds.push(
        run(
          `INSERT INTO contacts (first_name, last_name, email, phone, title, company_id, status, score, tags, source, owner, last_contacted_at, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          first,
          last,
          email,
          `+1 555 01${String(i).padStart(2, "0")}`,
          title,
          companyIds[ci],
          status,
          score,
          JSON.stringify(tags),
          source,
          ["Alex", "Sam", "Jordan"][i % 3],
          lastContacted === null ? null : iso(-lastContacted),
          created,
          created,
        ).lastInsertRowid,
      );
    });
    const dealIds: number[] = [];
    for (const [title, ci, cti, value, stage, closeIn, changedAgo, owner, next] of DEALS) {
      const prob = { lead: 10, qualified: 25, proposal: 50, negotiation: 75, won: 100, lost: 0 }[stage]!;
      dealIds.push(
        run(
          `INSERT INTO deals (title, company_id, contact_id, value, stage, probability, close_date, owner, next_step, stage_changed_at, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          title,
          companyIds[ci],
          contactIds[cti],
          value,
          stage,
          prob,
          date(closeIn),
          owner,
          next,
          iso(-changedAgo),
          iso(-changedAgo - 20),
          iso(-changedAgo),
        ).lastInsertRowid,
      );
    }
    for (const [type, subject, body, cti, di, createdAgo, dueIn, completed] of ACTIVITIES) {
      const contactId = contactIds[cti];
      const companyId = companyIds[CONTACTS[cti][3]];
      run(
        `INSERT INTO activities (type, subject, body, contact_id, company_id, deal_id, due_at, completed_at, actor, created_at)
         VALUES (?,?,?,?,?,?,?,?, 'user', ?)`,
        type,
        subject,
        body || null,
        contactId,
        companyId,
        di === null ? null : dealIds[di],
        dueIn === null ? null : iso(dueIn),
        completed ? iso(-Math.max(createdAgo - 1, 0)) : null,
        iso(-createdAgo),
      );
    }
    for (const [name, goal, interval] of MISSIONS) {
      run(
        `INSERT INTO missions (name, goal, interval_minutes, enabled, created_at) VALUES (?,?,?,0,?)`,
        name,
        goal,
        interval,
        iso(0),
      );
    }
  });
  return true;
}

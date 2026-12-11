/**
 * A small fictional "legacy partner portal" with no API. It exists so the
 * agent's computer use has something real to operate: log in, navigate,
 * read a table, open a record. All data here is made up.
 */
import express, { type Request, type Response } from "express";

export const PORTAL_LEADS = [
  { id: 101, first: "Felix", last: "Schneider", email: "felix.schneider@kestrelrobotics.example", company: "Kestrel Robotics", title: "Plant Manager", interest: "Predictive maintenance", status: "Existing" },
  { id: 102, first: "Rosa", last: "Albright", email: "rosa.albright@northgateclinics.example", company: "Northgate Clinics", title: "Director of Operations", interest: "Patient scheduling analytics", status: "New" },
  { id: 103, first: "Samuel", last: "Ito", email: "samuel.ito@bluefinmarine.example", company: "Bluefin Marine", title: "Head of Fleet", interest: "Fleet visibility", status: "New" },
  { id: 104, first: "Leila", last: "Haddad", email: "leila.haddad@tidewell.example", company: "Tidewell Energy", title: "Data Engineer", interest: "Trading risk dashboard", status: "New" },
  { id: 105, first: "Victor", last: "Nyström", email: "victor.nystrom@coppervale.example", company: "Coppervale Mining", title: "VP Technology", interest: "Equipment telemetry", status: "New" },
  { id: 106, first: "Grace", last: "Holloway", email: "grace.holloway@cedarpine.example", company: "Cedar & Pine Health", title: "COO", interest: "Patient ops platform", status: "Existing" },
];

const page = (title: string, body: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title} · Harbor Lane Partner Exchange</title>
<style>
  body { margin:0; font-family: Georgia, "Times New Roman", serif; background:#eef0e8; color:#1f2a1f; }
  header { background:#2f4a3a; color:#f4f1e6; padding:14px 28px; display:flex; justify-content:space-between; align-items:center; }
  header h1 { margin:0; font-size:20px; letter-spacing:.5px; }
  header a { color:#f4f1e6; }
  main { max-width: 980px; margin: 28px auto; background:#fff; border:1px solid #c9cdbd; padding:28px; }
  label { display:block; margin:12px 0 4px; font-weight:bold; }
  input { font-size:16px; padding:8px; width: 280px; border:1px solid #8a917c; }
  button { margin-top:18px; font-size:16px; padding:8px 22px; background:#2f4a3a; color:#fff; border:0; cursor:pointer; }
  table { border-collapse: collapse; width:100%; margin-top:12px; }
  th, td { border:1px solid #c9cdbd; padding:8px 10px; text-align:left; font-size:15px; }
  th { background:#e3e6d8; }
  .new { background:#ffe9a8; padding:2px 6px; font-size:12px; }
  .existing { background:#dfe6f3; padding:2px 6px; font-size:12px; }
  .hint { background:#f7f4df; border:1px dashed #b5ad6b; padding:10px 14px; margin-bottom:18px; }
  .error { color:#a1261b; font-weight:bold; }
</style></head><body>
<header><h1>Harbor Lane Partner Exchange</h1><span>${title}</span></header>
<main>${body}</main></body></html>`;

function loggedIn(req: Request): boolean {
  return /(?:^|;\s*)portal_session=ok(?:;|$)/.test(req.headers.cookie ?? "");
}

export function portalRouter(): express.Router {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false }));

  r.get("/", (req: Request, res: Response) => {
    if (loggedIn(req)) return res.redirect("/portal/leads");
    const error = req.query.error ? `<p class="error">Invalid username or password.</p>` : "";
    res.send(
      page(
        "Sign in",
        `<div class="hint"><b>Demo credentials</b> — username: <code>demo</code> · password: <code>demo123</code></div>
         <h2>Partner sign in</h2>${error}
         <form method="post" action="/portal/login">
           <label for="username">Username</label><input id="username" name="username" autocomplete="off">
           <label for="password">Password</label><input id="password" name="password" type="password">
           <div><button type="submit">Sign in</button></div>
         </form>`,
      ),
    );
  });

  r.post("/login", (req: Request, res: Response) => {
    const { username, password } = (req.body ?? {}) as Record<string, string>;
    if (username === "demo" && password === "demo123") {
      res.setHeader("Set-Cookie", "portal_session=ok; Path=/portal; HttpOnly; SameSite=Lax");
      return res.redirect("/portal/leads");
    }
    res.redirect("/portal/?error=1");
  });

  r.get("/logout", (_req, res) => {
    res.setHeader("Set-Cookie", "portal_session=; Path=/portal; Max-Age=0");
    res.redirect("/portal/");
  });

  r.get("/leads", (req, res) => {
    if (!loggedIn(req)) return res.redirect("/portal/");
    const rows = PORTAL_LEADS.map(
      (l) => `<tr><td><a href="/portal/leads/${l.id}">${l.first} ${l.last}</a></td><td>${l.company}</td><td>${l.title}</td>
        <td>${l.email}</td><td>${l.interest}</td><td><span class="${l.status === "New" ? "new" : "existing"}">${l.status}</span></td></tr>`,
    ).join("");
    res.send(
      page(
        "New leads",
        `<p style="float:right"><a href="/portal/logout">Sign out</a></p>
         <h2>New leads</h2><p>Leads shared with you by Harbor Lane partners this week.</p>
         <table><thead><tr><th>Name</th><th>Company</th><th>Title</th><th>Email</th><th>Interest</th><th>Status</th></tr></thead>
         <tbody>${rows}</tbody></table>`,
      ),
    );
  });

  r.get("/leads/:id", (req, res) => {
    if (!loggedIn(req)) return res.redirect("/portal/");
    const l = PORTAL_LEADS.find((x) => String(x.id) === req.params.id);
    if (!l) return res.status(404).send(page("Not found", "<p>Lead not found.</p>"));
    res.send(
      page(
        `${l.first} ${l.last}`,
        `<p><a href="/portal/leads">← Back to leads</a></p><h2>${l.first} ${l.last}</h2>
         <table><tbody>
           <tr><th>Company</th><td>${l.company}</td></tr><tr><th>Title</th><td>${l.title}</td></tr>
           <tr><th>Email</th><td>${l.email}</td></tr><tr><th>Interest</th><td>${l.interest}</td></tr>
           <tr><th>Status</th><td>${l.status}</td></tr>
         </tbody></table>`,
      ),
    );
  });
  return r;
}

/* Serving reminders for the social media team, straight from the Google Sheet
 * "LIFEGEN MEDIA SERVICE SCHEDULE", tab "MEDIA SERVING SCHEDULE <year>" (shared as anyone-with-the-link).
 * Rows used: EVENT DATE (with the event name in the row above), SOCMED DIRECTOR, SOCMED, DESIGNER (PRE SERVICE),
 * DESIGNER (SERVICE) (was SLIDES) and TELE + LIVE CHAT PIC (was LIVE CHAT). Old row names still work.
 * Edits in the sheet are picked up automatically, and next year's tab works the same way.
 *
 *   Monday 9am:      "You're serving this week" for everyone on Mon–Sun.
 *   Wednesday 9am:   the socmed directors serving in the next 7 days: reset the group chat for their team.
 *   Day before, 7pm: "You're serving tomorrow".
 *   Wednesday and Friday 9am, Sunday 8am: the week's writers (tele + live chat) get another nudge. Their Monday one is the 9am one above.
 */
const SHEET_ID = "1gL2nmJuMsi6jqOCmjCTzWYppAPDeNPRqoUG7GsfL158";
const ROLES = [
  { rows: ["SOCMED DIRECTOR"], label: "Socmed director" },
  { rows: ["SOCMED"], label: "IG stories" },
  { rows: ["DESIGNER (PRE SERVICE)", "DESIGNER (PRE-SERVICE)"], label: "Designer (pre-service: speaker story + YouTube cover)", optional: true },
  { rows: ["DESIGNER (SERVICE)", "SLIDES"], label: "Designer (service: slides + sermon quote)" },
  { rows: ["TELE + LIVE CHAT PIC", "TELE + LIVE CHAT", "LIVE CHAT"], label: "Tele + live chat PIC" },
];
const WRITER = "Tele + live chat PIC";
// Dates with no tele + live chat PIC even if the sheet still has a name there (Maxine, 29 Dec 2026: none for the NYE countdown).
const NO_WRITER = ["2026-12-31"];
const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const key = (s) => String(s || "").trim().toLowerCase();

function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// One year's tab → [{ date: "2026-12-06", name: "Sunday service", roles: { "Socmed director": ["Lynn"], ... } }]
// The tab can still be marked "[IN PROGRESS]" while the heads are building it; both names work.
async function readYear(year) {
  for (const tab of [`MEDIA SERVING SCHEDULE ${year}`, `[IN PROGRESS] MEDIA SERVING SCHEDULE ${year}`]) {
    const out = await readTab(year, tab);
    if (out.length) return out;
  }
  return [];
}
async function readTab(year, tab) {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const rows = parseCsv(await res.text());
  const find = (label) => rows.findIndex((r) => key(r[0]).replace(/\s+/g, " ") === key(label));
  const dateRow = find("EVENT DATE");
  const roleRows = ROLES.map((ro) => ({ ...ro, i: ro.rows.map(find).find((i) => i >= 0) ?? -1 }));
  // A missing tab makes Google send the first tab instead (an old schedule): only trust a tab with all the social rows.
  if (dateRow < 1 || roleRows.some((r) => r.i < 0 && !r.optional)) return [];
  const out = [];
  for (let c = 1; c < rows[dateRow].length; c++) {
    const m = /^(\d{1,2})-([A-Za-z]{3})/.exec(String(rows[dateRow][c]).trim());
    if (!m || MON[key(m[2])] === undefined) continue;
    const date = new Date(Date.UTC(year, MON[key(m[2])], Number(m[1]))).toISOString().slice(0, 10);
    const raw = String(rows[dateRow - 1][c] || "").replace(/\s+/g, " ").trim();
    const wd = new Date(date + "T00:00:00Z").getUTCDay();
    const name = raw ? raw.replace(/\b[A-Z][A-Z']+\b/g, (w) => (/^(LGY|LG|NYE|PFC|YA)$/.test(w) ? w : w[0] + w.slice(1).toLowerCase())) : wd === 0 ? "Sunday service" : "Service";
    const roles = {};
    for (const ro of roleRows) {
      if (ro.i < 0 || (ro.label === WRITER && NO_WRITER.includes(date))) continue;
      const names = String((rows[ro.i] || [])[c] || "").split(/[\n\/,&]+/).map((s) => s.trim()).filter(Boolean);
      if (names.length) roles[ro.label] = names;
    }
    if (Object.keys(roles).length) out.push({ date, name, roles });
  }
  return out;
}

// "Sandra (1st half)" → { name: "Sandra", note: "1st half" }; "Max" → "Maximilian" via the social roster's short names.
function canon(raw, people) {
  const note = (/\(([^)]*)\)/.exec(raw) || [])[1] || "";
  const bare = raw.replace(/\([^)]*\)/g, "").trim();
  const k = key(bare);
  const p = people.find((x) => key(x.name) === k) || people.find((x) => key(x.short) === k) || people.find((x) => key(x.name).split(" ")[0] === k);
  return { name: p ? p.name : bare, note: note.trim() };
}

const dayText = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

// Who gets what. mode "week": events Mon–Sun of the week `today` is in; mode "tomorrow": events on today + 1.
async function buildServeReminders(today, mode, people) {
  const t = new Date(today + "T00:00:00Z");
  let from, to;
  if (mode === "week") { const back = (t.getUTCDay() + 6) % 7; from = new Date(t - back * 864e5); to = new Date(+from + 6 * 864e5); }
  else if (mode === "director") { from = t; to = new Date(+t + 6 * 864e5); }   // Wed to Tue, so every service is covered once
  else if (mode === "writer") { from = t; to = new Date(+t + ((7 - t.getUTCDay()) % 7) * 864e5); }   // today to this Sunday
  else { from = new Date(+t + 864e5); to = from; }
  const a = from.toISOString().slice(0, 10), b = to.toISOString().slice(0, 10);
  const years = [...new Set([a.slice(0, 4), b.slice(0, 4)])].map(Number);
  const events = (await Promise.all(years.map(readYear))).flat().filter((e) => e.date >= a && e.date <= b).sort((x, y) => x.date.localeCompare(y.date));
  if (mode === "director") {
    const team = (e) => Object.entries(e.roles).filter(([r]) => r !== "Socmed director").map(([r, l]) => `${r.replace(/ \(.*\)$/, (x) => (/pre-service/.test(x) ? " (pre-service)" : ""))}: ${l.map((n) => canon(n, people).name).join(" & ")}`).join(", ");
    const by = new Map();
    for (const e of events) for (const n of e.roles["Socmed director"] || []) { const { name } = canon(n, people); by.set(name, [...(by.get(name) || []), e]); }
    return [...by.entries()].map(([name, evs]) => ({
      name, dates: [...new Set(evs.map((e) => e.date))], title: "Reset the group chat",
      text: `Hi ${(people.find((x) => x.name === name) || {}).short || name}! You're directing ${evs.map((e) => `${e.name} on ${dayText(e.date)}`).join(" and ")}. Please reset the group chat for your team 🙏 ${evs.map((e) => (evs.length > 1 ? dayText(e.date) + " · " : "") + team(e)).filter(Boolean).join(" | ")}`,
    }));
  }
  // Sunday's tele + live chat person is the Tele PIC for the whole week, Monday to that Sunday. On another day it's that event only.
  const sunday = (e) => new Date(e.date + "T00:00:00Z").getUTCDay() === 0;
  const weekOf = (e) => `${dayText(new Date(Date.parse(e.date) - 6 * 864e5).toISOString().slice(0, 10))} to ${dayText(e.date)}`;
  const covers = (name) => {   // someone else has tele for an event in the same week, e.g. New Year's Eve
    const o = events.filter((e) => !sunday(e) && (e.roles[WRITER] || []).length && !e.roles[WRITER].some((n) => canon(n, people).name === name));
    return o.length ? ` (${o.map((e) => `${e.roles[WRITER].map((n) => canon(n, people).name).join(" & ")} ${e.roles[WRITER].length > 1 ? "have" : "has"} ${e.name} on ${dayText(e.date)}`).join(", ")})` : "";
  };
  const teleLine = (e, name) => `You're the Tele PIC for the WHOLE week, ${weekOf(e)}: every Telegram post this week${covers(name)}, plus live chat at ${e.name} on ${dayText(e.date)}`;
  if (mode === "writer") {
    const by = new Map();
    for (const e of events) for (const n of e.roles[WRITER] || []) { const { name } = canon(n, people); by.set(name, [...(by.get(name) || []), e]); }
    return [...by.entries()].map(([name, evs]) => {
      const nm = (people.find((x) => x.name === name) || {}).short || name, sun = evs.find(sunday), now = evs.every((e) => e.date === today);
      const rest = evs.filter((e) => e !== sun).map((e) => `Telegram post and live chat for ${e.name} ${e.date === today ? "today" : `on ${dayText(e.date)}`}`).join(" and ");
      return {
        name, dates: [...new Set(evs.map((e) => e.date))], title: sun ? (now ? "Last day of your Tele PIC week" : "You're the Tele PIC all week") : now ? "You're the Tele PIC today" : "You're the Tele PIC this week",
        text: sun && now ? `Hi ${nm}! Last day of your Tele PIC week: Telegram post and live chat at ${sun.name} today. Thank you for serving 🙌`
          : sun ? `Hi ${nm}! ${teleLine(sun, name)}.${rest ? ` Also: ${rest}.` : ""} Thank you 🙏`
          : `Hi ${nm}! You're on for the ${rest} 🙏`,
      };
    });
  }
  const per = new Map();   // name → [{ e, role, note, with }]
  for (const e of events) for (const [role, list] of Object.entries(e.roles)) {
    const ppl = list.map((n) => canon(n, people));
    for (const p of ppl) {
      if (!per.has(p.name)) per.set(p.name, []);
      per.get(p.name).push({ e, role, note: p.note, with: ppl.filter((x) => x.name !== p.name).map((x) => x.name) });
    }
  }
  const line = (s) => `${dayText(s.e.date)}, ${s.e.name}: ${s.role}${s.note ? ` (${s.note})` : ""}${s.with.length ? ` with ${s.with.join(" & ")}` : ""}`;
  const hi = (name) => { const p = people.find((x) => x.name === name); return (p && p.short) || name; };
  const weekLines = (name, slots) => {
    const tele = slots.find((x) => x.role === WRITER && sunday(x.e)), rest = slots.filter((x) => x !== tele).map(line).join(" · ");
    return [tele ? teleLine(tele.e, name) : "", rest ? `${tele ? "Also serving" : "You're serving this week:"} ${rest}` : ""].filter(Boolean).join(". ");
  };
  return [...per.entries()].map(([name, slots]) => ({
    name, dates: [...new Set(slots.map((s) => s.e.date))],
    title: mode === "week" ? (slots.some((x) => x.role === WRITER && sunday(x.e)) ? "You're the Tele PIC all week" : "You're serving this week") : "You're serving tomorrow",
    text: mode === "week"
      ? `Hi ${hi(name)}! ${weekLines(name, slots)}. Thank you for serving 🙌`
      : `Reminder: you're serving tomorrow, ${slots.map(line).join(" · ")}. See you there! 🙏`,
  }));
}

module.exports = { buildServeReminders, readYear };

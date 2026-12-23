/* LifeGen Media: Telegram alerts.
 *
 * Whenever the dashboard writes a notification (new brief, draft for review,
 * changes needed, approval, final files…), this function posts it to the team's
 * Telegram group within seconds and tags the right people. It runs in Google's
 * cloud, so nobody's computer has to stay on.
 *
 * The bot token and group id are Firebase secrets (never in this public code):
 *   firebase functions:secrets:set TELEGRAM_TOKEN
 *   firebase functions:secrets:set TELEGRAM_CHAT_ID
 */
const { onDocumentCreated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { defineSecret, defineString } = require("firebase-functions/params");
const admin = require("firebase-admin");

admin.initializeApp();
const TOKEN = defineSecret("TELEGRAM_TOKEN");
const CHAT = defineSecret("TELEGRAM_CHAT_ID");
const VAPID_PRIVATE = defineSecret("VAPID_PRIVATE");
const VAPID_PUBLIC = "BOlRli_gvShPVGKyn81VTKwkPbzP5ZSOOguX04_5sRgLS2MIaYUiEuy0kV7qcWPt1-Sq8YBsu3gMG-VA1oSjtxU";
const SITE = "https://lifegenvideo.my/";
const LINK = defineString("DASHBOARD_URL", { default: "https://lifegen-video-dashboard.web.app" });

const esc = (s) => String(s || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const key = (s) => String(s || "").trim().toLowerCase();
// "📅 Due: Sun, 30 Nov", or a gentle nudge once the date has passed (Malaysia time).
function dueLine(iso, count) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const day = (x) => x.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kuala_Lumpur" });
  const today = day(new Date()), when = day(d);
  if (when === today) return `📅 Due: <b>today (${when})</b>`;
  if (d < new Date()) return `⏰ ${count === 1 ? "This was" : "These were"} due on <b>${when}</b>. Please hand ${count === 1 ? "it" : "them"} in as soon as you can 🙏`;
  return `📅 Due: <b>${when}</b>`;
}
const validTg = (s) => /^[A-Za-z0-9_]{5,32}$/.test(String(s || "").replace(/^@/, ""));

// Paused for now (Maxine, Dec 2026): the finished-video files / NAS backup reminders and their "done" updates.
// Nothing about them goes to Telegram, the bell or phones. Remove a type here to bring it back.
const PAUSED = ["files", "files-reminder", "final-reminder", "final", "files-done", "ratio-done"];
// Review activity always goes to the group chat, tagging everyone it's for (heads and people with phone
// notifications included), so the team sees drafts, comments and approvals as they happen.
const ALWAYS_GC = ["draft", "comment", "approved", "changes", "concept"];

exports.telegramAlert = onDocumentCreated(
  { document: "notify/{id}", region: "asia-southeast1", secrets: [TOKEN, CHAT], retry: false },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const n = snap.data() || {};
    if (n.sent) return;
    const db = admin.firestore();

    // Telegram usernames: Team › Manage team first, then each person's own profile.
    const tg = {};
    const settings = await db.doc("settings/main").get();
    for (const t of (settings.exists && settings.data().team) || []) if (validTg(t.tg)) tg[key(t.name)] = String(t.tg).replace(/^@/, "");
    const members = await db.collection("members").get();
    members.forEach((m) => { const d = m.data(); if (d && !tg[key(d.name)] && validTg(d.tg)) tg[key(d.name)] = String(d.tg).replace(/^@/, ""); });

    // Paused unless an admin has switched Telegram on (Manage team & Drive). Held
    // alerts stay in the dashboard bell but are never sent later, so turning it back
    // on doesn't flood the group.
    // Demo videos (used for training) never go to Telegram.
    // Social media team alerts are bell only for the Christmas pilot.
    if (n.social) { await snap.ref.update({ skipped: "social (bell only)" }); return; }
    // "Done" updates for the media heads (final uploaded to Drive, backed up to the NAS, files added,
    // extra screen versions added) and draft comments stay in the bell + phone only: too many for the group chat.
    if (PAUSED.includes(n.type)) { await snap.ref.update({ skipped: "paused (finished-video files)" }); return; }
    if (n.videoId) { const vd = await db.doc("videos/" + n.videoId).get(); if (vd.exists && vd.data().demo) { await snap.ref.update({ skipped: "demo video" }); return; } }
    const sw = await db.doc("settings/telegram").get();
    if (!(sw.exists && sw.data().on === true)) { await snap.ref.update({ held: true }); return; }

    // Left out of Telegram for now (they still see everything in the dashboard bell).
    // The media heads get their updates in the bell only; GC_HEAD (below) is the one tagged for review activity.
    // Remove a name here to include them again.
    const GC_HEAD = "Mie Chelle";
    const TG_SKIP = ["maxine", "li jin", "lijin", "mie chelle", "chelle", "michelle"];
    // People who turned on phone notifications get those instead of a Telegram tag (less spam in the group).
    const pushed = new Set();
    (await db.collection("push").get()).forEach((p) => { const d = p.data() || {}; if ((d.subs || []).length) pushed.add(key(d.name)); });
    // tgToo: a reminder the heads asked to go out on both Telegram and the phone (e.g. deadline nudges).
    const hello = n.type === "greeting";   // a message to everyone named, whatever their notification settings
    const gc = ALWAYS_GC.includes(n.type);
    let to = (n.to || []).filter((name) => hello || gc || (!TG_SKIP.includes(key(name)) && (n.tgToo || !pushed.has(key(name)))));
    // Review activity (Maxine, Dec 2026): when a head (Maxine, Li Jin, Mie Chelle) acts on a member's video,
    // tag the member(s) only; when a member acts, tag the head in charge only (Mie Chelle since 23 Dec 2026, before that Maxine).
    if (gc) {
      const isHead = (name) => TG_SKIP.includes(key(name));
      if (isHead(n.by)) {
        let eds = to.filter((name) => !isHead(name));
        if (!eds.length && n.videoId) {
          const vd = await db.doc("videos/" + n.videoId).get();
          eds = ((vd.exists && vd.data().editors) || []).filter((name) => name && !isHead(name) && key(name) !== key(n.by));
        }
        to = eds;
      } else to = [GC_HEAD];
    }
    if ((n.to || []).length && !to.length) { await snap.ref.update({ skipped: "only for people left out of Telegram or on phone notifications" }); return; }
    const people = to.map((name) => {
      const first = esc(String(name).trim());
      return tg[key(name)] ? `<b>${first}</b> (@${tg[key(name)]})` : `<b>${first}</b>`;
    });
    const greet = people.length ? `Hey ${people.length > 1 ? people.slice(0, -1).join(", ") + " and " + people[people.length - 1] : people[0]} 👋` : "Hey team 👋";
    const count = Number(n.count) || 0, vids = `${count} finished video${count === 1 ? "" : "s"}`;
    const due = n.due ? dueLine(n.due, count) : null;
    const link = `👉 <a href="${LINK.value()}">Open LifeGen Media</a>`;
    let lines;
    if (hello) lines = [greet, "", esc(n.text)];
    else if (n.type === "files" && count) lines = [
      greet, "",
      `You have <b>${vids}</b> to hand in 🎬`,
      `Please add the <b>final video link</b> (or the <b>server backup</b> for lyric videos), the <b>colours</b>, and for worship songs the <b>font</b> and <b>ProPresenter screenshots</b>.`,
      due, "", `Your list is on your <b>Home</b> page.`, link,
    ];
    else if (n.type === "files-reminder" && count) lines = [
      greet, "",
      `Just a friendly reminder: <b>${vids}</b> still ${count === 1 ? "needs" : "need"} files from you 🎬`,
      due, "", `Your list is on your <b>Home</b> page.`, link,
    ];
    else lines = [greet, "", `🎬 <b>${esc(n.title || "LifeGen video")}</b>`, esc(n.text), due, "", link];
    const text = lines.filter((l) => l !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim();

    const r = await fetch(`https://api.telegram.org/bot${TOKEN.value()}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: CHAT.value(), text, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    const ok = r.ok && (await r.json()).ok;
    await snap.ref.update(ok ? { sent: true, sentAt: new Date().toISOString() } : { sendError: `Telegram ${r.status}` });
  }
);

/* Upload space: once an hour, add up what's stored in Firebase Storage (review copies,
 * screenshots, fonts, photos) and how much has been played/downloaded this month, and
 * save it to settings/storage so the dashboard can show it to the admins.
 * The free allowance is 5 GB stored and 100 GB of playback a month. Going over doesn't
 * stop anything: Google just bills a few cents per extra GB on the church's account. */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { GoogleAuth } = require("google-auth-library");
const STORE_FREE = 5e9, PLAY_FREE = 100e9;

/* Draft review copies are deleted once a video is approved AND its final is handed in
 * (final in Google Drive; for lyric videos backed up to the NAS with a final version link),
 * two days after approval. The final copy is what everyone plays from then on.
 * Comments stay; the video just notes which draft was removed. Same rules as the dashboard. */
const validUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const finalDone = (v) => v.category === "lyric"
  ? !!v.nasBackup && (v.ratios || []).some((r) => r.status !== "requested" && validUrl(r.link))
  : validUrl(v.finalLink);
const GRACE = 2 * 24 * 3600 * 1000;
// One video: take the draft off it (only if it's still approved right now), then delete the draft and its watching copy.
async function removeDraft(db, ref) {
  const cut = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref), v = s.exists ? s.data() : null;
    if (!v || v.demo || !["Approved", "Done"].includes(v.status) || !v.cut || !v.cut.id) return null;
    tx.update(ref, { cut: admin.firestore.FieldValue.delete(), draftRemoved: { v: v.cut.v || v.cutVersion || 1, name: v.cut.name || "", size: v.cut.size || 0, at: new Date().toISOString() } });
    return v.cut;
  });
  if (!cut) return;
  // Old drafts from the claude.ai version (no "~" in the id) were never in this storage.
  for (const id of [cut.id, cut.play && cut.play.id]) {
    if (!String(id || "").includes("~")) continue;
    try { await admin.storage().bucket().file("assets/" + String(id).split("~")[0]).delete({ ignoreNotFound: true }); }
    catch (e) { console.warn("draft file delete failed", ref.id, e.message); }   // the weekly leftovers check gets it
  }
  console.log("removed approved draft", ref.id, cut.size || 0);
}
// Maxine's rule: approved means the draft goes, straight away. The hourly check below is the backup.
exports.approvedDraft = onDocumentWritten({ document: "videos/{id}", region: "asia-southeast1", retry: false }, async (event) => {
  const v = event.data.after.exists ? event.data.after.data() : null;
  if (v && ["Approved", "Done"].includes(v.status) && v.cut && v.cut.id && !v.demo) await removeDraft(admin.firestore(), event.data.after.ref);
});
async function removeApprovedDrafts(db) {
  const bucket = admin.storage().bucket();
  const snap = await db.collection("videos").where("status", "in", ["Approved", "Done"]).get();
  for (const d of snap.docs) { try { await removeDraft(db, d.ref); } catch (e) { console.warn("draft removal failed", d.id, e.message); } }
  // Leftover video files nothing points to any more (a replaced or deleted draft whose clean-up
  // didn't go through). Only videos, and only after a week, so uploads still being saved are safe.
  const used = [];
  for (const col of ["videos", "socialPosts", "socialCampaigns", "content", "members", "settings"]) {
    const all = await db.collection(col).get();
    all.forEach((x) => used.push(JSON.stringify(x.data())));
  }
  const text = used.join("\n");
  const [files] = await bucket.getFiles({ prefix: "assets/", autoPaginate: true });
  for (const f of files) {
    const name = f.name.slice("assets/".length), m = f.metadata || {};
    if (!/^video\//.test(m.contentType || "") || Date.now() - Date.parse(m.timeCreated || 0) < 7 * 24 * 3600 * 1000) continue;
    if (text.includes(name)) continue;
    try { await f.delete(); console.log("removed unused video file", name, m.size); } catch (e) { console.warn("unused delete failed", name, e.message); }
  }
}

// Bad dates for the serving roster: a reminder in the bell 3 days before, 1 day before and on the deadline (9am),
// to everyone on the roster who hasn't sent theirs.
const rKeyOf = (qid, name) => `${qid}__${String(name || "").trim().replace(/\s+/g, " ").toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
async function rosterReminders(db) {
  const now = new Date(Date.now() + 8 * 3600e3);   // Malaysia time
  if (now.getUTCHours() !== 9) return;
  const today = now.toISOString().slice(0, 10);
  // Bad dates are always open for the next quarter; the deadline defaults to the 6th of the month before it starts.
  let y = now.getUTCFullYear(), q = Math.floor(now.getUTCMonth() / 3) + 2; if (q > 4) { q = 1; y++; }
  const id = `${y}-Q${q}`, label = `Q${q} ${y}`;
  const cfg = (await db.doc("settings/social").get()).data() || {};
  const deadline = (cfg.badDatesDue || {})[id] || new Date(Date.UTC(y, (q - 1) * 3 - 1, 6)).toISOString().slice(0, 10);
  const left = Math.round((Date.parse(deadline) - Date.parse(today)) / 864e5);
  if (![14, 7, 3, 1, 0].includes(left)) return;
  const logRef = db.doc("settings/badDateReminders"), log = (await logRef.get()).data() || {};
  if (log[id] === today) return;
  const people = [...(cfg.people || []).filter((p) => (p.depts || []).length).map((p) => p.name), ...Object.entries(cfg.headDepts || {}).filter(([, d]) => (d || []).length).map(([n]) => n)];
  const bad = await db.collection("badDates").where("qid", "==", id).get();
  const done = new Set(bad.docs.map((b) => b.id));
  const to = people.filter((n) => !done.has(rKeyOf(id, n)));
  const when = left === 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`;
  if (to.length) await db.collection("notify").add({ type: "roster", social: true, postId: "", campId: "", videoId: "", rosterId: id, title: `${label} bad dates`, text: `Please send your bad dates for ${label}: they're due ${when}. Open the dashboard and it pops up on your Home page.`, to, by: "LifeGen Media", at: new Date().toISOString(), sent: false });
  await logRef.set({ [id]: today }, { merge: true });
}

// Serving reminders (social team), from the Google Sheet: Monday 9am "you're on this week",
// Wednesday 9am "reset the group chat" for the directors, Wed/Fri 9am + Sun 8am for the writers, 7pm the day before "you're on tomorrow". Bell + phone notification (social alerts skip Telegram).
const { buildServeReminders } = require("./serve.js");
async function serveReminders(db, force) {
  const now = new Date(Date.now() + 8 * 3600e3);   // Malaysia time
  const today = now.toISOString().slice(0, 10), hour = now.getUTCHours(), day = now.getUTCDay(), monday = day === 1, wednesday = day === 3;
  const writer = ((day === 3 || day === 5) && hour === 9) || (day === 0 && hour === 8);
  const modes = force ? [force] : [...(monday && hour === 9 ? ["week"] : []), ...(wednesday && hour === 9 ? ["director"] : []), ...(writer ? ["writer"] : []), ...(hour === 19 ? ["tomorrow"] : [])];
  if (!modes.length) return;
  const people = ((await db.doc("settings/social").get()).data() || {}).people || [];
  const logRef = db.doc("settings/serveReminders"), log = ((await logRef.get()).data() || {}).sent || {};
  const old = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
  for (const k of Object.keys(log)) if ((k.split("|")[1] || "") < old) delete log[k];
  for (const mode of modes) {
    for (const r of await buildServeReminders(today, mode, people)) {
      const id = `${mode === "writer" ? `writer ${today}` : mode}|${r.dates[0]}|${r.dates.join(",")}|${r.name}`;
      if (log[id]) continue;
      await db.collection("notify").add({ type: "serve", social: true, postId: "", campId: "", videoId: "", title: r.title, text: r.text, to: [r.name], by: "LifeGen Media", at: new Date().toISOString(), sent: false });
      log[id] = new Date().toISOString();
    }
  }
  await logRef.set({ sent: log, updatedAt: new Date().toISOString() });
}

exports.draftPlayback = require("./playback.js").draftPlayback;

// One-off messages lined up ahead of time: scheduled/{id} = { sendAt, note }. Sent once, by the first hourly run after sendAt.
async function sendScheduled(db) {
  const now = new Date().toISOString();
  for (const d of (await db.collection("scheduled").where("sentAt", "==", "").get()).docs) {
    if (!(d.data().sendAt <= now)) continue;
    await db.runTransaction(async (tx) => {
      const s = await tx.get(d.ref), x = s.data();
      if (!x || x.sentAt) return;
      tx.set(db.collection("notify").doc(), { ...x.note, at: now, sent: false });
      tx.update(d.ref, { sentAt: now });
    });
  }
}
exports.storageUsage = onSchedule({ schedule: "every 60 minutes", region: "asia-southeast1", timeZone: "Asia/Kuala_Lumpur" }, async () => {
  const db = admin.firestore();
  await removeApprovedDrafts(db);
  try { await sendScheduled(db); } catch (e) { console.warn("scheduled messages failed", e.message); }
  try { await rosterReminders(db); } catch (e) { console.warn("roster reminders failed", e.message); }
  try { await serveReminders(db); } catch (e) { console.warn("serving reminders failed", e.message); }
  const [files] = await admin.storage().bucket().getFiles({ autoPaginate: true });
  let bytes = 0;
  for (const f of files) bytes += Number(f.metadata.size) || 0;

  // Playback (download) bytes since the 1st of this month, from Cloud Monitoring.
  let played = null;
  try {
    const now = new Date(), start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "lifegen-video-dashboard";
    const client = await new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/monitoring.read"] }).getClient();
    const q = new URLSearchParams({
      filter: 'metric.type="storage.googleapis.com/network/sent_bytes_count"',
      "interval.startTime": start.toISOString(), "interval.endTime": now.toISOString(),
      "aggregation.alignmentPeriod": `${Math.max(60, Math.ceil((now - start) / 1000))}s`,
      "aggregation.perSeriesAligner": "ALIGN_SUM", "aggregation.crossSeriesReducer": "REDUCE_SUM",
    });
    const r = await client.request({ url: `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${q}` });
    played = 0;
    for (const ts of r.data.timeSeries || []) for (const p of ts.points || []) played += Number(p.value.int64Value) || 0;
  } catch (e) { console.warn("playback usage unavailable", e.message); }

  const ref = db.doc("settings/storage"), prev = (await ref.get()).data() || {};
  const month = new Date().toISOString().slice(0, 7);
  const doc = { bytes, files: files.length, played, playedMonth: month, storeFree: STORE_FREE, playFree: PLAY_FREE, at: new Date().toISOString() };

  // One heads-up in the bell (and Telegram) when either one passes 80% of the free allowance.
  const warn = [];
  if (bytes >= 0.8 * STORE_FREE && !prev.storeWarned) { warn.push(`Upload space is ${(bytes / 1e9).toFixed(1)} GB of the free 5 GB. Delete old review copies of approved videos to free some up.`); doc.storeWarned = true; }
  if (bytes < 0.7 * STORE_FREE) doc.storeWarned = false;
  const playWarned = prev.playWarned === month;
  if (played != null && played >= 0.8 * PLAY_FREE && !playWarned) { warn.push(`Video playback this month is ${(played / 1e9).toFixed(0)} GB of the free 100 GB.`); doc.playWarned = month; }
  else doc.playWarned = prev.playWarned || "";
  if (warn.length) {
    const s = await db.doc("settings/main").get();
    const to = ((s.exists && s.data().team) || []).filter((t) => t.role === "admin").map((t) => t.name);
    if (to.length) await db.collection("notify").add({ type: "storage", videoId: "", title: "Upload space", text: warn.join(" "), to, by: "LifeGen Media", at: doc.at, sent: false });
  }
  await ref.set(doc);
});

/* Phone notifications (Web Push). Anyone who tapped "Turn on" in the bell (on iPhone: from the Home Screen app)
   has subscriptions in push/{uid}. Every new notification goes to the phones of the people it's for,
   social and video alike. The private key is the VAPID_PRIVATE secret, never in this code. */
exports.pushAlert = onDocumentCreated(
  { document: "notify/{id}", region: "asia-southeast1", secrets: [VAPID_PRIVATE], retry: false },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const n = snap.data() || {};
    const names = new Set((n.to || []).map(key));
    if (!names.size || PAUSED.includes(n.type) || (n.type === "greeting" && !n.social)) return;   // the editors' greeting goes to their Telegram group
    const db = admin.firestore();
    if (n.videoId) { const vd = await db.doc("videos/" + n.videoId).get(); if (vd.exists && vd.data().demo) return; }
    const webpush = require("web-push");
    webpush.setVapidDetails("https://lifegenvideo.my", VAPID_PUBLIC, VAPID_PRIVATE.value());
    const hash = n.rosterId ? "#sroster" : n.campId ? "#camp/" + n.campId : n.postId ? "#post/" + n.postId : n.videoId ? "#video/" + n.videoId : n.social ? "#shome" : "#home";
    const payload = JSON.stringify({ title: n.title ? `LifeGen · ${n.title}` : "LifeGen", body: String(n.text || "").slice(0, 300), url: SITE + hash, tag: snap.id });
    const docs = await db.collection("push").get();
    let sent = 0;
    for (const p of docs.docs) {
      const d = p.data() || {};
      if (!names.has(key(d.name))) continue;
      const keep = [];
      for (const sub of d.subs || []) {
        try { await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload, { TTL: 86400 }); sent++; keep.push(sub); }
        catch (e) { if (![404, 410].includes(e.statusCode)) keep.push(sub); }   // 404/410: that phone unsubscribed
      }
      if (keep.length !== (d.subs || []).length) await p.ref.update({ subs: keep });
    }
    if (sent) await snap.ref.update({ pushed: sent });
  }
);

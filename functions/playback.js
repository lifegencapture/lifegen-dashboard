/* A light "watching copy" of each draft.
 * Editors upload their original export and it is never changed. Many are 15-30 Mbps, too heavy to stream on
 * phones or church wifi, so this makes a 720p copy (about 2.5 Mbps) that the player uses by default.
 * The original stays for "Original quality" and downloads. The copy is saved as cut.play on the video. */
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const admin = require("firebase-admin");
const { spawn } = require("child_process");
const crypto = require("crypto"), http = require("http"), fs = require("fs"), os = require("os"), path = require("path");

function run(args, limitMs) {
  return new Promise((res) => {
    const p = spawn(require("ffmpeg-static"), args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err = (err + d).slice(-20000); });
    const t = setTimeout(() => p.kill("SIGKILL"), limitMs);
    p.on("error", (e) => { clearTimeout(t); res({ code: -1, err: e.message }); });
    p.on("close", (code) => { clearTimeout(t); res({ code, err }); });
  });
}

// This ffmpeg build crashes when it looks up a web address, so it reads the draft from here instead:
// a tiny server inside the function that passes on the parts it asks for from storage.
function serveFile(size, type, open, quietMs = 10000) {
  const srv = http.createServer((req, res) => {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ""), start = m ? +m[1] : 0, end = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start >= size) { res.writeHead(416, { "Content-Range": `bytes */${size}` }); return res.end(); }
    res.writeHead(m ? 206 : 200, { "Content-Type": type, "Accept-Ranges": "bytes", "Content-Length": end - start + 1, ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
    if (req.method === "HEAD") return res.end();
    const st = open(start, end);
    st.on("error", (e) => { console.warn("read error", e.message); res.destroy(); });
    // Storage sometimes goes quiet mid-file. Drop the connection and ffmpeg asks again from where it was.
    let last = Date.now(); st.on("data", () => { last = Date.now(); });
    const guard = setInterval(() => {
      if (res.writableNeedDrain) { last = Date.now(); return; }   // ffmpeg is busy, not storage
      if (Date.now() - last > quietMs) { console.warn("storage went quiet, reconnecting"); res.destroy(); }
    }, 1000);
    res.on("close", () => { clearInterval(guard); st.destroy(); }); st.pipe(res);
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${srv.address().port}/draft`, close: () => { srv.closeAllConnections(); srv.close(); } })));
}
exports.serveFile = serveFile;

exports.draftPlayback = onDocumentWritten(
  // us-west1: next to the storage bucket, so big originals are read quickly.
  { document: "videos/{id}", region: "us-west1", cpu: 4, memory: "4GiB", timeoutSeconds: 540, concurrency: 1, maxInstances: 3, retry: false },
  async (event) => {
    const before = (event.data.before.exists && event.data.before.data().cut) || {}, cut = (event.data.after.exists && event.data.after.data().cut) || {};
    const was = (event.data.before.exists && event.data.before.data()) || {};
    // Version numbers carry on after a draft is deleted (a tab left open on the old dashboard may still say v1).
    if (cut.id && cut.id !== before.id) {
      const top = Math.max(0, ...[was.cut && was.cut.v, was.cutVersion, was.draftRemoved && was.draftRemoved.v, ...(was.feedback || []).map((f) => f && f.v)].map(Number).filter((n) => n > 0));
      if ((Number(cut.v) || 0) <= top) {
        await event.data.after.ref.update({ "cut.v": top + 1, cutVersion: top + 1 });
        console.log("renumbered draft", event.params.id, cut.v, "to", top + 1);
        return;   // the update runs this again for the watching copy
      }
    }
    const [name, token] = String(cut.id || "").split("~");
    if (!name || !token || cut.play) return;
    // Only for a new draft, or when asked again (cut.redo changed). Comments and other edits don't count.
    if (before.id === cut.id && before.redo === cut.redo && before.v === cut.v) return;
    const bucket = admin.storage().bucket();
    const file = bucket.file("assets/" + name), [meta] = await file.getMetadata(), size = Number(meta.size) || 0;
    // So "Download" saves the original under its real name (players ignore this).
    const fname = String(cut.name || "draft.mp4").replace(/[\\/"\r\n]+/g, " ");
    try { await file.setMetadata({ contentDisposition: `attachment; filename="${fname.replace(/[^\x20-\x7e]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(fname)}` }); } catch (e) { console.warn("name not set", e.message); }
    const web = await serveFile(size, meta.contentType || "video/mp4", (start, end) => file.createReadStream({ start, end, validation: false })), url = web.url;
    const out = path.join(os.tmpdir(), crypto.randomUUID() + ".mp4"), t0 = Date.now();
    try {

    const info = (await run(["-hide_banner", "-i", url], 60000)).err;
    const d = info.match(/Duration: (\d+):(\d+):([\d.]+)/), video = (info.match(/Stream #.*Video: .*/) || [""])[0];
    if (!d || !video) { console.warn("unreadable draft", event.params.id, info.slice(-300)); return; }
    const secs = +d[1] * 3600 + +d[2] * 60 + +d[3], mbps = secs ? (size * 8) / secs / 1e6 : 0;
    if (mbps < 3.5 && /h264/.test(video) && /yuv420p[,(]/.test(video)) return;   // already light enough

      const r = await run(["-hide_banner", "-nostdin", "-y", "-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5", "-i", url,
        "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
        "-vf", "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)':flags=bicubic,format=yuv420p",
        "-c:v", "libx264", "-preset", secs > 600 ? "superfast" : "veryfast", "-crf", "23", "-maxrate", "2500k", "-bufsize", "5000k", "-force_key_frames", "expr:gte(t,n_forced*2)",
        "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", out], 490000);
      if (r.code !== 0) { console.error("watching copy failed", event.params.id, r.code, r.err.slice(-600)); return; }
      const bytes = fs.statSync(out).size, id = crypto.randomBytes(16).toString("hex"), tok = crypto.randomUUID();
      await bucket.upload(out, { destination: "assets/" + id, metadata: { contentType: "video/mp4", cacheControl: "private, max-age=604800", metadata: { firebaseStorageDownloadTokens: tok, originalName: "watching copy" } } });
      // Only if this is still the current draft.
      const ok = await admin.firestore().runTransaction(async (tx) => {
        const s = await tx.get(event.data.after.ref), c = s.exists && s.data().cut;
        if (!c || c.id !== cut.id) return false;
        tx.update(event.data.after.ref, { "cut.play": { id: `${id}~${tok}`, size: bytes, h: 720 } }); return true;
      });
      if (!ok) await bucket.file("assets/" + id).delete({ ignoreNotFound: true });
      console.log("watching copy", event.params.id, `${Math.round(secs)}s video, ${Math.round(size / 1e6)} MB to ${Math.round(bytes / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)}s`, ok ? "saved" : "draft was replaced");
    } finally { web.close(); fs.rmSync(out, { force: true }); }
  }
);

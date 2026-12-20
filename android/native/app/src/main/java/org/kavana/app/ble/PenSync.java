package org.kavana.app.ble;

import android.content.Context;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.zip.CRC32;

/**
 * The background sync, following docs/SPEC.md section 4:
 * hello -> for each finished session: get -> check CRC32 -> save to queue/ -> ack -> time.
 * Then upload everything in queue/ to the backend. Blocking: run it on a background thread.
 */
public class PenSync {
    private static final String TAG = "KavanaSync";
    private static final String CMD = "\u0010"; // Espruino: "don't echo this line"

    public static final long TOTAL_TIMEOUT_MS = 3L * 60L * 1000L;

    public static class Result {
        public boolean ok = false;
        public String message = "";
        public int saved = 0;
        public int uploaded = 0;
        public int stillQueued = 0;
    }

    private final Context context;
    private final LinkedBlockingQueue<String> lines = new LinkedBlockingQueue<>();
    private volatile NusConnection conn;
    private volatile boolean cancelled = false;
    private long deadline;
    private String sessionError = null;
    private int lastSaved = 0;
    private long helloPhoneMs = 0;

    public PenSync(Context context) {
        this.context = context.getApplicationContext();
    }

    /** Called by the watchdog: drops the Bluetooth link so any wait ends right away. */
    public void cancel() {
        cancelled = true;
        NusConnection c = conn;
        if (c != null) c.close();
    }

    public static File queueDir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "queue");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    public Result run(String address, String apiBase, String apiKey) {
        Result res = new Result();
        deadline = System.currentTimeMillis() + TOTAL_TIMEOUT_MS;
        String btError = null;
        try {
            res.saved = syncPen(address);
        } catch (Exception e) {
            btError = e.getMessage() == null ? e.toString() : e.getMessage();
            res.saved = lastSaved;
            Log.w(TAG, "pen sync failed", e);
        } finally {
            NusConnection c = conn;
            if (c != null) c.close();
            conn = null;
        }

        // Upload whatever is waiting, even if the pen part failed (older files may be queued).
        String upError = null;
        try {
            Uploader.Outcome up = Uploader.uploadAll(context, apiBase, apiKey, deadline);
            res.uploaded = up.uploaded;
            res.stillQueued = up.remaining;
            upError = up.error;
        } catch (Exception e) {
            upError = e.getMessage();
        }

        res.ok = btError == null && upError == null;
        StringBuilder m = new StringBuilder();
        if (btError != null) m.append("Pen: ").append(btError).append(". ");
        else m.append("Got ").append(res.saved).append(res.saved == 1 ? " session" : " sessions").append(" from the pen. ");
        if (upError != null) m.append("Upload: ").append(upError).append(". ");
        else m.append("Uploaded ").append(res.uploaded).append(". ");
        if (res.stillQueued > 0) m.append(res.stillQueued).append(" waiting to upload.");
        res.message = m.toString().trim();
        return res;
    }

    private long remaining() throws Exception {
        if (cancelled) throw new Exception("stopped (took too long)");
        long r = deadline - System.currentTimeMillis();
        if (r <= 0) throw new Exception("took longer than 3 minutes");
        return r;
    }

    /** Waits for the next line starting with the given prefix (after cleaning). */
    private String waitFor(String prefix, long timeoutMs) throws Exception {
        long until = System.currentTimeMillis() + Math.min(timeoutMs, remaining());
        while (true) {
            long left = until - System.currentTimeMillis();
            if (left <= 0) throw new Exception("pen did not answer (" + prefix + ")");
            String l = lines.poll(left, TimeUnit.MILLISECONDS);
            if (cancelled) throw new Exception("stopped");
            if (l == null) continue;
            if (l.startsWith("@!") && !prefix.startsWith("@!")) throw new Exception("pen error: " + l.substring(2));
            if (l.startsWith(prefix)) return l;
        }
    }

    /** Strips Espruino prompt characters so "> @H{...}" becomes "@H{...}". */
    static String clean(String raw) {
        int i = 0;
        while (i < raw.length()) {
            char ch = raw.charAt(i);
            if (ch == '>' || ch == ' ' || ch == '\r' || ch == '\t') i++;
            else break;
        }
        return raw.substring(i);
    }

    private void send(String js) throws Exception {
        remaining();
        conn.write(CMD + js + "\n");
    }

    private static boolean safeSid(String sid) {
        return sid != null && sid.matches("[0-9A-Za-z_]{1,16}");
    }

    /** Sends KV.hello and returns the parsed @H object; sets helloPhoneMs to the phone time sent. */
    private JSONObject hello() throws Exception {
        lines.clear();
        helloPhoneMs = System.currentTimeMillis();
        send("KV.hello(" + helloPhoneMs + ")");
        String h = waitFor("@H", 10000);
        return new JSONObject(h.substring(2));
    }

    private int syncPen(String address) throws Exception {
        conn = new NusConnection(context, new NusConnection.Listener() {
            public void onLine(String line) {
                String c = clean(line);
                if (c.startsWith("@")) lines.offer(c);
            }

            public void onState(String state) {}
        });
        conn.connect(address, Math.min(25000, remaining()));
        Thread.sleep(300);

        JSONObject hello = hello();
        // The pen still thinks it is recording but has been still for a minute or more
        // (it is on the table at home): end that recording so it can be synced now.
        if (hello.optBoolean("rec", false) && !hello.isNull("stillFor") && hello.optDouble("stillFor", 0) >= 300) { // = the pen's auto-stop; never cut Shemoneh Esrei
            lines.clear();
            send("KV.stop()");
            waitFor("@S", 10000);
            Thread.sleep(500);
            hello = hello();
        }
        boolean recording = hello.optBoolean("rec", false);
        String recSid = hello.isNull("recSid") ? null : hello.optString("recSid", null);
        JSONArray sids = hello.optJSONArray("s");
        int n = sids == null ? 0 : sids.length();

        int saved = 0;
        for (int i = 0; i < n; i++) {
            String sid = sids.optString(i, null);
            if (!safeSid(sid)) continue;
            if (recording && sid.equals(recSid)) continue; // never touch the open recording
            boolean ok;
            try {
                ok = fetchAndSave(sid, hello, helloPhoneMs);
            } catch (Exception e) {
                // One bad session must not block the others; it stays on the pen for next time.
                if (!conn.isConnected() || cancelled) throw e;
                Log.w(TAG, "session " + sid + " skipped: " + e.getMessage());
                if (sessionError == null) sessionError = e.getMessage();
                Thread.sleep(1500); // let any leftover lines of that session drain
                continue;
            }
            if (ok) {
                // Only now, with the file safely on the phone, may the pen delete it.
                lines.clear();
                send("KV.ack(\"" + sid + "\")");
                waitFor("@A" + sid, 10000);
                saved++;
                lastSaved = saved;
            }
        }

        if (!recording) {
            lines.clear();
            send("KV.time(" + System.currentTimeMillis() + ")");
            try {
                waitFor("@T", 5000);
            } catch (Exception e) {
                Log.w(TAG, "no @T reply: " + e.getMessage());
            }
        }
        lastSaved = saved;
        if (sessionError != null) throw new Exception(sessionError);
        return saved;
    }

    /**
     * Downloads one session: @M{meta}, then per chunk n: @D<n>,<k>,<b64 piece> lines (pieces
     * joined in k order) and @K<n>,<byteLength>,<crc32>, then @E<sid>,<chunkCount>.
     * @X<sid>,<why> means skip. Returns true only when the file is safely on disk.
     */
    private boolean fetchAndSave(String sid, JSONObject hello, long phoneNowMs) throws Exception {
        lines.clear();
        send("KV.get(\"" + sid + "\")");
        JSONObject meta = null;
        TreeMap<Integer, TreeMap<Integer, byte[]>> pieces = new TreeMap<>();
        TreeMap<Integer, byte[]> chunks = new TreeMap<>();
        int expectChunks;
        while (true) {
            String l = waitFor("@", meta == null ? 15000 : 20000);
            if (l.startsWith("@!")) throw new Exception("pen error: " + l.substring(2));
            if (l.startsWith("@X")) {
                Log.i(TAG, "pen skipped " + l.substring(2));
                return false; // recording or missing: leave it alone
            } else if (l.startsWith("@M")) {
                meta = new JSONObject(l.substring(2));
            } else if (l.startsWith("@D")) {
                String[] p = l.substring(2).split(",", 3);
                if (p.length < 3) throw new Exception("bad data line");
                int n = Integer.parseInt(p[0].trim());
                int k = Integer.parseInt(p[1].trim());
                TreeMap<Integer, byte[]> m = pieces.get(n);
                if (m == null) {
                    m = new TreeMap<>();
                    pieces.put(n, m);
                }
                m.put(k, Base64.decode(p[2].trim(), Base64.DEFAULT));
            } else if (l.startsWith("@K")) {
                String[] p = l.substring(2).split(",");
                if (p.length < 3) throw new Exception("bad chunk check line");
                int n = Integer.parseInt(p[0].trim());
                int len = Integer.parseInt(p[1].trim());
                long expectCrc = parseCrc(p[2]);
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                TreeMap<Integer, byte[]> m = pieces.remove(n);
                if (m != null) {
                    int want = 0;
                    for (Map.Entry<Integer, byte[]> e : m.entrySet()) {
                        if (e.getKey() != want) throw new Exception("session " + sid + ": piece missing in chunk " + n);
                        buf.write(e.getValue());
                        want++;
                    }
                }
                byte[] chunk = buf.toByteArray();
                CRC32 crc = new CRC32();
                crc.update(chunk);
                if (chunk.length != len) throw new Exception("session " + sid + ": chunk " + n + " is the wrong size");
                if (crc.getValue() != expectCrc) throw new Exception("session " + sid + ": data check (CRC) failed");
                chunks.put(n, chunk);
            } else if (l.startsWith("@E")) {
                String[] p = l.substring(2).split(",");
                if (p.length < 2 || !p[0].trim().equals(sid)) throw new Exception("bad end line for " + sid);
                expectChunks = Integer.parseInt(p[1].trim());
                break;
            }
        }
        if (meta == null) throw new Exception("session " + sid + ": no details (@M) received");
        if (!pieces.isEmpty()) throw new Exception("session " + sid + ": data without a check line");
        if (chunks.size() != expectChunks) throw new Exception("session " + sid + ": got " + chunks.size() + " of " + expectChunks + " chunks");
        int want = 0;
        JSONArray chunksB64 = new JSONArray();
        for (Map.Entry<Integer, byte[]> e : chunks.entrySet()) {
            if (e.getKey() != want) throw new Exception("session " + sid + ": chunk " + want + " missing");
            chunksB64.put(Base64.encodeToString(e.getValue(), Base64.NO_WRAP));
            want++;
        }

        // The saved file is exactly one upload item.
        JSONObject item = new JSONObject();
        item.put("meta", meta);
        item.put("chunksB64", chunksB64);
        item.put("hello", hello);
        item.put("phoneNowMs", phoneNowMs);

        String name = sid + "-b" + meta.optInt("boot", hello.optInt("boot", 0)) + "-" + System.currentTimeMillis() + ".json";
        File dir = queueDir(context);
        File tmp = new File(dir, name + ".tmp");
        FileOutputStream out = new FileOutputStream(tmp);
        try {
            out.write(item.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } finally {
            out.close();
        }
        File dst = new File(dir, name);
        if (!tmp.renameTo(dst)) {
            tmp.delete();
            throw new Exception("could not save session " + sid + " on the phone");
        }
        return true;
    }


    /** Accepts the CRC as unsigned or signed decimal, or as hex with 0x. */
    static long parseCrc(String s) {
        s = s.trim();
        long v;
        if (s.startsWith("0x") || s.startsWith("0X")) v = Long.parseLong(s.substring(2), 16);
        else v = Long.parseLong(s);
        return v & 0xFFFFFFFFL;
    }
}

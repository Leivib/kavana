package org.kavana.app.ble;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Sends every saved session in queue/ to <apiBase>/ingest, one file per request:
 * {pen:{hello}, items:[{meta, bytesB64}], phoneNowMs}
 * A file is deleted only after the server answers HTTP 200.
 */
public final class Uploader {
    private static final String TAG = "KavanaUpload";

    public static class Outcome {
        public int uploaded = 0;
        public int remaining = 0;
        public String error = null;
    }

    private Uploader() {}

    public static int queuedCount(Context ctx) {
        File[] files = PenSync.queueDir(ctx).listFiles();
        if (files == null) return 0;
        int n = 0;
        for (File f : files) if (f.getName().endsWith(".json")) n++;
        return n;
    }

    public static Outcome uploadAll(Context ctx, String apiBase, String apiKey, long deadline) {
        Outcome o = new Outcome();
        File[] files = PenSync.queueDir(ctx).listFiles();
        if (files == null) return o;
        Arrays.sort(files);
        if (apiBase == null || apiBase.trim().isEmpty()) {
            o.remaining = queuedCount(ctx);
            if (o.remaining > 0) o.error = "no server address set";
            return o;
        }
        String url = apiBase.trim();
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        url = url + "/ingest";

        for (File f : files) {
            String name = f.getName();
            if (name.endsWith(".tmp")) {
                // Leftover from a crash mid-save. Normally the pen still has this session (never acked),
                // but in a tiny window it might not, so keep the file rather than delete it.
                continue;
            }
            if (!name.endsWith(".json")) continue;
            if (System.currentTimeMillis() > deadline) {
                o.error = "ran out of time";
                break;
            }
            try {
                // The file is exactly one upload item: {meta, chunksB64, hello, phoneNowMs}.
                JSONObject item = new JSONObject(readFile(f));
                if (!item.has("meta") || !item.has("chunksB64")) throw new org.json.JSONException("not a session item");
                JSONObject body = new JSONObject();
                JSONArray items = new JSONArray();
                items.put(item);
                body.put("items", items);
                // Also at the top level (one file per request, so they match), for servers that read them there.
                // phoneNowMs is the phone's time when the pen said hello, so the server can fix the pen clock.
                JSONObject pen = new JSONObject();
                pen.put("hello", item.optJSONObject("hello"));
                body.put("pen", pen);
                body.put("phoneNowMs", item.optLong("phoneNowMs", System.currentTimeMillis()));
                int code = post(url, apiKey, body.toString());
                if (code == 200) {
                    if (f.delete()) o.uploaded++;
                } else {
                    o.error = "server answered " + code;
                    if (code == 401 || code == 403) break; // wrong key: no point trying the rest
                }
            } catch (org.json.JSONException je) {
                Log.w(TAG, "corrupt queue file " + name, je);
                File bad = new File(f.getParentFile(), name + ".bad");
                f.renameTo(bad);
                o.error = "a saved session file was damaged";
            } catch (Exception e) {
                Log.w(TAG, "upload failed", e);
                o.error = "no connection to the server";
                break;
            }
        }
        o.remaining = queuedCount(ctx);
        return o;
    }

    private static String readFile(File f) throws Exception {
        InputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            in.close();
        }
    }

    private static int post(String url, String apiKey, String json) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            if (apiKey != null && !apiKey.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + apiKey);
            byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(bytes.length);
            OutputStream out = c.getOutputStream();
            try {
                out.write(bytes);
            } finally {
                out.close();
            }
            int code = c.getResponseCode();
            // Drain the body so the connection can be reused.
            try {
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                if (in != null) {
                    byte[] buf = new byte[4096];
                    while (in.read(buf) > 0) {
                        // discard
                    }
                    in.close();
                }
            } catch (Exception ignored) {
            }
            return code;
        } finally {
            c.disconnect();
        }
    }
}

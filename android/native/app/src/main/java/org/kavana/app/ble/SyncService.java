package org.kavana.app.ble;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

/**
 * A short foreground service ("Syncing your pen…") that runs PenSync once and stops.
 * Android requires a visible notification while it runs; it usually lasts under a minute.
 */
public class SyncService extends Service {
    private static final String TAG = "KavanaSyncSvc";
    private static final String CHANNEL = "kavana_sync";
    private static final int NOTIF_ID = 7302;
    private static final long WATCHDOG_MS = PenSync.TOTAL_TIMEOUT_MS + 15000L;

    private static volatile boolean running = false;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile PenSync current;
    private volatile Thread worker;

    public static boolean isRunning() {
        return running;
    }

    /** Starts a sync now (from the scan receiver or the app). Returns null, or why it could not start. */
    public static String start(Context ctx, String reason) {
        if (running) return "A sync is already running";
        Intent i = new Intent(ctx.getApplicationContext(), SyncService.class);
        i.putExtra("reason", reason);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.getApplicationContext().startForegroundService(i);
            else ctx.getApplicationContext().startService(i);
            return null;
        } catch (Exception e) {
            // e.g. ForegroundServiceStartNotAllowedException when Android refuses a background start.
            Log.w(TAG, "could not start sync service", e);
            String msg = "Android did not let the sync start in the background (" + e.getClass().getSimpleName() + ")";
            AutoSync.recordResult(ctx, false, msg, 0, 0);
            return msg;
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            goForeground();
        } catch (Exception e) {
            // Android 14+ throws if a required permission is missing.
            Log.w(TAG, "startForeground failed", e);
            AutoSync.recordResult(this, false, "Could not show the sync notification: " + e.getMessage(), 0, 0);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        running = true;

        final SharedPreferences p = AutoSync.prefs(this);
        final String address = p.getString(AutoSync.K_ADDRESS, null);
        final String apiBase = p.getString(AutoSync.K_API_BASE, null);
        final String apiKey = p.getString(AutoSync.K_API_KEY, null);
        p.edit().putLong(AutoSync.K_LAST_START, System.currentTimeMillis()).apply();

        final PenSync sync = new PenSync(this);
        current = sync;
        // Watchdog: whatever happens, the service ends shortly after the 3-minute limit.
        main.postDelayed(watchdog, WATCHDOG_MS);

        worker = new Thread(new Runnable() {
            public void run() {
                PenSync.Result r;
                if (address == null) {
                    r = new PenSync.Result();
                    r.message = "No pen chosen yet";
                } else {
                    r = sync.run(address, apiBase, apiKey);
                }
                AutoSync.recordResult(SyncService.this, r.ok, r.message, r.saved, r.uploaded);
                Log.i(TAG, "sync done: " + r.message);
                main.post(new Runnable() {
                    public void run() {
                        // If the watchdog already ended this run (and maybe a new one started), do nothing.
                        if (current == sync) finish();
                    }
                });
            }
        }, "kavana-sync");
        worker.start();
        return START_NOT_STICKY;
    }

    private final Runnable watchdog = new Runnable() {
        public void run() {
            Log.w(TAG, "watchdog fired, stopping sync");
            PenSync s = current;
            if (s != null) s.cancel();
            finish();
        }
    };

    private void finish() {
        main.removeCallbacks(watchdog);
        running = false;
        current = null;
        // Keep the background scan alive (Android sometimes drops it).
        try {
            AutoSync.register(this);
        } catch (Exception ignored) {
        }
        if (Build.VERSION.SDK_INT >= 24) stopForeground(Service.STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        main.removeCallbacks(watchdog);
        PenSync s = current;
        if (s != null) s.cancel();
        running = false;
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL, "Pen sync", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("Shown for a moment while Kavana copies recordings from your pen");
                nm.createNotificationChannel(ch);
            }
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("Kavana")
            .setContentText("Syncing your pen…")
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setOngoing(true);
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (open != null) {
            int fl = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) fl |= PendingIntent.FLAG_IMMUTABLE;
            b.setContentIntent(PendingIntent.getActivity(this, 0, open, fl));
        }
        Notification n = b.build();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }
}

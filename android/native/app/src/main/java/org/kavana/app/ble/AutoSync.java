package org.kavana.app.ble;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import java.util.ArrayList;
import java.util.List;

/**
 * Settings for background auto-sync (kept in SharedPreferences) and the "wake me when
 * the pen is near" Bluetooth scan that Android runs for us even while the app is closed.
 */
@SuppressLint("MissingPermission")
public final class AutoSync {
    private static final String TAG = "KavanaAutoSync";
    public static final String PREFS = "kavana_autosync";
    public static final String ACTION_SCAN_RESULT = "org.kavana.app.SCAN_RESULT";

    public static final String K_ENABLED = "enabled";
    public static final String K_ADDRESS = "address";
    public static final String K_API_BASE = "apiBase";
    public static final String K_API_KEY = "apiKey";
    public static final String K_LAST_START = "lastStartMs";
    public static final String K_LAST_END = "lastEndMs";
    public static final String K_LAST_OK = "lastOk";
    public static final String K_LAST_MESSAGE = "lastMessage";
    public static final String K_LAST_SAVED = "lastSessionsSaved";
    public static final String K_LAST_UPLOADED = "lastUploaded";
    public static final String K_LAST_SCAN_ERROR = "lastScanError";
    public static final String K_LAST_SEEN = "lastSeenMs";
    public static final String K_LAST_WAITING = "lastWaiting";

    /** Normal rule: at most one sync every 20 minutes. */
    public static final long MIN_INTERVAL_MS = 20L * 60L * 1000L;
    /** When the pen advertises that 0 sessions are waiting, wait this long between syncs. */
    public static final long IDLE_INTERVAL_MS = 6L * 60L * 60L * 1000L;
    /** Even when the pen says it has sessions waiting, wait at least this long between tries. */
    public static final long MIN_INTERVAL_WAITING_MS = 5L * 60L * 1000L;

    private AutoSync() {}

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isEnabled(Context ctx) {
        return prefs(ctx).getBoolean(K_ENABLED, false);
    }

    public static boolean hasPermissions(Context ctx) {
        if (Build.VERSION.SDK_INT >= 31) {
            return ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED
                && ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
        }
        if (Build.VERSION.SDK_INT >= 23) {
            return ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private static PendingIntent scanIntent(Context ctx) {
        Intent i = new Intent(ctx.getApplicationContext(), ScanReceiver.class);
        i.setAction(ACTION_SCAN_RESULT);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        // The Bluetooth system adds the scan results to this intent, so it must be mutable.
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        return PendingIntent.getBroadcast(ctx.getApplicationContext(), 7301, i, flags);
    }

    private static BluetoothLeScanner scanner(Context ctx) {
        BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter a = bm == null ? null : bm.getAdapter();
        if (a == null || !a.isEnabled()) return null;
        return a.getBluetoothLeScanner();
    }

    /**
     * (Re)starts the low-power background scan for the saved pen address.
     * Returns null on success, or a plain-English reason it could not start.
     */
    public static String register(Context ctx) {
        SharedPreferences p = prefs(ctx);
        if (!p.getBoolean(K_ENABLED, false)) return "Auto-sync is off";
        String address = p.getString(K_ADDRESS, null);
        if (address == null || !BluetoothAdapter.checkBluetoothAddress(address)) return "No pen address saved";
        if (Build.VERSION.SDK_INT < 26) return "Auto-sync needs Android 8 or newer";
        if (!hasPermissions(ctx)) return "Bluetooth permission is missing";
        String err;
        try {
            BluetoothLeScanner s = scanner(ctx);
            if (s == null) {
                err = "Bluetooth is off";
            } else {
                PendingIntent pi = scanIntent(ctx);
                try {
                    s.stopScan(pi);
                } catch (Exception ignored) {
                }
                List<ScanFilter> filters = new ArrayList<>();
                // Two filters (Android matches either): the pen's address, and the Kavana advert
                // (company 0x0590, first byte 0x4b). The second one helps phones whose filter
                // hardware mishandles the pen's random address. ScanReceiver checks the address.
                filters.add(new ScanFilter.Builder().setDeviceAddress(address).build());
                filters.add(new ScanFilter.Builder()
                    .setManufacturerData(0x0590, new byte[] { 0x4b }, new byte[] { (byte) 0xFF })
                    .build());
                ScanSettings settings = new ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_POWER)
                    .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
                    .build();
                int rc = s.startScan(filters, settings, pi);
                err = rc == 0 ? null : "Background scan failed to start (code " + rc + ")";
            }
        } catch (Exception e) {
            Log.w(TAG, "register failed", e);
            err = "Background scan failed: " + e.getMessage();
        }
        p.edit().putString(K_LAST_SCAN_ERROR, err).apply();
        return err;
    }

    /** Stops the background scan (if any). */
    public static void unregister(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            if (!hasPermissions(ctx)) return;
            BluetoothLeScanner s = scanner(ctx);
            if (s != null) s.stopScan(scanIntent(ctx));
        } catch (Exception e) {
            Log.w(TAG, "unregister failed", e);
        }
    }

    /** Records how the last sync went (shown by lastAutoSync()). */
    public static void recordResult(Context ctx, boolean ok, String message, int saved, int uploaded) {
        prefs(ctx)
            .edit()
            .putLong(K_LAST_END, System.currentTimeMillis())
            .putBoolean(K_LAST_OK, ok)
            .putString(K_LAST_MESSAGE, message)
            .putInt(K_LAST_SAVED, saved)
            .putInt(K_LAST_UPLOADED, uploaded)
            .apply();
    }
}

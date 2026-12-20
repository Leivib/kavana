package org.kavana.app.ble;

import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import java.util.ArrayList;

/**
 * Android calls this when the background scan sees the pen (even if the app is closed).
 * It decides whether a sync is due and, if so, starts SyncService.
 */
public class ScanReceiver extends BroadcastReceiver {
    private static final String TAG = "KavanaScanRx";
    /** Espruino's Bluetooth company id; the pen puts "sessions waiting" in its manufacturer data. */
    private static final int ESPRUINO_COMPANY_ID = 0x0590;

    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        int error = intent.getIntExtra(BluetoothLeScanner.EXTRA_ERROR_CODE, 0);
        if (error != 0) {
            Log.w(TAG, "scan error " + error);
            AutoSync.prefs(context).edit().putString(AutoSync.K_LAST_SCAN_ERROR, "Scan error code " + error).apply();
            return;
        }
        if (!AutoSync.isEnabled(context)) return;

        ArrayList<ScanResult> results = intent.getParcelableArrayListExtra(BluetoothLeScanner.EXTRA_LIST_SCAN_RESULT);
        if (results == null || results.isEmpty()) return;

        String address = AutoSync.prefs(context).getString(AutoSync.K_ADDRESS, "");
        int waiting = -1; // -1 = the pen did not say
        boolean ours = false;
        for (ScanResult r : results) {
            if (r.getDevice() == null || !address.equalsIgnoreCase(r.getDevice().getAddress())) continue;
            ours = true;
            int w = waitingSessions(r);
            if (w > waiting) waiting = w;
        }
        if (!ours) return; // some other Kavana/Espruino device

        long now = System.currentTimeMillis();
        SharedPreferences p = AutoSync.prefs(context);
        p.edit().putLong(AutoSync.K_LAST_SEEN, now).putInt(AutoSync.K_LAST_WAITING, waiting).apply();

        if (SyncService.isRunning() || KavanaBlePlugin.isInteractiveConnected()) return;

        long since = now - p.getLong(AutoSync.K_LAST_START, 0L);
        // Pen says nothing is waiting: only check in rarely (clock + leftover uploads), to save the pen's battery.
        long interval = (waiting == 0 && Uploader.queuedCount(context) == 0) ? AutoSync.IDLE_INTERVAL_MS : AutoSync.MIN_INTERVAL_MS;
        boolean due = since >= interval || since < 0;
        boolean urgent = waiting > 0 && since >= AutoSync.MIN_INTERVAL_WAITING_MS;
        if (!due && !urgent) return;

        Log.i(TAG, "pen seen, starting sync (waiting=" + waiting + ", since=" + since + "ms)");
        SyncService.start(context, "pen nearby");
    }

    /** Reads the number of finished sessions waiting from the pen's advert, or -1 if it did not say. */
    static int waitingSessions(ScanResult r) {
        try {
            ScanRecord rec = r.getScanRecord();
            if (rec == null) return -1;
            // Kavana firmware advertises company 0x0590 with data [0x4b ('K'), waitingSessions, recording?1:0].
            byte[] data = rec.getManufacturerSpecificData(ESPRUINO_COMPANY_ID);
            if (data == null || data.length < 2 || (data[0] & 0xFF) != 0x4b) return -1;
            return data[1] & 0xFF;
        } catch (Exception e) {
            return -1;
        }
    }
}

package org.kavana.app.ble;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.DialogInterface;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.widget.ArrayAdapter;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Bluetooth bridge for the web app inside the Android app (Android's WebView has no
 * Web Bluetooth). JavaScript name: "KavanaBle". See android/README.md for the interface.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(
    name = "KavanaBle",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class KavanaBlePlugin extends Plugin {
    private static volatile boolean interactiveConnected = false;

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile NusConnection conn;

    public static boolean isInteractiveConnected() {
        return interactiveConnected;
    }

    @Override
    public void load() {
        // Every time the app opens, make sure the background scan is still registered.
        if (AutoSync.isEnabled(getContext())) {
            io.execute(new Runnable() {
                public void run() {
                    AutoSync.register(getContext());
                }
            });
        }
    }

    @Override
    protected void handleOnDestroy() {
        NusConnection c = conn;
        conn = null;
        interactiveConnected = false;
        if (c != null) c.close();
        io.shutdownNow();
    }

    // ---------------------------------------------------------------- permissions

    private boolean granted(String perm) {
        return getContext().checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean bluetoothGranted() {
        return AutoSync.hasPermissions(getContext());
    }

    private boolean notificationsGranted() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return granted(Manifest.permission.POST_NOTIFICATIONS);
    }

    private JSObject permState() {
        JSObject r = new JSObject();
        r.put("bluetooth", bluetoothGranted());
        r.put("notifications", notificationsGranted());
        r.put("androidVersion", Build.VERSION.SDK_INT);
        r.put("autoSyncSupported", Build.VERSION.SDK_INT >= 26);
        return r;
    }

    /** Asks for Bluetooth (and notification) permission. Resolves {bluetooth, notifications, androidVersion, autoSyncSupported}. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        List<String> aliases = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 31) {
            if (!bluetoothGranted()) aliases.add("bluetooth");
        } else {
            if (!bluetoothGranted()) aliases.add("location");
        }
        if (Build.VERSION.SDK_INT >= 33 && !notificationsGranted()) aliases.add("notifications");
        if (aliases.isEmpty()) {
            call.resolve(permState());
            return;
        }
        requestPermissionForAliases(aliases.toArray(new String[0]), call, "permsDone");
    }

    @PermissionCallback
    private void permsDone(PluginCall call) {
        call.resolve(permState());
    }

    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        call.resolve(permState());
    }

    // ---------------------------------------------------------------- scan + pick

    private BluetoothAdapter adapter() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return bm == null ? null : bm.getAdapter();
    }

    private static boolean looksLikePen(String name) {
        return name != null && (name.startsWith("Puck.js") || name.startsWith("Kavana"));
    }

    /** Scans for pens and shows a chooser. Resolves {address, name}; rejects if cancelled or none found. */
    @PluginMethod
    public void scanAndPick(final PluginCall call) {
        if (!bluetoothGranted()) {
            call.reject("Bluetooth permission is needed. Call requestPermissions() first.", "NO_PERMISSION");
            return;
        }
        final BluetoothAdapter a = adapter();
        if (a == null || !a.isEnabled()) {
            call.reject("Bluetooth is off. Turn it on and try again.", "BT_OFF");
            return;
        }
        final BluetoothLeScanner scanner = a.getBluetoothLeScanner();
        final Activity activity = getActivity();
        if (scanner == null || activity == null) {
            call.reject("Bluetooth scanning is not available right now.", "UNAVAILABLE");
            return;
        }
        final long timeoutMs = Math.max(3000, Math.min(60000, call.getInt("timeoutMs", 20000)));

        main.post(new Runnable() {
            public void run() {
                final AtomicBoolean done = new AtomicBoolean(false);
                final List<String> addresses = new ArrayList<>();
                final List<String> names = new ArrayList<>();
                final ArrayAdapter<String> list = new ArrayAdapter<>(activity, android.R.layout.simple_list_item_1, new ArrayList<String>());

                final ScanCallback cb = new ScanCallback() {
                    @Override
                    public void onScanResult(int callbackType, final ScanResult r) {
                        String name = r.getScanRecord() != null ? r.getScanRecord().getDeviceName() : null;
                        if (name == null) {
                            try {
                                name = r.getDevice().getName();
                            } catch (Exception ignored) {
                            }
                        }
                        if (!looksLikePen(name)) return;
                        final String addr = r.getDevice().getAddress();
                        final String label = name + "  (" + addr + ")";
                        final String fname = name;
                        main.post(new Runnable() {
                            public void run() {
                                if (done.get() || addresses.contains(addr)) return;
                                addresses.add(addr);
                                names.add(fname);
                                list.add(label);
                                list.notifyDataSetChanged();
                            }
                        });
                    }

                    @Override
                    public void onScanFailed(int errorCode) {
                        if (done.compareAndSet(false, true)) {
                            call.reject("Bluetooth scan failed (code " + errorCode + ")", "SCAN_FAILED");
                        }
                    }
                };

                final Runnable stopScan = new Runnable() {
                    public void run() {
                        try {
                            scanner.stopScan(cb);
                        } catch (Exception ignored) {
                        }
                    }
                };

                AlertDialog.Builder b = new AlertDialog.Builder(activity);
                b.setTitle("Pick your pen (searching…)");
                b.setAdapter(list, new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        stopScan.run();
                        if (done.compareAndSet(false, true)) {
                            JSObject r = new JSObject();
                            r.put("address", addresses.get(which));
                            r.put("name", names.get(which));
                            call.resolve(r);
                        }
                        d.dismiss();
                    }
                });
                b.setNegativeButton("Cancel", new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        d.cancel();
                    }
                });
                b.setOnCancelListener(new DialogInterface.OnCancelListener() {
                    public void onCancel(DialogInterface d) {
                        stopScan.run();
                        if (done.compareAndSet(false, true)) call.reject("No pen picked", "CANCELLED");
                    }
                });
                final AlertDialog dialog = b.create();
                dialog.show();

                ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build();
                try {
                    scanner.startScan(null, settings, cb);
                } catch (Exception e) {
                    dialog.dismiss();
                    if (done.compareAndSet(false, true)) call.reject("Could not scan: " + e.getMessage(), "SCAN_FAILED");
                    return;
                }

                main.postDelayed(new Runnable() {
                    public void run() {
                        stopScan.run();
                        if (done.get()) return;
                        if (addresses.isEmpty()) {
                            dialog.dismiss();
                            if (done.compareAndSet(false, true)) {
                                call.reject("No pen found. Press the pen's button and stay close, then try again.", "NOT_FOUND");
                            }
                        } else {
                            dialog.setTitle("Pick your pen");
                        }
                    }
                }, timeoutMs);
            }
        });
    }

    // ---------------------------------------------------------------- interactive connection

    private final NusConnection.Listener listener = new NusConnection.Listener() {
        public void onLine(String line) {
            JSObject o = new JSObject();
            o.put("text", line);
            notifyListeners("line", o);
        }

        public void onState(String state) {
            if ("disconnected".equals(state)) interactiveConnected = false;
            JSObject o = new JSObject();
            o.put("state", state);
            notifyListeners("state", o);
        }
    };

    /** Connects to the pen. {address}. Resolves {mtu} once notifications are on. */
    @PluginMethod
    public void connect(final PluginCall call) {
        final String address = call.getString("address");
        if (address == null || !BluetoothAdapter.checkBluetoothAddress(address.toUpperCase())) {
            call.reject("connect needs {address} like \"AA:BB:CC:DD:EE:FF\"", "BAD_ARGS");
            return;
        }
        if (!bluetoothGranted()) {
            call.reject("Bluetooth permission is needed. Call requestPermissions() first.", "NO_PERMISSION");
            return;
        }
        if (SyncService.isRunning()) {
            call.reject("The pen is syncing in the background. Try again in a minute.", "BUSY");
            return;
        }
        io.execute(new Runnable() {
            public void run() {
                NusConnection old = conn;
                if (old != null) old.close();
                NusConnection c = new NusConnection(getContext(), listener);
                conn = c;
                try {
                    c.connect(address.toUpperCase(), 20000);
                    interactiveConnected = true;
                    JSObject r = new JSObject();
                    r.put("mtu", c.getMtu());
                    call.resolve(r);
                } catch (Exception e) {
                    c.close();
                    if (conn == c) conn = null;
                    interactiveConnected = false;
                    call.reject(e.getMessage() == null ? "Could not connect" : e.getMessage(), "CONNECT_FAILED");
                }
            }
        });
    }

    /** Sends text to the pen. {data}. Resolves when every packet has been acknowledged. */
    @PluginMethod
    public void write(final PluginCall call) {
        final String data = call.getString("data");
        if (data == null) {
            call.reject("write needs {data}", "BAD_ARGS");
            return;
        }
        io.execute(new Runnable() {
            public void run() {
                NusConnection c = conn;
                if (c == null || !c.isConnected()) {
                    call.reject("Pen is not connected", "NOT_CONNECTED");
                    return;
                }
                try {
                    c.write(data);
                    call.resolve();
                } catch (Exception e) {
                    call.reject(e.getMessage() == null ? "Write failed" : e.getMessage(), "WRITE_FAILED");
                }
            }
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        NusConnection c = conn;
        conn = null;
        interactiveConnected = false;
        if (c != null) c.close();
        call.resolve();
    }

    // ---------------------------------------------------------------- background auto-sync

    /** {address, apiBase, apiKey}: remember the pen and let Android wake the app when it is near. */
    @PluginMethod
    public void enableAutoSync(PluginCall call) {
        String address = call.getString("address");
        String apiBase = call.getString("apiBase");
        String apiKey = call.getString("apiKey");
        if (address == null || !BluetoothAdapter.checkBluetoothAddress(address.toUpperCase())) {
            call.reject("enableAutoSync needs {address}", "BAD_ARGS");
            return;
        }
        if (apiBase == null || apiBase.trim().isEmpty()) {
            call.reject("enableAutoSync needs {apiBase}, e.g. https://kavana.example.workers.dev/api", "BAD_ARGS");
            return;
        }
        if (Build.VERSION.SDK_INT < 26) {
            call.reject("Auto-sync needs Android 8 or newer", "UNSUPPORTED");
            return;
        }
        if (!bluetoothGranted()) {
            call.reject("Bluetooth permission is needed. Call requestPermissions() first.", "NO_PERMISSION");
            return;
        }
        AutoSync.prefs(getContext())
            .edit()
            .putBoolean(AutoSync.K_ENABLED, true)
            .putString(AutoSync.K_ADDRESS, address.toUpperCase())
            .putString(AutoSync.K_API_BASE, apiBase.trim())
            .putString(AutoSync.K_API_KEY, apiKey == null ? "" : apiKey)
            .apply();
        String err = AutoSync.register(getContext());
        if (err != null) {
            call.reject(err, "SCAN_FAILED");
            return;
        }
        JSObject r = new JSObject();
        r.put("enabled", true);
        call.resolve(r);
    }

    @PluginMethod
    public void disableAutoSync(PluginCall call) {
        AutoSync.unregister(getContext());
        AutoSync.prefs(getContext()).edit().putBoolean(AutoSync.K_ENABLED, false).apply();
        JSObject r = new JSObject();
        r.put("enabled", false);
        call.resolve(r);
    }

    /** Status of background sync. Never returns the API key. */
    @PluginMethod
    public void lastAutoSync(PluginCall call) {
        SharedPreferences p = AutoSync.prefs(getContext());
        JSObject r = new JSObject();
        r.put("enabled", p.getBoolean(AutoSync.K_ENABLED, false));
        r.put("address", p.getString(AutoSync.K_ADDRESS, null));
        r.put("apiBase", p.getString(AutoSync.K_API_BASE, null));
        r.put("running", SyncService.isRunning());
        long start = p.getLong(AutoSync.K_LAST_START, 0L);
        long end = p.getLong(AutoSync.K_LAST_END, 0L);
        r.put("lastStartMs", start == 0L ? null : start);
        r.put("lastEndMs", end == 0L ? null : end);
        r.put("ok", end == 0L ? null : p.getBoolean(AutoSync.K_LAST_OK, false));
        r.put("message", p.getString(AutoSync.K_LAST_MESSAGE, null));
        r.put("sessionsSaved", p.getInt(AutoSync.K_LAST_SAVED, 0));
        r.put("uploaded", p.getInt(AutoSync.K_LAST_UPLOADED, 0));
        r.put("queued", Uploader.queuedCount(getContext()));
        long seen = p.getLong(AutoSync.K_LAST_SEEN, 0L);
        r.put("lastSeenMs", seen == 0L ? null : seen);
        r.put("scanError", p.getString(AutoSync.K_LAST_SCAN_ERROR, null));
        call.resolve(r);
    }

    /** Runs the background sync right now (handy for testing). */
    @PluginMethod
    public void syncNow(PluginCall call) {
        if (!AutoSync.isEnabled(getContext())) {
            call.reject("Turn on auto-sync first (enableAutoSync)", "NOT_ENABLED");
            return;
        }
        if (interactiveConnected) {
            call.reject("Disconnect from the pen first", "BUSY");
            return;
        }
        String err = SyncService.start(getContext(), "manual");
        if (err != null) {
            call.reject(err, "START_FAILED");
            return;
        }
        call.resolve();
    }
}

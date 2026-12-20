package org.kavana.app.ble;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/** After the phone restarts (or the app is updated), turn the background pen scan back on. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String a = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)
            || "android.intent.action.QUICKBOOT_POWERON".equals(a)) {
            if (AutoSync.isEnabled(context)) {
                String err = AutoSync.register(context);
                Log.i("KavanaBoot", "re-registered background scan: " + (err == null ? "ok" : err));
            }
        }
    }
}

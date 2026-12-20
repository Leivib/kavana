package org.kavana.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

import org.kavana.app.ble.KavanaBlePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before super.onCreate().
        registerPlugin(KavanaBlePlugin.class);
        super.onCreate(savedInstanceState);
    }
}

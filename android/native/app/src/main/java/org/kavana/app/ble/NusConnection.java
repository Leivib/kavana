package org.kavana.app.ble;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * One Bluetooth connection to the pen over the Nordic UART Service (NUS).
 *
 * All public methods except close() BLOCK, so call them from a background thread,
 * never from the main thread. Every wait has a timeout. Lines received on the RX
 * notify characteristic are split on '\n' and handed to the Listener (without '\r').
 */
@SuppressLint("MissingPermission")
@SuppressWarnings("deprecation")
public class NusConnection {
    private static final String TAG = "KavanaNus";

    public static final UUID SERVICE = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
    public static final UUID TX = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e"); // phone -> pen (write)
    public static final UUID RX = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e"); // pen -> phone (notify)
    public static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    public interface Listener {
        void onLine(String line);

        void onState(String state);
    }

    private final Context context;
    private final Listener listener;

    private final Object opLock = new Object(); // only one GATT operation at a time
    private volatile BluetoothGatt gatt;
    private volatile BluetoothGattCharacteristic txChar;
    private volatile boolean connected = false;
    private volatile boolean closed = false;
    private volatile int mtu = 23;

    // The latch for the GATT operation in flight, and its result status.
    private volatile CountDownLatch pending;
    private volatile int pendingStatus = -1;
    private volatile CountDownLatch connectLatch;

    private final ByteArrayOutputStream lineBuf = new ByteArrayOutputStream();

    public NusConnection(Context context, Listener listener) {
        this.context = context.getApplicationContext();
        this.listener = listener;
    }

    public boolean isConnected() {
        return connected && !closed;
    }

    public int getMtu() {
        return mtu;
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            Log.d(TAG, "state status=" + status + " newState=" + newState);
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                connected = true;
                CountDownLatch l = connectLatch;
                if (l != null) l.countDown();
                emitState("connected");
            } else {
                boolean was = connected;
                connected = false;
                // Wake anyone waiting so they fail fast instead of waiting for the timeout.
                CountDownLatch l = connectLatch;
                if (l != null) l.countDown();
                CountDownLatch p = pending;
                if (p != null) {
                    pendingStatus = -2;
                    p.countDown();
                }
                if (was || newState == BluetoothProfile.STATE_DISCONNECTED) emitState("disconnected");
            }
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int newMtu, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) mtu = newMtu;
            finishOp(status);
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            finishOp(status);
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            finishOp(status);
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            finishOp(status);
        }

        // Android 13+ calls this one.
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            if (RX.equals(c.getUuid())) onBytes(value);
        }

        // Android 12 and older call this one.
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (RX.equals(c.getUuid())) onBytes(c.getValue());
        }
    };

    private void finishOp(int status) {
        pendingStatus = status;
        CountDownLatch p = pending;
        if (p != null) p.countDown();
    }

    private void emitState(String s) {
        try {
            listener.onState(s);
        } catch (Exception e) {
            Log.w(TAG, "listener.onState failed", e);
        }
    }

    private void onBytes(byte[] value) {
        if (value == null) return;
        synchronized (lineBuf) {
            for (byte b : value) {
                if (b == '\n') {
                    String line = new String(lineBuf.toByteArray(), StandardCharsets.UTF_8);
                    lineBuf.reset();
                    if (line.endsWith("\r")) line = line.substring(0, line.length() - 1);
                    try {
                        listener.onLine(line);
                    } catch (Exception e) {
                        Log.w(TAG, "listener.onLine failed", e);
                    }
                } else {
                    lineBuf.write(b);
                    // Guard against a runaway line with no newline (keep memory bounded).
                    if (lineBuf.size() > 64 * 1024) lineBuf.reset();
                }
            }
        }
    }

    /** Runs one GATT operation and waits for its callback. Returns the GATT status, or -1 on timeout. */
    private interface Op {
        boolean start(BluetoothGatt g);
    }

    private int runOp(Op op, long timeoutMs) throws InterruptedException {
        synchronized (opLock) {
            BluetoothGatt g = gatt;
            if (g == null || !connected) return -3;
            CountDownLatch latch = new CountDownLatch(1);
            pending = latch;
            pendingStatus = -1;
            boolean started;
            try {
                started = op.start(g);
            } catch (Exception e) {
                Log.w(TAG, "op start failed", e);
                started = false;
            }
            if (!started) {
                pending = null;
                return -4;
            }
            boolean done = latch.await(timeoutMs, TimeUnit.MILLISECONDS);
            pending = null;
            return done ? pendingStatus : -1;
        }
    }

    /**
     * Connects, asks for a bigger MTU (185), finds the UART service and turns on RX
     * notifications. Throws with a plain message if anything fails. Always safe to call
     * close() afterwards.
     */
    public void connect(String address, long timeoutMs) throws Exception {
        long deadline = System.currentTimeMillis() + timeoutMs;
        BluetoothManager bm = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = bm == null ? null : bm.getAdapter();
        if (adapter == null) throw new Exception("This phone has no Bluetooth");
        if (!adapter.isEnabled()) throw new Exception("Bluetooth is off");
        if (!BluetoothAdapter.checkBluetoothAddress(address)) throw new Exception("Bad pen address: " + address);
        BluetoothDevice device = adapter.getRemoteDevice(address);

        closed = false;
        connectLatch = new CountDownLatch(1);
        emitState("connecting");
        gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE);
        if (gatt == null) throw new Exception("Could not start a Bluetooth connection");
        boolean ok = connectLatch.await(Math.max(1000, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        if (!ok || !connected) throw new Exception("Could not connect to the pen (is it nearby?)");

        // Bigger packets = faster sync. Not fatal if the pen or phone refuses.
        int st = runOp(new Op() {
            public boolean start(BluetoothGatt g) {
                return g.requestMtu(185);
            }
        }, 5000);
        Log.d(TAG, "mtu status=" + st + " mtu=" + mtu);

        st = runOp(new Op() {
            public boolean start(BluetoothGatt g) {
                return g.discoverServices();
            }
        }, Math.max(1000, Math.min(15000, deadline - System.currentTimeMillis())));
        if (st != BluetoothGatt.GATT_SUCCESS) throw new Exception("Could not read the pen's services (" + st + ")");

        BluetoothGattService svc = gatt.getService(SERVICE);
        if (svc == null) throw new Exception("This device is not a Kavana pen (no UART service)");
        txChar = svc.getCharacteristic(TX);
        final BluetoothGattCharacteristic rx = svc.getCharacteristic(RX);
        if (txChar == null || rx == null) throw new Exception("Pen UART service is incomplete");

        if (!gatt.setCharacteristicNotification(rx, true)) throw new Exception("Could not listen to the pen");
        final BluetoothGattDescriptor cccd = rx.getDescriptor(CCCD);
        if (cccd != null) {
            st = runOp(new Op() {
                public boolean start(BluetoothGatt g) {
                    cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                    return g.writeDescriptor(cccd);
                }
            }, 5000);
            if (st != BluetoothGatt.GATT_SUCCESS) throw new Exception("Could not turn on pen notifications (" + st + ")");
        }
        emitState("ready");
    }

    /**
     * Sends a string to the pen, split into packets of (MTU - 3) bytes (at least 20),
     * waiting for each write to be confirmed before sending the next.
     */
    public void write(String data) throws Exception {
        if (data == null || data.isEmpty()) return;
        write(data.getBytes(StandardCharsets.UTF_8));
    }

    public void write(byte[] bytes) throws Exception {
        final BluetoothGattCharacteristic c = txChar;
        if (c == null || !isConnected()) throw new Exception("Pen is not connected");
        int size = Math.max(20, mtu - 3);
        for (int off = 0; off < bytes.length; off += size) {
            int n = Math.min(size, bytes.length - off);
            final byte[] piece = new byte[n];
            System.arraycopy(bytes, off, piece, 0, n);
            int st = runOp(new Op() {
                public boolean start(BluetoothGatt g) {
                    c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                    c.setValue(piece);
                    return g.writeCharacteristic(c);
                }
            }, 5000);
            if (st != BluetoothGatt.GATT_SUCCESS) throw new Exception("Write to pen failed (" + st + ")");
        }
    }

    /** Disconnects and releases the connection. Safe to call many times, from any thread. */
    public void close() {
        closed = true;
        BluetoothGatt g = gatt;
        gatt = null;
        txChar = null;
        boolean was = connected;
        connected = false;
        CountDownLatch p = pending;
        if (p != null) {
            pendingStatus = -2;
            p.countDown();
        }
        CountDownLatch l = connectLatch;
        if (l != null) l.countDown();
        if (g != null) {
            try {
                g.disconnect();
            } catch (Exception ignored) {
            }
            try {
                g.close();
            } catch (Exception ignored) {
            }
        }
        synchronized (lineBuf) {
            lineBuf.reset();
        }
        if (was) emitState("disconnected");
    }
}

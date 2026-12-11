package com.neoncity.ride;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Binder;
import android.os.Handler;
import android.os.IBinder;
import android.os.Parcel;
import android.os.Looper;
import android.os.ParcelUuid;
import android.speech.tts.TextToSpeech;
import android.util.Log;
import android.webkit.JavascriptInterface;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Collects bike data for the game from three sources, best first:
 *  0. Peloton's own sensor service (com.onepeloton.affernetservice), the same binder interface the
 *     open-source Grupetto overlay uses: cadence, power and resistance straight from the bike.
 *  1. Bluetooth LE fitness sensors (FTMS indoor bike, Cycling Power, Cycling Speed & Cadence) —
 *     e.g. a Peloton serial-to-BLE bridge such as Gymnasticon, or any off-the-shelf sensor.
 *  2. The system log (needs READ_LOGS, granted over adb), in case Peloton's own software logs metrics.
 * JS polls {@link #poll()} ~10x a second.
 */
public class BikeBridge {
    private static final String TAG = MainActivity.TAG;
    private static UUID u16(int v) { return UUID.fromString(String.format("0000%04x-0000-1000-8000-00805f9b34fb", v)); }
    static final UUID FTMS = u16(0x1826), IBD = u16(0x2AD2), CPS = u16(0x1818), CPM = u16(0x2A63),
            CSCS = u16(0x1816), CSCM = u16(0x2A5B), HRS = u16(0x180D), HRM = u16(0x2A37), CCCD = u16(0x2902);

    private final Context ctx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private TextToSpeech tts; private boolean ttsReady;

    private volatile double cadence = -1, power = -1, resistance = -1, hr = -1;
    private volatile long lastData = 0;
    private volatile String source = "", status = "Starting…";
    private final ArrayDeque<String> logSamples = new ArrayDeque<>();

    // BLE
    private BluetoothAdapter adapter; private BluetoothLeScanner scanner; private BluetoothGatt gatt;
    private boolean scanning, running;
    private final ArrayDeque<BluetoothGattCharacteristic> subQueue = new ArrayDeque<>();
    private int lastRevs = -1, lastRevTime = -1; private long lastCrankWall = 0;

    // Logcat
    private Thread logThread; private Process logProc;

    // Peloton sensor service
    static final String AFF_PKG = "com.onepeloton.affernetservice", AFF_SVC = AFF_PKG + ".AffernetService",
            V1 = AFF_PKG + ".IV1Interface", V1CB = AFF_PKG + ".IV1Callback", V2 = AFF_PKG + ".IBikeInterface";
    private ServiceConnection pelConn; private IBinder pelBinder; private Binder pelCb; private Thread pelPoll;
    private volatile long pelLast = 0; private volatile String pelMode = ""; private int pelLogged = 0;
    private volatile String pelDiag = "not started";

    BikeBridge(Context c) {
        ctx = c.getApplicationContext();
        tts = new TextToSpeech(ctx, st -> { ttsReady = st == TextToSpeech.SUCCESS; if (ttsReady) tts.setLanguage(Locale.CANADA); });
    }

    // ------------------------------------------------------------------ JS API
    @JavascriptInterface public String poll() {
        long age = System.currentTimeMillis() - lastData;
        boolean fresh = lastData > 0 && age < 3000;
        return "{\"fresh\":" + fresh + ",\"source\":\"" + source + "\",\"cadence\":" + cadence + ",\"power\":" + power
                + ",\"resistance\":" + resistance + ",\"hr\":" + hr + ",\"age\":" + age + ",\"status\":\"" + status.replace("\"", "'") + "\",\"peloton\":\"" + pelDiag.replace("\"", "'") + "\"}";
    }

    @JavascriptInterface public void speak(String text, float pitch, float rate) {
        if (!ttsReady) return;
        tts.setPitch(pitch); tts.setSpeechRate(rate);
        tts.speak(text, TextToSpeech.QUEUE_ADD, null, "n" + System.nanoTime());
    }

    Runnable onExit;
    @JavascriptInterface public void exit() { if (onExit != null) main.post(onExit); }

    @JavascriptInterface public String logSamples() {
        synchronized (logSamples) { return String.join("\n", logSamples); }
    }

    // ------------------------------------------------------------------ lifecycle
    void start() { if (running) return; running = true; startPeloton(V1); startLogcat(); restartBle(); }
    void stop() { running = false; stopPeloton(); stopLogcat(); stopBle(); }
    void shutdown() { stop(); if (tts != null) tts.shutdown(); }

    private void data(String src) { source = src; lastData = System.currentTimeMillis(); }
    private boolean pelotonFresh() { return System.currentTimeMillis() - pelLast < 3000; }

    // ------------------------------------------------------------------ Peloton sensor service
    private void startPeloton(String iface) {
        pelMode = iface;
        Intent i = new Intent(iface).setPackage(AFF_PKG);
        pelConn = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName n, IBinder b) {
                pelBinder = b; pelDiag = "connected (" + (iface.equals(V1) ? "V1" : "V2") + ")";
                Log.i(TAG, "Peloton sensor service connected: " + n + " iface=" + iface);
                new Thread(() -> { if (iface.equals(V1)) registerV1(); else pollV2(); }, "peloton-init").start();
            }
            @Override public void onServiceDisconnected(ComponentName n) { pelBinder = null; pelDiag = "service disconnected"; }
        };
        try {
            boolean ok = ctx.bindService(i, pelConn, Context.BIND_AUTO_CREATE);
            if (!ok) { pelDiag = "bind refused (service not found)"; Log.w(TAG, "Peloton bind returned false for " + iface); pelConn = null; }
            else pelDiag = "binding…";
        } catch (SecurityException e) {
            pelDiag = "permission denied: " + e.getMessage(); Log.w(TAG, "Peloton bind denied: " + e); pelConn = null;
        }
        // If V1 registration produces no data, fall back to the Bike+ polling interface.
        if (iface.equals(V1)) main.postDelayed(() -> {
            if (running && pelLast == 0 && V1.equals(pelMode)) { Log.i(TAG, "no V1 data, trying V2"); stopPeloton(); startPeloton(V2); }
        }, 8000);
    }

    private void stopPeloton() {
        if (pelBinder != null && pelCb != null && V1.equals(pelMode)) {
            Parcel d = Parcel.obtain(), r = Parcel.obtain();
            try { d.writeInterfaceToken(V1); d.writeStrongBinder(pelCb); d.writeString("TorontoSim"); pelBinder.transact(2, d, r, 0); }
            catch (Exception ignored) {} finally { d.recycle(); r.recycle(); }
        }
        if (pelPoll != null) pelPoll.interrupt(); pelPoll = null;
        if (pelConn != null) { try { ctx.unbindService(pelConn); } catch (Exception ignored) {} }
        pelConn = null; pelBinder = null;
    }

    /** One BikeData parcel: rpm, power (centiwatts), stepper position, load cell, current + target resistance. */
    private void pelotonData(Parcel d, boolean plus) {
        long rpm = d.readLong(), pw = d.readLong(); long stepper = d.readLong(), load = d.readLong();
        int cur = d.readInt(), tgt = d.readInt();
        if (pelLogged++ < 20) Log.i(TAG, "PELOTON raw rpm=" + rpm + " power=" + pw + " stepper=" + stepper + " load=" + load + " res=" + cur + " target=" + tgt);
        cadence = rpm; power = pw / 100.0; resistance = plus ? tgt : cur;
        pelLast = System.currentTimeMillis(); pelDiag = "live";
        data("PELOTON"); status = "Live from the bike's built-in sensors";
    }

    private void registerV1() {
        pelCb = new Binder() {
            @Override protected boolean onTransact(int code, Parcel d, Parcel reply, int flags) throws android.os.RemoteException {
                try {
                    if (code == INTERFACE_TRANSACTION) { if (reply != null) reply.writeString(V1CB); return true; }
                    if (code == 1) { d.enforceInterface(V1CB); if (d.readInt() != 0) pelotonData(d, false); if (reply != null) reply.writeNoException(); return true; }
                    if (code == 2) { d.enforceInterface(V1CB); long err = d.readLong(); pelDiag = "sensor error " + err; Log.w(TAG, "Peloton sensor error " + err); if (reply != null) reply.writeNoException(); return true; }
                    if (code == 3) { d.enforceInterface(V1CB); int s = d.readInt(); boolean okc = d.readInt() != 0; long e = d.readLong(); Log.i(TAG, "Peloton calibration " + s + " " + okc + " " + e); if (reply != null) reply.writeNoException(); return true; }
                } catch (Exception e) { Log.w(TAG, "Peloton callback parse: " + e); return true; }
                return super.onTransact(code, d, reply, flags);
            }
        };
        Parcel d = Parcel.obtain(), r = Parcel.obtain();
        try {
            d.writeInterfaceToken(V1); d.writeStrongBinder(pelCb); d.writeString("TorontoSim");
            pelBinder.transact(1, d, r, 0); r.readException();
            pelDiag = "registered, waiting for pedal data"; Log.i(TAG, "Peloton V1 callback registered");
        } catch (Exception e) { pelDiag = "V1 register failed: " + e; Log.w(TAG, "Peloton V1 register failed: " + e); }
        finally { d.recycle(); r.recycle(); }
    }

    private void pollV2() {
        pelPoll = Thread.currentThread(); int errors = 0;
        while (running && pelBinder != null && errors < 5 && !Thread.currentThread().isInterrupted()) {
            Parcel d = Parcel.obtain(), r = Parcel.obtain();
            try {
                d.writeInterfaceToken(V2); pelBinder.transact(14, d, r, 0); r.readException(); r.readInt();
                pelotonData(r, true); errors = 0;
            } catch (Exception e) { errors++; pelDiag = "V2 poll failed: " + e; Log.w(TAG, "Peloton V2 poll failed: " + e); }
            finally { d.recycle(); r.recycle(); }
            try { Thread.sleep(100); } catch (InterruptedException e) { break; }
        }
    }

    // ------------------------------------------------------------------ logcat source
    private static final Pattern CAD = Pattern.compile("(?i)\\b(cadence|rpm)\\b[\"'\\s:=]*(-?\\d+(?:\\.\\d+)?)");
    private static final Pattern RES = Pattern.compile("(?i)\\bresistance\\b[\"'\\s:=]*(-?\\d+(?:\\.\\d+)?)");
    private static final Pattern POW = Pattern.compile("(?i)\\b(power|output|watts)\\b[\"'\\s:=]*(-?\\d+(?:\\.\\d+)?)");

    private void startLogcat() {
        logThread = new Thread(() -> {
            try {
                logProc = Runtime.getRuntime().exec(new String[]{"logcat", "-v", "brief", "-T", "1"});
                BufferedReader r = new BufferedReader(new InputStreamReader(logProc.getInputStream()));
                String line;
                while (running && (line = r.readLine()) != null) {
                    if (line.contains(TAG) || line.contains("chromium") || line.contains("PowerHal") || line.contains("mtkpower")) continue;
                    Matcher c = CAD.matcher(line), rs = RES.matcher(line);
                    boolean hasC = c.find(), hasR = rs.find();
                    if (!hasC && !hasR) continue;
                    synchronized (logSamples) { logSamples.addLast(line); while (logSamples.size() > 30) logSamples.removeFirst(); }
                    if (pelotonFresh()) continue;
                    if (hasC) cadence = Double.parseDouble(c.group(2));
                    if (hasR) resistance = Double.parseDouble(rs.group(1));
                    Matcher p = POW.matcher(line); if (p.find()) power = Double.parseDouble(p.group(2));
                    if (!pelotonFresh() && (!"BLE".equals(source) || System.currentTimeMillis() - lastData > 3000)) { data("LOG"); status = "Reading the bike's sensor log"; }
                }
            } catch (Exception e) { Log.w(TAG, "logcat source unavailable: " + e); }
        }, "logcat-reader");
        logThread.setDaemon(true); logThread.start();
    }
    private void stopLogcat() { if (logProc != null) logProc.destroy(); logProc = null; }

    // ------------------------------------------------------------------ BLE source
    void restartBle() { main.post(() -> { stopBle(); if (running) startBle(); }); }

    private void startBle() {
        adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) { status = "No Bluetooth on this device"; return; }
        if (!adapter.isEnabled()) {
            status = "Turning Bluetooth on…";
            try { adapter.enable(); } catch (SecurityException e) { status = "Bluetooth is off"; return; }
            main.postDelayed(this::startBle, 2500); return;
        }
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { main.postDelayed(this::startBle, 2000); return; }
        List<ScanFilter> filters = new ArrayList<>();
        for (UUID u : new UUID[]{FTMS, CPS, CSCS}) filters.add(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(u)).build());
        try {
            scanner.startScan(filters, new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scanCb);
            scanning = true; status = "Scanning for Bluetooth bike sensors…";
        } catch (SecurityException e) { status = "Needs location permission for Bluetooth"; }
    }

    private void stopBle() {
        try { if (scanning && scanner != null) scanner.stopScan(scanCb); } catch (Exception ignored) {}
        scanning = false;
        if (gatt != null) { try { gatt.disconnect(); gatt.close(); } catch (Exception ignored) {} gatt = null; }
    }

    private final ScanCallback scanCb = new ScanCallback() {
        @Override public void onScanResult(int type, ScanResult r) {
            if (gatt != null) return;
            BluetoothDevice d = r.getDevice();
            String name = d.getName() != null ? d.getName() : d.getAddress();
            status = "Connecting to " + name + "…";
            try { scanner.stopScan(this); } catch (Exception ignored) {}
            scanning = false;
            gatt = d.connectGatt(ctx, false, gattCb, BluetoothDevice.TRANSPORT_LE);
        }
        @Override public void onScanFailed(int code) { status = "Bluetooth scan failed (" + code + ")"; main.postDelayed(BikeBridge.this::restartBle, 5000); }
    };

    private final BluetoothGattCallback gattCb = new BluetoothGattCallback() {
        @Override public void onConnectionStateChange(BluetoothGatt g, int st, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED) { status = "Connected · reading sensors"; g.discoverServices(); }
            else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                status = "Sensor disconnected · rescanning"; g.close(); if (gatt == g) gatt = null;
                if (running) main.postDelayed(BikeBridge.this::restartBle, 2000);
            }
        }
        @Override public void onServicesDiscovered(BluetoothGatt g, int st) {
            subQueue.clear();
            for (UUID[] p : new UUID[][]{{FTMS, IBD}, {CPS, CPM}, {CSCS, CSCM}, {HRS, HRM}}) {
                BluetoothGattService s = g.getService(p[0]); if (s == null) continue;
                BluetoothGattCharacteristic c = s.getCharacteristic(p[1]); if (c != null) subQueue.add(c);
            }
            String name = g.getDevice().getName() != null ? g.getDevice().getName() : "sensor";
            status = "Live · " + name;
            nextSub(g);
        }
        @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int st) { nextSub(g); }
        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            byte[] v = c.getValue(); if (v == null || pelotonFresh()) return;
            try {
                UUID u = c.getUuid();
                if (u.equals(IBD)) parseIndoorBike(v);
                else if (u.equals(CPM)) parseCyclingPower(v);
                else if (u.equals(CSCM)) parseCsc(v);
                else if (u.equals(HRM)) hr = (v[0] & 1) != 0 ? u16(v, 1) : u8(v, 1);
            } catch (IndexOutOfBoundsException e) { Log.w(TAG, "short BLE packet " + c.getUuid()); }
        }
    };

    private void nextSub(BluetoothGatt g) {
        BluetoothGattCharacteristic c = subQueue.poll(); if (c == null) return;
        g.setCharacteristicNotification(c, true);
        BluetoothGattDescriptor d = c.getDescriptor(CCCD);
        if (d == null) { nextSub(g); return; }
        d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
        if (!g.writeDescriptor(d)) main.postDelayed(() -> nextSub(g), 200);
    }

    private static int u8(byte[] v, int o) { return v[o] & 0xff; }
    private static int u16(byte[] v, int o) { return (v[o] & 0xff) | ((v[o + 1] & 0xff) << 8); }
    private static int s16(byte[] v, int o) { return (short) u16(v, o); }

    /** FTMS Indoor Bike Data (0x2AD2). */
    private void parseIndoorBike(byte[] v) {
        int f = u16(v, 0), o = 2;
        if ((f & 0x1) == 0) o += 2;                 // instantaneous speed
        if ((f & 0x2) != 0) o += 2;                 // average speed
        if ((f & 0x4) != 0) { cadence = u16(v, o) / 2.0; o += 2; lastCrankWall = System.currentTimeMillis(); }
        if ((f & 0x8) != 0) o += 2;                 // average cadence
        if ((f & 0x10) != 0) o += 3;                // total distance
        if ((f & 0x20) != 0) { resistance = s16(v, o); o += 2; }
        if ((f & 0x40) != 0) { power = s16(v, o); o += 2; }
        if ((f & 0x80) != 0) o += 2;                // average power
        if ((f & 0x100) != 0) o += 5;               // energy
        if ((f & 0x200) != 0) { hr = u8(v, o); o += 1; }
        data("BLE");
    }

    /** Cycling Power Measurement (0x2A63). */
    private void parseCyclingPower(byte[] v) {
        int f = u16(v, 0); power = s16(v, 2); int o = 4;
        if ((f & 0x1) != 0) o += 1;                 // pedal power balance
        if ((f & 0x4) != 0) o += 2;                 // accumulated torque
        if ((f & 0x10) != 0) o += 6;                // wheel revolutions
        if ((f & 0x20) != 0) crank(u16(v, o), u16(v, o + 2));
        data("BLE");
    }

    /** Cycling Speed and Cadence Measurement (0x2A5B). */
    private void parseCsc(byte[] v) {
        int f = u8(v, 0), o = 1;
        if ((f & 0x1) != 0) o += 6;
        if ((f & 0x2) != 0) crank(u16(v, o), u16(v, o + 2));
        data("BLE");
    }

    private void crank(int revs, int t1024) {
        if (lastRevs >= 0) {
            int dr = (revs - lastRevs) & 0xffff, dt = (t1024 - lastRevTime) & 0xffff;
            if (dr > 0 && dt > 0) { cadence = dr * 60.0 * 1024.0 / dt; lastCrankWall = System.currentTimeMillis(); }
            else if (System.currentTimeMillis() - lastCrankWall > 2500) cadence = 0;
        }
        lastRevs = revs; lastRevTime = t1024;
    }
}

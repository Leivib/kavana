// Kavana pen connection for the ANDROID APP (Capacitor), using the native "KavanaBle" plugin.
//
// Android's WebView has no Web Bluetooth (navigator.bluetooth), so inside the app the web
// code uses this file instead. It has the same shape as the Web Bluetooth client:
//
//   const pen = await openPen();          // shows a native "Pick your pen" list
//   const stop = pen.onLine(line => ...); // every newline-terminated line from the pen (no "\n")
//   await pen.write("\x10KV.hello(" + Date.now() + ")\n");
//   await pen.close();
//
// Pick at runtime:
//   const ble = window.Capacitor?.isNativePlatform?.()
//     ? await import("./gen/ble-capacitor.js") // copied into web/gen/ by android/scripts/copy-bridge.mjs
//     : await import("./ble-web.js");
//
// No imports: it talks to the native bridge that Capacitor injects as window.Capacitor,
// so it works without a bundler and without @capacitor/core.

const PLUGIN = "KavanaBle";

function cap() {
  const C = typeof window !== "undefined" ? window.Capacitor : undefined;
  if (!C || typeof C.nativePromise !== "function") {
    throw new Error("Not running inside the Kavana Android app");
  }
  return C;
}

function call(method, options) {
  return cap().nativePromise(PLUGIN, method, options || {});
}

/** True inside the Android app. */
export function isNative() {
  try {
    return !!window.Capacitor?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/** Low-level access to every native method (see android/README.md). */
export const KavanaBle = {
  requestPermissions: () => call("requestPermissions"),
  checkPermissions: () => call("checkPermissions"),
  scanAndPick: (opts) => call("scanAndPick", opts), // -> {address, name}
  connect: (address) => call("connect", { address }), // -> {mtu}
  write: (data) => call("write", { data }),
  disconnect: () => call("disconnect"),
  enableAutoSync: ({ address, apiBase, apiKey }) => call("enableAutoSync", { address, apiBase, apiKey }),
  disableAutoSync: () => call("disableAutoSync"),
  lastAutoSync: () => call("lastAutoSync"),
  syncNow: () => call("syncNow"),
  /** eventName: "line" ({text}) or "state" ({state}). Returns {remove()}. */
  addListener: (eventName, cb) => cap().addListener(PLUGIN, eventName, cb),
};

/**
 * Connects to the pen and returns { write(str), onLine(cb), onState(cb), close(), address, name }.
 * opts.address: connect to this pen without showing the picker.
 * Throws an Error with a plain-English message if permission is refused, no pen is found,
 * the user cancels, or the connection fails.
 */
export async function openPen(opts = {}) {
  const perms = await KavanaBle.requestPermissions();
  if (!perms || !perms.bluetooth) {
    throw new Error("Kavana needs the Nearby devices (Bluetooth) permission to talk to the pen.");
  }

  let address = opts.address;
  let name = opts.name || null;
  if (!address) {
    const picked = await KavanaBle.scanAndPick({});
    address = picked.address;
    name = picked.name;
  }

  const lineCbs = new Set();
  const stateCbs = new Set();
  // Listen before connecting so no early line is missed.
  const lineSub = await KavanaBle.addListener("line", (ev) => {
    const text = ev && typeof ev.text === "string" ? ev.text : "";
    for (const cb of lineCbs) {
      try {
        cb(text);
      } catch (e) {
        console.error("onLine callback failed", e);
      }
    }
  });
  const stateSub = await KavanaBle.addListener("state", (ev) => {
    const state = ev && ev.state;
    for (const cb of stateCbs) {
      try {
        cb(state);
      } catch (e) {
        console.error("onState callback failed", e);
      }
    }
  });

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      await KavanaBle.disconnect();
    } finally {
      lineCbs.clear();
      stateCbs.clear();
      try { await lineSub.remove(); } catch {}
      try { await stateSub.remove(); } catch {}
    }
  }

  try {
    await KavanaBle.connect(address);
  } catch (e) {
    await close();
    throw new Error((e && e.message) || "Could not connect to the pen");
  }

  return {
    address,
    name,
    /** Sends a string; resolves after the pen's Bluetooth chip has accepted every packet. */
    write(str) {
      if (closed) return Promise.reject(new Error("Pen connection is closed"));
      return KavanaBle.write(String(str));
    },
    /** cb(lineText) for every line from the pen. Returns a function that stops listening. */
    onLine(cb) {
      lineCbs.add(cb);
      return () => lineCbs.delete(cb);
    },
    /** cb("connecting" | "connected" | "ready" | "disconnected"). Returns a function that stops listening. */
    onState(cb) {
      stateCbs.add(cb);
      return () => stateCbs.delete(cb);
    },
    close,
  };
}

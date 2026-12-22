import { store, refresh, saveSettings } from '../store.js';
import { getConfig, setConfig, backupConfigured, api } from '../api.js';
import { exportToFile, importFromFile, backupToServer, restoreFromServer, serverStatus } from '../backup.js';
import { counts as localCounts } from '../local/backend.js';
import { bleSupported, isNativeApp, pen as penConn } from '../ble.js';
import { penInfo, setupPen, penCfg, queueCfg, applyPendingCfg, pendingCfg } from '../pen.js';
import { runSync } from '../actions.js';
import * as core from '../core.js';
import * as db from '../db.js';
import { FIRMWARE_VERSION } from '../gen/firmware.js';
import { esc, ok, TEFILLOS, TNAME, backBar, ago, toast, confirmSheet } from '../ui.js';

export const keepOnChange = true;

function pen() {
  if (store.demo) return store.demoPen;
  const local = penInfo();
  const srv = store.state.pen?.hello || {};
  // The phone's own record wins; the server's copy fills gaps (e.g. a new phone).
  return { bat: srv.bat, free: srv.free, cap: srv.cap, fw: srv.fw, cfg: srv.cfg, ...local };
}

function storageText(p) {
  if (ok(p.cap)) {
    const h = p.cap / 60;
    return h >= 2 ? `About ${Math.round(h)} hours of davening` : `About ${Math.round(p.cap)} minutes of davening`;
  }
  if (ok(p.free)) return `${Math.round(p.free / 1024)} KB free`;
  return 'Sync to see';
}

export function render(params, q = {}) {
  const cfg = getConfig();
  const p = pen();
  const logging = p.cfg ? p.cfg.sum === 1 : false;
  // the server stores "Shacharis"; screens use lowercase keys
  const lcKeys = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const sp = lcKeys(store.state.settings?.startPoints);
  const demo = store.demo;
  const pend = demo ? null : pendingCfg();
  const noGyro = pend && 'gyro' in pend ? pend.gyro === 0 : p.cfg ? p.cfg.gyro === 0 : false;
  const ble = bleSupported();

  const html = `<div class="screen">
${backBar('Settings', '', undefined, '#/today')}
<div class="scroll"><div class="m16">

<div class="card pad" style="margin-top:14px">
<div class="cap">Your data</div>
${demo ? '<p class="hint" style="color:var(--orange)">Showing the sample week. Your real data is safe; turn off "Show sample week" below to see it.</p>' : ''}
<p class="hint" style="margin-top:6px">Everything is saved on this phone. No account, no key. Make a backup now and then, so clearing the phone or Chrome doesn't lose it.</p>
<p class="hint" id="dataCounts"></p>
<p class="hint">${localStorage.getItem('kv_persist') === '1' ? 'Protected: the phone will not clear it to make room.' : localStorage.getItem('kv_persist') === '0' ? 'Not protected yet: the phone could clear it if space runs very low. Installing Kavana to the home screen usually fixes this.' : ''}</p>
<button class="btn primary block" id="exportBk" style="margin-top:10px" ${demo ? 'disabled' : ''}>Export backup</button>
<label class="btn block" style="margin-top:10px;${demo ? 'opacity:.45' : ''}">Import backup<input type="file" id="importBk" accept=".json,application/json" hidden ${demo ? 'disabled' : ''}></label>
<p class="hint" id="bkMsg">${localStorage.getItem('kv_last_export') ? 'Last backup: ' + esc(ago(Number(localStorage.getItem('kv_last_export')))) + '.' : 'No backup made yet.'}</p>
</div>

<div class="card pad" style="margin-top:12px">
<div class="listrow" style="padding-top:0"><div style="flex:1"><div style="font-weight:700">Back up to my server</div><div class="rowsub">Optional. Only if you run your own Kavana server.</div></div>
<button class="toggle-hit" id="srvOn" role="switch" aria-checked="${localStorage.getItem('kv_backup') === '1'}" aria-label="Back up to my server" ${demo ? 'disabled' : ''}><span class="toggle" aria-checked="${localStorage.getItem('kv_backup') === '1'}"></span></button></div>
<div id="srvBox" ${localStorage.getItem('kv_backup') === '1' ? '' : 'hidden'}>
<label class="field"><span class="cap">Server address</span><input class="input" id="api" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://kavana-server.yourname.workers.dev" value="${esc(cfg.base)}"></label>
<label class="field"><span class="cap">Your key</span><input class="input" id="key" type="password" autocomplete="off" placeholder="Your server's key" value="${esc(cfg.key)}"></label>
<button class="btn primary block" id="saveApi" style="margin-top:12px">Save and back up now</button>
<button class="btn block" id="restoreSrv" style="margin-top:10px">Restore from my server</button>
<p class="hint" id="apiStatus">${(() => { const st = serverStatus(); return st.error ? esc(st.error) : st.last ? 'Last backed up ' + esc(ago(st.last)) + '.' : 'Not backed up yet.'; })()}</p>
</div>
</div>

<div class="card pad" style="margin-top:12px">
<div class="cap">Pen</div>
${ble ? '' : '<p class="hint" style="color:var(--orange)">This browser has no Bluetooth. Open Kavana in Chrome on your Android phone to set up and sync the pen.</p>'}
<div class="listrow"><span style="flex:1;font-weight:700">Battery</span><span class="muted" style="font-weight:700" id="pBat">${ok(p.bat) ? p.bat + '%' : 'Sync to see'}</span></div>
<div class="listrow"><span style="flex:1;font-weight:700">Room left on the pen</span><span class="muted" style="font-weight:700" id="pRoom">${esc(storageText(p))}</span></div>
<div class="listrow"><span style="flex:1;font-weight:700">Last sync</span><span class="muted" style="font-weight:700" id="pSync">${ok(p.lastSync) ? esc(ago(p.lastSync)) : 'Never'}</span></div>
<div class="listrow"><span style="flex:1;font-weight:700">Pen software</span><span class="muted" style="font-weight:700;text-align:right" id="pFw">${p.fw ? esc(p.fw) + (p.fw !== FIRMWARE_VERSION ? ' · update: tap Set up pen' : '') : 'Set up pen to see'}</span></div>
<div class="listrow" id="queueRow" hidden><span style="flex:1;font-weight:700">Waiting to upload</span><span class="muted" style="font-weight:700" id="queueN"></span></div>
<button class="btn primary block" id="sync" style="margin-top:8px" ${ble || demo ? '' : 'disabled'}>Sync now</button>
<button class="btn block" id="setup" style="margin-top:10px" ${ble ? '' : 'disabled'}>Set up pen</button>
<div id="setupBox" hidden><div class="progress"><div id="bar"></div></div><p class="hint" id="setupMsg"></p></div>
<a class="btn block" href="#/calibrate" style="margin-top:10px">Calibrate pen</a>
${isNativeApp() ? `<div class="listrow" style="margin-top:6px"><div style="flex:1"><div style="font-weight:700">Sync automatically when I get home</div><div class="rowsub" id="autoMsg">When the pen is near the phone, it syncs by itself.</div></div>
<button class="toggle-hit" id="auto" role="switch" aria-checked="${localStorage.getItem('kv_auto') === '1'}" aria-label="Sync automatically when I get home"><span class="toggle" aria-checked="${localStorage.getItem('kv_auto') === '1'}"></span></button></div>` : ''}
<div class="listrow" style="margin-top:6px"><div style="flex:1"><div style="font-weight:700">Data-logging mode</div><div class="rowsub">Saves a summary every second, for tuning. Uses more room on the pen.</div></div>
<button class="toggle-hit" id="log" role="switch" aria-checked="${logging}" aria-label="Data-logging mode" ${ble || demo ? '' : 'disabled'}><span class="toggle" aria-checked="${logging}"></span></button></div>
<div class="listrow"><div style="flex:1"><div style="font-weight:700">Save battery: no gyro</div><div class="rowsub">Uses less battery while recording, but line counting gets less reliable.${pend && 'gyro' in pend ? ' Will be sent next time the pen connects.' : ''}</div></div>
<button class="toggle-hit" id="gyro" role="switch" aria-checked="${noGyro}" aria-label="Save battery: no gyro"><span class="toggle" aria-checked="${noGyro}"></span></button></div>
</div>

<div class="card pad" style="margin-top:12px">
<div class="cap">Experiments</div>
<p class="hint">Try an audio or camera version of Kavana. Separate from the pen; it can't change your recordings.</p>
<a class="btn block" href="#/experiments" style="margin-top:10px">Open experiments</a>
</div>

<div class="card pad" style="margin-top:12px">
<div class="cap">Look</div>
<div class="seg" style="margin-top:10px" role="group" aria-label="Look">
${['dark', 'light'].map((t) => `<button data-theme-pick="${t}" aria-pressed="${(localStorage.getItem('kv_theme') === 'light' ? 'light' : 'dark') === t}">${t === 'dark' ? 'Dark' : 'Light'}</button>`).join('')}
</div>
<div class="listrow" style="margin-top:14px;border:0;padding:0"><div style="flex:1"><div class="lbl">Show sample week</div><div class="hint" style="margin:2px 0 0">Fills the app with made-up davening to see the design. Your real data comes back when you turn it off.</div></div>
<button class="toggle-hit" id="sample" role="switch" aria-checked="${localStorage.getItem('kv_sample') === '1'}" aria-label="Show sample week"><span class="toggle" aria-checked="${localStorage.getItem('kv_sample') === '1'}"></span></button></div>
</div>

<div class="card pad" style="margin-top:12px">
<div class="cap">Where you start</div>
<p class="hint">The app uses this to guess where you were when you marked a word.</p>
${TEFILLOS.map((t) => {
    const opts = core.startPointOptions(t);
    const cur = sp[t] || core.defaultStartPoint(t);
    return `<label class="field"><span class="cap">${TNAME[t]}</span><select class="select" data-sp="${t}">${opts.map((o) => `<option value="${esc(o.key)}" ${o.key === cur ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label>`;
  }).join('')}
</div>

<div class="card pad" style="margin-top:12px">
<div class="cap">Bring in your old history</div>
<p class="hint">Pick the CSV file you exported from the old Kavana app.</p>
<label class="btn block" style="margin-top:10px;${demo ? 'opacity:.45' : ''}">Choose CSV file<input type="file" id="csv" accept=".csv,text/csv" hidden ${demo ? 'disabled' : ''}></label>
<p class="hint" id="csvMsg"></p>
</div>

<div class="card pad" style="margin-top:12px">
<label class="field" style="margin-top:0"><span class="cap">Your name (for the circle on Today)</span><input class="input" id="name" autocomplete="given-name" value="${esc(localStorage.getItem('kv_name') || '')}"></label>
</div>
</div></div></div>`;

  return {
    html,
    mount(root) {
      const $ = (id) => root.querySelector('#' + id);
      if (!demo) db.listRaw({ pendingOnly: true }).then((l) => { if (l.length) { $('queueRow').hidden = false; $('queueN').textContent = String(l.length); } }).catch(() => {});

      const showCounts = () => { if (!demo) localCounts().then((c) => { $('dataCounts').textContent = `On this phone: ${c.sessions} ${c.sessions === 1 ? 'davening' : 'davenings'}, ${c.words} ${c.words === 1 ? 'word' : 'words'}.`; }).catch(() => {}); };
      showCounts();

      $('exportBk').addEventListener('click', async () => {
        $('bkMsg').textContent = 'Making the backup…';
        try {
          const r = await exportToFile();
          if (r) { localStorage.setItem('kv_last_export', String(Date.now())); $('bkMsg').textContent = `Backup made: ${r.name}. Keep it somewhere safe (Google Drive, or email it to yourself).`; }
          else $('bkMsg').textContent = 'Backup cancelled.';
        } catch (e) { $('bkMsg').textContent = e.message; }
      });

      $('importBk').addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        const yes = await confirmSheet('Replace what is on this phone?', `Everything Kavana has on this phone will be replaced with the backup "${f.name}". Export a backup first if you want to keep what is here now.`, 'Replace');
        if (!yes) return;
        $('bkMsg').textContent = 'Bringing the backup in…';
        try {
          const c = await importFromFile(f);
          $('bkMsg').textContent = 'Backup brought in' + (c ? `: ${c.sessions} davenings, ${c.words} words` + (c.readded ? ` (plus ${c.readded} newer recordings from this phone)` : '') + '.' : '.') + ' The previous data is kept as one undo copy.';
          await refresh(); showCounts();
        } catch (err) { $('bkMsg').textContent = err.message; }
      });

      $('srvOn').addEventListener('click', (e) => {
        const b = e.currentTarget;
        const on = b.getAttribute('aria-checked') !== 'true';
        if (on) localStorage.setItem('kv_backup', '1'); else localStorage.removeItem('kv_backup');
        b.setAttribute('aria-checked', String(on));
        b.firstElementChild.setAttribute('aria-checked', String(on));
        $('srvBox').hidden = !on;
      });

      $('saveApi').addEventListener('click', async () => {
        setConfig($('api').value, $('key').value);
        if (!backupConfigured()) { $('apiStatus').textContent = 'Add both the server address and the key.'; return; }
        $('apiStatus').textContent = 'Backing up…';
        try {
          await backupToServer();
          $('apiStatus').textContent = 'Backed up just now. From now on it backs up by itself after each change.';
        } catch (e) {
          if (e.status === 409) {
            // the server holds more davenings than this phone: most likely a new or cleared phone
            $('apiStatus').textContent = e.message;
            const restoreIt = await confirmSheet('Restore from your server?', e.message + ' Bring them onto this phone now?', 'Restore');
            if (restoreIt) $('restoreSrv').click();
          } else $('apiStatus').textContent = e.message;
        }
      });

      $('restoreSrv').addEventListener('click', async () => {
        setConfig($('api').value, $('key').value);
        const yes = await confirmSheet('Restore from your server?', 'Everything Kavana has on this phone will be replaced with the copy on your server.', 'Restore');
        if (!yes) return;
        $('apiStatus').textContent = 'Restoring…';
        try {
          const c = await restoreFromServer();
          $('apiStatus').textContent = 'Restored' + (c ? `: ${c.sessions} davenings, ${c.words} words.` : '.');
          await refresh(); showCounts();
        } catch (e) { $('apiStatus').textContent = e.message; }
      });

      // this screen stays put during a sync or setup, so refresh the pen rows when they finish
      const showPen = () => {
        if (!root.isConnected || !$('pBat')) return; // the screen was left (e.g. to the sync summary)
        const q = pen();
        $('pBat').textContent = ok(q.bat) ? q.bat + '%' : 'Sync to see';
        $('pRoom').textContent = storageText(q);
        $('pSync').textContent = ok(q.lastSync) ? ago(q.lastSync) : 'Never';
        $('pFw').textContent = q.fw ? q.fw + (q.fw !== FIRMWARE_VERSION ? ' · update: tap Set up pen' : '') : 'Set up pen to see';
      };
      $('sync').addEventListener('click', async () => { await runSync(); showPen(); });

      // from the welcome card: go straight to setting up the pen
      if (q.setup && !demo) setTimeout(() => { history.replaceState(null, '', '#/settings'); $('setup').scrollIntoView({ block: 'center' }); $('setup').click(); }, 150);

      root.querySelector('#sample')?.addEventListener('click', () => {
        if (localStorage.getItem('kv_sample') === '1') localStorage.removeItem('kv_sample'); else localStorage.setItem('kv_sample', '1');
        location.replace(location.pathname + '#/today'); location.reload();
      });
      root.querySelectorAll('[data-theme-pick]').forEach((b) => b.addEventListener('click', () => {
        window.kvSetTheme?.(b.dataset.themePick);
        root.querySelectorAll('[data-theme-pick]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      }));

      if (isNativeApp()) {
        import('../gen/ble-capacitor.js').then(async ({ KavanaBle }) => {
          const msg = $('autoMsg');
          const showLast = async () => {
            try {
              const r = await KavanaBle.lastAutoSync();
              const at = r?.lastMs ?? r?.ms ?? r?.atMs ?? r?.time;
              const waiting = r?.waiting ?? r?.pending ?? r?.queued;
              if (ok(at) || ok(waiting)) msg.textContent = `Last automatic sync: ${ok(at) ? ago(at) : 'none so far'}${ok(waiting) ? `, ${waiting} waiting to upload` : ''}`;
            } catch { /* keep the help text */ }
          };
          showLast();
          $('auto').addEventListener('click', async (e) => {
            if (demo) { toast('Sample week is on: nothing is turned on.'); return; }
            const b = e.currentTarget;
            const on = b.getAttribute('aria-checked') !== 'true';
            b.disabled = true;
            try {
              if (on) {
                const address = penConn.address;
                if (!address) throw new Error('Sync the pen once first (Sync now), so the app knows which pen is yours.');
                const { base, key } = getConfig();
                if (!base || !key) throw new Error('Automatic sync sends recordings to your own server, so it needs "Back up to my server" turned on with an address and key. Without that, use Sync now.');
                const perms = await KavanaBle.requestPermissions();
                if (perms && perms.bluetooth === false) throw new Error('Kavana needs the Nearby devices permission for this.');
                await KavanaBle.enableAutoSync({ address, apiBase: base + '/api', apiKey: key });
                localStorage.setItem('kv_auto', '1');
                toast('The pen will sync by itself when you get home.');
              } else {
                await KavanaBle.disableAutoSync();
                localStorage.removeItem('kv_auto');
                toast('Automatic sync is off.');
              }
              b.setAttribute('aria-checked', String(on));
              b.firstElementChild.setAttribute('aria-checked', String(on));
              showLast();
            } catch (err) {
              toast(err.message || String(err), 6000);
            } finally {
              b.disabled = false;
            }
          });
        }).catch((e) => console.warn('native bridge', e));
      }

      $('setup').addEventListener('click', async () => {
        if (demo) { toast('Sample week is on: the pen is not touched. Turn it off in Settings first.'); return; }
        const yes = await confirmSheet('Set up the pen?', 'This puts the Kavana software on the pen. Recordings and your calibration stay on the pen, but sync first to be safe.', 'Set up');
        if (!yes) return;
        const btn = $('setup');
        btn.disabled = true;
        $('setupBox').hidden = false;
        try {
          // the copy keeps going even if he leaves this screen: only write to it while it is shown
          const say = (msg) => { const el = $('setupMsg'); if (el && root.isConnected) el.textContent = msg; };
          const r = await setupPen((msg, frac) => { say(msg); const bar = $('bar'); if (bar && root.isConnected && Number.isFinite(frac)) bar.style.width = `${Math.round(frac * 100)}%`; });
          showPen();
          toast(r.answered ? `Pen is set up (version ${r.version}).` : 'Copied to the pen. Press its button, then Sync.');
        } catch (e) {
          const el = $('setupMsg'); if (el && root.isConnected) el.textContent = e.message;
          toast(e.message, 8000);
        } finally {
          btn.disabled = false;
        }
      });

      $('log').addEventListener('click', async (e) => {
        const b = e.currentTarget;
        const on = b.getAttribute('aria-checked') !== 'true';
        b.disabled = true;
        try {
          if (demo) store.demoPen.cfg = { ...store.demoPen.cfg, sum: on ? 1 : 5 };
          else await penCfg({ sum: on ? 1 : 5 });
          b.setAttribute('aria-checked', String(on));
          b.firstElementChild.setAttribute('aria-checked', String(on));
          toast(on ? 'Data-logging is on.' : 'Data-logging is off.');
        } catch (err) {
          toast(err.message, 6000);
        } finally {
          b.disabled = false;
        }
      });

      $('gyro').addEventListener('click', async (e) => {
        const b = e.currentTarget;
        const on = b.getAttribute('aria-checked') !== 'true';
        b.setAttribute('aria-checked', String(on));
        b.firstElementChild.setAttribute('aria-checked', String(on));
        if (demo) { store.demoPen.cfg = { ...store.demoPen.cfg, gyro: on ? 0 : 1 }; toast('Sample week is on: nothing sent.'); return; }
        queueCfg({ gyro: on ? 0 : 1 });
        try {
          toast((await applyPendingCfg()) ? 'Sent to the pen.' : 'Will be sent to the pen the next time it connects (Sync now).');
        } catch (err) {
          toast('Will be sent to the pen the next time it connects.');
        }
      });

      root.querySelectorAll('[data-sp]').forEach((sel) => sel.addEventListener('change', async () => {
        const next = lcKeys(store.state.settings?.startPoints);
        for (const t of TEFILLOS) next[t] = next[t] || core.defaultStartPoint(t);
        next[sel.dataset.sp] = sel.value;
        try { await saveSettings({ startPoints: next }); toast('Saved.'); } catch (e) { toast(e.message, 5000); }
      }));

      $('csv').addEventListener('change', async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        $('csvMsg').textContent = 'Uploading…';
        try {
          const res = await api.importCsv(await f.text());
          const n = res.imported ?? res.added ?? res.sessions?.length;
          $('csvMsg').textContent = ok(n) ? `Brought in ${n} davenings.` : 'Done.';
          refresh();
        } catch (err) {
          $('csvMsg').textContent = err.message;
        }
        e.target.value = '';
      });

      $('name').addEventListener('change', (e) => {
        const v = e.target.value.trim();
        if (v) localStorage.setItem('kv_name', v); else localStorage.removeItem('kv_name');
      });
    },
  };
}

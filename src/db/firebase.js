// CLOUD backend: Google Firestore, shared by every device.
//
// Built to stay inside the free Spark plan (50k reads / 20k writes per day):
//  • Every device keeps a full offline copy (persistent cache). On start it reads that copy for free,
//    then only downloads documents changed since the newest one it already has.
//  • The item master (≈15,000 items) is stored as a few large "chunk" documents, so a full import
//    costs ~4 writes and a new phone downloads it with ~4 reads.
//  • Writes made offline are queued by Firestore and sent automatically when Wi-Fi returns.
//
// Collections:
//   records/{id}          handoff slips, transfers, shipments (voided, or deleted = wiped to an empty `deleted: true` marker)
//   items/{code}          item edits made in the app (override the imported master)
//   itemChunks/{v}_{i}    imported item master, JSON text split into chunks
//   meta/settings         shared settings (warehouses, number seeds, defaults)
//   meta/itemMaster       which item master version is current

import { REQUIRE_LOGIN } from '../config.js';

let fs, db, hooks, authApi, authInst;
let pending = 0;

export const mode = 'cloud';

export async function start(cfg, h, emulatorPort = 0) {
  hooks = h;
  const { initializeApp } = await import('../../vendor/firebase-app.js');
  fs = await import('../../vendor/firebase-firestore.js');
  const app = initializeApp(cfg);
  db = fs.initializeFirestore(app, {
    // Unlimited: by default the cache drops old documents above 40 MB, and this app only downloads changes
    // newer than what it has, so a dropped old receipt would silently vanish from stock (review #10).
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager(), cacheSizeBytes: fs.CACHE_SIZE_UNLIMITED }),
    ignoreUndefinedProperties: true,
  });
  // Developer test database only (see EMULATOR in store.js): never used on the live site.
  if (emulatorPort && String(cfg.projectId).startsWith('demo-')) {
    fs.connectFirestoreEmulator(db, '127.0.0.1', emulatorPort);
    window.__emu = { fs, db, offline: () => fs.disableNetwork(db), online: () => fs.enableNetwork(db) };
  }

  if (REQUIRE_LOGIN) {
    authApi = await import('../../vendor/firebase-auth.js');
    authInst = authApi.getAuth(app);
    await new Promise((resolve) => {
      let started = false;
      authApi.onAuthStateChanged(authInst, (user) => {
        h.onUser(user ? { email: user.email, uid: user.uid } : null);
        h.onNeedLogin(!user);
        if (user && !started) { started = true; resolve(); }
      });
    });
  }
  window.addEventListener('online', () => h.onStatus({ online: true }));
  window.addEventListener('offline', () => h.onStatus({ online: false }));
  h.onStatus({ online: navigator.onLine });
  await listen();
  watchQueue();
}

// Writes still waiting to reach the server, including those queued before the app was closed and reopened
// (the `pending` counter only knows this session's). "Synced" is shown only when this is empty (review #9).
let watching = false;
function watchQueue() {
  if (watching) return;
  watching = true;
  hooks.onStatus({ queued: true });
  fs.waitForPendingWrites(db).then(() => { watching = false; hooks.onStatus({ queued: false }); }, () => { watching = false; });
}

function onErr(err) {
  console.error(err);
  const denied = err && (err.code === 'permission-denied' || /permission/i.test(err.message || ''));
  hooks.onStatus({ error: denied ? 'permission' : (err.message || String(err)) });
}

const tsMillis = (ts) => (ts && typeof ts.toMillis === 'function' ? ts.toMillis() : (typeof ts === 'number' ? ts : 0));

function plain(data) {
  return { ...data, updatedAt: tsMillis(data.updatedAt) };
}

// Load what this device already has, then listen only for newer changes.
async function deltaListen(name, cb, trackStatus) {
  const col = fs.collection(db, name);
  let maxTs = null;
  try {
    const snap = await fs.getDocsFromCache(col);
    const list = [];
    snap.forEach((d) => {
      const data = d.data();
      list.push({ id: d.id, data: plain(data) });
      if (data.updatedAt && typeof data.updatedAt.toMillis === 'function' && (!maxTs || data.updatedAt.toMillis() > maxTs.toMillis())) maxTs = data.updatedAt;
    });
    if (list.length) cb(list);
  } catch { /* empty cache on first run */ }
  const q = maxTs ? fs.query(col, fs.where('updatedAt', '>', maxTs)) : fs.query(col);
  fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    const list = snap.docChanges().filter((c) => c.type !== 'removed').map((c) => ({ id: c.doc.id, data: plain(c.doc.data()) }));
    if (list.length) cb(list);
    if (trackStatus) hooks.onStatus({ synced: !snap.metadata.fromCache });
  }, onErr);
}

function assemble(meta, snap) {
  const parts = [];
  snap.forEach((d) => parts.push(d.data()));
  parts.sort((a, b) => a.i - b.i);
  const rows = parts.flatMap((p) => JSON.parse(p.data));
  return { version: meta.version, rows, count: meta.count, importedAt: meta.importedAt, source: meta.source };
}

async function listen() {
  const { doc, collection, query, where, onSnapshot, getDocFromCache, getDocsFromCache, getDocs } = fs;

  onSnapshot(doc(db, 'meta', 'settings'), (s) => hooks.onSettings(s.exists() ? s.data() : {}), onErr);

  let loadedVersion = null;
  try {
    const m = await getDocFromCache(doc(db, 'meta', 'itemMaster'));
    if (m.exists()) {
      const meta = m.data();
      const chunks = await getDocsFromCache(query(collection(db, 'itemChunks'), where('version', '==', meta.version)));
      if (chunks.size >= meta.chunks) { hooks.onItemsMaster(assemble(meta, chunks)); loadedVersion = meta.version; }
    }
  } catch { /* not cached yet */ }

  onSnapshot(doc(db, 'meta', 'itemMaster'), async (s) => {
    if (!s.exists()) return;
    const meta = s.data();
    if (meta.version === loadedVersion) return;
    try {
      const chunks = await getDocs(query(collection(db, 'itemChunks'), where('version', '==', meta.version)));
      if (chunks.size >= meta.chunks) { hooks.onItemsMaster(assemble(meta, chunks)); loadedVersion = meta.version; }
    } catch (e) { onErr(e); }
  }, onErr);

  await deltaListen('items', (list) => hooks.onItemOverrides(list.map((x) => x.data)));
  await deltaListen('records', (list) => hooks.onRecords(list), true);
}

// `what` = the record write, so a write the server refuses is kept on the phone and listed (review #8).
function track(promise, what = null) {
  pending += 1;
  hooks.onStatus({ pending });
  if (db) watchQueue();
  return promise.then(
    (v) => { pending -= 1; hooks.onStatus({ pending }); return v; }, // a failure stays shown (review #9)
    (e) => {
      pending -= 1; hooks.onStatus({ pending });
      if (what && hooks.onRefused) { console.error(e); hooks.onRefused({ ...what, error: e.code || e.message || String(e), at: Date.now() }); }
      else onErr(e);
      throw e;
    },
  );
}

// Do NOT await these in the UI: when offline the promise only resolves once the write reaches the server.
export function saveRecord(rec, { merge = false } = {}) {
  return track(fs.setDoc(fs.doc(db, 'records', rec.id), { ...rec, updatedAt: fs.serverTimestamp() }, { merge }), { id: rec.id, kind: 'save', data: rec });
}

// Change only some fields of a record, so a phone with an older copy never overwrites what another phone
// did (review #18): e.g. a reprint must not erase a receipt confirmed elsewhere. `inc` = counters inside
// `printed` to add 1 to; `push` = one history entry to add.
export function patchRecord(id, fields, { inc = [], push = null } = {}) {
  // updateDoc: each named field is replaced as a whole (no deep merge of old keys), "printed.x" adds 1 and
  // the history line is added to the list. (setDoc with mergeFields was tried first: on the emulator it
  // turned the +1 and the added line into plain values, losing counts and history, 8 Dec 2026.)
  const data = { ...fields, id, updatedAt: fs.serverTimestamp() };
  delete data.printed;
  data.rev = fs.increment(1); // counted by the server, so two phones never send the same or a lower number
  for (const k of inc) data['printed.' + k] = fs.increment(1);
  if (push) data.history = fs.arrayUnion(push);
  return track(fs.updateDoc(fs.doc(db, 'records', id), data), { id, kind: 'change', data: { ...fields, ...(inc.length ? { printedPlusOne: inc } : {}), ...(push ? { historyLine: push } : {}) } });
}

// Posting (see postWrite in store.js): the record and the counter of every warehouse it touches are written
// in ONE server transaction, only if this phone has already received the latest posting of those warehouses
// (`known`). Otherwise it throws { behind: { warehouse: latest } } and nothing is written. `key` makes a retry
// after a lost answer safe: if the record already carries this key, the earlier try went through.
// Needs a connection (transactions never run from the offline cache). Resolves with { post }.
export function post({ id, whs, known, key, create, replace, data, push }) {
  const { runTransaction, doc, serverTimestamp, increment, arrayUnion } = fs;
  pending += 1; hooks.onStatus({ pending });
  const fail = (what, extra) => Object.assign(new Error(what), extra);
  return runTransaction(db, async (tx) => {
    const rRef = doc(db, 'records', id);
    const hRefs = whs.map((w) => doc(db, 'heads', w));
    const heads = [];
    for (const h of hRefs) heads.push(await tx.get(h));
    const r = await tx.get(rRef);
    const cur = r.exists() ? r.data() : null;
    if (cur && cur.postKey === key) return { post: cur.post || {}, already: true };
    const seqs = heads.map((h) => (h.exists() ? h.data().seq || 0 : 0));
    const behind = {};
    whs.forEach((w, i) => { if (seqs[i] !== (known[w] || 0)) behind[w] = seqs[i]; });
    if (Object.keys(behind).length) throw fail('behind', { behind });
    if (create && cur) throw fail('exists', { exists: true });
    if (!create && (!cur || cur.deleted)) throw fail('gone', { gone: true });
    const postMap = { ...((cur && cur.post) || {}) };
    whs.forEach((w, i) => { postMap[w] = seqs[i] + 1; });
    if (create || replace) tx.set(rRef, { ...data, id, post: postMap, postKey: key, updatedAt: serverTimestamp() });
    else {
      const u = { ...data, id, post: postMap, postKey: key, updatedAt: serverTimestamp(), rev: increment(1) };
      delete u.printed; delete u.history;
      if (push) u.history = arrayUnion(push);
      tx.update(rRef, u);
    }
    whs.forEach((w, i) => tx.set(hRefs[i], { seq: seqs[i] + 1, last: id, at: serverTimestamp() }));
    return { post: postMap };
  }, { maxAttempts: 5 }).finally(() => { pending -= 1; hooks.onStatus({ pending }); });
}

const safeId = (code) => String(code).replace(/[/\s]+/g, '_');

export function saveItem(item) {
  return track(fs.setDoc(fs.doc(db, 'items', safeId(item.code)), { ...item, updatedAt: fs.serverTimestamp() }));
}

export function saveSettings(partial) {
  return track(fs.setDoc(fs.doc(db, 'meta', 'settings'), partial, { merge: true }));
}

// Replace the whole imported item master. Needs a connection (several MB upload).
export async function importItems(master) {
  const { writeBatch, doc, collection, getDocs } = fs;
  const version = Date.now().toString(36);
  const chunks = [];
  let cur = [], size = 0;
  for (const r of master.rows) {
    const s = JSON.stringify(r).length + 1;
    if (size + s > 700_000 && cur.length) { chunks.push(cur); cur = []; size = 0; }
    cur.push(r); size += s;
  }
  if (cur.length) chunks.push(cur);

  const old = await getDocs(collection(db, 'itemChunks')).catch(() => null);
  const batch = writeBatch(db);
  chunks.forEach((rows, i) => batch.set(doc(db, 'itemChunks', `${version}_${i}`), { version, i, data: JSON.stringify(rows) }));
  batch.set(doc(db, 'meta', 'itemMaster'), { version, chunks: chunks.length, count: master.rows.length, importedAt: master.importedAt, source: master.source || '' });
  old?.forEach((d) => { if (d.data().version !== version) batch.delete(d.ref); });
  await track(batch.commit());
}

export async function signIn(email, password) {
  await authApi.signInWithEmailAndPassword(authInst, email, password);
}

export async function signOut() {
  if (authApi) await authApi.signOut(authInst);
  location.reload();
}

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
//   heads/{warehouse}     posting counter per warehouse (seq, last record, time)
//   ops/{key}             result of every posted save (record ID, posting numbers): a retry finds it (round 6)
//   staff/{email}         who may do what: role (operator / supervisor / admin), warehouses, active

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

  // Every person signs in with their own account (ChatGPT round 6, item 1): the database refuses everything
  // else. What they may do comes from staff/{email}: role and warehouses (set by an admin in Settings).
  if (REQUIRE_LOGIN || emulatorPort) {
    authApi = await import('../../vendor/firebase-auth.js');
    authInst = authApi.getAuth(app);
    if (emulatorPort && String(cfg.projectId).startsWith('demo-')) authApi.connectAuthEmulator(authInst, 'http://127.0.0.1:9099', { disableWarnings: true });
    await new Promise((resolve) => {
      let started = false;
      authApi.onAuthStateChanged(authInst, async (user) => {
        h.onUser(user ? { email: String(user.email || '').toLowerCase(), uid: user.uid } : null);
        if (user) {
          let st = null;
          try { const d = await fs.getDocFromServer(fs.doc(db, 'staff', String(user.email || '').toLowerCase())); st = d.exists() ? d.data() : null; }
          catch { try { const d = await fs.getDocFromCache(fs.doc(db, 'staff', String(user.email || '').toLowerCase())); st = d.exists() ? d.data() : null; } catch {} }
          h.onStaff(st && st.active ? { role: st.role || 'operator', whs: st.whs || [], name: st.name || '', active: true } : { role: 'none', whs: [], active: false });
        }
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

function plain(data, pending = false) {
  // _pending: this phone's own change, not yet confirmed by the server (shown on the record, round 6 N25).
  return { ...data, updatedAt: tsMillis(data.updatedAt), ...(pending ? { _pending: true } : {}) };
}

// Load what this device already has, then listen only for newer changes.
// A cached document can hold this phone's OWN change that the server has not accepted yet (written before the
// app was closed; Firestore sends it again on start). It is passed on marked _pending, never as a confirmed
// copy, and that one document is watched on its own until the server answers (ChatGPT file 26, N25): an
// accepted change arrives without the mark; a refused one is rolled back by Firestore to the server's copy,
// which the "newer than" query below would never send (its date is older), so only this watch reports it.
async function deltaListen(name, cb, trackStatus) {
  const col = fs.collection(db, name);
  let maxTs = null;
  const waiting = [];
  try {
    const snap = await fs.getDocsFromCache(col);
    const list = [];
    snap.forEach((d) => {
      const data = d.data();
      const own = !!(d.metadata && d.metadata.hasPendingWrites);
      list.push({ id: d.id, data: plain(data, own) });
      if (own) waiting.push(d.id);
      if (data.updatedAt && typeof data.updatedAt.toMillis === 'function' && (!maxTs || data.updatedAt.toMillis() > maxTs.toMillis())) maxTs = data.updatedAt;
    });
    if (list.length) cb(list);
  } catch { /* empty cache on first run */ }
  for (const id of waiting) watchUntilAnswered(name, id, cb);
  const q = maxTs ? fs.query(col, fs.where('updatedAt', '>', maxTs)) : fs.query(col);
  fs.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    // includeMetadataChanges here too: "the server accepted it" can change only the pending mark, not the data.
    const list = snap.docChanges({ includeMetadataChanges: true }).filter((c) => c.type !== 'removed').map((c) => ({ id: c.doc.id, data: plain(c.doc.data(), c.doc.metadata.hasPendingWrites) }));
    if (list.length) cb(list);
    if (trackStatus) hooks.onStatus({ synced: !snap.metadata.fromCache });
  }, onErr);
}

// One document with an unconfirmed change of this phone: report every version of it (still pending, accepted or
// rolled back after a refusal) until the server has answered, then stop watching (one read).
function watchUntilAnswered(name, id, cb) {
  let stop = null, done = false;
  try {
    stop = fs.onSnapshot(fs.doc(db, name, id), { includeMetadataChanges: true }, (d) => {
      if (d.exists()) cb([{ id: d.id, data: plain(d.data(), d.metadata.hasPendingWrites) }]);
      if (!d.metadata.hasPendingWrites && !d.metadata.fromCache) { done = true; if (stop) stop(); }
    }, onErr);
    if (done && stop) stop();
  } catch (e) { console.error(e); }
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

// Posting (see postWrite in store.js): the record, the counter of every warehouse it touches and the result of
// the operation (ops/{key}) are written in ONE server transaction, only if this phone holds every posting of
// those warehouses (`known` = the counter as this phone has it, with no gaps). Otherwise it throws
// { behind: { warehouse: counter } } and nothing is written. `key` = the operation ID: if ops/{key} exists the
// operation already went through and its result is returned ({ already: true }), so a retry, a reload or a lost
// answer never saves it twice (round 6, N24). Each posting number is also added to the record's `seqs`, so
// another phone can tell exactly which postings it is missing (round 6, N20).
// Needs a connection (transactions never run from the offline cache). Resolves with { post, seqs }.
export function post({ id, whs, known, key, sig = '', create, data, push }) {
  const { runTransaction, doc, serverTimestamp, increment, arrayUnion } = fs;
  pending += 1; hooks.onStatus({ pending });
  const fail = (what, extra) => Object.assign(new Error(what), extra);
  const by = authInst && authInst.currentUser ? String(authInst.currentUser.email || '').toLowerCase() : '';
  return runTransaction(db, async (tx) => {
    const oRef = doc(db, 'ops', key);
    const rRef = doc(db, 'records', id);
    const op = await tx.get(oRef);
    if (op.exists()) {
      const r0 = await tx.get(doc(db, 'records', op.data().id));
      return { ...op.data(), already: true, rec: r0.exists() ? plain(r0.data()) : null };
    }
    const hRefs = whs.map((w) => doc(db, 'heads', w));
    const heads = [];
    for (const h of hRefs) heads.push(await tx.get(h));
    const r = await tx.get(rRef);
    const cur = r.exists() ? r.data() : null;
    const seqs = heads.map((h) => (h.exists() ? h.data().seq || 0 : 0));
    const behind = {};
    whs.forEach((w, i) => { if (seqs[i] !== (known[w] || 0)) behind[w] = seqs[i]; });
    if (Object.keys(behind).length) throw fail('behind', { behind });
    if (create && cur) throw fail('exists', { exists: true });
    if (!create && (!cur || cur.deleted)) throw fail('gone', { gone: true });
    const postMap = { ...((cur && cur.post) || {}) };
    const seqMap = { ...((cur && cur.seqs) || {}) };
    whs.forEach((w, i) => { postMap[w] = seqs[i] + 1; seqMap[w] = [...(seqMap[w] || []), seqs[i] + 1]; });
    const stamp = { id, post: postMap, seqs: seqMap, postKey: key, postBy: by, updatedAt: serverTimestamp() };
    if (create) tx.set(rRef, { ...data, ...stamp });
    else {
      const u = { ...data, ...stamp, rev: increment(1) };
      delete u.printed; delete u.history;
      if (push) u.history = arrayUnion(push);
      tx.update(rRef, u);
    }
    whs.forEach((w, i) => tx.set(hRefs[i], { seq: seqs[i] + 1, last: id, at: serverTimestamp() }));
    tx.set(oRef, { id, post: postMap, sig, by, at: Date.now() });
    return { post: postMap, seqs: seqMap, postBy: by };
  }, { maxAttempts: 5 }).finally(() => { pending -= 1; hooks.onStatus({ pending }); });
}

// Has operation `key` gone through? → { id, post, sig, at, rec } (rec = the record as the server has it now) or null.
export async function opResult(key) {
  const o = await fs.getDocFromServer(fs.doc(db, 'ops', key));
  if (!o.exists()) return null;
  const r = await fs.getDocFromServer(fs.doc(db, 'records', o.data().id));
  return { ...o.data(), rec: r.exists() ? plain(r.data()) : null };
}

// The records that carry these posting numbers of a warehouse, straight from the server (fills a gap, N20).
export async function fetchPosted(wh, nums) {
  const out = [];
  for (let i = 0; i < nums.length; i += 30) {
    const q = fs.query(fs.collection(db, 'records'), fs.where(new fs.FieldPath('seqs', wh), 'array-contains-any', nums.slice(i, i + 30)));
    const snap = await fs.getDocsFromServer(q);
    snap.forEach((d) => out.push({ id: d.id, data: plain(d.data()) }));
  }
  return out;
}

// Old records (saved before posting, no posting numbers), round 7, N20. meta/legacy = { ids, count, at, by },
// written once by an admin after checking them against Excel; phones must hold every one before posting.
export async function readLegacy() {
  const d = await fs.getDocFromServer(fs.doc(db, 'meta', 'legacy'));
  return d.exists() ? d.data() : null;
}
// The records with these IDs, straight from the server.
export async function fetchIds(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 30) {
    const snap = await fs.getDocsFromServer(fs.query(fs.collection(db, 'records'), fs.where(fs.documentId(), 'in', ids.slice(i, i + 30))));
    snap.forEach((d) => out.push({ id: d.id, data: plain(d.data()) }));
  }
  return out;
}
// Admin, once: every record on the server without posting numbers (reads the whole collection; small before go-live).
export async function listUnnumbered() {
  const snap = await fs.getDocsFromServer(fs.collection(db, 'records'));
  const out = [];
  snap.forEach((d) => { const x = d.data(); if (!x.seqs || !Object.keys(x.seqs).length) out.push({ id: d.id, docNo: x.docNo || '', type: x.type || '', date: x.date || '', status: x.status || '', deleted: !!x.deleted }); });
  return out.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}
export function sealLegacy(data) {
  return fs.setDoc(fs.doc(db, 'meta', 'legacy'), data);
}

// The server's counters for these warehouses: { warehouse: seq }.
export async function readHeads(whs) {
  const out = {};
  for (const w of whs) { const h = await fs.getDocFromServer(fs.doc(db, 'heads', w)); out[w] = h.exists() ? h.data().seq || 0 : 0; }
  return out;
}

// Staff accounts (admins only; the rules refuse everyone else).
export async function listStaff() {
  const snap = await fs.getDocsFromServer(fs.collection(db, 'staff'));
  const out = [];
  snap.forEach((d) => out.push({ email: d.id, ...d.data() }));
  return out.sort((a, b) => a.email.localeCompare(b.email));
}
export function saveStaff(email, data) {
  return fs.setDoc(fs.doc(db, 'staff', String(email).trim().toLowerCase()), { role: data.role, whs: data.whs, name: data.name || '', active: !!data.active });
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

// Tests only: run the record loading (deltaListen) against a fake Firestore (restart with a pending change).
export function __testListen(fakeFs, fakeHooks) { fs = fakeFs; db = {}; hooks = fakeHooks; return deltaListen; }

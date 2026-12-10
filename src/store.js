// App state + actions. Screens read `state` through useStore() and call the actions below.

import { useLayoutEffect, useState } from '../vendor/preact-htm.js';
import { FIREBASE_CONFIG } from './config.js';
import { newId, norm, num, clean, incrementDocNo, today } from './util.js';
import { recordCartons, findCartonInRecord, split, currentStock, dependants, historyProblems, stockConflicts, validate, lockedChanges, receiptHold, holdText } from './model.js';
import { tr } from './i18n.js';

// Practice mode: open the app with ?practice=1 and this device runs on its own copy, saved only in
// this browser, so rehearsals never touch the shared database. ?practice=0 (or the button) leaves it.
export const PRACTICE = (() => {
  try {
    const q = new URLSearchParams(location.search).get('practice');
    if (q !== null) localStorage.setItem('ilp.practice', q === '0' ? '' : '1');
    return !!localStorage.getItem('ilp.practice');
  } catch { return false; }
})();
// Test database (developers only): on this computer, ?emu=8085 uses the local Firestore emulator under a
// made-up "demo-" project, so tests can never reach the live database. Ignored on any other address.
export const EMULATOR = (() => {
  try {
    if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return 0;
    return Number(new URLSearchParams(location.search).get('emu')) || 0;
  } catch { return 0; }
})();
const CLOUD = EMULATOR ? { projectId: 'demo-ilp-test', apiKey: 'demo-key', appId: 'demo-app' } : PRACTICE ? null : FIREBASE_CONFIG;
// Each mode keeps its own list of refused changes (live, practice, test database).
const REFUSED_KEY = 'ilp.refused' + (EMULATOR ? '.test' : PRACTICE ? '.practice' : '');
export const setPractice = (on) => { location.href = location.pathname + '?practice=' + (on ? '1' : '0') + '#/'; };

export const GROUP_WAREHOUSES = [
  { code: 'PRO', name: 'Production (Vietnam)', vi: 'Sản xuất (Việt Nam)', short: 'production', layout: 'print', country: 'Vietnam' },
  { code: 'PRINT', name: 'Print warehouse (Vietnam)', vi: 'Kho Print (Việt Nam)', short: 'print', layout: 'print', country: 'Vietnam' },
  { code: 'PACK', name: 'Pack / Trading warehouse (Vietnam)', vi: 'Kho Pack / Trading (Việt Nam)', short: 'pack', layout: 'trading', country: 'Vietnam' },
  { code: 'FR', name: 'France warehouse (Idea L Pack B.V.)', vi: 'Kho Pháp (Idea L Pack B.V.)', short: 'france', layout: 'trading', country: 'France' },
  { code: 'CN', name: 'China warehouse (Idea L Pack CN)', vi: 'Kho Trung Quốc (Idea L Pack CN)', short: 'china', layout: 'trading', country: 'China' },
  { code: 'EX', name: 'Idea L Pack EX warehouse', vi: 'Kho Idea L Pack EX', short: 'ex', layout: 'trading', country: 'China' },
  { code: 'HK', name: 'Hong Kong warehouse (Idea L Pack HK)', vi: 'Kho Hồng Kông (Idea L Pack HK)', short: 'hk', layout: 'trading', country: 'China' },
  { code: 'AE', name: 'UAE warehouse (Idea L Pack MENA)', vi: 'Kho UAE (Idea L Pack MENA)', short: 'uae', layout: 'trading', country: 'UAE' },
];

// Saved settings keep their own names and extra warehouses; any group warehouse missing from them is
// added, so every device always offers all warehouses of the group.
export function withGroupWarehouses(list) {
  const have = new Set((list || []).map((w) => w.code));
  return [...(list || []), ...GROUP_WAREHOUSES.filter((w) => !have.has(w.code))];
}

export const DEFAULT_SETTINGS = {
  // Every warehouse of the group (MD, 23 Nov 2026: China, Vietnam, France, UAE; Ms Ly's sheet lists
  // CN, EX and HK as separate warehouses, one person responsible). Codes are stored on
  // records, so never change a code once used; add a new one instead.
  warehouses: GROUP_WAREHOUSES,
  defaults: {
    handoff: { fromWh: 'PRO', toWh: 'PRINT' },
    inbound: { toWh: 'PACK' },
    transfer: { fromWh: 'PRINT', toWh: 'PACK' },
    shipment: { fromWh: 'PACK' },
  },
  // Last number already used on paper. The app suggests the next one.
  seeds: { handoff: '0001955', inbound: '', putaway: 'PA000000', transfer: 'TF000000', shipment: 'IDE0004000' },
  shippingMark: 'IDEA L PACK',
  origin: 'VIETNAM',
};

const DEVICE_KEY = 'ilp.device';
// homeWh: the warehouse this phone / PC works in (France, China…). New records start from it.
const DEFAULT_DEVICE = { labelPreset: 'thermal-100x55', qrMode: 'link', showLogo: true, deviceName: '', beep: true, homeWh: '' };

function loadDevice() {
  try { return { ...DEFAULT_DEVICE, ...JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}') }; } catch { return { ...DEFAULT_DEVICE }; }
}

export const state = {
  ready: false,
  mode: CLOUD ? 'cloud' : 'local',
  needLogin: false,
  user: null,
  // The signed-in person's access (staff/{email} in Firestore): { role: operator | supervisor | admin, whs, active }.
  // null in practice / demo mode (one phone, no accounts) = everything allowed.
  staff: null,
  sync: { online: navigator.onLine, pending: 0, synced: !CLOUD, error: null },
  records: new Map(),
  // Changes the server refused (review #8): kept on this phone, even after a restart, until someone checks them.
  refused: (() => { try { return JSON.parse(localStorage.getItem(REFUSED_KEY) || '[]'); } catch { return []; } })(),
  items: new Map(),
  itemsMeta: null,
  settings: structuredClone(DEFAULT_SETTINGS),
  device: loadDevice(),
  toast: null,
  posting: 0, // saves waiting for the server's answer
  locked: false, // no connection for LOCK_DELAY ms → the whole app is covered (Yohan, 8 Dec 2026)
};

let backend = null;
let master = { rows: [] };
let overrides = new Map();
let itemIndex = null;

const listeners = new Set();
let scheduled = false;
let version = 0;
export function emit() {
  lockCheck();
  version += 1;
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => { scheduled = false; listeners.forEach((f) => f()); });
}

// Subscribes in a layout effect (runs right after render, even in background tabs) and
// catches up if the state changed between rendering and subscribing.
export function useStore() {
  const [, force] = useState(0);
  const seen = version;
  useLayoutEffect(() => {
    const f = () => force((x) => x + 1);
    listeners.add(f);
    if (version !== seen) f();
    return () => listeners.delete(f);
  }, []);
  return state;
}

export function toast(msg, kind = 'ok', ms = 3200) {
  const id = Date.now();
  state.toast = { msg, kind, id };
  emit();
  setTimeout(() => { if (state.toast && state.toast.id === id) { state.toast = null; emit(); } }, ms);
}

// ── Items ───────────────────────────────────────────────────────────────────

const FIELDS = ['code', 'ref', 'desc', 'uom', 'ppc', 'l', 'w', 'h', 'nw', 'gw', 'cust'];
export const rowToItem = (r) => Object.fromEntries(FIELDS.map((f, i) => [f, r[i] ?? '']));
export const itemToRow = (it) => FIELDS.map((f) => it[f] ?? '');

function rebuildItems() {
  const map = new Map();
  for (const r of master.rows || []) { const it = rowToItem(r); if (it.code) map.set(it.code, it); }
  for (const [code, ov] of overrides) {
    const base = map.get(code) || { code };
    const merged = { ...base };
    for (const f of FIELDS) if (ov[f] !== undefined && ov[f] !== '' && ov[f] !== null) merged[f] = ov[f];
    merged.edited = true;
    map.set(code, merged);
  }
  state.items = map;
  itemIndex = null;
}

function getIndex() {
  if (!itemIndex) {
    itemIndex = [...state.items.values()].map((it) => ({
      it, code: it.code.toLowerCase(), ref: norm(it.ref), hay: norm(`${it.code} ${it.ref} ${it.desc}`),
    }));
  }
  return itemIndex;
}

// Ranked search: exact code/ref → code ends with (staff use the last 8 digits) → starts with → contains.
export function searchItems(q, limit = 12) {
  const s = norm(q);
  if (!s) return [];
  const words = s.split(' ');
  const scored = [];
  for (const x of getIndex()) {
    let score = 0;
    if (x.code === s || x.ref === s) score = 100;
    else if (x.code.endsWith(s)) score = 80;
    else if (x.code.startsWith(s) || x.ref.startsWith(s)) score = 70;
    else if (x.code.includes(s) || x.ref.includes(s)) score = 50;
    else if (words.every((w) => x.hay.includes(w))) score = 20;
    if (score) scored.push([score, x.it]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].code.localeCompare(b[1].code));
  return scored.slice(0, limit).map((x) => x[1]);
}

export function saveItem(item) {
  const clean_ = { ...item, code: clean(item.code).toUpperCase() };
  overrides.set(clean_.code, clean_);
  rebuildItems(); emit();
  return backend.saveItem(clean_).catch(() => toast('Could not save item', 'bad'));
}

export async function importItems(rows, source) {
  const m = { rows, count: rows.length, importedAt: Date.now(), source, version: Date.now().toString(36) };
  await backend.importItems(m);
  master = m; state.itemsMeta = { count: m.count, importedAt: m.importedAt, source };
  rebuildItems(); emit();
}

// Remember carton size, weights and dimensions used on a slip so next time they fill in by themselves.
function learnFromRecord(rec) {
  // Packing lists often have a full-carton row and an "odd" row for the same item (3 × 100 + 1 × 40).
  // Learn carton size and weights only from the row with the biggest carton of each item, and never
  // from a lone carton smaller than the size already known (that is an odd box, not the standard).
  const best = new Map();
  for (const line of rec.lines || []) {
    const code = clean(line.code).toUpperCase();
    if (!code) continue;
    const b = best.get(code);
    if (!b || (!line.oneLabel && (b.oneLabel || num(line.ppc) > num(b.ppc)))) best.set(code, line);
  }
  for (const [code, line] of best) {
    const it = state.items.get(code) || { code };
    const patch = {};
    const take = (f, v) => { if (v !== '' && v !== undefined && num(v) > 0 && num(it[f]) !== num(v)) patch[f] = num(v); };
    const takeText = (f, v) => { if (clean(v) && clean(it[f]) !== clean(v)) patch[f] = clean(v); };
    const oddBox = num(it.ppc) > 0 && num(line.ppc) < num(it.ppc) && num(line.qty) <= num(line.ppc);
    if (!line.oneLabel && !oddBox) { // "1 sticker for the whole line" is not a carton size
      take('ppc', line.ppc);
      take('nw', line.nw); take('gw', line.gw); take('l', line.l); take('w', line.w); take('h', line.h);
    }
    if (rec.type === 'shipment') takeText('cust', rec.customer);
    // Description and reference are master data: only a supervisor's records fill them in (round 7, N27; the rules
    // let operators change carton size, weights, dimensions and customer only).
    if (!it.desc && canSupervise()) takeText('desc', line.desc);
    if (!it.ref && canSupervise()) takeText('ref', line.ref);
    if (Object.keys(patch).length) saveItem({ ...(overrides.get(code) || { code }), ...patch });
  }
}

// ── Records ─────────────────────────────────────────────────────────────────

export const getRecord = (id) => state.records.get(id) || null;

export function recordsList() {
  return [...state.records.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
}

export function docNoTaken(type, docNo, exceptId) {
  const d = clean(docNo).toUpperCase();
  if (!d) return false;
  for (const r of state.records.values()) {
    if (r.type === type && r.id !== exceptId && r.status !== 'void' && clean(r.docNo).toUpperCase() === d) return r;
  }
  return false;
}

export function nextDocNo(type) {
  const seed = state.settings.seeds?.[type] || DEFAULT_SETTINGS.seeds[type] || '';
  const recs = [...state.records.values()].filter((r) => r.type === type && r.docNo).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  // Highest number that follows the same pattern as the most recent one (e.g. "IDE#######").
  const pattern = (s) => String(s).replace(/\d+/g, '#');
  const tail = (s) => BigInt((String(s).match(/(\d+)\D*$/) || [0, '0'])[1]);
  const ref = recs[0]?.docNo || seed;
  let base = ref;
  for (const s of [seed, ...recs.map((r) => r.docNo)]) if (pattern(s) === pattern(ref) && tail(s) > tail(base)) base = s;
  let next = incrementDocNo(base) || '';
  let guard = 0;
  while (next && docNoTaken(type, next) && guard++ < 500) next = incrementDocNo(next);
  return next;
}

export function newRecord(type) {
  const d = state.settings.defaults?.[type] || (type === 'inbound' || type === 'putaway' ? { toWh: state.settings.defaults?.shipment?.fromWh || 'PACK' } : {});
  const rec = {
    id: newId(8), type, docNo: nextDocNo(type), date: today(), status: 'active',
    fromWh: type === 'inbound' || type === 'putaway' ? '' : (d.fromWh || ''), toWh: type === 'shipment' ? '' : (d.toWh || ''),
    lines: [], scans: [], nextLn: 1, note: '',
  };
  // A device set to its own warehouse (Settings → This device) starts every record from there.
  const home = state.device.homeWh;
  if (home && (state.settings.warehouses || []).some((w) => w.code === home)) {
    if (type === 'shipment' || type === 'transfer') rec.fromWh = home;
    if (type === 'inbound' || type === 'putaway') rec.toWh = home;
    if (type === 'transfer' && rec.toWh === home) rec.toWh = '';
  }
  if (type === 'handoff') Object.assign(rec, { deliveredBy: '', receivedBy: '', noteNo: '' });
  if (type === 'transfer') Object.assign(rec, { extRef: '', outNoteNo: '', noteNo: '' });
  // Supplier receipt: docNo = the supplier's packing list / invoice no.; extRef = our PO to the supplier.
  if (type === 'putaway') Object.assign(rec, { loc: '' });
  if (type === 'inbound') Object.assign(rec, { supplier: '', extRef: '', noteNo: '', receivedBy: '', origin: '' });
  if (type === 'shipment') Object.assign(rec, {
    customer: '', shipTo: '', contact: '', salesperson: '', noteNo: '',
    shipDate: today(), shippingMark: state.settings.shippingMark || 'IDEA L PACK', origin: '',
  });
  // "MADE IN VIETNAM" is filled in only for shipments leaving a Vietnam warehouse; elsewhere the goods may
  // come from anywhere, so the origin is typed (review #53).
  if (type === 'shipment') {
    const w = (state.settings.warehouses || []).find((x) => x.code === rec.fromWh) || GROUP_WAREHOUSES.find((x) => x.code === rec.fromWh);
    if (rec.fromWh && w && w.country === 'Vietnam') rec.origin = state.settings.origin || 'VIETNAM';
    rec.originAuto = true; // filled by the app, not typed: may change with the warehouse (review #53)
  }
  return rec;
}

function historyEntry(action, extra = {}) {
  return { at: Date.now(), action, device: state.device.deviceName || '', ...(state.user && state.user.email ? { by: state.user.email } : {}), ...extra };
}
// Supervisor or admin (practice / demo mode: no accounts, so yes).
export const canSupervise = () => !state.staff || ['supervisor', 'admin'].includes(state.staff.role);

// Fields an edit never sends: they have their own small updates (receipt, print counts, void / restore), or
// never change (review #18).
const NOT_EDITED = ['receipt', 'printed', 'history', 'status', 'voidReason', 'voidedAt', 'lastPrintedAt', 'updatedAt', 'rev', 'updatedAtClient', 'createdAt', 'id', 'type', 'deleted', 'deletedAt', 'post', 'postKey', 'seqs', 'postBy', '_op', '_pending'];
// Server / phone bookkeeping that a NEW record (or a copy) never starts with.
const SERVER_FIELDS = ['post', 'postKey', 'seqs', 'postBy', '_op', '_pending', 'updatedAt'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// New record: saved whole. Edit: `base` = the record as it was when the form was opened. Only the fields the
// user changed since then are applied, on top of the LATEST copy (another phone may have changed other
// fields meanwhile, review N3). If another phone changed one of the same fields, or voided or deleted the
// record, the edit is refused with an error instead of overwriting.
// `check(candidate)` → error texts: run on the EXACT record that would be stored (after merging), at its
// final time and place in the history; nothing is stored if it returns any (review N7, N8). Only an explicit
// create ('created') may create a record; an edit of a record that is gone never brings it back (review N9).
// The checks every save runs on the exact record that would be stored (the screen adds the opening-stock
// checks): the form rules, then this record at its own place in the history and every other record that
// touches the same cartons (review #6, #13, #17, #19, N1, N6, N7, N8).
export function saveChecks(cand, { count = false, extra = null } = {}) {
  const errs = validate(cand, { docNoTaken: !!docNoTaken(cand.type, cand.docNo, cand.id), count, whCodes: (state.settings.warehouses || []).map((w) => w.code) });
  if (extra) errs.push(...extra(cand));
  if (errs.length) return errs;
  const all = [...state.records.values()];
  // Cartons a later record already used keep their quantity, item and unit (ChatGPT round 6, N22).
  const prev = state.records.get(cand.id);
  if (prev) errs.push(...lockedChanges(prev, cand, all));
  errs.push(...disputedTakes(prev, cand));
  errs.push(...heldTakes(prev, cand));
  if (errs.length) return errs;
  const next = [...all.filter((r) => r.id !== cand.id), cand];
  for (const p of historyProblems(next, cand.id, all)) errs.push(p.self ? p.errors.join(' ') : tr(`${p.rec.docNo} would no longer add up: ${p.errors.join(' ')}`, `${p.rec.docNo} sẽ không còn khớp: ${p.errors.join(' ')}`));
  return errs;
}
// A carton with an unresolved stock problem (red banner) does not go out, also when it was scanned before the
// problem arrived, or the record comes back from a draft (ChatGPT round 7, N17): checked on the exact record at
// every save attempt. What this record already took before (same carton, same or less) stays, so the office can
// still correct and void records to resolve the problem.
function disputedTakes(prev, cand) {
  if (cand.count || cand.ret || cand.status === 'void' || !(cand.type === 'shipment' || cand.type === 'transfer')) return [];
  const had = new Map((prev && prev.status !== 'void' ? prev.scans || [] : []).map((x) => [x.cid, num(x.qty ?? x.full)]));
  const errs = [];
  for (const x of cand.scans || []) {
    if (had.has(x.cid) && num(x.qty ?? x.full) <= had.get(x.cid) + 1e-9) continue;
    const d = disputed(x.cid, cand.id);
    if (d) errs.push(tr(`Carton ${x.cid}: Stock dispute on ${d.rec.docNo || d.rec.id} (unresolved stock problem). It cannot go out until the office resolves that record. Remove the carton from this record.`, `Thùng ${x.cid}: Lỗi tồn kho ở ${d.rec.docNo || d.rec.id} (chưa xử lý). Không được xuất cho đến khi văn phòng xử lý phiếu đó. Hãy bỏ thùng khỏi phiếu này.`));
  }
  return errs;
}

// A carton still pending receipt (not counted by the warehouse it is in, see receiptHold in model.js) does not
// move: checked on the exact record at every save, for what this record takes NEW (more than it already had),
// so old records and their edits are not blocked.
export function heldTakes(prev, cand) {
  if (cand.count || cand.ret || cand.status === 'void' || !(cand.type === 'shipment' || cand.type === 'transfer')) return [];
  const had = new Map((prev && prev.status !== 'void' ? prev.scans || [] : []).map((x) => [x.cid, num(x.qty ?? x.full)]));
  const fresh = (cand.scans || []).filter((x) => !(had.has(x.cid) && num(x.qty ?? x.full) <= had.get(x.cid) + 1e-9));
  if (!fresh.length) return [];
  const stock = currentStock([...state.records.values()].filter((r) => r.id !== cand.id));
  const errs = [];
  for (const x of fresh) {
    const h = receiptHold(stock.find((c) => c.cid === x.cid), (id) => state.records.get(id));
    if (h) errs.push(tr(`Carton ${x.cid} cannot move yet: ${holdText(h)}. Remove it from this record, or confirm the receipt first.`, `Thùng ${x.cid} chưa được chuyển: ${holdText(h)}. Bỏ thùng khỏi phiếu này, hoặc xác nhận nhận hàng trước.`));
  }
  return errs;
}

// Does the record the server holds contain what this phone asked to save? `base` = the record as the form
// opened it (edits: only the fields the user changed are compared). Used when an operation turns out to have
// gone through earlier (ChatGPT round 7, N24): never report success for content that was not stored.
export function savedMatches(stored, rec, base = null) {
  if (!stored || !rec) return false;
  const skip = new Set([...NOT_EDITED, ...SERVER_FIELDS, 'createdAt']);
  const keys = base ? [...new Set([...Object.keys(rec), ...Object.keys(base)])].filter((k) => !skip.has(k) && !same(rec[k], base[k]))
    : Object.keys(rec).filter((k) => !skip.has(k));
  return keys.every((k) => same(stored[k], k === 'docNo' ? clean(rec[k]) : rec[k]));
}
// "20 saved, 80 on this phone NOT saved" for the message and the restored-draft banner.
export function unsavedText(stored, rec, base = null) {
  if (!stored || !rec) return '';
  const want = base ? { ...stored, ...Object.fromEntries(Object.keys(rec).filter((k) => !NOT_EDITED.includes(k) && !same(rec[k], base[k])).map((k) => [k, rec[k]])) } : { ...stored, ...rec };
  const a = amountChanges(stored, want);
  return a.slice(0, 8).map((x) => tr(`${x.what === 'pick' ? 'pick list' : 'carton'} ${x.key}: ${x.before} saved, ${x.after} on this phone NOT saved`, `${x.what === 'pick' ? 'danh sách lấy' : 'thùng'} ${x.key}: đã lưu ${x.before}, ${x.after} trên máy CHƯA lưu`)).join('; ');
}

// Tests only: a fake database that records what would be sent.
export function __testBackend(b) { backend = b; seen.clear(); upto.clear(); legacyOk = false; inflight.clear(); }
export function __testReceive(list) { hooks.onRecords(list); } // tests only: records arriving from the server

// Saving needs a connection (Yohan, 8 Dec 2026): Wi-Fi or mobile data, and the server must have answered.
// Without it nothing is saved; the work stays on the screen / as a draft and is saved when the phone is back
// online. Two phones working offline on the same cartons cannot be prevented by any system, so the app does
// not allow it. Practice mode and demo mode (no shared database) need no connection.
export function connected() {
  return state.mode !== 'cloud' || (!!state.sync.online && !!state.sync.synced);
}
export const noConnectionText = () => tr('No connection: NOTHING was saved. Your work is kept on this phone. Connect to Wi-Fi or mobile data, wait for "Synced", then try again.', 'Không có kết nối: CHƯA lưu gì. Dữ liệu vẫn giữ trên máy. Kết nối Wi-Fi hoặc dữ liệu di động, chờ "Đã đồng bộ", rồi thử lại.');
const needConnection = () => { if (!connected()) throw new SaveRefused([noConnectionText()]); };

// No Wi-Fi / mobile data (or the server has not answered) → after a short wait the whole app is covered by
// the "No connection" screen (Yohan, 8 Dec 2026: no connection = the app can't be used). The wait ignores
// one-second Wi-Fi blips. The screen only covers the page: a half-filled form stays underneath and is there
// again, unchanged, as soon as the connection is back. Practice / demo mode is never locked.
let lockDelay = 5000, lockTimer = null;
export function lockCheck() {
  const off = state.mode === 'cloud' && state.ready && !connected();
  if (!off) {
    if (lockTimer) { clearTimeout(lockTimer); lockTimer = null; }
    if (state.locked) { state.locked = false; emit(); }
    return;
  }
  if (state.locked || lockTimer) return;
  lockTimer = setTimeout(() => { lockTimer = null; if (state.mode === 'cloud' && state.ready && !connected() && !state.locked) { state.locked = true; emit(); } }, lockDelay);
}
export const __lockDelay = (ms) => { lockDelay = ms; }; // tests only

export class SaveRefused extends Error { constructor(errors) { super(errors.join(' ')); this.errors = errors; } }

// ── Posting (ChatGPT round 5, Yohan 8 Dec 2026: "build it now") ─────────────────
// Every change to stock (new record, edit, void, restore, delete) is accepted by the SERVER one at a time per
// warehouse. Each warehouse has a counter (heads/{warehouse} in Firestore). A save runs as one server
// transaction: it reads the counters of the warehouses it touches and is refused if another phone posted in
// one of them since this phone last heard (two connected phones both seeing 100 and each saving 70). The
// refused phone waits until it has received the other phone's record, checks its own record again on that
// fresh stock (saveChecks) and posts again; if the stock is no longer there, the operator gets the reason and
// the work stays on the screen. The record and the counters are written together or not at all, and the
// Firestore rules refuse a stock change that does not move the counter with it (firestore.rules).
// Practice / demo mode (one phone, no shared database) saves directly as before.
// Round 6 (ChatGPT, 9 Dec 2026): a matching counter alone does not prove this phone has every record (N20: a
// phone missing posting 2 but holding 3 passed). Every posted change therefore adds its number to the record
// (`seqs: { warehouse: [numbers] }`, kept on later edits), and a phone only counts as up to date for a
// warehouse when it holds EVERY number from 1 to the counter. A gap is fetched from the server by number before
// the save is checked again; nothing is saved on an incomplete history. Each save has one operation ID
// (`ops/{key}` on the server, written in the same transaction): a retry, a reload or a second tap first asks
// the server whether that operation already went through, so one save is never stored twice (N24).
const seen = new Map(); // warehouse → Set of posting numbers this phone holds
const upto = new Map(); // warehouse → highest n with 1…n all held (only grows)
function noteSeen(data) {
  if (!data || !data.seqs) return;
  for (const [w, list] of Object.entries(data.seqs)) for (const n0 of list || []) {
    const n = num(n0);
    if (!(n > 0)) continue;
    let set = seen.get(w);
    if (!set) seen.set(w, (set = new Set()));
    set.add(n);
  }
}
function knownUpTo(w) {
  const set = seen.get(w);
  let n = upto.get(w) || 0;
  if (set) while (set.has(n + 1)) n += 1;
  upto.set(w, n);
  return n;
}
const missingSeqs = (w, head) => { const set = seen.get(w) || new Set(); const out = []; for (let n = knownUpTo(w) + 1; n <= head; n++) if (!set.has(n)) out.push(n); return out; };
const whsOf = (...recs) => [...new Set(recs.flatMap((r) => (r ? [r.fromWh, r.toWh] : [])).filter(Boolean))].sort();
const usePosting = () => state.mode === 'cloud' && !!backend && typeof backend.post === 'function';
const waitFor = async (ok, ms) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 200)); return ok(); };
const NETWORK = new Set(['unavailable', 'deadline-exceeded', 'cancelled', 'internal', 'resource-exhausted']);
export const postingTries = { max: 6, behindWait: 10000, netWait: 15000 }; // tests shorten the waits
export const newOpKey = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
// What the user asked to save, without times / counters: the same operation ID with different content is not
// the same operation (e.g. a save that went through unseen, then more typing, then Save again).
const sigOf = (data) => { const d = { ...(data || {}) }; for (const k of ['updatedAtClient', 'createdAt', 'rev', 'history', 'post', 'postKey', 'seqs', 'postBy', 'updatedAt', 'voidedAt', '_op', '_pending']) delete d[k]; const t = JSON.stringify(d); let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return String(h >>> 0); };

// The server's record of an operation: { id, post, sig, at, rec } or null. Practice / demo: always null.
export async function opResult(key) {
  if (!key || !usePosting() || typeof backend.opResult !== 'function') return null;
  try { return await backend.opResult(key); } catch { return null; }
}

// Records saved before posting existed (v1.10.0 / v1.11.0 live data) carry no posting numbers, so a gap among them
// cannot be seen from the counters (round 7, N20). An admin checks them against Excel once and SEALS the list
// (meta/legacy: their IDs). Before posting, a phone must hold every sealed record (missing ones are fetched from
// the server); without a seal, or when one cannot be fetched, nothing is posted. New unnumbered records cannot be
// created any more (rules), so the sealed list never grows.
let legacyOk = false;
export const legacyState = () => legacyOk;
async function ensureLegacy() {
  if (legacyOk || typeof backend.readLegacy !== 'function') return;
  let L;
  try { L = await backend.readLegacy(); } catch (e) { console.error(e); throw new SaveRefused([tr('Could not check the old records with the server. NOTHING was saved; try again in a minute.', 'Không kiểm tra được các chứng từ cũ với máy chủ. CHƯA lưu gì; thử lại sau một phút.')]); }
  if (!L) throw new SaveRefused([tr('The records saved before this version have not been checked and sealed yet, so the server cannot be sure every phone has them. NOTHING was saved. An admin must do it once: Settings → Old records.', 'Các chứng từ lưu trước phiên bản này chưa được kiểm tra và khóa, nên máy chủ không chắc mọi máy đều có. CHƯA lưu gì. Quản trị viên cần làm một lần: Cài đặt → Chứng từ cũ.')]);
  const have = (id) => state.records.has(id) || deletedIds.has(id);
  const miss = (L.ids || []).filter((id) => !have(id));
  if (miss.length && typeof backend.fetchIds === 'function') {
    try { const list = await backend.fetchIds(miss); if (list && list.length) hooks.onRecords(list); } catch (e) { console.error(e); }
  }
  const still = (L.ids || []).filter((id) => !have(id));
  if (still.length) throw new SaveRefused([tr(`This phone is missing ${still.length} old record(s) (saved before this version), so the stock it checks against may be wrong. NOTHING was saved. Check the connection and try again.`, `Máy này thiếu ${still.length} chứng từ cũ (lưu trước phiên bản này), nên tồn kho dùng để kiểm tra có thể sai. CHƯA lưu gì. Kiểm tra kết nối và thử lại.`)]);
  legacyOk = true;
}
// Settings → Old records (admin): the records on the server without posting numbers, and sealing them.
export async function listOldRecords() { return backend.listUnnumbered ? backend.listUnnumbered() : []; }
export async function sealOldRecords(ids) {
  if (!backend.sealLegacy) return;
  await backend.sealLegacy({ ids: [...ids].sort(), count: ids.length, at: Date.now(), by: (state.user && state.user.email) || '' });
  legacyOk = false;
}
export async function readOldSeal() { return backend.readLegacy ? backend.readLegacy().catch(() => null) : null; }

// Bring this phone up to the server's counter for these warehouses: fetch every missing posting by number.
async function catchUp(heads) {
  for (const [w, head] of Object.entries(heads || {})) {
    const miss = missingSeqs(w, num(head));
    if (miss.length && typeof backend.fetchPosted === 'function') {
      try { const list = await backend.fetchPosted(w, miss); if (list && list.length) hooks.onRecords(list); } catch (e) { console.error(e); }
    }
  }
  return waitFor(() => Object.entries(heads || {}).every(([w, n]) => knownUpTo(w) >= num(n)), postingTries.behindWait);
}

// plan() → { out, whs, create, data, push }; it is run again on the latest data before every try.
// done(stored) puts the accepted record on this phone. Resolves with the stored record, or throws SaveRefused.
// opts.key = the operation ID to use (kept by the form across retries and reloads); opts.resume = that key may
// already have gone through (a draft reopened), so the server is asked first.
async function postWrite(plan, done, opts = {}) {
  const key = opts.key || newOpKey();
  state.posting = (state.posting || 0) + 1; emit();
  let denied = 0;
  // The operation went through earlier (answer lost, page closed, …): use the server's result, never save again.
  // The content is compared on EVERY path (round 7, N24): by the content hash when this try built one, and field by
  // field against the record the server holds (opts.matches) when it could not (e.g. "already saved").
  const finishAlready = async (r, sig) => {
    const differs = sig ? !!(r.sig && r.sig !== sig) : !!(opts.matches && !opts.matches(r.rec || state.records.get(r.id)));
    if (r.rec) hooks.onRecords([{ id: r.id, data: r.rec }]); // it IS saved: this phone shows what the server has
    if (differs) {
      const what = opts.unsaved ? opts.unsaved(r.rec || state.records.get(r.id)) : '';
      throw new SaveRefused([tr(`An earlier save of this went through (${new Date(r.at || Date.now()).toLocaleString()}), but NOT what is on this screen now${what ? ` (${what})` : ''}. Nothing was saved twice. Your changes are kept here: open the saved record from Records and make them there.`, `Lần lưu trước đã thành công (${new Date(r.at || Date.now()).toLocaleString()}), nhưng nội dung đang trên màn hình CHƯA được lưu${what ? ` (${what})` : ''}. Không lưu trùng. Thay đổi vẫn giữ ở đây: mở chứng từ đã lưu từ Danh sách và sửa ở đó.`)]);
    }
    const stored = state.records.get(r.id) || r.rec || null;
    if (stored) { try { done(stored); } catch (e) { console.error(e); } }
    emit();
    return stored ? { ...stored, already: true } : { id: r.id, already: true };
  };
  try {
    for (let i = 0; i < postingTries.max; i++) {
      needConnection();
      await ensureLegacy();
      let p;
      try { p = plan(); } catch (e) {
        // The plan may fail BECAUSE the operation already went through (e.g. "already saved" for our own record).
        const r = e instanceof SaveRefused ? await opResult(key) : null;
        if (r) return await finishAlready(r, opts.sig || null);
        throw e;
      }
      const sig = sigOf(p.data);
      if (i > 0 || opts.resume) { const r = await opResult(key); if (r) return await finishAlready(r, sig); }
      const known = Object.fromEntries(p.whs.map((w) => [w, knownUpTo(w)]));
      let res;
      try {
        res = await backend.post({ id: p.out.id, whs: p.whs, known, key, sig, create: !!p.create, data: p.data, push: p.push || null });
      } catch (e) {
        if (e && e.behind) { await catchUp(e.behind); continue; }
        if (e && e.exists) throw new SaveRefused([tr('This record is already saved. Open it from Records to change it.', 'Chứng từ này đã được lưu. Mở từ Danh sách chứng từ để sửa.')]);
        if (e && e.gone) throw new SaveRefused([goneText()]);
        if (e && NETWORK.has(e.code)) { await waitFor(connected, postingTries.netWait); continue; }
        // Two phones posting in the same instant: the rules refuse the one whose counter was overtaken before the
        // database can retry it (emulator, 8 Dec 2026). Catch up once and check again, like "behind" above.
        if (e && e.code === 'permission-denied' && denied++ === 0) {
          const heads = typeof backend.readHeads === 'function' ? await backend.readHeads(p.whs).catch(() => null) : null;
          if (heads) await catchUp(heads); else await waitFor(() => p.whs.some((w) => knownUpTo(w) !== known[w]), postingTries.behindWait);
          continue;
        }
        console.error(e);
        throw new SaveRefused([tr(`The server refused this save (${(e && (e.code || e.message)) || e}). NOTHING was saved; your work is still on the screen. Tell the office.`, `Máy chủ từ chối lưu (${(e && (e.code || e.message)) || e}). CHƯA lưu gì; dữ liệu vẫn còn trên màn hình. Báo văn phòng.`)]);
      }
      if (res && res.already) return await finishAlready({ id: p.out.id, ...res }, sig);
      const stored = { ...p.out, post: { ...(p.out.post || {}), ...(res.post || {}) }, seqs: res.seqs || p.out.seqs, postKey: key, ...(res.postBy ? { postBy: res.postBy } : {}) };
      delete stored._op;
      noteSeen(stored);
      try { done(stored); } catch (e) { console.error(e); } // the server has it: a local follow-up problem never turns it into "not saved"
      emit();
      return stored;
    }
    throw new SaveRefused([tr('Other phones are saving in this warehouse right now, or the server did not answer. NOTHING was confirmed: check Records in a minute before saving again.', 'Các máy khác đang lưu trong kho này, hoặc máy chủ không trả lời. CHƯA xác nhận lưu: kiểm tra Danh sách chứng từ sau một phút trước khi lưu lại.')]);
  } finally { state.posting -= 1; emit(); }
}
const goneText = () => tr('This record was deleted or voided on another phone. Your change was NOT saved.', 'Chứng từ này đã bị xóa hoặc hủy trên máy khác. Thay đổi của bạn CHƯA được lưu.');

// Cloud: returns a Promise (wait for the server's answer). Practice / demo: returns the record at once.
export function saveRecord(rec, action = 'edited', opts = {}) {
  needConnection();
  if (!usePosting()) {
    const b = buildSave(rec, action, opts);
    state.records.set(b.out.id, b.out);
    emit();
    if (b.create) backend.saveRecord(b.out).catch((e) => toast(`Sync error: ${e.message || e}`, 'bad', 6000));
    else backend.patchRecord(b.out.id, { ...b.changed, rev: b.out.rev, updatedAtClient: b.out.updatedAtClient }, { push: b.h }).catch((e) => toast(`Sync error: ${e.message || e}`, 'bad', 6000));
    if (action !== 'voided' && action !== 'printed') learnFromRecord(b.out);
    return b.out;
  }
  return postWrite(() => {
    const b = buildSave(rec, action, opts);
    return { out: b.out, whs: whsOf(b.prev, b.out), create: b.create, data: b.create ? b.out : { ...b.changed, updatedAtClient: b.out.updatedAtClient }, push: b.create ? null : b.h };
  }, (stored) => { state.records.set(stored.id, stored); if (action !== 'voided' && action !== 'printed') learnFromRecord(stored); }, {
    key: opts.key || rec._op, resume: !!opts.resume,
    // What the user asked to save, for an operation that went through earlier (round 7, N24).
    matches: (stored) => savedMatches(stored, rec, action === 'created' ? null : opts.base || null),
    unsaved: (stored) => unsavedText(stored, rec, action === 'created' ? null : opts.base || null),
    sig: action === 'created' ? sigOf((() => { const o = { ...rec, docNo: clean(rec.docNo) }; for (const k of SERVER_FIELDS) delete o[k]; return o; })()) : null,
  });
}

// The record that would be stored (no side effects): run again on the latest data before every posting try.
function buildSave(rec, action, { base, check } = {}) {
  const now = Date.now();
  const prev = state.records.get(rec.id);
  if (action === 'created') {
    if (prev || deletedIds.has(rec.id)) throw new SaveRefused([tr('This record is already saved. Open it from Records to change it.', 'Chứng từ này đã được lưu. Mở từ Danh sách chứng từ để sửa.')]);
    const out = { ...rec, docNo: clean(rec.docNo), createdAt: rec.createdAt || now, updatedAtClient: now, rev: 1, history: [...(rec.history || []), historyEntry('created')].slice(-50) };
    for (const k of SERVER_FIELDS) delete out[k];
    const errs = check ? check(out) : [];
    if (errs.length) throw new SaveRefused(errs);
    return { out, create: true, prev: null };
  }
  if (!prev || prev.deleted || deletedIds.has(rec.id) || prev.status === 'void') throw new SaveRefused([goneText()]);
  const from = base || prev;
  const changed = {};
  const clash = [];
  for (const k of new Set([...Object.keys(rec), ...Object.keys(from)])) {
    if (NOT_EDITED.includes(k) || same(rec[k], from[k])) continue;
    if (base && !same(prev[k], from[k]) && !same(prev[k], rec[k])) clash.push(k);
    changed[k] = k === 'docNo' ? clean(rec[k]) : rec[k] ?? null;
  }
  if (clash.length) throw new SaveRefused([tr(`Someone changed the same part of this record on another phone (${clash.join(', ')}). Your change was NOT saved: close, open the record again and redo it.`, `Có người đã sửa cùng phần này trên máy khác (${clash.join(', ')}). Thay đổi của bạn CHƯA được lưu: đóng, mở lại chứng từ và làm lại.`)]);
  // Amounts before → after, for the audit trail (ChatGPT round 6, N16): pick list per item, scans per carton.
  const amounts = amountChanges(prev, { ...prev, ...changed });
  // Raising a saved pick list is a supervisor's correction (round 6, N16 recommended default; to confirm with
  // Yohan / Ms Ly). Lowering it, scanning and note edits stay open to everyone.
  // Round 7, N16: removing or replacing the list is a change too (removing it allowed 80 against an approved
  // 20), so ANY change to a saved, non-empty pick list needs a supervisor. The rules refuse the same.
  if (prev.type === 'shipment' && (prev.pick || []).length && 'pick' in changed && !same(prev.pick, changed.pick) && !canSupervise()) {
    const what = (changed.pick || []).length ? amounts.filter((a) => a.what === 'pick').map((a) => `${a.key}: ${a.before} → ${a.after}`).join(', ') : tr('list removed', 'bỏ danh sách');
    throw new SaveRefused([tr(`Only a supervisor can change or remove a saved pick list (${what}). The pick list stays as it was (${prev.pick.map((x) => `${x.code} ${x.qty}`).join(', ')}). Ask a supervisor to make this change.`, `Chỉ giám sát mới được sửa hoặc bỏ danh sách lấy hàng đã lưu (${what}). Danh sách vẫn giữ nguyên (${prev.pick.map((x) => `${x.code} ${x.qty}`).join(', ')}). Nhờ giám sát sửa.`)]);
  }
  // The history names what was changed (review N12: an audit trail when, e.g., a scan moves to another carton).
  const h = historyEntry(action, { ...(Object.keys(changed).length ? { fields: Object.keys(changed).sort() } : {}), ...(amounts.length ? { amounts: amounts.slice(0, 30).map((a) => `${a.what} ${a.key}: ${a.before} → ${a.after}`) } : {}) });
  const out = { ...prev, ...changed, rev: (prev.rev || 0) + 1, updatedAtClient: now, history: [...(prev.history || []), h].slice(-50) };
  const errs = check ? check(out) : [];
  if (errs.length) throw new SaveRefused(errs);
  return { out, create: false, prev, changed, h };
}

// Quantity changes between two versions of a record: pick list per item, scans per carton (0 = not there).
function amountChanges(a, b) {
  const out = [];
  const cmp = (what, x, y) => { for (const k of new Set([...x.keys(), ...y.keys()])) { const p = num(x.get(k)), q = num(y.get(k)); if (p !== q) out.push({ what, key: k, before: p, after: q }); } };
  if (!same(a.pick, b.pick)) cmp('pick', new Map((a.pick || []).map((p) => [p.code, p.qty])), new Map((b.pick || []).map((p) => [p.code, p.qty])));
  if (!same(a.scans, b.scans)) cmp('scan', new Map((a.scans || []).map((x) => [x.cid, x.qty ?? x.full])), new Map((b.scans || []).map((x) => [x.cid, x.qty ?? x.full])));
  return out;
}

// What would stop balancing if this record were voided / restored (review #17, #19): other records that
// touch the same cartons are replayed with the change. Returns [{ rec, errors }].
export function statusProblems(id, status) {
  const all = [...state.records.values()];
  const next = all.map((r) => (r.id === id ? { ...r, status } : r));
  return historyProblems(next, id, all); // restoring also checks the record itself at its place (self)
}

// Records that stop void / restore: those using labels this record created (they would lose their cartons),
// and those whose quantities would stop adding up. A stock count that only LOOKED at a carton never blocks
// (review N10). Checked again inside voidRecord / restoreRecord, not only on the screen.
export function statusBlockers(id, status) {
  const recs = [...(status === 'void' ? dependants([...state.records.values()], id, { direct: true }) : []), ...statusProblems(id, status).map((p) => p.rec)];
  return [...new Map(recs.map((r) => [r.id, r])).values()];
}

export function voidRecord(id, reason) {
  const rec = getRecord(id);
  if (!rec) return;
  needConnection();
  const blocked = () => {
    const dep = statusBlockers(id, 'void');
    if (dep.length) throw new SaveRefused([tr(`Cannot void: it is used by ${dep.map((r) => r.docNo).join(', ')}. Void ${dep.length === 1 ? 'that one' : 'those'} first.`, `Không hủy được: phiếu này được dùng bởi ${dep.map((r) => r.docNo).join(', ')}. Hãy hủy ${dep.length === 1 ? 'phiếu đó' : 'các phiếu đó'} trước.`)]);
  };
  blocked();
  return setStatus(id, { status: 'void', voidReason: reason, voidedAt: Date.now() }, 'voided', blocked);
}

// Void / restore: posted like any stock change (cloud), checked again on the latest data before every try.
function setStatus(id, fields, action, recheck) {
  if (!usePosting()) return patch(id, fields, {}, action);
  return postWrite(() => {
    const rec = getRecord(id);
    if (!rec || rec.deleted) throw new SaveRefused([goneText()]);
    if (rec.status === fields.status) throw new SaveRefused([fields.status === 'void' ? tr('This record is already void.', 'Chứng từ này đã bị hủy.') : tr('This record is already active.', 'Chứng từ này đang có hiệu lực.')]);
    recheck();
    const h = historyEntry(action);
    const out = { ...rec, ...fields, rev: (rec.rev || 0) + 1, updatedAtClient: Date.now(), history: [...(rec.history || []), h].slice(-50) };
    return { out, whs: whsOf(rec), data: { ...fields, updatedAtClient: out.updatedAtClient }, push: h };
  }, (stored) => state.records.set(id, stored));
}

// Permanent delete is switched off (ChatGPT round 6, N21: a delete confirmed on an old screen erased a receipt
// that another phone had restored and shipped from). Records are voided instead and keep their history.
// Old "deleted" markers already on the server are still understood (onRecords).
const deletedIds = new Set();

export function deleteRecord() {
  throw new SaveRefused([tr('Deleting records is switched off. Void the record instead: it stays in the history and can be restored.', 'Đã tắt chức năng xóa chứng từ. Hãy hủy phiếu: phiếu vẫn được giữ trong lịch sử và có thể khôi phục.')]);
}

// Records that no longer add up (two phones offline, review #4, N8, N13), shown in the red banner.
// Recomputed whenever any record changed: every change (this phone, another phone, the server) puts a NEW
// record object in the list, so comparing the objects themselves cannot miss one (review N14; counts,
// revisions and timestamps can repeat when phones work offline).
let conflictRefs = null, conflictList = [];
export function conflicts() {
  const refs = [...state.records.values()];
  if (conflictRefs && refs.length === conflictRefs.length && refs.every((r, i) => r === conflictRefs[i])) return conflictList;
  conflictRefs = refs;
  conflictList = stockConflicts(refs);
  return conflictList;
}

// An unresolved stock problem on this carton (red banner) made by another record than `exceptId`: such a carton
// does not go out until the office resolves it (ChatGPT round 6, N17). → the problem, or null.
export function disputed(cid, exceptId = '') {
  return conflicts().find((x) => x.cid === cid && x.rec.id !== exceptId) || null;
}

export function dismissRefused() {
  state.refused = [];
  try { localStorage.removeItem(REFUSED_KEY); } catch {}
  if (state.sync.error === 'refused') state.sync = { ...state.sync, error: null };
  emit();
}

// Other active records that scanned cartons belonging to this record (they would lose the carton details).
export function recordsUsingCartonsOf(id, opts) {
  return dependants([...state.records.values()], id, opts);
}

export function restoreRecord(id) {
  const rec = getRecord(id);
  if (!rec) return;
  needConnection();
  const blocked = () => {
    const dep = statusBlockers(id, 'active');
    if (dep.length) throw new SaveRefused([tr(`Cannot restore: ${dep.map((r) => r.docNo).join(', ')} would no longer add up. Void that first, or keep this one void.`, `Không khôi phục được: ${dep.map((r) => r.docNo).join(', ')} sẽ không còn khớp. Hủy phiếu đó trước, hoặc giữ phiếu này ở trạng thái hủy.`)]);

    // Restoring is a new take for the dispute check (ChatGPT round 8, N17): a voided shipment does not release a
    // carton that has an unresolved stock problem. Checked again before every posting try.
    const cur = getRecord(id) || rec;
    const disp = disputedTakes(null, { ...cur, status: 'active' });
    if (disp.length) throw new SaveRefused([tr('Cannot restore: ', 'Không khôi phục được: ') + disp.join(' ')]);
    const held = heldTakes(null, { ...cur, status: 'active' });
    if (held.length) throw new SaveRefused([tr('Cannot restore: ', 'Không khôi phục được: ') + held.join(' ')]);
  };
  blocked();
  return setStatus(id, { status: 'active', voidReason: '', voidedAt: null }, 'restored', blocked);
}

// A small update of only some fields (receipt, print counts, void / restore in practice mode).
// Only the named fields are sent (never type or status unless named), so it cannot undo another phone's change.
// Prints add no history line: the count is enough, and the history must not grow without end (review R4).
// opts.wait (receipt, undo receipt; cloud): nothing is shown as done until the SERVER confirms it; the caller
// keeps its draft until then (ChatGPT round 6, N25). Returns a Promise of the record in that case.
export const RECEIPT_WAIT = { ms: 20000 }; // tests shorten it
// Receipt / undo intents still waiting for the server, by record + intent key (round 7, N25): pressing Confirm
// again while the first answer is outstanding waits for that same request instead of sending a second one.
const inflight = new Map();
function patch(id, fields, opts = {}, action) {
  const rec = getRecord(id);
  if (!rec) return null;
  const k = opts.key ? id + '|' + opts.key : '';
  // Already on the server (this phone received it), e.g. retried after the answer was late: nothing to send, but
  // only when the server holds EXACTLY this content (ChatGPT round 8, N25). A count that changed since (a carton
  // scanned after the time-out) is refused with what is confirmed and what is not; the screen keeps the scans
  // and the next confirm is a separate recount.
  // A copy marked _pending is this phone's OWN change that the server has not accepted yet (ChatGPT round 9, N25):
  // it proves nothing. While the first request is still out, the retry waits for that same request (below);
  // without one (e.g. the app was restarted while it was queued), nothing more is sent and nothing is shown as done.
  const fl0 = k && inflight.get(k);
  if (opts.wait && state.mode === 'cloud' && opts.done && opts.done(rec) && rec._pending && !fl0) {
    return Promise.reject(new SaveRefused([tr('This is still waiting to reach the server (sent earlier from this phone). NOTHING is shown as done and nothing more was sent. Check the record in a minute, then confirm again if needed.', 'Việc này vẫn đang chờ đến máy chủ (đã gửi trước đó từ máy này). CHƯA ghi nhận và không gửi thêm. Kiểm tra lại chứng từ sau một phút, rồi xác nhận lại nếu cần.')]));
  }
  if (opts.wait && state.mode === 'cloud' && opts.done && !rec._pending && opts.done(rec)) {
    if (!opts.same || opts.same(rec)) return Promise.resolve(rec);
    return Promise.reject(Object.assign(new SaveRefused([opts.differs ? opts.differs(rec) : tr('An earlier version of this was confirmed, not this one.', 'Một phiên bản trước đã được xác nhận, không phải phiên bản này.')]), { recount: true }));
  }
  // The same intent while its first request is still waiting: shares that request, if the content is the same.
  const fl = k && inflight.get(k);
  if (fl && opts.sig && fl.sig !== opts.sig) return Promise.reject(Object.assign(new SaveRefused([opts.waiting ? opts.waiting(fl) : tr('The first request is still waiting for the server.', 'Yêu cầu đầu tiên vẫn đang chờ máy chủ.')]), { recount: true }));
  const h = opts.noHistory ? null : (fl && fl.h) || historyEntry(action, opts.key ? { key: opts.key } : {});
  const out = { ...rec, ...fields, rev: (rec.rev || 0) + 1, updatedAtClient: Date.now(), history: h ? [...(rec.history || []), h].slice(-50) : rec.history || [] };
  if (opts.inc) { out.printed = { ...(rec.printed || {}) }; for (const k of opts.inc) out.printed[k] = (out.printed[k] || 0) + 1; }
  const send = () => backend.patchRecord(id, { ...fields, rev: out.rev, updatedAtClient: out.updatedAtClient }, { inc: opts.inc || [], push: h });
  if (opts.wait && state.mode === 'cloud') {
    state.posting = (state.posting || 0) + 1; emit();
    let sent = k && inflight.get(k)?.p;
    if (!sent) {
      sent = send();
      if (k) { inflight.set(k, { p: sent, h, sig: opts.sig || '', fields }); sent.then(() => inflight.delete(k), () => inflight.delete(k)); }
    }
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new SaveRefused([tr('The server has not confirmed this yet. NOTHING is shown as done: your scans are kept on this phone. Check the record in a minute, then confirm again if needed.', 'Máy chủ chưa xác nhận. CHƯA ghi nhận: các thùng đã quét vẫn giữ trên máy. Kiểm tra lại chứng từ sau một phút, rồi xác nhận lại nếu cần.')])), RECEIPT_WAIT.ms); });
    const done = Promise.race([sent, late]).then(() => {
      // Confirmed by the server: shown on top of whatever this phone has received meanwhile.
      const cur = getRecord(id) || rec;
      const conf = { ...cur, ...fields, rev: Math.max(num(cur.rev), out.rev), history: h && !(cur.history || []).some((x) => x.at === h.at && x.action === h.action) ? [...(cur.history || []), h].slice(-50) : cur.history || [] };
      state.records.set(id, conf);
      return conf;
    }, (e) => { throw e instanceof SaveRefused ? e : new SaveRefused([tr(`The server refused this (${e.code || e.message || e}). NOTHING was saved; your scans are kept on this phone.`, `Máy chủ từ chối (${e.code || e.message || e}). CHƯA lưu; các thùng đã quét vẫn giữ trên máy.`)]); })
      .finally(() => { clearTimeout(timer); state.posting -= 1; emit(); });
    done.catch(() => {}); // a caller that does not wait must not crash the page; a caller that waits still gets the refusal
    return done;
  }
  state.records.set(id, out);
  emit();
  send().catch((e) => toast(`Sync error: ${e.message || e}`, 'bad', 6000));
  return out;
}

export function markPrinted(id, what) {
  patch(id, { lastPrintedAt: Date.now() }, { inc: [what], noHistory: true }, 'printed');
}

// ── Cartons ─────────────────────────────────────────────────────────────────

export function findCarton(cid) {
  const recId = String(cid).split('-')[0];
  const rec = getRecord(recId);
  if (!rec) return null;
  const carton = findCartonInRecord(rec, cid);
  return carton ? { carton, rec } : { carton: null, rec };
}

// Every record that scanned this carton (transfers / shipments), oldest first.
export function cartonMovements(cid) {
  const out = [];
  for (const r of state.records.values()) {
    if (r.status === 'void') continue;
    if ((r.scans || []).some((s) => s.cid === cid)) out.push(r);
  }
  return out.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
}

export function cartonLocation(cid) {
  const found = findCarton(cid);
  if (!found || !found.carton) return null;
  const moves = cartonMovements(cid);
  const last = moves[moves.length - 1];
  // One truth: the same stock calculation as the Stock page, pick lists and counts (review R2 / #12).
  const now = currentStock([...state.records.values()], { withUsed: true }).find((x) => x.cid === cid);
  if (now) return { wh: now.wh, loc: now.loc || '', opened: !!now.opened, used: now.used || null, rec: last || found.rec };
  const ship = [...moves].reverse().find((m) => m.type === 'shipment');
  if (ship) return { shipped: true, rec: ship };
  if (found.rec.type === 'shipment') return { shipped: true, rec: found.rec, isShippingLabel: true };
  // Not in stock and never shipped: its record is voided or not received yet.
  return { wh: found.rec.toWh, loc: found.carton.location || '', rec: found.rec, notInStock: true };
}

export function allCartonsCount() {
  let n = 0;
  for (const r of state.records.values()) if (r.status !== 'void') for (const l of r.lines || []) n += split(l.qty, l.ppc).count;
  return n;
}

export { recordCartons };

// ── Settings ────────────────────────────────────────────────────────────────

export function saveSettings(partial) {
  state.settings = { ...state.settings, ...partial };
  emit();
  return backend.saveSettings(partial);
}

export function saveDevice(partial) {
  state.device = { ...state.device, ...partial };
  try { localStorage.setItem(DEVICE_KEY, JSON.stringify(state.device)); } catch {}
  emit();
}

// ── Boot ────────────────────────────────────────────────────────────────────

const hooks = {
  onRecords(list) {
    for (const { id, data } of list) {
      noteSeen(data);
      if (data.deleted) { state.records.delete(id); deletedIds.add(id); continue; }
      if (deletedIds.has(id)) continue;
      // Always take what the database sends: Firestore already includes this phone's own unsent changes in it.
      // (A check "keep the local copy if its rev is higher" hid other phones' edits, emulator test 8 Dec 2026.)
      state.records.set(id, { ...data, id });
    }
    emit();
  },
  onItemsMaster(m) {
    master = m || { rows: [] };
    state.itemsMeta = m ? { count: m.count ?? m.rows.length, importedAt: m.importedAt, source: m.source } : null;
    rebuildItems(); emit();
  },
  onItemOverrides(list) {
    for (const ov of list) if (ov && ov.code) overrides.set(ov.code, ov);
    rebuildItems(); emit();
  },
  onSettings(s) {
    state.settings = { ...structuredClone(DEFAULT_SETTINGS), ...(s || {}) };
    state.settings.warehouses = withGroupWarehouses(state.settings.warehouses);
    emit();
  },
  onStatus(s) { state.sync = { ...state.sync, ...s }; emit(); },
  onRefused(w) {
    const rec = state.records.get(w.id);
    state.refused = [...state.refused, { ...w, docNo: rec?.docNo || w.data?.docNo || w.id, type: rec?.type || w.data?.type || '' }];
    try { localStorage.setItem(REFUSED_KEY, JSON.stringify(state.refused)); } catch {}
    // A new record the server refused is not in the shared database: do not count it on this phone either.
    if (w.kind === 'save' && rec && (rec.rev || 0) <= 1) state.records.delete(w.id);
    state.sync = { ...state.sync, error: 'refused' };
    emit();
  },
  onNeedLogin(v) { state.needLogin = v; if (v) state.ready = true; emit(); },
  onUser(u) { state.user = u; emit(); },
  onStaff(st) { state.staff = st; emit(); },
};

export async function init() {
  window.addEventListener('online', () => hooks.onStatus({ online: true }));
  window.addEventListener('offline', () => hooks.onStatus({ online: false }));
  try {
    if (CLOUD) {
      backend = await import('./db/firebase.js');
      await backend.start(CLOUD, hooks, EMULATOR);
    } else {
      backend = await import('./db/local.js');
      await backend.start(hooks);
    }
  } catch (e) {
    console.error(e);
    state.sync = { ...state.sync, error: e.message || String(e) };
  }
  state.ready = true;
  emit();
}

export const signIn = (email, pw) => backend.signIn(email, pw);
export const signOut = () => backend.signOut();
export const listStaff = () => (backend && backend.listStaff ? backend.listStaff() : Promise.resolve([]));
export const saveStaff = (email, data) => backend.saveStaff(email, data);
export const resetDemo = async () => {
  if (!backend.resetDemo) return;
  await backend.resetDemo();
  // Unsaved drafts of this mode go too (practice drafts only, when practising).
  try { for (const k of Object.keys(localStorage)) if (k.startsWith(PRACTICE ? 'ilp.draft.practice.' : 'ilp.draft.')) localStorage.removeItem(k); } catch {}
  location.reload();
};

// ── Receipt confirmation ────────────────────────────────────────────────────

// The receiving warehouse confirms what it counted against a handoff / transfer.
// `key` = this count's intent (kept by the receipt screen with its scans): the same count confirmed twice is sent
// once and recorded once; a later recount gets a new key and is recorded separately (round 7, N25).
// What a count says (who, which cartons, note, marked all), without its time or key: two confirmations are the
// same count only when this is equal (ChatGPT round 8, N25).
export const receiptSig = (rc) => (rc ? JSON.stringify([clean(rc.by), [...(rc.ids || [])].sort(), clean(rc.note), !!rc.markedAll]) : '');
export function confirmReceipt(id, { by, ids, note, markedAll = false, key = '' }) {
  const rec = getRecord(id);
  if (!rec) return null;
  needConnection();
  // Without a key from the screen: the same count (same people, cartons, note) on the same receipt state is the
  // same intent; a recount after a confirmed receipt starts from another state, so it is a new one.
  const k = key || 'r-' + sigOf({ by: clean(by), ids: [...ids].sort(), note: clean(note), markedAll: !!markedAll, on: (rec.receipt && (rec.receipt.key || rec.receipt.at)) || 'none' });
  const receipt = { by: clean(by), at: Date.now(), ids: [...ids], note: clean(note), key: k, ...(markedAll ? { markedAll: true } : {}) };
  const sig = receiptSig(receipt);
  // "1 confirmed, 1 scan still on this phone": what the server has of this count and what it does not.
  const diff = (have) => {
    const got = new Set((have && have.ids) || []);
    const extra = receipt.ids.filter((x) => !got.has(x)).length;
    const n = got.size;
    return tr(`${n} carton(s) confirmed; ${extra ? `${extra} scan(s) still on this phone, NOT confirmed` : 'the names / note / marking on this screen are NOT confirmed'}. Nothing was lost: confirm again to record this as a separate recount.`,
      `${n} thùng đã xác nhận; ${extra ? `${extra} thùng đã quét vẫn trên máy, CHƯA xác nhận` : 'tên / ghi chú / đánh dấu trên màn hình này CHƯA xác nhận'}. Không mất dữ liệu: bấm xác nhận lại để ghi thành một lần đếm lại riêng.`);
  };
  return patch(id, { receipt, receivedBy: rec.receivedBy || clean(by) }, { wait: true, key: k, sig,
    done: (r) => !!(r.receipt && r.receipt.key === k), same: (r) => receiptSig(r.receipt) === sig, differs: (r) => diff(r.receipt),
    waiting: (fl) => tr(`The first count (${((fl.fields.receipt || {}).ids || []).length} carton(s)) is still waiting for the server. This count is different (${receipt.ids.length}): nothing more was sent. Your scans stay on this phone: after the answer, confirm again and it is recorded as a separate recount.`, `Lần đếm đầu (${((fl.fields.receipt || {}).ids || []).length} thùng) vẫn đang chờ máy chủ. Lần này khác (${receipt.ids.length}): không gửi thêm. Các thùng đã quét vẫn trên máy: sau khi có kết quả, bấm xác nhận lại để ghi thành lần đếm lại riêng.`) }, 'received');
}

// Undoing one receipt is one intent (its key follows the receipt it undoes).
export function clearReceipt(id) {
  const rec = getRecord(id);
  if (!rec) return null;
  needConnection();
  const k = 'undo-' + ((rec.receipt && (rec.receipt.key || rec.receipt.at)) || 'none');
  return patch(id, { receipt: null }, { wait: true, key: k, done: (r) => !r.receipt }, 'receipt-cleared');
}

// Business rules: carton split, numbering, totals, packing-list rows and Excel export rows.
// Kept free of UI code so it can be tested on its own (see tests/model.test.html).

import { num, round, fmtNum, clean, norm, normLoc } from './util.js';
import { tr } from './i18n.js';

export const TYPES = ['handoff', 'inbound', 'transfer', 'shipment', 'putaway'];

export const typeName = (t) => ({
  handoff: tr('Production handoff', 'Giao nhận thành phẩm'),
  inbound: tr('Supplier receipt', 'Nhập hàng từ nhà cung cấp'),
  transfer: tr('Warehouse transfer', 'Chuyển kho'),
  shipment: tr('Shipment', 'Xuất hàng'),
  putaway: tr('Put away / move to shelf', 'Xếp hàng lên kệ'),
}[t] || t);

export const typeShort = (t) => ({
  handoff: tr('Handoff', 'Giao nhận'),
  inbound: tr('Supplier receipt', 'Nhập NCC'),
  transfer: tr('Transfer', 'Chuyển kho'),
  shipment: tr('Shipment', 'Xuất hàng'),
  putaway: tr('Put away', 'Xếp kệ'),
  count: tr('Stock count', 'Kiểm kê'),
  opening: tr('Opening stock', 'Tồn đầu kỳ'),
  issue: tr('Issue to Production', 'Xuất cho sản xuất'),
  return: tr('Return from Production', 'Trả về từ sản xuất'),
}[t] || t);

// What a record is, for lists and titles: a stock count is a put-away with count: true, opening stock
// (existing stock labelled once, 30 Dec 2026) is a supplier receipt with opening: true. No new record
// types, so the Firestore rules stay the same.
// Raw materials (workflow 6, Vietnam only) are transfers with issue: true (warehouse → Production, with
// Production's request number "GR nn.yyyy") or ret: true (Production → warehouse, the leftovers).
export const recKind = (r) => (r.count ? 'count' : r.opening ? 'opening' : r.issue ? 'issue' : r.ret ? 'return' : r.type);
export const OPENING_SUPPLIER = 'Opening stock';

export const UNITS = [
  { code: 'piece', en: 'pcs', vi: 'cái' },
  { code: 'box', en: 'box', vi: 'hộp' },
  { code: 'set', en: 'set', vi: 'bộ' },
  { code: 'roll', en: 'roll', vi: 'cuộn' },
  { code: 'sheet', en: 'sheet', vi: 'tờ' },
  { code: 'ream', en: 'ream', vi: 'ram' },
  { code: 'pair', en: 'pair', vi: 'đôi' },
  { code: 'kg', en: 'kg', vi: 'kg' },
  { code: 'litre', en: 'litre', vi: 'lít' },
];

export function unitLabel(code) {
  const u = UNITS.find((x) => x.code === code);
  return u ? tr(u.en, u.vi) : (code || '');
}

// Work orders are typed many ways ("10131", "wo10131", "WO 10131") — show them one way.
export function fmtWO(wo) {
  const s = clean(wo);
  if (!s) return '';
  const m = s.match(/^w\.?o\.?\s*(.*)$/i);
  if (m) return 'WO' + m[1].replace(/\s+/g, '');
  // Work orders from the production plan already carry their own prefix (e.g. IN0010211): keep them as they are.
  if (/^[a-z]/i.test(s)) return s.replace(/\s+/g, '').toUpperCase();
  return 'WO' + s.replace(/\s+/g, '');
}

// ── Cartons ─────────────────────────────────────────────────────────────────

// Quantity + pieces per carton → full cartons + one partial carton.
// 3440 @ 100 → 34 full + 40 partial  (paper notation "34T(100) + 1T(40)")
export function split(qty, ppc) {
  qty = num(qty); ppc = num(ppc);
  if (!(qty > 0) || !(ppc > 0)) return { full: 0, partial: 0, count: 0 };
  // Whole thousandths, so 2999.999 at 3000 per carton is one odd carton of 2999.999, never a full one (review #15).
  const Q = Math.round(qty * 1000), P = Math.round(ppc * 1000);
  if (!(P > 0)) return { full: 0, partial: 0, count: 0 };
  const full = Math.floor(Q / P);
  const partial = (Q - full * P) / 1000;
  return { full, partial, count: full + (partial > 0 ? 1 : 0) };
}

export function notation(qty, ppc) {
  const { full, partial } = split(qty, ppc);
  if (!full && !partial) return '';
  const parts = [];
  if (full) parts.push(`${full}T(${fmtNum(num(ppc), num(ppc) % 1 ? 2 : 0)})`);
  if (partial) parts.push(`1T(${fmtNum(partial, partial % 1 ? 2 : 0)})`);
  return parts.join(' + ');
}

// The way the floor writes it on the carton: "4×25=100" per carton, "20T=2000" total, "1T=72" odd carton.
const plain = (n) => String(round(num(n), 3));

export function perCartonNotation(ppc, bundle) {
  ppc = num(ppc); bundle = num(bundle);
  if (!(ppc > 0)) return '';
  return bundle > 0 && bundle < ppc && Number.isInteger(round(ppc / bundle, 6)) ? `${round(ppc / bundle, 6)}×${plain(bundle)}=${plain(ppc)}` : plain(ppc);
}

export function handNotation(qty, ppc) {
  const { full, partial } = split(qty, ppc);
  return {
    total: full ? `${full}T=${plain(full * num(ppc))}` : '',
    odd: partial ? `1T=${plain(partial)}` : '',
    grand: full || partial ? plain(num(qty)) : '',
  };
}

export const FSC = [
  { code: '100', label: 'FSC 100%' },
  { code: 'mix', label: 'FSC Mix Credit' },
  { code: 'recycled', label: 'FSC Recycled' },
  { code: 'none', label: 'Non FSC' },
];

export const cartonId = (recId, ln, seq) => `${recId}-${ln}-${seq}`;

// Cartons created by this record's own lines (production labels for handoff/transfer,
// shipping labels for shipments). Scanned cartons are not included — they already have labels.
export function recordCartons(rec) {
  const out = [];
  for (const line of rec.lines || []) {
    const { full, partial, count } = split(line.qty, line.ppc);
    for (let i = 1; i <= count; i++) {
      const isPartial = i > full;
      out.push({
        id: cartonId(rec.id, line.ln, i),
        recId: rec.id, ln: line.ln, seq: i,
        qty: isPartial ? partial : num(line.ppc),
        isPartial, lineN: i, lineOf: count,
        code: line.code, ref: line.ref, desc: line.desc, unit: line.unit || 'piece',
        wo: line.wo, po: line.po,
        nw: isPartial ? num(line.pnw) : num(line.nw),
        gw: isPartial ? num(line.pgw) : num(line.gw),
        l: num(line.l), w: num(line.w), h: num(line.h),
        fsc: line.fsc || '', perCarton: perCartonNotation(line.ppc, line.bundle),
        lineQty: num(line.qty), lineNotation: handNotation(line.qty, line.ppc),
        shipDate: rec.shipDate || rec.date,
        pallet: cartonPallet(line, i), location: line.location || '', entity: line.entity || '',
        supplierCode: line.supplierCode || '', supplierName: line.supplierName || '', stockInDate: line.stockInDate || '',
      });
    }
  }
  // Shipments and supplier receipts number cartons across the whole packing list (1…N; for shipments
  // repacked cartons first, then the scanned production cartons); production slips per line.
  const across = rec.type === 'shipment' || rec.type === 'inbound';
  // Source cartons emptied into new shipping cartons (repack) are not on the packing list (ChatGPT round 8, N29).
  const scannedCount = rec.type === 'shipment' ? (rec.scans || []).filter((s) => !s.repack).length : 0;
  out.forEach((c, i) => {
    if (across) { c.n = i + 1; c.of = out.length + scannedCount; }
    else { c.n = c.lineN; c.of = c.lineOf; }
    c.docNo = rec.docNo; c.date = rec.date; c.type = rec.type;
    c.extraRef = across ? c.po : fmtWO(c.wo);
  });
  // Each new shipping carton names the source cartons its pieces came from (ChatGPT round 8, N29).
  if (rec.type === 'shipment' && out.length) {
    const queue = new Map();
    for (const x of rec.scans || []) {
      if (!x.repack) continue;
      const k = x.code + '|' + (x.unit || 'piece');
      if (!queue.has(k)) queue.set(k, []);
      queue.get(k).push({ cid: x.cid, left: scanQty(x) });
    }
    for (const c of out) {
      const q = queue.get(c.code + '|' + c.unit) || [];
      let need = num(c.qty);
      c.from = [];
      while (need > 1e-9 && q.length) {
        const take = Math.min(need, q[0].left);
        c.from.push({ cid: q[0].cid, qty: round(take, 3) });
        need = round(need - take, 3); q[0].left = round(q[0].left - take, 3);
        if (q[0].left <= 1e-9) q.shift();
      }
    }
  }
  return out;
}

// ── Repacking on a shipment (ChatGPT round 8, N29) ──────────────────────────
// A shipment may repack goods into new shipping cartons (its lines, with new labels). Every piece in them must come
// from a carton scanned in the same shipment and marked "repack": that scan is what leaves stock, once; the new
// cartons are only what the customer receives. Per item and unit, the new cartons hold exactly what was taken
// from the repack sources. Cartons not marked repack ship as they are, with their own label.
const scanQty = (x) => (x.qty === undefined || x.qty === null || x.qty === '' ? num(x.full) : num(x.qty));
export function repackBalance(rec) {
  const by = new Map();
  const at = (code, unit) => { const k = clean(code).toUpperCase() + '|' + (unit || 'piece'); if (!by.has(k)) by.set(k, { code: clean(code).toUpperCase(), unit: unit || 'piece', packed: 0, taken: 0 }); return by.get(k); };
  if (rec.type !== 'shipment') return [];
  for (const l of rec.lines || []) if (clean(l.code) || num(l.qty)) { const b = at(l.code, l.unit); b.packed = round(b.packed + num(l.qty), 3); }
  for (const x of rec.scans || []) if (x.repack) { const b = at(x.code, x.unit); b.taken = round(b.taken + scanQty(x), 3); }
  return [...by.values()];
}
export function repackProblems(rec) {
  const errs = [];
  const fq = (v) => fmtNum(v, v % 1 ? 3 : 0);
  for (const b of repackBalance(rec)) {
    const u = unitLabel(b.unit);
    if (b.packed > 0 && !(b.taken > 0)) errs.push(tr(`Repacked ${b.code}: ${fq(b.packed)} ${u} in new cartons, but no scanned carton is marked "Repack". Scan the cartons the goods were taken from and tick "Repack" on them (every piece must come from a scanned carton).`, `Đóng lại ${b.code}: ${fq(b.packed)} ${u} trong thùng mới, nhưng chưa có thùng nào được đánh dấu "Đóng lại". Quét các thùng đã lấy hàng ra và đánh dấu "Đóng lại" (mỗi sản phẩm phải lấy từ một thùng đã quét).`));
    else if (b.taken > 0 && !(b.packed > 0)) errs.push(tr(`${b.code}: ${fq(b.taken)} ${u} taken from cartons marked "Repack", but no new cartons entered. Add the new cartons, or untick "Repack" if the cartons ship as they are.`, `${b.code}: ${fq(b.taken)} ${u} lấy từ thùng đánh dấu "Đóng lại", nhưng chưa nhập thùng mới. Thêm thùng mới, hoặc bỏ đánh dấu "Đóng lại" nếu xuất nguyên thùng.`));
    else if (Math.abs(b.packed - b.taken) > 1e-9) errs.push(tr(`Repacked ${b.code}: the new cartons hold ${fq(b.packed)} ${u}, but ${fq(b.taken)} ${u} was taken from the cartons marked "Repack". They must be the same.`, `Đóng lại ${b.code}: thùng mới có ${fq(b.packed)} ${u}, nhưng lấy ra ${fq(b.taken)} ${u} từ các thùng đánh dấu "Đóng lại". Hai số phải bằng nhau.`));
  }
  return errs;
}

// Pallet of carton `seq` on a line. Supplier packing lists give "Pallet No" as "13" or a range "1-12"
// plus "boxes/Pallet" (e.g. 50): carton 51 is then on pallet 2.
export function cartonPallet(line, seq) {
  const p = clean(line.pallet);
  if (!p) return '';
  const m = p.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (!m) return p;
  const from = +m[1], to = +m[2], per = num(line.perPallet);
  if (!(per > 0)) return p;
  return String(Math.min(to, from + Math.floor((seq - 1) / per)));
}

export function findCartonInRecord(rec, cid) {
  return recordCartons(rec).find((c) => c.id === cid) || null;
}

// ── Lines incl. scanned cartons (transfers / shipments built by scanning) ───

// Scanned cartons grouped into lines: one group per item + carton size.
// Part of an opened carton (shipment "Taken" < what was inside): its weights in proportion to the
// pieces taken, because the carton's own weights are for a full carton.
export function scanWeights(s) {
  const part = num(s.full) > 0 && num(s.qty) < num(s.full) ? num(s.qty) / num(s.full) : 1;
  return part < 1 ? { ...s, nw: s.nw ? round(num(s.nw) * part, 2) : s.nw, gw: s.gw ? round(num(s.gw) * part, 2) : s.gw } : s;
}

// `all`: also the source cartons emptied into new cartons (repack); without it, only the cartons that ship as they are.
export function scanGroups(rec, { all = false } = {}) {
  const groups = new Map();
  for (const s0 of rec.scans || []) {
    if (s0.repack && !all && rec.type === 'shipment') continue;
    const s = scanWeights(s0);
    const k = [s.code, s.qty, s.nw || '', s.gw || '', s.l || '', s.w || '', s.h || ''].join('|');
    if (!groups.has(k)) {
      groups.set(k, { code: s.code, ref: s.ref, desc: s.desc, unit: s.unit, qtyPer: num(s.qty), cartons: 0, qty: 0, ids: [],
        nw: num(s.nw), gw: num(s.gw), l: num(s.l), w: num(s.w), h: num(s.h), po: (rec.scanPo || {})[s.code] || '' });
    }
    const g = groups.get(k);
    g.cartons += 1; g.qty += num(s.qty); g.ids.push(s.cid);
  }
  return [...groups.values()].sort((a, b) => a.code.localeCompare(b.code) || b.qtyPer - a.qtyPer);
}

// ── Pick list (pick up) ─────────────────────────────────────────────────────
// A shipment can carry the customer's delivery packing list as `rec.pick` (what must go out).
// The warehouse scans cartons against it; this compares what was scanned with what was asked.

export function pickFromLines(lines) {
  const by = new Map();
  for (const l of lines) {
    const k = l.code;
    const p = by.get(k) || { code: l.code, ref: l.ref || '', desc: l.desc || '', po: l.po || '', etd: l.etd || '', qty: 0, cartons: 0, ppc: num(l.ppc) || '' };
    p.qty = round(p.qty + num(l.qty), 3);
    p.cartons += split(l.qty, l.ppc).count;
    if (l.po && !p.po.split(', ').includes(l.po)) p.po = p.po ? `${p.po}, ${l.po}` : l.po;
    if (l.etd && (!p.etd || l.etd < p.etd)) p.etd = l.etd;
    if (p.ppc !== num(l.ppc)) p.ppc = '';
    by.set(k, p);
  }
  return [...by.values()];
}

// [{ code, ref, desc, po, qty, cartons, gotQty, gotCartons, status: 'todo' | 'part' | 'done' | 'over' }] + extra codes not asked for.
export function pickProgress(rec) {
  const got = new Map();
  for (const s of rec.scans || []) {
    const g = got.get(s.code) || { qty: 0, cartons: 0 };
    g.qty = round(g.qty + num(s.qty), 3); g.cartons += 1;
    got.set(s.code, g);
  }
  const rows = (rec.pick || []).map((p) => {
    const g = got.get(p.code) || { qty: 0, cartons: 0 };
    const status = !g.qty ? 'todo' : g.qty < p.qty ? 'part' : g.qty > p.qty ? 'over' : 'done';
    return { ...p, gotQty: g.qty, gotCartons: g.cartons, status };
  });
  const asked = new Set(rows.map((r) => r.code));
  const extra = [...got.entries()].filter(([c]) => !asked.has(c)).map(([code, g]) => ({ code, gotQty: g.qty, gotCartons: g.cartons }));
  const sum = (f) => rows.reduce((a, r) => a + r[f], 0);
  return { rows, extra, qty: round(sum('qty'), 3), gotQty: round(sum('gotQty'), 3), cartons: sum('cartons'), gotCartons: sum('gotCartons'),
    complete: rows.length > 0 && rows.every((r) => r.status === 'done') && !extra.length };
}

// ── Totals ──────────────────────────────────────────────────────────────────

export function lineWeights(line) {
  const { full, partial, count } = split(line.qty, line.ppc);
  const cbmOne = (num(line.l) * num(line.w) * num(line.h)) / 1e6;
  return {
    full, partial, count,
    nw: full * num(line.nw) + (partial > 0 ? num(line.pnw) : 0),
    gw: full * num(line.gw) + (partial > 0 ? num(line.pgw) : 0),
    cbm: cbmOne * count,
  };
}

export function totals(rec) {
  let qty = 0, cartons = 0, nw = 0, gw = 0, cbm = 0;
  const units = new Set();
  const byUnit = {};
  const addU = (u, q) => { byUnit[u] = round((byUnit[u] || 0) + num(q), 3); };
  for (const line of rec.lines || []) {
    const w = lineWeights(line);
    qty += num(line.qty); cartons += w.count; nw += w.nw; gw += w.gw; cbm += w.cbm;
    units.add(line.unit || 'piece'); addU(line.unit || 'piece', line.qty);
  }
  for (const s0 of rec.scans || []) {
    if (rec.type === 'handoff') continue;
    if (rec.type === 'shipment' && s0.repack) continue; // its pieces are in the new cartons (lines)
    const s = scanWeights(s0);
    qty += num(s.qty); cartons += 1; units.add(s.unit || 'piece'); addU(s.unit || 'piece', s.qty);
    nw += num(s.nw); gw += num(s.gw); cbm += (num(s.l) * num(s.w) * num(s.h)) / 1e6;
  }
  return {
    qty: round(qty, 3), cartons, nw: round(nw, 2), gw: round(gw, 2), cbm: round(cbm, 3),
    unit: units.size === 1 ? [...units][0] : '', byUnit, lines: (rec.lines || []).length, scanned: (rec.scans || []).length,
  };
}

// Quantities of different units are never added together: "100 kg + 200 pcs" (raw materials mix
// kg, rolls and sheets). `byUnit` = { unit: qty } from totals(); several records can be merged first.
export function qtyText(byUnit) {
  const e = Object.entries(byUnit || {}).filter(([, q]) => num(q));
  if (!e.length) return '0';
  return e.map(([u, q]) => `${fmtNum(q, q % 1 ? 2 : 0)} ${unitLabel(u)}`).join(' + ');
}
export const mergeUnits = (list) => list.reduce((a, b) => { for (const [u, q] of Object.entries(b || {})) a[u] = round((a[u] || 0) + num(q), 3); return a; }, {});

// ── Packing list rows (match the existing Idea L Pack packing list) ─────────

export function packingRows(rec) {
  const rows = [];
  let n = 0;
  for (const line of rec.lines || []) {
    const { full, partial } = split(line.qty, line.ppc);
    const cbmOne = (num(line.l) * num(line.w) * num(line.h)) / 1e6;
    const base = {
      po: line.po, ref: line.ref, code: line.code, desc: line.desc,
      l: num(line.l), w: num(line.w), h: num(line.h),
      printDate: line.printDate, packDate: line.packDate, unit: line.unit,
    };
    if (full > 0) {
      const from = n + 1; n += full;
      rows.push({ ...base, cartonNo: full > 1 ? `${from}-${n}` : `${from}`, qty: full * num(line.ppc), uoms: full, perUom: num(line.ppc),
        nw: num(line.nw), gw: num(line.gw), tnw: round(full * num(line.nw), 2), tgw: round(full * num(line.gw), 2), cbm: round(cbmOne * full, 3) });
    }
    if (partial > 0) {
      n += 1;
      rows.push({ ...base, cartonNo: `${n}`, qty: partial, uoms: 1, perUom: partial,
        nw: num(line.pnw), gw: num(line.pgw), tnw: round(num(line.pnw), 2), tgw: round(num(line.pgw), 2), cbm: round(cbmOne, 3) });
    }
    if (!(num(line.ppc) > 0) && num(line.qty) > 0) {
      rows.push({ ...base, cartonNo: '', qty: num(line.qty), uoms: '', perUom: '', nw: '', gw: '', tnw: '', tgw: '', cbm: '' });
    }
  }
  // Production cartons shipped as they are (scanned) keep their own labels.
  for (const g of rec.type === 'shipment' ? scanGroups(rec) : []) {
    const from = n + 1; n += g.cartons;
    const cbmOne = (g.l * g.w * g.h) / 1e6;
    rows.push({ po: g.po, ref: g.ref, code: g.code, desc: g.desc, l: g.l, w: g.w, h: g.h, printDate: '', packDate: '', unit: g.unit, scanned: true,
      cartonNo: g.cartons > 1 ? `${from}-${n}` : `${from}`, qty: g.qty, uoms: g.cartons, perUom: g.qtyPer,
      nw: g.nw || '', gw: g.gw || '', tnw: g.nw ? round(g.cartons * g.nw, 2) : '', tgw: g.gw ? round(g.cartons * g.gw, 2) : '', cbm: cbmOne ? round(cbmOne * g.cartons, 3) : '' });
  }
  return rows;
}

// ── Receipt confirmation (warehouse counts what production handed over) ─────

// Raw materials to / from Production: the scan itself is the handover, no separate receipt.
export const hasReceipt = (rec) => !rec.issue && !rec.ret && (rec.type === 'handoff' || rec.type === 'transfer' || rec.type === 'inbound');

export function expectedCartonIds(rec) {
  return [...recordCartons(rec).map((c) => c.id), ...(rec.scans || []).map((s) => s.cid)];
}

// { status: 'pending' | 'received', expected, counted, missing, by, at }
export function receiptState(rec) {
  const expected = expectedCartonIds(rec);
  const r = rec.receipt;
  if (!r) return { status: 'pending', expected: expected.length, counted: 0, missing: expected.length };
  const got = new Set(r.ids || []);
  const missing = expected.filter((id) => !got.has(id)).length;
  return { status: 'received', expected: expected.length, counted: expected.length - missing, missing, by: r.by || '', at: r.at || 0 };
}

// WHICH cartons are not counted on this record's receipt (Ms Ly, 10 Dec 2026: "the supplier sent only 9: the
// warehouse has to know it when receiving, not at ship-out"). `ids` = the counted carton IDs (default: those on the
// saved receipt; the receipt window passes what is scanned so far). Each carton as its sticker says it (number n of N,
// item, quantity, PO), plus one line per item + unit: how many cartons, which numbers, how much.
// → { cartons: [{ id, n, of, code, ref, desc, qty, unit, po }], items: [{ code, ref, desc, unit, cartons, qty, nos }] }
export function missingCartons(rec, ids = (rec.receipt && rec.receipt.ids) || []) {
  const got = new Set(ids);
  const own = recordCartons(rec).map((c) => ({ id: c.id, n: c.n, of: c.of, code: c.code, ref: c.ref || '', desc: c.desc || '', qty: num(c.qty), unit: c.unit || 'piece', po: clean(c.po) || (rec.type === 'inbound' ? clean(rec.extRef) : '') }));
  const scanned = (rec.scans || []).map((s) => ({ id: s.cid, n: null, of: null, code: s.code, ref: s.ref || '', desc: s.desc || '', qty: scanQty(s), unit: s.unit || 'piece', po: clean(s.po) }));
  const cartons = [...own, ...scanned].filter((c) => !got.has(c.id));
  const by = new Map();
  for (const c of cartons) {
    const k = c.code + '|' + c.unit;
    const g = by.get(k) || { code: c.code, ref: c.ref, desc: c.desc, unit: c.unit, cartons: 0, qty: 0, list: [] };
    g.cartons += 1; g.qty = round(g.qty + c.qty, 3); g.list.push(c.n ?? c.id);
    by.set(k, g);
  }
  // Carton numbers as on the stickers, runs shortened: 3, 7–9. Scanned cartons (no number on this record) by ID.
  const nos = (list) => {
    const n = list.filter((x) => typeof x === 'number').sort((a, b) => a - b), out = [];
    for (let i = 0; i < n.length; i++) { let j = i; while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++; out.push(j > i + 1 ? `${n[i]}–${n[j]}` : j === i + 1 ? `${n[i]}, ${n[j]}` : `${n[i]}`); i = j; }
    return [...out, ...list.filter((x) => typeof x !== 'number')].join(', ');
  };
  return { cartons, items: [...by.values()].map(({ list, ...g }) => ({ ...g, nos: nos(list) })) };
}

// ── Excel export rows ───────────────────────────────────────────────────────
// Two layouts exist in the stock workbooks today:
//   'print'   → STOCK REPORT Print, sheet "PRINT"
//   'trading' → STOCK REPORT Trading, sheet "In-out detail"
// Header text is copied exactly (including "INTERAL CODE") so columns line up when pasted.

export const LAYOUTS = {
  // The real PRINT sheet keeps Description empty and has an unlabelled 10th column with the PNK / PXK number.
  print: ['SKU', 'Customer ref', 'Description', 'Quantity', 'UOM', 'Status', 'Date', 'Shipping Docs', 'Remark', 'PNK / PXK'],
  trading: ['PACKING NO/ INVOICE No', 'REFERENCE', 'INTERAL CODE', 'SHIPPED QTY', 'CARTONS', 'STATUS', 'Date ', 'CUSTOMER', 'DELIVERY NOTED NUMBER'],
};

function groupsForLine(line) {
  const { full, partial } = split(line.qty, line.ppc);
  const g = [];
  if (full > 0) g.push({ qty: full * num(line.ppc), cartons: full });
  if (partial > 0) g.push({ qty: partial, cartons: 1 });
  if (!g.length && num(line.qty) > 0) g.push({ qty: num(line.qty), cartons: '' });
  return g;
}

// Everything that moved, as { code, ref, desc, unit, qty, cartons, wo } groups.
function movedGroups(rec, { perLine = false } = {}) {
  const out = [];
  // A shipment's stock leaves through its scans only: repacked lines are made from scanned source cartons, so they
  // are never a second movement (ChatGPT round 8, N29).
  for (const line of rec.type === 'shipment' ? [] : rec.lines || []) {
    if (perLine) {
      const { count } = split(line.qty, line.ppc);
      if (num(line.qty) > 0) out.push({ ...line, qty: num(line.qty), cartons: count || '' });
    } else {
      for (const g of groupsForLine(line)) out.push({ ...line, qty: g.qty, cartons: g.cartons });
    }
  }
  for (const g of scanGroups(rec, { all: true })) out.push({ code: g.code, ref: g.ref, desc: g.desc, unit: g.unit, qty: g.qty, cartons: g.cartons });
  return out;
}

export function warehouse(settings, code) {
  return (settings.warehouses || []).find((w) => w.code === code) || { code, name: code, vi: code, short: String(code || '').toLowerCase(), layout: 'print' };
}

// Returns [{ wh, direction, layout, header, rows }] — one block per warehouse sheet to update.
// `exc` = exceptionMap(movementExceptions(ALL records)): quantities the stock replay did not accept are left out
// (they are listed separately), so the stock report never gets more than the stock screen (review N23).
export function movementBlocks(rec0, settings, exc = null) {
  const rec = acceptedRecord(rec0, exc);
  const from = warehouse(settings, rec.fromWh);
  const to = warehouse(settings, rec.toWh);
  const blocks = [];
  // Opening stock is already in the stock reports: labelling it is not a movement.
  if (rec.opening) return blocks;
  const row = (layout, dir, g, docs, remark, invoice, noteNo) => {
    const signed = dir === 'out' ? -g.qty : g.qty;
    if (layout === 'trading') return [invoice || '', g.ref || '', g.code, signed, g.cartons, dir, rec.date, docs, noteNo || ''];
    return [g.code, g.ref || '', '', signed, g.unit || 'piece', dir === 'in' ? 'In' : 'out', rec.date, docs, remark || '', noteNo || ''];
  };
  if (rec.type === 'handoff') {
    const rows = movedGroups(rec, { perLine: true }).map((g) => row(to.layout, 'in', g, 'Nhận thành phẩm', fmtWO(g.wo), '', rec.noteNo));
    blocks.push({ wh: to, direction: 'in', layout: to.layout, header: LAYOUTS[to.layout], rows });
  } else if (rec.type === 'putaway') {
    return blocks; // moving inside a warehouse changes no stock totals
  } else if (rec.type === 'inbound') {
    const rows = movedGroups(rec, { perLine: true }).map((g) => row(to.layout, 'in', g, rec.supplier || 'supplier', g.po || rec.extRef || '', rec.docNo, rec.noteNo));
    blocks.push({ wh: to, direction: 'in', layout: to.layout, header: LAYOUTS[to.layout], rows });
  } else if (rec.type === 'transfer' && (rec.issue || rec.ret)) {
    // Raw materials: only the warehouse side goes in the stock report (Production keeps no stock report).
    // "Shipping Docs" = Production's request number (GR nn.yyyy), as in the Raw Material report.
    const wh = rec.issue ? from : to;
    const dir = rec.issue ? 'out' : 'in';
    const docs = rec.reqNo || (rec.issue ? 'for production' : 'return from production');
    blocks.push({ wh, direction: dir, layout: wh.layout, header: LAYOUTS[wh.layout],
      rows: movedGroups(rec).map((g) => row(wh.layout, dir, g, docs, rec.issue ? 'for production' : 'return from production', rec.reqNo, rec.issue ? rec.outNoteNo : rec.noteNo)) });
  } else if (rec.type === 'transfer') {
    const groups = movedGroups(rec);
    blocks.push({ wh: from, direction: 'out', layout: from.layout, header: LAYOUTS[from.layout],
      rows: groups.map((g) => row(from.layout, 'out', g, `transfer to ${to.short}`, '', rec.extRef, rec.outNoteNo)) });
    blocks.push({ wh: to, direction: 'in', layout: to.layout, header: LAYOUTS[to.layout],
      rows: groups.map((g) => row(to.layout, 'in', g, `transfer from ${from.short}`, '', rec.extRef, rec.noteNo)) });
  } else if (rec.type === 'shipment') {
    const groups = movedGroups(rec);
    blocks.push({ wh: from, direction: 'out', layout: from.layout, header: LAYOUTS[from.layout],
      rows: groups.map((g) => row(from.layout, 'out', g, rec.customer || '', rec.docNo, rec.docNo, rec.noteNo)) });
  }
  return blocks;
}

// ── Validation ──────────────────────────────────────────────────────────────

export function validate(rec, { docNoTaken, count, whCodes } = {}) {
  const errors = [];
  const req = (cond, en, vi) => { if (!cond) errors.push(tr(en, vi)); };
  req(clean(rec.docNo), 'Document number is required.', 'Cần nhập số phiếu.');
  if (clean(rec.docNo) && docNoTaken) req(!docNoTaken, `Number ${rec.docNo} is already used by another ${typeShort(rec.type).toLowerCase()}.`, `Số ${rec.docNo} đã được dùng cho phiếu khác.`);
  req(rec.date, 'Date is required.', 'Cần nhập ngày.');
  if (rec.type === 'shipment') req(clean(rec.customer), 'Customer is required.', 'Cần nhập khách hàng.');
  // Only warehouses the group really has (review #38), for every kind of record.
  if (whCodes) for (const w of [rec.fromWh, rec.toWh]) if (w && !whCodes.includes(w)) errors.push(tr(`Unknown warehouse "${w}".`, `Kho "${w}" không tồn tại.`));
  // Raw materials always go to Production and come back from it (review #38).
  if (rec.issue) req(rec.toWh === 'PRO', 'Raw materials are issued to Production (PRO).', 'Nguyên vật liệu chỉ xuất cho sản xuất (PRO).');
  if (rec.ret) req(rec.fromWh === 'PRO', 'Leftovers come back from Production (PRO).', 'Hàng thừa chỉ trả về từ sản xuất (PRO).');
  if (rec.type === 'putaway') {
    req(normLoc(rec.loc), 'Location is required.', 'Cần nhập vị trí.');
    req(rec.toWh, 'Warehouse is required.', 'Cần chọn kho.');
    // A stock count may find an empty shelf (every expected carton missing).
    if (!count && !rec.count) req((rec.scans || []).length, 'Scan at least one carton.', 'Cần quét ít nhất một thùng.');
    return errors;
  }
  if (rec.issue) req(clean(rec.reqNo), 'Request number (GR) is required.', 'Cần nhập số phiếu yêu cầu (GR).');
  // Leftovers go back against the GR they were given out under (review N6): without it the room would be pooled.
  if (rec.ret) req(clean(rec.reqNo), 'GR number of the issue is required (the request the goods were given out under).', 'Cần nhập số GR của phiếu xuất (phiếu yêu cầu đã xuất hàng).');
  if (rec.type === 'inbound') { if (!rec.opening) req(clean(rec.supplier), 'Supplier is required.', 'Cần nhập nhà cung cấp.'); req(rec.toWh, 'Receiving warehouse is required.', 'Cần chọn kho nhận.'); }
  else if (rec.type === 'shipment') req(rec.fromWh || !(rec.scans || []).length, 'Choose the warehouse the goods leave from.', 'Cần chọn kho xuất hàng.');
  else {
    // Both ends are needed (review #38): a transfer to an empty warehouse would lose the cartons.
    req(rec.fromWh && rec.toWh, 'Choose both warehouses (from and to).', 'Cần chọn cả kho đi và kho đến.');
    req(rec.fromWh !== rec.toWh, 'From and To must be different.', 'Nơi giao và nơi nhận phải khác nhau.');
  }
  // A carton taken out with a quantity of 0 (field left empty) takes nothing; ask for the real amount (review #5).
  if (rec.type === 'shipment' || rec.issue || rec.ret) {
    for (const s of rec.scans || []) {
      if (s.qty === undefined || s.qty === null) continue; // old scans: whole carton
      if (!(num(s.qty) > 0)) errors.push(tr(`Carton ${s.cid}: enter the quantity (more than 0), or remove the scan.`, `Thùng ${s.cid}: nhập số lượng (lớn hơn 0), hoặc xóa thùng đã quét.`));
      else if (Math.abs(round(num(s.qty), 3) - num(s.qty)) > 1e-9) errors.push(tr(`Carton ${s.cid}: use at most 3 decimals.`, `Thùng ${s.cid}: tối đa 3 chữ số thập phân.`));
      else if (num(s.full) > 0 && num(s.qty) > num(s.full)) errors.push(tr(`Carton ${s.cid}: ${s.qty} is more than it can take (${s.full}).`, `Thùng ${s.cid}: ${s.qty} nhiều hơn mức cho phép (${s.full}).`));
    }
  }
  const lines = rec.lines || [];
  req(lines.length || (rec.scans || []).length || (rec.type === 'shipment' && (rec.pick || []).length), 'Add at least one item.', 'Cần thêm ít nhất một mã hàng.');
  lines.forEach((l, i) => {
    const n = i + 1;
    req(clean(l.code), `Line ${n}: item code is required.`, `Dòng ${n}: cần nhập mã hàng.`);
    req(num(l.qty) > 0, `Line ${n}: quantity must be more than 0.`, `Dòng ${n}: số lượng phải lớn hơn 0.`);
    if (num(l.ppc) < 0) errors.push(tr(`Line ${n}: pcs per carton cannot be negative.`, `Dòng ${n}: số lượng/thùng không được âm.`));
    // No pcs per carton = no stickers, yet the quantity would still count (review #15).
    else if (num(l.qty) > 0 && !(num(l.ppc) > 0)) errors.push(tr(`Line ${n}: pcs per carton is required (or use "1 sticker for the whole line").`, `Dòng ${n}: cần nhập số lượng/thùng (hoặc chọn "1 nhãn cho cả dòng").`));
    // At most 3 decimals, and the stickers must add up to the line quantity (review #15).
    else if (num(l.qty) > 0) {
      const dec = (v) => Math.abs(round(num(v), 3) - num(v)) > 1e-9;
      if (dec(l.qty) || dec(l.ppc)) errors.push(tr(`Line ${n}: use at most 3 decimals.`, `Dòng ${n}: tối đa 3 chữ số thập phân.`));
      else if (split(l.qty, l.ppc).count < 1) errors.push(tr(`Line ${n}: the quantity is too small to make a sticker.`, `Dòng ${n}: số lượng quá nhỏ để in nhãn.`));
    }
  });
  errors.push(...repackProblems(rec));
  return errors;
}

// ── Supplier packing list → lines ───────────────────────────────────────────
// Reads the rows of a packing list sheet (array of arrays, as SheetJS gives them). Works with the
// supplier packing lists the group receives (e.g. "IDEA L PACK B.V" layout: Customer PO, Customer Style,
// Internal Code, Description, Order Qty, Number of UOM, Qty/UOM, Net/Gross weight (1 carton),
// L/W/H (1 carton), boxes/Pallet, Pallet No) and with our own packing list export.
// Header cells may span two rows (merged cells); carton columns are told apart from pallet columns.

const key = (s) => norm(s).replace(/[^a-z0-9]/g, '');
const PL_COLS = [
  ['code', (k) => ['internalcode', 'interalcode', 'ilpcode', 'sku', 'itemcode', 'mahang', 'ideaitemno', 'ideaitem', 'ourref', 'mavattu', 'mavt', 'masanpham', 'internalref'].includes(k) || k.startsWith('internalcode')],
  ['po', (k) => ['customerpo', 'po', 'pono', 'purchaseorder', 'poref'].includes(k) || k.startsWith('customerpo') || k.startsWith('ponumber')],
  ['ref', (k) => ['customerstyle', 'customercode', 'customerref', 'customeritemno', 'yourref', 'componentcode', 'reference', 'referenceno', 'refno', 'makhachhang', 'makh'].some((x) => k.startsWith(x))],
  ['desc', (k) => k.startsWith('description') || k.startsWith('tenhang') || k === 'productname' || k.startsWith('tenvattu') || k.startsWith('tennhanhieu') || k.startsWith('tensanpham')],
  ['uoms', (k) => k.startsWith('numberofuom') || ['cartons', 'ctns', 'noofcartons', 'numberofcartons', 'sothung', 'cartonqty'].includes(k)],
  ['ppc', (k) => k.startsWith('qtyuom') || k.startsWith('quantityuom') || ['pcscarton', 'pcsctn', 'qtycarton', 'qtyctn', 'pcsbox', 'qtybox'].includes(k)],
  ['qty', (k) => k.startsWith('orderqty') || ['qty', 'quantity', 'quantitypc', 'quantitypcs', 'shippedqty', 'totalqty', 'totalquantity', 'qtypcs', 'soluong',
    'quantityreceive', 'quantityreceived', 'qtyreceive', 'qtyreceived', 'receivedqty', 'balance', 'qtytoship', 'shipqty'].includes(k) || k.includes('thucxuat') || k.includes('thucnhap') || k.endsWith('thucgiao')],
  ['nw', (k) => (k.startsWith('netweight') || k.startsWith('nw')) && !k.includes('pallet')],
  ['gw', (k) => (k.startsWith('grossweight') || k.startsWith('gw')) && !k.includes('pallet')],
  ['l', (k) => !k.includes('pallet') && (k === 'l' || k.startsWith('l1carton') || ['lcm', 'length', 'lengthcm', 'lenght', 'lenghtcm'].includes(k))],
  ['w', (k) => !k.includes('pallet') && (k === 'w' || k.startsWith('w1carton') || ['wcm', 'width', 'widthcm'].includes(k))],
  ['h', (k) => !k.includes('pallet') && (k === 'h' || k.startsWith('h1carton') || ['hcm', 'height', 'heightcm'].includes(k))],
  ['dims', (k) => ['quycach', 'dimension', 'dimensions', 'kichthuoc', 'kichthuocthung', 'size', 'cartonsize'].includes(k) || k.startsWith('dimension')],
  ['customer', (k) => ['placeship', 'shipto', 'customer', 'customername'].includes(k)],
  ['location', (k) => ['location', 'vitri', 'loc', 'binlocation'].includes(k)],
  ['entity', (k) => ['entities', 'entity', 'company'].includes(k)],
  ['supplierName', (k) => ['suppliername', 'supliername', 'supplier', 'nhacungcap'].includes(k)],
  ['supplierCode', (k) => ['suppliercode', 'supliercode'].includes(k)],
  ['unit', (k) => ['unitcode', 'uom', 'unit', 'dvt', 'donvitinh'].includes(k)],
  ['date', (k) => ['stockindate', 'receivedate', 'receiveddate', 'dateofreceipt', 'ngaynhap'].includes(k)],
  // Mer's delivery schedule: "ETD confirm before" and "Confirm ETD buyer" (the buyer's date wins).
  ['etd', (k) => ['etd', 'shipdate', 'shippingdate', 'deliverydate', 'ngaygiao'].includes(k) || k.startsWith('etd')],
  ['etdBuyer', (k) => k.includes('etd') && k.includes('confirm') && !k.startsWith('etd')],
  ['delivered', (k) => ['deliveried', 'delivered', 'delivery', 'deliverystatus', 'status'].includes(k)],
  ['perPallet', (k) => ['boxespallet', 'boxpallet', 'ctnspallet', 'cartonspallet', 'ctnpallet'].includes(k)],
  ['pallet', (k) => ['palletno', 'palletnumber', 'palletnos'].includes(k)],
];

function plColumns(cells) {
  const keys = cells.map(key);
  const col = {};
  const used = new Set();
  for (const [f, test] of PL_COLS) {
    const i = keys.findIndex((k, j) => k && !used.has(j) && test(k));
    if (i >= 0) { col[f] = i; used.add(i); }
  }
  return col;
}

export function packingListLines(rows, { firstLn = 1 } = {}) {
  const txt = (v) => clean(v);
  let col = null, start = 0;
  const ok = (c) => c.code !== undefined && (c.qty !== undefined || (c.uoms !== undefined && c.ppc !== undefined));
  const top = Math.min(rows.length, 25);
  // First a one-row header; only if there is none, a header split over two rows
  // ("Internal" / "code"): each column's text joined with the row below.
  // Column whose cells below the header really are ILP codes (some delivery notes write the code under "name").
  const codeCol = (from, used) => {
    let best = -1, hits = 0;
    const w = Math.max(...rows.slice(from, from + 30).map((r) => (r || []).length), 0);
    for (let j = 0; j < w; j++) {
      if (used.has(j)) continue;
      const n = rows.slice(from, from + 30).filter((r) => ILP_IN.test(clean((r || [])[j]))).length;
      if (n > hits) { hits = n; best = j; }
    }
    return best;
  };
  for (let hi = 0; hi < top && !col; hi++) {
    const one = plColumns(rows[hi] || []);
    if (ok(one)) { col = one; start = hi + 1; }
  }
  for (let hi = 0; hi < top && !col; hi++) {
    const next = rows[hi + 1] || [];
    const width = Math.max((rows[hi] || []).length, next.length);
    const two = plColumns(Array.from({ length: width }, (_, j) => `${txt((rows[hi] || [])[j])} ${txt(next[j])}`));
    if (ok(two)) { col = two; start = hi + 2; }
  }
  // Last resort: a header with a quantity column but no code column — use the column that holds ILP codes.
  for (let hi = 0; hi < top && !col; hi++) {
    const one = plColumns(rows[hi] || []);
    if (one.code !== undefined || one.qty === undefined) continue;
    const c = codeCol(hi + 1, new Set([one.qty, one.ppc, one.uoms].filter((x) => x !== undefined)));
    if (c >= 0) { one.code = c; col = one; start = hi + 1; }
  }
  // Unit column not named clearly (header text merged with a neighbour): the column whose cells are unit words.
  if (col && col.unit === undefined) {
    const used = new Set(Object.values(col));
    const w = Math.max(...rows.slice(start, start + 30).map((r) => (r || []).length), 0);
    for (let j = 0; j < w && col.unit === undefined; j++) {
      if (used.has(j)) continue;
      const cells = rows.slice(start, start + 30).map((r) => clean((r || [])[j])).filter(Boolean);
      if (cells.length && cells.filter((c) => UNIT_MAP[norm(c).replace(/[^a-z]/g, '')]).length >= Math.max(1, cells.length * 0.6)) col.unit = j;
    }
  }
  if (!col) return { lines: [], warnings: [tr('No packing list header found (needs at least Internal code and Quantity columns).', 'Không tìm thấy dòng tiêu đề packing list (cần ít nhất cột Internal code và Số lượng).')] };
  const lines = [];
  const warnings = [];
  const suppliers = new Set(), dates = new Set();
  let noQty = 0;
  const doneRows = [];
  let ln = firstLn;
  for (let r = start; r < rows.length; r++) {
    const row = rows[r] || [];
    const get = (f) => (col[f] === undefined ? '' : row[col[f]]);
    const rawCode = txt(get('code')).toUpperCase();
    const code = (rawCode.match(ILP_IN) || [rawCode])[0];
    if (!code || /\s/.test(code) || /^(total|tong|cong|sum)/.test(norm(code).replace(/[^a-z]/g, ''))) continue; // totals, notes, addresses
    let qty = num(get('qty')), ppc = num(get('ppc'));
    const uoms = num(get('uoms'));
    if (!qty && uoms && ppc) qty = round(uoms * ppc, 3);
    if (!ppc && uoms && qty && Number.isInteger(round(qty / uoms, 6))) ppc = round(qty / uoms, 6);
    // A stock-in sheet with pcs/carton but the received quantity still empty: count it as one full carton.
    if (!qty && !uoms && ppc > 0) { qty = ppc; noQty++; }
    if (!(qty > 0)) continue;
    // Mer's schedule marks lines already delivered ("Completed"): nothing left to pick for them.
    if (/^(completed?|done|delivered|shipped)$/.test(norm(get('delivered')))) { doneRows.push(code); continue; }
    const sup = txt(get('supplierName')) || txt(get('supplierCode'));
    if (sup) suppliers.add(sup);
    const d = excelDate(get('date'));
    if (d) dates.add(d);
    const sp = split(qty, ppc);
    if (uoms && sp.count && sp.count !== uoms) warnings.push(tr(`Row ${r + 1} (${code}): the list says ${uoms} cartons, but ${fmtNum(qty)} ÷ ${fmtNum(ppc)} gives ${sp.count}.`, `Dòng ${r + 1} (${code}): packing list ghi ${uoms} thùng, nhưng ${fmtNum(qty)} ÷ ${fmtNum(ppc)} = ${sp.count} thùng.`));
    const n = (f) => (num(get(f)) > 0 ? num(get(f)) : '');
    const dm = parseDims(get('dims'));
    lines.push({
      ln: ln++, code, ref: txt(get('ref')), desc: col.desc === col.code ? '' : txt(get('desc')), unit: unitCode(get('unit')), qty, ppc: ppc || '', reqQty: '', wo: '', po: txt(get('po')),
      nw: n('nw'), gw: n('gw'), pnw: '', pgw: '', l: n('l') || dm.l, w: n('w') || dm.w, h: n('h') || dm.h, printDate: '', packDate: '', fsc: '', bundle: '',
      pallet: txt(get('pallet')), perPallet: n('perPallet'), location: txt(get('location')).toUpperCase(), entity: txt(get('entity')),
      supplierCode: txt(get('supplierCode')), supplierName: txt(get('supplierName')), stockInDate: excelDate(get('date')), etd: excelDate(get('etdBuyer')) || excelDate(get('etd')), customer: txt(get('customer')),
    });
  }
  if (doneRows.length) warnings.push(tr(`${doneRows.length} ${doneRows.length === 1 ? 'line is' : 'lines are'} marked Completed (already delivered) and ${doneRows.length === 1 ? 'was' : 'were'} left out.`, `${doneRows.length} dòng đã ghi Completed (đã giao) nên không đưa vào.`));
  if (noQty) warnings.push(tr(`${noQty} rows have no quantity received — each was counted as 1 full carton. Please check.`, `${noQty} dòng chưa có số lượng nhận — mỗi dòng được tính là 1 thùng đủ. Vui lòng kiểm tra.`));
  if (!lines.length) warnings.push(tr('The header was found but no item rows with a quantity.', 'Đã thấy dòng tiêu đề nhưng không có dòng hàng nào có số lượng.'));
  return { lines, warnings, supplier: suppliers.size === 1 ? [...suppliers][0] : '', date: dates.size === 1 ? [...dates][0] : '' };
}

const ILP_IN = /ILP[A-Z0-9]{6,}/;

// "600*400*360" / "40 x 24 x 21" → cm. Values over 150 are taken as millimetres (cartons are not 1.5 m long).
export function parseDims(v) {
  const m = clean(v).replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[*x×X]\s*(\d+(?:\.\d+)?)\s*[*x×X]\s*(\d+(?:\.\d+)?)/);
  if (!m) return { l: '', w: '', h: '' };
  const d = [+m[1], +m[2], +m[3]];
  const k = Math.max(...d) > 150 ? 0.1 : 1;
  return { l: round(d[0] * k, 1), w: round(d[1] * k, 1), h: round(d[2] * k, 1) };
}

const UNIT_MAP = { lo: 'piece', chai: 'piece', thung: 'box', pcs: 'piece', pc: 'piece', pce: 'piece', piece: 'piece', cai: 'piece', box: 'box', hop: 'box', set: 'set', bo: 'set', roll: 'roll', cuon: 'roll', sheet: 'sheet', to: 'sheet', ream: 'ream', pair: 'pair', kg: 'kg', l: 'litre', lit: 'litre', litre: 'litre', liter: 'litre', litres: 'litre', liters: 'litre', ltr: 'litre' };
const unitCode = (v) => UNIT_MAP[norm(v).replace(/[^a-z]/g, '')] || 'piece';

// Excel dates arrive as serial numbers (raw) or Date objects; text like 01/11/2026 is day-first.
export function excelDate(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const m = clean(v).match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}/.test(clean(v)) ? clean(v).slice(0, 10) : '';
}

// ── Stock by location (storage) ─────────────────────────────────────────────
// Where every carton is now. Cartons are created by production slips, supplier receipts and
// transfer lines (their first location is the line's location, e.g. from the stock-in sheet);
// then, in date order, a transfer moves them to another warehouse (location unknown until put away),
// a put-away places them on a shelf, and a shipment takes them out of stock.

// What one scan does to a carton (shared by currentStock and cartonLedger). Returns 'gone' when the
// carton leaves stock (shipped in full).
export function moveCarton(c, r, s) {
  const q = num(s.qty);
  // A quantity that was typed but is 0 (or cleared) takes nothing; it never means "the whole carton"
  // (review #5). Old scans saved without any quantity still mean the whole carton.
  const typed = s.qty !== undefined && s.qty !== null; // '' typed and cleared = nothing (review #5)
  if (r.type === 'shipment') {
    if (typed && !(q > 0)) return;
    // Opened carton: only part taken, the rest stays in stock under the same QR (Ms Ly, 26 Nov 2026).
    if (q > 0 && q < num(c.qty)) { c.qty = round(num(c.qty) - q, 3); c.opened = true; return; }
    return 'gone';
  }
  if (r.type === 'putaway') {
    // A stock count only reports a carton from another warehouse; moving it between warehouses needs a
    // transfer (review #12). Within the warehouse, a carton found on the wrong shelf is put right.
    if (r.count && c.wh !== r.toWh) return 'skip';
    Object.assign(c, { wh: r.toWh, loc: normLoc(r.loc) }); return;
  }
  if (r.type !== 'transfer') return;
  if (r.issue) {
    if (typed && !(q > 0)) return;
    // Part of a unit to Production: the rest stays on its shelf, same QR. A whole unit given to Production
    // is used up (out of stock) unless it comes back later as a leftover.
    if (q > 0 && q < num(c.qty)) { c.qty = round(num(c.qty) - q, 3); c.opened = true; return; }
    Object.assign(c, { wh: r.toWh, loc: '', used: { date: r.date, req: r.reqNo || '', recId: r.id, from: r.fromWh } }); return;
  }
  if (r.ret) {
    // Leftovers back from Production. A unit that never left the shelf (only part was taken) gets the
    // returned pieces added back; a unit given to Production comes back with what is left in it.
    if (c.wh === r.toWh && !c.used) { c.qty = round(num(c.qty) + q, 3); return; }
    delete c.used;
    Object.assign(c, { wh: r.toWh, loc: '' });
    if (s.qty !== '' && s.qty != null) { if (q < num(c.qty)) c.opened = true; c.qty = round(q, 3); }
    return;
  }
  Object.assign(c, { wh: r.toWh, loc: '' });
}

// One fixed order for every replay (stock, history checks): date, then time saved, then record ID, so two
// records saved at the same moment never each count the other as "before" (review N7).
export const recOrder = (a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0) || String(a.id || '').localeCompare(String(b.id || ''));

// withUsed: also list raw-material units given in full to Production (flag `used`), e.g. to scan them back.
// onProblem: called for every scan that took something that was not there when it happened (two phones
// using the same carton offline, review #4): { rec, cid, why: 'gone' | 'otherWh' | 'tooMuch' | 'used', by }.
export function currentStock(records, { withUsed = false, onProblem = null } = {}) {
  const { now, owed } = replayStock(records, { onProblem, make: (c, r) => ({ cid: c.id, code: c.code, ref: c.ref || '', desc: c.desc || '', unit: c.unit, qty: c.qty, wh: r.toWh, loc: normLoc(c.location), date: r.date, inDate: c.stockInDate || r.date, recId: r.id , arr: r.id }) });
  const out = withUsed ? [...now.values()] : [...now.values()].filter((c) => !c.used);
  // What is still out at Production per GR (cid|warehouse → { GR: qty }): returnRoom reads it from here, so the
  // check while scanning / saving and the stock replay use the same numbers (review N17).
  Object.defineProperty(out, 'owed', { value: owed, enumerable: false });
  return out;
}

// The ONE replay of every movement (review N15): the stock screen (currentStock), the conflict list
// (stockConflicts) and the Stock data Excel (cartonLedger) all come from here, so a return that brought back
// more than was out is capped the same way everywhere. `make(carton, record)` builds the carton entry;
// `onGone(entry, record)` is told when a carton leaves stock (shipped in full).
function replayStock(records, { onProblem = null, make, onGone = null, onMove = null }) {
  const live = [...records].filter((r) => r.status !== 'void' && !r.deleted).sort(recOrder);
  const now = new Map();
  for (const r of live) {
    if (r.type === 'shipment' || r.type === 'putaway') continue;
    for (const c of recordCartons(r)) now.set(c.id, make(c, r));
  }
  const left = new Map(); // cid → record that took it out of stock
  // Pieces given out under each GR from a unit that stayed on its shelf, not back yet: cid|warehouse → { GR: qty }.
  // A return can only bring back what is still outstanding at that moment (review N11, N13): two phones
  // offline each returning the same 30 → the later return is capped (nothing extra in stock) and reported.
  const owed = new Map();
  const grKey = (v) => clean(v).toUpperCase();
  for (const r of live) {
    const takes = r.type === 'shipment' || (r.type === 'transfer' && !r.ret);
    for (const [i, s0] of (r.scans || []).entries()) {
      let s = s0;
      const c = now.get(s.cid);
      if (c && r.type === 'transfer' && r.issue && !c.used && c.wh === r.fromWh) {
        const q = num(s.qty);
        if (q > 0 && q < num(c.qty)) { const k = s.cid + '|' + r.fromWh, m = owed.get(k) || {}; m[grKey(r.reqNo)] = round((m[grKey(r.reqNo)] || 0) + q, 3); owed.set(k, m); }
      }
      if (r.type === 'transfer' && r.ret) {
        const gr = grKey(r.reqNo);
        const typed = s.qty !== undefined && s.qty !== null && s.qty !== '';
        // A return without a GR (v1.10.0 allowed it) cannot say which issue it belongs to: nothing comes back
        // and it is listed in the red banner for the office to void and re-enter with its GR. Never guessed (review N17).
        let room = 0;
        if (!c || !gr) room = 0;
        else if (c.used) room = c.used.from === r.toWh && grKey(c.used.req) === gr ? num(c.qty) : 0;
        else if (c.wh === r.toWh) room = num((owed.get(s.cid + '|' + r.toWh) || {})[gr]);
        const want = c && c.used && !typed ? num(c.qty) : num(s.qty);
        if (want > room + 1e-9) {
          if (onProblem) onProblem({ rec: r, cid: s.cid, why: 'returnOver', had: round(room, 3), took: round(want, 3) });
          if (onMove) onMove({ rec: r, i, cid: s.cid, tried: round(want, 3), accepted: round(Math.max(0, room), 3), why: gr ? 'returnOver' : 'noGr' });
          if (!(room > 0)) continue; // nothing may come back: the carton stays where it is
          s = { ...s, qty: room };
        }
        if (c && !c.used && c.wh === r.toWh) {
          const k = s.cid + '|' + r.toWh, m = owed.get(k) || {};
          m[gr] = round(Math.max(0, num(m[gr]) - num(s.qty)), 3);
          owed.set(k, m);
        }
      }
      if (takes) {
        // A take that cannot have happened as recorded (carton already out, used up at Production, in another
        // warehouse) is not applied and not exported; one that took more than was inside takes what was there.
        // Both are listed (red banner, "Not counted" sheet) for the office to resolve (ChatGPT round 6, N23).
        const typedQ = s.qty !== undefined && s.qty !== null && s.qty !== '';
        const tried = round(typedQ ? num(s.qty) : c ? num(c.qty) : num(s.full), 3);
        let why = '';
        if (!c) { if (left.has(s.cid)) { why = 'gone'; if (onProblem) onProblem({ rec: r, cid: s.cid, why, by: left.get(s.cid) }); } else why = 'unknown'; }
        else if (c.used) { why = 'used'; if (onProblem) onProblem({ rec: r, cid: s.cid, why, by: live.find((x) => x.id === c.used.recId) }); }
        else if (r.fromWh && c.wh !== r.fromWh) { why = 'otherWh'; if (onProblem) onProblem({ rec: r, cid: s.cid, why, wh: c.wh }); }
        else if (typedQ && num(s.qty) > num(c.qty) + 1e-9) {
          if (onProblem) onProblem({ rec: r, cid: s.cid, why: 'tooMuch', had: num(c.qty), took: num(s.qty) });
          if (onMove) onMove({ rec: r, i, cid: s.cid, tried, accepted: round(num(c.qty), 3), why: 'tooMuch' });
        }
        if (why) { if (onMove && !(typedQ && !(num(s.qty) > 0))) onMove({ rec: r, i, cid: s.cid, tried, accepted: 0, why }); continue; }
      }
      if (!c) continue;
      const before = c.wh, wasUsed = !!c.used;
      const res = moveCarton(c, r, s);
      // `arr` = the record that brought the carton into the warehouse it is in now (its receipt decides whether
      // it may be picked, see receiptHold). Leftovers back from Production need no receipt.
      if ('arr' in c && res !== 'gone' && res !== 'skip' && r.type === 'transfer' && !r.issue && c.wh === r.toWh && (before !== r.toWh || wasUsed)) c.arr = r.ret ? '' : r.id;
      if (res === 'gone') { now.delete(s.cid); left.set(s.cid, r); if (onGone) onGone(c, r); }
      else if (res !== 'skip' && (r.type === 'putaway' || (r.type === 'transfer' && c.wh === r.toWh))) c.date = r.date;
    }
  }
  return { now, owed };
}

// Every scan the stock replay did not accept as recorded (ChatGPT round 6, N23): returns beyond what was still
// out under their GR, returns without a GR, takes of cartons already out / used up / in another warehouse, and
// takes of more than was inside. Always calculated on the COMPLETE history (never on a selection or a date
// range), so selecting one record never resets a GR allowance. → [{ rec, cid, tried, accepted, why }]
export function movementExceptions(records) {
  const out = [];
  replayStock(records, { make: (c, r) => ({ cid: c.id, code: c.code, unit: c.unit, qty: c.qty, wh: r.toWh, loc: '' }), onMove: (m) => out.push(m) });
  return out;
}
// Map recId|scan position → exception, for movementBlocks. By position, not by carton: an old record that holds
// the same carton twice gets each scan's own accepted amount (ChatGPT round 7, N23).
export const exceptionMap = (list) => new Map((list || []).map((m) => [m.rec.id + '|' + m.i, m]));
// The exceptions of one record, by scan position (carton history, record page).
export const exceptionFor = (exc, rec, i) => exc && exc.get(rec.id + '|' + i);
// The record as the stock report must see it: every scan at its accepted quantity, scans that moved nothing dropped.
export function acceptedRecord(rec, exc) {
  if (!exc || !exc.size || !(rec.scans || []).length) return rec;
  const scans = [];
  for (const [i, s] of rec.scans.entries()) {
    const m = exc.get(rec.id + '|' + i);
    if (!m) { scans.push(s); continue; }
    if (m.accepted > 0) scans.push({ ...s, qty: m.accepted });
  }
  return { ...rec, scans };
}

// Every record that took a carton (or more of it) than was there at that moment, e.g. after two phones
// worked offline on the same carton. Shown as a red warning until someone voids the wrong record (review #4).
export function stockConflicts(records) {
  const out = [];
  currentStock(records, { withUsed: true, onProblem: (p) => out.push(p) });
  // Two phones editing the same shipment offline can each stay within the pick list, yet the merged record
  // takes more than asked (review N8): shown here too, since no phone saw it at saving.
  for (const r of records) {
    if (r.type !== 'shipment' || r.status === 'void' || r.deleted || !(r.pick || []).length) continue;
    const want = new Map(r.pick.map((p) => [p.code, num(p.qty)]));
    const got = new Map();
    for (const sc of r.scans || []) got.set(sc.code, round((got.get(sc.code) || 0) + num(sc.qty ?? sc.full), 3));
    for (const [code, q] of got) if (!want.has(code) || q > want.get(code)) out.push({ rec: r, code, why: 'pickOver', took: q, had: want.get(code) || 0 });
  }
  return out;
}

// What scanning one carton does on the record being filled in (review #6, #13, #46). A scan the app refuses
// is NOT added: the red sound always means "not taken". `c` = the carton as its label says, `now` = the
// carton in current stock (stock of every other record; for returns incl. units used up at Production),
// `gone` = it left stock (shipped / used). Returns { add, qty, why }; `why` explains a refusal or a note.
export function scanDecision(cur, c, now, { gone = false, room } = {}) {
  if ((cur.scans || []).some((x) => x.cid === c.id)) return { add: false, why: 'dup' };
  if (cur.type === 'putaway' && !normLoc(cur.loc)) return { add: false, why: 'noShelf' };
  if (cur.count) return { add: true, qty: now ? num(now.qty) : num(c.qty) }; // a count records what is there
  if (cur.ret) {
    if (!now) return { add: false, why: 'notInStock' };
    if (!(room > 0)) return { add: false, why: 'notIssued' };
    return { add: true, qty: now.used ? num(now.qty) : 0, room };
  }
  if (!now) return { add: false, why: gone ? 'gone' : 'notInStock' };
  if (cur.type === 'putaway') { if (now.wh !== cur.toWh) return { add: false, why: 'otherWh', wh: now.wh }; }
  else if (cur.fromWh && now.wh !== cur.fromWh) return { add: false, why: 'otherWh', wh: now.wh };
  const inside = num(now.qty);
  if ((cur.pick || []).length) {
    const want = cur.pick.find((x) => x.code === c.code);
    if (!want) return { add: false, why: 'notOnList' };
    const got = (cur.scans || []).filter((x) => x.code === c.code).reduce((a, x) => a + num(x.qty), 0);
    const left = round(num(want.qty) - got, 3);
    if (left <= 0) return { add: false, why: 'enough' };
    if (inside > left) return { add: true, qty: left, why: 'partOnly', inside };
  }
  return { add: true, qty: inside };
}

// Other active records that depend on record `id` (review #17): they scanned cartons this record created,
// or (for restoring a voided record) they scanned the same cartons since. Void / delete / restore must not
// leave them pointing at cartons that vanished or were moved twice.
export function dependants(records, id, { direct = false } = {}) {
  // Voiding or restoring a record changes what happened to its cartons before every later record that
  // scanned them (e.g. an issue to Production and the return of the leftovers, review #17 / #19).
  const me = records.find((r) => r.id === id);
  const mine = new Set((me?.scans || []).map((s) => s.cid));
  const later = (r) => !direct && me && recOrder(me, r) < 0;
  return records.filter((r) => r.id !== id && r.status !== 'void' && !r.deleted
    && (r.scans || []).some((s) => s.from === id || String(s.cid).startsWith(id + '-') || (mine.has(s.cid) && later(r))));
}

// Every scan is checked again when the record is saved (review #6, #13, #19): the warehouse, shelf, pick
// list or quantities may have been changed after scanning. `stock` = currentStock of every OTHER record
// (withUsed for returns); `rooms` = { cid: returnRoom(...).room } for returns. Returns error texts.
export function checkScans(rec, stock, opts = {}) {
  return scanIssues(rec, stock, opts).map((x) => x.msg);
}
// The same checks as stable codes (review round 3): { key, d, msg }. `key` names the problem and the carton or
// item, `d` is how far off it is, so a problem a record already had can be told apart from a new or worse one
// even when the wording or the numbers in the message change.
const NUMERIC_ISSUES = new Set(['over', 'retOver', 'pickOver', 'pickNot', 'whole']);
export function scanIssues(rec, stock, { rooms = {} } = {}) {
  if (rec.count) return [];
  const errors = [];
  // sig = the movement behind a yes/no problem (carton, quantity, item, unit, warehouses): an old problem of
  // that kind is only excused while the movement stays exactly the same (review N12).
  let sig = '';
  // took = how much physically moves behind the problem (review N16): an old overage is only excused while
  // both the overage AND the amount taken stay the same or get smaller.
  let took = 0;
  const add = (key, d, en, vi) => errors.push({ key, d: round(num(d), 3), took: round(num(took), 3), sig, msg: tr(en, vi) });
  const byId = new Map(stock.map((c) => [c.cid, c]));
  const seen = new Set();
  const got = new Map();
  for (const s of rec.scans || []) {
    if (seen.has(s.cid)) { sig = JSON.stringify([s.cid, (rec.scans || []).filter((x) => x.cid === s.cid).map((x) => x.qty ?? null)]); add('dup|' + s.cid, 1, `Carton ${s.cid} is scanned twice.`, `Thùng ${s.cid} bị quét hai lần.`); continue; }
    seen.add(s.cid);
    const c = byId.get(s.cid);
    const q = s.qty === undefined || s.qty === null ? (c ? num(c.qty) : 0) : num(s.qty);
    sig = JSON.stringify([s.cid, s.qty ?? null, s.code || '', s.unit || '', rec.fromWh || '', rec.toWh || '', rec.loc || '', rec.reqNo || '']);
    took = q;
    got.set(s.code, round((got.get(s.code) || 0) + q, 3));
    // The carton must still be the item and unit it was scanned as (its line may have been changed since, review #6).
    if (c && (rec.ret || !c.used) && s.code && c.code !== s.code) add('code|' + s.cid, 1, `Carton ${s.cid} was scanned as ${s.code} but is now ${c.code}. Scan it again.`, `Thùng ${s.cid} được quét là ${s.code} nhưng nay là ${c.code}. Hãy quét lại.`);
    else if (c && (rec.ret || !c.used) && s.unit && c.unit && s.unit !== c.unit) add('unit|' + s.cid, 1, `Carton ${s.cid}: the unit changed (${s.unit} → ${c.unit}). Scan it again.`, `Thùng ${s.cid}: đơn vị đã đổi (${s.unit} → ${c.unit}). Hãy quét lại.`);
    if (rec.ret) {
      if (!c) add('retUnknown|' + s.cid, 1, `Carton ${s.cid} is not known as given to Production.`, `Thùng ${s.cid} không có trong hàng đã giao sản xuất.`);
      else if (q > num(rooms[s.cid] ?? 0)) add('retOver|' + s.cid, q - num(rooms[s.cid] ?? 0), `Carton ${s.cid}: at most ${fmtQ(rooms[s.cid] ?? 0)} can come back under this GR.`, `Thùng ${s.cid}: tối đa ${fmtQ(rooms[s.cid] ?? 0)} được trả về theo GR này.`);
      continue;
    }
    if (!c || c.used) { add('gone|' + s.cid, 1, `Carton ${s.cid} is not in stock any more.`, `Thùng ${s.cid} không còn trong kho.`); continue; }
    const where = rec.type === 'putaway' ? rec.toWh : rec.fromWh;
    if (where && c.wh !== where) add('wh|' + s.cid, 1, `Carton ${s.cid} is in ${c.wh}, not ${where}. Remove it or change the warehouse back.`, `Thùng ${s.cid} đang ở kho ${c.wh}, không phải ${where}. Xóa thùng hoặc đổi lại kho.`);
    if (rec.type !== 'putaway' && q > num(c.qty)) add('over|' + s.cid, q - num(c.qty), `Carton ${s.cid}: ${fmtQ(q)} taken but only ${fmtQ(c.qty)} in it.`, `Thùng ${s.cid}: lấy ${fmtQ(q)} nhưng chỉ còn ${fmtQ(c.qty)}.`);
    // A plain transfer moves the WHOLE carton. Its saved quantity must still be what the carton held at that
    // point: voiding, restoring or back-dating an earlier record must not silently change what arrived in the
    // other warehouse (ChatGPT round 7, N22: void of a 30 shipment turned a 70 transfer into 100 in PRINT).
    else if (rec.type === 'transfer' && !rec.issue && !rec.ret && s.qty !== undefined && s.qty !== null && s.qty !== '' && q < num(c.qty) - 1e-9) add('whole|' + s.cid, num(c.qty) - q, `Carton ${s.cid}: this transfer moved ${fmtQ(q)}, but the carton would hold ${fmtQ(c.qty)} at that point. A transfer moves the whole carton: correct or void the transfer first.`, `Thùng ${s.cid}: phiếu chuyển này chuyển ${fmtQ(q)}, nhưng lúc đó thùng sẽ có ${fmtQ(c.qty)}. Phiếu chuyển chuyển cả thùng: hãy sửa hoặc hủy phiếu chuyển trước.`);
  }
  sig = '';
  if ((rec.pick || []).length && rec.type === 'shipment') {
    const want = new Map(rec.pick.map((p) => [p.code, num(p.qty)]));
    for (const [code, q] of got) {
      took = q;
      if (!want.has(code)) add('pickNot|' + code, q, `${code} is not on the pick list. Remove its cartons.`, `${code} không có trong danh sách lấy hàng. Hãy xóa các thùng đó.`);
      else if (q > want.get(code)) add('pickOver|' + code, q - want.get(code), `${code}: ${fmtQ(q)} taken but ${fmtQ(want.get(code))} asked. Take less from the last carton.`, `${code}: lấy ${fmtQ(q)} nhưng chỉ yêu cầu ${fmtQ(want.get(code))}. Lấy ít hơn từ thùng cuối.`);
    }
  }
  return errors;
}
const fmtQ = (v) => String(round(num(v), 3));

// Leftovers back from Production (review #19). A unit used up at Production comes back with at most what
// it had. A unit still on its shelf can only get back the loose pieces given out from it under a GR and
// not returned yet; nothing else (e.g. pieces shipped to a customer) can come back this way.
export function returnRoom(records, cid, toWh, fromWh = 'PRO', stockWithUsed = null, reqNo = '') {
  const now = (stockWithUsed || currentStock(records, { withUsed: true })).find((c) => c.cid === cid);
  if (!now) return { room: 0, onShelf: false, now: null };
  // Room is always per GR (review N6): no GR = nothing can come back.
  const gr = clean(reqNo).toUpperCase();
  if (!gr) return { room: 0, onShelf: !(now.used || now.wh === fromWh) && now.wh === toWh, now, noGr: true };
  const grOf = (r) => clean(r.reqNo).toUpperCase();
  const sameGr = (r) => grOf(r) === gr;
  if (now.used || now.wh === fromWh) {
    // At Production: it comes back only if an active issue under THIS GR gave it out from the warehouse it
    // goes back to (review #19, N11). A unit moved to Production by a plain transfer is not a leftover: it
    // goes back with a transfer.
    const iss = now.used && records.find((r) => r.id === now.used.recId);
    if (!iss || !iss.issue || iss.status === 'void' || iss.deleted || iss.fromWh !== toWh || !sameGr(iss)) return { room: 0, onShelf: false, now };
    return { room: num(now.qty), onShelf: false, now };
  }
  if (now.wh !== toWh) return { room: 0, onShelf: false, now }; // in some other warehouse: not a leftover
  // Still on its shelf: only pieces given out FROM THIS warehouse under this GR and not back yet, exactly as
  // the stock replay counts them (review N17: one rule for scanning, saving and the stock figures).
  const owed = (stockWithUsed && stockWithUsed.owed) || currentStock(records, { withUsed: true }).owed;
  return { room: Math.max(0, round(num((owed.get(cid + '|' + toWh) || {})[gr]), 3)), onShelf: true, now };
}

// Cartons a LATER record already used (moved, shipped, counted, issued, returned) keep what they were then: on the
// record that made or moved them, their quantity, item and unit can no longer be changed, nor can the carton or
// scan be removed or the warehouses changed (ChatGPT round 6, N22: an edited receipt silently changed a carton
// that had already been transferred to another warehouse). Void the later records first, then correct.
export function lockedChanges(prev, next, records) {
  if (!prev || !next) return [];
  const users = (cid) => records.filter((r) => r.id !== prev.id && r.status !== 'void' && !r.deleted
    && (r.scans || []).some((s) => s.cid === cid) && (String(cid).startsWith(prev.id + '-') || recOrder(prev, r) < 0));
  const errs = [];
  const say = (cid, us) => tr(`Carton ${cid} was already used by ${us.map((r) => r.docNo || r.id).join(', ')}: its quantity, item, unit and warehouse can no longer be changed here. Void ${us.length === 1 ? 'that record' : 'those records'} first, then correct this one.`, `Thùng ${cid} đã được dùng bởi ${us.map((r) => r.docNo || r.id).join(', ')}: không thể sửa số lượng, mã hàng, đơn vị và kho ở đây nữa. Hãy hủy ${us.length === 1 ? 'phiếu đó' : 'các phiếu đó'} trước, rồi sửa phiếu này.`);
  const after = new Map(recordCartons(next).map((c) => [c.id, c]));
  const whMoved = (prev.fromWh || '') !== (next.fromWh || '') || (prev.toWh || '') !== (next.toWh || '') || (next.status === 'void' && prev.status !== 'void');
  for (const c of recordCartons(prev)) {
    const us = users(c.id);
    if (!us.length) continue;
    const a = after.get(c.id);
    if (whMoved || !a || num(a.qty) !== num(c.qty) || a.code !== c.code || (a.unit || '') !== (c.unit || '')) errs.push(say(c.id, us));
  }
  const nextScans = new Map((next.scans || []).map((s) => [s.cid, s]));
  for (const s of prev.scans || []) {
    const us = users(s.cid);
    if (!us.length) continue;
    const n = nextScans.get(s.cid);
    if (whMoved || !n || JSON.stringify(n.qty ?? null) !== JSON.stringify(s.qty ?? null) || (n.code || '') !== (s.code || '') || (n.unit || '') !== (s.unit || '') || (prev.reqNo || '') !== (next.reqNo || '')) errs.push(say(s.cid, us));
  }
  return [...new Set(errs)];
}

// A record checked at ITS place in the history (review N7): only records before it in the one fixed order
// (recOrder) count, never later stock. Used for the record being saved and for every record a change touches.
export function recheckIssues(D, records) {
  if (D.count || !(D.scans || []).length) return [];
  const before = records.filter((r) => r.id !== D.id && recOrder(r, D) < 0);
  const stock = currentStock(before, { withUsed: !!D.ret });
  const rooms = {};
  if (D.ret) for (const s of D.scans || []) rooms[s.cid] = returnRoom(before, s.cid, D.toWh, D.fromWh, stock, D.reqNo).room;
  return scanIssues(D, stock, { rooms });
}
export function recheckRecord(D, records) {
  return recheckIssues(D, records).map((x) => x.msg);
}

// After any change (save, edit, void, restore) of record `id`: the record itself (if active) and every other
// record that touches the same cartons must still balance at their own place in the history (review #17,
// #19, N1, N7). `records` = the full set as it would be after the change, `oldRecords` = as it is now.
// A problem a record already had before the change is not blamed on it, unless the change makes it worse;
// problems are compared by code, carton / item and size, not by their wording (review round 3).
// Returns [{ rec, errors, self }] (self = the changed record itself).
export function historyProblems(records, id, oldRecords = null) {
  const me = records.find((r) => r.id === id) || (oldRecords || []).find((r) => r.id === id);
  const cids = new Set([...(me?.scans || []), ...((oldRecords || []).find((r) => r.id === id)?.scans || [])].map((s) => s.cid));
  const touches = (r) => r.id === id || (r.scans || []).some((s) => s.from === id || String(s.cid).startsWith(id + '-') || cids.has(s.cid));
  const active = (r) => r && r.status !== 'void' && !r.deleted;
  const out = [];
  for (const D of records.filter((r) => active(r) && touches(r)).sort(recOrder)) {
    let errs = recheckIssues(D, records);
    const old = oldRecords && oldRecords.find((r) => r.id === D.id);
    if (errs.length && active(old)) {
      // Numbers (too much taken / returned / picked): the same or smaller is not blamed on this change.
      // Yes/no problems (wrong warehouse, gone, other item or unit, twice): only while the movement behind
      // them is exactly as it was; any change to it must fix the problem first (review N12).
      const was = new Map();
      for (const x of recheckIssues(old, oldRecords)) was.set(x.key, x);
      errs = errs.filter((x) => { const o = was.get(x.key); if (!o) return true; return NUMERIC_ISSUES.has(x.key.split('|')[0]) ? x.d > o.d + 1e-9 || x.took > num(o.took) + 1e-9 : x.sig !== o.sig; });
    }
    if (errs.length) out.push({ rec: D, errors: errs.map((x) => x.msg), self: D.id === id });
  }
  return out;
}

// Natural order for locations: A.1.2 < A.1.10 < A.2.1 < B.1.1; cartons without a location last.
export function locCompare(a, b) {
  if (!a !== !b) return a ? -1 : 1;
  return String(a).localeCompare(String(b), 'en', { numeric: true });
}

// The France stock report layout: one row per location + reference + quantity per carton.
export function stockByLocation(stock, wh) {
  const g = new Map();
  for (const c of stock) {
    if (wh && c.wh !== wh) continue;
    const k = [c.loc, c.code, c.qty].join('|');
    const row = g.get(k) || { loc: c.loc, code: c.code, ref: c.ref, desc: c.desc, unit: c.unit, perCarton: c.qty, cartons: 0, qty: 0, cids: [] };
    row.cartons += 1; row.qty = round(row.qty + num(c.qty), 3); row.cids.push(c.cid);
    g.set(k, row);
  }
  return [...g.values()].sort((a, b) => locCompare(a.loc, b.loc) || a.code.localeCompare(b.code) || b.perCarton - a.perCarton);
}

// ── Stock count (workflow 5) ────────────────────────────────────────────────
// One shelf at a time (Ms Ly, 7 Dec 2026: Vietnam random monthly, France after each shipment,
// China yearly). A count is a put-away record with `count: true`: the cartons scanned are placed
// on the shelf (so a carton found on the wrong shelf is corrected by the same scan), and the
// cartons the system expected there but nobody scanned are reported as missing (not removed).
// `stock` = currentStock of every record except this count; `ids` = carton IDs scanned on the shelf.
export function shelfCount(stock, wh, loc, ids) {
  const L = normLoc(loc);
  const seen = new Set(ids || []);
  const byId = new Map(stock.map((c) => [c.cid, c]));
  const expected = L ? stock.filter((c) => c.wh === wh && c.loc === L) : [];
  const expIds = new Set(expected.map((c) => c.cid));
  const brief = (c) => ({ cid: c.cid, code: c.code, ref: c.ref || '', qty: c.qty, unit: c.unit });
  const missing = expected.filter((c) => !seen.has(c.cid)).map(brief);
  const extra = [...seen].filter((id) => !expIds.has(id)).map((id) => {
    const c = byId.get(id);
    // why: other shelf, no shelf yet, other warehouse, or not in stock at all (shipped / voided record)
    const why = !c ? 'notInStock' : c.wh !== wh ? 'otherWh' : c.loc ? 'otherShelf' : 'noShelf';
    return { ...(c ? brief(c) : { cid: id, code: '', ref: '', qty: '', unit: '' }), why, wasWh: c ? c.wh : '', wasLoc: c ? c.loc : '' };
  });
  return { wh, loc: L, expected: expected.length, found: expected.length - missing.length, missing, extra };
}

// "A.1.2" → rack "A"; "A01" → "A"; free text → its first part.
export const rackOf = (loc) => (normLoc(loc).match(/^([A-Z]+)/) || [, normLoc(loc).split(/[.\-/]/)[0] || ''])[1];
// "A.1.2" → "A. 1. 2" as written in the France report.
export const locLabel = (loc) => (/^[A-Z]+(\.\d+)+$/.test(normLoc(loc)) ? normLoc(loc).split('.').join('. ') : normLoc(loc));

// Two shelf naming styles (Ms Ly, 8 Dec 2026):
//   France  "A.1.2"  = Rack A, Level 1, Position 2
//   VN / CN "A0302"  = Rack A, Position 03, Level 02 (position BEFORE level)
// What each part means, for the small line on the shelf label.
export function locParts(loc) {
  const L = normLoc(loc);
  let m = L.match(/^([A-Z]+)\.(\d+)\.(\d+)$/);
  if (m) return { rack: m[1], level: m[2], pos: m[3], text: `Rack ${m[1]} · Level ${m[2]} · Position ${m[3]}` };
  m = L.match(/^([A-Z]+)(\d{2})(\d{2})$/);
  if (m) return { rack: m[1], pos: m[2], level: m[3], text: `Rack ${m[1]} · Position ${m[2]} · Level ${m[3]}` };
  return null;
}

// Shelf-label list from what is typed: a list "A.1.1, A.1.2" and/or ranges.
//   "A.1.1-A.9.6"  → levels 1–9 × positions 1–6 (France)
//   "A0101-A0905"  → positions 01–09 × levels 01–05 (VN / CN), each position's levels together
// Duplicates removed; at most `max` labels.
export function expandLocs(text, max = 500) {
  const out = [];
  const pad = (n) => String(n).padStart(2, '0');
  for (const part of String(text ?? '').split(/[,;\n]+/).map((x) => normLoc(x)).filter(Boolean)) {
    let m = part.match(/^([A-Z]+)\.(\d+)\.(\d+)-(?:[A-Z]+\.)?(\d+)\.(\d+)$/);
    if (m) { for (let l = +m[2]; l <= +m[4]; l++) for (let p = +m[3]; p <= +m[5]; p++) out.push(`${m[1]}.${l}.${p}`); continue; }
    m = part.match(/^([A-Z]+)(\d{2})(\d{2})-(?:[A-Z]+)?(\d{2})(\d{2})$/);
    if (m) { for (let p = +m[2]; p <= +m[4]; p++) for (let l = +m[3]; l <= +m[5]; l++) out.push(`${m[1]}${pad(p)}${pad(l)}`); continue; }
    out.push(part);
  }
  return [...new Set(out)].slice(0, max);
}

// ── Opening stock (label the existing stock once, Ms Ly: 30 Dec 2026) ──────
// The warehouse counts each shelf and fills the stock-in sheet ("QR in") with the Location and the
// original stock-in date. Lines are sorted shelf by shelf, so the stickers print in the order the
// team walks the racks (sticker n/of follows that order).
export const openingSort = (lines) => lines.map((l, i) => [l, i])
  .sort(([a, i], [b, j]) => locCompare(normLoc(a.location), normLoc(b.location)) || i - j).map(([l]) => l);

// What to fix before printing: lines without a shelf, without a stock-in date (FIFO would treat the
// carton as new), without pcs per carton; and records too big for one save (≈4,000 cartons max).
export function openingChecks(lines, maxCartons = 3000) {
  const ls = (lines || []).filter((l) => clean(l.code) || num(l.qty) > 0);
  const codes = (f) => [...new Set(ls.filter(f).map((l) => clean(l.code)))];
  const cartons = ls.reduce((a, l) => a + split(l.qty, l.ppc).count, 0);
  return {
    lines: ls.length, cartons, shelves: new Set(ls.map((l) => normLoc(l.location)).filter(Boolean)).size,
    noLoc: codes((l) => !normLoc(l.location)), noDate: codes((l) => !l.stockInDate), noPpc: codes((l) => !num(l.ppc)),
    tooBig: cartons > maxCartons,
  };
}

// Shelves of an opening-stock upload that already hold cartons in the system (sheet uploaded twice?).
// `stock` = currentStock without this record. → [{ loc, cartons }]
export function shelvesAlreadyStocked(stock, wh, lines) {
  const want = new Set((lines || []).map((l) => normLoc(l.location)).filter(Boolean));
  const by = new Map();
  for (const c of stock) if (c.wh === wh && c.loc && want.has(c.loc)) { if (!by.has(c.loc)) by.set(c.loc, []); by.get(c.loc).push(c.cid); }
  return [...by].map(([loc, ids]) => ({ loc, cartons: ids.length, cids: ids.sort() })).sort((a, b) => locCompare(a.loc, b.loc));
}

// ── Standard stock data (one format for every warehouse) ────────────────────
// Ms Ly's file "QR project detail data.xlsx": the same columns for input (sheet "QR in") and
// export (sheet "Stock data"), one row per carton; "Barcode number" = the carton ID in the QR.
// Her header spelling is kept exactly so files line up.

export const STOCK_IN_HEADER = ['Entities', 'Customer Item No', 'Idea Item No', 'Product Name', 'Unit Code', 'Location', 'Pcs/carton', 'Lenght (cm)', 'Width (cm)', 'Height (cm)', 'net weight', 'gross weight', 'CBM', 'stock in date', 'PO number/ WO number', 'Suplier code', 'Suplier name', 'Quantity receive', 'sticker'];
export const STOCK_DATA_HEADER = ['Entities', 'Customer Item No', 'Idea Item No', 'Product Name', 'Barcode number', 'Unit Code', 'Location', 'Pcs/carton', 'Lenght (cm)', 'Width (cm)', 'Height (cm)', 'net weight', 'gross weight', 'CBM', 'stock in date', 'PO number/ WO number', 'Suplier code', 'Suplier name', 'shipped date', 'invoice No', 'Customer'];

const UNIT_OUT = { piece: 'pcs' };

// Every labelled carton with where it is now, or when / how it was shipped.
export function cartonLedger(records, { whName = (c) => c } = {}) {
  const all = [];
  replayStock(records, {
    onGone: (c, r) => { c.shipped = { date: r.shipDate || r.date, invoice: r.docNo, customer: r.customer || '', po: (r.scanPo || {})[c.code] || '' }; },
    make: (c, r) => {
      const e = {
        cid: c.id, code: c.code, ref: c.ref || '', desc: c.desc || '', unit: c.unit, qty: c.qty,
        entity: c.entity || whName(r.toWh), wh: r.toWh, loc: normLoc(c.location),
        l: c.l, w: c.w, h: c.h, nw: c.nw, gw: c.gw,
        inDate: c.stockInDate || r.date, po: c.po || fmtWO(c.wo) || (r.type === 'inbound' ? r.extRef || '' : ''),
        supCode: c.supplierCode || (r.type === 'handoff' ? 'production' : ''), supName: c.supplierName || (r.type === 'inbound' ? r.supplier || '' : r.type === 'handoff' ? 'production' : whName(r.fromWh)),
        shipped: null,
      };
      all.push(e);
      return e;
    },
  });
  // Raw materials used up at Production: out of stock, "Shipping Docs" = the request number (GR).
  for (const c of all) if (c.used && !c.shipped) { c.shipped = { date: c.used.date, invoice: c.used.req, customer: 'Production', po: '' }; delete c.used; }
  // The same carton ID made twice (should never happen): listed once, the last one, as on the stock screen.
  const seen = new Map(); for (const c of all) seen.set(c.cid, c);
  return [...seen.values()];
}

export function stockDataRows(ledger, { wh, inStockOnly = false } = {}) {
  return ledger
    .filter((c) => (!wh || c.wh === wh) && (!inStockOnly || !c.shipped))
    .sort((a, b) => locCompare(a.loc, b.loc) || a.code.localeCompare(b.code) || a.cid.localeCompare(b.cid, 'en', { numeric: true }))
    .map((c) => [c.entity, c.ref, c.code, c.desc, c.cid, UNIT_OUT[c.unit] || c.unit || 'pcs', locLabel(c.loc), c.qty,
      c.l || '', c.w || '', c.h || '', c.nw || '', c.gw || '', c.l && c.w && c.h ? round((num(c.l) * num(c.w) * num(c.h)) / 1e6, 6) : '',
      c.inDate || '', c.po || '', c.supCode, c.supName, c.shipped ? c.shipped.date : '', c.shipped ? c.shipped.invoice : '', c.shipped ? c.shipped.customer : '']);
}

// ── PDF text → table rows ───────────────────────────────────────────────────
// pdf.js gives positioned text pieces. Group them into lines (same y) and cells (gaps in x),
// then line every row up under the columns of the widest item row, with the header text found
// just above the first item row stacked per column. The result feeds packingListLines().

// "1.000" (Vietnamese thousands) → 1000; "2,700.00" → 2700; anything else stays text.
export function docNum(s) {
  const t = clean(s);
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return +t.replace(/\./g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return +t.replace(/,/g, '');
  if (/^\d+([.,]\d+)?$/.test(t)) return +t.replace(',', '.');
  return t;
}

// items: [{ s, x, y, w, h, page }] (y grows upward inside a page, as in PDF).
export function textToLines(items) {
  const sorted = items.filter((i) => clean(i.s)).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const tol = Math.max(2, (it.h || 8) * 0.5);
    let line = lines.find((l) => l.page === it.page && Math.abs(l.y - it.y) <= tol);
    if (!line) { line = { page: it.page, y: it.y, items: [] }; lines.push(line); }
    line.items.push(it);
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.cells = [];
    for (const it of l.items) {
      const last = l.cells[l.cells.length - 1];
      const gap = last ? it.x - last.x1 : Infinity;
      if (last && gap < Math.max(3, (it.h || 8) * 0.8)) { last.s += (gap > 0.5 ? ' ' : '') + it.s; last.x1 = Math.max(last.x1, it.x + it.w); }
      else l.cells.push({ s: it.s, x0: it.x, x1: it.x + it.w });
    }
    l.cells.forEach((c) => { c.s = clean(c.s); });
  }
  return lines.sort((a, b) => a.page - b.page || b.y - a.y);
}

export function linesToTable(lines) {
  const isItem = (l) => l.cells.some((c) => ILP_IN.test(c.s.toUpperCase()));
  const first = lines.findIndex(isItem);
  if (first < 0) return { rows: lines.map((l) => l.cells.map((c) => docNum(c.s))), text: lines.map((l) => l.cells.map((c) => c.s).join(' ')).join('\n') };
  const items = lines.filter(isItem);
  const anchor = items.reduce((a, b) => (b.cells.length > a.cells.length ? b : a));
  const cols = anchor.cells.map((c) => ({ x0: c.x0, x1: c.x1, c: (c.x0 + c.x1) / 2 }));
  const pick = (cell) => {
    let best = 0, bestScore = -Infinity;
    const cc = (cell.x0 + cell.x1) / 2;
    cols.forEach((col, i) => {
      const overlap = Math.min(cell.x1, col.x1) - Math.max(cell.x0, col.x0);
      const score = overlap > 0 ? overlap + 1000 : -Math.abs(cc - col.c);
      if (score > bestScore) { bestScore = score; best = i; }
    });
    return best;
  };
  const toRow = (l) => {
    const row = cols.map(() => '');
    for (const c of l.cells) { const i = pick(c); row[i] = row[i] ? `${row[i]} ${c.s}` : c.s; }
    return row;
  };
  // Header: the 1–6 lines just above the first item line, stacked per column. Take the depth that
  // names the most columns, so a title or address above the table doesn't spoil the header.
  const stack = (k) => {
    const head = cols.map(() => '');
    for (const l of lines.slice(Math.max(0, first - k), first)) toRow(l).forEach((s, i) => { if (s) head[i] = head[i] ? `${head[i]} ${s}` : s; });
    return head;
  };
  let head = cols.map(() => ''), best = -1;
  for (let k = 1; k <= Math.min(6, first); k++) {
    const h = stack(k), n = Object.keys(plColumns(h)).length;
    if (n > best) { best = n; head = h; }
  }
  const rows = [head, ...lines.slice(first).map((l) => toRow(l).map(docNum))];
  return { rows, text: lines.map((l) => l.cells.map((c) => c.s).join(' ')).join('\n') };
}

// Purchase order number anywhere on the document (e.g. POVNP-2600001, PONL-2600001, PO #1234567890).
export function docPO(text) {
  const m = String(text).toUpperCase().match(/\bPO[A-Z]{0,5}-\d{5,}\b/) || String(text).toUpperCase().match(/\bPO\s*(?:NO\.?|#)?\s*:?\s*((?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{4,})/);
  return m ? (m[1] || m[0]) : '';
}

// ── Which cartons may move (availability) ───────────────────────────────────
// Default rule (9 Dec 2026, until the warehouse asks for another one): a carton may be picked, transferred,
// given to Production or shipped only when the warehouse it is in has CONFIRMED it, i.e. counted it on the
// receipt of the record that brought it there (production handoff, supplier receipt, transfer). 10 expected,
// 9 counted → those 9 can move, the 10th stays pending until a recount finds it. A receipt this phone sent but
// the server has not accepted yet does not count. Not pending: labelled existing stock (opening), leftovers back
// from Production, raw materials given out (the scan is the handover). Cartons with an unresolved stock problem
// are refused separately (disputed). Applies to NEW movements only: old records and the Excel stay as they are.
// `entry` = a currentStock() entry, `recOf(id)` → record. Returns null (free to move) or { why, rec }.
export function receiptHold(entry, recOf) {
  const a = entry && entry.arr ? recOf(entry.arr) : null;
  if (!a || a.status === 'void' || !hasReceipt(a) || a.opening) return null;
  if (!a.receipt) return { why: 'awaiting', rec: a };
  if (a._pending) return { why: 'serverWait', rec: a };
  if (!(a.receipt.ids || []).includes(entry.cid)) return { why: 'notCounted', rec: a };
  return null;
}
// Stock split into what may move now (`ok`), what is pending receipt (`held`) and what has an unresolved stock
// problem (`disputed`, the red banner: "Stock dispute"). Only `ok` is ever planned or suggested for picking, on the
// phone, the printed pick list and its Excel, the same cartons Save accepts (ChatGPT reply to file 30: a counted
// carton with a stock dispute was still suggested, then refused at save). A carton both pending and disputed counts
// as disputed (the office must act). `problems` = stockConflicts(records) when the caller already has it;
// `exceptId` = the record being filled in (its own problems do not block it, same as disputed() in store.js).
export function splitAvailable(stock, records, { problems, exceptId = '' } = {}) {
  const recs = [...records];
  const by = new Map(recs.map((r) => [r.id, r]));
  const bad = new Set((problems || stockConflicts(recs)).filter((x) => x.cid && x.rec && x.rec.id !== exceptId).map((x) => x.cid));
  const ok = [], held = [], disputed = [];
  for (const c of stock) (bad.has(c.cid) ? disputed : receiptHold(c, (id) => by.get(id)) ? held : ok).push(c);
  return { ok, held, disputed };
}
export function holdText(h) {
  const d = h.rec.docNo || h.rec.id;
  return {
    awaiting: tr(`not received yet: ${d} is waiting for the warehouse to confirm its receipt (scan the cartons on arrival)`, `chưa nhận: ${d} đang chờ kho xác nhận nhận hàng (quét thùng khi hàng đến)`),
    serverWait: tr(`the receipt of ${d} is still waiting for the server`, `xác nhận nhận hàng của ${d} vẫn đang chờ máy chủ`),
    notCounted: tr(`not counted on the receipt of ${d}: it stays pending until a recount on ${d} finds it`, `chưa đếm khi nhận ${d}: chờ đến khi đếm lại trên ${d} tìm thấy`),
  }[h.why] || '';
}

// ── Pick suggestion (FIFO) ──────────────────────────────────────────────────
// For an item on the pick list: what is in stock in the warehouse, and which locations to pick from,
// oldest stock first, until the asked quantity is covered.
export function pickSuggest(stock, wh, code, need) {
  // Same rule as the printed pick list (review #23): oldest carton first, then shelf, so a shelf that
  // mixes old and new stock is not taken as a whole before an older carton elsewhere.
  const mine = stock.filter((c) => c.code === code && (!wh || c.wh === wh))
    .sort((a, b) => String(a.inDate || a.date || '').localeCompare(String(b.inDate || b.date || '')) || locCompare(a.loc, b.loc) || num(b.qty) - num(a.qty));
  const onHand = round(mine.reduce((a, c) => a + num(c.qty), 0), 3);
  const from = [];
  let left = num(need);
  for (const c of mine) {
    if (left <= 0) break;
    const k = c.loc || '';
    let g = from.find((x) => x.loc === k);
    if (!g) { g = { loc: k, inDate: c.inDate || c.date || '', cartons: 0, qty: 0 }; from.push(g); }
    g.cartons += 1; g.qty = round(g.qty + num(c.qty), 3);
    left = round(left - num(c.qty), 3);
  }
  return { onHand, enough: onHand >= num(need), from };
}

// Pick plan for the floor (printed / Excel pick list): what is still to pick for each item on the
// list, which shelf to take it from (oldest stock first) and how many cartons there. One row per
// item + shelf, each item's rows oldest stock-in date first (FIFO). Items without enough stock get
// a "short" row. `stock` is currentStock(), which already leaves out cartons scanned on saved shipments.
// `held` (optional): cartons in stock but pending receipt (splitAvailable); a short item says how much of it waits.
// `disputed` (optional): cartons with an unresolved stock problem; never planned, a short item says how much of it.
export function pickPlan(rec, stock, held = [], disputed = []) {
  const pp = pickProgress(rec);
  const scanned = new Set((rec.scans || []).map((x) => x.cid));
  const rows = [];
  const short = [];
  for (const p of pp.rows) {
    let left = round(num(p.qty) - num(p.gotQty), 3);
    if (left <= 0) continue;
    const mine = stock.filter((c) => c.code === p.code && (!rec.fromWh || c.wh === rec.fromWh) && !scanned.has(c.cid))
      .sort((a, b) => String(a.inDate || a.date || '').localeCompare(String(b.inDate || b.date || '')) || locCompare(a.loc, b.loc) || num(b.qty) - num(a.qty));
    const onHand = round(mine.reduce((a, c) => a + num(c.qty), 0), 3);
    const byLoc = new Map();
    for (const c of mine) {
      if (left <= 0) break;
      const take = Math.min(num(c.qty), left);
      const g = byLoc.get(c.loc) || { onHand, loc: c.loc, code: p.code, ref: p.ref || '', desc: p.desc || '', po: p.po || '', inDate: c.inDate || c.date || '', cartons: 0, qty: 0, open: 0, cids: [] };
      g.cartons += 1; g.qty = round(g.qty + take, 3); g.cids.push(c.cid);
      if (take < num(c.qty)) g.open = take;
      byLoc.set(c.loc, g);
      left = round(left - take, 3);
    }
    rows.push(...byLoc.values());
    const sum = (list) => round(list.filter((c) => c.code === p.code && (!rec.fromWh || c.wh === rec.fromWh) && !scanned.has(c.cid)).reduce((a, c) => a + num(c.qty), 0), 3);
    const waiting = sum(held), dispute = sum(disputed);
    if (left > 0) short.push({ code: p.code, ref: p.ref || '', desc: p.desc || '', need: round(num(p.qty) - num(p.gotQty), 3), onHand, missing: left, ...(waiting ? { waiting } : {}), ...(dispute ? { dispute } : {}) });
  }
  // FIFO shown on paper (Ms Ly, 2 Dec 2026): each item together, oldest stock-in date first, then shelf.
  rows.sort((a, b) => a.code.localeCompare(b.code) || String(a.inDate).localeCompare(String(b.inDate)) || locCompare(a.loc, b.loc));
  return { rows, short, done: pp.rows.filter((r) => num(r.gotQty) >= num(r.qty)).map((r) => r.code) };
}

// ── What the document says about itself ─────────────────────────────────────
// Supplier ("Đơn vị bán hàng: CÔNG TY TNHH …", or the first company line that isn't ours)
// and the document number ("Số: PX1096/11", "Packing List No. …", "Số DO: …").
export function docSupplier(text) {
  const lines = String(text).split('\n').map(clean).filter(Boolean);
  for (const l of lines) {
    const m = l.match(/(?:đơn vị bán hàng|người bán|nhà cung cấp|seller|supplier|shipper|vendor)\s*:\s*(.{3,80})/i);
    if (m && !/idea\s*l/i.test(m[1])) return clean(m[1].replace(/\s*(địa chỉ|address|mst|tel)\b.*$/i, ''));
  }
  for (const l of lines.slice(0, 15)) {
    if (/idea\s*l/i.test(l)) continue;
    const m = l.match(/((?:công ty|cong ty|company)\b.{3,70}|.{3,60}\b(?:co\.,?\s*ltd|ltd\.?|limited|gmbh|s\.?a\.?s\.?|b\.v\.?))/i);
    if (m) return clean(m[1].replace(/\s*(địa chỉ|address|mst|tel)\b.*$/i, ''));
  }
  return '';
}

export function docNumber(text) {
  const t = String(text);
  const res = [
    /(?:packing\s*list\s*no|invoice\s*no|delivery\s*note\s*no|p\/?l\s*no)\.?\s*[:#]?\s*([A-Z0-9][\w/#.-]{2,30})/gi,
    /(?<!M[ẫaâ]u\s{0,2})\bSố(?:\s*phiếu)?\s*:\s*([A-Z0-9][\w/.-]{2,30})/gi,
    /\bSố\s*DO(?:\s*\(DO\))?\s*:?\s*([A-Z0-9][\w/.-]{2,30})/gi,
  ];
  // A real document number always has digits in it ("PHIẾU" read as "PHI" is not one).
  for (const re of res) for (const m of t.matchAll(re)) { const v = m[1].replace(/[.,;]+$/, ''); if (/\d/.test(v)) return v; }
  return '';
}

// ── Supplier sticker pack (4 Dec 2026) ──────────────────────────────────────
// Purchasing sends our carton stickers to the supplier with the PO; the supplier prints them and sticks
// one on each carton before shipping, so the warehouse only scans on arrival. One row per line, with the
// carton numbers (1…N across the list) that belong to it.
export function supplierStickerRows(rec) {
  const rows = [];
  const byLn = new Map();
  for (const c of recordCartons(rec)) {
    let r = byLn.get(c.ln);
    if (!r) {
      r = { ln: c.ln, code: c.code, ref: c.ref || '', desc: c.desc || '', po: clean(c.po) || clean(rec.extRef), unit: c.unit, from: c.n, to: c.n, cartons: 0, qty: 0, perCarton: 0, odd: 0 };
      byLn.set(c.ln, r); rows.push(r);
    }
    r.to = c.n; r.cartons++; r.qty += num(c.qty);
    if (c.isPartial) r.odd = num(c.qty); else r.perCarton = num(c.qty);
  }
  return rows.map((r) => ({ ...r, qty: round(r.qty, 3), cartonNos: r.from === r.to ? String(r.from) : `${r.from}–${r.to}` }));
}

// The email Purchasing sends with the sticker PDF (plain text, ready to paste).
export function supplierEmail(rec, { whName = '' } = {}) {
  const rows = supplierStickerRows(rec);
  const pos = [...new Set(rows.map((r) => r.po).filter(Boolean))];
  const po = pos.join(', ') || clean(rec.docNo);
  const cartons = rows.reduce((s, r) => s + r.cartons, 0);
  const subject = `Carton stickers for PO ${po}: please stick one on each carton before shipping`;
  const body = [
    `Dear ${clean(rec.supplier) || 'Sir or Madam'},`,
    '',
    `Please find attached the carton stickers for PO ${po}: ${cartons} carton${cartons === 1 ? '' : 's'}${whName ? `, delivery to ${whName}` : ''}.`,
    '',
    'Before shipping, please:',
    '1. Print the PDF at 100% (actual size) on A4 sticker sheets, 8 per page (105 × 74 mm). Plain paper and clear tape also work.',
    '2. Stick one sticker on the side of each carton, flat and not over a fold. The item code and quantity on the sticker must match what is inside.',
    '3. Every sticker is unique: please do not copy a sticker or use it twice.',
    '4. If the number of cartons or the quantity per carton changes, please tell us before shipping and we will send new stickers.',
    '',
    'Page 1 of the PDF shows which carton numbers belong to which item.',
    '',
    'Thank you.',
    '',
    'Best regards,',
  ].join('\n');
  return { subject, body, po, cartons };
}

// One receipt as Ms Ly's "QR in" sheet (the list just received): one row per line.
export function qrInRows(rec, { whName = (c) => c } = {}) {
  return (rec.lines || []).filter((l) => num(l.qty) > 0).map((l) => [
    l.entity || whName(rec.toWh), l.ref || '', l.code, l.desc || '', UNIT_OUT[l.unit] || l.unit || 'pcs', locLabel(l.location || ''), num(l.ppc) || '',
    num(l.l) || '', num(l.w) || '', num(l.h) || '', num(l.nw) || '', num(l.gw) || '',
    num(l.l) && num(l.w) && num(l.h) ? round((num(l.l) * num(l.w) * num(l.h)) / 1e6, 6) : '',
    l.stockInDate || rec.date || '', l.po || fmtWO(l.wo) || rec.extRef || '', l.supplierCode || '', l.supplierName || rec.supplier || (rec.type === 'handoff' ? 'production' : ''),
    num(l.qty), split(l.qty, l.ppc).count || '']);
}

// ── Photos: a looser reading ────────────────────────────────────────────────
// Phone photos of paper rarely give clean columns. For every ILP code in the read text, take the
// quantity written after a unit word ("Lọ 100", "Hộp 1.000"), else the first number after the code on
// its line, else the first number on the next lines (until the next code). The warehouse checks it.
const UNIT_WORD = /^(cai|lo|cuon|hop|thung|bo|to|chai|pcs|pc|pce|kg|roll|rolls|box|boxes|set|sets|ream|sheet|sheets)$/;
const QTY_TOKEN = /^\d{1,3}(?:[.,]\d{3})+$|^\d{1,7}$/;

export function looseLines(text, { firstLn = 1 } = {}) {
  const L = String(text).split('\n');
  const out = [];
  let ln = firstLn;
  for (let i = 0; i < L.length; i++) {
    const up = L[i].toUpperCase();
    const m = up.match(/ILP[A-Z0-9]{6,}/);
    if (!m) continue;
    const seg = [L[i].slice(up.indexOf(m[0]) + m[0].length)];
    for (let j = i + 1; j < Math.min(L.length, i + 4) && !/ILP[A-Z0-9]{6,}/i.test(L[j]); j++) seg.push(L[j]);
    const toks = seg.join(' \n ').split(/\s+/).filter(Boolean);
    const unitAt = toks.findIndex((t) => !/\d/.test(t) && UNIT_WORD.test(norm(t).replace(/[^a-z]/g, '')));
    const val = (t) => { const v = docNum(t); return typeof v === 'number' && v > 0 ? v : 0; };
    let qty = 0;
    if (unitAt >= 0) for (const t of toks.slice(unitAt + 1, unitAt + 3)) if (QTY_TOKEN.test(t) && val(t)) { qty = val(t); break; }
    const sure = qty > 0; // found right after the unit word; anything below is a guess
    if (!qty) for (const t of seg[0].split(/\s+/)) if (QTY_TOKEN.test(t) && val(t)) { qty = val(t); break; }
    if (!qty) for (const t of toks) if (QTY_TOKEN.test(t) && val(t)) { qty = val(t); break; }
    const unit = unitAt >= 0 ? unitCode(toks[unitAt]) : 'piece';
    out.push({ ln: ln++, code: m[0], ref: '', desc: '', unit, qty, ppc: '', reqQty: '', wo: '', po: '', nw: '', gw: '', pnw: '', pgw: '', l: '', w: '', h: '', printDate: '', packDate: '', fsc: '', bundle: '', pallet: '', perPallet: '', location: '', entity: '', ...(sure ? {} : { qtyGuess: true }) });
  }
  return out;
}

// A code read from a photo that is not in the item list: the closest known code (at most 2 characters
// different, same length ±1), or '' if none is close enough.
export function closestCode(code, known) {
  const d = (a, b) => {
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 1) return 99;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  };
  let best = '', bestD = 3, ties = 0;
  for (const k of known) {
    const x = d(code, k);
    if (x < bestD) { best = k; bestD = x; ties = 0; } else if (x === bestD) ties++;
  }
  return bestD <= 2 && !ties ? best : '';
}

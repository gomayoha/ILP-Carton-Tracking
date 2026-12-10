// Excel in and out. SheetJS (≈1 MB) is only loaded when one of these functions is used.

import { tr } from './i18n.js';
import { loadScript, norm, clean, num, today, fmtDate, toCSV, downloadFile } from './util.js';
import { packingRows, totals, movementBlocks, movementExceptions, exceptionMap, LAYOUTS, recordCartons, split, fmtWO, warehouse, scanGroups, packingListLines, repackBalance, rackOf, locLabel, STOCK_IN_HEADER, STOCK_DATA_HEADER, docPO, docSupplier, docNumber, qrInRows, looseLines } from './model.js';
import { itemToRow, rowToItem } from './store.js';

async function XLSX() {
  if (!window.XLSX) await loadScript('vendor/xlsx.full.min.js');
  return window.XLSX;
}

// ── Item master import ──────────────────────────────────────────────────────
// Reads any sheet whose header row names an internal-code column, e.g. the stock report
// sheets "STOCK PRINT REPORT", "PRINT", "item", "vị trí", "In-out detail", "SPEC".
// Header names are matched exactly (after removing accents), in priority order.

const SYN = {
  code: ['internal code', 'interal code', 'sku', 'no.', 'item no.', 'ilp code', 'ma hang'],
  ref: ['customer ref', 'customer code', 'reference', 'refer', 'ma khach hang', 'ma kh'],
  desc: ['description', 'ten hang', 'item name', 'ten hang (mo ta chi tiet)'],
  uom: ['base unit of measure', 'uom', 'don vi tinh', 'dvt', 'unit'],
  ppc: ['pcs/box', 'qty/uom', 'pcs/carton', 'pcs/ctn', 'qty'],
  l: ['l(cm)', 'l', 'leght', 'length'],
  w: ['w(cm)', 'w', 'width'],
  h: ['h(cm)', 'h', 'hight', 'height'],
  nw: ['net (kg)', 'net weight', 'n.w', 'nw'],
  gw: ['gross(kg)', 'gross (kg)', 'gross weight', 'g.w', 'gw'],
  cust: ['customer'],
  status: ['status'],
};

const CODE_RE = /^ILP[A-Z0-9]{6,}$/;
const BAD = new Set(['', '0', '#N/A', '#REF!', '#VALUE!', 'N/A', '-']);
const UOM_MAP = { piece: 'piece', pcs: 'piece', pce: 'piece', box: 'box', roll: 'roll', kg: 'kg', kilogram: 'kg', pair: 'pair', set: 'set', ream: 'ream', sheet: 'sheet' };

function findCols(headerRow, dataRows) {
  const h = headerRow.map((c) => norm(c));
  const col = {};
  for (const [k, list] of Object.entries(SYN)) {
    col[k] = -1;
    for (const s of list) { const i = h.indexOf(s); if (i >= 0) { col[k] = i; if (k === 'ref') col.refWeak = s === 'refer'; break; } }
  }
  // Several sheets have more than one code-like header ("No." and "ILP code" in SPEC).
  // Use the first candidate column whose values really are ILP codes.
  const hits = (i) => dataRows.reduce((n, r) => n + (CODE_RE.test(clean(r[i]).toUpperCase()) ? 1 : 0), 0);
  col.code = -1;
  let best = 0;
  for (const s of SYN.code) {
    const i = h.indexOf(s);
    if (i < 0) continue;
    const n = hits(i);
    if (n > best) { best = n; col.code = i; } // most real codes wins; ties keep the higher-priority name
  }
  return col;
}

export async function parseItemFiles(files, existingRows = []) {
  const X = await XLSX();
  const items = new Map();
  for (const r of existingRows) { const it = rowToItem(r); if (it.code) items.set(it.code, it); }
  const report = [];
  for (const file of files) {
    const wb = X.read(await file.arrayBuffer(), { type: 'array', dense: true });
    for (const name of wb.SheetNames) {
      const rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false });
      for (let hi = 0; hi < Math.min(6, rows.length); hi++) {
        const col = findCols(rows[hi], rows.slice(hi + 1));
        if (col.code < 0 || (col.ref < 0 && col.desc < 0 && col.l < 0 && col.ppc < 0)) continue;
        const isErp = norm(rows[hi][col.uom] || '') === 'base unit of measure';
        let used = 0;
        for (let r = hi + 1; r < rows.length; r++) {
          const row = rows[r];
          const code = clean(row[col.code]).toUpperCase();
          if (!CODE_RE.test(code)) continue;
          used++;
          const it = items.get(code) || { code, ref: '', desc: '', uom: '', ppc: '', l: '', w: '', h: '', nw: '', gw: '', cust: '' };
          const txt = (k) => (col[k] >= 0 ? clean(row[col[k]]) : '');
          const n = (k) => (col[k] >= 0 ? num(row[col[k]]) : 0);
          const ref = txt('ref');
          // Latest row wins (logs are in date order). SPEC's "Refer" column only fills a gap.
          if (ref && !BAD.has(ref.toUpperCase()) && (!col.refWeak || !it.ref)) it.ref = ref;
          const desc = txt('desc');
          if (desc && !BAD.has(desc) && (isErp || !it.desc)) it.desc = desc;
          const uom = UOM_MAP[norm(txt('uom'))];
          if (uom && (isErp || !it.uom)) it.uom = uom;
          for (const k of ['ppc', 'l', 'w', 'h', 'nw', 'gw']) { const v = n(k); if (v > 0) it[k] = v; }
          const cust = txt('cust');
          const st = norm(txt('status'));
          if (cust && st === 'out' && !/transfer|remain|nhan|tra ve/i.test(norm(cust))) it.cust = cust;
          items.set(code, it);
        }
        if (used) report.push({ file: file.name, sheet: name, rows: used });
        break;
      }
    }
  }
  const list = [...items.values()].sort((a, b) => a.code.localeCompare(b.code));
  return {
    rows: list.map(itemToRow),
    report,
    stats: {
      total: list.length,
      withRef: list.filter((i) => i.ref).length,
      withDesc: list.filter((i) => i.desc).length,
      withCarton: list.filter((i) => num(i.ppc) > 0).length,
    },
    sample: list.filter((i) => i.ref).slice(0, 6),
  };
}

// ── Supplier packing list import ────────────────────────────────────────────
// Takes the sheet with the most item rows. Returns { lines, warnings, sheet }.

const isImage = (f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(f.name);
export const isDocFile = (f) => isImage(f) || /\.pdf$/i.test(f.name) || f.type === 'application/pdf';

// A table read from a PDF or a photo → lines, plus what the document says about itself.
function readLines(t, opts) {
  let res = packingListLines(t.rows, opts);
  // Columns could not be lined up: read code by code instead.
  if (!res.lines.length) { const lines = looseLines(t.text, opts); if (lines.length) res = { lines, warnings: [], supplier: '', date: '' }; }
  return res;
}

// Photos: a second reading only fills what the first one missed (a quantity or unit, or a whole code).
// A quantity the first reading only guessed (not right after the unit word) gives way to a sure one.
function fillGaps(res, alt, { addCodes = true } = {}) {
  const byCode = new Map(alt.lines.map((l) => [l.code, l]));
  const have = new Set(res.lines.map((l) => l.code));
  res.lines = res.lines.map((l) => {
    const b = byCode.get(l.code);
    if (!b || !(num(b.qty) > 0)) return l.unit !== 'piece' || !b ? l : { ...l, unit: b.unit };
    const take = !(num(l.qty) > 0) || (l.qtyGuess && !b.qtyGuess);
    const out = { ...l, unit: l.unit !== 'piece' ? l.unit : b.unit };
    if (take) { out.qty = b.qty; if (b.qtyGuess) out.qtyGuess = true; else delete out.qtyGuess; }
    return out;
  });
  if (addCodes || !res.lines.length) {
    let ln = Math.max(0, ...res.lines.map((l) => l.ln)) + 1;
    for (const b of alt.lines) if (!have.has(b.code)) { res.lines.push({ ...b, ln: ln++ }); have.add(b.code); }
  }
  return res;
}

async function fromTable(t, opts, how) {
  let res = how === 'photo' ? readLines(t, opts) : packingListLines(t.rows, opts);
  if (how === 'photo' && t.rows2) res = fillGaps(res, readLines(t.rows2, opts));
  // A quantity still missing or only guessed (uneven light, or numbers written right against the cell
  // border): read the photo again with the light evened out and the table borders removed. This second
  // reading only fills gaps; it never adds codes the first one did not see.
  if (how === 'photo' && t.retry && (!res.lines.length || res.lines.some((l) => !(num(l.qty) > 0) || l.qtyGuess))) {
    const t2 = await t.retry();
    res = fillGaps(res, readLines(t2, opts), { addCodes: false });
    if (t2.rows2) res = fillGaps(res, readLines(t2.rows2, opts), { addCodes: false });
    if (!docPO(t.text) && docPO(t2.text)) t = { ...t, text: t.text + '\n' + t2.text };
  }
  for (const l of res.lines) delete l.qtyGuess;
  const po = docPO(t.text);
  if (po) for (const l of res.lines) if (!l.po) l.po = po;
  if (how === 'photo' && res.lines.length) res.warnings.unshift(tr('Read from a picture: check every code and quantity against the paper before printing.', 'Đọc từ ảnh: kiểm tra từng mã hàng và số lượng với chứng từ giấy trước khi in.'));
  return { ...res, po, supplier: res.supplier || docSupplier(t.text), docNo: docNumber(t.text), sheet: how === 'photo' ? 'photo' : 'PDF', how };
}

// opts.onProgress(fraction, page, pages) while a photo / scanned page is being read.
export async function parsePackingListFile(file, opts = {}) {
  if (isImage(file)) {
    if (/\.(heic|heif)$/i.test(file.name)) return { lines: [], warnings: [tr('HEIC photos cannot be opened here. On iPhone, take the photo from this page (Upload → Take Photo), or save it as JPEG.', 'Không mở được ảnh HEIC. Trên iPhone, chụp ảnh ngay từ trang này (Tải lên → Chụp ảnh), hoặc lưu dạng JPEG.')] };
    const { ocrTable } = await import('./ocr.js');
    return fromTable(await ocrTable([file], opts.onProgress), opts, 'photo');
  }
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const { pdfTable, pdfPageCanvases } = await import('./pdf.js');
    const t = await pdfTable(file);
    if (t.hasText) return fromTable(t, opts, 'pdf');
    // Scanned PDF: pictures only, read them like photos.
    const { ocrTable } = await import('./ocr.js');
    const pages = await pdfPageCanvases(file);
    const res = await fromTable(await ocrTable(pages, opts.onProgress), opts, 'photo');
    if (pages.total > pages.length) res.warnings.unshift(tr(`Only the first ${pages.length} of ${pages.total} pages were read. Split the PDF and upload the rest separately.`, `Chỉ đọc ${pages.length} / ${pages.total} trang đầu. Hãy tách file PDF và tải phần còn lại riêng.`));
    return res;
  }
  const X = await XLSX();
  const wb = X.read(await file.arrayBuffer(), { type: 'array', dense: true });
  let best = null;
  for (const name of wb.SheetNames) {
    const rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false });
    const res = packingListLines(rows, opts);
    if (!best || res.lines.length > best.lines.length) best = { ...res, sheet: name };
  }
  return best || { lines: [], warnings: [], sheet: '' };
}

// ── Exports ─────────────────────────────────────────────────────────────────

function sheetFrom(X, rows, widths, dateCols = []) {
  const conv = rows.map((r, i) => (i === 0 ? r : r.map((v, j) => (dateCols.includes(j) && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + 'T00:00:00') : v))));
  const ws = X.utils.aoa_to_sheet(conv, { cellDates: true, dateNF: 'dd/mm/yyyy' });
  if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
  return ws;
}

const safeName = (s) => String(s).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);

// Rows ready to paste into the stock report, grouped by warehouse sheet. `all` = EVERY record (the complete
// history): quantities are accepted once on it and only then filtered to `records`, so a selection or a date
// range never resets a GR allowance (ChatGPT round 6, N23). What was not accepted is left out of the rows and
// listed in `.exceptions` (and the "Not counted" sheet): tried, accepted, why.
export function stockRows(records, settings, { all = null } = {}) {
  const exc = movementExceptions(all || records);
  const map = exceptionMap(exc);
  const ids = new Set(records.map((r) => r.id));
  const byWh = new Map();
  const sorted = [...records].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || 0) - (b.createdAt || 0));
  for (const rec of sorted) {
    if (rec.status === 'void') continue;
    for (const b of movementBlocks(rec, settings, map)) {
      const key = b.wh.code;
      if (!byWh.has(key)) byWh.set(key, { wh: b.wh, layout: b.layout, header: b.header, rows: [] });
      byWh.get(key).rows.push(...b.rows);
    }
  }
  // Goods shipped in new cartons with no source carton scanned (old shipments, v1.10–v1.13, entered as lines only):
  // nothing can be taken from stock because nobody knows which cartons they came from, so they are listed for the
  // office to reconcile with the paper / Excel, per document and item (ChatGPT round 9, N30). A linked repack has
  // nothing left over and is not listed.
  const unsourced = [];
  for (const rec of sorted) {
    if (rec.status === 'void' || rec.type !== 'shipment') continue;
    for (const b of repackBalance(rec)) {
      const left = Math.round((b.packed - b.taken) * 1000) / 1000;
      if (left > 0) unsourced.push({ rec, i: -1, cid: '', code: b.code, unit: b.unit, tried: left, accepted: 0, why: 'noSource' });
    }
  }
  const out = [...byWh.values()];
  Object.defineProperty(out, 'exceptions', { value: [...exc.filter((m) => ids.has(m.rec.id)), ...unsourced], enumerable: false });
  return out;
}

export const EXCEPTION_WHY = {
  returnOver: ['More came back than was still out under this GR', 'Trả về nhiều hơn số còn nợ theo GR này'],
  noGr: ['Return without a GR number', 'Phiếu trả không có số GR'],
  tooMuch: ['Took more than was in the carton', 'Lấy nhiều hơn số trong thùng'],
  gone: ['Carton was already out of stock', 'Thùng đã xuất trước đó'],
  used: ['Carton was already used up at Production', 'Thùng đã giao hết cho sản xuất'],
  otherWh: ['Carton was in another warehouse', 'Thùng đang ở kho khác'],
  unknown: ['Carton not known', 'Không biết thùng này'],
  noSource: ['Shipped in new cartons, no source carton scanned: stock NOT reduced. Check the paper / Excel', 'Xuất trong thùng mới, không quét thùng nguồn: tồn kho CHƯA trừ. Kiểm tra phiếu giấy / Excel'],
};
export const exceptionText = (m) => { const w = EXCEPTION_WHY[m.why] || [m.why, m.why]; return tr(w[0], w[1]); };

// `all` = every record, see stockRows.
export async function downloadStockRows(records, settings, label, all = null) {
  const X = await XLSX();
  const wb = X.utils.book_new();
  const blocks = stockRows(records, settings, { all });
  for (const b of blocks) {
    const dateCol = b.layout === 'trading' ? 6 : 6;
    const widths = b.layout === 'trading' ? [20, 22, 18, 12, 9, 8, 12, 22, 20] : [18, 22, 14, 12, 8, 8, 12, 22, 14, 14];
    X.utils.book_append_sheet(wb, sheetFrom(X, [b.header, ...b.rows], widths, [dateCol]), safeName(`${b.wh.code} (${b.layout === 'trading' ? 'In-out detail' : 'PRINT'})`));
  }
  if (blocks.exceptions.length) {
    const head = ['Doc no', 'Date', 'Carton', 'Item', 'Quantity tried', 'Quantity counted', 'Not counted', 'Why'];
    const rows = blocks.exceptions.map((m) => { const s = (m.rec.scans || [])[m.i] || {}; return [m.rec.docNo || m.rec.id, m.rec.date || '', m.cid || tr('(no source carton)', '(không có thùng nguồn)'), m.code || s.code || '', m.tried, m.accepted, Math.round((m.tried - m.accepted) * 1000) / 1000, exceptionText(m)]; });
    X.utils.book_append_sheet(wb, sheetFrom(X, [head, ...rows], [14, 12, 18, 18, 12, 12, 12, 40], [1]), 'Not counted');
  }
  if (!blocks.length) X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['No movements in this selection']]), 'Empty');
  X.writeFile(wb, `ILP stock rows ${label || today()}.xlsx`);
}

export function linesTable(records, settings) {
  const header = ['Type', 'Doc no', 'Date', 'Status', 'From', 'To', 'Customer', 'Customer PO', 'Internal code', 'Customer ref', 'Description', 'Quantity', 'Unit', 'Pcs/carton', 'Cartons', 'Packing', 'Work order', 'N.W total (kg)', 'G.W total (kg)', 'Source'];
  const rows = [header];
  for (const rec of records) {
    for (const l of rec.lines || []) {
      const s = split(l.qty, l.ppc);
      const nw = rec.type === 'shipment' ? s.full * num(l.nw) + (s.partial > 0 ? num(l.pnw) : 0) : '';
      const gw = rec.type === 'shipment' ? s.full * num(l.gw) + (s.partial > 0 ? num(l.pgw) : 0) : '';
      rows.push([rec.type, rec.docNo, rec.date, rec.status, rec.fromWh, rec.toWh || '', rec.customer || '', l.po || '', l.code, l.ref || '', l.desc || '', num(l.qty), l.unit || 'piece', num(l.ppc) || '', s.count || '',
        s.count ? `${s.full}T(${num(l.ppc)})${s.partial ? ` + 1T(${s.partial})` : ''}` : '', fmtWO(l.wo), nw === '' ? '' : Math.round(nw * 100) / 100, gw === '' ? '' : Math.round(gw * 100) / 100, 'entered']);
    }
    for (const g of scanGroups(rec)) {
      rows.push([rec.type, rec.docNo, rec.date, rec.status, rec.fromWh, rec.toWh || '', rec.customer || '', '', g.code, g.ref || '', g.desc || '', g.qty, g.unit || 'piece', g.qtyPer, g.cartons, `${g.cartons}T(${g.qtyPer})`, '', '', '', 'scanned']);
    }
  }
  return rows;
}

export async function downloadLines(records, settings, label, format = 'xlsx') {
  const rows = linesTable(records, settings);
  if (format === 'csv') return downloadFile(`ILP records ${label || today()}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
  const X = await XLSX();
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, sheetFrom(X, rows, [10, 12, 11, 8, 8, 8, 18, 14, 17, 20, 28, 10, 7, 9, 8, 16, 10, 10, 10, 9], [2]), 'Records');
  X.writeFile(wb, `ILP records ${label || today()}.xlsx`);
}

// Stock by location, in the layout of the France warehouse report: one sheet per rack,
// Location · Référence · Nombre cartons · Quantity par carton · Mouvement · Commentaires
// (+ internal code, description and total so nothing has to be looked up).
export async function downloadStockByLocation(rows, whName) {
  const X = await XLSX();
  const wb = X.utils.book_new();
  const racks = new Map();
  for (const r of rows) {
    const k = r.loc ? `Rack ${rackOf(r.loc)}` : 'Sans emplacement';
    if (!racks.has(k)) racks.set(k, []);
    racks.get(k).push(r);
  }
  const head = ['Location', 'Référence', 'Nombre\ncartons', 'Quantity\npar carton', 'Mouvement', 'Commentaires', 'Internal code', 'Description', 'Total qty'];
  const keys = [...racks.keys()].sort((a, b) => (a === 'Sans emplacement') - (b === 'Sans emplacement') || a.localeCompare(b));
  for (const k of keys) {
    const body = racks.get(k).map((r) => [r.loc ? locLabel(r.loc) : '', r.ref || r.code, r.cartons, r.perCarton, '', '', r.code, r.desc || '', r.qty]);
    const aoa = [[`${k}${whName ? ' · ' + whName : ''}`], ['Dernière date: ', new Date(today() + 'T00:00:00')], [], head, ...body];
    const ws = X.utils.aoa_to_sheet(aoa, { cellDates: true, dateNF: 'dd/mm/yyyy' });
    ws['!cols'] = [10, 18, 10, 11, 12, 16, 17, 26, 10].map((w) => ({ wch: w }));
    X.utils.book_append_sheet(wb, ws, safeName(k));
  }
  if (!keys.length) X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([head]), 'Stock');
  X.writeFile(wb, `Stock by location ${whName || ''} ${today()}.xlsx`.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' '));
}

// The one standard format for every warehouse (Ms Ly's file): export "Stock data", blank "QR in" template.
export async function downloadStockData(rows, label) {
  const X = await XLSX();
  const aoa = [['Stock data'], [], STOCK_DATA_HEADER, ...rows];
  const ws = sheetFrom(X, aoa, [24, 18, 17, 26, 16, 8, 9, 9, 9, 9, 9, 9, 9, 9, 12, 16, 14, 18, 12, 14, 18], [14, 18]);
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: STOCK_DATA_HEADER.length - 1 } }];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Stock data');
  X.writeFile(wb, `Stock data ${label || ''} ${today()}.xlsx`.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' '));
}

// The list just received, in the "QR in" layout.
export async function downloadQrIn(rec, whName) {
  const X = await XLSX();
  const ws = sheetFrom(X, [['Stock -in'], [], STOCK_IN_HEADER, ...qrInRows(rec, { whName })], [24, 18, 17, 26, 8, 9, 9, 9, 9, 9, 9, 9, 9, 12, 16, 14, 18, 12, 8], [13]);
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: STOCK_IN_HEADER.length - 1 } }];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'QR in');
  X.writeFile(wb, `QR in ${rec.docNo || rec.id} ${rec.date || ''}.xlsx`.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' '));
}

export async function downloadStockInTemplate() {
  const X = await XLSX();
  const ws = X.utils.aoa_to_sheet([['Stock -in'], [], STOCK_IN_HEADER]);
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: STOCK_IN_HEADER.length - 1 } }];
  ws['!cols'] = [24, 18, 17, 26, 8, 9, 9, 9, 9, 9, 9, 9, 9, 12, 16, 14, 18, 12, 8].map((w) => ({ wch: w }));
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'QR in');
  X.writeFile(wb, 'Stock-in template (QR in).xlsx');
}

export async function downloadPackingList(rec) {
  const X = await XLSX();
  const t = totals(rec);
  const head = [
    ['IDEA L PACK — PACKING LIST'],
    ['Invoice no', rec.docNo, '', 'Document date', fmtDate(rec.date)],
    ['Ship to', [rec.customer, rec.shipTo].filter(Boolean).join(' — '), '', 'Contact', rec.contact || ''],
    ['Salesperson', rec.salesperson || '', '', 'Shipping mark', rec.shippingMark || ''],
    ['Country of origin', rec.origin || '', '', 'Delivery note (PXK)', rec.noteNo || ''],
    [],
    ['Customer PO', 'Customer code', 'Internal code', 'Description', 'Carton no', 'Order QTY', 'Number of UOM', 'Qty/UOM', 'Net weight (1 carton)', 'Gross weight (1 carton)', 'L', 'W', 'H', 'Total N.W', 'Total G.W', 'CBM', 'Print date', 'Pack date'],
  ];
  const body = packingRows(rec).map((r) => [r.po || '', r.ref || '', r.code, r.desc || '', r.cartonNo, r.qty, r.uoms, r.perUom, r.nw, r.gw, r.l || '', r.w || '', r.h || '', r.tnw, r.tgw, r.cbm, r.printDate ? fmtDate(r.printDate) : '', r.packDate ? fmtDate(r.packDate) : '']);
  const foot = [['', '', '', 'TOTAL', '', t.qty, t.cartons, '', '', '', '', '', '', t.nw, t.gw, t.cbm, '', '']];
  const ws = X.utils.aoa_to_sheet([...head, ...body, ...foot]);
  ws['!cols'] = [14, 14, 17, 26, 9, 10, 9, 9, 11, 11, 6, 6, 6, 10, 10, 8, 11, 11].map((w) => ({ wch: w }));
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Packing list');
  X.writeFile(wb, `Packing list ${rec.docNo || rec.id}.xlsx`);
}

// Pick list for the floor: one row per shelf + item, oldest stock first, with an empty "Picked" column.
export async function downloadPickList(rec, plan, whName) {
  const X = await XLSX();
  const head = [
    ['IDEA L PACK — PICK LIST (FIFO: first in, first out)'],
    ['FIFO: the cartons on this list are the oldest in stock (earliest stock-in date). Each item is listed oldest first.'],
    ['Shipment', rec.docNo, '', 'Date', fmtDate(rec.shipDate || rec.date)],
    ['Customer', [rec.customer, rec.shipTo].filter(Boolean).join(' — '), '', 'Pick from', whName || rec.fromWh || ''],
    ['Request file', rec.pickFile || '', '', 'ETD', [...new Set((rec.pick || []).map((p) => p.etd).filter(Boolean))].map(fmtDate).join(', ')],
    [],
    ['#', 'Shelf', 'Internal code', 'Customer ref', 'Description', 'PO', 'Stock-in date (FIFO)', 'Available', 'Cartons', 'Quantity', 'Open carton: take pcs', 'Picked (✓)', 'Note'],
  ];
  const body = plan.rows.map((r, i) => [i + 1, r.loc ? locLabel(r.loc) : 'no location', r.code, r.ref || '', r.desc || '', r.po || '', r.inDate ? fmtDate(r.inDate) : '', r.onHand, r.cartons, r.qty, r.open || '', '', '']);
  const tot = [['', '', '', '', 'TOTAL', '', '', '', plan.rows.reduce((a, r) => a + r.cartons, 0), plan.rows.reduce((a, r) => a + num(r.qty), 0), '', '', '']];
  const shortPart = plan.short.length ? [[], ['NOT ENOUGH STOCK'], ['Internal code', 'Customer ref', 'Description', 'Still to pick', 'Available', 'Short', 'Pending receipt (not available)', 'Stock dispute (not available)'], ...plan.short.map((r) => [r.code, r.ref || '', r.desc || '', r.need, r.onHand, r.missing, r.waiting || '', r.dispute || ''])] : [];
  const ws = X.utils.aoa_to_sheet([...head, ...body, ...tot, ...shortPart]);
  ws['!cols'] = [5, 11, 17, 14, 28, 14, 11, 9, 8, 10, 12, 10, 18].map((w) => ({ wch: w }));
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Pick list');
  X.writeFile(wb, `Pick list ${rec.docNo || rec.id}.xlsx`.replace(/[\\/:*?"<>|]/g, '-'));
}

export async function downloadLabelList(rec) {
  const rows = [['Carton ID', 'Carton', 'Internal code', 'Customer ref', 'Description', 'Qty', 'Unit', 'Doc no', 'WO / PO', 'Date']];
  for (const c of recordCartons(rec)) rows.push([c.id, `${c.n}/${c.of}`, c.code, c.ref || '', c.desc || '', c.qty, c.unit, rec.docNo, c.extraRef || '', rec.date]);
  downloadFile(`Cartons ${rec.docNo || rec.id}.csv`, toCSV(rows), 'text/csv;charset=utf-8');
}

export { LAYOUTS, warehouse };

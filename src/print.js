// Printable outputs: carton labels, the handoff slip (matches "Phiếu Giao Nhận Thành Phẩm")
// and the packing list (matches the Idea L Pack packing list).

import { tr, bi } from './i18n.js';
import { qrSvg, cartonPayload, recordPayload, locationPayload } from './qr.js';
import { recordCartons, packingRows, totals, notation, fmtWO, unitLabel, warehouse, scanGroups, typeName, FSC, pickPlan, currentStock, splitAvailable, locLabel, locParts, supplierStickerRows } from './model.js';
import { fmtDate, fmtNum, fmtDec, num, round } from './util.js';
import { state, conflicts } from './store.js';

export const LABEL_PRESETS = {
  'thermal-100x70': { w: 100, h: 70, en: 'Thermal roll · 100 × 70 mm', vi: 'Cuộn nhiệt · 100 × 70 mm' },
  'thermal-100x55': { w: 100, h: 55, s: 0.72, en: 'Barcode printer roll · 100 × 55 mm (Production)', vi: 'Cuộn máy in mã vạch · 100 × 55 mm (Sản xuất)' },
  'thermal-100x50': { w: 100, h: 50, en: 'Thermal roll · 100 × 50 mm', vi: 'Cuộn nhiệt · 100 × 50 mm' },
  'thermal-100x100': { w: 100, h: 100, en: 'Thermal roll · 100 × 100 mm', vi: 'Cuộn nhiệt · 100 × 100 mm' },
  'thermal-100x150': { w: 100, h: 150, en: 'Thermal roll · 100 × 150 mm (4×6")', vi: 'Cuộn nhiệt · 100 × 150 mm (4×6")' },
  'thermal-100x110': { w: 100, h: 110, en: 'Label roll · 100 × 110 mm (China)', vi: 'Cuộn nhãn · 100 × 110 mm (Trung Quốc)' },
  'thermal-75x50': { w: 75, h: 50, en: 'Thermal roll · 75 × 50 mm', vi: 'Cuộn nhiệt · 75 × 50 mm' },
  'a4-8': { w: 105, h: 74.25, s: 0.88, cols: 2, rows: 4, en: 'A4 sticker sheet · 8 per page (105 × 74 mm · France)', vi: 'Giấy decal A4 · 8 nhãn/trang (105 × 74 mm · Pháp)' },
  'a4-10': { w: 105, h: 57, cols: 2, rows: 5, top: 6, en: 'A4 sticker sheet · 10 per page (105 × 57 mm)', vi: 'Giấy decal A4 · 10 nhãn/trang (105 × 57 mm)' },
  'a4-4': { w: 105, h: 148.5, cols: 2, rows: 2, en: 'A4 sticker sheet · 4 per page (105 × 148 mm)', vi: 'Giấy decal A4 · 4 nhãn/trang (105 × 148 mm)' },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOGO = 'assets/img/logo.png';

function whName(code) {
  const w = warehouse(state.settings, code);
  return w.code;
}

// ── Carton label ────────────────────────────────────────────────────────────
// Two layouts that copy the labels the floor already uses:
//   print → "IDEA - L - PRINT" production carton label (handoff / transfer)
//   pack  → "IDEA - L - PACK" shipping carton label (shipment)
// The QR code is added on the right; everything else follows the paper forms.

const LABEL_REF = { print: { w: 100, h: 100 }, pack: { w: 100, h: 62 } };
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const shipDate = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}-${MON[+m[2] - 1]}-${m[1]}` : ''; };
const dimText = (l, w, h, k, sep) => (num(l) > 0 || num(w) > 0 || num(h) > 0) ? [l, w, h].map((v) => round(num(v) * k, 1)).join(sep) : '';
const kg = (v) => (num(v) > 0 ? String(round(num(v), 2)) : '');

function fscRow(fsc, labels) {
  return `<div class="lb-fsc">${FSC.map((f, i) => `<span><i class="${fsc === f.code ? 'on' : ''}">${fsc === f.code ? '✓' : ''}</i>${labels[i]}</span>`).join('')}</div>`;
}

export function labelHTML(carton, rec, preset, opts = {}) {
  const p = LABEL_PRESETS[preset] || LABEL_PRESETS['thermal-100x70'];
  const pack = rec.type === 'shipment';
  const inbound = rec.type === 'inbound';
  const ref = LABEL_REF[pack ? 'pack' : 'print'];
  // `s` on a preset overrides the scale for wide, short labels (rows shrink to fit, so text can be larger than h/ref.h).
  const s = (!pack && p.s) || Math.min(p.w / ref.w, p.h / ref.h);
  const qr = qrSvg(cartonPayload(carton, opts.qrMode || 'link'), { ecc: 'M' });
  const logo = opts.showLogo !== false ? `<img class="lb-logo" src="${LOGO}" alt="">` : '<span class="lb-logo"></span>';
  const n = String(carton.n).padStart(String(carton.of).length, '0');
  const row = (k, v, cls = '') => `<div class="lb-row ${cls}"><span class="lb-k">${k}</span><span class="lb-v">${esc(v)}</span></div>`;
  // Raw materials are in kg, rolls, sheets…: say the unit (pieces stay a plain number, as on the paper forms).
  const unitTxt = carton.unit && carton.unit !== 'piece' ? ' ' + unitLabel(carton.unit) : '';
  const qtyOne = (carton.isPartial ? String(carton.qty) : (carton.perCarton || String(carton.qty))) + unitTxt;
  const head = `<div class="lb-head">${logo}<b class="lb-title">${pack ? 'IDEA - L - PACK' : inbound ? 'IDEA - L - INBOUND' : 'IDEA - L - PRINT'}</b><div class="lb-ctn"><b>${n}<i>/${carton.of}</i></b></div></div>`;
  let rows, fsc, foot;
  if (pack) {
    rows = [
      row('Reference. No.', carton.ref || carton.code, 'big'),
      row('Quantity(pc)', qtyOne, 'big'),
      row('Gross Weight(kg)', kg(carton.gw)),
      row('Dimension', dimText(carton.l, carton.w, carton.h, 1, '*')),
      row('SHIPPING DATE', shipDate(carton.shipDate), 'big'),
      row('PO No.', carton.po),
    ].join('');
    fsc = fscRow(carton.fsc, ['FSC 100%', 'FSC mix credit', 'FSC recycled', 'Non FSC']);
    foot = `<span>${esc(carton.id)}</span><span>${rec.origin ? 'MADE IN ' + esc(rec.origin) : ''}</span>`;
  } else {
    const wo = fmtWO(carton.wo).replace(/^WO/, '');
    rows = [
      row('REFERENCE (MÃ):', [carton.code, carton.ref].filter(Boolean).join(' / '), 'ref'),
      inbound
        ? `<div class="lb-row two"><span class="lb-k">DATE (NGÀY):</span><span class="lb-v d">${esc(fmtDate(carton.stockInDate || rec.date))}</span><span class="lb-k w">PO:</span><span class="lb-v">${esc(carton.po || rec.extRef)}</span></div>`
        : `<div class="lb-row two"><span class="lb-k">DATE (NGÀY):</span><span class="lb-v d">${esc(fmtDate(rec.date))}</span><span class="lb-k w">W/O:</span><span class="lb-v">${esc(wo)}</span></div>`,
      `<div class="lb-row big"><span class="lb-k">QUANTITY (SỐ LƯỢNG):</span><span class="lb-v">${esc(qtyOne)}${carton.isPartial ? ' <em>LẺ · PARTIAL</em>' : ''}</span></div>`,
      row('GROSS.W (KL TỔNG):', kg(carton.gw)),
      row('NET.W (KL TỊNH):', kg(carton.nw)),
      // No pallet number on the sticker (Ms Ly, 30 Nov 2026: not needed); it stays in the record. Shelf only if known.
      inbound && carton.location
        ? `<div class="lb-row two"><span class="lb-k">DIM (cm):</span><span class="lb-v d">${esc(dimText(carton.l, carton.w, carton.h, 1, ' × '))}</span><span class="lb-k w">LOC:</span><span class="lb-v">${esc(carton.location)}</span></div>`
        : inbound ? row('DIM (cm):', dimText(carton.l, carton.w, carton.h, 1, ' × '))
        : row('DIMENSION (KTT):', dimText(carton.l, carton.w, carton.h, 10, ' × ')),
      // TOTAL / ODD QUANTITY are on the slip, not the sticker (Ms Ly, Nov 2026): each sticker shows only its own carton.
    ].join('');
    fsc = fscRow(carton.fsc, ['100% FSC', 'FSC Mix Credit', 'FSC Recycled', 'Non FSC']);
    foot = `<span>${esc(carton.id)}</span><span>${esc(rec.docNo || '')} · ${esc(rec.opening ? 'OPENING STOCK' : typeShortPrint(rec.type, rec))}</span>`;
  }
  return `<div class="label ${pack ? 'pack' : 'print'}" style="--lw:${p.w}mm;--lh:${p.h}mm;--s:${s}">
    ${head}
    ${fsc}
    <div class="lb-body"><div class="lb-rows">${rows}</div>
      <div class="lb-side"><div class="lb-qr">${qr}</div>${pack ? '<div class="lb-qc">QC</div>' : ''}</div></div>
    <div class="lb-foot">${foot}</div>
  </div>`;
}

// Label footer: where the carton went when it was labelled (warehouse code, so the floor sees it at a glance).
const typeShortPrint = (t, rec = {}) => ({ handoff: `PRO → ${rec.toWh || 'WH'}`, inbound: `SUPPLIER → ${rec.toWh || 'WH'}`, transfer: rec.fromWh && rec.toWh ? `${rec.fromWh} → ${rec.toWh}` : 'TRANSFER', shipment: 'SHIPMENT' }[t] || '');

export function labelsPage(cartons, rec, preset, opts) {
  const p = LABEL_PRESETS[preset] || LABEL_PRESETS['thermal-100x70'];
  const labels = cartons.map((c) => labelHTML(c, rec, preset, opts));
  if (p.cols) {
    const per = p.cols * p.rows;
    const pages = [];
    for (let i = 0; i < labels.length; i += per) {
      pages.push(`<div class="sheet" style="--cols:${p.cols};--rows:${p.rows};--lw:${p.w}mm;--lh:${p.h}mm;padding-top:${p.top || 0}mm">${labels.slice(i, i + per).join('')}</div>`);
    }
    return { html: pages.join(''), pageCss: '@page { size: A4 portrait; margin: 0; }' };
  }
  return { html: labels.map((l) => `<div class="label-page">${l}</div>`).join(''), pageCss: `@page { size: ${p.w}mm ${p.h}mm; margin: 0; }` };
}

// Stickers whose quantity changed (raw materials to / from Production): each unit keeps its QR and the
// layout of its own record; one print job for all of them. items = [{ carton, rec }].
export function printChangedLabels(items, device) {
  if (!items.length) return;
  const preset = device.labelPreset;
  const p = LABEL_PRESETS[preset] || LABEL_PRESETS['thermal-100x70'];
  const opts = { qrMode: device.qrMode, showLogo: device.showLogo };
  const labels = items.map(({ carton, rec }) => labelHTML(carton, rec, preset, opts));
  if (p.cols) {
    const per = p.cols * p.rows; const pages = [];
    for (let i = 0; i < labels.length; i += per) pages.push(`<div class="sheet" style="--cols:${p.cols};--rows:${p.rows};--lw:${p.w}mm;--lh:${p.h}mm;padding-top:${p.top || 0}mm">${labels.slice(i, i + per).join('')}</div>`);
    return printDoc(pages.join(''), '@page { size: A4 portrait; margin: 0; }');
  }
  return printDoc(labels.map((l) => `<div class="label-page">${l}</div>`).join(''), `@page { size: ${p.w}mm ${p.h}mm; margin: 0; }`);
}

// ── Handoff slip / transfer note ────────────────────────────────────────────

export function slipHTML(rec) {
  const isHandoff = rec.type === 'handoff';
  const isIn = rec.type === 'inbound';
  const from = isIn ? { code: rec.supplier || '—', vi: 'Nhà cung cấp · Supplier' } : warehouse(state.settings, rec.fromWh);
  const to = warehouse(state.settings, rec.toWh);
  const t = totals(rec);
  const title = isHandoff
    ? ['PHIẾU GIAO NHẬN THÀNH PHẨM', 'TRANSFER, RECEIVE FINISH GOODS']
    : isIn ? ['PHIẾU NHẬP HÀNG NHÀ CUNG CẤP', 'SUPPLIER GOODS RECEIPT']
    : ['PHIẾU CHUYỂN KHO', 'WAREHOUSE TRANSFER NOTE'];
  const lines = (rec.lines || []).map((l, i) => `<tr>
      <td class="c">${i + 1}</td>
      <td class="mono">${esc(l.code)}<small>${esc(l.ref)}</small></td>
      <td>${esc(l.desc)}</td>
      ${isHandoff ? `<td class="r">${l.reqQty ? fmtNum(num(l.reqQty)) : ''}</td>` : ''}
      <td class="r b">${fmtNum(num(l.qty), num(l.qty) % 1 ? 2 : 0)}</td>
      <td class="c">${esc(unitLabel(l.unit))}</td>
      <td class="c">${esc(notation(l.qty, l.ppc))}</td>
      ${isHandoff ? `<td class="c">${esc(fmtWO(l.wo))}</td>` : ''}
    </tr>`);
  const scanned = scanGroups(rec).map((g, i) => `<tr>
      <td class="c">${lines.length + i + 1}</td>
      <td class="mono">${esc(g.code)}<small>${esc(g.ref)}</small></td>
      <td>${esc(g.desc)}</td>
      <td class="r b">${fmtNum(g.qty)}</td>
      <td class="c">${esc(unitLabel(g.unit))}</td>
      <td class="c">${g.cartons}T(${fmtNum(g.qtyPer)}) <small>đã quét · scanned</small></td>
    </tr>`);
  const minRows = Math.max(0, 8 - lines.length - scanned.length);
  const blank = Array.from({ length: minRows }, () => `<tr class="blank"><td></td><td></td><td></td>${isHandoff ? '<td></td>' : ''}<td></td><td></td><td></td>${isHandoff ? '<td></td>' : ''}</tr>`);
  const extra = isHandoff
    ? (rec.noteNo ? `<div><span>Số PNK / Receipt note</span><b>${esc(rec.noteNo)}</b></div>` : '')
    : isIn ? `<div><span>PO</span><b>${esc(rec.extRef || '—')}</b></div><div><span>Xuất xứ / Origin</span><b>${esc(rec.origin || '—')}</b></div><div><span>Số PNK / Receipt note</span><b>${esc(rec.noteNo || '—')}</b></div>`
    : `<div><span>PO / POVN</span><b>${esc(rec.extRef || '—')}</b></div><div><span>Số PXK / Delivery note</span><b>${esc(rec.outNoteNo || '—')}</b></div><div><span>Số PNK / Receipt note</span><b>${esc(rec.noteNo || '—')}</b></div>`;
  return `<div class="doc slip">
    <header class="doc-head">
      <img src="${LOGO}" alt="Idea L Pack" class="doc-logo">
      <div class="doc-title"><h1>${title[0]}</h1><h2>${title[1]}</h2>
        <div class="doc-route"><span>${bi('From', 'Từ')}: <b>${esc(from.code)}</b> · ${esc(from.vi)}</span><span>→</span><span>${bi('To', 'Đến')}: <b>${esc(to.code)}</b> · ${esc(to.vi)}</span></div>
      </div>
      <div class="doc-no"><span>Số / No.</span><b>${esc(rec.docNo)}</b><span>${bi('Date', 'Ngày')}: ${fmtDate(rec.date)}</span><div class="doc-qr">${qrSvg(recordPayload(rec))}</div></div>
    </header>
    ${rec.status === 'void' ? `<div class="void-stamp">ĐÃ HỦY · VOID — ${esc(rec.voidReason || '')}</div>` : ''}
    ${extra ? `<div class="doc-meta">${extra}</div>` : ''}
    <table class="doc-table">
      <thead><tr>
        <th class="c">STT<small>No.</small></th><th>Mã hàng<small>Item code</small></th><th>Tên hàng<small>Item name</small></th>
        ${isHandoff ? '<th class="r">SL Y/C<small>Requested</small></th>' : ''}
        <th class="r">Số lượng<small>Quantity</small></th><th class="c">ĐVT<small>Unit</small></th><th class="c">Số thùng<small>Cartons</small></th>
        ${isHandoff ? '<th class="c">Lệnh SX<small>Work order</small></th>' : ''}
      </tr></thead>
      <tbody>${lines.join('')}${scanned.join('')}${blank.join('')}</tbody>
      <tfoot><tr><td colspan="${isHandoff ? 4 : 3}" class="r">Tổng cộng / Total</td><td class="r b">${fmtNum(t.qty, t.qty % 1 ? 2 : 0)}</td><td class="c">${t.unit ? esc(unitLabel(t.unit)) : ''}</td><td class="c">${t.cartons} thùng · ctns</td>${isHandoff ? '<td></td>' : ''}</tr></tfoot>
    </table>
    ${rec.note ? `<p class="doc-note"><b>${bi('Note', 'Ghi chú')}:</b> ${esc(rec.note)}</p>` : ''}
    <div class="signs">
      <div><span>Người xuất / Delivered by</span><b>${esc(rec.deliveredBy || '')}</b></div>
      <div><span>Người nhận / Received by</span><b>${esc(rec.receivedBy || '')}</b></div>
      <div><span>Thủ kho / Storekeeper</span><b></b></div>
    </div>
    <footer class="doc-foot"><span>IDEA L PACK · ${esc(typeName(rec.type))}</span><span>${tr('Printed', 'In lúc')} ${new Date().toLocaleString('en-GB')}</span></footer>
  </div>`;
}

// ── Packing list ────────────────────────────────────────────────────────────

export function packingListHTML(rec) {
  const rows = packingRows(rec);
  const t = totals(rec);
  const cell = (v, dp, cls = 'r', fixed = false) => `<td class="${cls}">${v === '' || v === undefined ? '' : (dp === undefined ? esc(v) : fixed ? fmtNum(v, dp) : fmtDec(v, dp))}</td>`;
  const body = rows.map((r) => `<tr>
    <td>${esc(r.po)}</td><td>${esc(r.ref)}</td><td class="mono">${esc(r.code)}</td><td>${esc(r.desc)}</td>
    <td class="c">${esc(r.cartonNo)}</td>${cell(r.qty === '' ? '' : fmtNum(r.qty))}${cell(r.uoms)}${cell(r.perUom === '' ? '' : fmtNum(r.perUom))}
    ${cell(r.nw, 2, 'r', true)}${cell(r.gw, 2, 'r', true)}${cell(r.l, 1, 'c')}${cell(r.w, 1, 'c')}${cell(r.h, 1, 'c')}${cell(r.tnw, 2, 'r', true)}${cell(r.tgw, 2, 'r', true)}${cell(r.cbm, 3, 'r', true)}
    <td class="c">${fmtDate(r.printDate)}</td><td class="c">${fmtDate(r.packDate)}</td>
  </tr>`).join('');
  const meta = (k, v) => `<div><span>${k}</span><b>${esc(v || '—')}</b></div>`;
  return `<div class="doc packing">
    <header class="doc-head">
      <img src="${LOGO}" alt="Idea L Pack" class="doc-logo">
      <div class="doc-title"><h1>PACKING LIST</h1><h2>PHIẾU ĐÓNG GÓI</h2></div>
      <div class="doc-no"><span>Invoice no</span><b>${esc(rec.docNo)}</b><span>Document date: ${fmtDate(rec.date)}</span><div class="doc-qr">${qrSvg(recordPayload(rec))}</div></div>
    </header>
    ${rec.status === 'void' ? `<div class="void-stamp">VOID — ${esc(rec.voidReason || '')}</div>` : ''}
    <div class="doc-meta">
      ${meta('Ship to', [rec.customer, rec.shipTo].filter(Boolean).join(' — '))}
      ${meta('Contact', rec.contact)}
      ${meta('Salesperson', rec.salesperson)}
      ${meta('Shipping mark', rec.shippingMark)}
      ${meta('Country of origin', rec.origin)}
      ${rec.noteNo ? meta('Delivery note (PXK)', rec.noteNo) : ''}
    </div>
    <table class="doc-table pl">
      <thead><tr>
        <th>Customer PO</th><th>Customer code</th><th>Internal code</th><th>Description</th><th class="c">Carton no</th>
        <th class="r">Order QTY</th><th class="r">Number of UOM</th><th class="r">Qty/UOM</th>
        <th class="r">Net weight<small>1 carton</small></th><th class="r">Gross weight<small>1 carton</small></th>
        <th class="c">L</th><th class="c">W</th><th class="c">H</th>
        <th class="r">Total N.W</th><th class="r">Total G.W</th><th class="r">CBM</th><th class="c">Print date</th><th class="c">Pack date</th>
      </tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr>
        <td colspan="5" class="r">TOTAL</td><td class="r">${fmtNum(t.qty)}</td><td class="r">${t.cartons}</td><td></td><td></td><td></td><td></td><td></td><td></td>
        <td class="r">${fmtNum(t.nw, 2)}</td><td class="r">${fmtNum(t.gw, 2)}</td><td class="r">${fmtNum(t.cbm, 3)}</td><td></td><td></td>
      </tr></tfoot>
    </table>
    <div class="pl-sum">
      <div><span>Total quantity</span><b>${fmtNum(t.qty)} pcs</b></div>
      <div><span>Total cartons</span><b>${t.cartons}</b></div>
      <div><span>Total N.W</span><b>${fmtNum(t.nw, 2)} kg</b></div>
      <div><span>Total G.W</span><b>${fmtNum(t.gw, 2)} kg</b></div>
      <div><span>Total CBM</span><b>${fmtNum(t.cbm, 3)}</b></div>
    </div>
    ${rec.note ? `<p class="doc-note"><b>Note:</b> ${esc(rec.note)}</p>` : ''}
    <footer class="doc-foot"><span>IDEA L PACK · Packing list ${esc(rec.docNo)}</span><span>Printed ${new Date().toLocaleString('en-GB')}</span></footer>
  </div>`;
}

// ── Pick list (for the pickers on the floor) ────────────────────────────────
// One row per shelf + item, each item oldest stock-in date first (FIFO); a tick box per row and a short list.

export function pickListData(rec) {
  // Stock without this record, the same as the phone screen (review N4).
  // Only cartons that may move (confirmed on their receipt, no stock dispute); the others are named on short items.
  const { ok, held, disputed } = splitAvailable(currentStock([...state.records.values()].filter((r) => r.id !== rec.id)), state.records.values(), { problems: conflicts(), exceptId: rec.id });
  return pickPlan(rec, ok, held, disputed);
}

export function pickListHTML(rec) {
  const { rows, short, done } = pickListData(rec);
  const from = warehouse(state.settings, rec.fromWh);
  const totC = rows.reduce((a, r) => a + r.cartons, 0), totQ = round(rows.reduce((a, r) => a + num(r.qty), 0), 3);
  const body = rows.map((r, i) => `<tr>
      <td class="c">${i + 1}</td>
      <td class="b loc">${r.loc ? esc(locLabel(r.loc)) : '<i>No location · Chưa có vị trí</i>'}</td>
      <td class="mono">${esc(r.code)}<small>${esc(r.ref)}</small></td>
      <td>${esc(r.desc)}${r.po ? `<small>PO ${esc(r.po)}</small>` : ''}</td>
      <td class="c">${fmtDate(r.inDate)}</td>
      <td class="r">${fmtNum(r.onHand)}</td>
      <td class="c b">${r.cartons}</td>
      <td class="r b">${fmtNum(r.qty)}${r.open ? `<small>open 1 carton: take ${fmtNum(r.open)} pcs<br>mở 1 thùng: lấy ${fmtNum(r.open)}</small>` : ''}</td>
      <td class="tick"></td>
    </tr>`).join('');
  const shortRows = short.map((r) => `<tr><td class="mono">${esc(r.code)}<small>${esc(r.ref)}</small></td><td>${esc(r.desc)}</td><td class="r">${fmtNum(r.need)}</td><td class="r">${fmtNum(r.onHand)}${r.waiting ? `<small>+ ${fmtNum(r.waiting)} pending receipt · chờ xác nhận nhận</small>` : ''}${r.dispute ? `<small>+ ${fmtNum(r.dispute)} Stock dispute · Lỗi tồn kho</small>` : ''}</td><td class="r b">${fmtNum(r.missing)}</td></tr>`).join('');
  const meta = (k, v) => `<div><span>${k}</span><b>${esc(v || '—')}</b></div>`;
  return `<div class="doc picklist">
    <header class="doc-head">
      <img src="${LOGO}" alt="Idea L Pack" class="doc-logo">
      <div class="doc-title"><h1>PICK LIST · FIFO</h1><h2>DANH SÁCH LẤY HÀNG · NHẬP TRƯỚC XUẤT TRƯỚC</h2></div>
      <div class="doc-no"><span>Shipment · Số phiếu</span><b>${esc(rec.docNo)}</b><span>${fmtDate(rec.shipDate || rec.date)}</span><div class="doc-qr">${qrSvg(recordPayload(rec))}</div></div>
    </header>
    <div class="doc-meta">
      ${meta('Customer · Khách hàng', [rec.customer, rec.shipTo].filter(Boolean).join(' — '))}
      ${meta('Pick from · Lấy tại kho', from.name)}
      ${meta('Request file · File yêu cầu', rec.pickFile)}
      ${(() => { const e = [...new Set((rec.pick || []).map((p) => p.etd).filter(Boolean))]; return e.length ? meta('ETD', e.map(fmtDate).join(', ')) : ''; })()}
      ${meta('To pick · Cần lấy', `${totC} cartons · thùng · ${fmtNum(totQ)} pcs`)}
      ${done.length ? meta('Already scanned · Đã quét đủ', done.join(', ')) : ''}
    </div>
    <div class="pick-how"><b class="fifo">FIFO</b><div><b>First in, first out:</b> the cartons on this list are the oldest in stock (earliest stock-in date). Each item is listed oldest first. Take these cartons, tick the box, then scan every carton on the shipment.<br>
      <b>Nhập trước, xuất trước:</b> các thùng trong danh sách là hàng tồn lâu nhất (ngày nhập sớm nhất). Mỗi mã hàng được xếp từ hàng cũ nhất. Lấy đúng các thùng này, đánh dấu ô, sau đó quét tất cả thùng vào phiếu xuất.</div></div>
    <table class="doc-table">
      <thead><tr>
        <th class="c">#</th><th>Shelf<small>Vị trí kệ</small></th><th>Item code<small>Mã hàng · customer ref</small></th><th>Description<small>Tên hàng</small></th>
        <th class="c">Stock-in date<small>Ngày nhập (FIFO)</small></th><th class="r">In stock<small>Tồn kho</small></th><th class="c">Cartons<small>Số thùng</small></th><th class="r">Quantity<small>Số lượng</small></th><th class="c">✓</th>
      </tr></thead>
      <tbody>${body || '<tr><td colspan="9" class="c">Nothing left to pick · Không còn hàng cần lấy</td></tr>'}</tbody>
      <tfoot><tr><td colspan="6" class="r">Total · Tổng</td><td class="c">${totC}</td><td class="r">${fmtNum(totQ)}</td><td></td></tr></tfoot>
    </table>
    ${short.length ? `<h3 class="pick-short">Not enough stock · Không đủ tồn kho</h3>
    <table class="doc-table"><thead><tr><th>Item code<small>Mã hàng</small></th><th>Description<small>Tên hàng</small></th><th class="r">Still to pick<small>Cần lấy</small></th><th class="r">Available<small>Sẵn có</small></th><th class="r">Short<small>Thiếu</small></th></tr></thead><tbody>${shortRows}</tbody></table>` : ''}
    <div class="signs">
      <div><span>Picked by · Người lấy hàng</span><b></b></div>
      <div><span>Checked by · Người kiểm tra</span><b></b></div>
      <div><span>Date · Ngày</span><b></b></div>
    </div>
    <footer class="doc-foot"><span>IDEA L PACK · Pick list ${esc(rec.docNo)}</span><span>Printed ${new Date().toLocaleString('en-GB')}</span></footer>
  </div>`;
}

export const printPickList = (rec) => printDoc(pickListHTML(rec), '@page { size: A4 portrait; margin: 10mm; }');

// ── Print trigger ───────────────────────────────────────────────────────────

// `title` (optional) names the file when the person picks "Save as PDF" in the print dialog.
export async function printDoc(html, pageCss, title) {
  const root = document.getElementById('print-root');
  const style = document.getElementById('page-style');
  root.innerHTML = html;
  style.textContent = pageCss;
  await Promise.all([...root.querySelectorAll('img')].map((img) => img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; })));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const oldTitle = document.title;
  if (title) document.title = title;
  const cleanup = () => { root.innerHTML = ''; style.textContent = ''; document.title = oldTitle; window.removeEventListener('afterprint', cleanup); };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

export function printLabels(rec, cartons, device) {
  const { html, pageCss } = labelsPage(cartons, rec, device.labelPreset, { qrMode: device.qrMode, showLogo: device.showLogo });
  return printDoc(html, pageCss);
}

// Shelf labels: big location text + QR ("ILP-LOC:A.1.2"), same label size as the carton stickers.
export function printLocationLabels(locs, device) {
  const p = LABEL_PRESETS[device.labelPreset] || LABEL_PRESETS['thermal-100x70'];
  const one = (loc) => `<div class="label loclabel" style="--lw:${p.w}mm;--lh:${p.h}mm">
    <div class="loc-text"><small>LOCATION · VỊ TRÍ</small><b>${esc(loc)}</b>${locParts(loc) ? `<small class="loc-parts">${esc(locParts(loc).text)}</small>` : ''}</div>
    <div class="loc-qr">${qrSvg(locationPayload(loc), { ecc: 'M' })}</div></div>`;
  const labels = locs.map(one);
  if (p.cols) {
    const per = p.cols * p.rows; const pages = [];
    for (let i = 0; i < labels.length; i += per) pages.push(`<div class="sheet" style="--cols:${p.cols};--rows:${p.rows};--lw:${p.w}mm;--lh:${p.h}mm;padding-top:${p.top || 0}mm">${labels.slice(i, i + per).join('')}</div>`);
    return printDoc(pages.join(''), '@page { size: A4 portrait; margin: 0; }');
  }
  return printDoc(labels.map((l) => `<div class="label-page">${l}</div>`).join(''), `@page { size: ${p.w}mm ${p.h}mm; margin: 0; }`);
}

// ── Supplier sticker pack (4 Dec 2026) ──────────────────────────────────────
// Purchasing emails this PDF to the supplier with the PO. Page 1 = what to do + which carton numbers
// belong to which item; then A4 sticker sheets, 8 per page (105 × 74 mm), printable on any office
// printer, whatever label size this device normally uses. The supplier sticks one per carton.
const ICONS = {
  print: '<svg viewBox="0 0 64 64"><rect x="14" y="6" width="36" height="50" rx="2" fill="#fff" stroke="#000" stroke-width="2.5"/>' + [0, 1, 2, 3].map((r) => [0, 1].map((c) => `<rect x="${18 + c * 15}" y="${10 + r * 11.2}" width="13" height="9.4" fill="#cfe0c6" stroke="#000" stroke-width="1.2"/>`).join('')).join('') + '<text x="32" y="63" font-size="8" font-weight="700" text-anchor="middle">100%</text></svg>',
  stick: '<svg viewBox="0 0 64 64"><path d="M8 22 L30 12 L56 20 L34 31 Z" fill="#e8dccb" stroke="#000" stroke-width="2"/><path d="M8 22 L34 31 L34 58 L8 48 Z" fill="#d5c3a8" stroke="#000" stroke-width="2"/><path d="M34 31 L56 20 L56 47 L34 58 Z" fill="#c4b08f" stroke="#000" stroke-width="2"/><path d="M13 31 L28 36.5 L28 47 L13 41.5 Z" fill="#fff" stroke="#000" stroke-width="1.5"/><rect x="21" y="38" width="5" height="5" fill="#000" transform="skewY(20)" transform-origin="21 38"/></svg>',
  one: '<svg viewBox="0 0 64 64"><rect x="6" y="18" width="22" height="16" fill="#fff" stroke="#000" stroke-width="2"/><rect x="36" y="14" width="24" height="24" fill="#d5c3a8" stroke="#000" stroke-width="2"/><path d="M29 26 H35" stroke="#000" stroke-width="2.5"/><text x="32" y="54" font-size="11" font-weight="800" text-anchor="middle">1 = 1</text></svg>',
  tell: '<svg viewBox="0 0 64 64"><rect x="8" y="16" width="48" height="32" rx="2" fill="#fff" stroke="#000" stroke-width="2.5"/><path d="M8 18 L32 36 L56 18" fill="none" stroke="#000" stroke-width="2.5"/><circle cx="52" cy="16" r="9" fill="#b3261e"/><text x="52" y="20.5" font-size="13" font-weight="800" fill="#fff" text-anchor="middle">!</text></svg>',
};

export function supplierPackHTML(rec, cartons, opts = {}) {
  const preset = 'a4-8';
  const { html: sheets } = labelsPage(cartons, rec, preset, opts);
  const rows = supplierStickerRows(rec);
  const to = warehouse(state.settings, rec.toWh);
  const pos = [...new Set(rows.map((r) => r.po).filter(Boolean))].join(', ');
  const pages = Math.ceil(cartons.length / 8);
  const steps = [
    ['print', 'Print at 100%', 'A4 sticker sheet, 8 per page (105 × 74 mm). Plain paper + clear tape also works. Do not choose “fit to page”.'],
    ['stick', 'One on each carton', 'On the side of the carton, flat, not over a fold or the tape. Item code and quantity must match what is inside.'],
    ['one', 'Never copy a sticker', 'Every QR is unique. Do not photocopy a sticker or use it twice. Carton numbers run 1 to ' + cartons.length + '.'],
    ['tell', 'Changes? Tell us first', 'If the number of cartons or the quantity per carton changes, tell our Purchasing team before shipping. We send new stickers.'],
  ];
  const body = rows.map((r) => `<tr><td class="c b">${esc(r.cartonNos)}</td><td>${esc(r.po)}</td><td class="mono">${esc(r.code)}<small>${esc(r.ref)}</small></td><td>${esc(r.desc)}</td>
    <td class="r">${fmtNum(r.perCarton || r.odd)}${r.odd && r.perCarton ? `<small>last carton ${fmtNum(r.odd)}</small>` : ''}</td><td class="r b">${r.cartons}</td><td class="r">${fmtNum(r.qty)}</td></tr>`).join('');
  const cover = `<div class="doc sp-cover">
    <header class="doc-head">
      <img src="${LOGO}" alt="Idea L Pack" class="doc-logo">
      <div class="doc-title"><h1>CARTON STICKERS</h1><h2>PLEASE STICK ONE ON EACH CARTON BEFORE SHIPPING</h2></div>
      <div class="doc-no"><span>PO</span><b>${esc(pos || rec.docNo)}</b><span>${fmtDate(rec.date)}</span></div>
    </header>
    <div class="doc-meta">
      <div><span>Supplier</span><b>${esc(rec.supplier || '—')}</b></div>
      <div><span>Deliver to</span><b>${esc(to.name || rec.toWh)}</b></div>
      <div><span>Stickers</span><b>${cartons.length} stickers · ${pages} A4 page${pages === 1 ? '' : 's'}</b></div>
    </div>
    <div class="sp-steps">${steps.map(([icon, h, p], i) => `<div class="sp-step">${ICONS[icon]}<b>${i + 1}. ${h}</b><p>${p}</p></div>`).join('')}</div>
    <h3 class="sp-h">Which cartons are which</h3>
    <table class="doc-table">
      <thead><tr><th class="c">Carton no.</th><th>PO</th><th>Item code<small>Customer ref</small></th><th>Description</th><th class="r">Qty per carton</th><th class="r">Cartons</th><th class="r">Total qty</th></tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr><td colspan="5" class="r">Total</td><td class="r b">${cartons.length}</td><td class="r">${fmtNum(rows.reduce((s, r) => s + r.qty, 0))}</td></tr></tfoot>
    </table>
    <p class="doc-note">On arrival our warehouse scans every sticker: this confirms the delivery carton by carton. Thank you for your help.</p>
    <footer class="doc-foot"><span>IDEA L PACK · Carton stickers · ${esc(rec.docNo)}</span><span>Printed ${new Date().toLocaleString('en-GB')}</span></footer>
  </div>`;
  return cover + sheets;
}

export function printSupplierPack(rec, cartons, device) {
  const pos = [...new Set(supplierStickerRows(rec).map((r) => r.po).filter(Boolean))].join(' ');
  const name = ['Carton stickers', pos || rec.docNo, rec.supplier].filter(Boolean).join(' - ').replace(/[\\/:*?"<>|]+/g, ' ');
  return printDoc(supplierPackHTML(rec, cartons, { qrMode: device.qrMode, showLogo: device.showLogo }), '@page { size: A4 portrait; margin: 0; }', name);
}

export const printSlip = (rec) => printDoc(slipHTML(rec), '@page { size: A4 portrait; margin: 10mm; }');
export const printPackingList = (rec) => printDoc(packingListHTML(rec), '@page { size: A4 landscape; margin: 8mm; }');
export { recordCartons };

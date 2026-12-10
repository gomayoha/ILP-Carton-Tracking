// One form for all documents: production handoff, supplier receipt, warehouse transfer, shipment.

import { html, useState, useEffect, useRef } from '../../vendor/preact-htm.js';
import { tr } from '../i18n.js';
import { useStore, getRecord, newRecord, saveRecord, saveChecks, docNoTaken, nextDocNo, findCarton, cartonLocation, toast, state, PRACTICE, newOpKey, opResult, savedMatches, unsavedText, disputed as disputedCarton, conflicts } from '../store.js';
import { Icon, Btn, Field, Input, NumInput, Select, ItemPicker, WhSelect, PageHead, Modal, Chip } from '../components.js';
import { UNITS, FSC, perCartonNotation, handNotation, split, notation, totals, validate, typeName, scanGroups, repackBalance, unitLabel, recordCartons, pickFromLines, pickProgress, pickSuggest, currentStock, locLabel, closestCode, shelfCount, qtyText, openingSort, openingChecks, shelvesAlreadyStocked, OPENING_SUPPLIER, scanDecision, returnRoom, historyProblems, pickPlan, receiptHold, holdText, splitAvailable } from '../model.js';
import { num, round, fmtNum, fmtDec, newId, today, clean, go, normLoc } from '../util.js';
import { parseScan } from '../qr.js';
import { Scanner, feedback } from './scanner.js';
import { printLabels, printPickList, pickListData } from '../print.js';
import { parsePackingListFile, downloadStockInTemplate, downloadPickList, warehouse } from '../excel.js';

// Practice mode keeps its own drafts, so a practice draft never shows up in the real app.
const draftKey = (type) => `ilp.draft.${PRACTICE ? 'practice.' : ''}new.${type}`;
// Unsaved changes to a saved record (review N18): kept per record with the copy the form was opened on, so
// they survive closing the page (e.g. Save refused for no connection) and are merged the same way on save.
const editKey = (id) => `ilp.draft.${PRACTICE ? 'practice.' : ''}edit.${id}`;
export function editDraft(id) {
  try { const d = JSON.parse(localStorage.getItem(editKey(id)) || 'null'); return d && d.rec && d.base && d.rec.id === id ? d : null; } catch { return null; }
}
export function dropEditDraft(id) { try { localStorage.removeItem(editKey(id)); } catch {} }
const unitOpts = () => UNITS.map((u) => ({ value: u.code, label: tr(u.en, u.vi) }));

function blankLine(ln) {
  return { ln, code: '', ref: '', desc: '', unit: 'piece', qty: '', ppc: '', reqQty: '', wo: '', po: '', nw: '', gw: '', pnw: '', pgw: '', l: '', w: '', h: '', printDate: '', packDate: '', fsc: '', bundle: '' };
}

function fromItem(line, it, type) {
  const out = { ...line, code: it.code, ref: it.ref || '', desc: it.desc || '', unit: it.uom || line.unit || 'piece' };
  if (num(it.ppc) > 0) out.ppc = num(it.ppc);
  for (const k of ['nw', 'gw', 'l', 'w', 'h']) if (num(it[k]) > 0) out[k] = num(it[k]);
  return out;
}

// ── One item line ───────────────────────────────────────────────────────────

function LineCard({ line, idx, type, onChange, onRemove, onDuplicate, showMore }) {
  const set = (patch) => onChange({ ...line, ...patch });
  const sp = split(line.qty, line.ppc);
  const tare = num(line.gw) - num(line.nw);
  const estPnw = sp.partial > 0 && num(line.nw) > 0 && num(line.ppc) > 0 ? round(num(line.nw) * sp.partial / num(line.ppc), 2) : '';
  const estPgw = estPnw !== '' ? round(estPnw + (tare > 0 ? tare : 0), 2) : '';
  const [more, setMore] = useState(showMore);
  const isShip = type === 'shipment';
  const isIn = type === 'inbound';

  return html`<div class="line-card">
    <div class="line-head">
      <span class="line-no">${idx + 1}</span>
      <div class="line-item">
        <${ItemPicker} value=${line.code} autofocus=${!line.code}
          onPick=${(it) => onChange(fromItem(line, it, type))}
          onInput=${(v) => set({ code: v.trim().toUpperCase() })} />
      </div>
      <div class="line-tools">
        <button class="icon-btn" title=${tr('Duplicate line', 'Nhân bản dòng')} aria-label=${tr('Duplicate line', 'Nhân bản dòng')} onClick=${onDuplicate}><${Icon} name="copy" /></button>
        <button class="icon-btn" title=${tr('Remove line', 'Xóa dòng')} aria-label=${tr('Remove line', 'Xóa dòng')} onClick=${onRemove}><${Icon} name="trash" /></button>
      </div>
    </div>
    <div class="line-grid">
      <${Field} label=${tr('Customer ref', 'Mã khách hàng')}><${Input} value=${line.ref} onInput=${(v) => set({ ref: v })} /></${Field}>
      <${Field} label=${tr('Description', 'Tên hàng')} cls="span2"><${Input} value=${line.desc} onInput=${(v) => set({ desc: v })} /></${Field}>
      ${(isShip || isIn) && html`<${Field} label="Customer PO"><${Input} value=${line.po} onInput=${(v) => set({ po: v })} /></${Field}>`}
      ${type === 'handoff' && html`<${Field} label=${tr('Requested qty', 'SL yêu cầu')}><${NumInput} value=${line.reqQty} onInput=${(v) => set({ reqQty: v })} /></${Field}>`}
      <${Field} label=${type === 'handoff' ? tr('Actual qty', 'SL thực nhận') : isShip ? tr('Pieces repacked', 'SL đóng lại') : tr('Quantity', 'Số lượng')} required>
        <${NumInput} value=${line.qty} onInput=${(v) => set({ qty: v, ...(line.oneLabel ? { ppc: v } : {}) })} />
      </${Field}>
      <${Field} label=${tr('Pcs per carton', 'SL / thùng')} hint=${line.oneLabel ? tr('1 sticker for the whole line', '1 nhãn cho cả dòng') : !num(line.ppc) ? tr('Needed: one sticker per carton', 'Bắt buộc: mỗi thùng một nhãn') : ''}>
        <${NumInput} value=${line.ppc} onInput=${(v) => set({ ppc: v })} readOnly=${!!line.oneLabel} />
        ${!isShip && html`<label class="check small"><input type="checkbox" checked=${!!line.oneLabel} onChange=${(e) => set(e.target.checked ? { oneLabel: true, ppc: line.qty } : { oneLabel: false, ppc: '' })} /> ${tr('1 sticker for the whole line (raw materials)', '1 nhãn cho cả dòng (nguyên vật liệu)')}</label>`}
      </${Field}>
      <${Field} label=${tr('Unit', 'Đơn vị')}><${Select} value=${line.unit || 'piece'} onChange=${(v) => set({ unit: v })} options=${unitOpts()} /></${Field}>
      ${type === 'handoff' && html`<${Field} label=${tr('Work order', 'Lệnh sản xuất')}><${Input} value=${line.wo} onInput=${(v) => set({ wo: v })} placeholder="WO10131" /></${Field}>`}
      <${Field} label=${tr('N.W / carton (kg)', 'TL tịnh / thùng (kg)')}><${NumInput} value=${line.nw} onInput=${(v) => set({ nw: v })} /></${Field}>
      <${Field} label=${tr('G.W / carton (kg)', 'TL cả bì / thùng (kg)')}><${NumInput} value=${line.gw} onInput=${(v) => set({ gw: v })} /></${Field}>
      <${Field} label=${tr('Carton L × W × H (cm)', 'Thùng D × R × C (cm)')} cls="span2">
        <div class="dims"><${NumInput} value=${line.l} onInput=${(v) => set({ l: v })} placeholder="L" /><span>×</span><${NumInput} value=${line.w} onInput=${(v) => set({ w: v })} placeholder="W" /><span>×</span><${NumInput} value=${line.h} onInput=${(v) => set({ h: v })} placeholder="H" /></div>
      </${Field}>
      <${Field} label=${tr('FSC', 'FSC')}><${Select} value=${line.fsc || ''} onChange=${(v) => set({ fsc: v })} options=${[{ value: '', label: tr('— not marked —', '— chưa đánh dấu —') }, ...FSC.map((f) => ({ value: f.code, label: f.label }))]} /></${Field}>
      ${isIn && html`<${Field} label=${tr('Pallet no.', 'Số pallet')} hint=${tr('e.g. 13 or 1-12', 'vd. 13 hoặc 1-12')}><${Input} value=${line.pallet || ''} onInput=${(v) => set({ pallet: v })} /></${Field}>
        <${Field} label=${tr('Cartons per pallet', 'Số thùng / pallet')}><${NumInput} value=${line.perPallet || ''} onInput=${(v) => set({ perPallet: v })} /></${Field}>
        <${Field} label=${tr('Location', 'Vị trí')} hint=${tr('e.g. A0303 or A.1.2', 'vd. A0303 hoặc A.1.2')}><${Input} value=${line.location || ''} onInput=${(v) => set({ location: v.toUpperCase() })} /></${Field}>
        <${Field} label=${tr('Stock-in date', 'Ngày nhập kho')} hint=${tr('First in, first out', 'Nhập trước, xuất trước')}><${Input} type="date" value=${line.stockInDate || ''} onInput=${(v) => set({ stockInDate: v })} /></${Field}>`}
      <${Field} label=${tr('Pcs per bundle', 'SL / bó')} hint=${tr('Optional: prints 4×25=100', 'Tùy chọn: in dạng 4×25=100')}><${NumInput} value=${line.bundle} onInput=${(v) => set({ bundle: v })} /></${Field}>
    </div>
    ${(isShip || isIn) && sp.partial > 0 && html`<div class="partial-box">
      <div><b>${tr('Partial carton', 'Thùng lẻ')}: ${fmtNum(sp.partial)} ${unitLabel(line.unit)}</b>
        <small>${tr('Weigh it — the estimate is only proportional.', 'Hãy cân thùng này — số ước tính chỉ theo tỷ lệ.')}</small></div>
      <${Field} label=${tr('N.W (kg)', 'TL tịnh (kg)')}><${NumInput} value=${line.pnw} onInput=${(v) => set({ pnw: v })} placeholder=${estPnw !== '' ? `≈ ${estPnw}` : ''} /></${Field}>
      <${Field} label=${tr('G.W (kg)', 'TL cả bì (kg)')}><${NumInput} value=${line.pgw} onInput=${(v) => set({ pgw: v })} placeholder=${estPgw !== '' ? `≈ ${estPgw}` : ''} /></${Field}>
      ${estPnw !== '' && !line.pnw && html`<${Btn} small onClick=${() => set({ pnw: estPnw, pgw: estPgw })}>${tr('Use estimate', 'Dùng số ước tính')}</${Btn}>`}
    </div>`}
    ${isShip && html`<button class="link small more-toggle" onClick=${() => setMore(!more)}>${more ? '−' : '+'} ${tr('Print date / pack date', 'Ngày in / ngày đóng gói')}</button>
      ${more && html`<div class="line-grid">
        <${Field} label=${tr('Print date', 'Ngày in')}><${Input} type="date" value=${line.printDate} onInput=${(v) => set({ printDate: v })} /></${Field}>
        <${Field} label=${tr('Pack date', 'Ngày đóng gói')}><${Input} type="date" value=${line.packDate} onInput=${(v) => set({ packDate: v })} /></${Field}>
      </div>`}`}
    ${line.code && !state.items.has(line.code) && html`<p class="line-warn"><${Icon} name="info" />${tr('New code — not in the item list yet. Check it is typed correctly; it will be added when you save.', 'Mã mới — chưa có trong danh mục. Kiểm tra lại mã; mã sẽ được thêm khi lưu.')}</p>`}
    <div class="line-foot">
      ${line.oneLabel && num(line.qty) > 0 ? html`<span class="notation">${tr('1 sticker for the whole line', '1 nhãn cho cả dòng')}</span><span>= ${fmtNum(num(line.qty))} ${unitLabel(line.unit)} · <b>1 ${tr('label', 'nhãn')}</b></span>`
        : sp.count ? html`<span class="notation">${notation(line.qty, line.ppc)}${num(line.ppc) > 0 ? ` · ${tr('per carton', 'mỗi thùng')} ${perCartonNotation(line.ppc, line.bundle)} · ${handNotation(line.qty, line.ppc).total}${handNotation(line.qty, line.ppc).odd ? ' + ' + handNotation(line.qty, line.ppc).odd : ''}` : ''}</span><span>= ${fmtNum(num(line.qty))} ${unitLabel(line.unit)} · <b>${sp.count} ${tr(sp.count === 1 ? 'label' : 'labels', 'nhãn')}</b></span>`
        : num(line.qty) > 0 ? html`<span class="muted">${tr('No carton split — quantity only, no labels.', 'Không chia thùng — chỉ ghi số lượng, không in nhãn.')}</span>` : html`<span class="muted">${tr('Enter quantity and pcs per carton to create carton labels.', 'Nhập số lượng và SL/thùng để tạo nhãn thùng.')}</span>`}
    </div>
  </div>`;
}

// Raw materials (workflow 6): issue = raw material warehouse → Production; return = Production → warehouse.
// Raw materials sit in the Print warehouse in Vietnam ("Raw Material WH PRINT"), unless this device works elsewhere.
function rawStart(kind) {
  const home = state.device.homeWh && state.device.homeWh !== 'PRO' ? state.device.homeWh : 'PRINT';
  return kind === 'issue' ? { issue: true, fromWh: home, toWh: 'PRO', reqNo: '', requestedBy: '', approvedBy: '' }
    : { ret: true, fromWh: 'PRO', toWh: home, reqNo: '', returnedBy: '' };
}

// ── Scanning cartons into a transfer / shipment ─────────────────────────────

function ScanModal({ recRef, setRec, onClose }) {
  const [log, setLog] = useState([]);
  const add = (msg, kind) => setLog((l) => [{ msg, kind, at: Date.now() }, ...l].slice(0, 30));
  const rec = recRef.current;

  const onCode = (text) => {
    const cur = recRef.current;
    const p = parseScan(text);
    if (p && p.location && cur.type === 'putaway') {
      const L = normLoc(p.location);
      if (L === normLoc(cur.loc)) { feedback(true); add(`${tr('Shelf', 'Kệ')} ${L}`, 'good'); return; }
      // One shelf per record (review #13): a second shelf would move every carton already scanned to it.
      if ((cur.scans || []).length) {
        feedback(false);
        add(tr(`Shelf ${L} NOT taken: first save shelf ${normLoc(cur.loc)} (${cur.scans.length} carton${cur.scans.length === 1 ? '' : 's'}) with "Save & next shelf".`, `Kệ ${L} KHÔNG được nhận: lưu kệ ${normLoc(cur.loc)} (${cur.scans.length} thùng) trước bằng "Lưu & kệ tiếp theo".`), 'bad');
        return;
      }
      const next = { ...cur, loc: L }; recRef.current = next; setRec(next);
      feedback(true); add(`${tr('Shelf', 'Kệ')} ${L}`, 'good'); return;
    }
    if (p && p.location) { feedback(false); add(tr('Shelf label: not used here. Scan the carton labels.', 'Nhãn kệ: không dùng ở đây. Hãy quét nhãn thùng.'), 'bad'); return; }
    if (!p || !p.cartonId) { feedback(false); add(tr('Not a carton label', 'Không phải nhãn thùng'), 'bad'); return; }
    const f = findCarton(p.cartonId);
    if (!f || !f.carton) { feedback(false); add(`${p.cartonId} — ${tr('not found (sync the phone before going to the floor)', 'không tìm thấy (đồng bộ điện thoại trước khi xuống kho)')}`, 'bad'); return; }
    if (f.rec.status === 'void') { feedback(false); add(`${p.cartonId} — ${tr('its record is voided', 'chứng từ đã hủy')}`, 'bad'); return; }
    if (f.rec.type === 'shipment') { feedback(false); add(`${p.cartonId} — ${tr('this is a shipping label', 'đây là nhãn xuất hàng')}`, 'bad'); return; }
    if (f.rec.id === cur.id) { feedback(false); add(`${p.cartonId} — ${tr('label belongs to this same record', 'nhãn thuộc chính chứng từ này')}`, 'bad'); return; }

    const c = f.carton;
    // Stock as every OTHER record leaves it (editing a saved record must not see its own scans).
    const others = [...state.records.values()].filter((r) => r.id !== cur.id);
    const allStock = currentStock(others, { withUsed: true });
    const any = allStock.find((x) => x.cid === c.id);
    const now = any && (!any.used || cur.ret || cur.count) ? any : undefined;
    if (cur.ret && !clean(cur.reqNo)) { feedback(false); add(`${p.cartonId} — ${tr('NOT taken: type the GR number of the issue first', 'KHÔNG nhận: nhập số GR của phiếu xuất trước')}`, 'bad'); return; }
    const rr = cur.ret ? returnRoom(others, c.id, cur.toWh, cur.fromWh, allStock, cur.reqNo) : null;
    // A carton with an unresolved stock problem (red banner) does not go out until the office has resolved it
    // (ChatGPT round 6, N17): its real quantity is not known.
    const disputed = !cur.count && cur.type !== 'putaway' && !cur.ret && disputedCarton(c.id, cur.id);
    if (disputed) { feedback(false); add(`${c.code} · ${p.cartonId} — ${tr(`NOT taken: Stock dispute (${disputed.rec.docNo}). Ask the office to resolve it first.`, `KHÔNG nhận: Lỗi tồn kho (${disputed.rec.docNo}). Nhờ văn phòng xử lý trước.`)}`, 'bad'); return; }
    // Only cartons the warehouse has confirmed (counted on their receipt) may move (default rule, 9 Dec 2026).
    const held = now && !cur.count && !cur.ret && (cur.type === 'shipment' || cur.type === 'transfer') && !(cur.scans || []).some((x) => x.cid === c.id) && receiptHold(now, (id) => state.records.get(id));
    if (held) { feedback(false); add(`${c.code} · ${p.cartonId} — ${tr('NOT taken: ', 'KHÔNG nhận: ')}${holdText(held)}`, 'bad'); return; }
    const d = scanDecision(cur, c, now, { gone: !now, room: rr ? rr.room : undefined });
    const tag = `${c.code} · ${p.cartonId}`;
    if (!d.add) {
      const loc = cartonLocation(p.cartonId);
      const msg = {
        dup: tr('already scanned', 'đã quét rồi'),
        noShelf: tr('NOT taken: scan the shelf label first', 'KHÔNG nhận: quét nhãn kệ trước'),
        notInStock: tr('NOT taken: not in stock (never received, or its record was voided)', 'KHÔNG nhận: không có trong tồn kho (chưa nhận, hoặc chứng từ đã hủy)'),
        gone: loc?.used ? tr(`NOT taken: given to Production (${loc.used.req || ''})`, `KHÔNG nhận: đã giao cho sản xuất (${loc.used.req || ''})`) : tr(`NOT taken: already shipped${loc?.rec ? ' in ' + loc.rec.docNo : ''}`, `KHÔNG nhận: đã xuất${loc?.rec ? ' trong ' + loc.rec.docNo : ''}`),
        // On a transfer / shipment the usual cause is the "From" box (first-time walk, 9 Dec 2026): say what to change.
        otherWh: cur.type === 'putaway' || cur.count
          ? tr(`NOT taken: the system has it in ${d.wh}, not ${cur.toWh}. Record a transfer first.`, `KHÔNG nhận: hệ thống ghi ở kho ${d.wh}, không phải ${cur.toWh}. Hãy lập phiếu chuyển kho trước.`)
          : (cur.scans || []).length
          ? tr(`NOT taken: this carton is in ${d.wh}, but this record takes from ${cur.fromWh}. Cartons from ${d.wh} need their own record.`, `KHÔNG nhận: thùng này ở kho ${d.wh}, nhưng phiếu này lấy từ kho ${cur.fromWh}. Thùng của kho ${d.wh} cần phiếu riêng.`)
          : tr(`NOT taken: this carton is in ${d.wh}, but "From" says ${cur.fromWh}. Tap Done, set "From" to ${d.wh}, then scan again.`, `KHÔNG nhận: thùng này ở kho ${d.wh}, nhưng ô "Từ" là ${cur.fromWh}. Bấm Xong, chọn "Từ" = ${d.wh}, rồi quét lại.`),
        notOnList: tr('NOT taken: this item is not on the pick list', 'KHÔNG nhận: mã này không có trong danh sách lấy hàng'),
        enough: tr('NOT taken: enough of this item is picked already', 'KHÔNG nhận: mã này đã lấy đủ'),
        notIssued: tr(`NOT taken: nothing from this unit was given to Production under ${clean(cur.reqNo)}. Check the GR number.`, `KHÔNG nhận: đơn vị này không được giao cho sản xuất theo ${clean(cur.reqNo)}. Kiểm tra lại số GR.`),
      }[d.why] || tr('NOT taken', 'KHÔNG nhận');
      feedback(false); add(`${tag} — ${msg}`, d.why === 'dup' ? 'warn' : 'bad'); return;
    }
    // The carton keeps its own production label; remember its size/weights for the packing list.
    const it = state.items.get(c.code) || {};
    const pick = (k) => (num(c[k]) > 0 ? num(c[k]) : num(it[k]) > 0 ? num(it[k]) : '');
    const inside = now ? num(now.qty) : num(c.qty);
    const onShelf = !!(rr && rr.onShelf);
    const full = rr ? rr.room : inside;
    const next = { ...cur, scans: [...(cur.scans || []), { cid: c.id, code: c.code, ref: c.ref || '', desc: c.desc || '', qty: d.qty, full, ...(onShelf ? { onShelf: true } : {}), unit: c.unit, from: f.rec.id,
      nw: c.isPartial ? '' : pick('nw'), gw: c.isPartial ? '' : pick('gw'), l: pick('l'), w: pick('w'), h: pick('h'), wo: c.wo || '', fsc: c.fsc || '' }] };
    recRef.current = next; // so a fast second scan sees this one
    setRec(next);
    feedback(true);
    if (d.why === 'partOnly') { add(`${tag} — ${tr(`TAKE ONLY ${fmtDec(d.qty)} of ${fmtDec(d.inside)} from this carton (the rest stays in stock)`, `CHỈ LẤY ${fmtDec(d.qty)} / ${fmtDec(d.inside)} từ thùng này (phần còn lại ở lại kho)`)}`, 'warn'); return; }
    if (cur.ret) {
      add(`${tag} — ${onShelf ? tr(`still on its shelf: enter the loose pieces coming back (at most ${fmtDec(full)})`, `vẫn ở trên kệ: nhập số lượng hàng lẻ trả về (tối đa ${fmtDec(full)})`) : tr('added: enter how much is left in it', 'đã thêm: nhập số lượng còn lại')}`, 'warn');
      return;
    }
    if (cur.count) {
      const where = now && now.wh === cur.toWh ? normLoc(now.loc) : '';
      if (where === normLoc(cur.loc)) { add(`${tag} — ${tr('on this shelf', 'đúng kệ')}`, 'good'); return; }
      add(`${tag} — ${now && now.wh !== cur.toWh ? tr(`extra: the system has it in ${now.wh} (not moved; needs a transfer)`, `thừa: hệ thống ghi ở kho ${now.wh} (không chuyển; cần phiếu chuyển kho)`) : !now ? tr('extra: not in stock (shipped or voided)', 'thừa: không có trong tồn kho') : where ? tr(`extra: the system had it on ${where}, now moved here`, `thừa: hệ thống ghi ở kệ ${where}, nay chuyển về đây`) : tr('extra: it had no shelf yet, now on this shelf', 'thừa: chưa có kệ, nay ghi vào kệ này')}`, 'warn');
      return;
    }
    // Put on a shelf, but not counted on its receipt: say so, so the recount is not forgotten (9 Dec 2026 rule).
    const h2 = now && cur.type === 'putaway' && receiptHold(now, (id) => state.records.get(id));
    if (h2) { add(`${tag} · ${fmtDec(inside)} — ${tr('added to the shelf, but it cannot be picked yet: ', 'đã xếp kệ, nhưng chưa được lấy hàng: ')}${holdText(h2)}`, 'warn'); return; }
    add(`${tag} · ${fmtDec(inside)} — ${tr('added', 'đã thêm')}`, 'good');
  };

  const count = (rec.scans || []).length;
  return html`<${Modal} title=${tr('Scan cartons', 'Quét thùng')} onClose=${onClose} wide footer=${html`<span class="muted">${count} ${count === 1 ? tr('carton scanned', 'thùng đã quét') : tr('cartons scanned', 'thùng đã quét')}</span><${Btn} kind="primary" onClick=${onClose}>${tr('Done', 'Xong')}</${Btn}>`}>
    <div class="scan-pin">${rec.type === 'putaway'
      ? (normLoc(rec.loc) ? html`<span>${rec.count ? tr('Counting shelf', 'Đang kiểm kệ') : tr('Shelf', 'Kệ')}</span><b>${normLoc(rec.loc)}</b><span>${rec.toWh}</span>` : html`<b class="bad-text">${tr('Scan the shelf label first', 'Quét nhãn kệ trước')}</b>`)
      : html`<span>${tr('From', 'Từ')}</span><b>${rec.fromWh || '—'}</b><span>→ ${rec.type === 'shipment' ? (rec.customer || tr('customer', 'khách hàng')) : (rec.toWh || '—')}</span>`}
      <span class="scan-pin-n"><b>${count}</b> ${tr('scanned', 'đã quét')}</span></div>
    <div class="scan-layout in-modal">
      <${Scanner} onCode=${onCode} compact />
      <ul class="scan-log">${log.length ? log.map((l) => html`<li class=${l.kind}><${Icon} name=${l.kind === 'good' ? 'check' : 'alert'} />${l.msg}</li>`) : html`<li class="muted">${tr('Scan each carton once. Duplicates are ignored.', 'Quét mỗi thùng một lần. Thùng trùng sẽ bị bỏ qua.')}</li>`}</ul>
    </div>
  </${Modal}>`;
}

// Live result of a stock count: what the system expects on this shelf vs. what was scanned.
function CountPanel({ rec }) {
  const s = useStore();
  if (!normLoc(rec.loc)) return html`<div class="card soft count-panel"><p class="muted">${tr('Scan the shelf label first. The cartons the system expects on that shelf will show here.', 'Quét nhãn kệ trước. Các thùng hệ thống ghi nhận trên kệ đó sẽ hiện ở đây.')}</p></div>`;
  const res = shelfCount(currentStock([...s.records.values()].filter((r) => r.id !== rec.id)), rec.toWh, rec.loc, (rec.scans || []).map((x) => x.cid));
  return html`<${CountResult} res=${res} live />`;
}

export function CountResult({ res, live }) {
  const why = (x) => x.why === 'otherShelf' ? tr(`was on ${x.wasLoc}`, `ở kệ ${x.wasLoc}`) : x.why === 'noShelf' ? tr('had no shelf', 'chưa có kệ') : x.why === 'otherWh' ? tr(`was in ${x.wasWh}`, `ở kho ${x.wasWh}`) : tr('not in stock (shipped or voided)', 'không có trong tồn kho (đã xuất hoặc đã hủy)');
  return html`<div class="card count-panel">
    <div class="kpi-strip">
      <div><small>${tr('Expected on the shelf', 'Theo hệ thống')}</small><b>${res.expected}</b><span>${tr('cartons', 'thùng')}</span></div>
      <div><small>${tr('Found', 'Tìm thấy')}</small><b>${res.found}</b><span>${tr('cartons', 'thùng')}</span></div>
      <div class=${res.missing.length ? 'bad' : ''}><small>${tr('Missing', 'Thiếu')}</small><b>${res.missing.length}</b><span>${live ? tr('not scanned yet', 'chưa quét') : tr('not found', 'không tìm thấy')}</span></div>
      <div class=${res.extra.length ? 'warn' : ''}><small>${tr('Extra', 'Thừa')}</small><b>${res.extra.length}</b><span>${tr('not expected here', 'không thuộc kệ này')}</span></div>
    </div>
    ${res.missing.length > 0 && html`<h4>${tr('Missing', 'Thiếu')}</h4><div class="table-wrap"><table class="data"><tbody>${res.missing.map((x) => html`<tr><td class="mono small">${x.cid}</td><td class="mono">${x.code}</td><td>${x.ref}</td><td class="r">${fmtNum(x.qty)}</td></tr>`)}</tbody></table></div>`}
    ${res.extra.length > 0 && html`<h4>${tr('Extra', 'Thừa')}</h4><div class="table-wrap"><table class="data"><tbody>${res.extra.map((x) => html`<tr><td class="mono small">${x.cid}</td><td class="mono">${x.code}</td><td>${x.ref}</td><td class="r">${x.qty === '' ? '' : fmtNum(x.qty)}</td><td class="muted">${why(x)}</td></tr>`)}</tbody></table></div>`}
    ${!res.missing.length && !res.extra.length && res.expected > 0 && res.found === res.expected && html`<p class="good-text"><b>${tr('Shelf matches the system.', 'Kệ khớp với hệ thống.')}</b></p>`}
  </div>`;
}

function ScannedList({ rec, setRec }) {
  const groups = scanGroups(rec);
  const [open, setOpen] = useState(false);
  if (!(rec.scans || []).length) return null;
  const remove = (cid) => setRec((r) => ({ ...r, scans: r.scans.filter((s) => s.cid !== cid) }));
  const take = (cid, v) => setRec((r) => ({ ...r, scans: r.scans.map((s) => (s.cid === cid ? { ...s, qty: Math.max(0, Math.min(num(v), num(s.full) || num(s.qty))) } : s)) }));
  // Repack (shipments, ChatGPT round 8, N29): the pieces taken from this carton go into new shipping cartons.
  const setRepack = (cid, on) => setRec((r) => ({ ...r, scans: r.scans.map((s) => (s.cid === cid ? (on ? { ...s, repack: true } : (({ repack, ...x }) => x)(s)) : s)) }));
  const repacking = rec.type === 'shipment' && ((rec.lines || []).length > 0 || (rec.scans || []).some((x) => x.repack));
  const raw = rec.issue ? 'issue' : rec.ret ? 'return' : '';
  const isShip = rec.type === 'shipment' || !!raw;
  return html`<div class="card scanned">
    <div class="block-title"><h3>${tr('Scanned cartons', 'Thùng đã quét')}</h3><span>${(rec.scans || []).length} ${tr('cartons', 'thùng')}</span></div>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>${tr('Item', 'Mã hàng')}</th><th>${tr('Customer ref', 'Mã KH')}</th><th class="r">${tr('Cartons', 'Thùng')}</th><th class="r">${tr('Per carton', 'SL/thùng')}</th><th class="r">${tr('Total', 'Tổng')}</th></tr></thead>
      <tbody>${groups.map((g) => html`<tr><td class="mono">${g.code}</td><td>${g.ref}</td><td class="r">${g.cartons}</td><td class="r">${fmtNum(g.qtyPer)}</td><td class="r b">${fmtNum(g.qty)}</td></tr>`)}</tbody>
    </table></div>
    <button class="link small" onClick=${() => setOpen(!open)}>${open ? tr('Hide cartons', 'Ẩn danh sách thùng') : isShip ? tr('Show cartons (remove a wrong scan, or take only part of a carton)', 'Xem thùng (xóa thùng quét nhầm, hoặc chỉ lấy một phần thùng)') : tr('Show carton IDs (remove a wrong scan)', 'Xem mã thùng (xóa thùng quét nhầm)')}</button>
    ${open && !isShip && html`<div class="cid-list">${rec.scans.map((s) => html`<span class="chip info">${s.cid}<button aria-label=${tr('Remove', 'Xóa')} onClick=${() => remove(s.cid)}><${Icon} name="x" /></button></span>`)}</div>`}
    ${(open || raw || repacking) && isShip && html`<div class="table-wrap"><table class="data take">
      <thead><tr><th>${tr('Carton', 'Thùng')}</th><th>${tr('Item', 'Mã hàng')}</th><th class="r">${raw === 'return' ? tr('Can come back', 'Tối đa trả về') : tr('In the carton', 'Trong thùng')}</th><th class="r">${raw === 'issue' ? tr('To Production', 'Đưa sản xuất') : raw === 'return' ? tr('Coming back', 'Trả về') : tr('Taken', 'Lấy ra')}</th><th></th></tr></thead>
      <tbody>${rec.scans.map((s) => html`<tr><td class="mono small">${s.cid}${repacking ? html`<br /><label class="repack-tick"><input type="checkbox" checked=${!!s.repack} onChange=${(e) => setRepack(s.cid, e.target.checked)} /> ${tr('Repack', 'Đóng lại')}</label>` : ''}</td><td class="mono">${s.code}</td><td class="r">${fmtNum(num(s.full) || num(s.qty))}</td>
        <td class="r"><input class="input num take-in" type="number" min="0" value=${s.qty} onInput=${(e) => take(s.cid, e.target.value)} aria-label=${tr('Pieces taken', 'Số lượng lấy ra')} />
          ${raw === 'return' ? html`<small class="muted"> · ${s.onShelf ? tr('added back to the unit on its shelf', 'cộng lại vào đơn vị trên kệ') : tr('left in it, new sticker shows this', 'còn lại, in lại nhãn với số này')}</small>`
            : num(s.full) && num(s.qty) < num(s.full) ? html`<small class="muted"> · ${raw === 'issue' ? tr('rest stays on the shelf', 'phần còn lại ở trên kệ') : tr('opened, stays in stock', 'mở thùng, còn lại trong kho')}: ${fmtNum(num(s.full) - num(s.qty))}</small>` : ''}</td>
        <td><button class="icon-btn" aria-label=${tr('Remove', 'Xóa')} onClick=${() => remove(s.cid)}><${Icon} name="x" /></button></td></tr>`)}</tbody></table></div>`}
    ${rec.type === 'shipment' && html`<div class="scan-po">
      <p class="muted small">${tr('Cartons not marked "Repack" ship as they are and keep their production labels — no new labels are printed. Enter the customer PO for each item:', 'Các thùng không đánh dấu "Đóng lại" được xuất nguyên và giữ nhãn sản xuất — không in nhãn mới. Nhập PO của khách cho từng mã hàng:')}</p>
      <div class="dims-list">${[...new Set(groups.map((g) => g.code))].map((code) => html`<label class="po-row"><span class="mono">${code}</span><${Input} value=${(rec.scanPo || {})[code] || ''} onInput=${(v) => setRec((r) => ({ ...r, scanPo: { ...(r.scanPo || {}), [code]: v } }))} placeholder="Customer PO" /></label>`)}</div>
    </div>`}
  </div>`;
}

// ── Supplier packing list import (supplier receipt) ─────────────────────────

function ImportPackingList({ rec, setRec }) {
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState(null);
  const [result, setResult] = useState(null);
  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    // A saved opening keeps its lines: their stickers may already be on cartons, and the line number is
    // part of every QR (review N1). More stock = a new opening record.
    if (rec.opening && state.records.has(rec.id)) { setResult({ lines: [], warnings: [tr('This opening stock is already saved: its stickers may already be on the cartons, so a new sheet cannot replace it. Upload the new sheet as a new "Label existing stock" record.', 'Tồn đầu kỳ này đã lưu: nhãn có thể đã dán lên thùng, nên không thể thay bằng file mới. Hãy tải file mới thành một phiếu "Dán nhãn hàng tồn" mới.')] }); return; }
    setBusy(true);
    try {
      const keep = rec.lines.filter((l) => clean(l.code) || num(l.qty) > 0);
      setProg(null);
      const res = await parsePackingListFile(file, { firstLn: rec.nextLn, onProgress: (f, p, n) => setProg({ f, p, n }) });
      setProg(null);
      // A photo can misread a character: snap unknown codes to the closest code in the item list.
      const fixed = [];
      if (res.how === 'photo' && state.items.size) {
        const known = [...state.items.keys()];
        res.lines = res.lines.map((l) => {
          if (state.items.has(l.code)) return l;
          const c = closestCode(l.code, known);
          if (c) { fixed.push(`${l.code} → ${c}`); return { ...l, code: c }; }
          return l;
        });
      }
      if (fixed.length) res.warnings.push(tr(`Codes corrected to the closest item: ${fixed.join(', ')} — please check.`, `Mã được sửa theo mã gần nhất: ${fixed.join(', ')} — vui lòng kiểm tra.`));
      if (res.how === 'photo') { const noQty = res.lines.filter((l) => !num(l.qty)).map((l) => l.code); if (noQty.length) res.warnings.push(tr(`No quantity found for ${noQty.join(', ')}: enter it below.`, `Không đọc được số lượng cho ${noQty.join(', ')}: nhập bên dưới.`)); }
      // Delivery notes rarely say pcs per carton, weights or carton size: take them from the item list.
      let fromList = 0;
      res.lines = res.lines.map((l) => {
        const it = state.items.get(l.code);
        if (!it) return l;
        const out = { ...l, ref: l.ref || it.ref || '', desc: l.desc || it.desc || '' };
        if (!num(out.ppc) && num(it.ppc) > 0) { out.ppc = num(it.ppc); fromList++; }
        for (const k of ['nw', 'gw', 'l', 'w', 'h']) if (!num(out[k]) && num(it[k]) > 0) out[k] = num(it[k]);
        return out;
      });
      const noPpc = res.lines.filter((l) => !num(l.ppc)).map((l) => l.code);
      if (fromList) res.warnings.push(tr(`Pcs per carton taken from the item list for ${fromList} line(s) — please check.`, `SL/thùng lấy từ danh mục mã hàng cho ${fromList} dòng — vui lòng kiểm tra.`));
      if (noPpc.length) res.warnings.push(tr(`No pcs per carton for ${noPpc.join(', ')}: enter it below to print carton stickers.`, `Chưa có SL/thùng cho ${noPpc.join(', ')}: nhập bên dưới để in nhãn thùng.`));
      if (res.lines.length) {
        // Opening stock: one sheet per record, so a new upload replaces the lines (uploading the same sheet
        // twice never doubles them, review #14).
        if (rec.opening && keep.length) res.warnings.unshift(tr(`The ${keep.length} lines already here were replaced by this sheet.`, `${keep.length} dòng trước đó đã được thay bằng file này.`));
        setRec((r) => ({ ...r, lines: r.opening ? openingSort(res.lines) : [...keep, ...res.lines], nextLn: r.nextLn + res.lines.length, dupOk: '',
          supplier: r.opening ? OPENING_SUPPLIER : r.supplier || res.supplier || '', date: res.date || r.date, docNo: r.docNo || res.docNo || '',
          extRef: r.extRef || ([...new Set(res.lines.map((l) => l.po).filter(Boolean))].length === 1 ? res.lines[0].po : r.extRef) }));
      }
      const cartons = res.lines.reduce((a, l) => a + split(l.qty, l.ppc).count, 0);
      setResult({ file: file.name, lines: res.lines.length, cartons, qty: res.lines.reduce((a, l) => a + num(l.qty), 0), warnings: res.warnings, bad: !res.lines.length, noPpc });
    } catch (err) {
      setResult({ bad: true, warnings: [tr('Could not read this file: ', 'Không đọc được file: ') + (err.message || err)] });
    }
    setBusy(false);
  };
  return html`<div class="card import-pl">
    <div class="block-title"><h3>${rec.opening ? tr('Stock-in sheet of this warehouse', 'File nhập kho của kho này') : tr('Supplier document', 'Chứng từ nhà cung cấp')}</h3></div>
    ${rec.opening ? html`<p class="muted small">${tr('Use the stock-in template ("QR in"): one line per item per shelf, with Location, Pcs/carton, Quantity and the original stock-in date. A big warehouse: one upload per rack.', 'Dùng mẫu nhập kho ("QR in"): mỗi mã hàng trên mỗi kệ một dòng, có Vị trí, SL/thùng, Số lượng và ngày nhập kho gốc. Kho lớn: mỗi dãy kệ tải một lần.')}</p>` : html`<p class="muted small">${tr('PDF, Excel, a scanned PDF or a photo of the paper. The system reads the item codes, quantities, PO and supplier; pcs per carton come from the item list. A photo takes 10–30 seconds and must be checked line by line. Nothing leaves this device.', 'PDF, Excel, PDF scan hoặc ảnh chụp chứng từ. Hệ thống đọc mã hàng, số lượng, PO và nhà cung cấp; SL/thùng lấy từ danh mục mã hàng. Ảnh chụp mất 10–30 giây và cần kiểm tra từng dòng. Dữ liệu không rời khỏi thiết bị này.')}</p>`}
    <label class=${'btn primary' + (busy ? ' disabled' : '')}><${Icon} name="upload" /><span>${busy ? (prog ? tr(`Reading the picture… ${Math.round(prog.f * 100)}%`, `Đang đọc ảnh… ${Math.round(prog.f * 100)}%`) : tr('Reading…', 'Đang đọc…')) : rec.opening ? tr('Upload the stock-in sheet', 'Tải file nhập kho') : tr('Upload or photograph the packing list / delivery note', 'Tải lên hoặc chụp packing list / phiếu giao hàng')}</span>
      <input type="file" accept="image/*,.pdf,.xlsx,.xls,.csv,application/pdf" hidden onChange=${onFile} disabled=${busy} /></label>
    <button class="link small tpl-link" onClick=${downloadStockInTemplate}>${tr('Download the blank stock-in template (same file for every warehouse)', 'Tải mẫu nhập kho trống (cùng một file cho mọi kho)')}</button>
    ${result && html`<div class=${'banner ' + (result.bad ? 'bad' : result.warnings.length ? 'warn' : 'info')}><${Icon} name=${result.bad ? 'alert' : 'check'} /><div>
      ${!result.bad && html`<b>${result.file}</b>: ${tr(`${result.lines} ${result.lines === 1 ? 'line' : 'lines'} read · total quantity ${fmtNum(result.qty)} · ${result.cartons} carton stickers.`, `đã đọc ${result.lines} dòng · tổng số lượng ${fmtNum(result.qty)} · ${result.cartons} nhãn thùng.`)}`}
      ${result.warnings.length > 0 && html`<ul>${result.warnings.map((w) => html`<li>${w}</li>`)}</ul>`}
      ${(result.noPpc || []).length > 0 && html`<div class="banner-actions"><${Btn} small onClick=${() => { const set = new Set(result.noPpc); setRec((r) => ({ ...r, lines: r.lines.map((l) => (set.has(l.code) && !num(l.ppc) ? { ...l, oneLabel: true, ppc: l.qty } : l)) })); setResult({ ...result, noPpc: [] }); }}>${tr('Raw materials: 1 sticker per line for these', 'Nguyên vật liệu: 1 nhãn cho mỗi dòng này')}</${Btn}></div>`}</div></div>`}
  </div>`;
}

// ── Opening stock: what to fix before printing ──────────────────────────────
// The "I checked" approval belongs to exactly this warehouse and these lines; any change cancels it (review R5).
const openingSig = (r, dup) => JSON.stringify([r.toWh, (r.lines || []).filter((l) => clean(l.code) || num(l.qty) > 0).map((l) => [clean(l.code).toUpperCase(), num(l.qty), num(l.ppc), l.unit || '', normLoc(l.location)]), (dup || []).map((d) => [d.loc, d.cartons, d.cids || []])]);
function OpeningPanel({ rec, setRec }) {
  const st = useStore();
  const c = openingChecks(rec.lines);
  const dup = shelvesAlreadyStocked(currentStock([...st.records.values()].filter((r) => r.id !== rec.id)), rec.toWh, rec.lines);
  const sorted = rec.lines.every((l, i) => l === openingSort(rec.lines)[i]);
  const list = (a) => a.slice(0, 12).join(', ') + (a.length > 12 ? ` … (+${a.length - 12})` : '');
  const issues = [
    c.noLoc.length && tr(`No shelf (Location) for ${list(c.noLoc)}: these stickers print last and the cartons have no shelf until put away.`, `Chưa có vị trí cho ${list(c.noLoc)}: nhãn in sau cùng và thùng chưa có kệ cho đến khi xếp kệ.`),
    c.noDate.length && tr(`No stock-in date for ${list(c.noDate)}: FIFO will treat them as received on ${rec.date}. Add the original date if you know it.`, `Chưa có ngày nhập kho cho ${list(c.noDate)}: FIFO sẽ xem như nhập ngày ${rec.date}. Thêm ngày gốc nếu biết.`),
    c.noPpc.length && tr(`No pcs per carton for ${list(c.noPpc)}: enter it below, or no stickers print for them.`, `Chưa có SL/thùng cho ${list(c.noPpc)}: nhập bên dưới, nếu không sẽ không in nhãn.`),
    dup.length && html`${tr(`Already in the system: ${list(dup.map((d) => `${d.loc} (${d.cartons} ctn)`))}. If this sheet was uploaded before, do not save it again (the stock would count twice). Saving is blocked until you confirm:`, `Đã có trong hệ thống: ${list(dup.map((d) => `${d.loc} (${d.cartons} thùng)`))}. Nếu file này đã tải lên trước đó, đừng lưu lại (tồn kho sẽ bị tính hai lần). Chỉ lưu được sau khi xác nhận:`)}
      <label class="check"><input type="checkbox" checked=${rec.dupOk === openingSig(rec, dup)} onChange=${(e) => setRec({ ...rec, dupOk: e.target.checked ? openingSig(rec, dup) : '' })} /> ${tr('I checked: these cartons are really on those shelves as well (not the same stock twice).', 'Tôi đã kiểm tra: các thùng này thật sự cũng ở trên các kệ đó (không phải tính hai lần).')}</label>`,
    c.tooBig && tr(`${fmtNum(c.cartons)} cartons is too many for one record (limit about 3,000). Split the sheet: one upload per rack.`, `${fmtNum(c.cartons)} thùng là quá nhiều cho một phiếu (tối đa khoảng 3.000). Chia file: mỗi dãy kệ tải một lần.`),
  ].filter(Boolean);
  return html`<div class=${'card count-panel opening-panel'}>
    <div class="kpi-strip">
      <div><small>${tr('Shelves', 'Kệ')}</small><b>${fmtNum(c.shelves)}</b><span>${tr('with stock', 'có hàng')}</span></div>
      <div><small>${tr('Lines', 'Dòng')}</small><b>${fmtNum(c.lines)}</b><span>${tr('item × shelf', 'mã × kệ')}</span></div>
      <div><small>${tr('Stickers', 'Nhãn')}</small><b>${fmtNum(c.cartons)}</b><span>${tr('one per carton', 'mỗi thùng một nhãn')}</span></div>
    </div>
    ${issues.length ? html`<div class="banner warn"><${Icon} name="alert" /><div><ul>${issues.map((t) => html`<li>${t}</li>`)}</ul></div></div>`
      : html`<p class="good-text small"><${Icon} name="check" /> ${tr('Every line has a shelf, a stock-in date and pcs per carton. Ready to print.', 'Mọi dòng đều có kệ, ngày nhập kho và SL/thùng. Sẵn sàng in.')}</p>`}
    ${!sorted && html`<p class="small"><${Btn} small icon="shelf" onClick=${() => setRec((r) => ({ ...r, lines: openingSort(r.lines) }))}>${tr('Sort by shelf', 'Sắp xếp theo kệ')}</${Btn}> <span class="muted">${tr('so the stickers print shelf by shelf', 'để nhãn in theo từng kệ')}</span></p>`}
    <p class="muted small">${tr('After sticking: Stock → "Count a shelf". Scan the shelf, then every carton; the app shows any carton missing or on the wrong shelf.', 'Sau khi dán: Tồn kho → "Kiểm kê kệ". Quét kệ, rồi từng thùng; ứng dụng báo thùng thiếu hoặc sai kệ.')}</p>
  </div>`;
}

// ── Pick list for a shipment (pick up) ──────────────────────────────────────

function PickList({ rec, setRec }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const res = await parsePackingListFile(file);
      if (!res.lines.length) setMsg({ bad: true, text: res.warnings.join(' ') });
      else {
        const pick = pickFromLines(res.lines);
        const scanPo = {};
        for (const p of pick) if (p.po) scanPo[p.code] = p.po;
        const customers = [...new Set(res.lines.map((l) => l.customer).filter(Boolean))];
        const etds = [...new Set(res.lines.map((l) => l.etd).filter(Boolean))];
        setRec((r) => ({ ...r, pick, pickFile: file.name, scanPo: { ...scanPo, ...(r.scanPo || {}) }, customer: r.customer || (customers.length === 1 ? customers[0] : ''), ...(etds.length === 1 ? { shipDate: etds[0] } : {}) }));
        const ctn = pick.reduce((a, p) => a + p.cartons, 0), q = pick.reduce((a, p) => a + p.qty, 0);
        setMsg({ text: tr(`${file.name}: ${pick.length} ${pick.length === 1 ? 'item' : 'items'} · ${ctn ? `${ctn} cartons` : `quantity ${fmtNum(q)}`} to pick.`, `${file.name}: ${pick.length} mã hàng · cần lấy ${ctn ? `${ctn} thùng` : `số lượng ${fmtNum(q)}`}.`), warn: res.warnings.join(' ') });
      }
    } catch (err) { setMsg({ bad: true, text: tr('Could not read this file: ', 'Không đọc được file: ') + (err.message || err) }); }
    setBusy(false);
  };
  const pp = pickProgress(rec);
  // The same plan as the printed pick list and its Excel (pickPlan, stock without this record, review N4).
  // Only cartons that may move are planned; those pending receipt or with a stock dispute are named beside the
  // available quantity (9 Dec 2026 rule; disputed cartons: ChatGPT reply to file 30).
  const split_ = (rec.pick || []).length ? splitAvailable(currentStock([...state.records.values()].filter((r) => r.id !== rec.id)), state.records.values(), { problems: conflicts(), exceptId: rec.id }) : { ok: [], held: [], disputed: [] };
  const stock = split_.ok;
  const scannedIds = new Set((rec.scans || []).map((x) => x.cid));
  const plan = (rec.pick || []).length ? pickPlan(rec, stock, split_.held, split_.disputed) : { rows: [], short: [] };
  const planFor = (code) => {
    const from = plan.rows.filter((g) => g.code === code);
    const onHand = round(stock.filter((c) => c.code === code && (!rec.fromWh || c.wh === rec.fromWh) && !scannedIds.has(c.cid)).reduce((a, c) => a + num(c.qty), 0), 3);
    const sum = (list) => round(list.filter((c) => c.code === code && (!rec.fromWh || c.wh === rec.fromWh) && !scannedIds.has(c.cid)).reduce((a, c) => a + num(c.qty), 0), 3);
    return { from, onHand, waiting: sum(split_.held), dispute: sum(split_.disputed), enough: !plan.short.some((x) => x.code === code) };
  };
  const stLabel = { todo: tr('To pick', 'Chưa lấy'), part: tr('Short', 'Thiếu'), done: tr('Done', 'Đủ'), over: tr('Too many', 'Thừa') };
  const stKind = { todo: 'idle', part: 'warn', done: 'good', over: 'bad' };
  return html`<div class="card pick">
    <div class="block-title"><h3>${tr('Pick list', 'Danh sách lấy hàng')}</h3>
      ${(rec.pick || []).length > 0 && html`<span>${pp.cartons ? `${pp.gotCartons} / ${pp.cartons} ${tr('cartons', 'thùng')} · ` : ''}${fmtNum(pp.gotQty)} / ${fmtNum(pp.qty)}</span>`}</div>
    ${!(rec.pick || []).length && html`<p class="muted small">${tr('Optional: upload the delivery packing list (Excel). Then scan the cartons: the screen checks each item and count against it.', 'Tùy chọn: tải packing list giao hàng (Excel). Sau đó quét thùng: màn hình kiểm tra từng mã và số lượng theo danh sách.')}</p>`}
    ${(rec.pick || []).length > 0 && html`<div class="table-wrap"><table class="data">
      <thead><tr><th>${tr('Item', 'Mã hàng')}</th><th>${tr('Customer ref', 'Mã KH')}</th><th class="r">${tr('Asked', 'Yêu cầu')}</th><th class="r">${tr('Available', 'Sẵn có')}</th><th>${tr('Pick from (FIFO: oldest first)', 'Lấy tại (FIFO: hàng cũ trước)')}</th><th class="r">${tr('Scanned', 'Đã quét')}</th><th class="r">${tr('Cartons', 'Thùng')}</th><th>${tr('Status', 'Trạng thái')}</th></tr></thead>
      <tbody>${pp.rows.map((r) => { const sg = planFor(r.code); return html`<tr><td class="mono">${r.code}</td><td>${r.ref}</td><td class="r">${fmtNum(r.qty)}</td>
        <td class=${'r ' + (sg.enough ? '' : 'bad-text b')}>${fmtNum(sg.onHand)}${sg.waiting ? html`<br /><small class="muted">+ ${fmtNum(sg.waiting)} ${tr('pending receipt', 'chờ xác nhận nhận')}</small>` : ''}${sg.dispute ? html`<br /><small class="bad-text">+ ${fmtNum(sg.dispute)} ${tr('Stock dispute', 'Lỗi tồn kho')}</small>` : ''}</td>
        <td class="small">${sg.from.length ? sg.from.map((g) => `${g.loc ? locLabel(g.loc) : tr('no location', 'chưa có vị trí')} · ${g.cartons} ${tr('ctn', 'thùng')}`).join(' → ') : html`<span class="muted">${tr('none in stock', 'không có tồn')}</span>`}</td>
        <td class="r b">${fmtNum(r.gotQty)}</td><td class="r">${r.gotCartons}${r.cartons ? ` / ${r.cartons}` : ''}</td><td><${Chip} kind=${stKind[r.status]}>${stLabel[r.status]}</${Chip}></td></tr>`; })}
        ${pp.extra.map((r) => html`<tr><td class="mono">${r.code}</td><td></td><td class="r">0</td><td></td><td></td><td class="r b">${fmtNum(r.gotQty)}</td><td class="r">${r.gotCartons}</td><td><${Chip} kind="bad">${tr('Not on list', 'Không có trong DS')}</${Chip}></td></tr>`)}</tbody>
    </table></div>
    ${pp.complete && html`<p class="pick-ok"><${Icon} name="check" /> ${tr('Everything on the pick list is scanned.', 'Đã quét đủ toàn bộ danh sách lấy hàng.')}</p>`}`}
    <div class="pick-actions">
      <label class=${'btn secondary small' + (busy ? ' disabled' : '')}><${Icon} name="upload" /><span>${busy ? tr('Reading…', 'Đang đọc…') : (rec.pick || []).length ? tr('Replace pick list', 'Thay danh sách') : tr('Upload delivery packing list (PDF or Excel)', 'Tải packing list giao hàng (PDF hoặc Excel)')}</span>
        <input type="file" accept=".xlsx,.xls,.csv,.pdf" hidden onChange=${onFile} disabled=${busy} /></label>
      ${(rec.pick || []).length > 0 && html`<${Btn} small icon="printer" onClick=${() => printPickList(rec)}>${tr('Print pick list', 'In danh sách lấy hàng')}</${Btn}>
        <${Btn} small icon="download" onClick=${() => downloadPickList(rec, pickListData(rec), (warehouse(state.settings, rec.fromWh) || {}).name)}>${tr('Pick list .xlsx', 'Danh sách lấy hàng .xlsx')}</${Btn}>`}
      ${(rec.pick || []).length > 0 && html`<button class="link small" onClick=${() => { setRec((r) => ({ ...r, pick: [], pickFile: '' })); setMsg(null); }}>${tr('Remove pick list', 'Bỏ danh sách')}</button>`}
    </div>
    ${msg && html`<p class=${'small ' + (msg.bad ? 'bad-text' : 'muted')}>${msg.text}${msg.warn ? ' ' + msg.warn : ''}</p>`}
  </div>`;
}

// ── The form ────────────────────────────────────────────────────────────────

export function RecordForm({ type: typeProp, editId, copyFrom }) {
  const s = useStore();
  const editing = editId ? getRecord(editId) : null;
  const kept = useRef(undefined);
  if (kept.current === undefined) kept.current = editing ? editDraft(editing.id) : null;
  // The record as it was when this form opened: only what the user changes from it is saved (review N3).
  // Unsaved changes restored from this phone keep the copy they started from (review N18).
  const baseRef = useRef(editing ? structuredClone(kept.current ? kept.current.base : editing) : null);
  const [restored, setRestored] = useState(false);
  const [rec, setRec] = useState(() => {
    if (editing && kept.current) { setTimeout(() => setRestored(true)); return kept.current.rec; }
    if (editing) return structuredClone(editing);
    if (copyFrom && getRecord(copyFrom)) {
      const src = structuredClone(getRecord(copyFrom));
      const fresh = newRecord(src.type);
      // A copy keeps the details and lines, never what happened to the original (review #44):
      // no receipt, count result, print history, void, updates or delete marks.
      const copy = { ...src, id: fresh.id, docNo: fresh.docNo, date: today(), status: 'active', scans: [], history: [], printed: {}, createdAt: undefined, rev: 0, voidReason: '' };
      for (const k of ['receipt', 'countResult', 'dupOk', 'lastPrintedAt', 'voidedAt', 'updatedAt', 'updatedAtClient', 'deleted', 'deletedAt']) delete copy[k];
      if (src.type === 'handoff' || src.type === 'inbound' || src.type === 'transfer') copy.receivedBy = '';
      return copy;
    }
    // "count" = a stock count: a put-away record with count: true (see shelfCount in model.js).
    const isCount = typeProp === 'count';
    // "opening" = label existing stock once: a supplier receipt with opening: true (see openingChecks).
    const isOpening = typeProp === 'opening';
    // "issue" / "return" = raw materials to Production and back: transfers with issue / ret (workflow 6).
    const raw = typeProp === 'issue' || typeProp === 'return' ? typeProp : '';
    const realType = isCount ? 'putaway' : isOpening ? 'inbound' : raw ? 'transfer' : typeProp;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey(typeProp)) || 'null');
      if (d && d.type === realType && !!d.count === isCount && !!d.opening === isOpening && !!d.issue === (raw === 'issue') && !!d.ret === (raw === 'return') && ((d.lines || []).length || (d.scans || []).length || (d.pick || []).length || d.customer || d.note)) { setTimeout(() => setRestored(true)); return { ...d, docNo: docNoTaken(realType, d.docNo) ? nextDocNo(realType) : d.docNo }; }
    } catch {}
    const r = newRecord(realType);
    if (isCount) r.count = true;
    if (isOpening) Object.assign(r, { opening: true, supplier: OPENING_SUPPLIER });
    if (raw) Object.assign(r, rawStart(raw));
    r.lines = typeProp === 'handoff' ? [blankLine(1)] : []; // shipments: repacking only on request (round 8)
    r.nextLn = r.lines.length ? 2 : 1;
    return r;
  });
  // One operation ID per save, kept in the draft across retries and reloads (ChatGPT round 6, N24): before saving
  // again, the server is asked whether this exact operation already went through.
  if (!rec._op) rec._op = newOpKey();
  const [errors, setErrors] = useState([]);
  const [scanOpen, setScanOpen] = useState(false);
  const [storageBad, setStorageBad] = useState(false);
  const [already, setAlready] = useState(null);
  const recRef = useRef(rec);
  recRef.current = rec;
  const type = rec.type;
  const isCount = !!rec.count;
  const isOpening = !!rec.opening;
  const raw = rec.issue ? 'issue' : rec.ret ? 'return' : '';
  const dKey = isCount ? 'count' : isOpening ? 'opening' : raw || type;

  useEffect(() => {
    // A phone that cannot keep the draft (storage full, private mode) says so: the work would be lost on closing.
    let ok = true;
    const { _op, ...plainRec } = rec;
    if (!editing) try { localStorage.setItem(draftKey(dKey), JSON.stringify(rec)); } catch { ok = false; }
    else if (JSON.stringify(plainRec) === JSON.stringify(baseRef.current)) dropEditDraft(rec.id);
    else try { localStorage.setItem(editKey(rec.id), JSON.stringify({ rec, base: baseRef.current, at: Date.now() })); } catch { ok = false; }
    if (ok !== !storageBad) setStorageBad(!ok);
  }, [rec]);
  // A restored draft may have been saved already (answer lost, page closed): ask the server once (round 6, N24).
  useEffect(() => {
    if (!restored || !rec._op || state.mode !== 'cloud') return;
    // The draft is only thrown away when the server holds exactly what it contains; a draft with newer changes is
    // kept and the banner says what is saved and what is not (round 7, N24).
    opResult(rec._op).then((r) => {
      if (!r) return;
      const cur = recRef.current;
      const same = savedMatches(r.rec, cur, editing ? baseRef.current : null);
      setAlready({ ...r, same, what: same ? '' : unsavedText(r.rec, cur, editing ? baseRef.current : null) });
      if (!same) return;
      if (editing) dropEditDraft(rec.id); else try { localStorage.removeItem(draftKey(dKey)); } catch {}
    });
  }, [restored]);

  if (editId && !editing) return html`<div class="empty"><h4>${tr('Record not found', 'Không tìm thấy chứng từ')}</h4></div>`;

  const set = (patch) => setRec((r) => ({ ...r, ...patch }));
  // Once cartons are scanned, the shelf and warehouses they were checked against cannot change (review #13).
  const locked = ['putaway', 'shipment', 'transfer'].includes(type) && (rec.scans || []).length > 0;
  // "Made in" follows the shipping warehouse unless someone typed their own (review #53).
  const autoOrigin = (whCode, cur) => {
    const auto = state.settings.origin || 'VIETNAM';
    if (rec.originAuto === false || (rec.originAuto === undefined && cur && cur !== auto)) return cur; // typed by a person: kept
    const w = (state.settings.warehouses || []).find((x) => x.code === whCode);
    return whCode && w && w.country === 'Vietnam' ? auto : '';
  };
  const setLine = (i, line) => setRec((r) => ({ ...r, lines: r.lines.map((l, j) => (j === i ? line : l)) }));
  const addLine = () => setRec((r) => ({ ...r, lines: [...r.lines, blankLine(r.nextLn)], nextLn: r.nextLn + 1 }));
  const dupLine = (i) => setRec((r) => ({ ...r, lines: [...r.lines.slice(0, i + 1), { ...r.lines[i], ln: r.nextLn }, ...r.lines.slice(i + 1)], nextLn: r.nextLn + 1 }));
  const removeLine = (i) => setRec((r) => ({ ...r, lines: r.lines.filter((_, j) => j !== i) }));

  const taken = docNoTaken(type, rec.docNo, rec.id);
  const t = totals(rec);
  const labels = recordCartons(rec).length;
  const pp = type === 'shipment' && (rec.pick || []).length ? pickProgress(rec) : null;
  const rb = repackBalance(rec);
  const printedBefore = editing && editing.printed && editing.printed.labels;

  const [busy, setBusy] = useState(false);
  const save = async (andPrint, nextShelf) => {
    if (busy) return;
    const clean_ = { ...rec, ...(type === 'putaway' ? { loc: normLoc(rec.loc) } : {}), lines: rec.lines.filter((l) => clean(l.code) || num(l.qty) > 0).map((l) => ({ ...l, code: clean(l.code).toUpperCase() })) };
    if (isCount) {
      // Keep what the count found, as it was at that moment (stock changes later).
      const res = shelfCount(currentStock([...state.records.values()].filter((r) => r.id !== rec.id)), clean_.toWh, clean_.loc, (clean_.scans || []).map((x) => x.cid));
      clean_.countResult = { expected: res.expected, found: res.found, missing: res.missing, extra: res.extra };
    }
    // Everything is checked on the EXACT record that will be stored: for an edit, the user's changes merged
    // onto the latest copy; for a new record, with its real save time, so it sits at its real place in the
    // history (review N7, N8). saveRecord runs this check and stores nothing if it finds a problem.
    const check = (cand) => saveChecks(cand, { count: isCount, extra: isOpening ? (c) => {
      const errs = [];
      // Uploading the same stock twice is blocked, not only warned (review #14); one record stays under the size limit.
      const dupShelves = shelvesAlreadyStocked(currentStock([...state.records.values()].filter((r) => r.id !== c.id)), c.toWh, c.lines);
      if (dupShelves.length && c.dupOk !== openingSig(c, dupShelves)) errs.push(tr('These shelves already have stock in the system: confirm in the box above, or do not save this sheet again.', 'Các kệ này đã có hàng trong hệ thống: xác nhận ở ô phía trên, hoặc không lưu lại file này.'));
      if (openingChecks(c.lines).tooBig) errs.push(tr('Too many cartons for one record: split the sheet, one upload per rack.', 'Quá nhiều thùng cho một phiếu: chia file, mỗi dãy kệ tải một lần.'));
      return errs;
    } : null });
    let saved;
    // Cloud: waits for the server to accept it (posting, one save at a time per warehouse); the screen stays
    // as it is until then, and on a refusal the work is still here with the reason.
    setBusy(true);
    try { saved = await saveRecord(editing ? clean_ : { ...clean_, createdAt: undefined }, editing ? 'edited' : 'created', { base: baseRef.current, check, key: rec._op, resume: restored }); }
    catch (e) { setBusy(false); setErrors(e.errors || [e.message || String(e)]); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    setBusy(false);
    setErrors([]);
    if (!editing) try { localStorage.removeItem(draftKey(dKey)); } catch {}
    else dropEditDraft(rec.id);
    toast(isCount ? tr(`Shelf ${saved.loc} counted: ${saved.countResult.found} of ${saved.countResult.expected} found, ${saved.countResult.missing.length} missing, ${saved.countResult.extra.length} extra.`, `Đã kiểm kê kệ ${saved.loc}: tìm thấy ${saved.countResult.found} / ${saved.countResult.expected}, thiếu ${saved.countResult.missing.length}, thừa ${saved.countResult.extra.length}.`)
      : isOpening ? tr(`Opening stock ${saved.docNo} saved: ${labels} stickers to print.`, `Đã lưu tồn đầu kỳ ${saved.docNo}: ${labels} nhãn cần in.`)
      : type === 'putaway' ? tr(`${saved.scans.length} cartons put on ${saved.loc}.`, `Đã xếp ${saved.scans.length} thùng lên ${saved.loc}.`) : tr(`${typeName(type)} ${saved.docNo} saved.`, `Đã lưu ${typeName(type).toLowerCase()} ${saved.docNo}.`));
    if (nextShelf) {
      // Straight on to the next shelf in the same warehouse.
      const r = newRecord('putaway'); r.toWh = saved.toWh; if (isCount) r.count = true; r._op = newOpKey();
      setRec(r); setErrors([]); window.scrollTo(0, 0); setScanOpen(true);
      return;
    }
    go(type === 'putaway' && !isCount ? '/stock' : '/r/' + saved.id);
    if (andPrint) {
      const cartons = recordCartons(saved);
      if (cartons.length) setTimeout(() => printLabels(saved, cartons, state.device), 300);
    }
  };

  const discardDraft = () => {
    if (editing) { dropEditDraft(rec.id); baseRef.current = structuredClone(editing); setRec(structuredClone(editing)); setRestored(false); return; }
    try { localStorage.removeItem(draftKey(dKey)); } catch {}
    const r = newRecord(type);
    if (isCount) r.count = true;
    if (isOpening) Object.assign(r, { opening: true, supplier: OPENING_SUPPLIER });
    if (raw) Object.assign(r, rawStart(raw));
    r.lines = type === 'handoff' ? [blankLine(1)] : [];
    r.nextLn = r.lines.length ? 2 : 1;
    setRec(r); setRestored(false);
  };

  const wh = s.settings.warehouses;
  const titles = {
    handoff: [tr('Production handoff', 'Giao nhận thành phẩm'), tr('Replaces the paper slip "Phiếu Giao Nhận Thành Phẩm". Each carton gets a QR label.', 'Thay cho phiếu giấy "Phiếu Giao Nhận Thành Phẩm". Mỗi thùng có một nhãn QR.')],
    putaway: [tr('Put away / move to shelf', 'Xếp hàng lên kệ'), tr('Scan the shelf label (or type the location), then scan every carton you put there. Use it again when cartons move to another shelf.', 'Quét nhãn kệ (hoặc nhập vị trí), rồi quét từng thùng đặt ở đó. Dùng lại khi thùng chuyển sang kệ khác.')],
    inbound: [tr('Supplier receipt', 'Nhập hàng từ nhà cung cấp'), tr('Goods arriving from a supplier. Upload the supplier\'s packing list: each carton gets a QR label, then the warehouse scans to confirm receipt.', 'Hàng nhập từ nhà cung cấp. Tải packing list của nhà cung cấp: mỗi thùng có một nhãn QR, sau đó kho quét để xác nhận nhận hàng.')],
    transfer: [tr('Warehouse transfer', 'Chuyển kho'), tr('Scan the labelled cartons that are moving. Unlabelled goods can be added as lines and get labels now.', 'Quét các thùng đã có nhãn được chuyển đi. Hàng chưa có nhãn có thể thêm thành dòng và in nhãn ngay.')],
    shipment: [tr('Shipment / packing list', 'Xuất hàng / packing list'), tr('Scan the production cartons that ship as they are. Only goods repacked into new cartons are entered below and get new labels.', 'Quét các thùng sản xuất xuất nguyên. Chỉ hàng đóng lại thùng mới được nhập bên dưới và in nhãn mới.')],
  }[type];
  if (raw === 'issue') titles.splice(0, 2, tr('Issue raw materials to Production', 'Xuất nguyên vật liệu cho sản xuất'), tr('From the approved paper request. Type its number (GR …), then scan every unit going to Production. A whole unit moves to Production; if only part is taken, enter how much: the rest stays on its shelf with the same sticker.', 'Theo phiếu yêu cầu giấy đã duyệt. Nhập số phiếu (GR …), rồi quét từng đơn vị đưa cho sản xuất. Cả đơn vị thì chuyển sang sản xuất; nếu chỉ lấy một phần, nhập số lượng lấy: phần còn lại ở trên kệ với nhãn cũ.'));
  if (raw === 'return') titles.splice(0, 2, tr('Return leftovers from Production', 'Nhận lại nguyên vật liệu thừa từ sản xuất'), tr('Scan the sticker of every unit coming back and enter how much is left in it. Loose pieces from a unit that stayed on the shelf: scan that unit and enter the pieces. Then put the units away on a shelf.', 'Quét nhãn từng đơn vị trả về và nhập số lượng còn lại. Hàng lẻ từ một đơn vị vẫn còn trên kệ: quét đơn vị đó và nhập số lượng trả. Sau đó xếp lên kệ.'));
  if (isOpening) titles.splice(0, 2, tr('Label existing stock (opening stock)', 'Dán nhãn hàng tồn (tồn đầu kỳ)'), tr('One time per warehouse. Count each shelf and fill the stock-in sheet with the Location and the original stock-in date of every line. Upload it here: the stickers print shelf by shelf. Stick one on each carton, then check each shelf with Stock count.', 'Một lần cho mỗi kho. Đếm từng kệ và điền file nhập kho, mỗi dòng có Vị trí và ngày nhập kho gốc. Tải lên đây: nhãn được in theo từng kệ. Dán một nhãn lên mỗi thùng, rồi kiểm tra từng kệ bằng Kiểm kê.'));
  if (isCount) titles.splice(0, 2, tr('Stock count', 'Kiểm kê'), tr('Scan the shelf label, then every carton on that shelf. The app shows what is missing, extra or on the wrong shelf. Cartons you scan are put on this shelf.', 'Quét nhãn kệ, rồi quét từng thùng trên kệ đó. Ứng dụng cho biết thùng thiếu, thừa hoặc sai kệ. Thùng được quét sẽ được ghi vào kệ này.'));

  return html`
    <${PageHead} back=${editing ? '#/r/' + rec.id : '#/'} eyebrow=${editing ? tr('Edit', 'Sửa') : tr('New', 'Tạo mới')} title=${titles[0]} sub=${titles[1]} />
    ${already && already.same && html`<div class="banner info"><${Icon} name="check" /><div><b>${tr('This was already saved', 'Đã được lưu trước đó')}</b> (${new Date(already.at || Date.now()).toLocaleString()}). ${tr('The server has it; nothing more to do.', 'Máy chủ đã có; không cần làm gì thêm.')} <a class="link" href=${'#/r/' + already.id}>${tr('Open the record', 'Mở chứng từ')} →</a></div></div>`}
    ${already && !already.same && html`<div class="banner warn"><${Icon} name="alert" /><div><b>${tr('An earlier version of this was saved', 'Một phiên bản trước đã được lưu')}</b> (${new Date(already.at || Date.now()).toLocaleString()}), ${tr('but NOT what is on this screen', 'nhưng nội dung trên màn hình này CHƯA được lưu')}${already.what ? ` (${already.what})` : ''}. ${tr('Your changes are kept here. Open the saved record and make them there; saving this screen again will not create a second record.', 'Thay đổi vẫn giữ ở đây. Mở chứng từ đã lưu và sửa ở đó; lưu lại màn hình này không tạo chứng từ thứ hai.')} <a class="link" href=${'#/r/' + already.id}>${tr('Open the saved record', 'Mở chứng từ đã lưu')} →</a></div></div>`}
    ${storageBad && html`<div class="banner bad"><${Icon} name="alert" /><div><b>${tr('This phone cannot keep a copy of your work', 'Điện thoại này không lưu tạm được dữ liệu')}</b> — ${tr('its storage is full or blocked. Do not close this page before the save is confirmed; free some space on the phone.', 'bộ nhớ đầy hoặc bị chặn. Đừng đóng trang trước khi lưu xong; hãy giải phóng bộ nhớ điện thoại.')}</div></div>`}
    ${restored && !already && html`<div class="banner info"><${Icon} name="undo" /><div>${editing ? tr('Your unsaved changes to this record were restored from this phone. Save to send them.', 'Đã khôi phục các thay đổi chưa lưu của chứng từ này trên máy. Bấm Lưu để gửi.') : tr('Your unsaved draft was restored.', 'Đã khôi phục bản nháp chưa lưu.')} <button class="link" onClick=${discardDraft}>${editing ? tr('Throw them away', 'Bỏ các thay đổi') : tr('Start fresh instead', 'Bắt đầu lại từ đầu')}</button></div></div>`}
    ${printedBefore && html`<div class="banner warn"><${Icon} name="alert" /><div>${tr('Labels for this record were already printed. If you change quantities or pcs per carton, reprint the labels for those lines.', 'Nhãn của chứng từ này đã được in. Nếu thay đổi số lượng hoặc SL/thùng, hãy in lại nhãn cho các dòng đó.')}</div></div>`}
    ${errors.length > 0 && html`<div class="banner bad"><${Icon} name="alert" /><div><b>${tr('Please fix:', 'Vui lòng sửa:')}</b><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div></div>`}

    ${/* Nothing on the form can change while a save waits for the server (ChatGPT round 6, N18): what is saved is what is shown. */ ''}
    <div class="form-lock" inert=${busy || undefined}>
    <div class="card form-card">
      <div class="form-grid">
        ${type === 'putaway' && html`<${Field} label=${tr('Location (shelf)', 'Vị trí (kệ)')} required hint=${locked ? tr('Locked: cartons are scanned to this shelf. Save, or remove the scans to change it.', 'Đã khóa: thùng đã quét vào kệ này. Lưu, hoặc xóa thùng đã quét để đổi.') : tr('e.g. A0302 = rack A, position 03, level 02 · A.1.2 = rack A, level 1, position 2', 'vd. A0302 = kệ A, ô 03, tầng 02 · A.1.2 = kệ A, tầng 1, ô 2')}>
          <${Input} value=${rec.loc} onInput=${(v) => set({ loc: v.toUpperCase() })} cls="mono" placeholder="A0302 / A.1.2" disabled=${locked} /></${Field}>`}
        <${Field} label=${type === 'handoff' ? tr('Slip no. (Số)', 'Số phiếu') : type === 'shipment' ? tr('Invoice / packing no.', 'Số invoice / packing') : type === 'inbound' ? (isOpening ? tr('Opening stock no.', 'Số phiếu tồn đầu kỳ') : tr('Supplier packing list / invoice no.', 'Số packing list / invoice của NCC')) : type === 'putaway' ? (isCount ? tr('Count no.', 'Số phiếu kiểm kê') : tr('Move no.', 'Số phiếu')) : raw === 'issue' ? tr('Issue no.', 'Số phiếu xuất') : raw === 'return' ? tr('Return no.', 'Số phiếu trả') : tr('Transfer no.', 'Số phiếu chuyển')} required
          error=${taken ? tr(`Already used by ${taken.docNo} on ${taken.date}`, `Đã dùng cho phiếu ngày ${taken.date}`) : ''}
          hint=${type === 'handoff' && !editing ? tr('Continues the paper slip numbering', 'Tiếp nối số phiếu giấy') : ''}>
          <${Input} value=${rec.docNo} onInput=${(v) => set({ docNo: v })} cls="mono" />
        </${Field}>
        <${Field} label=${tr('Date', 'Ngày')} required><${Input} type="date" value=${rec.date} onInput=${(v) => set({ date: v })} /></${Field}>
        ${type === 'putaway' || isOpening ? '' : type === 'inbound' ? html`<${Field} label=${tr('Supplier', 'Nhà cung cấp')} required><${Input} value=${rec.supplier} onInput=${(v) => set({ supplier: v })} /></${Field}>`
          : html`<${Field} label=${tr('From', 'Từ')} hint=${locked ? tr('Locked: cartons are scanned from here. Remove the scans to change it.', 'Đã khóa: thùng đã quét từ kho này. Xóa thùng đã quét để đổi.') : ''}><${WhSelect} value=${rec.fromWh} onChange=${(v) => set({ fromWh: v, ...(type === 'shipment' ? { origin: autoOrigin(v, rec.origin) } : {}) })} warehouses=${wh} disabled=${locked} /></${Field}>`}
        ${type !== 'shipment' && html`<${Field} label=${isOpening ? tr('Warehouse', 'Kho') : type === 'inbound' ? tr('Receiving warehouse', 'Kho nhận') : type === 'putaway' ? tr('Warehouse', 'Kho') : tr('To', 'Đến')}><${WhSelect} value=${rec.toWh} onChange=${(v) => set({ toWh: v })} warehouses=${wh} disabled=${locked && type === 'putaway'} /></${Field}>`}
        ${type === 'handoff' && html`
          <${Field} label=${tr('Delivered by', 'Người giao (xuất)')}><${Input} value=${rec.deliveredBy} onInput=${(v) => set({ deliveredBy: v })} /></${Field}>
          <${Field} label=${tr('Received by', 'Người nhận')} hint=${tr('Optional — the warehouse confirms receipt on the saved slip', 'Tùy chọn — kho xác nhận nhận hàng trên phiếu đã lưu')}><${Input} value=${rec.receivedBy} onInput=${(v) => set({ receivedBy: v })} /></${Field}>
          <${Field} label=${tr('Receipt note no. (PNK)', 'Số phiếu nhập kho (PNK)')}><${Input} value=${rec.noteNo} onInput=${(v) => set({ noteNo: v })} placeholder="PNK0003012" /></${Field}>`}
        ${type === 'inbound' && !isOpening && html`
          <${Field} label=${tr('Our PO to the supplier', 'PO của mình gửi NCC')}><${Input} value=${rec.extRef} onInput=${(v) => set({ extRef: v })} placeholder="PO-…" /></${Field}>
          <${Field} label=${tr('Country of origin', 'Xuất xứ')}><${Input} value=${rec.origin} onInput=${(v) => set({ origin: v, originAuto: false })} /></${Field}>
          <${Field} label=${tr('Receipt note no. (PNK)', 'Số phiếu nhập kho (PNK)')}><${Input} value=${rec.noteNo} onInput=${(v) => set({ noteNo: v })} /></${Field}>`}
        ${raw && html`
          <${Field} label=${raw === 'issue' ? tr('Request no. (GR)', 'Số phiếu yêu cầu (GR)') : tr('GR no. of the issue', 'Số GR của phiếu xuất')} required hint=${raw === 'issue' ? tr('The number on Production\'s paper request', 'Số trên phiếu yêu cầu giấy của sản xuất') : tr('The GR the goods were given out under. Leftovers can only come back against it.', 'Số GR khi xuất hàng. Hàng thừa chỉ được trả về theo số này.')}><${Input} value=${rec.reqNo || ''} onInput=${(v) => set({ reqNo: v })} placeholder="GR 05.2026" /></${Field}>
          ${raw === 'issue' ? html`<${Field} label=${tr('Requested by', 'Người yêu cầu')}><${Input} value=${rec.requestedBy || ''} onInput=${(v) => set({ requestedBy: v })} /></${Field}>
          <${Field} label=${tr('Approved by (Production Manager)', 'Người duyệt (Quản lý sản xuất)')}><${Input} value=${rec.approvedBy || ''} onInput=${(v) => set({ approvedBy: v })} /></${Field}>`
          : html`<${Field} label=${tr('Returned by', 'Người trả')}><${Input} value=${rec.returnedBy || ''} onInput=${(v) => set({ returnedBy: v })} /></${Field}>`}`}
        ${type === 'transfer' && !raw && html`
          <${Field} label="PO / POVN"><${Input} value=${rec.extRef} onInput=${(v) => set({ extRef: v })} placeholder="POVN-2600087" /></${Field}>
          <${Field} label=${tr('Delivery note no. (PXK, sending side)', 'Số phiếu xuất kho (PXK, bên giao)')}><${Input} value=${rec.outNoteNo} onInput=${(v) => set({ outNoteNo: v })} placeholder="pxk0006343" /></${Field}>
          <${Field} label=${tr('Receipt note no. (PNK, receiving side)', 'Số phiếu nhập kho (PNK, bên nhận)')}><${Input} value=${rec.noteNo} onInput=${(v) => set({ noteNo: v })} placeholder="pnk0002874" /></${Field}>`}
        ${type === 'shipment' && html`
          <${Field} label=${tr('Customer', 'Khách hàng')} required><${Input} value=${rec.customer} onInput=${(v) => set({ customer: v })} placeholder="Company name" /></${Field}>`}
        ${type !== 'shipment' && html`<${Field} label=${tr('Note', 'Ghi chú')} cls="span2"><${Input} value=${rec.note} onInput=${(v) => set({ note: v })} /></${Field}>`}
      </div>
      ${/* Optional shipping details folded away, so the scan comes first on a phone (ChatGPT round 8). */ ''}
      ${type === 'shipment' && html`<details class="more-fields" open=${!!(rec.shipTo || rec.contact || rec.salesperson || rec.noteNo || rec.note) || undefined}>
        <summary>${tr('+ More shipping details (optional): ship to, PXK, shipping mark, date, origin, note', '+ Thông tin xuất hàng khác (tùy chọn): giao đến, PXK, ký hiệu, ngày, xuất xứ, ghi chú')}</summary>
        <div class="form-grid">
          <${Field} label=${tr('Ship to', 'Giao đến')}><${Input} value=${rec.shipTo} onInput=${(v) => set({ shipTo: v })} /></${Field}>
          <${Field} label=${tr('Contact', 'Liên hệ')}><${Input} value=${rec.contact} onInput=${(v) => set({ contact: v })} /></${Field}>
          <${Field} label=${tr('Salesperson', 'Nhân viên kinh doanh')}><${Input} value=${rec.salesperson} onInput=${(v) => set({ salesperson: v })} /></${Field}>
          <${Field} label=${tr('Delivery note no. (PXK)', 'Số phiếu xuất kho (PXK)')}><${Input} value=${rec.noteNo} onInput=${(v) => set({ noteNo: v })} placeholder="pxk0006343" /></${Field}>
          <${Field} label=${tr('Shipping mark', 'Ký hiệu hàng')}><${Input} value=${rec.shippingMark} onInput=${(v) => set({ shippingMark: v })} /></${Field}>
          <${Field} label=${tr('Shipping date (on label)', 'Ngày xuất (trên nhãn)')}><${Input} type="date" value=${rec.shipDate || ''} onInput=${(v) => set({ shipDate: v })} /></${Field}>
          <${Field} label=${tr('Country of origin', 'Xuất xứ')}><${Input} value=${rec.origin} onInput=${(v) => set({ origin: v, originAuto: false })} /></${Field}>
          <${Field} label=${tr('Note', 'Ghi chú')} cls="span2"><${Input} value=${rec.note} onInput=${(v) => set({ note: v })} /></${Field}>
        </div></details>`}
    </div>

    ${type === 'inbound' && html`<${ImportPackingList} rec=${rec} setRec=${setRec} />`}
    ${isOpening && rec.lines.length > 0 && html`<${OpeningPanel} rec=${rec} setRec=${setRec} />`}
    ${type !== 'handoff' && type !== 'inbound' && html`<div class="scan-cta">
      <${Btn} kind="primary" icon="scan" onClick=${() => setScanOpen(true)}>${tr('Scan cartons', 'Quét thùng')}</${Btn}>
      <span class="muted">${type === 'putaway' ? tr('Scan the shelf label first, then each carton on that shelf.', 'Quét nhãn kệ trước, rồi từng thùng trên kệ đó.') : raw === 'issue' ? tr('Scan every roll, bag, pack or carton going to Production.', 'Quét từng cuộn, bao, gói hoặc thùng đưa cho sản xuất.') : raw === 'return' ? tr('Scan every unit coming back from Production.', 'Quét từng đơn vị trả về từ sản xuất.') : type === 'transfer' ? tr('Fastest way: scan every carton that is moving.', 'Cách nhanh nhất: quét từng thùng được chuyển.') : tr('Scan the production cartons being shipped — they keep their original labels and QR.', 'Quét các thùng sản xuất được xuất đi — giữ nguyên nhãn và QR ban đầu.')}</span>
    </div>`}
    ${pp && html`<div class="pick-sum" aria-label=${tr('Pick list progress', 'Tiến độ lấy hàng')}>
      <div><b>${fmtNum(pp.qty)}</b><small>${tr('approved (pick list)', 'được duyệt (pick list)')}</small></div>
      <div><b>${fmtNum(pp.gotQty)}</b><small>${tr('scanned', 'đã quét')}</small></div>
      <div><b>${fmtNum(Math.max(0, pp.qty - pp.gotQty))}</b><small>${tr('still to pick', 'còn phải lấy')}</small></div>
    </div>`}
    ${type === 'shipment' && html`<${PickList} rec=${rec} setRec=${setRec} />`}
    ${isCount && html`<${CountPanel} rec=${rec} />`}
    <${ScannedList} rec=${rec} setRec=${setRec} />

    ${type === 'shipment' && !rec.lines.length && html`<div class="repack-offer">
      <${Btn} small icon="plus" onClick=${addLine}>${tr('Repack goods into new cartons…', 'Đóng hàng vào thùng mới…')}</${Btn}>
      <small class="muted">${tr('Only when goods are taken out of scanned cartons and packed into new shipping cartons (new labels). Tick "Repack" on those scanned cartons.', 'Chỉ khi lấy hàng từ các thùng đã quét và đóng vào thùng xuất mới (nhãn mới). Đánh dấu "Đóng lại" trên các thùng đã quét đó.')}</small>
    </div>`}
    ${type === 'shipment' && rb.length > 0 && html`<ul class="repack-sum">${rb.map((b) => html`<li class=${b.packed > 0 && Math.abs(b.packed - b.taken) < 1e-9 ? 'ok' : 'no'}><b class="mono">${b.code || '—'}</b>: ${tr(`${fmtNum(b.taken)} taken from cartons marked Repack · ${fmtNum(b.packed)} in new cartons`, `${fmtNum(b.taken)} lấy từ thùng đánh dấu Đóng lại · ${fmtNum(b.packed)} trong thùng mới`)} ${b.packed > 0 && Math.abs(b.packed - b.taken) < 1e-9 ? '✓' : tr('— must be the same (tick "Repack" on the cartons the goods came from)', '— phải bằng nhau (đánh dấu "Đóng lại" trên các thùng đã lấy hàng)')}</li>`)}</ul>`}
    ${(type !== 'putaway' && !raw && (type !== 'shipment' || rec.lines.length > 0)) && html`<div class="block-title lines-title"><h3>${isOpening ? tr('Stock on the shelves', 'Hàng trên kệ') : type === 'inbound' ? tr('Items on the packing list', 'Hàng trên packing list') : type === 'transfer' ? tr('Unlabelled goods', 'Hàng chưa có nhãn') : type === 'shipment' ? tr('Repacked into new cartons (new labels)', 'Đóng lại vào thùng mới (nhãn mới)') : tr('Items', 'Mã hàng')}</h3>
      <span>${rec.lines.length} ${tr(rec.lines.length === 1 ? 'line' : 'lines', 'dòng')}</span></div>
    <div class="lines">
      ${rec.lines.map((l, i) => html`<${LineCard} key=${l.ln} line=${l} idx=${i} type=${type} onChange=${(nl) => setLine(i, nl)} onRemove=${() => removeLine(i)} onDuplicate=${() => dupLine(i)} />`)}
    </div>
    <${Btn} icon="plus" onClick=${addLine} cls="add-line">${tr('Add item', 'Thêm mã hàng')}</${Btn}>`}
    </div>

    <div class="form-bar">
      <div class="form-totals">
        ${t.unit || !t.qty ? html`<div><b>${fmtNum(t.qty, t.qty % 1 ? 2 : 0)}</b><small>${t.unit ? unitLabel(t.unit) : tr('total qty', 'tổng SL')}</small></div>`
          : html`<div><b>${qtyText(t.byUnit)}</b><small>${tr('total qty', 'tổng SL')}</small></div>`}
        <div><b>${t.cartons}</b><small>${tr('cartons', 'thùng')}</small></div>
        ${type === 'putaway' ? html`<div><b class="mono">${normLoc(rec.loc) || '—'}</b><small>${tr('location', 'vị trí')}</small></div>`
          : type === 'inbound' ? html`<div><b>${labels}</b><small>${tr('new labels', 'nhãn mới')}</small></div><div><b>${fmtDec(t.gw, 2)}</b><small>G.W kg</small></div>`
          : type === 'shipment' ? html`<div><b>${fmtDec(t.gw, 2)}</b><small>G.W kg</small></div><div><b>${fmtDec(t.cbm, 3)}</b><small>CBM</small></div>`
          : html`<div><b>${labels}</b><small>${tr('new labels', 'nhãn mới')}</small></div>`}
      </div>
      <div class="form-buttons">
        <${Btn} disabled=${busy} onClick=${() => { if (editing && JSON.stringify({ ...rec, _op: undefined }) !== JSON.stringify({ ...baseRef.current, _op: undefined }) && !confirm(tr('Throw away your changes to this record?', 'Bỏ các thay đổi của chứng từ này?'))) return; if (editing) dropEditDraft(rec.id); history.back(); }}>${tr('Cancel', 'Hủy')}</${Btn}>
        ${busy && html`<span class="posting" role="status">${tr('Saving… waiting for the server to accept it', 'Đang lưu… chờ máy chủ chấp nhận')}</span>`}
        <${Btn} onClick=${() => save(false)} disabled=${busy}>${tr('Save', 'Lưu')}</${Btn}>
        ${type === 'putaway' && html`<${Btn} kind="primary" icon="shelf" disabled=${busy} onClick=${() => save(false, true)}>${isCount ? tr('Save & count next shelf', 'Lưu & kiểm kệ tiếp theo') : tr('Save & next shelf', 'Lưu & kệ tiếp theo')}</${Btn}>`}
        ${labels > 0 && html`<${Btn} kind="primary" icon="printer" disabled=${busy} onClick=${() => save(true)}>${tr('Save & print labels', 'Lưu & in nhãn')}</${Btn}>`}
      </div>
    </div>
    ${scanOpen && html`<${ScanModal} recRef=${recRef} setRec=${setRec} onClose=${() => setScanOpen(false)} />`}
  `;
}

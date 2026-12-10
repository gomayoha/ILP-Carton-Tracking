// A saved slip / transfer / shipment: summary, labels, printouts, Excel, edit, void.

import { html, useState, useRef } from '../../vendor/preact-htm.js';
import { tr } from '../i18n.js';
import { useStore, getRecord, findCarton, voidRecord, restoreRecord, recordsUsingCartonsOf, statusBlockers, markPrinted, toast, docNoTaken, confirmReceipt, clearReceipt, newOpKey } from '../store.js';
import { Icon, Btn, Chip, PageHead, Confirm, Empty, Modal, Field, Input } from '../components.js';
import { CountResult, editDraft } from './record-form.js';
import { typeName, totals, recordCartons, scanGroups, notation, unitLabel, fmtWO, packingRows, movementBlocks, warehouse, hasReceipt, receiptState, expectedCartonIds, pickProgress, supplierStickerRows, supplierEmail, currentStock, qtyText, movementExceptions, repackProblems, missingCartons } from '../model.js';
import { fmtDate, fmtDateTime, fmtNum, fmtDec, num, toTSV, copyText, go } from '../util.js';
import { printChangedLabels, printLabels, printSlip, printPackingList, printPickList, pickListData, labelHTML, printSupplierPack } from '../print.js';
import { parseScan } from '../qr.js';
import { Scanner, feedback } from './scanner.js';
import { downloadQrIn, downloadPackingList, downloadStockRows, downloadLabelList, downloadPickList, stockRows, exceptionText } from '../excel.js';

function LabelPreview({ rec, carton, device }) {
  return html`<div class="label-preview" dangerouslySetInnerHTML=${{ __html: labelHTML(carton, rec, device.labelPreset, { qrMode: device.qrMode, showLogo: device.showLogo }) }}></div>`;
}

// WHICH cartons are not counted (Ms Ly, 10 Dec 2026): one line per item, the carton numbers as on the stickers and
// the quantity. In the receipt window it is live ("Not scanned yet"); on the record page after the receipt ("Missing").
function MissingList({ rec, ids, title, kind = 'warn' }) {
  const { items, cartons } = missingCartons(rec, ids);
  if (!cartons.length) return null;
  return html`<div class=${'banner ' + kind + ' missing-list'}><${Icon} name="alert" /><div><b>${title}: ${cartons.length} ${tr('carton(s)', 'thùng')}</b>
    <ul>${items.map((g) => html`<li><b class="mono">${g.code}</b>${g.ref ? ' · ' + g.ref : ''}${g.desc ? ' · ' + g.desc : ''} — ${g.cartons} ${tr('carton(s)', 'thùng')} · ${qtyText({ [g.unit]: g.qty })}<br /><small>${tr('Carton no.', 'Thùng số')} ${g.nos}</small></li>`)}</ul></div></div>`;
}

// The receiving warehouse counts the cartons against the slip. Scan each label, or tick "all received".
function ReceiptModal({ rec, onClose }) {
  const expected = expectedCartonIds(rec);
  // Scans are kept on the phone while counting, so closing the app does not lose them (review #33).
  // Kept with the scans: how they were taken ("mark all"), the reason and who (review R1). Only IDs that
  // belong to this record now are kept (its lines may have changed since, review R3).
  const keep = `ilp.receipt.${rec.id}`;
  // A draft in the older list-only format cannot say whether cartons were scanned or "marked all": it is
  // not used, the cartons are scanned again (review N5).
  const draft = (() => { try { const d = JSON.parse(localStorage.getItem(keep) || 'null'); return Array.isArray(d) ? {} : d || {}; } catch { return {}; } })();
  const [ids, setIds] = useState(() => new Set([...(rec.receipt?.ids || []), ...(draft.ids || [])].filter((id) => expected.includes(id))));
  const idsRef = useRef(ids);
  const [bulk, setBulk] = useState(!!(rec.receipt?.markedAll || draft.bulk));
  const [by, setBy] = useState(draft.by || rec.receipt?.by || rec.receivedBy || '');
  const [note, setNote] = useState(draft.note ?? rec.receipt?.note ?? '');
  const [log, setLog] = useState([]);
  // This count's intent key, kept with the scans (round 7, N25): confirming the same count again (late answer,
  // reload) is recorded once; a new count after a confirmed one gets a new key.
  const keyRef = useRef(draft.key || newOpKey());
  const busyRef = useRef(false);
  const add = (msg, kind) => setLog((l) => [{ msg, kind }, ...l].slice(0, 20));
  const store_ = (n, more = {}) => { try { localStorage.setItem(keep, JSON.stringify({ ids: [...n], bulk, by, note, key: keyRef.current, ...more })); } catch {} };
  const mark = (cid) => { const n = new Set(idsRef.current); n.add(cid); idsRef.current = n; setIds(n); store_(n); };

  const onCode = (text) => {
    // While the server is answering, the count is frozen: a carton scanned now would be lost when the draft is
    // cleared after the confirmation (round 7, N25).
    if (busyRef.current) { feedback(false); add(tr('Wait: saving the count. Scan again after the answer.', 'Chờ: đang lưu. Quét lại sau khi có kết quả.'), 'warn'); return; }
    const p = parseScan(text);
    if (!p || !p.cartonId) { feedback(false); add(tr('Not a carton label', 'Không phải nhãn thùng'), 'bad'); return; }
    if (!expected.includes(p.cartonId)) { feedback(false); add(`${p.cartonId} — ${tr('not on this slip', 'không có trong phiếu này')}`, 'bad'); return; }
    if (idsRef.current.has(p.cartonId)) { feedback(false); add(`${p.cartonId} — ${tr('already counted', 'đã đếm rồi')}`, 'warn'); return; }
    mark(p.cartonId); feedback(true); add(`${p.cartonId} — ${tr('counted', 'đã đếm')}`, 'good');
  };
  const missing = expected.filter((id) => !ids.has(id)).length;
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (busy) return;
    if (!clean_(by)) { toast(tr('Enter who received the goods.', 'Nhập tên người nhận hàng.'), 'bad'); return; }
    // "Mark all received" without scanning is allowed, but it is recorded as such and needs a reason (review #50).
    if (bulk && !clean_(note)) { toast(tr('Write in the note why the cartons were not scanned.', 'Ghi chú lý do không quét thùng.'), 'bad'); return; }
    // Without a connection nothing is saved and the counted cartons stay on this phone.
    // Cloud: nothing is shown as confirmed and the scans stay on this phone until the SERVER has the receipt
    // (ChatGPT round 6, N25); a refusal or no answer leaves everything as it was, ready to confirm again.
    setBusy(true); busyRef.current = true;
    store_(idsRef.current);
    try { await confirmReceipt(rec.id, { by, ids: [...idsRef.current], note, markedAll: bulk, key: keyRef.current }); }
    catch (e) {
      // The server holds (or is still sending) a DIFFERENT count under this key (ChatGPT round 8, N25): the scans stay,
      // and the next confirm is a separate recount with its own key.
      if (e.recount) { keyRef.current = newOpKey(); store_(idsRef.current); }
      setBusy(false); busyRef.current = false; toast(e.message || String(e), 'bad', 12000); return;
    }
    setBusy(false); busyRef.current = false;
    try { localStorage.removeItem(keep); } catch {}
    toast(missing ? tr(`Receipt confirmed — ${missing} carton(s) missing. The list is on the record.`, `Đã xác nhận — thiếu ${missing} thùng. Danh sách có trên chứng từ.`) : tr('Receipt confirmed.', 'Đã xác nhận nhận hàng.'), missing ? 'warn' : 'ok');
    onClose();
  };
  return html`<${Modal} title=${tr('Confirm receipt', 'Xác nhận nhận hàng')} onClose=${onClose} wide footer=${html`<span class="muted">${busy ? tr('Saving… waiting for the server to accept it', 'Đang lưu… chờ máy chủ chấp nhận') : html`${ids.size} / ${expected.length} ${tr('cartons counted', 'thùng đã đếm')}`}</span><${Btn} onClick=${onClose} disabled=${busy}>${tr('Cancel', 'Hủy')}</${Btn}><${Btn} kind="primary" icon="check" onClick=${confirm} disabled=${busy}>${busy ? tr('Saving…', 'Đang lưu…') : tr('Confirm receipt', 'Xác nhận')}</${Btn}>`}>
    <div class="form-grid">
      <${Field} label=${tr('Received by', 'Người nhận')} required><${Input} value=${by} disabled=${busy} onInput=${(v) => { setBy(v); store_(idsRef.current, { by: v }); }} /></${Field}>
      <${Field} label=${bulk ? tr('Reason for not scanning (required)', 'Lý do không quét (bắt buộc)') : tr('Note (e.g. shortage)', 'Ghi chú (vd: thiếu hàng)')} required=${bulk}><${Input} value=${note} disabled=${busy} onInput=${(v) => { setNote(v); store_(idsRef.current, { note: v }); }} /></${Field}>
    </div>
    <div class="scan-layout in-modal">
      <${Scanner} onCode=${onCode} compact />
      <ul class="scan-log">${log.length ? log.map((l) => html`<li class=${l.kind}><${Icon} name=${l.kind === 'good' ? 'check' : 'alert'} />${l.msg}</li>`) : html`<li class="muted">${tr('Scan each carton you receive. Cartons not scanned are reported as missing.', 'Quét từng thùng nhận được. Thùng chưa quét sẽ được ghi là thiếu.')}</li>`}</ul>
    </div>
    ${ids.size > 0 && !bulk ? html`<${MissingList} rec=${rec} ids=${[...ids]} kind="info" title=${tr('Not scanned yet', 'Chưa quét')} />` : ''}
    ${ids.size === expected.length && expected.length > 0 && !bulk ? html`<p class="pick-ok"><${Icon} name="check" /> ${tr('All cartons scanned: complete.', 'Đã quét đủ tất cả thùng: hàng đủ.')}</p>` : ''}
    ${bulk
      ? html`<p class="bad-text small"><b>${tr('All marked as received WITHOUT scanning.', 'Đã đánh dấu nhận đủ KHÔNG quét.')}</b> ${tr('This is recorded on the receipt. Write the reason in the note.', 'Điều này được ghi lại. Hãy ghi lý do vào ghi chú.')}</p>`
      : html`<${Btn} small disabled=${busy} onClick=${() => { const n = new Set(expected); idsRef.current = n; setIds(n); store_(n, { bulk: true }); setBulk(true); }}>${tr('Mark all received without scanning (needs a reason)', 'Đánh dấu nhận đủ không quét (cần lý do)')}</${Btn}>`}
  </${Modal}>`;
}
const clean_ = (v) => String(v ?? '').trim();

// Purchasing sends the stickers to the supplier (Yohan, 4 Dec 2026): 1) save the sticker pack as PDF,
// 2) copy the ready-made email, attach the PDF, send. The supplier sticks one per carton; we only scan.
function SupplierModal({ rec, cartons, device, whName, onClose }) {
  const rows = supplierStickerRows(rec);
  const mail = supplierEmail(rec, { whName });
  const copy = async (text, what) => { const ok = await copyText(text); toast(ok ? tr(`${what} copied.`, `Đã sao chép ${what.toLowerCase()}.`) : tr('Could not copy', 'Không sao chép được'), ok ? 'ok' : 'bad'); };
  const save = () => { printSupplierPack(rec, cartons, device); markPrinted(rec.id, 'supplierPack'); };
  return html`<${Modal} title=${tr('Send stickers to the supplier', 'Gửi nhãn cho nhà cung cấp')} onClose=${onClose} wide footer=${html`<${Btn} onClick=${onClose}>${tr('Close', 'Đóng')}</${Btn}>`}>
    <p class="muted">${tr('Purchasing emails the stickers with the PO. The supplier prints them and sticks one on each carton before shipping. When the goods arrive, the warehouse only scans.', 'Bộ phận mua hàng gửi nhãn kèm PO. Nhà cung cấp in và dán một nhãn lên mỗi thùng trước khi giao. Khi hàng đến, kho chỉ cần quét.')}</p>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>${tr('Carton no.', 'Số thùng')}</th><th>PO</th><th>${tr('Item code', 'Mã hàng')}</th><th class="r">${tr('Per carton', 'SL/thùng')}</th><th class="r">${tr('Cartons', 'Thùng')}</th><th class="r">${tr('Total', 'Tổng')}</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr><td>${r.cartonNos}</td><td>${r.po}</td><td class="mono">${r.code}</td><td class="r">${fmtNum(r.perCarton || r.odd)}${r.odd && r.perCarton ? ` + ${fmtNum(r.odd)}` : ''}</td><td class="r b">${r.cartons}</td><td class="r">${fmtNum(r.qty)}</td></tr>`)}</tbody>
    </table></div>
    <h4>1 · ${tr('Save the stickers as a PDF', 'Lưu nhãn thành PDF')}</h4>
    <p class="muted small">${tr('In the print window choose “Save as PDF” as the printer. Page 1 tells the supplier what to do; then A4 sheets, 8 stickers per page (105 × 74 mm).', 'Trong cửa sổ in, chọn máy in “Lưu dưới dạng PDF”. Trang 1 hướng dẫn nhà cung cấp; sau đó là giấy A4, 8 nhãn/trang (105 × 74 mm).')}</p>
    <${Btn} kind="primary" icon="printer" onClick=${save}>${tr('Save stickers as PDF', 'Lưu nhãn thành PDF')} (${cartons.length})</${Btn}>
    <h4>2 · ${tr('Email it to the supplier', 'Gửi email cho nhà cung cấp')}</h4>
    <${Field} label=${tr('Subject', 'Tiêu đề')}><input class="input" readOnly value=${mail.subject} /></${Field}>
    <${Field} label=${tr('Message', 'Nội dung')}><textarea class="input" rows="12" readOnly value=${mail.body}></textarea></${Field}>
    <div class="toolbar">
      <${Btn} icon="copy" onClick=${() => copy(mail.subject, tr('Subject', 'Tiêu đề'))}>${tr('Copy subject', 'Sao chép tiêu đề')}</${Btn}>
      <${Btn} kind="primary" icon="copy" onClick=${() => copy(mail.body, tr('Message', 'Nội dung'))}>${tr('Copy message', 'Sao chép nội dung')}</${Btn}>
    </div>
    <p class="muted small">${tr('Attach the PDF, add your name and send it in the same email thread as the PO.', 'Đính kèm file PDF, ký tên và gửi trong cùng luồng email với PO.')}</p>
  </${Modal}>`;
}

// Records that would break if this one were voided / restored (review #17, #19, N10): see statusBlockers.
const blockers = (id, status) => statusBlockers(id, status);

// Field names in the history, in words (what an edit changed).
const FIELD_NAMES = { scans: ['scanned cartons', 'thùng đã quét'], pick: ['pick list', 'danh sách lấy hàng'], lines: ['lines', 'dòng hàng'], remark: ['note', 'ghi chú'], fromWh: ['from', 'từ kho'], toWh: ['to', 'đến kho'], loc: ['shelf', 'kệ'], reqNo: ['GR', 'GR'], docNo: ['document no.', 'số phiếu'], date: ['date', 'ngày'], customer: ['customer', 'khách hàng'], supplier: ['supplier', 'nhà cung cấp'], noteNo: ['PNK / PXK', 'PNK / PXK'], extRef: ['PO', 'PO'] };
const fieldName = (k) => (FIELD_NAMES[k] ? tr(...FIELD_NAMES[k]) : k);

export function RecordView({ id }) {
  const s = useStore();
  const rec = getRecord(id);
  const [confirm, setConfirm] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [showAllCartons, setShowAllCartons] = useState(false);

  if (!rec) {
    return html`<${PageHead} back="#/records" title=${tr('Record not found', 'Không tìm thấy chứng từ')} />
      <${Empty} icon="alert" title=${tr('Not on this device yet', 'Chưa có trên thiết bị này')}>${s.mode === 'cloud' ? tr('If it was just created on another device, wait for sync.', 'Nếu vừa tạo trên thiết bị khác, hãy chờ đồng bộ.') : ''}</${Empty}>`;
  }

  const t = totals(rec);
  const cartons = recordCartons(rec);
  const groups = scanGroups(rec);
  const isShip = rec.type === 'shipment';
  const isIn = rec.type === 'inbound';
  const isPut = rec.type === 'putaway';
  const voided = rec.status === 'void';
  const wh = (code) => { const w = warehouse(s.settings, code); return tr(w.name, w.vi); };
  const rc = hasReceipt(rec) ? receiptState(rec) : null;
  const dupe = !voided && docNoTaken(rec.type, rec.docNo, rec.id);

  const doPrintLabels = (list) => {
    if (!list.length) return;
    printLabels(rec, list, s.device);
    markPrinted(rec.id, 'labels');
  };
  const doPrintDoc = () => {
    if (isShip) printPackingList(rec); else printSlip(rec);
    markPrinted(rec.id, isShip ? 'packingList' : 'slip');
  };
  const copyStock = async () => {
    // Accepted quantities from the whole history (ChatGPT round 6, N23): what the stock screen counts.
    const blocks = stockRows([rec], s.settings, { all: [...s.records.values()] });
    const nc = blocks.exceptions.length;
    const notCounted = nc ? ' ' + tr(`${nc} scan(s) / line(s) NOT counted: see "Stock rows .xlsx" → sheet "Not counted".`, `${nc} lần quét / dòng KHÔNG được tính: xem "Dòng stock .xlsx" → sheet "Not counted".`) : '';
    // No row to copy: the clipboard is left as it was, so an old copy is never pasted as this record (ChatGPT file 26, N30).
    if (!blocks.some((b) => b.rows.length)) return toast(tr('0 rows copied.', 'Đã sao chép 0 dòng.') + (notCounted || ' ' + tr('This record has no stock rows.', 'Chứng từ này không có dòng stock.')), nc ? 'warn' : 'bad', nc ? 12000 : 4000);
    const text = blocks.map((b) => toTSV(b.rows)).join('\r\n');
    const ok = await copyText(text);
    toast(ok ? tr('Rows copied — paste into the stock report sheet (click the first empty cell in column A).', 'Đã sao chép — dán vào sheet stock report (bấm ô trống đầu tiên ở cột A).') + notCounted : tr('Could not copy', 'Không sao chép được'), ok ? (nc ? 'warn' : 'ok') : 'bad', nc ? 12000 : 5000);
  };
  const toggle = (cid) => setSelected((prev) => { const n = new Set(prev); n.has(cid) ? n.delete(cid) : n.add(cid); return n; });

  const shown = showAllCartons ? cartons : cartons.slice(0, 24);
  const head = {
    handoff: tr('Production handoff', 'Phiếu giao nhận thành phẩm'),
    inbound: tr('Supplier receipt', 'Phiếu nhập hàng từ nhà cung cấp'),
    putaway: tr('Put away / move to shelf', 'Xếp hàng lên kệ'),
    transfer: tr('Warehouse transfer', 'Phiếu chuyển kho'),
    shipment: tr('Shipment · packing list', 'Xuất hàng · packing list'),
  }[rec.type];
  const isOpen = !!rec.opening;
  // Raw materials: units whose quantity changed (part given out, or back with what is left) need a new
  // sticker with the same QR. Units used up at Production need none.
  const changed = (rec.issue || rec.ret) && rec.status !== 'void' ? (() => {
    const stock = currentStock([...s.records.values()]);
    return (rec.scans || []).filter((x) => rec.ret || (num(x.full) && num(x.qty) < num(x.full))).map((x) => {
      const f = findCarton(x.cid); const now = stock.find((c) => c.cid === x.cid);
      return f && f.carton && now ? { carton: { ...f.carton, qty: now.qty, isPartial: true, perCarton: '', location: now.loc }, rec: f.rec } : null;
    }).filter(Boolean);
  })() : [];
  const head2 = rec.count ? tr('Stock count', 'Kiểm kê') : rec.issue ? tr('Raw materials issued to Production', 'Xuất nguyên vật liệu cho sản xuất') : rec.ret ? tr('Raw materials returned from Production', 'Nguyên vật liệu trả về từ sản xuất') : isOpen ? tr('Opening stock (existing stock labelled)', 'Tồn đầu kỳ (dán nhãn hàng tồn)') : head;

  return html`
    <${PageHead} back="#/records" eyebrow=${head2} title=${html`<span class="mono-title">${rec.docNo}</span>`}
      sub=${html`${fmtDate(rec.date)} · ${isShip ? html`${rec.customer}${rec.shipTo ? ' → ' + rec.shipTo : ''}` : isOpen ? wh(rec.toWh) : isIn ? html`${rec.supplier} → ${wh(rec.toWh)}` : isPut ? html`${wh(rec.toWh)} · ${tr('location', 'vị trí')} <b class="mono">${rec.loc}</b>` : html`${wh(rec.fromWh)} → ${wh(rec.toWh)}${rec.reqNo ? html` · <b class="mono">${rec.reqNo}</b>` : ''}${rec.approvedBy ? ' · ' + tr('approved by', 'duyệt bởi') + ' ' + rec.approvedBy : ''}`}`}
      actions=${html`
        ${voided ? html`<${Chip} kind="bad" icon="ban">${tr('Voided', 'Đã hủy')}</${Chip}>` : html`<${Chip} kind="good" icon="check">${tr('Active', 'Hiệu lực')}</${Chip}>`}
        ${rc && !voided && (rc.status === 'received'
          ? html`<${Chip} kind=${rc.missing ? 'warn' : 'good'} icon="check">${isOpen ? (rc.missing ? tr(`Stickers checked · ${rc.missing} not found`, `Đã kiểm nhãn · ${rc.missing} không thấy`) : tr('Stickers checked', 'Đã kiểm nhãn')) : rc.missing ? tr(`Received · ${rc.missing} missing`, `Đã nhận · thiếu ${rc.missing}`) : tr('Received', 'Đã nhận')}</${Chip}>`
          : isOpen ? '' : html`<${Chip} kind="info" icon="inbox">${tr('Awaiting warehouse receipt', 'Chờ kho xác nhận')}</${Chip}>`)}
        ${dupe && html`<${Chip} kind="warn" icon="alert">${tr('Duplicate number', 'Trùng số')}</${Chip}>`}`} />

    ${rec._pending && !(rc && rc.status === 'received') && html`<div class="banner warn"><${Icon} name="alert" /><div><b>${tr('A change from this phone is still waiting for the server', 'Một thay đổi từ máy này vẫn đang chờ máy chủ')}</b> ${tr('(e.g. an undone receipt). It is NOT done until the server answers; this page updates by itself.', '(vd: hủy xác nhận nhận hàng). CHƯA xong cho đến khi máy chủ trả lời; trang này tự cập nhật.')}</div></div>`}
    ${rc && rc.status === 'received' && html`<div class=${'banner ' + (rc.missing ? 'warn' : 'info')}><${Icon} name="check" /><div>${tr('Received by', 'Người nhận')} <b>${rc.by}</b> · ${fmtDateTime(rc.at)} — ${rc.counted} / ${rc.expected} ${tr('cartons counted', 'thùng đã đếm')}${rc.missing ? '. ' + (rec.type === 'inbound' ? tr('Missing cartons need a follow-up with the supplier.', 'Thùng thiếu cần làm rõ với nhà cung cấp.') : rec.type === 'transfer' ? tr(`Missing cartons need a follow-up with ${rec.fromWh || 'the sending warehouse'}.`, `Thùng thiếu cần làm rõ với kho ${rec.fromWh || 'gửi'}.`) : tr('Missing cartons need a follow-up with production.', 'Thùng thiếu cần làm rõ với bộ phận sản xuất.')) + ' ' + tr('The counted cartons can be picked; the missing ones stay pending until a recount finds them.', 'Thùng đã đếm được lấy hàng; thùng thiếu chờ đến khi đếm lại tìm thấy.') : ''}${rec.receipt?.markedAll ? html` · <b>${tr('marked without scanning', 'đánh dấu không quét')}</b>` : ''}${rec.receipt?.note ? ' · ' + rec.receipt.note : ''} ${rec._pending ? html` · <b>${tr('not confirmed by the server yet', 'máy chủ chưa xác nhận')}</b>` : ''} <button class="link small" onClick=${async () => { if (s.mode === 'cloud') toast(tr('Saving… waiting for the server to accept it', 'Đang lưu… chờ máy chủ chấp nhận'), 'ok', 20000); try { await clearReceipt(rec.id); toast(tr('Receipt undone.', 'Đã hủy xác nhận.')); } catch (e) { toast(e.message || String(e), 'bad', 10000); } }}>${tr('Undo receipt', 'Hủy xác nhận')}</button></div></div>`}
    ${rc && rc.status === 'received' && rc.missing > 0 && !rec.receipt?.markedAll && html`<${MissingList} rec=${rec} title=${isOpen ? tr('Not found on the shelves', 'Không thấy trên kệ') : tr('Missing cartons', 'Thùng thiếu')} />`}
    ${rec.count && rec.countResult && html`<${CountResult} res=${rec.countResult} />`}
    ${(() => { const d = editDraft(rec.id); return d && html`<div class="banner warn"><${Icon} name="edit" /><div><b>${tr('Unsaved changes on this phone', 'Thay đổi chưa lưu trên máy này')}</b> (${fmtDateTime(d.at)}) — ${tr('they are NOT in the shared database yet.', 'các thay đổi này CHƯA có trong cơ sở dữ liệu chung.')} <a class="link" href=${'#/r/' + rec.id + '/edit'}>${tr('Open them and save', 'Mở và lưu')}</a></div></div>`; })()}
    ${voided && html`<div class="banner bad"><${Icon} name="ban" /><div><b>${tr('Voided', 'Đã hủy')}</b> ${rec.voidedAt ? fmtDateTime(rec.voidedAt) : ''} — ${rec.voidReason}. ${tr('Its labels will show as voided when scanned.', 'Nhãn của chứng từ này sẽ báo đã hủy khi quét.')}</div></div>`}

    <div class="toolbar">
      ${changed.length > 0 && html`<${Btn} kind="primary" icon="printer" onClick=${() => printChangedLabels(changed, s.device)}>${tr(`Print new stickers (${changed.length}, quantity changed)`, `In lại nhãn (${changed.length}, số lượng đã đổi)`)}</${Btn}>`}
      ${rec.ret && !voided && html`<a class="btn secondary" href="#/new/putaway"><${Icon} name="shelf" /><span>${tr('Put them on a shelf', 'Xếp lên kệ')}</span></a>`}
      ${rc && rc.status === 'received' && !rec._pending && !isOpen && !voided && html`<a class="btn secondary" href="#/new/putaway"><${Icon} name="shelf" /><span>${tr('Next: put the cartons on a shelf', 'Tiếp theo: xếp thùng lên kệ')}</span></a>`}
      ${isOpen && !voided && html`<a class="btn primary" href="#/new/count"><${Icon} name="scan" /><span>${tr('Check a shelf (stock count)', 'Kiểm tra kệ (kiểm kê)')}</span></a>`}
      ${rc && !voided && !isOpen && html`<${Btn} kind=${rc.status === 'received' ? '' : 'primary'} icon="scan" onClick=${() => setConfirm('receipt')}>${rc.status === 'received' ? tr('Recount / edit receipt', 'Đếm lại / sửa xác nhận') : tr('Confirm receipt (warehouse)', 'Xác nhận nhận hàng (kho)')}</${Btn}>`}
      ${isIn && !isOpen && cartons.length > 0 && !voided && html`<${Btn} kind=${rc && rc.status === 'received' ? '' : 'primary'} icon="upload" onClick=${() => setConfirm('supplier')}>${tr('Stickers for the supplier', 'Nhãn gửi nhà cung cấp')}</${Btn}>`}
      ${cartons.length > 0 && html`<${Btn} kind="primary" icon="printer" onClick=${() => doPrintLabels(cartons)} disabled=${voided}>${tr('Print all labels', 'In tất cả nhãn')} (${cartons.length})</${Btn}>`}
      ${!isPut && html`<${Btn} icon="file" onClick=${doPrintDoc}>${isShip ? tr('Print packing list', 'In packing list') : tr('Print slip', 'In phiếu')}</${Btn}>`}
      ${isShip && (rec.pick || []).length > 0 && html`<${Btn} icon="printer" onClick=${() => printPickList(rec)}>${tr('Print pick list', 'In danh sách lấy hàng')}</${Btn}>
      <${Btn} icon="download" onClick=${() => downloadPickList(rec, pickListData(rec), wh(rec.fromWh))}>${tr('Pick list .xlsx', 'Danh sách lấy hàng .xlsx')}</${Btn}>`}
      ${isShip && html`<${Btn} icon="download" onClick=${() => downloadPackingList(rec)}>${tr('Packing list .xlsx', 'Packing list .xlsx')}</${Btn}>`}
      ${(isIn || rec.type === 'handoff') && html`<${Btn} icon="download" onClick=${() => downloadQrIn(rec, (warehouse(s.settings, rec.toWh) || {}).name)}>${tr('Received list (QR in) .xlsx', 'Danh sách nhận (QR in) .xlsx')}</${Btn}>`}
      ${!isPut && !isOpen && html`<${Btn} icon="copy" onClick=${copyStock} disabled=${voided}>${tr('Copy rows for stock report', 'Sao chép dòng cho stock report')}</${Btn}>
      <${Btn} icon="download" onClick=${() => downloadStockRows([rec], s.settings, rec.docNo, [...s.records.values()])} disabled=${voided}>${tr('Stock rows .xlsx', 'Dòng stock .xlsx')}</${Btn}>`}
      <span class="toolbar-gap"></span>
      ${!voided && html`<a class="btn secondary" href=${'#/r/' + rec.id + '/edit'}><${Icon} name="edit" /><span>${tr('Edit', 'Sửa')}</span></a>`}
      <a class="btn secondary" href=${'#/new/' + (rec.count ? 'count' : isOpen ? 'opening' : rec.issue ? 'issue' : rec.ret ? 'return' : rec.type) + '?copy=' + rec.id}><${Icon} name="copy" /><span>${tr('Copy as new', 'Sao chép thành mới')}</span></a>
      ${voided
        ? html`<${Btn} icon="undo" onClick=${() => { const dep = blockers(rec.id, 'active'); if (dep.length) { toast(tr(`Cannot restore: ${dep.map((r) => r.docNo).join(', ')} used these cartons since. Void that first, or keep this one void.`, `Không khôi phục được: ${dep.map((r) => r.docNo).join(', ')} đã dùng các thùng này sau đó. Hủy phiếu đó trước, hoặc giữ phiếu này ở trạng thái hủy.`), 'bad', 8000); return; } (async () => { if (s.mode === 'cloud') toast(tr('Saving… waiting for the server to accept it', 'Đang lưu… chờ máy chủ chấp nhận'), 'ok', 20000); try { await restoreRecord(rec.id); toast(tr('Record restored.', 'Đã khôi phục chứng từ.')); } catch (e) { toast(e.message || String(e), 'bad', 8000); } })(); }}>${tr('Restore', 'Khôi phục')}</${Btn}>`
        : html`<${Btn} kind="danger-ghost" icon="ban" onClick=${() => { const dep = blockers(rec.id, 'void'); if (dep.length) { toast(tr(`Cannot void: it is used by ${dep.map((r) => r.docNo).join(', ')}. Void ${dep.length === 1 ? 'that one' : 'those'} first.`, `Không hủy được: phiếu này được dùng bởi ${dep.map((r) => r.docNo).join(', ')}. Hãy hủy ${dep.length === 1 ? 'phiếu đó' : 'các phiếu đó'} trước.`), 'bad', 8000); return; } setConfirm('void'); }}>${tr('Void', 'Hủy phiếu')}</${Btn}>`}
      ${/* No permanent delete (ChatGPT round 6, N21): records are voided and keep their history. */ ''}
    </div>

    ${(rec.pick || []).length > 0 && (() => { const pp = pickProgress(rec); return html`<div class=${'banner ' + (pp.complete ? 'info' : 'warn')}><${Icon} name=${pp.complete ? 'check' : 'alert'} /><div>
      <b>${tr('Pick list', 'Danh sách lấy hàng')}${rec.pickFile ? ' · ' + rec.pickFile : ''}:</b> ${pp.cartons > 0 ? `${pp.gotCartons} / ${pp.cartons} ${tr('cartons', 'thùng')} · ` : `${pp.gotCartons} ${tr('cartons', 'thùng')} · `}${fmtNum(pp.gotQty)} / ${fmtNum(pp.qty)} ${tr('pcs', 'cái')} —
      ${pp.complete ? tr('complete.', 'đã đủ.') : [...pp.rows.filter((r) => r.status !== 'done').map((r) => `${r.code}: ${fmtNum(r.gotQty)} / ${fmtNum(r.qty)}`), ...pp.extra.map((r) => `${r.code}: ${tr('not on the list', 'không có trong DS')}`)].join(' · ')}</div></div>`; })()}
    ${isShip && !voided && repackProblems(rec).length > 0 && html`<div class="banner bad"><${Icon} name="alert" /><div><b>${tr('Repacked goods without source cartons: NOT counted in stock or in the stock rows.', 'Hàng đóng lại không có thùng nguồn: KHÔNG được tính vào tồn kho và dòng stock.')}</b>
      <ul>${repackProblems(rec).map((e) => html`<li>${e}</li>`)}</ul>${tr('Edit this shipment: scan the cartons the goods came from and tick "Repack" on them.', 'Sửa lô xuất này: quét các thùng đã lấy hàng ra và đánh dấu "Đóng lại".')}</div></div>`}
    ${(() => {
      // Scans the stock did not count as recorded (ChatGPT round 6, N23): the same list as the "Not counted"
      // sheet of the stock rows Excel and the red banner. Nothing here goes into the stock report.
      const nc = voided ? [] : movementExceptions([...s.records.values()]).filter((m) => m.rec.id === rec.id);
      if (!nc.length) return '';
      return html`<div class="banner bad"><${Icon} name="alert" /><div><b>${tr('Not counted in stock (and left out of the stock rows):', 'Không được tính vào tồn kho (và không có trong dòng stock):')}</b>
        <ul>${nc.map((m) => html`<li><span class="mono">${m.cid}</span>: ${tr(`${fmtNum(m.tried)} recorded, ${fmtNum(m.accepted)} counted`, `ghi ${fmtNum(m.tried)}, tính ${fmtNum(m.accepted)}`)} — ${exceptionText(m)}</li>`)}</ul>
        ${tr('Check the paper slip and the shelf, then void this record and enter it again correctly.', 'Kiểm tra phiếu giấy và kệ hàng, rồi hủy phiếu này và nhập lại cho đúng.')}</div></div>`;
    })()}
    <div class="kpi-strip">
      <div><small>${tr('Total quantity', 'Tổng số lượng')}</small>${t.unit ? html`<b>${fmtNum(t.qty, t.qty % 1 ? 2 : 0)}</b><span>${unitLabel(t.unit)}</span>` : html`<b class="text">${qtyText(t.byUnit)}</b><span></span>`}</div>
      <div><small>${tr('Cartons', 'Số thùng')}</small><b>${t.cartons}</b><span>${groups.length ? `${t.scanned} ${tr('scanned', 'đã quét')}` : `${cartons.length} ${tr('labels', 'nhãn')}`}</span></div>
      ${isShip || isIn ? html`
        <div><small>${tr('Net weight', 'TL tịnh')}</small><b>${fmtNum(t.nw, 2)}</b><span>kg</span></div>
        <div><small>${tr('Gross weight', 'TL cả bì')}</small><b>${fmtNum(t.gw, 2)}</b><span>kg</span></div>
        <div><small>CBM</small><b>${fmtNum(t.cbm, 3)}</b><span>m³</span></div>` : html`
        <div><small>${tr('Lines', 'Số dòng')}</small><b>${t.lines + groups.length}</b><span>${tr('items', 'mã hàng')}</span></div>
        ${rec.type === 'handoff' ? html`<div><small>${tr('Received by', 'Người nhận')}</small><b class="text">${rec.receivedBy || '—'}</b><span>${[rec.deliveredBy ? tr('from ', 'từ ') + rec.deliveredBy : '', rec.noteNo].filter(Boolean).join(' · ')}</span></div>`
          : rec.issue || rec.ret ? html`<div><small>${rec.issue ? tr('Request no. (GR)', 'Số phiếu yêu cầu (GR)') : tr('GR no. of the issue', 'Số GR của phiếu xuất')}</small><b class="text">${rec.reqNo || '—'}</b><span>${[rec.requestedBy, rec.approvedBy && tr('approved: ', 'duyệt: ') + rec.approvedBy, rec.returnedBy].filter(Boolean).join(' · ')}</span></div>`
          : html`<div><small>PO / PXK / PNK</small><b class="text">${rec.extRef || '—'}</b><span>${[rec.outNoteNo, rec.noteNo].filter(Boolean).join(' · ')}</span></div>`}`}
    </div>

    ${isShip || isIn ? html`<div class="card"><div class="block-title"><h3>${tr('Packing list', 'Packing list')}</h3><span>${isIn ? [rec.extRef, rec.noteNo].filter(Boolean).join(' · ') : tr('Same layout as the paper packing list', 'Giống mẫu packing list giấy')}</span></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Customer PO</th><th>Customer code</th><th>Internal code</th><th>Description</th><th class="c">Carton no</th><th class="r">Order QTY</th><th class="r">UOM</th><th class="r">Qty/UOM</th><th class="r">N.W</th><th class="r">G.W</th><th class="c">L×W×H</th><th class="r">Total N.W</th><th class="r">Total G.W</th><th class="r">CBM</th></tr></thead>
        <tbody>${packingRows(rec).map((r) => html`<tr><td>${r.po}</td><td>${r.ref}</td><td class="mono">${r.code}</td><td>${r.desc}</td><td class="c">${r.cartonNo}</td><td class="r">${fmtNum(r.qty)}</td><td class="r">${r.uoms}</td><td class="r">${r.perUom === '' ? '' : fmtNum(r.perUom)}</td><td class="r">${r.nw === '' ? '' : fmtNum(r.nw, 2)}</td><td class="r">${r.gw === '' ? '' : fmtNum(r.gw, 2)}</td><td class="c">${r.l ? `${fmtDec(r.l, 1)}×${fmtDec(r.w, 1)}×${fmtDec(r.h, 1)}` : ''}</td><td class="r">${r.tnw === '' ? '' : fmtNum(r.tnw, 2)}</td><td class="r">${r.tgw === '' ? '' : fmtNum(r.tgw, 2)}</td><td class="r">${r.cbm === '' ? '' : fmtNum(r.cbm, 3)}</td></tr>`)}</tbody>
        <tfoot><tr><td colspan="5" class="r">TOTAL</td><td class="r">${fmtNum(t.qty)}</td><td class="r">${t.cartons}</td><td></td><td></td><td></td><td></td><td class="r">${fmtNum(t.nw, 2)}</td><td class="r">${fmtNum(t.gw, 2)}</td><td class="r">${fmtNum(t.cbm, 3)}</td></tr></tfoot>
      </table></div></div>`
    : (rec.lines || []).length > 0 && html`<div class="card"><div class="block-title"><h3>${tr('Items', 'Mã hàng')}</h3></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>#</th><th>${tr('Item code', 'Mã hàng')}</th><th>${tr('Customer ref', 'Mã KH')}</th><th>${tr('Description', 'Tên hàng')}</th>
          ${rec.type === 'handoff' && html`<th class="r">${tr('Requested', 'SL Y/C')}</th>`}<th class="r">${tr('Quantity', 'Số lượng')}</th><th>${tr('Unit', 'ĐVT')}</th><th>${tr('Cartons', 'Số thùng')}</th>${rec.type === 'handoff' && html`<th>WO</th>`}</tr></thead>
        <tbody>${rec.lines.map((l, i) => html`<tr><td>${i + 1}</td><td class="mono">${l.code}</td><td>${l.ref}</td><td>${l.desc}</td>
          ${rec.type === 'handoff' && html`<td class="r">${l.reqQty ? fmtNum(num(l.reqQty)) : ''}</td>`}<td class="r b">${fmtNum(num(l.qty), num(l.qty) % 1 ? 2 : 0)}</td><td>${unitLabel(l.unit)}</td><td>${notation(l.qty, l.ppc) || '—'}</td>${rec.type === 'handoff' && html`<td>${fmtWO(l.wo)}</td>`}</tr>`)}</tbody>
      </table></div></div>`}

    ${groups.length > 0 && html`<div class="card"><div class="block-title"><h3>${tr('Scanned cartons', 'Thùng đã quét')}</h3><span>${t.scanned} ${tr('cartons', 'thùng')}</span></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th>${tr('Item code', 'Mã hàng')}</th><th>${tr('Customer ref', 'Mã KH')}</th><th>${tr('Description', 'Tên hàng')}</th><th class="r">${tr('Cartons', 'Thùng')}</th><th class="r">${tr('Per carton', 'SL/thùng')}</th><th class="r">${tr('Total', 'Tổng')}</th></tr></thead>
        <tbody>${groups.map((g) => html`<tr><td class="mono">${g.code}</td><td>${g.ref}</td><td>${g.desc}</td><td class="r">${g.cartons}</td><td class="r">${fmtNum(g.qtyPer)}</td><td class="r b">${fmtNum(g.qty)}</td></tr>`)}</tbody>
      </table></div></div>`}

    ${isShip && (rec.scans || []).some((x) => x.repack) && html`<div class="card"><div class="block-title"><h3>${tr('Repacked from', 'Đóng lại từ')}</h3><span>${tr('each new carton and the scanned cartons its pieces came from (taken out of stock once, there)', 'mỗi thùng mới và các thùng đã quét lấy hàng (chỉ trừ tồn kho một lần, ở đó)')}</span></div>
      <div class="table-wrap"><table class="data"><thead><tr><th>${tr('New carton', 'Thùng mới')}</th><th>${tr('Item', 'Mã hàng')}</th><th class="r">${tr('Qty', 'SL')}</th><th>${tr('From (scanned carton: qty)', 'Từ (thùng đã quét: SL)')}</th></tr></thead>
      <tbody>${cartons.map((c) => html`<tr><td>${c.n}/${c.of} <small class="mono muted">${c.id}</small></td><td class="mono">${c.code}</td><td class="r">${fmtNum(c.qty)}</td><td>${(c.from || []).length ? c.from.map((f) => html`<a class="link mono" href=${'#/c/' + f.cid}>${f.cid}</a>: ${fmtNum(f.qty)} `) : html`<span class="bad-text">${tr('none', 'không có')}</span>`}</td></tr>`)}</tbody></table></div></div>`}

    ${cartons.length > 0 && html`<div class="card">
      <div class="block-title"><h3>${tr('Carton labels', 'Nhãn thùng')}</h3>
        <span>${rec.printed?.labels ? tr(`Printed ${rec.printed.labels}×`, `Đã in ${rec.printed.labels} lần`) : tr('Not printed yet', 'Chưa in')}</span></div>
      <div class="labels-area">
        <div class="label-preview-wrap"><${LabelPreview} rec=${rec} carton=${cartons[0]} device=${s.device} />
          <small class="muted">${tr('Preview of label 1 — size and QR type are set in Settings.', 'Xem trước nhãn 1 — khổ nhãn và loại QR chỉnh trong Cài đặt.')}</small></div>
        <div class="carton-pick">
          <div class="carton-grid">${shown.map((c) => html`<label class=${'carton-chip ' + (selected.has(c.id) ? 'on' : '')}>
            <input type="checkbox" checked=${selected.has(c.id)} onChange=${() => toggle(c.id)} />
            <b>${c.n}/${c.of}</b><span class="mono">${c.code.slice(-8)}</span><span>${fmtNum(c.qty)}${c.isPartial ? ' ◐' : ''}</span></label>`)}</div>
          ${cartons.length > 24 && html`<button class="link small" onClick=${() => setShowAllCartons(!showAllCartons)}>${showAllCartons ? tr('Show fewer', 'Thu gọn') : tr(`Show all ${cartons.length}`, `Xem tất cả ${cartons.length}`)}</button>`}
          <div class="carton-actions">
            <${Btn} small icon="printer" disabled=${!selected.size || voided} onClick=${() => doPrintLabels(cartons.filter((c) => selected.has(c.id)))}>${tr('Print selected', 'In nhãn đã chọn')} (${selected.size})</${Btn}>
            <${Btn} small onClick=${() => setSelected(new Set(cartons.map((c) => c.id)))}>${tr('Select all', 'Chọn tất cả')}</${Btn}>
            ${selected.size > 0 && html`<${Btn} small onClick=${() => setSelected(new Set())}>${tr('Clear', 'Bỏ chọn')}</${Btn}>`}
            <${Btn} small icon="download" onClick=${() => downloadLabelList(rec)}>${tr('Carton list .csv', 'Danh sách thùng .csv')}</${Btn}>
          </div>
        </div>
      </div>
    </div>`}

    <div class="grid-2 block">
      ${rec.note && html`<div class="card soft"><h4>${tr('Note', 'Ghi chú')}</h4><p class="prose">${rec.note}</p></div>`}
      <div class="card soft"><h4>${tr('History', 'Lịch sử')}</h4>
        <ul class="history">${(rec.history || []).slice().reverse().map((h) => html`<li><b>${({ created: tr('Created', 'Tạo'), edited: tr('Edited', 'Sửa'), voided: tr('Voided', 'Hủy'), restored: tr('Restored', 'Khôi phục'), printed: tr('Printed', 'In'), received: tr('Receipt confirmed', 'Xác nhận nhận hàng'), 'receipt-cleared': tr('Receipt undone', 'Hủy xác nhận nhận hàng') })[h.action] || h.action}</b> · ${fmtDateTime(h.at)}${h.by ? ' · ' + h.by : ''}${h.device ? ' · ' + h.device : ''}${h.amounts && h.amounts.length ? html`<span class="muted small"> · ${h.amounts.join('; ')}</span>` : ''}${h.fields && h.fields.length ? html`<span class="muted small"> · ${tr('changed', 'đã sửa')}: ${h.fields.map(fieldName).join(', ')}</span>` : ''}</li>`)}</ul>
      </div>
    </div>

    ${confirm === 'receipt' && html`<${ReceiptModal} rec=${rec} onClose=${() => setConfirm(null)} />`}
    ${confirm === 'supplier' && html`<${SupplierModal} rec=${rec} cartons=${cartons} device=${s.device} whName=${wh(rec.toWh)} onClose=${() => setConfirm(null)} />`}
    ${confirm === 'void' && html`<${Confirm} title=${tr('Void this record?', 'Hủy chứng từ này?')} danger withReason confirmLabel=${tr('Void record', 'Hủy chứng từ')}
      message=${tr('The record stays in the system marked VOID (nothing is deleted). Its carton labels will show as voided when scanned. You can restore it later.', 'Chứng từ vẫn được giữ lại và đánh dấu ĐÃ HỦY (không xóa). Nhãn thùng sẽ báo đã hủy khi quét. Có thể khôi phục sau.')}
      onConfirm=${async (reason) => { if (s.mode === 'cloud') toast(tr('Saving… waiting for the server to accept it', 'Đang lưu… chờ máy chủ chấp nhận'), 'ok', 20000); try { await voidRecord(rec.id, reason); toast(tr('Record voided.', 'Đã hủy chứng từ.')); } catch (e) { toast(e.message || String(e), 'bad', 8000); } }} onClose=${() => setConfirm(null)} />`}
  `;
}

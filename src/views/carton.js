// What a scanned carton is, where it came from and where it went.

import { html } from '../../vendor/preact-htm.js';
import { tr } from '../i18n.js';
import { useStore, PRACTICE, findCarton, cartonMovements, cartonLocation, getRecord } from '../store.js';
import { Icon, Btn, Chip, PageHead, Empty } from '../components.js';
import { typeName, unitLabel, fmtWO, warehouse, currentStock, movementExceptions } from '../model.js';
import { exceptionText } from '../excel.js';
import { fmtDate, fmtNum, fmtDec, num } from '../util.js';
import { printLabels } from '../print.js';

export function CartonResult({ cid, compact }) {
  const s = useStore();
  const found = findCarton(cid);
  if (!found || !found.carton) {
    const rec = found?.rec || getRecord(String(cid).split('-')[0]);
    return html`<div class="card result bad">
      <div class="result-head"><${Icon} name="alert" size="28" /><div>
        <h3>${rec ? tr('This carton is no longer on its record', 'Thùng này không còn trong chứng từ') : tr('Carton not found', 'Không tìm thấy thùng')}</h3>
        <p class="muted">${rec
          ? tr(`Record ${rec.docNo} was edited after the label was printed (carton count changed). Reprint the labels for that record.`, `Chứng từ ${rec.docNo} đã được sửa sau khi in nhãn (thay đổi số thùng). Hãy in lại nhãn của chứng từ này.`)
          : PRACTICE
            ? tr('Practice mode keeps its data on each device separately, so a carton made on another phone or computer is not here. Make the receipt on this device, or leave practice mode to use the shared database.', 'Chế độ tập dùng lưu dữ liệu riêng trên từng thiết bị, nên thùng tạo trên điện thoại hoặc máy tính khác không có ở đây. Hãy tạo phiếu nhận trên thiết bị này, hoặc thoát chế độ tập để dùng dữ liệu chung.')
          : s.mode === 'cloud' && !s.sync.synced
            ? tr('Still downloading records — wait a moment and scan again.', 'Đang tải dữ liệu — chờ một chút rồi quét lại.')
            : tr('No record has this carton ID. If it was created on another device, check that device is online so it can sync.', 'Không có chứng từ nào chứa mã thùng này. Nếu được tạo trên thiết bị khác, hãy kiểm tra thiết bị đó đã có mạng để đồng bộ.')}</p>
        <p class="mono small">${cid}</p>
        ${rec && html`<a class="link" href=${'#/r/' + rec.id}>${tr('Open record', 'Mở chứng từ')} ${rec.docNo} →</a>`}
      </div></div>
    </div>`;
  }
  const { carton: c0, rec } = found;
  // An opened carton (pieces taken on a shipment) keeps its QR; show and reprint what is left in it.
  const now = currentStock([...s.records.values()], { withUsed: true }).find((x) => x.cid === cid);
  const opened = !!(now && now.opened);
  // The sticker shows where the carton is now (a unit back from Production has no shelf until put away).
  const c = opened ? { ...c0, qty: now.qty, isPartial: true, perCarton: '', location: now.loc } : now ? { ...c0, location: now.loc } : c0;
  const moves = cartonMovements(cid);
  // The history shows what the stock counted, with what was tried but not counted (ChatGPT round 6, N23).
  // Per record: what it tried to move of this carton and what the stock counted (a record may hold the carton twice).
  const exc = new Map();
  for (const x of movementExceptions([...s.records.values()])) {
    if (x.cid !== cid) continue;
    const o = exc.get(x.rec.id);
    exc.set(x.rec.id, o ? { ...o, tried: o.tried + x.tried, accepted: o.accepted + x.accepted } : x);
  }
  const notCounted = (m) => { const x = exc.get(m.id); return x ? html`<small class="bad-text"> · ${tr(`NOT counted: ${fmtNum(x.tried - x.accepted)} of ${fmtNum(x.tried)}`, `KHÔNG tính: ${fmtNum(x.tried - x.accepted)} / ${fmtNum(x.tried)}`)} (${exceptionText(x)})</small>` : ''; };
  const loc = cartonLocation(cid);
  const wh = (code) => { const w = warehouse(s.settings, code); return tr(w.name, w.vi); };
  const voided = rec.status === 'void';
  const status = voided
    ? html`<${Chip} kind="bad" icon="ban">${tr('Record voided', 'Chứng từ đã hủy')}</${Chip}>`
    : loc?.shipped
      ? html`<${Chip} kind="info" icon="truck">${tr('Shipped', 'Đã xuất')} · ${loc.rec.docNo}</${Chip}>`
      : now?.used
      ? html`<${Chip} kind="info" icon="swap">${tr('Given to Production', 'Đã giao sản xuất')}${now.used.req ? ' · ' + now.used.req : ''}</${Chip}>`
      : loc?.notInStock
      ? html`<${Chip} kind="warn" icon="alert">${tr('Not in stock yet (not received)', 'Chưa có trong kho (chưa nhận)')}</${Chip}>`
      : html`<${Chip} kind="good" icon="check" cls="wrap">${tr('In', 'Tại')} ${wh(loc?.wh)}${loc?.loc ? ' · ' + loc.loc : ''}${loc?.opened ? ' · ' + tr('opened', 'đã mở') : ''}</${Chip}>`;

  return html`<div class=${'card result ' + (voided ? 'void' : '')}>
    <div class="result-head">
      <div class="result-ctn"><span>${rec.type === 'shipment' ? 'CARTON' : tr('CARTON', 'THÙNG')}</span><b>${c.n}<i>/${c.of}</i></b></div>
      <div class="result-main">
        ${status}
        <h3 class="mono">${c.code}</h3>
        <p><b>${c.ref || '—'}</b>${c.desc ? ' · ' + c.desc : ''}</p>
        <p class="result-qty">${fmtNum(c.qty, c.qty % 1 ? 2 : 0)} <small>${unitLabel(c.unit)}</small>${opened ? html` <${Chip} kind="warn">${tr(`Opened · was ${fmtNum(c0.qty)}`, `Đã mở · ban đầu ${fmtNum(c0.qty)}`)}</${Chip}>` : c.isPartial ? html` <${Chip} kind="warn">${tr('Partial carton', 'Thùng lẻ')}</${Chip}>` : ''}</p>
      </div>
    </div>
    <dl class="kv">
      <div><dt>${rec.type === 'shipment' ? tr('Packing list', 'Packing list') : tr('Slip no.', 'Số phiếu')}</dt><dd><a class="link" href=${'#/r/' + rec.id}>${rec.docNo}</a></dd></div>
      <div><dt>${tr('Date', 'Ngày')}</dt><dd>${fmtDate(rec.date)}</dd></div>
      ${c.wo && html`<div><dt>${tr('Work order', 'Lệnh SX')}</dt><dd>${fmtWO(c.wo)}</dd></div>`}
      ${c.po && html`<div><dt>Customer PO</dt><dd>${c.po}</dd></div>`}
      ${rec.type === 'shipment' && html`<div><dt>${tr('Customer', 'Khách hàng')}</dt><dd>${rec.customer}</dd></div>`}
      ${rec.type === 'inbound' && html`<div><dt>${tr('Supplier', 'Nhà cung cấp')}</dt><dd>${rec.supplier}</dd></div>`}
      ${c.pallet && html`<div><dt>Pallet</dt><dd>${c.pallet}</dd></div>`}
      ${rec.type === 'shipment' && (c.from || []).length > 0 && html`<div><dt>${tr('Packed from', 'Đóng từ')}</dt><dd>${c.from.map((f) => html`<a class="link mono" href=${'#/c/' + f.cid}>${f.cid}</a> (${fmtNum(f.qty)}) `)}</dd></div>`}
      ${now && !now.used ? html`<div><dt>${tr('Location now', 'Vị trí hiện tại')}</dt><dd>${now.loc || html`<span class="muted">${tr('no shelf yet: put it away', 'chưa có kệ: hãy xếp kệ')}</span>`}</dd></div>`
        : c.location && html`<div><dt>${tr('Location', 'Vị trí')}</dt><dd>${c.location}</dd></div>`}
      ${c.entity && html`<div><dt>${tr('Entity', 'Công ty')}</dt><dd>${c.entity}</dd></div>`}
      ${(rec.type === 'shipment' || rec.type === 'inbound') && (num(c.nw) > 0 || num(c.gw) > 0) ? html`<div><dt>N.W / G.W</dt><dd>${fmtDec(c.nw, 2)} / ${fmtDec(c.gw, 2)} kg</dd></div>` : ''}
      <div><dt>${tr('Carton ID', 'Mã thùng')}</dt><dd class="mono">${c.id}</dd></div>
    </dl>
    ${!compact && html`<div class="timeline">
      <h4>${tr('History', 'Lịch sử')}</h4>
      <ol>
        <li><span class="dot good"></span><div><b>${rec.type === 'shipment' ? tr('Packed for shipment', 'Đóng gói xuất hàng') : tr('Labelled', 'Dán nhãn')} — ${typeName(rec.type)}</b>
          <small>${fmtDate(rec.date)} · ${rec.docNo}${rec.type === 'inbound' ? ` · ${rec.supplier} → ${rec.toWh}` : rec.type !== 'shipment' ? ` · ${rec.fromWh} → ${rec.toWh}` : ` · ${rec.customer}`}</small></div></li>
        ${moves.map((m) => html`<li><span class=${'dot ' + (m.type === 'shipment' ? 'info' : 'good')}></span><div>
          <b>${m.type === 'shipment' ? (() => { const sc = (m.scans || []).find((x) => x.cid === cid); return sc && num(sc.full) && num(sc.qty) < num(sc.full) ? tr(`${fmtNum(sc.qty)} pcs taken`, `Lấy ra ${fmtNum(sc.qty)}`) : tr('Shipped', 'Đã xuất hàng'); })() : m.type === 'putaway' ? (m.count ? tr(`Counted on shelf ${m.loc}`, `Kiểm kê trên kệ ${m.loc}`) : tr(`Put on shelf ${m.loc}`, `Xếp lên kệ ${m.loc}`)) : m.issue ? (() => { const sc = (m.scans || []).find((x) => x.cid === cid); return sc && num(sc.full) && num(sc.qty) < num(sc.full) ? tr(`${fmtNum(sc.qty)} to Production${m.reqNo ? ' (' + m.reqNo + ')' : ''}`, `${fmtNum(sc.qty)} cho sản xuất${m.reqNo ? ' (' + m.reqNo + ')' : ''}`) : tr(`To Production${m.reqNo ? ' (' + m.reqNo + ')' : ''}`, `Cho sản xuất${m.reqNo ? ' (' + m.reqNo + ')' : ''}`); })()
            : m.ret ? (() => { const sc = (m.scans || []).find((x) => x.cid === cid); return tr(`Back from Production: ${fmtNum(sc ? sc.qty : 0)}`, `Trả về từ sản xuất: ${fmtNum(sc ? sc.qty : 0)}`); })()
            : tr('Transferred', 'Đã chuyển kho')} — <a class="link" href=${'#/r/' + m.id}>${m.docNo}</a></b>${notCounted(m)}
          <small>${fmtDate(m.date)} · ${m.type === 'shipment' ? m.customer : m.type === 'putaway' ? m.toWh : `${m.fromWh} → ${m.toWh}`}</small></div></li>`)}
      </ol>
    </div>`}
    <div class="result-actions">
      <${Btn} icon="printer" onClick=${() => printLabels(rec, [c], s.device)}>${opened ? tr(`Reprint label (${fmtNum(c.qty)} left, same QR)`, `In lại nhãn (còn ${fmtNum(c.qty)}, giữ QR)`) : tr('Reprint label', 'In lại nhãn')}</${Btn}>
      <a class="btn secondary" href=${'#/r/' + rec.id}><${Icon} name="file" /><span>${tr('Open record', 'Mở chứng từ')}</span></a>
    </div>
  </div>`;
}

export function CartonPage({ cid }) {
  return html`
    <${PageHead} back="#/scan" eyebrow=${tr('Carton', 'Thùng hàng')} title=${tr('Carton details', 'Thông tin thùng')} />
    <${CartonResult} cid=${cid} />
    <p class="center"><a class="btn primary" href="#/scan"><${Icon} name="scan" /><span>${tr('Scan another', 'Quét thùng khác')}</span></a></p>
  `;
}

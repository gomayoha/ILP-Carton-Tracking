import { html } from '../../vendor/preact-htm.js';
import { tr } from '../i18n.js';
import { useStore, recordsList, saveRecord, saveItem, rowToItem, toast, PRACTICE, saveChecks, conflicts } from '../store.js';
import { Icon, Btn, Chip } from '../components.js';
import { totals, typeShort, split, recKind, qtyText, hasReceipt, receiptState } from '../model.js';
import { today, addDays, fmtDate, fmtNum } from '../util.js';
import { DEMO_ITEMS, DEMO_FIRST, sampleRecords } from '../sample.js';

function weekStart() {
  const d = new Date();
  const day = (d.getDay() + 6) % 7; // Monday = 0
  return addDays(today(), -day);
}

export function RecordRow({ r }) {
  const t = totals(r);
  const icon = { handoff: 'inbox', transfer: 'swap', shipment: 'truck' }[r.type];
  return html`<a class=${'rec-row ' + (r.status === 'void' ? 'void' : '')} href=${'#/r/' + r.id}>
    <span class=${'rec-ico t-' + r.type}><${Icon} name=${icon} /></span>
    <span class="rec-main">
      <b>${r.docNo || '—'}</b>
      <small>${typeShort(recKind(r))} · ${fmtDate(r.date)}${r.customer ? ' · ' + r.customer : ''}${r.type === 'inbound' ? ` · ${r.supplier || ''} → ${r.toWh}` : r.type !== 'shipment' && r.fromWh ? ` · ${r.fromWh} → ${r.toWh}` : ''}</small>
    </span>
    <span class="rec-nums">
      <b>${qtyText(t.byUnit)}</b><small>${t.cartons} ${tr('ctns', 'thùng')}</small>
    </span>
    ${r.status === 'void' && html`<${Chip} kind="idle" icon="ban">${tr('Void', 'Đã hủy')}</${Chip}>`}
  </a>`;
}

export function Home() {
  const s = useStore();
  const all = recordsList().filter((r) => r.status !== 'void');
  const ws = weekStart();
  const t0 = today();
  const week = all.filter((r) => r.date >= ws && r.date <= t0);
  const sum = (list, f) => list.reduce((a, r) => a + f(r), 0);
  // Labels the records make (from their lines). Not "labelled": printing and sticking are not checked here (round 8).
  const labelled = (list) => sum(list, (r) => (r.lines || []).reduce((a, l) => a + split(l.qty, l.ppc).count, 0));
  const scanned = (list) => sum(list, (r) => (r.scans || []).length);
  const todayList = all.filter((r) => r.date === t0);
  const weekLabelled = labelled(week);
  const recent = recordsList().slice(0, 6);

  // Receipts: confirmed (all cartons counted), awaiting the warehouse, or confirmed with cartons missing.
  const rcs = all.filter((r) => hasReceipt(r) && !r.opening).map((r) => ({ r, st: receiptState(r) }));
  const awaiting = rcs.filter((x) => x.st.status === 'pending');
  const short = rcs.filter((x) => x.st.status === 'received' && x.st.missing > 0);
  const confirmed = rcs.filter((x) => x.st.status === 'received' && !x.st.missing);
  const problems = conflicts();

  // The demo goes through the same checks as a record saved from the form (ChatGPT round 8, N28).
  const loadSample = async () => {
    for (const r of DEMO_ITEMS) { const it = rowToItem(r); if (!s.items.has(it.code)) saveItem(it); }
    try { for (const r of sampleRecords()) if (!s.records.has(r.id)) await saveRecord(r, 'created', { check: (c) => saveChecks(c) }); } catch (e) { toast(e.message || String(e), 'bad', 8000); return; }
    toast(tr('Demo loaded: one handoff, a put-away on A.1.1, a transfer to PACK and a shipment of 360 (60 of it repacked). Open a carton to follow it.', 'Đã tải dữ liệu mẫu: một phiếu giao nhận, xếp kệ A.1.1, chuyển sang PACK và một lô xuất 360 (60 đóng lại thùng mới). Mở một thùng để theo dõi.'), 'ok', 8000);
  };
  const quick = [
    ['#/scan', 'scan', tr('Find a carton', 'Tìm thùng'), true],
    ['#/new/inbound', 'upload', tr('Receive', 'Nhập hàng'), false],
    ['#/new/transfer', 'swap', tr('Move', 'Chuyển kho'), false],
    ['#/new/shipment', 'truck', tr('Ship', 'Xuất hàng'), false],
  ];

  return html`
    ${/* The worker's first screen: the four everyday actions first (ChatGPT round 8). */ ''}
    <nav class="quick" aria-label=${tr('Everyday actions', 'Thao tác hằng ngày')}>
      ${quick.map(([href, icon, label, big]) => html`<a class=${'quick-a' + (big ? ' big' : '')} href=${href}><${Icon} name=${icon} /><b>${label}</b></a>`)}
    </nav>
    ${/* One practice indicator only (the black strip on top); this line just offers the demo. */ ''}
    ${s.mode === 'local' && !s.records.has(DEMO_FIRST) && html`<p class="demo-line"><${Icon} name="info" /><span>${PRACTICE
      ? tr('A ready-made story to try: one carton from production to the customer.', 'Câu chuyện mẫu để thử: một thùng từ sản xuất đến khách hàng.')
      : tr('Demo mode: data stays in this browser until Firebase is connected (docs/SETUP.md).', 'Chế độ thử: dữ liệu chỉ ở trình duyệt này cho đến khi kết nối Firebase (docs/SETUP.md).')}</span>
      <${Btn} small icon="sparkle" onClick=${loadSample}>${tr('Load the demo story', 'Tải câu chuyện mẫu')}</${Btn}></p>`}

    <section class="hero">
      <div>
        <p class="eyebrow">${tr('Carton QR tracking · Idea L Pack', 'Theo dõi thùng bằng QR · Idea L Pack')}</p>
        <h1>${tr('Every carton, one scan away.', 'Mỗi thùng hàng, chỉ một lần quét.')}</h1>
        <p class="hero-sub">${tr('Record production handoffs, transfers between warehouses and shipments. Every carton gets a QR label that anyone can scan to see what is inside and where it has been.',
          'Ghi nhận giao nhận thành phẩm, chuyển kho và xuất hàng. Mỗi thùng có nhãn QR — quét để biết bên trong có gì và đã đi đâu.')}</p>
      </div>
      <aside class="headline-card">
        <span class="eyebrow">${tr('This week', 'Tuần này')}</span>
        <div class="headline-value">${fmtNum(weekLabelled)}</div>
        <p class="headline-label">${tr('cartons on records since Monday (labels to print)', 'thùng trên chứng từ từ thứ Hai (nhãn cần in)')}</p>
        <div class="headline-mini">
          <div><b>${week.filter((r) => r.type === 'handoff').length}</b><small>${tr('handoff slips', 'phiếu giao nhận')}</small></div>
          <div><b>${week.filter((r) => r.type === 'transfer').length}</b><small>${tr('transfers', 'lần chuyển kho')}</small></div>
          <div><b>${week.filter((r) => r.type === 'shipment').length}</b><small>${tr('shipments', 'lô xuất hàng')}</small></div>
        </div>
      </aside>
    </section>

    ${/* What the manager must act on: receipts by state and unresolved stock problems, kept apart (round 8). */ ''}
    <section class="status-row">
      <a class="status-box" href="#/records"><b>${confirmed.length}</b><span>${tr('receipts confirmed', 'phiếu đã xác nhận nhận')}</span></a>
      <a class=${'status-box' + (awaiting.length ? ' warn' : '')} href=${awaiting.length ? '#/r/' + awaiting[0].r.id : '#/records'}><b>${awaiting.length}</b><span>${tr('awaiting receipt: their cartons cannot be picked yet', 'chờ xác nhận nhận: chưa được lấy hàng')}</span></a>
      <a class=${'status-box' + (short.length ? ' warn' : '')} href=${short.length ? '#/r/' + short[0].r.id : '#/records'}><b>${short.length}</b><span>${tr('confirmed with cartons missing: counted ones can be picked, missing ones stay pending', 'đã xác nhận nhưng thiếu thùng: thùng đã đếm được lấy, thùng thiếu chờ')}</span></a>
      <a class=${'status-box' + (problems.length ? ' bad' : '')} href=${problems.length ? '#/r/' + problems[0].rec.id : '#/stock'}><b>${problems.length}</b><span>${tr('unresolved stock problems', 'lỗi tồn kho chưa xử lý')}</span></a>
    </section>

    <div class="block-title all-tasks"><h3>${tr('All tasks', 'Tất cả thao tác')}</h3></div>
    <section class="actions-grid">
      <a class="action" href="#/new/handoff"><${Icon} name="inbox" /><b>${tr('Production handoff', 'Giao nhận thành phẩm')}</b><small>${tr('PRO → WH slip + carton labels', 'Phiếu PRO → Kho + nhãn thùng')}</small></a>
      <a class="action" href="#/new/inbound"><${Icon} name="upload" /><b>${tr('Supplier receipt', 'Nhập hàng NCC')}</b><small>${tr('Supplier packing list → carton labels', 'Packing list NCC → nhãn thùng')}</small></a>
      <a class="action" href="#/new/putaway"><${Icon} name="shelf" /><b>${tr('Put away', 'Xếp kệ')}</b><small>${tr('Scan shelf, then cartons · stock by location', 'Quét kệ, rồi quét thùng · tồn theo vị trí')}</small></a>
      <a class="action" href="#/new/transfer"><${Icon} name="swap" /><b>${tr('Warehouse transfer', 'Chuyển kho')}</b><small>${tr('Scan cartons from one warehouse to another', 'Quét thùng chuyển giữa các kho')}</small></a>
      <a class="action" href="#/new/shipment"><${Icon} name="truck" /><b>${tr('Shipment', 'Xuất hàng')}</b><small>${tr('Scan cartons out · packing list', 'Quét thùng xuất · packing list')}</small></a>
      <a class="action" href="#/new/issue"><${Icon} name="swap" /><b>${tr('Raw materials to Production', 'Xuất NVL cho sản xuất')}</b><small>${tr('Scan with the request no. (GR) · leftovers back', 'Quét theo số phiếu yêu cầu (GR) · nhận lại hàng thừa')}</small></a>
      <a class="action" href="#/new/count"><${Icon} name="scan" /><b>${tr('Stock count', 'Kiểm kê')}</b><small>${tr('Scan a shelf · missing, extra, wrong shelf', 'Quét kệ · thiếu, thừa, sai kệ')}</small></a>
      <a class="action" href="#/stock"><${Icon} name="shelf" /><b>${tr('Stock', 'Tồn kho')}</b><small>${tr('By shelf · shelf labels · Excel', 'Theo kệ · nhãn kệ · Excel')}</small></a>
    </section>

    <section class="grid-2 block">
      <div class="card">
        <div class="block-title"><h3>${tr('Recent', 'Gần đây')}</h3><a class="link" href="#/records">${tr('All records', 'Tất cả chứng từ')} →</a></div>
        ${recent.length ? html`<div class="rec-list">${recent.map((r) => html`<${RecordRow} r=${r} />`)}</div>`
          : html`<p class="muted">${tr('Nothing recorded yet. Start with a production handoff.', 'Chưa có dữ liệu. Hãy bắt đầu với phiếu giao nhận thành phẩm.')}</p>`}
      </div>
      <div class="card soft">
        <div class="block-title"><h3>${tr('Today', 'Hôm nay')}</h3><span>${fmtDate(t0)}</span></div>
        <div class="mini-stats">
          <div><b>${fmtNum(labelled(todayList))}</b><span>${tr('cartons on records', 'thùng trên chứng từ')}</span></div>
          <div><b>${fmtNum(scanned(todayList))}</b><span>${tr('cartons scanned', 'thùng đã quét')}</span></div>
          <div><b>${fmtNum(sum(todayList.filter((r) => r.type === 'handoff'), (r) => totals(r).qty))}</b><span>${tr('pcs on handoff slips', 'sp trên phiếu giao nhận')}</span></div>
        </div>
        <p class="muted small">${s.items.size ? tr(`${fmtNum(s.items.size)} items in the item list.`, `${fmtNum(s.items.size)} mã hàng trong danh mục.`) : html`${tr('The item list is empty — ', 'Danh mục mã hàng đang trống — ')}<a class="link" href="#/items">${tr('import it from the stock report', 'nhập từ file stock report')}</a>.`}</p>
      </div>
    </section>
  `;
}

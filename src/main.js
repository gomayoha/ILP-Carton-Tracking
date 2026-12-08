// App shell: top bar, navigation, router.

import { html, render, useState, useEffect } from '../vendor/preact-htm.js';
import { tr, getLang, setLang, onLang } from './i18n.js';
import { useStore, init, toast, PRACTICE, EMULATOR, setPractice, conflicts, dismissRefused, connected } from './store.js';
import { Icon, Toast } from './components.js';
import { Home } from './views/home.js';
import { ScanPage } from './views/scan.js';
import { RecordsPage } from './views/records.js';
import { RecordView } from './views/record-view.js';
import { RecordForm } from './views/record-form.js';
import { ItemsPage } from './views/items.js';
import { SettingsPage } from './views/settings.js';
import { CartonPage } from './views/carton.js';
import { LoginPage, NoAccessPage } from './views/login.js';
import { StockPage } from './views/stock.js';

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs || '')) };
}

function useRoute() {
  const [r, setR] = useState(parseHash());
  useEffect(() => {
    const f = () => { setR(parseHash()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return r;
}

function useLang() {
  const [l, setL] = useState(getLang());
  useEffect(() => onLang(setL), []);
  return l;
}

function SyncPill({ s }) {
  if (s.mode === 'local') return html`<span class="sync warn" title=${PRACTICE ? tr('Practice mode: saved only in this browser, not in the shared database.', 'Chế độ tập: chỉ lưu trên trình duyệt này, không vào cơ sở dữ liệu chung.') : tr('Data is saved only in this browser until Firebase is connected.', 'Dữ liệu chỉ lưu trên trình duyệt này cho đến khi kết nối Firebase.')}><${Icon} name="info" /><span class="st">${PRACTICE ? tr('Practice', 'Tập') : tr('Demo mode', 'Chế độ thử')}</span></span>`;
  const y = s.sync;
  if ((s.refused || []).length) return html`<span class="sync bad"><${Icon} name="alert" /><span class="st">${tr('Sync problem', 'Lỗi đồng bộ')}</span></span>`;
  if (y.error === 'permission') return html`<span class="sync bad"><${Icon} name="alert" /><span class="st">${tr('No access', 'Không có quyền')}</span></span>`;
  // Any other server error (quota, bad data…) is shown too, never hidden behind green (review #9).
  if (y.error) return html`<span class="sync bad" title=${String(y.error)}><${Icon} name="alert" /><span class="st">${tr('Sync problem', 'Lỗi đồng bộ')}</span></span>`;
  if (!y.online) return html`<span class="sync warn"><${Icon} name="wifiOff" /><span class="st">${tr('Offline', 'Mất mạng')}</span>${y.pending ? ` · ${y.pending}` : ''}</span>`;
  if (y.pending) return html`<span class="sync warn"><${Icon} name="refresh" cls="spin" /><span class="st">${tr('Syncing', 'Đang đồng bộ')}</span> ${y.pending}</span>`;
  // Green only when the server has answered and nothing is waiting to be sent, even from before a restart (review #9).
  if (y.queued) return html`<span class="sync warn" title=${tr('Some work is saved on this phone but not yet on the server.', 'Một số dữ liệu đã lưu trên máy nhưng chưa lên máy chủ.')}><${Icon} name="refresh" cls="spin" /><span class="st">${tr('Not sent yet', 'Chưa gửi')}</span></span>`;
  if (!y.synced) return html`<span class="sync warn" title=${tr('Waiting for the server. Saving is possible once this shows "Synced".', 'Đang chờ máy chủ. Có thể lưu khi thấy "Đã đồng bộ".')}><${Icon} name="refresh" cls="spin" /><span class="st">${tr('Connecting', 'Đang kết nối')}</span></span>`;
  return html`<span class="sync good"><${Icon} name="check" /><span class="st">${tr('Synced', 'Đã đồng bộ')}</span></span>`;
}

const NAV = [
  { key: '', icon: 'home', en: 'Home', vi: 'Trang chủ' },
  { key: 'scan', icon: 'scan', en: 'Find carton', vi: 'Tìm thùng' },
  { key: 'records', icon: 'list', en: 'Records', vi: 'Chứng từ' },
  { key: 'stock', icon: 'shelf', en: 'Stock', vi: 'Tồn kho' },
  { key: 'items', icon: 'box', en: 'Items', vi: 'Mã hàng' },
  { key: 'settings', icon: 'settings', en: 'Settings', vi: 'Cài đặt' },
];

// Full-screen "No connection" lock (Yohan, 8 Dec 2026). Always in both languages: whoever holds the phone
// must understand why the app stopped. It only covers the page; the work underneath is kept.
function NoConnection({ online }) {
  return html`<div class="lock-back" role="alertdialog" aria-modal="true" aria-labelledby="lock-h">
    <div class="lock-card">
      <${Icon} name="wifiOff" />
      <h2 id="lock-h">No connection — this app needs Wi-Fi or mobile data</h2>
      <p class="lock-vi"><b>Không có kết nối — ứng dụng cần Wi-Fi hoặc dữ liệu di động</b></p>
      <p class="lock-now">${online ? 'Wi-Fi / data is on, but the server is not answering yet. · Wi-Fi / dữ liệu đã bật nhưng máy chủ chưa phản hồi.' : 'Wi-Fi and mobile data are off or have no signal. · Wi-Fi và dữ liệu di động đang tắt hoặc không có sóng.'}</p>
      <div class="lock-why">
        <p><b>Why?</b> All warehouses share one live stock list. Without a connection this phone can't see what the other phones just did, so working offline could ship or count the same carton twice.</p>
        <p class="lock-vi"><b>Tại sao?</b> Tất cả các kho dùng chung một danh sách tồn kho trực tiếp. Khi mất kết nối, máy này không thấy các máy khác vừa làm gì, nên làm việc offline có thể xuất hoặc kiểm cùng một thùng hai lần.</p>
      </div>
      <ol>
        <li>Turn on Wi-Fi or mobile data. · Bật Wi-Fi hoặc dữ liệu di động.</li>
        <li>This screen closes by itself when the phone is back online. Your unsaved work is still here. · Màn hình này tự đóng khi có mạng lại. Dữ liệu đang nhập vẫn còn.</li>
        <li>Network down for long? Use the paper slip / Excel and enter it in the app afterwards. · Mất mạng lâu? Dùng phiếu giấy / Excel và nhập vào ứng dụng sau.</li>
      </ol>
    </div>
  </div>`;
}

function App() {
  const s = useStore();
  const route = useRoute();
  useLang();
  const [newOpen, setNewOpen] = useState(false);

  if (!s.ready) return html`<div class="boot"><img src="assets/img/logo.png" alt="Idea L Pack" /><p>${tr('Loading…', 'Đang tải…')}</p></div>`;
  if (s.needLogin) return html`<${LoginPage} />`;
  if (s.mode === 'cloud' && s.staff && !s.staff.active) return html`<${NoAccessPage} />`;

  const [p0, p1, p2] = route.parts;
  let view;
  if (!p0) view = html`<${Home} />`;
  else if (p0 === 'scan') view = html`<${ScanPage} />`;
  else if (p0 === 'records') view = html`<${RecordsPage} query=${route.query} />`;
  else if (p0 === 'new' && p1) view = html`<${RecordForm} key=${'new-' + p1 + (route.query.copy || '')} type=${p1} copyFrom=${route.query.copy} />`;
  else if (p0 === 'r' && p1 && p2 === 'edit') view = html`<${RecordForm} key=${'edit-' + p1} editId=${p1} />`;
  else if (p0 === 'r' && p1) view = html`<${RecordView} key=${p1} id=${p1} />`;
  else if (p0 === 'c' && p1) view = html`<${CartonPage} key=${p1} cid=${p1} />`;
  else if (p0 === 'stock') view = html`<${StockPage} />`;
  else if (p0 === 'items') view = html`<${ItemsPage} />`;
  else if (p0 === 'settings') view = html`<${SettingsPage} />`;
  else view = html`<div class="empty"><h4>${tr('Page not found', 'Không tìm thấy trang')}</h4><p><a href="#/">${tr('Go home', 'Về trang chủ')}</a></p></div>`;

  const active = p0 === 'new' || p0 === 'r' ? 'records' : p0 === 'c' ? 'scan' : (p0 || '');

  return html`
    ${s.locked && html`<${NoConnection} online=${s.sync.online} />`}
    <div class="app-body" inert=${s.locked || undefined}>
    <a class="skip" href="#main">${tr('Skip to content', 'Bỏ qua đến nội dung')}</a>
    <header class="topbar">
      <a class="brand" href="#/" aria-label="Idea L Pack — Carton Tracking">
        <img src="assets/img/logo.png" alt="Idea L Pack" />
        <span>CARTON TRACKING</span>
      </a>
      <div class="header-right">
        <${SyncPill} s=${s} />
        <div class="lang" role="group" aria-label="Language">
          <button aria-pressed=${getLang() === 'vi'} onClick=${() => setLang('vi')}>VI</button>
          <button aria-pressed=${getLang() === 'en'} onClick=${() => setLang('en')}>EN</button>
        </div>
      </div>
    </header>
    ${EMULATOR ? html`<div class="practice-strip"><${Icon} name="info" /><span><b>TEST DATABASE</b> — local emulator on this computer, not the live database.</span></div>` : ''}
    ${PRACTICE && !EMULATOR && html`<div class="practice-strip"><${Icon} name="info" /><span><b>${tr('PRACTICE MODE', 'CHẾ ĐỘ TẬP')}</b> — ${tr('saved only on this device, not in the shared database.', 'chỉ lưu trên thiết bị này, không vào cơ sở dữ liệu chung.')}</span>
      <button class="link" onClick=${() => setPractice(false)}>${tr('Leave practice mode', 'Thoát chế độ tập')}</button></div>`}
    <nav class="tabbar" aria-label=${tr('Main', 'Chính')}>
      <div>
        ${NAV.map((n) => html`<a href=${'#/' + n.key} aria-current=${active === n.key ? 'page' : undefined}><${Icon} name=${n.icon} />${tr(n.en, n.vi)}</a>`)}
        <div class="new-menu">
          <button class="btn primary small" onClick=${() => setNewOpen(!newOpen)} aria-expanded=${newOpen}><${Icon} name="plus" /><span>${tr('New', 'Tạo mới')}</span></button>
          ${newOpen && html`<div class="menu" onClick=${() => setNewOpen(false)}>
            <a href="#/new/handoff"><${Icon} name="inbox" />${tr('Production handoff', 'Giao nhận thành phẩm')}</a>
            <a href="#/new/inbound"><${Icon} name="upload" />${tr('Supplier receipt', 'Nhập hàng NCC')}</a>
            <a href="#/new/transfer"><${Icon} name="swap" />${tr('Warehouse transfer', 'Chuyển kho')}</a>
            <a href="#/new/putaway"><${Icon} name="shelf" />${tr('Put away / move to shelf', 'Xếp hàng lên kệ')}</a>
            <a href="#/new/count"><${Icon} name="scan" />${tr('Stock count', 'Kiểm kê')}</a>
            <a href="#/new/issue"><${Icon} name="swap" />${tr('Raw materials to Production', 'Xuất NVL cho sản xuất')}</a>
            <a href="#/new/return"><${Icon} name="undo" />${tr('Leftovers back from Production', 'NVL thừa trả về')}</a>
            <a href="#/new/opening"><${Icon} name="printer" />${tr('Label existing stock', 'Dán nhãn hàng tồn')}</a>
            <a href="#/new/shipment"><${Icon} name="truck" />${tr('Shipment / packing list', 'Xuất hàng / packing list')}</a>
          </div>`}
        </div>
      </div>
    </nav>
    ${(() => { const c = s.ready === false ? [] : conflicts(); if (!c.length) return ''; const why = (p) => p.why === 'returnOver' ? tr(`brought back ${p.took} but only ${p.had} was still out under ${p.rec.reqNo || 'its GR'} (the extra is NOT in stock)`, `trả về ${p.took} nhưng theo ${p.rec.reqNo || 'GR'} chỉ còn ${p.had} chưa trả (phần thừa KHÔNG tính vào tồn kho)`) : p.why === 'gone' ? tr(`was already out (${p.by?.docNo || '?'})`, `đã xuất trước đó (${p.by?.docNo || '?'})`) : p.why === 'used' ? tr(`was already given to Production (${p.by?.docNo || '?'})`, `đã giao sản xuất (${p.by?.docNo || '?'})`) : p.why === 'otherWh' ? tr(`was in ${p.wh}, not ${p.rec.fromWh}`, `đang ở ${p.wh}, không phải ${p.rec.fromWh}`) : tr(`took ${p.took} but only ${p.had} was left`, `lấy ${p.took} nhưng chỉ còn ${p.had}`);
      return html`<div class="banner bad shell"><${Icon} name="alert" /><div><b>${tr(`Stock conflict (${c.length})`, `Xung đột tồn kho (${c.length})`)}</b> — ${tr('records that no longer add up, e.g. two phones used the same carton or edited the same shipment offline. Check the cartons, then fix or void the record:', 'chứng từ không còn khớp, ví dụ hai máy dùng cùng một thùng hoặc sửa cùng một phiếu xuất khi mất mạng. Kiểm tra thùng rồi sửa hoặc hủy chứng từ:')}
        <ul>${c.slice(0, 5).map((p) => html`<li><a class="link" href=${'#/r/' + p.rec.id}>${p.rec.docNo}</a>: ${p.why === 'pickOver' ? tr(`${p.code}: ${p.took} picked but ${p.had} asked on the pick list`, `${p.code}: đã lấy ${p.took} nhưng danh sách chỉ yêu cầu ${p.had}`) : html`${tr('carton', 'thùng')} ${p.cid} ${why(p)}`}</li>`)}${c.length > 5 ? html`<li>+${c.length - 5}</li>` : ''}</ul></div></div>`; })()}
    ${(s.refused || []).length > 0 && html`<div class="banner bad shell"><${Icon} name="alert" /><div><b>${tr(`The server refused ${s.refused.length} change${s.refused.length === 1 ? '' : 's'}`, `Máy chủ từ chối ${s.refused.length} thay đổi`)}</b> — ${tr('they are NOT in the shared database. A copy is kept on this phone: download it, tell the office, then redo the work.', 'các thay đổi này CHƯA có trong cơ sở dữ liệu chung. Một bản sao được giữ trên máy: tải về, báo văn phòng, rồi làm lại.')}
      <ul>${s.refused.slice(0, 5).map((w) => html`<li>${w.docNo} (${w.kind === 'save' ? tr('new / saved', 'tạo / lưu') : tr('change', 'thay đổi')}) · ${new Date(w.at).toLocaleString('en-GB')} · ${w.error}</li>`)}</ul>
      <div class="banner-actions"><button class="btn secondary small" onClick=${() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(s.refused, null, 2)], { type: 'application/json' })); a.download = 'refused-changes.json'; a.click(); }}>${tr('Download a copy', 'Tải bản sao')}</button>
        <button class="btn ghost small" onClick=${() => { if (confirm(tr('Remove this list? Only after the office has the copy.', 'Xóa danh sách này? Chỉ khi văn phòng đã có bản sao.'))) dismissRefused(); }}>${tr('Checked, remove', 'Đã kiểm tra, xóa')}</button></div></div></div>`}
    ${s.mode === 'cloud' && s.sync.error && s.sync.error !== 'permission' && s.sync.error !== 'refused' && html`<div class="banner bad shell"><${Icon} name="alert" />${tr(`The server refused a change (${s.sync.error}). It is NOT in the shared database. Write down what you saved last and tell the office.`, `Máy chủ từ chối một thay đổi (${s.sync.error}). Thay đổi này CHƯA có trong cơ sở dữ liệu chung. Ghi lại thao tác vừa lưu và báo văn phòng.`)}</div>`}
    ${s.mode === 'cloud' && s.ready !== false && !s.locked && !connected() && html`<div class="banner warn shell"><${Icon} name="wifiOff" /><div><b>${s.sync.online ? tr('Connecting to the server…', 'Đang kết nối máy chủ…') : tr('No connection', 'Không có kết nối')}</b> — ${tr('this app needs Wi-Fi or mobile data. If the connection does not come back in a few seconds, the app stops until it does. Your unsaved work is kept.', 'ứng dụng cần Wi-Fi hoặc dữ liệu di động. Nếu vài giây nữa vẫn chưa có kết nối, ứng dụng sẽ dừng cho đến khi có mạng. Dữ liệu đang nhập vẫn được giữ.')}</div></div>`}
    ${s.mode === 'cloud' && s.sync.error === 'permission' && html`<div class="banner bad shell"><${Icon} name="alert" />${tr('The database refused access. Check the Firestore rules (see docs/SETUP.md) or sign in again.', 'Cơ sở dữ liệu từ chối truy cập. Kiểm tra Firestore rules (xem docs/SETUP.md) hoặc đăng nhập lại.')}</div>`}
    <main id="main" class="shell" tabindex="-1">${view}</main>
    <nav class="bottombar" aria-label=${tr('Main', 'Chính')}>
      ${[NAV[0], NAV[2], NAV[1], NAV[3], NAV[5]].map((n) => html`<a href=${'#/' + n.key} class=${n.key === 'scan' ? 'scan-btn' : ''} aria-current=${active === n.key ? 'page' : undefined}><${Icon} name=${n.icon} /><span>${tr(n.en, n.vi)}</span></a>`)}
    </nav>
    <footer class="app-foot shell">
      <span>© ${new Date().getFullYear()} Idea L Pack</span><span>${tr('Carton QR tracking', 'Theo dõi thùng bằng mã QR')}</span><span>INTERNAL USE</span>
    </footer>
    </div>
    <${Toast} toast=${s.toast} />
  `;
}

render(html`<${App} />`, document.getElementById('app'));
init();

// Offline support: cache the app so it opens without Wi-Fi.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw && nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast(tr('A new version is ready — reopen the app to update.', 'Đã có phiên bản mới — mở lại ứng dụng để cập nhật.'), 'ok', 8000);
        }
      });
    });
  }).catch(() => {});
}

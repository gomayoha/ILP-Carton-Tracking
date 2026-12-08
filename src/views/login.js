import { html, useState } from '../../vendor/preact-htm.js';
import { tr, getLang, setLang } from '../i18n.js';
import { signIn, signOut, setPractice, useStore } from '../store.js';
import { Btn, Field, Input, Icon } from '../components.js';

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await signIn(email.trim(), pw); }
    catch (ex) { setErr(/network/i.test(ex.code || '') ? tr('No connection. The first sign-in on a device needs internet.', 'Không có mạng. Lần đăng nhập đầu tiên cần có internet.') : tr('Wrong email or password.', 'Sai email hoặc mật khẩu.')); }
    setBusy(false);
  };
  return html`<div class="login">
    <form class="card login-card" onSubmit=${submit}>
      <img src="assets/img/logo.png" alt="Idea L Pack" />
      <p class="eyebrow">CARTON TRACKING</p>
      <h1>${tr('Sign in', 'Đăng nhập')}</h1>
      <p class="muted">${tr('Use your own account: everything you save is recorded under your name. On a shared phone, sign out in Settings when you hand it over.', 'Dùng tài khoản của riêng bạn: mọi thứ bạn lưu được ghi tên bạn. Điện thoại dùng chung: đăng xuất trong Cài đặt khi giao máy cho người khác.')}</p>
      <${Field} label="Email"><${Input} type="email" value=${email} onInput=${setEmail} autofocus /></${Field}>
      <${Field} label=${tr('Password', 'Mật khẩu')}><${Input} type="password" value=${pw} onInput=${setPw} /></${Field}>
      ${err && html`<p class="field-error"><${Icon} name="alert" /> ${err}</p>`}
      <${Btn} kind="primary" type="submit" disabled=${busy || !email || !pw}>${busy ? tr('Signing in…', 'Đang đăng nhập…') : tr('Sign in', 'Đăng nhập')}</${Btn}>
      <button type="button" class="link small" onClick=${() => setPractice(true)}>${tr('Practice mode (no account, nothing shared)', 'Chế độ tập (không cần tài khoản, không dùng chung)')}</button>
      <div class="lang center"><button type="button" aria-pressed=${getLang() === 'vi'} onClick=${() => setLang('vi')}>VI</button><button type="button" aria-pressed=${getLang() === 'en'} onClick=${() => setLang('en')}>EN</button></div>
    </form>
  </div>`;
}

// Signed in, but no warehouse access yet (no staff/{email} entry, or switched off by an admin).
export function NoAccessPage() {
  const s = useStore();
  return html`<div class="login">
    <div class="card login-card">
      <img src="assets/img/logo.png" alt="Idea L Pack" />
      <p class="eyebrow">CARTON TRACKING</p>
      <h1>${tr('No access yet', 'Chưa có quyền truy cập')}</h1>
      <p class="muted">${tr(`You are signed in as ${s.user ? s.user.email : ''}, but this account has no warehouse access. Ask the administrator to add you in Settings → Staff accounts.`, `Bạn đã đăng nhập bằng ${s.user ? s.user.email : ''}, nhưng tài khoản này chưa có quyền kho. Nhờ quản trị viên thêm bạn trong Cài đặt → Tài khoản nhân viên.`)}</p>
      <${Btn} onClick=${signOut}>${tr('Sign out', 'Đăng xuất')}</${Btn}>
      <button type="button" class="link small" onClick=${() => setPractice(true)}>${tr('Practice mode (no account, nothing shared)', 'Chế độ tập (không cần tài khoản, không dùng chung)')}</button>
    </div>
  </div>`;
}

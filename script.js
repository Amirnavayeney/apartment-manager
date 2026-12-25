import { ref, set, update, remove, onValue } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import { signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

if (window.Telegram && window.Telegram.WebApp) {
  window.Telegram.WebApp.ready();
  window.Telegram.WebApp.expand();
}

const DATA_PATH = 'apartment/data'; 
let appData = {};
let isAdmin = false;

const TRASH_SVG = `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="15" width="80" height="15" rx="5" fill="#ef4444"/><rect x="35" y="5" width="30" height="10" rx="4" fill="#ef4444"/><path d="M 15 32 L 85 32 L 75 92 A 10 10 0 0 1 65 100 L 35 100 A 10 10 0 0 1 25 92 Z" fill="#ef4444"/><rect x="32" y="45" width="8" height="35" rx="4" fill="white"/><rect x="46" y="45" width="8" height="35" rx="4" fill="white"/><rect x="60" y="45" width="8" height="35" rx="4" fill="white"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M20 6L9 17L4 12" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const MONEY_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" stroke="#3b82f6" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M6 12h.01M18 12h.01"/></svg>`;

function fmt(n) { return n === 0 ? '۰' : n.toLocaleString('fa-IR'); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
const NOT_APPLICABLE = ['p_armand:col_old']; // مستاجر قبلی تسویه کرده؛ این شخص در آن ماه‌ها نبوده

// ═══════════ دیالوگ حرفه‌ای (جایگزین alert/confirm) ═══════════
const DLG_ICONS = { success: '✅', danger: '🗑️', warning: '⚠️', info: '💡', error: '❌' };
let dlgResolve = null;
function showDialog({ type = 'info', icon, title, message = '', rows = null, total = null, confirmText = 'تأیید', cancelText = null }) {
  return new Promise(resolve => {
    if (dlgResolve) dlgResolve(false);
    dlgResolve = resolve;
    let el = document.getElementById('appDialog');
    if (!el) {
      el = document.createElement('div');
      el.id = 'appDialog';
      el.className = 'modal-overlay';
      el.innerHTML = '<div class="modal-content"></div>';
      document.body.appendChild(el);
      el.addEventListener('click', e => { if (e.target === el && el.dataset.cancelable) closeDialog(false); });
    }
    const cls = type === 'error' ? 'danger' : type;
    el.className = 'modal-overlay is-' + cls;
    el.dataset.cancelable = cancelText ? '1' : '';
    const rowsHtml = rows ? `<div class="dlg-list">${rows.map((r, i) =>
      `<div class="dlg-row" style="animation-delay:${0.25 + i * 0.12}s"><span>${esc(r[0])}</span><b>${esc(r[1])}</b></div>`).join('')}${
      total ? `<div class="dlg-row total" style="animation-delay:${0.25 + rows.length * 0.12}s"><span>${esc(total[0])}</span><b>${esc(total[1])}</b></div>` : ''}</div>` : '';
    el.firstElementChild.innerHTML = `
      <div class="dlg-icon ${type === 'error' ? 'shake' : ''}">${icon || DLG_ICONS[type]}</div>
      <div class="dlg-title">${esc(title)}</div>
      <div class="dlg-msg">${esc(message).replace(/\n/g, '<br>')}</div>
      ${rowsHtml}
      <div class="modal-actions">
        ${cancelText ? `<button class="btn btn-secondary" id="dlgCancel">${esc(cancelText)}</button>` : ''}
        <button class="btn ${cls === 'danger' ? 'btn-danger' : cls === 'success' ? 'btn-success' : 'btn-primary'}" id="dlgOk">${esc(confirmText)}</button>
      </div>`;
    el.querySelector('#dlgOk').onclick = () => closeDialog(true);
    if (cancelText) el.querySelector('#dlgCancel').onclick = () => closeDialog(false);
    requestAnimationFrame(() => { el.classList.add('active'); el.querySelector('#dlgOk').focus(); });
  });
}
function closeDialog(result) {
  const el = document.getElementById('appDialog');
  if (el) el.classList.remove('active');
  if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r(result); }
}
document.addEventListener('keydown', e => {
  if (!dlgResolve) return;
  if (e.key === 'Escape') closeDialog(false);
});
const notify = (type, title, message) => showDialog({ type, title, message, confirmText: 'متوجه شدم' });

const DEFAULT_OWNER_NOTICE = 'توجه (ویژه‌ی مستاجرین): هزینه‌هایی که «بر عهده‌ی مالک» نوشته شده‌اند در اصل با مالک است؛ اما مدیر ساختمان با مالک ارتباط و دسترسی مالی ندارد. لطفاً این مبلغ را ابتدا شما به ساختمان بپردازید تا کار ساختمان متوقف نماند، و سپس طبق توافق یا قرارداد اجاره‌تان، همین مبلغ را از مالک دریافت کنید یا از اجاره‌بهای بعدی کم کنید. این صورت‌حساب می‌تواند مستند مطالبه‌ی شما از مالک باشد.';
const isTenant = p => p.role === 'tenant';
const ownerRemOf = p => isTenant(p) ? appData.columns.reduce((sum, c) => sum + (isLandlordCharge(p, c) ? remainingOf(p.id, c.id) : 0), 0) : 0;
const noticeText = () => (appData.settings.ownerPayNotice || '').trim();
const isLandlordCharge = (p, col) => isTenant(p) && col.payer === 'owner';
// ستون‌هایی که پرداخت آن‌ها در پنجره‌ی واریزی برای این شخص مجاز است
const visCols = () => appData.columns.filter(c => !c.hidden); // ستون‌های «سهم مالک» جداشده فقط در جدول مالکین دیده می‌شوند
const relCols = (p, list) => list.filter(c => !c.hidden || (appData.amounts[`${p.id}:${c.id}`] || 0) > 0);
function colsFor(p, scope) {
  return relCols(p, scope === 'owner' ? appData.columns.filter(c => c.payer === 'owner') : appData.columns.filter(c => !isLandlordCharge(p, c)));
}
// ═══════════ سیستم اعتبار (بستانکاری ساکنین از مدیر) ═══════════
const todayFa = () => new Date().toLocaleDateString('fa-IR');
function ledgerOf(pid) { return Object.values((appData.ledger && appData.ledger[pid]) || []); }
function creditBalance(pid) { return ledgerOf(pid).reduce((s, e) => s + (e.type === 'deposit' ? e.amount : -e.amount), 0); }
function creditSum(pid, cid) {
  const l = appData.partialPayments?.[pid]?.[cid];
  return l ? Object.values(l).filter(p => p.source === 'credit').reduce((s, p) => s + p.amount, 0) : 0;
}
function addLedger(pid, entry) {
  const arr = ledgerOf(pid);
  const e = { id: 'l_' + Date.now() + Math.floor(Math.random() * 1000), date: todayFa(), ...entry };
  arr.push(e); appData.ledger[pid] = arr; return e;
}
// کسر از اعتبار برای یک خانه؛ مبلغ واقعاً کسرشده را برمی‌گرداند
function applyCredit(pid, colId, amount, note) {
  const take = Math.min(amount, creditBalance(pid), remainingOf(pid, colId));
  if (!(take > 0)) return 0;
  const e = addLedger(pid, { type: 'deduct', amount: take, colId, note: note || '' });
  appData.partialPayments[pid] = appData.partialPayments[pid] || {};
  const arr = appData.partialPayments[pid][colId] = Object.values(appData.partialPayments[pid][colId] || []);
  arr.push({ amount: take, date: e.date, source: 'credit', ledgerId: e.id, note: note || '' });
  return take;
}
// ماه جدید ساخته شد: برای ساکنینی که «کسر خودکار» دارند از اعتبارشان کم می‌شود
function autoApplyCredit(col) {
  if (col.type !== 'month') return;
  appData.people.forEach(p => { if (p.autoCredit && !isLandlordCharge(p, col)) applyCredit(p.id, col.id, Infinity, `کسر خودکار ${col.label}`); });
}
let creditPerson = null;
function toast(msg, sub) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = esc(msg) + (sub ? `<small>${esc(sub)}</small>` : '');
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 500); }, 3800);
}
// متن خودکار دفتر اعتبار: «بابت <نام ستون>» (+ توضیح خانه، اگر داشت)
function autoNote(pid, col) {
  const d = appData.details[`${pid}:${col.id}`];
  return `بابت ${col.label}${d ? ' (' + d + ')' : ''}`;
}
let lastPaidTotal = 0;
function partialSum(pid, cid) {
  const list = appData.partialPayments?.[pid]?.[cid];
  return list ? Object.values(list).reduce((s, p) => s + p.amount, 0) : 0;
}
function remainingOf(pid, cid) {
  const key = `${pid}:${cid}`;
  if (appData.paid[key]) return 0;
  return Math.max(0, (appData.amounts[key] || 0) - partialSum(pid, cid));
}

// ═══════════ مدیریت ورود مدیر ═══════════
const ADMIN_EMAIL = "amirarjang2@gmail.com";

function setAdminUI(on) {
  isAdmin = on;
  const badge = document.getElementById('modeBadge');
  const btn = document.getElementById('adminToggleBtn');
  document.body.classList.toggle('is-admin', on);
  document.getElementById('adminToolbar').style.display = on ? 'flex' : 'none';
  document.getElementById('menuBtn').hidden = !on;
  document.getElementById('bellWrap').hidden = !on;
  document.getElementById('bellPanel').hidden = true;
  btn.hidden = on; // خروج مدیر داخل منو است
  if (!on) {
    closeDrawer();
    document.getElementById('drawerBody').innerHTML = '';
    document.querySelectorAll('.modal-overlay.active').forEach(m => m.classList.remove('active'));
  }
  badge.innerText = on ? "حالت: مدیر ساختمان 👑" : "حالت: فقط خواندن";
  badge.style.background = on ? "#d1fae5" : "#f3f4f6";
  badge.style.color = on ? "#047857" : "#4b5563";
  btn.innerText = on ? "خروج از حالت مدیر" : "🔒 ورود مدیر";
  btn.className = on ? "btn btn-danger" : "btn btn-secondary";
  render();
}

window.toggleAdminMode = function() {
  if (!isAdmin) {
    document.getElementById('adminPasswordInput').value = '';
    document.getElementById('adminPasswordInput').type = 'password';
    document.getElementById('loginModal').classList.add('active');
    setTimeout(() => document.getElementById('adminPasswordInput').focus(), 300);
  } else {
    signOut(window.auth);
  }
};

window.closeLoginModal = function() { document.getElementById('loginModal').classList.remove('active'); }

window.confirmAdminLogin = function() {
  const pass = document.getElementById('adminPasswordInput').value;
  signInWithEmailAndPassword(window.auth, ADMIN_EMAIL, pass)
    .then(() => closeLoginModal())
    .catch(() => {
      notify('error', 'رمز عبور اشتباه است', 'لطفاً دوباره تلاش کنید.');
      const wrapper = document.querySelector('.password-wrapper');
      wrapper.classList.add('invalid');
      setTimeout(() => wrapper.classList.remove('invalid'), 500);
    });
}

window.togglePasswordVisibility = function() {
  const input = document.getElementById('adminPasswordInput');
  const icon = document.getElementById('eyeIcon');
  if (input.type === 'password') {
    input.type = 'text';
    icon.innerHTML = `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line>`;
  } else {
    input.type = 'password';
    icon.innerHTML = `<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>`;
  }
}

// ═══════════ اتصال به فایربیس ═══════════
function normalize(d) {
  d.columns = d.columns || [];
  d.people = d.people || [];
  d.amounts = d.amounts || {};
  d.paid = d.paid || {};
  d.details = d.details || {};
  d.partialPayments = d.partialPayments || {};
  d.settings = Object.assign({ showOwnerTable: true, showCredit: true, showTotalCol: true, generalNotes: '', creditOnTrash: false, ownerPayNotice: DEFAULT_OWNER_NOTICE, ownerTitle: 'هزینه‌های بر عهده‌ی مالک (واحدهای اجاره‌ای)', ownerNote: '' }, d.settings || {});
  d.ledger = d.ledger || {};
  Object.keys(d.partialPayments).forEach(pid => Object.keys(d.partialPayments[pid]).forEach(cid => {
    d.partialPayments[pid][cid] = Object.values(d.partialPayments[pid][cid]);
  }));
  // یک‌بار: کسر خودکار ماه جدید برای همه خاموش می‌شود؛ از این پس فقط با روشن‌کردن دستی مدیر
  if (!d.settings.creditAutoOffV1) { d.people.forEach(p => { p.autoCredit = false; }); d.settings.creditAutoOffV1 = true; }
  d.rates = d.rates || {};              // نرخ ویژه‌ی شارژ ماهانه برای هر ساکن
  d.baseCharge = d.baseCharge || 500000; // شارژ ماهانه‌ی عادی
  return d;
}

const UNIT_DOMAIN = '@units.mehr7.app';
let subs = [], accessMap = {}, cardShown = false;
window.openMyCard = () => { const p = appData.people?.[0]; if (p && !isAdmin) openUnitCard(p.id, window.innerHeight); };
const watch = (path, ok, fail) => { const off = onValue(ref(window.db, path), s => ok(s.val()), fail || (e => console.error(path, e))); subs.push(off); return off; };
const faDigits = v => String(v).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const normPhone = v => faDigits(v).replace(/\D/g, '').replace(/^(0098|98)(?=9)/, '0').replace(/^9/, '09');
const validPhone = p => /^09\d{9}$/.test(p);
const gate = on => { document.getElementById('unitGate').hidden = !on; };
const gateMsg = t => { document.getElementById('gateMsg').textContent = t; };

function initApp() {
  onAuthStateChanged(window.auth, (user) => {
    subs.forEach(off => off()); subs = []; appData = {}; accessMap = {}; newsQueue = []; seenNews.clear(); clearInterval(newsTimer); newsTimer = null; knownPending = null; cardShown = false;
    document.body.classList.remove('booting', 'resident');
    if (unitPid) closeUnitCard(); document.getElementById('newsPop').hidden = true;
    const email = user?.email || '';
    if (email === ADMIN_EMAIL) { gate(false); setAdminUI(true); startAdmin(); return; }
    setAdminUI(false);
    if (email.endsWith(UNIT_DOMAIN)) startResident(email);
    else { if (user) signOut(window.auth); showGate(); }
  });
}

function startAdmin() {
  watch(DATA_PATH, data => {
    appData = normalize(data || JSON.parse(JSON.stringify(window.initialData)));
    if (data) publishViews();
    render(); updateBell();
  });
  watch('apartment/access', v => { accessMap = v || {}; if (panelTab === 'access') renderPanel(); updateBell(); });
}

// برای هر شماره فقط اطلاعات واحد خودش جداگانه نوشته می‌شود
function publishViews() {
  const views = {}, login = {};
  appData.people.filter(p => p.phone && p.gen).forEach(p => {
    const mine = obj => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => k === p.id || k.startsWith(p.id + ':')));
    login[p.phone] = { gen: p.gen };
    views[p.phone] = { columns: appData.columns, people: [p], amounts: mine(appData.amounts), paid: mine(appData.paid), details: mine(appData.details), partialPayments: mine(appData.partialPayments), ledger: mine(appData.ledger), rates: mine(appData.rates), settings: appData.settings, baseCharge: appData.baseCharge };
  });
  const fail = () => toast('دسترسی ساکنین ذخیره نشد', 'قانون‌های جدید Firebase را بررسی کنید');
  set(ref(window.db, 'apartment/views'), views).catch(fail);
  set(ref(window.db, 'apartment/login'), login).catch(fail);
  set(ref(window.db, 'apartment/config'), { open: appData.settings.needApproval === false, units: appData.people.length, gateText: appData.settings.gateText || '' }).catch(fail);
}

function startResident(email) {
  const [phone, gen] = email.slice(0, -UNIT_DOMAIN.length).split('.');
  let approved = null, open = false, viewOff = null;
  localStorageSet();
  document.body.classList.add('resident');
  document.getElementById('adminToggleBtn').hidden = true;
  const wait = () => { gate(true); document.getElementById('gateForm').hidden = true; gateMsg('ثبت‌نام شما انجام شد. بعد از تأیید مدیر، حساب واحدتان همین‌جا نمایش داده می‌شود.'); };
  const sync = () => {
    const allowed = open || approved === gen;
    if (allowed && !viewOff) viewOff = watch('apartment/views/' + phone, data => {
      if (!data) return;
      appData = normalize(data); gate(false);
      const badge = document.getElementById('modeBadge');
      badge.innerText = 'حساب واحد شما';
      render();
      if (!cardShown) { cardShown = true; openMyCard(); }
      else if (unitPid) renderUnitCard(true);
      queueNews();
    }, () => { viewOff = null; wait(); });
    else if (!allowed) { if (viewOff) { viewOff(); viewOff = null; } wait(); }
  };
  watch('apartment/login/' + phone + '/gen', g => { if (g !== gen) { try { localStorage.removeItem('unitRegistered'); } catch (e) {} signOut(window.auth); } else update(ref(window.db, 'apartment/access/' + phone), { lastSeen: new Date().toISOString() }).catch(console.error); });
  watch('apartment/config/open', v => { open = v === true; sync(); });
  watch('apartment/access/' + phone + '/approved', v => { approved = v; sync(); });
}

function localStorageSet() { try { localStorage.setItem('unitRegistered', '1'); } catch (e) {} }
function showGate() {
  let known = false;
  try { known = localStorage.getItem('unitRegistered') === '1'; } catch (e) {}
  document.getElementById('adminToggleBtn').hidden = false;
  document.getElementById('gateForm').hidden = false;
  document.getElementById('gateTabs').hidden = known; // روی این دستگاه قبلاً ثبت‌نام شده
  gate(true); gateMode(known ? 'login' : 'register');
  const paint = c => { document.getElementById('gateWarn').textContent = (c?.gateText || DEFAULT_GATE_TEXT).replaceAll('{تعداد}', (c?.units || 16).toLocaleString('fa-IR')); };
  paint();
  onValue(ref(window.db, 'apartment/config'), s => paint(s.val()), console.error, { onlyOnce: true });
}
window.gateMode = function(mode) {
  const f = document.getElementById('gateForm'); f.dataset.mode = mode;
  const reg = mode === 'register';
  document.getElementById('gatePass').hidden = reg;
  ['gateName', 'gateFamily', 'gateWarn'].forEach(id => { document.getElementById(id).hidden = !reg; });
  document.getElementById('gateSubmit').textContent = reg ? 'ثبت‌نام و دریافت رمز' : 'ورود';
  document.querySelectorAll('#gateTabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  gateMsg('برای دیدن بدهی و شارژ واحد خودتان وارد شوید.');
};
window.gateSubmit = async function() {
  const reg = document.getElementById('gateForm').dataset.mode === 'register';
  const phone = normPhone(document.getElementById('gatePhone').value);
  const name = ['gateName', 'gateFamily'].map(id => document.getElementById(id).value.trim());
  if (reg && name.some(x => x.length < 2)) return gateMsg('نام و نام خانوادگی را وارد کنید.');
  const pass = reg ? newCode() : faDigits(document.getElementById('gatePass').value).trim();
  if (!validPhone(phone)) return gateMsg('شماره موبایل را کامل وارد کنید (مثل ۰۹۱۲۱۲۳۴۵۶۷).');
  if (pass.length < 6) return gateMsg('رمز باید حداقل ۶ حرف یا رقم باشد.');
  const btn = document.getElementById('gateSubmit'); btn.disabled = true;
  onValue(ref(window.db, 'apartment/login/' + phone + '/gen'), async snap => {
    const gen = snap.val();
    try {
      if (!gen) gateMsg('این شماره ثبت نشده است. به مدیر ساختمان خبر دهید.');
      else {
        await (reg ? createUserWithEmailAndPassword : signInWithEmailAndPassword)(window.auth, `${phone}.${gen}${UNIT_DOMAIN}`, pass);
        if (reg) {
          showCode('رمز شما', pass, 'همین حالا آن را یادداشت کنید یا عکس بگیرید. دوباره نمایش داده نمی‌شود.');
          await update(ref(window.db, 'apartment/access/' + phone), { name: name.join(' ').slice(0, 60) }).catch(console.error);
        }
      }
    } catch (e) {
      if (e.code === 'auth/email-already-in-use') {
        gateMode('login');
        newsQueue = [{ type: 'warning', title: 'این شماره از قبل ثبت شده است', text: 'با رمزتان «ورود» را بزنید.\nاگر رمز را ندارید، از مدیر ساختمان رمز جدید بگیرید.' }];
        paintNews();
      }
      gateMsg(e.code === 'auth/email-already-in-use' ? 'این شماره از قبل ثبت شده است. با رمزتان «ورود» را بزنید یا از مدیر رمز جدید بگیرید.'
        : reg ? 'ثبت‌نام انجام نشد. اینترنت را بررسی کنید.' : 'شماره یا رمز درست نیست.');
    }
    btn.disabled = false;
  }, () => { btn.disabled = false; gateMsg('ارتباط برقرار نشد. دوباره تلاش کنید.'); }, { onlyOnce: true });
};

const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8, '0');
const showCode = (title, code, message) => notify('warning', `${title}: ${code}`, message);

// حساب تازه روی یک اتصال جداگانه ساخته می‌شود تا مدیر از حساب خودش خارج نشود
let helperAuth;
async function createUnitAccount(email, code) {
  const base = 'https://www.gstatic.com/firebasejs/10.8.0/';
  const [{ initializeApp }, a] = await Promise.all([import(base + 'firebase-app.js'), import(base + 'firebase-auth.js')]);
  helperAuth ||= a.initializeAuth(initializeApp(window.auth.app.options, 'unit-helper'), { persistence: a.inMemoryPersistence });
  await a.createUserWithEmailAndPassword(helperAuth, email, code);
  await a.signOut(helperAuth);
}

// ─── اعلان‌ها و پاپ‌آپ‌ها ───
const DEFAULT_GATE_TEXT = '⚠️ {تعداد} واحد ثبت شده است.\nشما فقط یک بار می‌توانید برای واحد خودتان ثبت‌نام کنید. بعد از ثبت‌نام، روی همین گوشی دیگر لازم نیست رمز وارد کنید و هر بار می‌توانید بدهی‌های خودتان را ببینید.\nرمزی را که می‌گیرید نگه دارید؛ برای گوشی دیگر لازم می‌شود.';
const NEWS_TYPES = { warning: ['⚠️', 'اخطار'], memorial: ['🕯️', 'ترحیم و یادبود'], event: ['🎉', 'مراسم'], info: ['📢', 'اطلاعیه'] };
let newsQueue = [], editingNews = null;
const seenNews = new Map();
const NEWS_ANIMS = { zoom: 'بزرگ‌شدن', slide: 'بالا آمدن', shake: 'لرزش', flash: 'چشمک‌زن' };
const newsList = () => Object.values(appData.settings.popups || {});
function paintNews() {
  const n = newsQueue[0], box = document.getElementById('newsPop');
  box.hidden = !n;
  if (!n) return;
  box.dataset.type = n.type;
  box.dataset.anim = n.anim || '';
  document.getElementById('newsIcon').textContent = (NEWS_TYPES[n.type] || NEWS_TYPES.info)[0];
  document.getElementById('newsTitle').textContent = n.title;
  document.getElementById('newsText').textContent = n.text;
}
// زمان‌بندی: تأخیر بعد از ورود (ثانیه) و تکرار (دقیقه؛ صفر یعنی هر بار ورود یک بار)
let viewStart = 0, newsTimer = null;
const lastShown = (key, value) => { try { if (value) localStorage.setItem('news:' + key, value); return Number(localStorage.getItem('news:' + key)) || 0; } catch (e) { return 0; } };
function tickNews() {
  const now = Date.now();
  let added = false;
  newsList().filter(n => n.active && now - viewStart >= (n.delay || 0) * 1000 && !newsQueue.some(q => q.id === n.id)).forEach(n => {
    const key = n.id + ':' + (n.ver || 0), every = (n.every || 0) * 60000;
    const last = seenNews.get(key) || (every ? lastShown(key) : 0);
    if (last && (!every || now - last < every)) return;
    seenNews.set(key, now); lastShown(key, now); newsQueue.push(n); added = true;
  });
  if (added && newsQueue.length && document.getElementById('newsPop').hidden) paintNews();
}
function queueNews() {
  if (!newsTimer) { viewStart = Date.now(); newsTimer = setInterval(tickNews, 1000); }
  tickNews();
}
window.nextNews = () => {
  newsQueue.shift(); document.getElementById('newsPop').hidden = true;
  setTimeout(paintNews, 250);
};

function popupsTab() {
  const e = newsList().find(n => n.id === editingNews) || { type: 'info', title: '', text: '' };
  const rows = newsList().map(n => `<div class="ac-row"><b>${(NEWS_TYPES[n.type] || NEWS_TYPES.info)[0]} ${esc(n.title)}</b><small>${n.active ? 'روشن' : 'خاموش'} · ${n.delay ? 'بعد از ' + n.delay.toLocaleString('fa-IR') + ' ثانیه' : 'فوری'} · ${n.every ? 'هر ' + n.every.toLocaleString('fa-IR') + ' دقیقه' : 'هر بار ورود'}</small>
    <span><button class="btn btn-secondary" onclick="newsAct('${n.id}','toggle')">${n.active ? 'خاموش کن' : 'نمایش بده'}</button> <button class="btn btn-primary" onclick="newsAct('${n.id}','edit')">✏️ ویرایش</button> <button class="btn btn-secondary" onclick="newsAct('${n.id}','preview')">پیش‌نمایش</button> <button class="pn-del" onclick="newsAct('${n.id}','delete')">حذف</button></span></div>`).join('');
  return `<div class="pn-section">
    <div class="pn-box"><h4>✏️ متن اخطار پنجره‌ی ثبت‌نام</h4>
      <textarea id="nwGate" class="form-control" rows="6">${esc(appData.settings.gateText || DEFAULT_GATE_TEXT)}</textarea>
      <div class="pn-hint">عبارت {تعداد} با تعداد واحدها جایگزین می‌شود.</div>
      <button class="btn btn-primary" onclick="saveGateText()">ذخیره‌ی متن</button></div>
    <div class="pn-box"><h4>${editingNews ? 'ویرایش پاپ‌آپ' : '➕ پاپ‌آپ جدید'}</h4>
      <select id="nwType" class="form-control">${Object.entries(NEWS_TYPES).map(([k, v]) => `<option value="${k}" ${e.type === k ? 'selected' : ''}>${v[0]} ${v[1]}</option>`).join('')}</select>
      <input id="nwTitle" class="form-control" maxlength="80" placeholder="عنوان" value="${esc(e.title)}">
      <textarea id="nwText" class="form-control" rows="4" maxlength="1000" placeholder="متن">${esc(e.text)}</textarea>
      <label>چند ثانیه بعد از ورود نمایش داده شود؟ (۰ = فوری)</label>
      <input id="nwDelay" type="number" min="0" class="form-control" value="${e.delay || 0}">
      <label>تکرار</label>
      <div class="nw-every"><input id="nwEvery" type="number" min="0" class="form-control" value="${e.every ? (e.every % 1440 === 0 ? e.every / 1440 : e.every % 60 === 0 ? e.every / 60 : e.every) : 0}">
      <select id="nwUnit" class="form-control">${[[1, 'دقیقه'], [60, 'ساعت'], [1440, 'روز']].map(([v, l]) => `<option value="${v}" ${v === (e.every && e.every % 1440 === 0 ? 1440 : e.every && e.every % 60 === 0 ? 60 : 1) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="pn-hint">عدد ۰ یعنی هر بار که لینک را باز کند، یک بار. مثلاً «۱ ساعت» یعنی حداکثر هر یک ساعت یک بار.</div>
      <label>انیمیشن</label>
      <select id="nwAnim" class="form-control">${Object.entries(NEWS_ANIMS).map(([k, l]) => `<option value="${k}" ${(e.anim || 'zoom') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn btn-success" onclick="saveNews()">${editingNews ? 'ذخیره‌ی تغییرات' : 'ساختن و نمایش به ساکنین'}</button></div>
    <div class="pn-box"><h4>پاپ‌آپ‌های ساخته‌شده</h4>${rows || '<div class="pn-empty">هنوز پاپ‌آپی ساخته نشده است.</div>'}</div></div>`;
}
const commitNews = list => { appData.settings.popups = list; saveData(); renderPanel(); };
window.saveGateText = () => {
  if (!isAdmin) return;
  appData.settings.gateText = document.getElementById('nwGate').value.trim(); saveData(); renderPanel();
  toast('ذخیره شد', 'متن پنجره‌ی ثبت‌نام');
};
window.saveNews = () => {
  if (!isAdmin) return;
  const [type, title, text] = ['nwType', 'nwTitle', 'nwText'].map(i => document.getElementById(i).value.trim());
  if (!title || !text) return notify('warning', 'ناقص است', 'عنوان و متن را وارد کنید.');
  const num = i => Math.max(0, Math.round(Number(document.getElementById(i).value) || 0));
  const data = { type, title, text, delay: num('nwDelay'), every: num('nwEvery') * Number(document.getElementById('nwUnit').value), anim: document.getElementById('nwAnim').value, ver: Date.now() };
  const list = newsList(), old = list.find(n => n.id === editingNews);
  if (old) Object.assign(old, data);
  else list.push({ id: newGen(), active: true, ...data });
  editingNews = null; commitNews(list);
};
window.newsAct = async (id, act) => {
  if (!isAdmin) return;
  const list = newsList(), n = list.find(x => x.id === id);
  if (act === 'edit') { editingNews = id; renderPanel(); return document.getElementById('nwTitle').scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  if (act === 'preview') { newsQueue = [n]; return paintNews(); }
  if (act === 'toggle') { n.active = !n.active; return commitNews(list); }
  if (!await showDialog({ type: 'warning', title: 'حذف پاپ‌آپ؟', message: n.title, confirmText: 'حذف', cancelText: 'انصراف' })) return;
  if (editingNews === id) editingNews = null;
  commitNews(list.filter(x => x.id !== id));
};

// ─── زنگ اعلان مدیر ───
let knownPending = null;
const pendingList = () => appData.settings?.needApproval === false ? [] : (appData.people || []).filter(p => p.gen && accessMap[p.phone]?.lastSeen && accessMap[p.phone].approved !== p.gen);
function updateBell() {
  if (!isAdmin) return;
  const list = pendingList(), count = document.getElementById('bellCount'), btn = document.getElementById('bellBtn');
  count.hidden = !list.length; count.textContent = list.length.toLocaleString('fa-IR');
  btn.classList.toggle('alert', list.length > 0);
  if (knownPending && list.some(p => !knownPending.has(p.id))) toast('درخواست تازه', 'یک ساکن منتظر تأیید شماست');
  knownPending = new Set(list.map(p => p.id));
  document.getElementById('bellPanel').innerHTML = `<h4>منتظر تأیید</h4>${list.map(p => `<div class="bell-row"><div><b>${esc(p.name)}</b><small>${esc(accessMap[p.phone].name || '')} · <span dir="ltr">${esc(p.phone)}</span></small></div><button class="btn btn-success" onclick="acApprove('${p.id}')">تأیید</button></div>`).join('') || '<p>درخواستی وجود ندارد.</p>'}<button class="btn btn-secondary" onclick="bellManage()">مدیریت دسترسی‌ها</button>`;
}
const setBell = open => { document.getElementById('bellPanel').hidden = !open; document.getElementById('bellBtn').setAttribute('aria-expanded', open); };
window.toggleBell = () => { updateBell(); setBell(document.getElementById('bellPanel').hidden); };
window.bellManage = () => { setBell(false); panelTab = 'access'; openAdminPanel(); };
document.addEventListener('click', e => { if (!e.composedPath().some(x => x.id === 'bellWrap')) setBell(false); });

// ─── تب دسترسی ساکنین ───
function accessTab() {
  const rows = appData.people.map(p => {
    const a = accessMap[p.phone] || {}, ok = p.gen && a.approved === p.gen;
    const state = !p.phone ? 'شماره ثبت نشده' : !a.lastSeen ? 'هنوز وارد نشده' : ok || appData.settings.needApproval === false ? 'فعال' : 'منتظر تأیید شما';
    return `<div class="ac-row"><b>${esc(p.name)}</b>
      <input class="form-control" type="tel" dir="ltr" placeholder="09…" value="${esc(p.phone || '')}" onchange="acPhone('${p.id}', this.value)">
      <small>${a.name ? 'ثبت‌نام: ' + esc(a.name) + ' · ' : ''}${state}${a.lastSeen ? ' · آخرین ورود: ' + new Date(a.lastSeen).toLocaleString('fa-IR') : ''}</small>
      <span>${a.lastSeen && !ok ? `<button class="btn btn-success" onclick="acApprove('${p.id}')">تأیید</button>` : ''}
      ${p.phone ? `<button class="pn-del" onclick="acReset('${p.id}')">رمز جدید</button>` : ''}</span></div>`;
  }).join('');
  return `<div class="pn-section"><div class="pn-box"><h4>🔑 دسترسی ساکنین</h4>
    <div class="pn-flex"><span>قبل از دیدن حساب، تأیید من لازم باشد</span><label class="pn-switch"><input type="checkbox" ${appData.settings.needApproval !== false ? 'checked' : ''} onchange="pnSetting('needApproval', this.checked); renderPanel()"><span></span></label></div>
    ${rows}</div></div>`;
}
const newGen = () => Date.now().toString(36);
window.acPhone = function(id, value) {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === id), phone = normPhone(value);
  if (value.trim() && !validPhone(phone)) { notify('warning', 'شماره نادرست است', 'شماره باید ۱۱ رقم و با ۰۹ شروع شود.'); return renderPanel(); }
  if (phone && appData.people.some(x => x.id !== id && x.phone === phone)) { notify('warning', 'شماره تکراری است', 'این شماره برای واحد دیگری ثبت شده است.'); return renderPanel(); }
  if (p.phone) remove(ref(window.db, 'apartment/access/' + p.phone));
  if (phone) { p.phone = phone; p.gen = newGen(); } else { delete p.phone; delete p.gen; }
  saveData(); renderPanel();
};
window.acApprove = function(id) {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === id);
  update(ref(window.db, 'apartment/access/' + p.phone), { approved: p.gen });
};
window.acReset = async function(id) {
  const p = appData.people.find(x => x.id === id);
  if (!isAdmin || !await showDialog({ type: 'warning', title: `رمز جدید برای «${p.name}»؟`, message: 'رمز و ورود قبلی باطل می‌شود.', confirmText: 'بساز', cancelText: 'انصراف' })) return;
  const gen = newGen(), code = newCode(), name = accessMap[p.phone]?.name || p.name;
  try {
    await createUnitAccount(`${p.phone}.${gen}${UNIT_DOMAIN}`, code);
    await set(ref(window.db, 'apartment/access/' + p.phone), { approved: gen, name });
  } catch (e) {
    console.error(e);
    return notify('warning', 'رمز ساخته نشد', 'اینترنت و تنظیمات Firebase را بررسی کنید. رمز قبلی تغییری نکرد.');
  }
  p.gen = gen; saveData(); renderPanel();
  showCode('رمز جدید', code, `برای شماره‌ی ${p.phone} بفرستید. ساکن «قبلاً رمز دارم» را بزند. این رمز دوباره نمایش داده نمی‌شود.`);
};

function saveData() {
  if (!window.db || !isAdmin) return; // نوشتن فقط برای مدیر
  set(ref(window.db, DATA_PATH), appData);
}

// ═══════════ رندر جدول ═══════════
function render() {
  if (!appData || !appData.columns) return;

  const showTotCol = appData.settings.showTotalCol !== false && appData.people.some(p => ownerRemOf(p) > 0);

  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tbody');
  const tfoot = document.getElementById('tableFoot');
  
  let thHtml = '<tr><th style="width:3%">#</th>';
  thHtml += '<th style="width:16%">نام واحد</th>';
  visCols().forEach(col => { thHtml += `<th>${esc(col.label)}</th>`; });
  
  thHtml += `<th style="width:15%">مانده بدهی<small>سهم مستاجر</small></th>${showTotCol ? '<th>جمع کل<small>مستاجر + مالک</small></th>' : ''}<th class="action-col" style="width:3%"></th></tr>`;
  thead.innerHTML = thHtml;

  tbody.innerHTML = '';
  let visibleCount = 0, grandTotal = 0, sPaidTotal = 0, allGrand = 0, ownerGrand = 0;
  let colSums = {};
  appData.columns.forEach(c => colSums[c.id] = 0);

  appData.people.forEach((person, index) => {
    let rowRemaining = 0;
    
    let rowHtml = `<tr data-pid="${person.id}"><td>${(index + 1).toLocaleString('fa-IR')}</td>`;
    
    rowHtml += `<td class="name"><div class="name-wrap">
      <span>${esc(person.name)}</span>
      <div style="display:flex; gap:2px;">
        ${isAdmin ? `<button class="th-btn" onclick="openPaymentModal('${person.id}')" title="ثبت پرداخت/واریزی">${MONEY_SVG}</button>` : ''}
        ${isAdmin ? `<button class="th-btn edit" onclick="openEditPersonModal('${person.id}')" title="ویرایش نام">✎</button>` : ''}
        ${isAdmin ? `<button class="th-btn del" onclick="askDeletePerson('${person.id}')" title="حذف">×</button>` : ''}
      </div>
    </div></td>`;
    
    visCols().forEach(col => {
      const key = `${person.id}:${col.id}`;
      const amount = appData.amounts[key] || 0;
      const isPaid = appData.paid[key] || false;
      
      let cellPartialSum = 0;
      if (appData.partialPayments && appData.partialPayments[person.id] && appData.partialPayments[person.id][col.id]) {
        cellPartialSum = appData.partialPayments[person.id][col.id].reduce((sum, p) => sum + p.amount, 0);
      }

      const cellRemaining = amount - cellPartialSum;
      const cSum = creditSum(person.id, col.id);
      // توضیحات، پرداخت‌های جزئی و کسر از اعتبار در بخش «نکات» زیر جدول نوشته می‌شوند
      const hasSplit = appData.columns.some(c => c.splitOf === col.id && (appData.amounts[`${person.id}:${c.id}`] || 0) > 0);
      const noteMark = ((appData.details[key] && cellRemaining > 0) || cellPartialSum > 0 || hasSplit) ? '<sup class="nref">*</sup>' : '';

      if (isLandlordCharge(person, col)) {
        const llRem = remainingOf(person.id, col.id);
        rowHtml += amount > 0
          ? `<td><span class="ll-tag">با مالک</span><span class="ll-amt${llRem > 0 ? '' : ' ok'}">${llRem > 0 ? fmt(llRem) : '✓ تسویه'}</span></td>`
          : `<td><span style="color:#9ca3af;">—</span></td>`;
        return;
      }

      if (amount === 0) {
        if (col.type === 'fixed') {
          rowHtml += NOT_APPLICABLE.includes(key)
            ? `<td><span style="color:#9ca3af; font-weight:bold;">-</span></td>`
            : `<td><span class="prev-paid">تسویه</span></td>`;
        } else {
          rowHtml += `<td><span style="color:#9ca3af;">—</span></td>`;
        }
      } else if (isPaid || cellRemaining <= 0) {
        rowHtml += `<td><div class="cell-ok"><span class="paid-anim">${CHECK_SVG} تسویه${noteMark}</span>${isAdmin && isPaid ? `<button class="tog-btn undo" onclick="togglePaid('${person.id}','${col.id}')">↺</button>` : (isAdmin && cSum > 0 ? `<button class="tog-btn undo" onclick="undoCredit('${person.id}','${col.id}')" title="لغو کسر از اعتبار">↺</button>` : '')}</div></td>`;
        sPaidTotal += amount; // جمع مبلغ کل تسویه شده
      } else {
        rowRemaining += cellRemaining;
        colSums[col.id] += cellRemaining;
        sPaidTotal += cellPartialSum; // ⬅️ اضافه شدن مبالغ پرداخت جزئی به جمع کل پرداختی
        rowHtml += `<td><span class="amt">${fmt(cellRemaining)}${noteMark}</span>${isAdmin ? `<button class="tog-btn" onclick="togglePaid('${person.id}','${col.id}')">${TRASH_SVG}</button>` : ''}</td>`;
      }
    });
    
    let totalHtml;
    if (rowRemaining > 0) {
      totalHtml = `<span class="total-cell">${fmt(rowRemaining)}</span>`;
    } else {
      totalHtml = `<span class="badge-settled">تسویه شد</span>`;
    }
    
    const ownerRem = ownerRemOf(person);
    const allRem = rowRemaining + ownerRem;
    ownerGrand += ownerRem;
    if (ownerRem > 0) allGrand += allRem;
    const allHtml = !showTotCol ? '' : (ownerRem > 0
      ? `<td class="all-cell"><span class="all-big">${fmt(allRem)}</span><small>مستاجر ${fmt(rowRemaining)} + مالک ${fmt(ownerRem)}</small></td>`
      : '<td class="all-cell"></td>');
    rowHtml += `<td>${totalHtml}</td>${allHtml}<td class="action-col"></td></tr>`;
    
    tbody.innerHTML += rowHtml;
    
    if (rowRemaining > 0) visibleCount++;
    grandTotal += rowRemaining;
  });

  let footHtml = `<tr><td colspan="2">جمع</td>`;
  visCols().forEach(col => {
    footHtml += `<td>${colSums[col.id] === 0 ? '—' : fmt(colSums[col.id])}</td>`;
  });
  footHtml += `<td class="total-cell">${fmt(grandTotal)}</td>${showTotCol ? `<td class="total-cell">${fmt(allGrand)}</td>` : ''}<td class="action-col"></td></tr>`;
  tfoot.innerHTML = footHtml;

  document.getElementById('debtCount').textContent = visibleCount.toLocaleString('fa-IR');
  document.getElementById('grandTotal2').textContent = fmt(grandTotal);
  const hasOwnerPart = ownerGrand > 0;
  document.getElementById('lblRemain').textContent = hasOwnerPart ? '❌ مانده‌ی ساکنین (سهم مستاجر):' : '❌ جمع مانده:';
  document.getElementById('sumOwnerWrap').style.display = hasOwnerPart ? '' : 'none';
  document.getElementById('sumAllWrap').style.display = hasOwnerPart ? '' : 'none';
  document.getElementById('sumOwner').textContent = fmt(ownerGrand);
  document.getElementById('sumAll').textContent = fmt(grandTotal + ownerGrand);
  
  lastPaidTotal = sPaidTotal;
  const displayTotal = Math.max(0, sPaidTotal - (appData.resetPaidView || 0));
  document.getElementById('sumPaidTotal').textContent = fmt(displayTotal);
  renderOwnerTable();
  renderNotes();
  if (isDrawerOpen()) renderDrawer();
}

// ═══════════ جدول مالکین (واحدهای اجاره‌ای) ═══════════
// ═══════════ نکات زیر جدول (خودکار) ═══════════
const noteCls = l => l.startsWith('➕') ? 'n-plus' : l.startsWith('➖') ? 'n-minus' : l.startsWith('↩') ? 'n-ref' : l.startsWith('💳') ? 'n-bal' : '';
const noteText = l => l.replace(/^(➕|➖|↩️|💳)\s*/, '');
const noteIcon = l => l.startsWith('➕') ? '<i class="ni p">+</i>' : l.startsWith('➖') ? '<i class="ni m">−</i>' : l.startsWith('↩') ? '<i class="ni r">↩</i>' : l.startsWith('💳') ? '<i class="ni b">=</i>' : '';
const noteLi = l => `<li class="${noteCls(l)}">${noteIcon(l)}${esc(noteText(l))}</li>`;
function noteLines(p) {
  const lines = [];
  appData.columns.forEach(col => {
    const key = `${p.id}:${col.id}`;
    const ll = isLandlordCharge(p, col) ? ' (سهم مالک)' : '';
    const d = appData.details[key];
    if (d && remainingOf(p.id, col.id) > 0) lines.push(`${col.label}${ll}: ${d}`);
    if (col.hidden && (appData.amounts[key] || 0) > 0) {
      const base = appData.columns.find(c => c.id === col.splitOf), own = appData.amounts[key], ten = base ? (appData.amounts[`${p.id}:${base.id}`] || 0) : 0;
      lines.push(`${base ? base.label : col.label}: از کل ${fmt(own + ten)} تومان، ${fmt(own)} سهم مالک و ${fmt(ten)} سهم مستاجر است`);
    }
    Object.values(appData.partialPayments?.[p.id]?.[col.id] || []).filter(x => x.source !== 'credit').forEach(x =>
      lines.push(`${fmt(x.amount)} تومان از «${col.label}»${ll} پرداخت شد${x.date ? ' (' + x.date + ')' : ''}${x.note ? ' — ' + x.note : ''}`));
  });
  return lines;
}
function ledgerLines(p) {
  if (!appData.settings.showCredit) return [];
  const lines = [];
  ledgerOf(p.id).forEach(e => {
    const t = ledgerText(e);
    if (e.type === 'deposit') lines.push(`➕ افزایش اعتبار: ${fmt(e.amount)} تومان (${e.date})${e.note ? ' — ' + e.note : ''}`);
    else if (e.type === 'deduct') lines.push(`➖ کسر از اعتبار: ${fmt(e.amount)} تومان — ${t.reason}`);
    else lines.push(`↩️ برگشت وجه به ساکن: ${fmt(e.amount)} تومان (${e.date})${e.note ? ' — ' + e.note : ''}`);
  });
  const bal = creditBalance(p.id);
  if (bal > 0) lines.push(`💳 اعتبار باقی‌مانده: ${fmt(bal)} تومان`);
  return lines;
}
function buildNotes(onlyId) {
  const blocks = [];
  appData.people.forEach(p => {
    if (onlyId && p.id !== onlyId) return;
    const lines = noteLines(p).concat(ledgerLines(p));
    if (lines.length) blocks.push({ name: p.name, lines });
  });
  return blocks;
}
function renderNotes() {
  const box = document.getElementById('notesSection');
  if (!box) return;
  const general = (appData.settings.generalNotes || '').split('\n').map(x => x.trim()).filter(Boolean);
  const blocks = [];
  appData.people.forEach(p => {
    const lines = noteLines(p), L = appData.settings.showCredit ? ledgerWithBalance(p.id) : [];
    if (!lines.length && !L.length) return;
    const table = L.length ? `<div class="nt-wrap"><table class="nt"><thead><tr><th>تاریخ</th><th>شرح</th><th>مبلغ</th><th>مانده</th></tr></thead><tbody>${L.map(({ e, bal }) => {
      const t = ledgerText(e), plus = e.type === 'deposit';
      return `<tr class="${plus ? 'cr-p' : (e.type === 'refund' ? 'cr-r' : 'cr-m')}"><td>${esc(e.date)}</td><td>${noteIcon(plus ? '➕' : (e.type === 'refund' ? '↩' : '➖'))}${esc(t.label.replace(/^[^\s]+\s/, ''))}${t.reason ? `<small>${esc(t.reason)}</small>` : ''}</td><td class="${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${fmt(e.amount)}</td><td>${fmt(bal)}</td></tr>`;
    }).join('')}</tbody></table></div>` : '';
    blocks.push(`<div class="note-block"><b>${esc(p.name)}</b>${lines.length ? `<ul>${lines.map(noteLi).join('')}</ul>` : ''}${table}</div>`);
  });
  if (!general.length && !blocks.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="notes-card"><div class="notes-title">📝 نکات</div>
    ${general.length ? `<ul class="notes-general">${general.map(g => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
    <div class="notes-grid">${blocks.join('')}</div></div>`;
}

function renderOwnerTable() {
  const box = document.getElementById('ownerSection');
  if (!box) return;
  const st = appData.settings;
  const ownerBtn = document.getElementById('ownerToggleBtn');
  if (ownerBtn) ownerBtn.textContent = `🏠 جدول مالکین: ${st.showOwnerTable ? 'روشن' : 'خاموش'}`;
  const tenants = appData.people.filter(isTenant);
  const cols = appData.columns.filter(c => c.payer === 'owner' && (!c.hidden || tenants.some(t => (appData.amounts[`${t.id}:${c.id}`] || 0) > 0)));
  if (!st.showOwnerTable || !tenants.length || !cols.length) { box.innerHTML = ''; return; }

  const colSum = {}; let total = 0;
  const rows = tenants.map((p, i) => {
    let rem = 0;
    const tds = cols.map(c => {
      const key = `${p.id}:${c.id}`;
      const amount = appData.amounts[key] || 0;
      const r = remainingOf(p.id, c.id);
      colSum[c.id] = (colSum[c.id] || 0) + r; rem += r;
      if (!amount) return '<td><span style="color:#9ca3af;">—</span></td>';
      if (r <= 0) return `<td><div class="cell-ok"><span class="paid-anim">${CHECK_SVG} تسویه</span>${isAdmin && appData.paid[key] ? `<button class="tog-btn undo" onclick="togglePaid('${p.id}','${c.id}')">↺</button>` : ''}</div></td>`;
      const ps = partialSum(p.id, c.id);
      return `<td><span class="amt">${fmt(r)}${ps > 0 ? '<sup class="nref">*</sup>' : ''}</span>${isAdmin ? `<button class="tog-btn" onclick="togglePaid('${p.id}','${c.id}')">${TRASH_SVG}</button>` : ''}</td>`;
    }).join('');
    total += rem;
    return `<tr data-pid="${p.id}"><td>${(i + 1).toLocaleString('fa-IR')}</td>
      <td class="name"><div class="name-wrap"><span>${esc(p.name)}</span>${isAdmin ? `<div style="display:flex; gap:2px;"><button class="th-btn" onclick="openPaymentModal('${p.id}','owner')" title="ثبت واریزی مالک">${MONEY_SVG}</button></div>` : ''}</div></td>
      <td>${esc(p.landlord || '—')}</td>${tds}
      <td>${rem > 0 ? `<span class="total-cell">${fmt(rem)}</span>` : '<span class="badge-settled">تسویه شد</span>'}</td></tr>`;
  }).join('');

  box.innerHTML = `<div class="owner-card">
    <div class="owner-title">${esc(st.ownerTitle)}</div>
    ${st.ownerNote ? `<div class="owner-note">${esc(st.ownerNote)}</div>` : ''}
    <div class="table-wrapper"><table>
      <thead><tr><th style="width:3%">#</th><th>واحد (مستاجر)</th><th>مالک</th>${cols.map(c => `<th>${esc(c.label)}</th>`).join('')}<th>مانده</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr><td colspan="3">جمع</td>${cols.map(c => `<td>${colSum[c.id] ? fmt(colSum[c.id]) : '—'}</td>`).join('')}<td class="total-cell">${fmt(total)}</td></tr></tfoot>
    </table></div>
    ${noticeText() ? `<div class="owner-notice"><b>📌 توجه مهم</b>${esc(noticeText())}</div>` : ''}</div>`;
}
window.toggleOwnerTable = function() {
  if (!isAdmin) return;
  appData.settings.showOwnerTable = !appData.settings.showOwnerTable;
  saveData(); render();
}

// ═══════════ توابع ثبت پرداخت (واریزی) ═══════════
window.openPaymentModal = function(id, scope = 'tenant') {
  if (!isAdmin) return;
  const person = appData.people.find(p => p.id === id);
  const name = person?.name || '';
  document.getElementById('paymentPersonName').innerText = scope === 'owner' ? `سهم مالک (${person?.landlord || '—'}) — واحد: ${name}` : `شخص: ${name}`;
  document.getElementById('paymentAmountInput').value = '';
  
  const today = new Date().toLocaleDateString('fa-IR');
  document.getElementById('paymentDateInput').value = today;

  const select = document.getElementById('paymentColumnSelect');
  select.innerHTML = '';
  
  colsFor(person, scope).forEach(col => {
    const key = `${id}:${col.id}`;
    const amount = appData.amounts[key] || 0;
    const isPaid = appData.paid[key] || false;
    
    let cellPartialSum = 0;
    if (appData.partialPayments && appData.partialPayments[id] && appData.partialPayments[id][col.id]) {
      cellPartialSum = appData.partialPayments[id][col.id].reduce((sum, p) => sum + p.amount, 0);
    }
    
    const remaining = amount - cellPartialSum;
    
    if (remaining > 0 && !isPaid) {
      const option = document.createElement('option');
      option.value = col.id;
      option.textContent = `${col.label} (باقیمانده: ${fmt(remaining)})`;
      select.appendChild(option);
    }
  });

  if (select.innerHTML === '') {
    const option = document.createElement('option');
    option.textContent = 'هیچ بدهی باقی نمانده است';
    select.appendChild(option);
  }

  renderPaymentHistory(id);
  
  document.getElementById('paymentModal').dataset.personId = id;
  document.getElementById('paymentModal').dataset.scope = scope;
  document.getElementById('paymentModal').classList.add('active');
  setTimeout(() => document.getElementById('paymentAmountInput').focus(), 300);
}

function renderPaymentHistory(personId) {
  const list = document.getElementById('paymentHistoryList');
  list.innerHTML = '';
  
  let hasHistory = false;
  if (appData.partialPayments && appData.partialPayments[personId]) {
    for (const colId in appData.partialPayments[personId]) {
      Object.values(appData.partialPayments[personId][colId]).forEach((p, index) => {
        hasHistory = true;
        const col = appData.columns.find(c => c.id === colId);
        const colName = col ? col.label : 'نامشخص';
        
        const li = document.createElement('li');
        li.innerHTML = `
          <span style="font-size:9pt;">${esc(p.date)} - <b style="color:var(--success);">${fmt(p.amount)} تومان</b> (بابت: ${esc(colName)})${p.source === 'credit' ? ' 💳 از اعتبار' : ''}${p.note ? ' — ' + esc(p.note) : ''}</span>
          <button class="btn-reset-user" onclick="deletePayment('${personId}', '${colId}', ${index})" style="padding: 2px 8px; font-size: 8pt;">حذف</button>
        `;
        list.appendChild(li);
      });
    }
  }

  if (!hasHistory) {
    list.innerHTML = '<li style="justify-content:center; color:#9ca3af; font-size:8.5pt;">هیچ واریزی ثبت نشده است.</li>';
  }
}

window.deletePayment = async function(personId, colId, index) {
  if (!isAdmin) return;
  const ok = await showDialog({ type: 'danger', title: 'حذف این واریزی؟', message: 'این واریزی از تاریخچه حذف می‌شود و مبلغ آن دوباره به بدهی برمی‌گردد.', confirmText: 'بله، حذف شود', cancelText: 'انصراف' });
  if (!ok) return;
  
  appData.partialPayments[personId][colId] = Object.values(appData.partialPayments[personId][colId]);
  const removed = appData.partialPayments[personId][colId].splice(index, 1)[0];
  if (removed && removed.ledgerId) appData.ledger[personId] = ledgerOf(personId).filter(e => e.id !== removed.ledgerId); // اعتبار برمی‌گردد
  if (appData.partialPayments[personId][colId].length === 0) {
    delete appData.partialPayments[personId][colId];
  }
  if (Object.keys(appData.partialPayments[personId]).length === 0) {
    delete appData.partialPayments[personId];
  }
  
  saveData();
  renderPaymentHistory(personId);
  render();
}

window.closePaymentModal = function() {
  document.getElementById('paymentModal').classList.remove('active');
}

window.confirmAddPayment = async function() {
  if (!isAdmin) return;
  const personId = document.getElementById('paymentModal').dataset.personId;
  const scope = document.getElementById('paymentModal').dataset.scope || 'tenant';
  const firstCol = document.getElementById('paymentColumnSelect').value;
  const amount = parseInt(document.getElementById('paymentAmountInput').value);
  const date = document.getElementById('paymentDateInput').value.trim();

  if (!amount || amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً یک مبلغ معتبر وارد کنید.'); return; }
  if (!date) { notify('warning', 'تاریخ وارد نشده', 'لطفاً تاریخ پرداخت را وارد کنید.'); return; }

  const cells = colsFor(appData.people.find(p => p.id === personId), scope)
    .map(col => ({ col, rem: remainingOf(personId, col.id) }))
    .filter(c => c.rem > 0);
  if (!cells.length) { notify('info', 'بدهی باقی‌مانده ندارد', 'تمام بدهی‌های این شخص تسویه شده است.'); return; }

  const total = cells.reduce((s, c) => s + c.rem, 0);
  if (amount > total) { notify('error', 'مبلغ بیشتر از بدهی است', `کل بدهی باقی‌مانده این شخص ${fmt(total)} تومان است.`); return; }

  // اول از ستون انتخابی، سپس به ترتیب ستون‌های بعدی
  const ordered = [...cells.filter(c => c.col.id === firstCol), ...cells.filter(c => c.col.id !== firstCol)];
  let left = amount;
  const parts = [];
  for (const c of ordered) {
    if (left <= 0) break;
    const take = Math.min(left, c.rem);
    parts.push({ col: c.col, take });
    left -= take;
  }

  if (parts.length > 1) {
    const ok = await showDialog({
      type: 'warning', icon: '🔀', title: 'تقسیم خودکار واریزی',
      message: 'مبلغ از بدهی ستون انتخابی بیشتر است؛ باقی‌مانده از ستون‌های بعدی کم می‌شود.',
      rows: parts.map(p => [p.col.label, fmt(p.take) + ' تومان']),
      total: ['مجموع واریزی', fmt(amount) + ' تومان'],
      confirmText: 'تأیید و ثبت', cancelText: 'انصراف'
    });
    if (!ok) return;
  }

  appData.partialPayments[personId] = appData.partialPayments[personId] || {};
  parts.forEach(({ col, take }) => {
    const arr = appData.partialPayments[personId][col.id] = Object.values(appData.partialPayments[personId][col.id] || []);
    arr.push({ amount: take, date });
  });

  saveData();
  document.getElementById('paymentAmountInput').value = '';
  openPaymentModal(personId, scope);
  render();
  showDialog({ type: 'success', title: 'واریزی ثبت شد', message: `مبلغ ${fmt(amount)} تومان با موفقیت کسر شد.`, confirmText: 'باشه' });
}

// ═══════════ بقیه توابع ═══════════
window.openEditPersonModal = function(id) {
  if (!isAdmin) return;
  const person = appData.people.find(p => p.id === id);
  if (person) {
    document.getElementById('editPersonId').value = id;
    document.getElementById('editPersonName').value = person.name;
    document.getElementById('editPersonName').classList.remove('invalid');
    document.getElementById('editPersonModal').classList.add('active');
    setTimeout(() => document.getElementById('editPersonName').focus(), 300);
  }
}

window.closeEditPersonModal = function() { document.getElementById('editPersonModal').classList.remove('active'); }

window.confirmEditPerson = function() {
  if (!isAdmin) return;
  const id = document.getElementById('editPersonId').value;
  const newName = document.getElementById('editPersonName').value.trim();
  if (!newName) {
    const input = document.getElementById('editPersonName');
    input.classList.add('invalid');
    setTimeout(() => input.classList.remove('invalid'), 500);
    return;
  }
  const person = appData.people.find(p => p.id === id);
  if (person) {
    person.name = newName;
    saveData();
    closeEditPersonModal();
    render();
  }
}

window.togglePaid = async function(id, colId) {
  if (!isAdmin) return;
  const key = `${id}:${colId}`;

  if (appData.paid[key]) { delete appData.paid[key]; saveData(); return; }

  const person = appData.people.find(p => p.id === id);
  const col = appData.columns.find(c => c.id === colId);
  const bal = creditBalance(id), rem = remainingOf(id, colId);

  // اگر ساکن اعتبار دارد، به‌جای تسویه‌ی نقدی از اعتبارش کسر می‌شود
  if (appData.settings.creditOnTrash && person && col && !isLandlordCharge(person, col) && bal > 0 && rem > 0) {
    const note = autoNote(id, col);
    if (bal >= rem) {
      applyCredit(id, colId, rem, note);
      saveData();
      toast(`✅ ${fmt(rem)} تومان از اعتبار «${person.name}» کسر شد`, `${note} — اعتبار باقی‌مانده: ${fmt(creditBalance(id))}`);
      return;
    }
    const ok = await showDialog({
      type: 'info', icon: '💳', title: `اعتبار «${person.name}» کامل نیست`,
      message: `${note}\nکل اعتبار کسر می‌شود و باقی‌مانده‌ی بدهی می‌ماند. برای تسویه‌ی نقدی از دکمه‌ی 💵 استفاده کنید.`,
      rows: [['اعتبار فعلی', fmt(bal) + ' تومان'], ['بدهی این ستون', fmt(rem) + ' تومان']],
      total: ['می‌ماند', fmt(rem - bal) + ' تومان'], confirmText: 'کسر کل اعتبار', cancelText: 'انصراف'
    });
    if (!ok) return;
    applyCredit(id, colId, bal, note);
    saveData();
    toast(`${fmt(bal)} تومان از اعتبار «${person.name}» کسر شد`, `${note} — ${fmt(rem - bal)} تومان باقی ماند`);
    return;
  }

  appData.paid[key] = true;
  saveData();
}

// لغو کسر از اعتبار برای یک خانه (مبلغ به اعتبار برمی‌گردد)
window.undoCredit = async function(pid, cid) {
  if (!isAdmin) return;
  const ok = await showDialog({ type: 'danger', title: 'لغو کسر از اعتبار؟', message: 'مبلغ کسرشده به اعتبار ساکن برمی‌گردد و بدهی این ستون دوباره ظاهر می‌شود.', confirmText: 'بله، لغو شود', cancelText: 'انصراف' });
  if (!ok) return;
  const list = Object.values(appData.partialPayments?.[pid]?.[cid] || []);
  const ids = list.filter(p => p.source === 'credit').map(p => p.ledgerId);
  const rest = list.filter(p => p.source !== 'credit');
  if (rest.length) appData.partialPayments[pid][cid] = rest; else if (appData.partialPayments[pid]) delete appData.partialPayments[pid][cid];
  appData.ledger[pid] = ledgerOf(pid).filter(e => !ids.includes(e.id));
  saveData();
}

window.openResetPaidTotalModal = function() {
  if (!isAdmin) return;
  document.getElementById('resetPaidTotalModal').classList.add('active');
}
window.closeResetPaidTotalModal = function() { document.getElementById('resetPaidTotalModal').classList.remove('active'); }
window.confirmResetPaidTotal = function() {
  if (!isAdmin) return;
  appData.resetPaidView = lastPaidTotal;
  saveData(); render(); closeResetPaidTotalModal();
}

window.openAddPersonModal = function() {
  if (!isAdmin) return;
  document.getElementById('newPersonName').value = '';
  document.getElementById('newPersonName').classList.remove('invalid');
  document.getElementById('addPersonModal').classList.add('active');
  setTimeout(() => document.getElementById('newPersonName').focus(), 300);
}
window.closeAddPersonModal = function() { document.getElementById('addPersonModal').classList.remove('active'); }
window.confirmAddPerson = function() {
  if (!isAdmin) return;
  const input = document.getElementById('newPersonName');
  const name = input.value.trim();
  if (!name) { input.classList.add('invalid'); setTimeout(() => input.classList.remove('invalid'), 500); return; }
  appData.people.push({ id: 'p_' + Date.now(), name: name });
  saveData(); closeAddPersonModal();
}

window.openAddColumnModal = function(type) {
  if (!isAdmin) return;
  document.getElementById('addColumnModal').dataset.type = type;
  document.getElementById('newColumnName').value = '';
  document.getElementById('newColumnAmount').value = type === 'month' ? appData.baseCharge : '0';
  if (type === 'month') {
    document.getElementById('addColumnTitle').textContent = 'افزودن ماه جدید';
    document.getElementById('addColumnLabel').textContent = 'نام ماه (مثلاً آذر ۱۴۰۵):';
    document.getElementById('newColumnName').placeholder = 'مثلاً: آذر ۱۴۰۵';
  } else {
    document.getElementById('addColumnTitle').textContent = 'افزودن ستون جدید';
    document.getElementById('addColumnLabel').textContent = 'نام ستون (مثلاً تعمیرات):';
    document.getElementById('newColumnName').placeholder = 'مثلاً: تعمیرات';
  }
  document.getElementById('newColumnName').classList.remove('invalid');
  document.getElementById('addColumnModal').classList.add('active');
  setTimeout(() => document.getElementById('newColumnName').focus(), 300);
}
window.closeAddColumnModal = function() { document.getElementById('addColumnModal').classList.remove('active'); }
window.confirmAddColumn = function() {
  if (!isAdmin) return;
  const type = document.getElementById('addColumnModal').dataset.type;
  const nameInput = document.getElementById('newColumnName');
  const label = nameInput.value.trim();
  const amount = parseInt(document.getElementById('newColumnAmount').value) || 0;
  if (!label) { nameInput.classList.add('invalid'); setTimeout(() => nameInput.classList.remove('invalid'), 500); return; }
  const newCol = { id: 'c_' + Date.now(), label: label, type: type };
  appData.columns.push(newCol);
  appData.people.forEach(p => {
    const special = type === 'month' && appData.rates[p.id];
    appData.amounts[`${p.id}:${newCol.id}`] = special ? special.monthly : amount;
  });
  autoApplyCredit(newCol);
  saveData(); closeAddColumnModal();
}

let pendingDeletePersonId = null;
window.askDeletePerson = function(id) {
  if (!isAdmin) return;
  pendingDeletePersonId = id;
  const user = appData.people.find(p => p.id === id);
  document.getElementById('deletePersonName').innerText = `شخص «${user.name}» و تمام سوابق مالی او پاک می‌شود.`;
  document.getElementById('deletePersonModal').classList.add('active');
}
window.closeDeletePersonModal = function() { document.getElementById('deletePersonModal').classList.remove('active'); setTimeout(() => pendingDeletePersonId = null, 400); }
window.confirmDeletePerson = function() {
  if (!isAdmin || !pendingDeletePersonId) return;
  appData.people = appData.people.filter(p => p.id !== pendingDeletePersonId);
  Object.keys(appData.amounts).forEach(k => { if (k.startsWith(pendingDeletePersonId + ':')) delete appData.amounts[k]; });
  Object.keys(appData.paid).forEach(k => { if (k.startsWith(pendingDeletePersonId + ':')) delete appData.paid[k]; });
  if (appData.partialPayments) delete appData.partialPayments[pendingDeletePersonId];
  delete appData.ledger[pendingDeletePersonId];
  saveData(); closeDeletePersonModal();
}

let pendingDeleteColumnId = null;
window.askDeleteColumn = function(id) {
  if (!isAdmin) return;
  pendingDeleteColumnId = id;
  const col = appData.columns.find(c => c.id === id);
  document.getElementById('deleteColumnName').innerText = `ستون «${col.label}» برای تمام افراد حذف می‌شود.`;
  document.getElementById('deleteColumnModal').classList.add('active');
}
window.closeDeleteColumnModal = function() { document.getElementById('deleteColumnModal').classList.remove('active'); setTimeout(() => pendingDeleteColumnId = null, 400); }
window.confirmDeleteColumn = function() {
  if (!isAdmin || !pendingDeleteColumnId) return;
  const gone = appData.columns.filter(c => c.id === pendingDeleteColumnId || c.splitOf === pendingDeleteColumnId).map(c => c.id);
  Object.keys(appData.amounts).forEach(k => { if (gone.some(g => k.endsWith(':' + g))) delete appData.amounts[k]; });
  appData.columns = appData.columns.filter(c => !gone.includes(c.id));
  Object.keys(appData.amounts).forEach(k => { if (k.endsWith(':' + pendingDeleteColumnId)) delete appData.amounts[k]; });
  Object.keys(appData.paid).forEach(k => { if (k.endsWith(':' + pendingDeleteColumnId)) delete appData.paid[k]; });
  
  if (appData.partialPayments) {
    appData.people.forEach(p => {
      if (appData.partialPayments[p.id] && appData.partialPayments[p.id][pendingDeleteColumnId]) {
        delete appData.partialPayments[p.id][pendingDeleteColumnId];
      }
    });
  }
  
  Object.keys(appData.ledger).forEach(pid => { appData.ledger[pid] = ledgerOf(pid).filter(e => e.colId !== pendingDeleteColumnId); });
  saveData(); closeDeleteColumnModal();
}


// ═══════════ پنل مدیریت ═══════════
let panelTab = 'people';
const PANEL_TABS = [['people','👥 ساکنین'],['cols','🧾 هزینه‌ها و ستون‌ها'],['credit','💳 اعتبار ساکنین'],['rates','💰 نرخ ویژه'],['cell','✏️ ویرایش خانه‌ها'],['settings','⚙️ تنظیمات'],['access','🔑 دسترسی ساکنین'],['popups','📢 اعلان‌ها']];
let panelPid = null, panelReturn = null;
window.openAdminPanelFor = function(tab, pid) { panelTab = tab; panelPid = pid; creditPerson = pid; panelReturn = pid; openAdminPanel({ focus: true }); }
window.openAdminPanel = function(opts) {
  if (!isAdmin) return;
  if (!opts) { panelPid = null; panelReturn = null; }
  let el = document.getElementById('adminPanel');
  if (!el) {
    el = document.createElement('div');
    el.id = 'adminPanel';
    el.className = 'modal-overlay';
    el.innerHTML = '<div class="modal-content panel-content"></div>';
    document.body.appendChild(el);
  }
  renderPanel();
  requestAnimationFrame(() => el.classList.add('active'));
}
window.closeAdminPanel = function() {
  document.getElementById('adminPanel')?.classList.remove('active');
  if (panelReturn) { const id = panelReturn; panelReturn = null; panelPid = null; setTimeout(() => openUnitCard(id, null), 250); }
}
window.setPanelTab = function(tab) { panelTab = tab; renderPanel(); }

function personOpts(sel) {
  return appData.people.map(p => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}
function colOpts() {
  return appData.columns.map(c => `<option value="${c.id}">${esc(c.label)}</option>`).join('');
}

function renderPanel() {
  const box = document.querySelector('#adminPanel .modal-content');
  if (!box) return;
  const months = appData.columns.filter(c => c.type === 'month');
  let body = '';

  if (panelTab === 'rates') {
    const rows = Object.entries(appData.rates)
      .filter(([id]) => appData.people.some(p => p.id === id))
      .map(([id, r]) => `<tr><td>${esc(appData.people.find(p => p.id === id).name)}</td><td><b>${fmt(r.monthly)}</b></td><td>${esc(r.note || '')}</td><td><button class="pn-del" onclick="removeRate('${id}')">حذف</button></td></tr>`).join('');
    body = `<div class="pn-section">
      <div class="pn-box"><h4>شارژ ماهانه‌ی عادی</h4>
        <div style="display:flex; gap:8px;"><input type="number" id="pnBase" class="form-control" value="${appData.baseCharge}" step="10000"><button class="btn btn-primary" onclick="savePanelBase()">ذخیره</button></div>
        <div class="pn-hint">این مبلغ پیش‌فرض ماه‌های جدید است.</div></div>
      <div class="pn-box"><h4>ساکنین با نرخ ویژه</h4>
        ${rows ? `<table class="pn-table">${rows}</table>` : '<div class="pn-empty">هنوز نرخ ویژه‌ای تعریف نشده است.</div>'}</div>
      <div class="pn-box"><h4>➕ تعریف / ویرایش نرخ ویژه</h4>
        <div class="form-group"><label>ساکن:</label><select id="pnPerson" class="form-control">${personOpts(panelPid)}</select></div>
        <div class="form-group"><label>شارژ ماهانه‌ی ویژه (تومان):</label><input type="number" id="pnAmount" class="form-control" value="400000" step="10000"></div>
        <div class="form-group"><label>یادداشت برای خودتان (اختیاری):</label><input type="text" id="pnNote" class="form-control" placeholder="مثلاً: تخفیف مصوب"></div>
        <label style="font-size:9pt; font-weight:600; color:var(--text-muted);">اعمال روی ماه‌های موجود (فقط سلول‌های تسویه‌نشده):</label>
        <div class="pn-months" style="margin-top:6px;">${months.length ? months.map(c => `<label><input type="checkbox" class="pnMonth" value="${c.id}" checked> ${esc(c.label)}</label>`).join('') : '<span class="pn-empty">ماهی وجود ندارد</span>'}</div>
        <button class="btn btn-success" style="width:100%" onclick="saveRate()">ذخیره و اعمال</button>
        <div class="pn-hint">از این به بعد هر ماهِ جدید برای این ساکن خودکار با همین نرخ ثبت می‌شود. یادداشت در دیتابیس برای همه قابل دیدن است؛ مطلب حساس ننویسید.</div></div>
    </div>`;
  } else if (panelTab === 'people') { body = peopleTab();
  } else if (panelTab === 'cols') { body = colsTab();
  } else if (panelTab === 'credit') { body = creditsTab();
  } else if (panelTab === 'settings') { body = settingsTab();
  } else if (panelTab === 'access') { body = accessTab();
  } else if (panelTab === 'popups') { body = popupsTab();
  } else {
    body = `<div class="pn-section"><div class="pn-box"><h4>✏️ ویرایش مبلغ هر خانه‌ی جدول</h4>
      <div class="form-group"><label>ساکن:</label><select id="pnCellPerson" class="form-control" onchange="fillCell()">${personOpts(panelPid)}</select></div>
      <div class="form-group"><label>ستون:</label><select id="pnCellCol" class="form-control" onchange="fillCell()">${colOpts()}</select></div>
      <div class="form-group"><label>مبلغ جدید (تومان):</label><input type="number" id="pnCellAmount" class="form-control" step="10000"></div>
      <div class="form-group"><label>توضیح زیر مبلغ (اختیاری):</label><input type="text" id="pnCellDetail" class="form-control"></div>
      <button class="btn btn-warning" style="width:100%" onclick="saveCell()">ذخیره تغییر</button>
      <div class="pn-hint" id="pnCellInfo"></div></div>
      <div class="pn-box"><h4>✂️ تفکیک سهم مالک از این خانه</h4>
        <div class="pn-hint" id="pnSplitInfo" style="margin:0 0 10px; font-weight:700;"></div>
        <div class="form-group"><label>سهم مالک از این خانه (تومان):</label><input type="number" id="pnSplitOwner" class="form-control" step="10000"></div>
        <div class="pn-grid2"><button class="btn btn-warning" onclick="pnSplit()">اعمال تفکیک</button><button class="btn btn-secondary" onclick="pnSplitPreset()">همه‌ی خانه برای مالک</button></div>
        <div class="pn-hint">مثال: ستون «هزینه‌ها» ۹۵۰٬۰۰۰ است و ۷۵۰٬۰۰۰ آن با مالک است؛ عدد ۷۵۰۰۰۰ را بزنید. ۲۰۰٬۰۰۰ برای مستاجر می‌ماند و ۷۵۰٬۰۰۰ خودکار به جدول مالکین می‌رود (برای برگشت، سهم مالک را ۰ بزنید). فقط برای واحدهای «مستاجر».</div></div></div>`;
  }

  box.innerHTML = `
    <div class="modal-header"><h3>⚙️ پنل مدیریت</h3><button class="close-btn" onclick="closeAdminPanel()">&times;</button></div>
    <div class="modal-body">
      <div class="pn-tabs">${PANEL_TABS.map(([k, l]) => `<button class="${panelTab === k ? 'on' : ''}" onclick="setPanelTab('${k}')">${l}</button>`).join('')}</div>${body}
    </div>`;
  if (panelTab === 'cell') fillCell();
  if (panelTab === 'people' && panelPid) { const el = document.getElementById('pnp_' + panelPid); if (el) { el.classList.add('pn-hl'); el.scrollIntoView({ block: 'center' }); } }
}


// ─── تب ساکنین ───
function peopleTab() {
  const rows = appData.people.map(p => `<div class="pn-row" id="pnp_${p.id}">
    <input class="form-control" value="${esc(p.name)}" onchange="pnPerson('${p.id}','name',this.value)">
    <select class="form-control" onchange="pnPerson('${p.id}','role',this.value)">
      <option value="owner" ${!isTenant(p) ? 'selected' : ''}>مالک / ساکنِ ملک خود</option>
      <option value="tenant" ${isTenant(p) ? 'selected' : ''}>مستاجر</option></select>
    ${isTenant(p) ? `<input class="form-control" placeholder="نام مالک" value="${esc(p.landlord || '')}" onchange="pnPerson('${p.id}','landlord',this.value)">` : '<span></span>'}
    <button class="pn-del" onclick="pnDeletePerson('${p.id}')">حذف</button></div>`).join('');
  return `<div class="pn-section">
    <div class="pn-box"><h4>👥 ساکنین (${appData.people.length.toLocaleString('fa-IR')} واحد)</h4>${rows || '<div class="pn-empty">ساکنی وجود ندارد</div>'}
      <div class="pn-hint">«مالک / ساکن» همه‌ی هزینه‌ها را خودش می‌پردازد. برای «مستاجر»، هزینه‌هایی که «بر عهده‌ی مالک» تعیین کرده‌اید به جدول مالکین (زیر جدول اصلی) منتقل می‌شود. تغییرات همان لحظه ذخیره می‌شوند.</div></div>
    <div class="pn-box"><h4>➕ افزودن ساکن</h4>
      <div class="pn-row"><input id="pnNewName" class="form-control" placeholder="نام واحد / شخص">
        <select id="pnNewRole" class="form-control"><option value="owner">مالک / ساکن</option><option value="tenant">مستاجر</option></select>
        <input id="pnNewLandlord" class="form-control" placeholder="نام مالک (برای مستاجر)">
        <button class="btn btn-success" onclick="pnAddPerson()">افزودن</button></div></div></div>`;
}
window.pnPerson = function(id, field, value) {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === id); if (!p) return;
  value = value.trim();
  if (field === 'name' && !value) { notify('warning', 'نام خالی است', 'نام نمی‌تواند خالی باشد.'); renderPanel(); return; }
  if (field === 'role' && value !== 'tenant') {
    const hids = appData.columns.filter(c => c.hidden && (appData.amounts[`${p.id}:${c.id}`] || 0) > 0);
    if (hids.some(c => partialSum(p.id, c.id) > 0 || appData.paid[`${p.id}:${c.id}`])) { notify('error', 'سهم مالک واریزی دارد', 'ابتدا واریزی‌ها یا تسویه‌ی «سهم مالک» این واحد را حذف کنید، بعد نقش را عوض کنید.'); renderPanel(); return; }
    hids.forEach(c => { const kb = `${p.id}:${c.splitOf}`; appData.amounts[kb] = (appData.amounts[kb] || 0) + appData.amounts[`${p.id}:${c.id}`]; appData.amounts[`${p.id}:${c.id}`] = 0; });
  }
  p[field] = value;
  saveData();
  if (field === 'role') renderPanel();
}
window.pnAddPerson = function() {
  if (!isAdmin) return;
  const name = document.getElementById('pnNewName').value.trim();
  if (!name) { notify('warning', 'نام خالی است', 'لطفاً نام را وارد کنید.'); return; }
  const role = document.getElementById('pnNewRole').value;
  const landlord = document.getElementById('pnNewLandlord').value.trim();
  appData.people.push({ id: 'p_' + Date.now(), name, role, landlord });
  saveData(); renderPanel();
}
window.pnDeletePerson = async function(id) {
  const p = appData.people.find(x => x.id === id); if (!p) return;
  const ok = await showDialog({ type: 'danger', title: `حذف «${p.name}»؟`, message: 'این شخص و تمام سوابق مالی او پاک می‌شود. پیشنهاد می‌شود قبلش از «تنظیمات» پشتیبان بگیرید.', confirmText: 'بله، حذف شود', cancelText: 'انصراف' });
  if (!ok) return;
  pendingDeletePersonId = id; confirmDeletePerson(); renderPanel();
}

// ─── تب هزینه‌ها و ستون‌ها ───
function colsTab() {
  const payerSel = (v) => `<option value="tenant" ${v !== 'owner' ? 'selected' : ''}>بر عهده‌ی ساکن / مستاجر</option><option value="owner" ${v === 'owner' ? 'selected' : ''}>بر عهده‌ی مالک</option>`;
  const rows = appData.columns.map((c, i) => `<div class="pn-row">
    <input class="form-control" value="${esc(c.label)}" onchange="pnCol('${c.id}','label',this.value)">
    <select class="form-control" onchange="pnCol('${c.id}','payer',this.value)">${payerSel(c.payer)}</select>
    <span class="pn-arrows"><button onclick="pnMoveCol(${i},-1)" title="جلوتر">▲</button><button onclick="pnMoveCol(${i},1)" title="عقب‌تر">▼</button></span>
    <button class="pn-del" onclick="pnDeleteCol('${c.id}')">حذف</button></div>`).join('');
  return `<div class="pn-section">
    <div class="pn-box"><h4>🧾 ستون‌های جدول (به ترتیب نمایش)</h4>${rows || '<div class="pn-empty">ستونی وجود ندارد</div>'}
      <div class="pn-hint">«بر عهده‌ی مالک»: برای واحدهای مستاجر، این ستون در جدول اصلی «با مالک» نشان داده می‌شود و مبلغش خودکار در جدول مالکین ثبت می‌شود. برای ساکنِ مالک، همه‌ی ستون‌ها عادی حساب می‌شوند.</div></div>
    <div class="pn-box"><h4>➕ افزودن ستون</h4>
      <div class="form-group"><label>نام ستون:</label><input id="pnColName" class="form-control" placeholder="مثلاً: تعمیر آسانسور"></div>
      <div class="pn-row" style="grid-template-columns:1fr 1fr;">
        <select id="pnColType" class="form-control"><option value="fixed">هزینه / بدهی ثابت</option><option value="month">شارژ ماهانه</option></select>
        <select id="pnColPayer" class="form-control">${payerSel('tenant')}</select></div>
      <div class="form-group"><label>مبلغ برای هر واحد (تومان):</label><input id="pnColAmount" type="number" class="form-control" value="0" step="10000"></div>
      <button class="btn btn-success" style="width:100%" onclick="pnAddCol()">افزودن ستون</button>
      <div class="pn-hint">برای «شارژ ماهانه» نرخ ویژه‌ی هر ساکن خودکار اعمال می‌شود. بعداً می‌توانید مبلغ هر خانه را در «ویرایش خانه‌ها» تغییر دهید.</div></div></div>`;
}
window.pnCol = function(id, field, value) {
  if (!isAdmin) return;
  const c = appData.columns.find(x => x.id === id); if (!c) return;
  value = value.trim();
  if (field === 'label' && !value) { notify('warning', 'نام خالی است', 'نام ستون نمی‌تواند خالی باشد.'); renderPanel(); return; }
  c[field] = value; saveData();
}
window.pnMoveCol = function(i, d) {
  if (!isAdmin) return;
  const j = i + d; if (j < 0 || j >= appData.columns.length) return;
  [appData.columns[i], appData.columns[j]] = [appData.columns[j], appData.columns[i]];
  saveData(); renderPanel();
}
window.pnAddCol = function() {
  if (!isAdmin) return;
  const label = document.getElementById('pnColName').value.trim();
  const type = document.getElementById('pnColType').value;
  const payer = document.getElementById('pnColPayer').value;
  const amount = parseInt(document.getElementById('pnColAmount').value) || 0;
  if (!label) { notify('warning', 'نام خالی است', 'لطفاً نام ستون را وارد کنید.'); return; }
  const col = { id: 'c_' + Date.now(), label, type, payer };
  appData.columns.push(col);
  appData.people.forEach(p => {
    const special = type === 'month' && appData.rates[p.id];
    appData.amounts[`${p.id}:${col.id}`] = special ? special.monthly : (type === 'month' && !amount ? appData.baseCharge : amount);
  });
  autoApplyCredit(col);
  saveData(); renderPanel();
}
window.pnDeleteCol = async function(id) {
  const c = appData.columns.find(x => x.id === id); if (!c) return;
  const ok = await showDialog({ type: 'danger', title: `حذف ستون «${c.label}»؟`, message: 'مبلغ‌ها و واریزی‌های این ستون برای همه‌ی ساکنین پاک می‌شود. پیشنهاد می‌شود قبلش پشتیبان بگیرید.', confirmText: 'بله، حذف شود', cancelText: 'انصراف' });
  if (!ok) return;
  pendingDeleteColumnId = id; confirmDeleteColumn(); renderPanel();
}


// ─── تب اعتبار ساکنین ───
function ledgerWithBalance(pid) {
  let b = 0;
  return ledgerOf(pid).map(e => { b += e.type === 'deposit' ? e.amount : -e.amount; return { e, bal: b }; });
}
function ledgerText(e) {
  const col = appData.columns.find(c => c.id === e.colId);
  let reason = e.note || '';
  if (e.type === 'deduct') reason = e.note ? (col && !e.note.includes(col.label) ? `${col.label} — ${e.note}` : e.note) : (col ? `بابت ${col.label}` : '');
  return { label: LEDGER_LABEL[e.type] || '', reason };
}
const LEDGER_LABEL = { deposit: '➕ افزایش اعتبار', deduct: '➖ کسر از اعتبار', refund: '↩️ برگشت وجه به ساکن' };
function creditsTab() {
  if (!appData.people.some(p => p.id === creditPerson)) {
    creditPerson = (appData.people.find(p => creditBalance(p.id) > 0) || appData.people[0] || {}).id || null;
  }
  const withCredit = appData.people.filter(p => creditBalance(p.id) > 0 || ledgerOf(p.id).length);
  const totalCredit = appData.people.reduce((s, p) => s + Math.max(0, creditBalance(p.id)), 0);
  const ov = withCredit.map(p => `<div class="pn-flex" style="margin-bottom:6px;">
      <span><b>${esc(p.name)}</b> — اعتبار: <b style="color:#047857">${fmt(creditBalance(p.id))}</b></span>
      <span style="display:flex; gap:8px; align-items:center; font-size:8.5pt;">کسر خودکار ماه جدید
        <label class="pn-switch" style="transform:scale(.8)"><input type="checkbox" ${p.autoCredit ? 'checked' : ''} onchange="pnAutoCredit('${p.id}', this.checked)"><span></span></label>
        <button class="pn-del" style="background:#eef2ff; color:var(--primary)" onclick="pnCreditPerson('${p.id}')">مدیریت</button></span></div>`).join('');

  const p = appData.people.find(x => x.id === creditPerson);
  let detail = '';
  if (p) {
    const bal = creditBalance(p.id);
    const debtCols = colsFor(p, 'tenant').filter(c => remainingOf(p.id, c.id) > 0);
    const led = ledgerWithBalance(p.id).reverse().map(({ e, bal: after }) => {
      const t = ledgerText(e), plus = e.type === 'deposit';
      return `<tr><td>${esc(e.date)}</td><td>${t.label}${t.reason ? `<span class="why">${esc(t.reason)}</span>` : ''}</td>
        <td class="${plus ? 'plus' : 'minus'}">${plus ? '+' : '−'}${fmt(e.amount)}</td><td class="bal">مانده: ${fmt(after)}</td>
        <td><button class="pn-del" onclick="pnDeleteLedger('${p.id}','${e.id}')">حذف</button></td></tr>`;
    }).join('');
    detail = `
      <div class="pn-balance ${bal > 0 ? '' : 'zero'}"><small>اعتبار ${esc(p.name)} نزد مدیر</small><b>${fmt(bal)}</b> <small style="display:inline">تومان</small></div>
      <div class="pn-box"><h4>➕ افزایش اعتبار (ساکن پول اضافه داده / پیش‌پرداخت)</h4>
        <div class="pn-grid2"><input id="pcAmount" type="number" class="form-control" placeholder="مبلغ (تومان)" step="10000"><input id="pcDate" class="form-control" value="${todayFa()}"></div>
        <input id="pcNote" class="form-control" style="margin:8px 0" placeholder="بابت چی؟ (مثلاً: پیش‌پرداخت هزینه‌های ساختمان)">
        <button class="btn btn-success" style="width:100%" onclick="pnAddCredit()">ثبت افزایش اعتبار</button></div>
      <div class="pn-box"><h4>➖ کسر از اعتبار — بابت بدهی یک ستون</h4>
        ${debtCols.length ? `<div class="pn-grid2"><select id="pdCol" class="form-control">${debtCols.map(c => `<option value="${c.id}">${esc(c.label)} (مانده: ${fmt(remainingOf(p.id, c.id))})</option>`).join('')}</select>
          <input id="pdAmount" type="number" class="form-control" placeholder="خالی = حداکثر ممکن" step="10000"></div>
        <input id="pdNote" class="form-control" style="margin:8px 0" placeholder="توضیح دلخواه (اختیاری؛ پیش‌فرض: بابت نام ستون)">
        <div class="pn-grid2"><button class="btn btn-warning" onclick="pnDeduct()">کسر از این ستون</button>
          <button class="btn btn-primary" onclick="pnDeductAll()">تسویه‌ی خودکار همه‌ی بدهی‌ها</button></div>` : '<div class="pn-empty">این ساکن بدهی باقی‌مانده ندارد.</div>'}
        <div class="pn-hint">مبلغ همان لحظه به‌عنوان «کسر از اعتبار» در خانه‌ی جدول و دفتر اعتبار ثبت می‌شود.</div></div>
      <div class="pn-box"><h4>➖ کسر از اعتبار — بابت موردِ دلخواه (دستی)</h4>
        <div class="pn-grid2"><input id="pmAmount" type="number" class="form-control" placeholder="مبلغ (تومان)" step="10000"><input id="pmDate" class="form-control" value="${todayFa()}"></div>
        <input id="pmNote" class="form-control" style="margin:8px 0" placeholder="بابت چی کسر شد؟ (الزامی؛ مثلاً: خرید لامپ راه‌پله)">
        <button class="btn btn-danger" style="width:100%" onclick="pnDeductManual()">ثبت کسر از اعتبار</button>
        <div class="pn-hint">برای هزینه‌هایی که به ستون جدول وصل نیستند؛ فقط از اعتبار کم می‌شود و دلیلش در نکات و صورت‌حساب نوشته می‌شود.</div></div>
      <div class="pn-box"><h4>↩️ برگشت وجه به ساکن (پرداخت نقدی از اعتبار)</h4>
        <div class="pn-grid2"><input id="prAmount" type="number" class="form-control" placeholder="مبلغ (تومان)" step="10000"><input id="prDate" class="form-control" value="${todayFa()}"></div>
        <input id="prNote" class="form-control" style="margin:8px 0" placeholder="توضیح (مثلاً: کارت‌به‌کارت شد)">
        <button class="btn btn-secondary" style="width:100%" onclick="pnRefund()">ثبت برگشت وجه</button></div>
      <div class="pn-box"><h4>📒 دفتر اعتبار ${esc(p.name)}</h4>${led ? `<table class="pn-ledger">${led}</table>` : '<div class="pn-empty">هنوز تراکنشی ثبت نشده است.</div>'}</div>`;
  }
  return `<div class="pn-section">
    <div class="pn-box"><h4>💳 اعتبار ساکنین نزد مدیر — جمع کل: ${fmt(totalCredit)} تومان</h4>
      ${ov || '<div class="pn-empty">هنوز اعتباری ثبت نشده است.</div>'}
      <div class="pn-hint">اگر ساکنی بیش از بدهی‌اش پرداخته، مبلغ را به‌عنوان اعتبار ثبت کنید و هر وقت هزینه‌ای شد از همان کسر کنید. هیچ کسری خودکار انجام نمی‌شود، مگر اینکه برای یک ساکن کلید «کسر خودکار ماه جدید» را خودتان روشن کنید (پیش‌فرض خاموش).</div></div>
    <div class="form-group"><label>ساکن:</label><select class="form-control" onchange="pnCreditPerson(this.value)">${personOpts(creditPerson)}</select></div>
    ${detail}</div>`;
}
window.pnCreditPerson = function(id) { creditPerson = id; renderPanel(); }
window.pnAutoCredit = function(id, on) {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === id); if (!p) return;
  p.autoCredit = !!on; saveData();
}
function pnNum(id) { return parseInt(document.getElementById(id)?.value) || 0; }
window.pnAddCredit = function() {
  if (!isAdmin) return;
  const amount = pnNum('pcAmount');
  if (amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  addLedger(creditPerson, { type: 'deposit', amount, date: document.getElementById('pcDate').value.trim() || todayFa(), note: document.getElementById('pcNote').value.trim() });
  saveData(); render(); renderPanel();
  notify('success', 'اعتبار ثبت شد', `اعتبار فعلی: ${fmt(creditBalance(creditPerson))} تومان`);
}
window.pnDeduct = async function() {
  if (!isAdmin) return;
  const colEl = document.getElementById('pdCol');
  if (!colEl) { notify('info', 'بدهی‌ای وجود ندارد', 'این ساکن بدهی باقی‌مانده ندارد.'); return; }
  const colId = colEl.value;
  const want = pnNum('pdAmount') || Infinity;
  const note = (document.getElementById('pdNote')?.value || '').trim();
  if (creditBalance(creditPerson) <= 0) { notify('warning', 'اعتباری وجود ندارد', 'ابتدا برای این ساکن اعتبار ثبت کنید.'); return; }
  const take = applyCredit(creditPerson, colId, want, note);
  if (!take) { notify('warning', 'کسری انجام نشد', 'اعتبار یا بدهی این ستون صفر است.'); return; }
  saveData(); render(); renderPanel();
  notify('success', 'از اعتبار کسر شد', `${fmt(take)} تومان کسر شد.\nاعتبار باقی‌مانده: ${fmt(creditBalance(creditPerson))} تومان`);
}
window.pnDeductAll = async function() {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === creditPerson); if (!p) return;
  const note = (document.getElementById('pdNote')?.value || '').trim();
  let bal = creditBalance(p.id); const plan = [];
  colsFor(p, 'tenant').forEach(c => { const r = remainingOf(p.id, c.id); const take = Math.min(bal, r); if (take > 0) { plan.push([c, take]); bal -= take; } });
  if (!plan.length) { notify('warning', 'کسری انجام نشد', 'اعتبار یا بدهی‌ای وجود ندارد.'); return; }
  const sum = plan.reduce((s, x) => s + x[1], 0);
  const ok = await showDialog({ type: 'info', icon: '💳', title: `تسویه‌ی خودکار برای «${p.name}»`, message: 'به ترتیب ستون‌ها از اعتبار کم می‌شود:',
    rows: plan.map(([c, t]) => [c.label, fmt(t) + ' تومان']), total: ['مجموع کسر', fmt(sum) + ' تومان'], confirmText: 'تأیید و کسر', cancelText: 'انصراف' });
  if (!ok) return;
  plan.forEach(([c]) => applyCredit(p.id, c.id, Infinity, note));
  saveData(); render(); renderPanel();
  notify('success', 'انجام شد', `${fmt(sum)} تومان کسر شد.\nاعتبار باقی‌مانده: ${fmt(creditBalance(p.id))} تومان`);
}
window.pnDeductManual = function() {
  if (!isAdmin) return;
  const amount = pnNum('pmAmount'), note = document.getElementById('pmNote').value.trim();
  if (amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  if (!note) { notify('warning', 'دلیل کسر را بنویسید', 'نوشتن «بابت چی» الزامی است تا بعداً مشخص باشد.'); return; }
  if (amount > creditBalance(creditPerson)) { notify('error', 'بیشتر از اعتبار است', `اعتبار فعلی ${fmt(creditBalance(creditPerson))} تومان است.`); return; }
  addLedger(creditPerson, { type: 'deduct', amount, date: document.getElementById('pmDate').value.trim() || todayFa(), note });
  saveData(); render(); renderPanel();
  notify('success', 'کسر از اعتبار ثبت شد', `${note}\nاعتبار باقی‌مانده: ${fmt(creditBalance(creditPerson))} تومان`);
}
window.pnRefund = function() {
  if (!isAdmin) return;
  const amount = pnNum('prAmount');
  if (amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  if (amount > creditBalance(creditPerson)) { notify('error', 'بیشتر از اعتبار است', `اعتبار فعلی ${fmt(creditBalance(creditPerson))} تومان است.`); return; }
  addLedger(creditPerson, { type: 'refund', amount, date: document.getElementById('prDate')?.value.trim() || todayFa(), note: document.getElementById('prNote').value.trim() });
  saveData(); render(); renderPanel();
  notify('success', 'برگشت وجه ثبت شد', `اعتبار باقی‌مانده: ${fmt(creditBalance(creditPerson))} تومان`);
}
window.pnDeleteLedger = async function(pid, lid) {
  if (!isAdmin) return;
  const e = ledgerOf(pid).find(x => x.id === lid); if (!e) return;
  if (e.type === 'deposit' && creditBalance(pid) - e.amount < 0) { notify('error', 'قابل حذف نیست', 'بخشی از این اعتبار قبلاً کسر یا برگشت داده شده است. ابتدا آن ردیف‌ها را حذف کنید.'); return; }
  const ok = await showDialog({ type: 'danger', title: 'حذف این ردیف؟', message: e.type === 'deduct' ? 'کسر لغو می‌شود: مبلغ به اعتبار برمی‌گردد و بدهی آن ستون دوباره ظاهر می‌شود.' : 'این ردیف از دفتر اعتبار حذف می‌شود.', confirmText: 'بله، حذف شود', cancelText: 'انصراف' });
  if (!ok) return;
  if (e.type === 'deduct' && e.colId && appData.partialPayments[pid]?.[e.colId]) {
    appData.partialPayments[pid][e.colId] = Object.values(appData.partialPayments[pid][e.colId]).filter(x => x.ledgerId !== lid);
    if (!appData.partialPayments[pid][e.colId].length) delete appData.partialPayments[pid][e.colId];
  }
  appData.ledger[pid] = ledgerOf(pid).filter(x => x.id !== lid);
  saveData(); render(); renderPanel();
}

// ─── تب تنظیمات ───
function settingsTab() {
  const st = appData.settings;
  return `<div class="pn-section">
    <div class="pn-box"><h4>🏠 جدول مالکین (زیر جدول اصلی)</h4>
      <div class="pn-flex"><span>نمایش برای همه (روشن / خاموش)</span>
        <label class="pn-switch"><input type="checkbox" ${st.showOwnerTable ? 'checked' : ''} onchange="pnSetting('showOwnerTable', this.checked)"><span></span></label></div>
      <div class="form-group"><label>عنوان جدول:</label><input class="form-control" value="${esc(st.ownerTitle)}" onchange="pnSetting('ownerTitle', this.value)"></div>
      <div class="form-group"><label>یادداشت زیر عنوان (اختیاری):</label><input class="form-control" value="${esc(st.ownerNote)}" placeholder="مثلاً: طبق قانون روابط موجر و مستاجر، تعمیرات اساسی با مالک است." onchange="pnSetting('ownerNote', this.value)"></div>
      <div class="pn-flex"><span>نمایش «اعتبار و کسرها» در نکات زیر جدول</span>
        <label class="pn-switch"><input type="checkbox" ${st.showCredit ? 'checked' : ''} onchange="pnSetting('showCredit', this.checked)"><span></span></label></div>
      <div class="pn-flex"><span>دکمه‌ی سطل 🗑 به‌جای تسویه‌ی نقدی از اعتبار کم کند <small style="color:#6b7280">(پیش‌فرض خاموش)</small></span>
        <label class="pn-switch"><input type="checkbox" ${st.creditOnTrash ? 'checked' : ''} onchange="pnSetting('creditOnTrash', this.checked)"><span></span></label></div>
      <div class="pn-flex"><span>ستون «جمع کل (مستاجر + مالک)» در جدول اصلی</span>
        <label class="pn-switch"><input type="checkbox" ${st.showTotalCol !== false ? 'checked' : ''} onchange="pnSetting('showTotalCol', this.checked)"><span></span></label></div>
      <div class="pn-hint">این جدول فقط وقتی دیده می‌شود که حداقل یک مستاجر و یک ستونِ «بر عهده‌ی مالک» داشته باشید.</div></div>
    <div class="pn-box"><h4>📌 متن توجه برای مستاجرین (هزینه‌های بر عهده‌ی مالک)</h4>
      <textarea class="form-control" rows="6" style="font-family:inherit; font-size:9.5pt;" onchange="pnSetting('ownerPayNotice', this.value)">${esc(st.ownerPayNotice)}</textarea>
      <div style="margin-top:8px"><button class="btn btn-secondary" onclick="pnResetNotice()">بازگشت به متن پیش‌فرض</button></div>
      <div class="pn-hint">این متن زیر جدول مالکین، در کارت واحدِ مستاجر و در عکس/چاپ صورت‌حساب نشان داده می‌شود. اگر خالی بگذارید نمایش داده نمی‌شود.</div></div>
    <div class="pn-box"><h4>📝 نکات عمومی زیر جدول</h4>
      <textarea class="form-control" rows="4" style="font-family:inherit; font-size:9.5pt;" placeholder="هر خط یک نکته (مثلاً: مهلت پرداخت تا ۱۰ آذر است)" onchange="pnSetting('generalNotes', this.value)">${esc(st.generalNotes)}</textarea>
      <div class="pn-hint">توضیح خانه‌ها، پرداخت‌های جزئی و کسر از اعتبارها خودکار زیر جدول نوشته می‌شوند؛ اینجا فقط نکات عمومی را بنویسید.</div></div>
    <div class="pn-box"><h4>💾 پشتیبان‌گیری</h4>
      <div style="display:flex; gap:8px;"><button class="btn btn-info" style="flex:1" onclick="backupData()">دریافت فایل پشتیبان</button>
        <button class="btn btn-secondary" style="flex:1" onclick="document.getElementById('pnRestore').click()">بازیابی از فایل</button></div>
      <input type="file" id="pnRestore" accept=".json" style="display:none" onchange="restoreData(event)"></div></div>`;
}
window.pnResetNotice = function() { if (!isAdmin) return; appData.settings.ownerPayNotice = DEFAULT_OWNER_NOTICE; saveData(); renderPanel(); }
window.pnSetting = function(key, value) {
  if (!isAdmin) return;
  appData.settings[key] = typeof value === 'string' ? value.trim() : value;
  saveData();
}

window.savePanelBase = function() {
  const v = parseInt(document.getElementById('pnBase').value);
  if (!v || v <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  appData.baseCharge = v; saveData(); renderPanel();
  notify('success', 'ذخیره شد', `شارژ ماهانه‌ی عادی ${fmt(v)} تومان شد و برای ماه‌های جدید پیش‌فرض است.`);
}

window.saveRate = function() {
  const pid = document.getElementById('pnPerson').value;
  const amount = parseInt(document.getElementById('pnAmount').value);
  const note = document.getElementById('pnNote').value.trim();
  if (!amount || amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  const colIds = [...document.querySelectorAll('.pnMonth:checked')].map(c => c.value);
  appData.rates[pid] = { monthly: amount, note };
  let done = 0; const skipped = [];
  colIds.forEach(cid => {
    const key = `${pid}:${cid}`;
    const label = appData.columns.find(c => c.id === cid).label;
    if (appData.paid[key] || amount < partialSum(pid, cid)) skipped.push(label);
    else { appData.amounts[key] = amount; done++; }
  });
  saveData(); render(); renderPanel();
  const name = appData.people.find(p => p.id === pid).name;
  notify(skipped.length ? 'warning' : 'success', 'نرخ ویژه ثبت شد',
    `«${name}» از این پس ماهانه ${fmt(amount)} تومان.\n${done} ماه به‌روز شد.` + (skipped.length ? `\nاین ماه‌ها به‌خاطر پرداخت‌شده بودن تغییر نکردند: ${skipped.join('، ')}` : ''));
}

window.removeRate = async function(pid) {
  const name = appData.people.find(p => p.id === pid)?.name || '';
  const ok = await showDialog({ type: 'danger', title: 'حذف نرخ ویژه؟', message: `«${name}» برای ماه‌های جدید به شارژ عادی برمی‌گردد. ماه‌های قبلی تغییر نمی‌کنند.`, confirmText: 'بله، حذف شود', cancelText: 'انصراف' });
  if (!ok) return;
  delete appData.rates[pid]; saveData(); renderPanel();
}

window.fillSplit = function() {
  const g = id => document.getElementById(id);
  if (!g('pnSplitInfo')) return;
  const pid = g('pnCellPerson').value, col = appData.columns.find(c => c.id === g('pnCellCol').value);
  const base = col && (col.hidden ? appData.columns.find(c => c.id === col.splitOf) : col);
  if (!base) return;
  const hid = appData.columns.find(c => c.splitOf === base.id);
  const a = appData.amounts[`${pid}:${base.id}`] || 0, o = hid ? (appData.amounts[`${pid}:${hid.id}`] || 0) : 0;
  g('pnSplitOwner').value = o; g('pnSplitOwner').dataset.total = a + o;
  g('pnSplitInfo').textContent = `«${base.label}»: کل ${fmt(a + o)} تومان = مستاجر ${fmt(a)} + مالک ${fmt(o)}`;
}
window.pnSplitPreset = function() { const i = document.getElementById('pnSplitOwner'); i.value = i.dataset.total || 0; }
window.pnSplit = function() {
  if (!isAdmin) return;
  const pid = document.getElementById('pnCellPerson').value, person = appData.people.find(p => p.id === pid);
  const col = appData.columns.find(c => c.id === document.getElementById('pnCellCol').value);
  const base = col && (col.hidden ? appData.columns.find(c => c.id === col.splitOf) : col);
  if (!person || !base) return;
  if (!isTenant(person)) { notify('warning', 'این واحد مستاجر نیست', 'ابتدا در تب «ساکنین» نقش این واحد را «مستاجر» کنید تا سهم مالک جدا شود.'); return; }
  if (base.payer === 'owner') { notify('warning', 'کل این ستون با مالک است', 'ستون‌های «بر عهده‌ی مالک» نیازی به تفکیک ندارند.'); return; }
  let hid = appData.columns.find(c => c.splitOf === base.id);
  const kB = `${pid}:${base.id}`, kH = hid ? `${pid}:${hid.id}` : null;
  const total = (appData.amounts[kB] || 0) + (kH ? (appData.amounts[kH] || 0) : 0), own = pnNum('pnSplitOwner');
  if (own < 0 || own > total) { notify('error', 'مبلغ نامعتبر', `سهم مالک باید بین ۰ و ${fmt(total)} تومان باشد.`); return; }
  if (appData.paid[kB] || (kH && appData.paid[kH])) { notify('warning', 'خانه تسویه شده است', 'ابتدا دکمه‌ی ↺ را بزنید تا تسویه برگردد، سپس تفکیک کنید.'); return; }
  if (partialSum(pid, base.id) > total - own) { notify('error', 'واریزی مستاجر بیشتر است', `مستاجر قبلاً ${fmt(partialSum(pid, base.id))} تومان پرداخته و سهم جدیدش از آن کمتر می‌شود.`); return; }
  if (hid && partialSum(pid, hid.id) > own) { notify('error', 'واریزی مالک بیشتر است', `برای سهم مالک قبلاً ${fmt(partialSum(pid, hid.id))} تومان ثبت شده است.`); return; }
  if (!hid && own === 0) { notify('info', 'تغییری لازم نیست', 'سهم مالک صفر است.'); return; }
  if (!hid) {
    hid = { id: 'c_' + Date.now(), label: base.label + ' (سهم مالک)', type: 'fixed', payer: 'owner', hidden: true, splitOf: base.id };
    appData.columns.splice(appData.columns.findIndex(c => c.id === base.id) + 1, 0, hid);
  }
  appData.amounts[kB] = total - own;
  appData.amounts[`${pid}:${hid.id}`] = own;
  saveData(); render(); fillCell();
  notify('success', 'تفکیک انجام شد', `${person.name}\nسهم مستاجر: ${fmt(total - own)} تومان\nسهم مالک: ${fmt(own)} تومان (در جدول مالکین)`);
}
window.fillCell = function() {
  const pid = document.getElementById('pnCellPerson').value, cid = document.getElementById('pnCellCol').value;
  const key = `${pid}:${cid}`;
  document.getElementById('pnCellAmount').value = appData.amounts[key] || 0;
  document.getElementById('pnCellDetail').value = appData.details[key] || '';
  const ps = partialSum(pid, cid);
  document.getElementById('pnCellInfo').textContent =
    (appData.paid[key] ? 'این خانه «تسویه‌شده» ثبت شده است. ' : '') + (ps ? `مجموع واریزی‌های ثبت‌شده: ${fmt(ps)} تومان.` : '');
  fillSplit();
}

window.saveCell = function() {
  const pid = document.getElementById('pnCellPerson').value, cid = document.getElementById('pnCellCol').value;
  const key = `${pid}:${cid}`;
  const amount = parseInt(document.getElementById('pnCellAmount').value);
  const detail = document.getElementById('pnCellDetail').value.trim();
  if (isNaN(amount) || amount < 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  if (amount < partialSum(pid, cid)) { notify('error', 'مبلغ کمتر از واریزی‌هاست', 'ابتدا واریزی‌های این خانه را از تاریخچه‌ی پرداخت حذف کنید.'); return; }
  appData.amounts[key] = amount;
  if (detail) appData.details[key] = detail; else delete appData.details[key];
  saveData(); render(); fillCell();
  notify('success', 'ذخیره شد', 'مبلغ این خانه به‌روز شد.');
}

window.backupData = function() {
  if (!isAdmin) return;
  const dataStr = JSON.stringify(appData, null, 2);
  const blob = new Blob([dataStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `apartment_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}

window.restoreData = function(event) {
  if (!isAdmin) return;
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const parsedData = JSON.parse(e.target.result);
      if (parsedData.people && parsedData.columns && parsedData.amounts) {
        appData = parsedData;
        if (!appData.paid) appData.paid = {};
        if (!appData.details) appData.details = {};
        if (!appData.partialPayments) appData.partialPayments = {};
        saveData(); notify('success', 'بازیابی انجام شد', 'اطلاعات با موفقیت بازیابی شد.');
      } else { notify('error', 'فایل معتبر نیست', 'ساختار فایل پشتیبان درست نیست.'); }
    } catch (err) { notify('error', 'خطا در خواندن فایل', 'فایل انتخاب‌شده خوانده نشد.'); }
  };
  reader.readAsText(file);
  event.target.value = '';
}

document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', function(e) { if (e.target === this) this.classList.remove('active'); });
});

// ═══════════ چاپ: جا دادن خودکار جدول در یک صفحه‌ی A4 ═══════════
// با هر تعداد ستون، جدول به‌اندازه‌ی لازم کوچک می‌شود تا کامل در صفحه بیاید.
function enterPrintFit() {
  if (printingUnit) return; // چاپ صورت‌حساب یک واحد، جدول را کوچک نمی‌کند
  document.body.classList.add('print-fit');
  const tables = [...document.querySelectorAll('.table-wrapper table')];
  if (!tables.length) return;
  const extra = [...document.querySelectorAll('#notesSection .notes-card')];
  [...tables, ...extra].forEach(el => el.style.zoom = '');
  const w = Math.max(...tables.map(tb => tb.offsetWidth));
  const h = tables.reduce((sum, tb) => sum + tb.offsetHeight + 60, 0) + extra.reduce((sum, el) => sum + el.offsetHeight + 20, 0);
  const z = Math.min(1, 720 / w, 880 / h);             // عرض/ارتفاع قابل چاپ A4 عمودی (px)
  [...tables, ...extra].forEach(el => el.style.zoom = z.toFixed(3));
}
function exitPrintFit() {
  document.body.classList.remove('print-fit');
  document.querySelectorAll('.table-wrapper table, #notesSection .notes-card').forEach(el => el.style.zoom = '');
}
window.addEventListener('beforeprint', enterPrintFit);
window.addEventListener('afterprint', exitPrintFit);

// ═══════════ کارت جزئیات واحد: نگه داشتن انگشت (یا ماوس) روی هر ردیف ═══════════
let unitPid = null, unitScope = 'all', printingUnit = false, unitMenuOpen = false;
const unitYearCfg = { until: 12, discount: 0, scope: 'tenant' };
const BUILDING_NAME = 'آپارتمان مهر ۷';
const FA_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
function jalaliNow() {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(new Date());
  const g = t => +parts.find(p => p.type === t).value;
  return { y: g('year'), m: g('month'), d: g('day') };
}
function scopeCols(p, scope) {
  if (scope === 'owner') return isTenant(p) ? colsFor(p, 'owner') : [];
  if (scope === 'tenant') return colsFor(p, 'tenant');
  return relCols(p, appData.columns);
}
function cellInfo(p, col) {
  const key = `${p.id}:${col.id}`;
  const amount = appData.amounts[key] || 0;
  const r = remainingOf(p.id, col.id);
  const ps = partialSum(p.id, col.id), cs = creditSum(p.id, col.id);
  const subs = [];
  if (appData.details[key] && r > 0) subs.push(appData.details[key]);
  if (cs > 0) subs.push(`💳 کسر از اعتبار: ${fmt(cs)}`);
  if (ps - cs > 0) subs.push(`پرداخت شده: ${fmt(ps - cs)}`);
  let status;
  if (NOT_APPLICABLE.includes(key)) status = 'na';
  else if (amount === 0) status = col.type === 'fixed' ? 'settled0' : 'na';
  else status = r <= 0 ? 'settled' : 'due';
  return { amount, r, paid: status === 'na' ? 0 : Math.max(0, amount - r), subs, status };
}
function scopeTotals(p, cols) {
  return cols.reduce((t, c) => { const i = cellInfo(p, c); t.amount += i.status === 'na' ? 0 : i.amount; t.paid += i.paid; t.rem += i.status === 'due' ? i.r : 0; return t; }, { amount: 0, paid: 0, rem: 0 });
}
const SCOPE_TITLE = { all: 'تمام هزینه‌ها و شارژ', tenant: 'سهم مستاجر', owner: 'سهم مالک', credit: 'دفتر اعتبار', year: 'پرداخت یکجا تا پایان سال' };

function yearCalc(p) {
  const cur = jalaliNow();
  const until = Math.max(unitYearCfg.until, Math.min(12, cur.m + 1));
  const months = Math.max(0, until - cur.m);
  const rate = appData.rates[p.id]?.monthly ?? appData.baseCharge;
  const cols = (isTenant(p) && unitYearCfg.scope === 'all') ? appData.columns : colsFor(p, 'tenant');
  const outstanding = scopeTotals(p, cols).rem;
  const gross = rate * months;
  const discount = Math.round(gross * (Math.min(100, Math.max(0, unitYearCfg.discount)) / 100));
  const credit = Math.max(0, creditBalance(p.id));
  const list = []; for (let m = cur.m + 1; m <= until; m++) list.push(FA_MONTHS[m - 1]);
  return { cur, until, months, rate, outstanding, gross, discount, credit, net: Math.max(0, outstanding + gross - discount - credit), list };
}
const monthRangeText = c => c.months ? `${c.list[0]}${c.months > 1 ? ' تا ' + c.list[c.list.length - 1] : ''}` : '—';

function unitCardHtml(p) {
  const st = appData.settings, tenant = isTenant(p);
  if (!tenant && (unitScope === 'tenant' || unitScope === 'owner')) unitScope = 'all';
  const tabs = tenant ? [['all', 'همه'], ['tenant', 'سهم مستاجر'], ['owner', 'سهم مالک']] : [['all', 'همه']];
  if (st.showCredit || isAdmin) tabs.push(['credit', '💳 اعتبار']);
  tabs.push(['year', '📅 تا آخر سال']);
  if (unitScope === 'credit' && !(st.showCredit || isAdmin)) unitScope = 'all';
  const bal = creditBalance(p.id);
  const head = `<div class="uc-head">
      ${isAdmin ? `<button class="uc-btn" onclick="unitStep(-1)" title="واحد قبلی">›</button>` : ''}
      <div class="uc-title"><b>${esc(p.name)}</b><small>${tenant ? 'مستاجر' + (p.landlord ? ' — مالک: ' + esc(p.landlord) : '') : 'مالک / ساکن'}</small></div>
      ${isAdmin ? `<button class="uc-btn" onclick="unitStep(1)" title="واحد بعدی">‹</button>` : ''}
      ${isAdmin ? `<button class="uc-btn" onclick="unitMenuToggle()" title="مدیریت این واحد">⚙️</button>` : ''}
      <button class="uc-btn" onclick="closeUnitCard()" title="بستن">✕</button></div>
    ${isAdmin && unitMenuOpen ? `<div class="uc-menu"><b>⚙️ مدیریت «${esc(p.name)}»</b>
      <button onclick="unitManage('cell')">✏️ ویرایش و تفکیک سهم مالک</button><button onclick="unitManage('credit')">💳 اعتبار و کسر</button>
      <button onclick="unitManage('people')">👤 مالک / مستاجر و نام مالک</button><button onclick="unitManage('rates')">💰 نرخ ویژه شارژ</button>
      <button onclick="unitManage('cols')">🧾 هزینه‌ها و ستون‌ها</button><button onclick="unitManage('settings')">⚙️ تنظیمات و پشتیبان</button></div>` : ''}
    <div class="uc-tabs">${tabs.map(([k, l]) => `<button data-k="${k}" class="${unitScope === k ? 'on' : ''}" onclick="unitTab('${k}')">${l}</button>`).join('')}</div>`;
  const foot = `<div class="uc-foot">
      <button class="btn btn-primary" onclick="unitImage()">📷 عکس برای ارسال</button>
      <button class="btn btn-info" onclick="unitPrint()">🖨 چاپ / PDF</button>
      ${isAdmin ? `<button class="btn btn-success" onclick="unitPay()">💵 ثبت واریزی</button>` : ''}
      <button class="btn btn-secondary" onclick="closeUnitCard()">بستن</button></div>`;

  if (unitScope === 'credit') {
    const L = ledgerWithBalance(p.id);
    const inc = L.filter(x => x.e.type === 'deposit').reduce((q, x) => q + x.e.amount, 0), dec = L.filter(x => x.e.type !== 'deposit').reduce((q, x) => q + x.e.amount, 0);
    const lrows = L.map(({ e, bal: after }, i) => {
      const t = ledgerText(e), cls = e.type === 'deposit' ? 'cr-p' : (e.type === 'refund' ? 'cr-r' : 'cr-m');
      return `<div class="uc-row ${cls}" style="animation-delay:${0.1 + i * 0.04}s"><span class="uc-label">${t.label}<span class="uc-sub">${esc(e.date)}${t.reason ? ' — ' + esc(t.reason) : ''}</span></span>
        <span class="uc-val ${e.type === 'deposit' ? 'green' : 'red'}">${e.type === 'deposit' ? '+' : '−'}${fmt(e.amount)}<small>مانده: ${fmt(after)}</small></span></div>`;
    }).join('') || '<div class="pn-empty">هنوز تراکنش اعتباری ثبت نشده است.</div>';
    return head + `<div class="uc-tiles"><div class="uc-tile good"><small>جمع افزایش‌ها</small><b>${fmt(inc)}</b></div><div class="uc-tile bad"><small>جمع کسر و برگشت</small><b>${fmt(dec)}</b></div><div class="uc-tile ${bal > 0 ? 'good' : ''}"><small>اعتبار فعلی</small><b>${fmt(Math.max(0, bal))}</b></div></div>
      <div class="uc-list">${lrows}</div>
      ${isAdmin ? `<div class="uc-foot" style="padding-bottom:0"><button class="btn btn-warning" onclick="unitManage('credit')">➕ افزایش / ➖ کسر / ↩️ برگشت وجه</button></div>` : ''}` + foot;
  }

  if (unitScope === 'year') {
    const c = yearCalc(p), cur = c.cur;
    const opts = []; for (let m = cur.m + 1; m <= 12; m++) opts.push(`<option value="${m}" ${m === c.until ? 'selected' : ''}>${FA_MONTHS[m - 1]}</option>`);
    const body = c.until <= cur.m || !opts.length
      ? `<div class="pn-empty">ماه آینده‌ای تا پایان سال باقی نمانده است.</div>`
      : `<div class="uc-year"><div class="pn-grid2">
          <div><label>تا پایان ماه</label><select class="form-control" onchange="unitYearSet('until', this.value)">${opts.join('')}</select></div>
          <div><label>تخفیف پرداخت یکجا (٪)</label><input class="form-control" type="number" min="0" max="100" value="${unitYearCfg.discount}" onchange="unitYearSet('discount', this.value)"></div></div>
        ${tenant ? `<label>مانده‌ی فعلی شامل</label><select class="form-control" style="margin-bottom:6px" onchange="unitYearSet('scope', this.value)"><option value="tenant" ${unitYearCfg.scope === 'tenant' ? 'selected' : ''}>فقط سهم مستاجر</option><option value="all" ${unitYearCfg.scope === 'all' ? 'selected' : ''}>مستاجر + مالک</option></select>` : ''}</div>
        <div class="uc-list">
          <div class="uc-row"><span class="uc-label">مانده‌ی فعلی بدهی</span><span class="uc-val ${c.outstanding ? 'red' : 'green'}">${c.outstanding ? fmt(c.outstanding) : '✓ تسویه'}</span></div>
          <div class="uc-row"><span class="uc-label">شارژ ماه‌های آینده<span class="uc-sub">${c.months.toLocaleString('fa-IR')} ماه (${monthRangeText(c)}) × ${fmt(c.rate)}${appData.rates[p.id] ? ' (نرخ ویژه)' : ''}</span></span><span class="uc-val">${fmt(c.gross)}</span></div>
          ${c.discount ? `<div class="uc-row"><span class="uc-label">تخفیف پرداخت یکجا</span><span class="uc-val green">− ${fmt(c.discount)}</span></div>` : ''}
          ${c.credit ? `<div class="uc-row"><span class="uc-label">اعتبار موجود</span><span class="uc-val green">− ${fmt(c.credit)}</span></div>` : ''}</div>
        <div class="uc-total"><span>جمع قابل پرداخت تا پایان ${FA_MONTHS[c.until - 1]}</span><b>${fmt(c.net)}</b></div>
        <div class="uc-hint">اگر ستون ماه‌های آینده را قبلاً ساخته‌اید، آن‌ها در «مانده‌ی فعلی» حساب شده‌اند؛ پس ماه پایان را به همان ماه‌های ساخته‌نشده محدود کنید.</div>
        ${isAdmin && c.months ? `<div class="uc-foot" style="padding-bottom:0"><button class="btn btn-warning" onclick="unitYearRecord()">💾 ثبت پیش‌پرداخت به‌عنوان اعتبار (کسر خودکار ماه‌ها)</button></div>` : ''}`;
    return head + body + foot;
  }

  const cols = scopeCols(p, unitScope);
  const t = scopeTotals(p, cols);
  let tiles;
  if (unitScope === 'all' && tenant) {
    const tt = scopeTotals(p, colsFor(p, 'tenant')), ot = scopeTotals(p, colsFor(p, 'owner'));
    tiles = `<div class="uc-tile tn ${tt.rem ? 'bad' : 'good'}"><small>مانده‌ی مستاجر</small><b>${tt.rem ? fmt(tt.rem) : '✓'}</b></div>
      <div class="uc-tile ow ${ot.rem ? 'bad' : 'good'}"><small>مانده‌ی مالک</small><b>${ot.rem ? fmt(ot.rem) : '✓'}</b></div>
      <div class="uc-tile"><small>جمع کل مانده</small><b>${fmt(tt.rem + ot.rem)}</b></div>`;
  } else {
    tiles = `<div class="uc-tile ${t.rem ? 'bad' : 'good'}"><small>جمع مانده بدهی</small><b>${t.rem ? fmt(t.rem) : 'تسویه ✓'}</b></div>
      <div class="uc-tile"><small>پرداخت / تسویه‌شده</small><b>${fmt(t.paid)}</b></div>
      ${unitScope === 'owner' ? `<div class="uc-tile"><small>مالک</small><b style="font-size:9pt">${esc(p.landlord || '—')}</b></div>`
        : `<div class="uc-tile ${st.showCredit && bal > 0 ? 'good' : ''}"><small>اعتبار</small><b>${st.showCredit ? fmt(Math.max(0, bal)) : '—'}</b></div>`}`;
  }
  const rowHtml = (col, i, cls) => {
    const ci = cellInfo(p, col);
    let val;
    if (ci.status === 'na') val = '<span class="uc-val muted">—</span>';
    else if (ci.status === 'due') val = `<span class="uc-val red">${fmt(ci.r)}</span>`;
    else { val = '<span class="uc-val green">✓ تسویه</span>'; if (ci.status === 'settled') ci.subs.unshift(`مبلغ: ${fmt(ci.amount)}`); }
    return `<div class="uc-row ${cls}" style="animation-delay:${0.1 + i * 0.04}s"><span class="uc-label">${esc(col.label)}${ci.subs.map(x => `<span class="uc-sub">${esc(x)}</span>`).join('')}</span>${val}</div>`;
  };
  let rows;
  if (unitScope === 'all' && tenant) {
    const tc = colsFor(p, 'tenant'), oc = colsFor(p, 'owner');
    const sec = (list, cls, title) => { if (!list.length) return ''; const tt = scopeTotals(p, list);
      return `<div class="uc-sec ${cls}"><span>${title}</span><b>${tt.rem ? 'مانده: ' + fmt(tt.rem) : '✓ تسویه'}</b></div>` + list.map((c, i) => rowHtml(c, i, cls)).join(''); };
    rows = sec(tc, 't', 'سهم مستاجر') + sec(oc, 'o', 'سهم مالک' + (p.landlord ? ' — ' + esc(p.landlord) : ''));
  } else {
    rows = cols.map((c, i) => rowHtml(c, i, tenant ? (unitScope === 'owner' ? 'o' : 't') : '')).join('');
  }
  rows = rows || '<div class="pn-empty">این واحد در این بخش هزینه‌ای ندارد.</div>';
  const notes = (buildNotes(p.id)[0] || { lines: [] }).lines;
  const noticeBox = (tenant && (unitScope === 'all' || unitScope === 'owner') && colsFor(p, 'owner').length && noticeText()) ? `<div class="uc-notice"><b>📌 توجه مهم</b>${esc(noticeText())}</div>` : '';
  return head + `<div class="uc-tiles">${tiles}</div><div class="uc-list">${rows}</div>${noticeBox}`
    + (notes.length ? `<div class="uc-notes"><b>📝 نکات</b><ul>${notes.map(noteLi).join('')}</ul></div>` : '') + foot;
}
function renderUnitCard(keepScroll) {
  const card = document.querySelector('#unitOverlay .unit-card'), p = appData.people.find(x => x.id === unitPid);
  if (!card || !p) return;
  const top = card.scrollTop;
  card.innerHTML = unitCardHtml(p);
  card.scrollTop = keepScroll ? top : 0;
}
function openUnitCard(pid, y) {
  const p = appData.people.find(x => x.id === pid); if (!p) return;
  unitPid = pid;
  if (y != null) { unitScope = 'all'; unitMenuOpen = false; }
  let ov = document.getElementById('unitOverlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'unitOverlay'; ov.className = 'unit-overlay';
    ov.innerHTML = '<div class="unit-card"></div>';
    ov.addEventListener('click', e => { if (e.target === ov) closeUnitCard(); });
    document.body.appendChild(ov);
  }
  renderUnitCard(false);
  if (y != null) ov.firstElementChild.style.setProperty('--dy', Math.max(-220, Math.min(220, (y - window.innerHeight / 2) * 0.6)) + 'px');
  requestAnimationFrame(() => ov.classList.add('active'));
}
window.unitMenuToggle = function() { unitMenuOpen = !unitMenuOpen; renderUnitCard(true); }
window.unitManage = function(tab) { const id = unitPid; unitMenuOpen = false; closeUnitCard(); setTimeout(() => openAdminPanelFor(tab, id), 200); }
window.unitTab = function(k) { unitScope = k; renderUnitCard(true); }
window.unitYearSet = function(k, v) { unitYearCfg[k] = (k === 'scope') ? v : (parseInt(v) || 0); renderUnitCard(true); }
window.unitYearRecord = async function() {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === unitPid); if (!p) return;
  const c = yearCalc(p); if (!c.months) return;
  const note = `پیش‌پرداخت شارژ ${c.months.toLocaleString('fa-IR')} ماه (${monthRangeText(c)})${c.discount ? ` با تخفیف ${fmt(c.discount)}` : ''}`;
  const ok = await showDialog({ type: 'info', icon: '📅', title: `ثبت پیش‌پرداخت «${p.name}»`,
    message: 'مبلغ شارژ ماه‌های آینده فقط به‌عنوان اعتبار ثبت می‌شود. هیچ کسری خودکار انجام نمی‌شود؛ هر ماه خودتان از «پنل ← اعتبار ساکنین» کسر کنید. مانده‌ی فعلی بدهی را جداگانه با دکمه‌ی 💵 ثبت کنید.',
    rows: [['شارژ ماه‌های آینده (اعتبار ثبت‌شونده)', fmt(c.gross) + ' تومان'], ['تخفیف مدیر', fmt(c.discount) + ' تومان']],
    total: ['دریافتی از ساکن بابت پیش‌پرداخت', fmt(c.gross - c.discount) + ' تومان'], confirmText: 'تأیید و ثبت', cancelText: 'انصراف' });
  if (!ok) return;
  addLedger(p.id, { type: 'deposit', amount: c.gross, note });
  saveData(); render(); renderUnitCard(true);
  toast('✅ پیش‌پرداخت ثبت شد', note);
}

// ─── صورت‌حساب: ساخت عکس و چاپ ───
function creditStatementBody(p) {
  const L = ledgerWithBalance(p.id);
  const inc = L.filter(x => x.e.type === 'deposit').reduce((q, x) => q + x.e.amount, 0), dec = L.filter(x => x.e.type !== 'deposit').reduce((q, x) => q + x.e.amount, 0);
  const rows = L.map(({ e, bal }) => {
    const t = ledgerText(e), dep = e.type === 'deposit', cls = dep ? 'cr-p' : (e.type === 'refund' ? 'cr-r' : 'cr-m');
    return `<tr class="${cls}"><td>${esc(e.date)}</td><td>${t.label}${t.reason ? `<small>${esc(t.reason)}</small>` : ''}</td><td class="green">${dep ? fmt(e.amount) : '—'}</td><td class="red">${dep ? '—' : fmt(e.amount)}</td><td>${fmt(bal)}</td></tr>`;
  }).join('') || '<tr><td colspan="5">تراکنشی ثبت نشده است.</td></tr>';
  return `<table><colgroup><col style="width:17%"><col style="width:35%"><col style="width:16%"><col style="width:16%"><col style="width:16%"></colgroup>
    <thead><tr><th>تاریخ</th><th style="text-align:right">شرح</th><th>افزایش</th><th>کسر / برگشت</th><th>مانده</th></tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><td colspan="2">جمع</td><td>${fmt(inc)}</td><td>${fmt(dec)}</td><td>${fmt(inc - dec)}</td></tr></tfoot></table>
    <div class="st-total g"><span>اعتبار باقی‌مانده‌ی ${esc(p.name)} نزد مدیر</span><span>${fmt(Math.max(0, inc - dec))} تومان</span></div>`;
}
function statementHtml(p) {
  const scope = unitScope, tenant = isTenant(p), d = todayFa();
  let body = '';
  if (scope === 'credit') {
    body = creditStatementBody(p);
  } else if (scope === 'year') {
    const c = yearCalc(p);
    body = `<table><colgroup><col style="width:66%"><col style="width:34%"></colgroup><thead><tr><th style="text-align:right">شرح</th><th>مبلغ (تومان)</th></tr></thead><tbody>
      <tr><td>مانده‌ی فعلی بدهی</td><td class="${c.outstanding ? 'red' : 'green'}">${c.outstanding ? fmt(c.outstanding) : 'تسویه'}</td></tr>
      <tr><td>شارژ ماه‌های آینده<small>${c.months.toLocaleString('fa-IR')} ماه (${monthRangeText(c)}) × ${fmt(c.rate)}</small></td><td>${fmt(c.gross)}</td></tr>
      ${c.discount ? `<tr><td>تخفیف پرداخت یکجا</td><td class="green">− ${fmt(c.discount)}</td></tr>` : ''}
      ${c.credit ? `<tr><td>اعتبار موجود</td><td class="green">− ${fmt(c.credit)}</td></tr>` : ''}</tbody></table>
      <div class="st-total"><span>جمع قابل پرداخت تا پایان ${FA_MONTHS[c.until - 1]}</span><span>${fmt(c.net)} تومان</span></div>`;
  } else {
    const cols = scopeCols(p, scope), t = scopeTotals(p, cols);
    const trOf = (col, cls) => {
      const ci = cellInfo(p, col);
      const sub = ci.subs.length ? `<small>${ci.subs.map(esc).join(' — ')}</small>` : '';
      if (ci.status === 'na') return `<tr class="${cls}"><td>${esc(col.label)}</td><td>—</td><td>—</td><td>—</td></tr>`;
      return `<tr class="${cls}"><td>${esc(col.label)}${sub}</td><td>${ci.amount ? fmt(ci.amount) : '—'}</td><td>${ci.paid ? fmt(ci.paid) : '—'}</td><td class="${ci.status === 'due' ? 'red' : 'green'}">${ci.status === 'due' ? fmt(ci.r) : '✓ تسویه'}</td></tr>`;
    };
    const section = (list, cls, title) => {
      if (!list.length) return '';
      const x = scopeTotals(p, list);
      return `<tr class="sec ${cls}"><td colspan="4">${title}</td></tr>${list.map(c => trOf(c, cls)).join('')}<tr class="sub ${cls}"><td>جمع ${title}</td><td>${fmt(x.amount)}</td><td>${fmt(x.paid)}</td><td>${x.rem ? fmt(x.rem) : '✓ تسویه'}</td></tr>`;
    };
    const rows = (scope === 'all' && tenant)
      ? section(colsFor(p, 'tenant'), 't', 'سهم مستاجر') + section(colsFor(p, 'owner'), 'o', 'سهم مالک' + (p.landlord ? ' — ' + esc(p.landlord) : ''))
      : cols.map(c => trOf(c, tenant ? (scope === 'owner' ? 'o' : 't') : '')).join('');
    body = `<table><colgroup><col style="width:40%"><col style="width:20%"><col style="width:20%"><col style="width:20%"></colgroup><thead><tr><th style="text-align:right">بابت</th><th>مبلغ</th><th>پرداخت‌شده</th><th>مانده</th></tr></thead><tbody>${rows}</tbody>
      <tfoot><tr><td>${scope === 'all' && tenant ? 'جمع کل (مستاجر + مالک)' : 'جمع'}</td><td>${fmt(t.amount)}</td><td>${fmt(t.paid)}</td><td>${t.rem ? fmt(t.rem) : '✓ تسویه'}</td></tr></tfoot></table>`;
    const notes = (buildNotes(p.id)[0] || { lines: [] }).lines;
    if (notes.length) body += `<div class="st-notes"><b>نکات</b><ul>${notes.map(noteLi).join('')}</ul></div>`;
  }
  return `<div class="st-head"><div><h2>🏢 ${esc(BUILDING_NAME)}</h2><small>صورت‌حساب هزینه‌ها و شارژ</small></div><small>تاریخ: ${d}</small></div>
    <div class="st-unit"><div><b>${esc(p.name)}</b><div style="font-size:9pt;color:#6b7280">${tenant ? 'مستاجر' + (p.landlord ? ' — مالک: ' + esc(p.landlord) : '') : 'مالک / ساکن'}</div></div><span class="st-scope ${scope === 'owner' ? 'o' : (scope === 'credit' ? 'c' : '')}">${SCOPE_TITLE[scope]}</span></div>
    ${body}${(tenant && (scope === 'all' || scope === 'owner') && colsFor(p, 'owner').length && noticeText()) ? `<div class="st-notice"><b>📌 توجه مهم</b>${esc(noticeText())}</div>` : ''}<div class="st-foot"><span>مدیر ساختمان</span><span>${esc(BUILDING_NAME)}</span></div>`;
}
function mountStatement() {
  const p = appData.people.find(x => x.id === unitPid); if (!p) return null;
  document.getElementById('unitStatement')?.remove();
  const el = document.createElement('div');
  el.id = 'unitStatement'; el.innerHTML = statementHtml(p);
  document.body.appendChild(el);
  return el;
}
window.unitPrint = function() {
  if (!mountStatement()) return;
  printingUnit = true;
  document.body.classList.add('print-unit');
  setTimeout(() => window.print(), 80);
}
window.addEventListener('afterprint', () => {
  if (!printingUnit) return;
  printingUnit = false;
  document.body.classList.remove('print-unit');
  document.getElementById('unitStatement')?.remove();
});
function loadHtml2Canvas() {
  if (window.html2canvas) return Promise.resolve();
  return new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
    sc.onload = res; sc.onerror = () => rej(new Error('html2canvas'));
    document.head.appendChild(sc);
  });
}
window.unitImage = async function() {
  const el = mountStatement(); if (!el) return;
  const p = appData.people.find(x => x.id === unitPid);
  toast('⏳ در حال ساخت عکس…');
  try {
    await loadHtml2Canvas();
    if (document.fonts?.ready) await document.fonts.ready;
    const canvas = await html2canvas(el, { scale: 2, backgroundColor: '#ffffff', useCORS: true });
    canvas.toBlob(blob => { el.remove(); showImagePreview(blob, `${p.name}-${SCOPE_TITLE[unitScope]}.png`); }, 'image/png');
  } catch (e) {
    el.remove();
    notify('error', 'ساخت عکس انجام نشد', 'اینترنت را بررسی کنید یا از دکمه‌ی «چاپ / PDF» استفاده کنید.');
  }
}
function showImagePreview(blob, fname) {
  document.getElementById('imgPreview')?.remove();
  const url = URL.createObjectURL(blob);
  const file = new File([blob], fname, { type: 'image/png' });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  const ov = document.createElement('div');
  ov.id = 'imgPreview'; ov.className = 'img-preview';
  ov.innerHTML = `<img src="${url}" alt="صورت‌حساب"><small>اگر دکمه‌ها کار نکرد، انگشت را روی عکس نگه دارید و «ذخیره» را بزنید.</small>
    <div class="row">${canShare ? '<button class="btn btn-success" id="ipShare">📤 اشتراک‌گذاری</button>' : ''}<a class="btn btn-primary" id="ipDl" href="${url}" download="${esc(fname)}">⬇️ دانلود</a><button class="btn btn-secondary" id="ipClose">بستن</button></div>`;
  document.body.appendChild(ov);
  const close = () => { ov.classList.remove('active'); setTimeout(() => { ov.remove(); URL.revokeObjectURL(url); }, 300); };
  ov.querySelector('#ipClose').onclick = close;
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  if (canShare) ov.querySelector('#ipShare').onclick = () => navigator.share({ files: [file], title: fname }).catch(() => {});
  requestAnimationFrame(() => ov.classList.add('active'));
}

window.closeUnitCard = function() { if (document.body.classList.contains('resident')) return; unitPid = null; document.getElementById('unitOverlay')?.classList.remove('active'); }
window.unitStep = function(d) {
  const i = appData.people.findIndex(p => p.id === unitPid); if (i < 0) return;
  const n = appData.people[(i + d + appData.people.length) % appData.people.length];
  openUnitCard(n.id, null);
}
window.unitPay = function() { const id = unitPid, sc = unitScope; closeUnitCard(); if (id) openPaymentModal(id, sc === 'owner' ? 'owner' : 'tenant'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && unitPid && !dlgResolve) closeUnitCard(); });

(function setupLongPress() {
  const HOLD_MS = 550, MOVE_TOL = 10;
  let timer = null, pre = null, row = null, sx = 0, sy = 0;
  const cancel = () => { clearTimeout(timer); clearTimeout(pre); if (row) row.classList.remove('holding'); row = null; };
  document.addEventListener('pointerdown', e => {
    if (e.button > 0 || e.target.closest('button, input, select, textarea, a')) return;
    const tr = e.target.closest('tr[data-pid]'); if (!tr || !appData) return;
    cancel(); row = tr; sx = e.clientX; sy = e.clientY;
    pre = setTimeout(() => row && row.classList.add('holding'), 150);
    timer = setTimeout(() => {
      const pid = row.dataset.pid, y = row.getBoundingClientRect().top + row.offsetHeight / 2;
      cancel();
      try { navigator.vibrate && navigator.vibrate(18); window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('medium'); } catch (_) {}
      openUnitCard(pid, y);
    }, HOLD_MS);
  });
  document.addEventListener('pointermove', e => { if (row && Math.hypot(e.clientX - sx, e.clientY - sy) > MOVE_TOL) cancel(); });
  ['pointerup', 'pointercancel', 'scroll'].forEach(ev => document.addEventListener(ev, cancel, true));
  document.addEventListener('contextmenu', e => { if (e.target.closest('tr[data-pid]')) e.preventDefault(); });
})();

// ═══════════ شروع برنامه (آخر فایل، تا همه‌ی ثابت‌ها و توابع آماده باشند) ═══════════
if (window.db) initApp();
else window.addEventListener('firebaseReady', initApp, { once: true });

// ═══════════ منوی همبرگری مدیر ═══════════
const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const IC = {
  popups: 'M3 11v2a1 1 0 0 0 1 1h3l8 5V5L7 10H4a1 1 0 0 0-1 1M19 9a4 4 0 0 1 0 6',
  access: 'M15 7a4 4 0 1 1-4 4L3 19v2h4v-2h2v-2h2l2-2',
  unit: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6',
  month: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 2v4M8 2v4M3 10h18M12 13v5M9.5 15.5h5',
  column: 'M4 4h6v16H4zM17 8v8M13 12h8',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v5M14 11v5',
  people: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  cols: 'M4 3h16v18l-3-2-3 2-2-2-2 2-3-2-3 2zM8 8h8M8 12h8',
  credit: 'M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20M6 15h4',
  rates: 'M19 5 5 19M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5M17.5 20a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5',
  cell: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  print: 'M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z',
  down: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  up: 'M12 16V4M7 9l5-5 5 5M5 21h14',
  reset: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9'
};
const TAB_HINTS = { people: 'نام، نقش و مالک هر واحد', cols: 'افزودن، حذف و ترتیب ستون‌ها', credit: 'واریز، کسر و برگشت وجه', rates: 'شارژ متفاوت برای هر ساکن', cell: 'مبلغ و توضیح هر خانه', settings: 'عنوان‌ها، متن‌ها و نکات', access: 'شماره‌ها، تأیید و آخرین ورود', popups: 'اخطار، مراسم و یادبود' };
const TOGGLES = [['showOwnerTable','جدول مالکین'], ['showCredit','اعتبار و کسرها در نکات'], ['showTotalCol','ستون جمع کل'], ['creditOnTrash','دکمه‌ی سطل از اعتبار کم کند']];

const drawer = () => document.getElementById('adminDrawer');
const isDrawerOpen = () => drawer().classList.contains('open');

function renderDrawer() {
  if (!isAdmin || !appData.settings) return;
  const tile = (a, i, label, cls = '') => `<button class="dw-tile ${cls}" data-act="${a}">${icon(IC[i])}<span>${label}</span></button>`;
  const tabs = PANEL_TABS.map(([k, label]) => `<button class="dw-item" data-act="tab:${k}"><i class="t-${k}">${icon(IC[k])}</i><span><b>${label.replace(/^\S+\s/, '')}</b><small>${TAB_HINTS[k]}</small></span></button>`).join('');
  const toggles = TOGGLES.map(([k, label]) => `<label class="dw-toggle"><span>${label}</span><span class="pn-switch"><input type="checkbox" data-key="${k}" ${appData.settings[k] ? 'checked' : ''}><span></span></span></label>`).join('');
  document.getElementById('drawerBody').innerHTML = `
    <h4>افزودن و حذف</h4>
    <div class="dw-grid">${tile('person','unit','واحد جدید')}${tile('month','month','ماه جدید')}${tile('fixed','column','ستون هزینه')}${tile('tab:cols','trash','حذف ستون','danger')}</div>
    <h4>مدیریت</h4>${tabs}
    <h4>نمایش و رفتار</h4>${toggles}
    <h4>ابزارها</h4>
    <div class="dw-grid">${tile('print','print','چاپ')}${tile('backup','down','پشتیبان')}${tile('restore','up','بازیابی')}${tile('reset','reset','صفرکردن پرداختی','danger')}</div>`;
}

window.openDrawer = function() {
  if (!isAdmin) return;
  renderDrawer();
  drawer().inert = false;
  drawer().classList.add('open');
  document.getElementById('drawerShade').classList.add('open');
  document.getElementById('menuBtn').setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
  document.getElementById('drawerClose').focus();
};
function closeDrawer() {
  drawer().inert = true;
  drawer().classList.remove('open');
  document.getElementById('drawerShade').classList.remove('open');
  document.getElementById('menuBtn').setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}
window.closeDrawer = closeDrawer;

drawer().addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act || !isAdmin) return;
  if (act === 'restore') { document.getElementById('dwRestore').click(); return; }
  closeDrawer();
  if (act.startsWith('tab:')) { panelTab = act.slice(4); openAdminPanel(); }
  else if (act === 'person') openAddPersonModal();
  else if (act === 'month' || act === 'fixed') openAddColumnModal(act);
  else if (act === 'print') setTimeout(() => window.print(), 300);
  else if (act === 'backup') backupData();
  else if (act === 'reset') openResetPaidTotalModal();
  else if (act === 'logout') signOut(window.auth);
});
drawer().addEventListener('change', e => {
  if (e.target.id === 'dwRestore') { restoreData(e); closeDrawer(); }
  else if (e.target.dataset.key) { pnSetting(e.target.dataset.key, e.target.checked); render(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && isDrawerOpen()) closeDrawer(); });

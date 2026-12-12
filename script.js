import { ref, set, onValue } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import { signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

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

const isTenant = p => p.role === 'tenant';
const isLandlordCharge = (p, col) => isTenant(p) && col.payer === 'owner';
// ستون‌هایی که پرداخت آن‌ها در پنجره‌ی واریزی برای این شخص مجاز است
function colsFor(p, scope) {
  return scope === 'owner' ? appData.columns.filter(c => c.payer === 'owner') : appData.columns.filter(c => !isLandlordCharge(p, c));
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
let needsSeed = false;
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
  document.getElementById('adminToolbar').style.display = on ? 'flex' : 'none';
  badge.innerText = on ? "حالت: مدیر ساختمان 👑" : "حالت: فقط خواندن";
  badge.style.background = on ? "#d1fae5" : "#f3f4f6";
  badge.style.color = on ? "#047857" : "#4b5563";
  btn.innerText = on ? "خروج از حالت مدیر" : "🔒 ورود مدیر";
  btn.className = on ? "btn btn-danger" : "btn btn-secondary";
  if (on && needsSeed) { needsSeed = false; saveData(); }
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
  d.settings = Object.assign({ showOwnerTable: true, showCredit: true, generalNotes: '', autoCreditClick: true, ownerTitle: 'هزینه‌های بر عهده‌ی مالک (واحدهای اجاره‌ای)', ownerNote: '' }, d.settings || {});
  d.ledger = d.ledger || {};
  Object.keys(d.partialPayments).forEach(pid => Object.keys(d.partialPayments[pid]).forEach(cid => {
    d.partialPayments[pid][cid] = Object.values(d.partialPayments[pid][cid]);
  }));
  d.rates = d.rates || {};              // نرخ ویژه‌ی شارژ ماهانه برای هر ساکن
  d.baseCharge = d.baseCharge || 500000; // شارژ ماهانه‌ی عادی
  return d;
}

function initApp() {
  // فقط ایمیل مدیر اجازه‌ی ورود دارد؛ نشست قبلی هم حفظ می‌شود
  onAuthStateChanged(window.auth, (user) => {
    if (user && user.email === ADMIN_EMAIL) setAdminUI(true);
    else { if (user) signOut(window.auth); setAdminUI(false); }
  });

  onValue(ref(window.db, DATA_PATH), (snapshot) => {
    const data = snapshot.val();
    if (data) {
      appData = normalize(data);
    } else {
      appData = normalize(JSON.parse(JSON.stringify(window.initialData)));
      if (isAdmin) saveData(); else needsSeed = true;
    }
    render();
  });
}

if (window.db) initApp();
else window.addEventListener('firebaseReady', initApp, { once: true });

function saveData() {
  if (!window.db || !isAdmin) return; // نوشتن فقط برای مدیر
  set(ref(window.db, DATA_PATH), appData);
}

// ═══════════ رندر جدول ═══════════
function render() {
  if (!appData || !appData.columns) return;

  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tbody');
  const tfoot = document.getElementById('tableFoot');
  
  let thHtml = '<tr><th style="width:3%">#</th>';
  thHtml += `<th style="width:16%">نام واحد ${isAdmin ? `<button class="th-btn add" onclick="openAddPersonModal()">+</button>` : ''}</th>`;
  
  appData.columns.forEach(col => {
    thHtml += `<th>
      ${esc(col.label)}
      ${isAdmin ? `<button class="th-btn add" onclick="openAddColumnModal('${col.type}')">+</button>
      <button class="th-btn del" onclick="askDeleteColumn('${col.id}')">×</button>` : ''}
    </th>`;
  });
  
  thHtml += `<th style="width:15%">مانده بدهی</th><th class="action-col" style="width:3%"></th></tr>`;
  thead.innerHTML = thHtml;

  tbody.innerHTML = '';
  let visibleCount = 0, grandTotal = 0, sPaidTotal = 0;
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
    
    appData.columns.forEach(col => {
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
      const noteMark = ((appData.details[key] && cellRemaining > 0) || cellPartialSum > 0) ? '<sup class="nref">*</sup>' : '';

      if (isLandlordCharge(person, col)) {
        rowHtml += amount > 0 ? `<td><span class="ll-tag">با مالک</span></td>` : `<td><span style="color:#9ca3af;">—</span></td>`;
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
        rowHtml += `<td><div class="paid-anim">${CHECK_SVG} تسویه</div>${noteMark}${isAdmin && isPaid ? `<button class="tog-btn undo" onclick="togglePaid('${person.id}','${col.id}')">↺</button>` : (isAdmin && cSum > 0 ? `<button class="tog-btn undo" onclick="undoCredit('${person.id}','${col.id}')" title="لغو کسر از اعتبار">↺</button>` : '')}</td>`;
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
    
    rowHtml += `<td>${totalHtml}</td><td class="action-col"></td></tr>`;
    
    tbody.innerHTML += rowHtml;
    
    if (rowRemaining > 0) visibleCount++;
    grandTotal += rowRemaining;
  });

  let footHtml = `<tr><td colspan="2">جمع</td>`;
  appData.columns.forEach(col => {
    footHtml += `<td>${colSums[col.id] === 0 ? '—' : fmt(colSums[col.id])}</td>`;
  });
  footHtml += `<td class="total-cell">${fmt(grandTotal)}</td><td class="action-col"></td></tr>`;
  tfoot.innerHTML = footHtml;

  document.getElementById('debtCount').textContent = visibleCount.toLocaleString('fa-IR');
  document.getElementById('grandTotal2').textContent = fmt(grandTotal);
  
  lastPaidTotal = sPaidTotal;
  const displayTotal = Math.max(0, sPaidTotal - (appData.resetPaidView || 0));
  document.getElementById('sumPaidTotal').textContent = fmt(displayTotal);
  renderOwnerTable();
  renderNotes();
}

// ═══════════ جدول مالکین (واحدهای اجاره‌ای) ═══════════
// ═══════════ نکات زیر جدول (خودکار) ═══════════
function buildNotes(onlyId) {
  const st = appData.settings, blocks = [];
  appData.people.forEach(p => {
    if (onlyId && p.id !== onlyId) return;
    const lines = [];
    appData.columns.forEach(col => {
      const key = `${p.id}:${col.id}`;
      const ll = isLandlordCharge(p, col) ? ' (سهم مالک)' : '';
      const d = appData.details[key];
      if (d && remainingOf(p.id, col.id) > 0) lines.push(`${col.label}${ll}: ${d}`);
      Object.values(appData.partialPayments?.[p.id]?.[col.id] || []).filter(x => x.source !== 'credit').forEach(x =>
        lines.push(`${fmt(x.amount)} تومان از «${col.label}»${ll} پرداخت شد${x.date ? ' (' + x.date + ')' : ''}${x.note ? ' — ' + x.note : ''}`));
    });
    if (st.showCredit) {
      ledgerOf(p.id).forEach(e => {
        const col = appData.columns.find(c => c.id === e.colId);
        if (e.type === 'deposit') lines.push(`💳 اعتبار ثبت شد: ${fmt(e.amount)} تومان (${e.date})${e.note ? ' — ' + e.note : ''}`);
        else if (e.type === 'deduct') {
          const why = e.note ? (col && !e.note.includes(col.label) ? `${col.label} — ${e.note}` : e.note) : `بابت ${col ? col.label : ''}`;
          lines.push(`💳 کسر از اعتبار: ${fmt(e.amount)} تومان — ${why}`);
        } else lines.push(`💳 برگشت وجه به ساکن: ${fmt(e.amount)} تومان (${e.date})${e.note ? ' — ' + e.note : ''}`);
      });
      const bal = creditBalance(p.id);
      if (bal > 0) lines.push(`💳 اعتبار باقی‌مانده: ${fmt(bal)} تومان`);
    }
    if (lines.length) blocks.push({ name: p.name, lines });
  });
  return blocks;
}
function renderNotes() {
  const box = document.getElementById('notesSection');
  if (!box) return;
  const general = (appData.settings.generalNotes || '').split('\n').map(x => x.trim()).filter(Boolean);
  const blocks = buildNotes();
  if (!general.length && !blocks.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="notes-card"><div class="notes-title">📝 نکات</div>
    ${general.length ? `<ul class="notes-general">${general.map(g => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
    <div class="notes-grid">${blocks.map(b => `<div class="note-block"><b>${esc(b.name)}</b><ul>${b.lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul></div>`).join('')}</div></div>`;
}

function renderOwnerTable() {
  const box = document.getElementById('ownerSection');
  if (!box) return;
  const st = appData.settings;
  const tenants = appData.people.filter(isTenant);
  const cols = appData.columns.filter(c => c.payer === 'owner');
  const btn = document.getElementById('ownerToggleBtn');
  if (btn) btn.textContent = `🏠 جدول مالکین: ${st.showOwnerTable ? 'روشن' : 'خاموش'}`;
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
      if (r <= 0) return `<td><div class="paid-anim">${CHECK_SVG} تسویه</div>${isAdmin && appData.paid[key] ? `<button class="tog-btn undo" onclick="togglePaid('${p.id}','${c.id}')">↺</button>` : ''}</td>`;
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
    </table></div></div>`;
}
window.toggleOwnerTable = function() {
  if (!isAdmin) return;
  appData.settings.showOwnerTable = !appData.settings.showOwnerTable;
  saveData();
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
  if (appData.settings.autoCreditClick && person && col && !isLandlordCharge(person, col) && bal > 0 && rem > 0) {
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
  appData.columns = appData.columns.filter(c => c.id !== pendingDeleteColumnId);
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
const PANEL_TABS = [['people','👥 ساکنین'],['cols','🧾 هزینه‌ها و ستون‌ها'],['credit','💳 اعتبار ساکنین'],['rates','💰 نرخ ویژه'],['cell','✏️ ویرایش خانه‌ها'],['settings','⚙️ تنظیمات']];
window.openAdminPanel = function() {
  if (!isAdmin) return;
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
window.closeAdminPanel = function() { document.getElementById('adminPanel')?.classList.remove('active'); }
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
        <div class="form-group"><label>ساکن:</label><select id="pnPerson" class="form-control">${personOpts()}</select></div>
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
  } else {
    body = `<div class="pn-section"><div class="pn-box"><h4>✏️ ویرایش مبلغ هر خانه‌ی جدول</h4>
      <div class="form-group"><label>ساکن:</label><select id="pnCellPerson" class="form-control" onchange="fillCell()">${personOpts()}</select></div>
      <div class="form-group"><label>ستون:</label><select id="pnCellCol" class="form-control" onchange="fillCell()">${colOpts()}</select></div>
      <div class="form-group"><label>مبلغ جدید (تومان):</label><input type="number" id="pnCellAmount" class="form-control" step="10000"></div>
      <div class="form-group"><label>توضیح زیر مبلغ (اختیاری):</label><input type="text" id="pnCellDetail" class="form-control"></div>
      <button class="btn btn-warning" style="width:100%" onclick="saveCell()">ذخیره تغییر</button>
      <div class="pn-hint" id="pnCellInfo"></div></div></div>`;
  }

  box.innerHTML = `
    <div class="modal-header"><h3>⚙️ پنل مدیریت</h3><button class="close-btn" onclick="closeAdminPanel()">&times;</button></div>
    <div class="modal-body">
      <div class="pn-tabs">${PANEL_TABS.map(([k, l]) => `<button class="${panelTab === k ? 'on' : ''}" onclick="setPanelTab('${k}')">${l}</button>`).join('')}</div>${body}
    </div>`;
  if (panelTab === 'cell') fillCell();
}


// ─── تب ساکنین ───
function peopleTab() {
  const rows = appData.people.map(p => `<div class="pn-row">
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
const LEDGER_LABEL = { deposit: 'اعتبار (واریزی اضافه)', deduct: 'کسر از اعتبار', refund: 'برگشت وجه به ساکن' };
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
    const led = ledgerOf(p.id).slice().reverse().map(e => {
      const col = appData.columns.find(c => c.id === e.colId);
      const sign = e.type === 'deposit';
      return `<tr><td>${esc(e.date)}</td><td>${LEDGER_LABEL[e.type] || ''}${col ? ' — ' + esc(col.label) : ''}${e.note ? `<span class="why">${esc(e.note)}</span>` : ''}</td>
        <td class="${sign ? 'plus' : 'minus'}">${sign ? '+' : '−'}${fmt(e.amount)}</td>
        <td><button class="pn-del" onclick="pnDeleteLedger('${p.id}','${e.id}')">حذف</button></td></tr>`;
    }).join('');
    detail = `
      <div class="pn-balance ${bal > 0 ? '' : 'zero'}"><small>اعتبار ${esc(p.name)} نزد مدیر</small><b>${fmt(bal)}</b> <small style="display:inline">تومان</small></div>
      <div class="pn-box"><h4>➕ ثبت اعتبار (واریزی اضافه)</h4>
        <div class="pn-grid2"><input id="pcAmount" type="number" class="form-control" placeholder="مبلغ (تومان)" step="10000"><input id="pcDate" class="form-control" value="${todayFa()}"></div>
        <input id="pcNote" class="form-control" style="margin:8px 0" placeholder="توضیح (مثلاً: پیش‌پرداخت بابت هزینه‌های ساختمان)">
        <button class="btn btn-success" style="width:100%" onclick="pnAddCredit()">ثبت اعتبار</button></div>
      <div class="pn-box"><h4>➖ کسر از اعتبار برای تسویه‌ی بدهی</h4>
        ${debtCols.length ? `<div class="pn-grid2"><select id="pdCol" class="form-control">${debtCols.map(c => `<option value="${c.id}">${esc(c.label)} (مانده: ${fmt(remainingOf(p.id, c.id))})</option>`).join('')}</select>
          <input id="pdAmount" type="number" class="form-control" placeholder="خالی = حداکثر ممکن" step="10000"></div>
        <input id="pdNote" class="form-control" style="margin:8px 0" placeholder="بابت چی کسر شد؟ (مثلاً: تعمیر فاضلاب، رنگ همکف)">
        <div class="pn-grid2"><button class="btn btn-warning" onclick="pnDeduct()">کسر از این ستون</button>
          <button class="btn btn-primary" onclick="pnDeductAll()">تسویه‌ی خودکار همه‌ی بدهی‌ها</button></div>` : '<div class="pn-empty">این ساکن بدهی باقی‌مانده ندارد.</div>'}
        <div class="pn-hint">مبلغ کسرشده همان لحظه به‌عنوان «کسر از اعتبار» در خانه‌ی جدول با توضیحش ثبت می‌شود و در دفتر اعتبار پایین می‌ماند. با حذف هر ردیف، مبلغ دوباره به اعتبار برمی‌گردد.</div></div>
      <div class="pn-box"><h4>↩️ برگشت وجه به ساکن (پرداخت نقدی از اعتبار)</h4>
        <div class="pn-grid2"><input id="prAmount" type="number" class="form-control" placeholder="مبلغ (تومان)" step="10000"><input id="prNote" class="form-control" placeholder="توضیح (مثلاً: کارت‌به‌کارت شد)"></div>
        <button class="btn btn-secondary" style="width:100%; margin-top:8px" onclick="pnRefund()">ثبت برگشت وجه</button></div>
      <div class="pn-box"><h4>📒 دفتر اعتبار ${esc(p.name)}</h4>${led ? `<table class="pn-ledger">${led}</table>` : '<div class="pn-empty">هنوز تراکنشی ثبت نشده است.</div>'}</div>`;
  }
  return `<div class="pn-section">
    <div class="pn-box"><h4>💳 اعتبار ساکنین نزد مدیر — جمع کل: ${fmt(totalCredit)} تومان</h4>
      ${ov || '<div class="pn-empty">هنوز اعتباری ثبت نشده است.</div>'}
      <div class="pn-hint">اگر ساکنی بیش از بدهی‌اش پرداخته، مبلغ را به‌عنوان اعتبار ثبت کنید و هر وقت هزینه‌ای شد از همان کسر کنید. با روشن کردن «کسر خودکار»، با ساخته شدن هر ماه جدید، شارژ همان ماه خودکار از اعتبارش کم می‌شود.</div></div>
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
  const colId = document.getElementById('pdCol').value;
  const want = pnNum('pdAmount') || Infinity;
  const note = document.getElementById('pdNote').value.trim();
  if (creditBalance(creditPerson) <= 0) { notify('warning', 'اعتباری وجود ندارد', 'ابتدا برای این ساکن اعتبار ثبت کنید.'); return; }
  const take = applyCredit(creditPerson, colId, want, note);
  if (!take) { notify('warning', 'کسری انجام نشد', 'اعتبار یا بدهی این ستون صفر است.'); return; }
  saveData(); render(); renderPanel();
  notify('success', 'از اعتبار کسر شد', `${fmt(take)} تومان کسر شد.\nاعتبار باقی‌مانده: ${fmt(creditBalance(creditPerson))} تومان`);
}
window.pnDeductAll = async function() {
  if (!isAdmin) return;
  const p = appData.people.find(x => x.id === creditPerson); if (!p) return;
  const note = document.getElementById('pdNote').value.trim();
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
window.pnRefund = function() {
  if (!isAdmin) return;
  const amount = pnNum('prAmount');
  if (amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً مبلغ معتبر وارد کنید.'); return; }
  if (amount > creditBalance(creditPerson)) { notify('error', 'بیشتر از اعتبار است', `اعتبار فعلی ${fmt(creditBalance(creditPerson))} تومان است.`); return; }
  addLedger(creditPerson, { type: 'refund', amount, note: document.getElementById('prNote').value.trim() });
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
      <div class="pn-flex"><span>دکمه‌ی سطل 🗑 ← کسر خودکار از اعتبار (اگر ساکن اعتبار دارد)</span>
        <label class="pn-switch"><input type="checkbox" ${st.autoCreditClick ? 'checked' : ''} onchange="pnSetting('autoCreditClick', this.checked)"><span></span></label></div>
      <div class="pn-hint">این جدول فقط وقتی دیده می‌شود که حداقل یک مستاجر و یک ستونِ «بر عهده‌ی مالک» داشته باشید.</div></div>
    <div class="pn-box"><h4>📝 نکات عمومی زیر جدول</h4>
      <textarea class="form-control" rows="4" style="font-family:inherit; font-size:9.5pt;" placeholder="هر خط یک نکته (مثلاً: مهلت پرداخت تا ۱۰ آذر است)" onchange="pnSetting('generalNotes', this.value)">${esc(st.generalNotes)}</textarea>
      <div class="pn-hint">توضیح خانه‌ها، پرداخت‌های جزئی و کسر از اعتبارها خودکار زیر جدول نوشته می‌شوند؛ اینجا فقط نکات عمومی را بنویسید.</div></div>
    <div class="pn-box"><h4>💾 پشتیبان‌گیری</h4>
      <div style="display:flex; gap:8px;"><button class="btn btn-info" style="flex:1" onclick="backupData()">دریافت فایل پشتیبان</button>
        <button class="btn btn-secondary" style="flex:1" onclick="document.getElementById('pnRestore').click()">بازیابی از فایل</button></div>
      <input type="file" id="pnRestore" accept=".json" style="display:none" onchange="restoreData(event)"></div></div>`;
}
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

window.fillCell = function() {
  const pid = document.getElementById('pnCellPerson').value, cid = document.getElementById('pnCellCol').value;
  const key = `${pid}:${cid}`;
  document.getElementById('pnCellAmount').value = appData.amounts[key] || 0;
  document.getElementById('pnCellDetail').value = appData.details[key] || '';
  const ps = partialSum(pid, cid);
  document.getElementById('pnCellInfo').textContent =
    (appData.paid[key] ? 'این خانه «تسویه‌شده» ثبت شده است. ' : '') + (ps ? `مجموع واریزی‌های ثبت‌شده: ${fmt(ps)} تومان.` : '');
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
let unitPid = null;
function unitCardHtml(p) {
  const st = appData.settings;
  const cols = appData.columns;
  const mine = colsFor(p, 'tenant');
  const ownerCols = isTenant(p) ? colsFor(p, 'owner') : [];
  const rem = mine.reduce((sum, c) => sum + remainingOf(p.id, c.id), 0);
  const paid = mine.reduce((sum, c) => sum + Math.max(0, (appData.amounts[`${p.id}:${c.id}`] || 0) - remainingOf(p.id, c.id)), 0);
  const ownerRem = ownerCols.reduce((sum, c) => sum + remainingOf(p.id, c.id), 0);
  const bal = creditBalance(p.id);
  const tiles = `<div class="uc-tiles">
    <div class="uc-tile ${rem > 0 ? 'bad' : 'good'}"><small>جمع مانده بدهی</small><b>${rem > 0 ? fmt(rem) : 'تسویه ✓'}</b></div>
    <div class="uc-tile"><small>پرداخت / تسویه‌شده</small><b>${fmt(paid)}</b></div>
    <div class="uc-tile ${st.showCredit && bal > 0 ? 'good' : ''}"><small>اعتبار</small><b>${st.showCredit ? fmt(Math.max(0, bal)) : '—'}</b></div></div>`;
  const rows = cols.map((col, i) => {
    const key = `${p.id}:${col.id}`;
    const amount = appData.amounts[key] || 0;
    const r = remainingOf(p.id, col.id);
    const ps = partialSum(p.id, col.id), cs = creditSum(p.id, col.id);
    const subs = [];
    if (appData.details[key] && r > 0) subs.push(esc(appData.details[key]));
    if (cs > 0) subs.push(`💳 کسر از اعتبار: ${fmt(cs)}`);
    if (ps - cs > 0) subs.push(`پرداخت شده: ${fmt(ps - cs)}`);
    let val;
    if (isLandlordCharge(p, col)) { val = `<span class="ll-tag">با مالک</span>`; if (amount) subs.unshift(`سهم مالک: ${fmt(amount)}`); }
    else if (NOT_APPLICABLE.includes(key)) val = '<span class="uc-val muted">—</span>';
    else if (amount === 0) val = col.type === 'fixed' ? '<span class="uc-val green">✓ تسویه</span>' : '<span class="uc-val muted">—</span>';
    else if (r <= 0) { val = '<span class="uc-val green">✓ تسویه</span>'; subs.unshift(`مبلغ: ${fmt(amount)}`); }
    else val = `<span class="uc-val red">${fmt(r)}</span>`;
    return `<div class="uc-row" style="animation-delay:${0.12 + i * 0.045}s"><span class="uc-label">${esc(col.label)}${subs.map(x => `<span class="uc-sub">${x}</span>`).join('')}</span>${val}</div>`;
  }).join('');
  const notes = (buildNotes(p.id)[0] || { lines: [] }).lines;
  return `<div class="uc-head">
      <button class="uc-btn" onclick="unitStep(-1)" title="واحد قبلی">›</button>
      <div class="uc-title"><b>${esc(p.name)}</b><small>${isTenant(p) ? 'مستاجر' + (p.landlord ? ' — مالک: ' + esc(p.landlord) : '') : 'مالک / ساکن'}${ownerRem > 0 ? ' · سهم مالک: ' + fmt(ownerRem) : ''}</small></div>
      <button class="uc-btn" onclick="unitStep(1)" title="واحد بعدی">‹</button>
      <button class="uc-btn" onclick="closeUnitCard()" title="بستن">✕</button></div>
    ${tiles}<div class="uc-list">${rows}</div>
    ${notes.length ? `<div class="uc-notes"><b>📝 نکات</b><ul>${notes.map(l => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}
    <div class="uc-foot">${isAdmin ? `<button class="btn btn-success" onclick="unitPay()">💵 ثبت واریزی</button>` : ''}<button class="btn btn-secondary" onclick="closeUnitCard()">بستن</button></div>`;
}
function openUnitCard(pid, y) {
  const p = appData.people.find(x => x.id === pid); if (!p) return;
  unitPid = pid;
  let ov = document.getElementById('unitOverlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'unitOverlay'; ov.className = 'unit-overlay';
    ov.innerHTML = '<div class="unit-card"></div>';
    ov.addEventListener('click', e => { if (e.target === ov) closeUnitCard(); });
    document.body.appendChild(ov);
  }
  const card = ov.firstElementChild;
  card.innerHTML = unitCardHtml(p);
  card.scrollTop = 0;
  if (y != null) card.style.setProperty('--dy', Math.max(-220, Math.min(220, (y - window.innerHeight / 2) * 0.6)) + 'px');
  requestAnimationFrame(() => ov.classList.add('active'));
}
window.closeUnitCard = function() { unitPid = null; document.getElementById('unitOverlay')?.classList.remove('active'); }
window.unitStep = function(d) {
  const i = appData.people.findIndex(p => p.id === unitPid); if (i < 0) return;
  const n = appData.people[(i + d + appData.people.length) % appData.people.length];
  openUnitCard(n.id, null);
}
window.unitPay = function() { const id = unitPid; closeUnitCard(); if (id) openPaymentModal(id); }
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

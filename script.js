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
    
    let rowHtml = `<tr><td>${(index + 1).toLocaleString('fa-IR')}</td>`;
    
    rowHtml += `<td class="name">
      <span>${esc(person.name)}</span>
      <div style="display:flex; gap:2px;">
        ${isAdmin ? `<button class="th-btn" onclick="openPaymentModal('${person.id}')" title="ثبت پرداخت/واریزی">${MONEY_SVG}</button>` : ''}
        ${isAdmin ? `<button class="th-btn edit" onclick="openEditPersonModal('${person.id}')" title="ویرایش نام">✎</button>` : ''}
        ${isAdmin ? `<button class="th-btn del" onclick="askDeletePerson('${person.id}')" title="حذف">×</button>` : ''}
      </div>
    </td>`;
    
    appData.columns.forEach(col => {
      const key = `${person.id}:${col.id}`;
      const amount = appData.amounts[key] || 0;
      const isPaid = appData.paid[key] || false;
      
      let cellPartialSum = 0;
      if (appData.partialPayments && appData.partialPayments[person.id] && appData.partialPayments[person.id][col.id]) {
        cellPartialSum = appData.partialPayments[person.id][col.id].reduce((sum, p) => sum + p.amount, 0);
      }

      const cellRemaining = amount - cellPartialSum;
      const detailText = (appData.details && appData.details[key]) ? `<span class="sub">${esc(appData.details[key])}</span>` : '';
      const partialText = cellPartialSum > 0 ? `<span class="sub" style="color:var(--success);">(پرداخت شده: ${fmt(cellPartialSum)})</span>` : '';
      
      if (amount === 0) {
        if (col.type === 'fixed') {
          rowHtml += NOT_APPLICABLE.includes(key)
            ? `<td><span style="color:#9ca3af; font-weight:bold;">-</span></td>`
            : `<td><span class="prev-paid">تسویه</span></td>`;
        } else {
          rowHtml += `<td><span style="color:#9ca3af;">—</span></td>`;
        }
      } else if (isPaid || cellRemaining <= 0) {
        rowHtml += `<td><div class="paid-anim">${CHECK_SVG} تسویه</div>${isAdmin && isPaid ? `<button class="tog-btn undo" onclick="togglePaid('${person.id}','${col.id}')">↺</button>` : ''}</td>`;
        sPaidTotal += amount; // جمع مبلغ کل تسویه شده
      } else {
        rowRemaining += cellRemaining;
        colSums[col.id] += cellRemaining;
        sPaidTotal += cellPartialSum; // ⬅️ اضافه شدن مبالغ پرداخت جزئی به جمع کل پرداختی
        rowHtml += `<td><span class="amt">${fmt(cellRemaining)}</span>${detailText}${partialText}${isAdmin ? `<button class="tog-btn" onclick="togglePaid('${person.id}','${col.id}')">${TRASH_SVG}</button>` : ''}</td>`;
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
}

// ═══════════ توابع ثبت پرداخت (واریزی) ═══════════
window.openPaymentModal = function(id) {
  if (!isAdmin) return;
  const name = appData.people.find(p => p.id === id)?.name || '';
  document.getElementById('paymentPersonName').innerText = `شخص: ${name}`;
  document.getElementById('paymentAmountInput').value = '';
  
  const today = new Date().toLocaleDateString('fa-IR');
  document.getElementById('paymentDateInput').value = today;

  const select = document.getElementById('paymentColumnSelect');
  select.innerHTML = '';
  
  appData.columns.forEach(col => {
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
  document.getElementById('paymentModal').classList.add('active');
  setTimeout(() => document.getElementById('paymentAmountInput').focus(), 300);
}

function renderPaymentHistory(personId) {
  const list = document.getElementById('paymentHistoryList');
  list.innerHTML = '';
  
  let hasHistory = false;
  if (appData.partialPayments && appData.partialPayments[personId]) {
    for (const colId in appData.partialPayments[personId]) {
      appData.partialPayments[personId][colId].forEach((p, index) => {
        hasHistory = true;
        const col = appData.columns.find(c => c.id === colId);
        const colName = col ? col.label : 'نامشخص';
        
        const li = document.createElement('li');
        li.innerHTML = `
          <span style="font-size:9pt;">${esc(p.date)} - <b style="color:var(--success);">${fmt(p.amount)} تومان</b> (بابت: ${esc(colName)})</span>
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
  appData.partialPayments[personId][colId].splice(index, 1);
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
  const firstCol = document.getElementById('paymentColumnSelect').value;
  const amount = parseInt(document.getElementById('paymentAmountInput').value);
  const date = document.getElementById('paymentDateInput').value.trim();

  if (!amount || amount <= 0) { notify('warning', 'مبلغ نامعتبر', 'لطفاً یک مبلغ معتبر وارد کنید.'); return; }
  if (!date) { notify('warning', 'تاریخ وارد نشده', 'لطفاً تاریخ پرداخت را وارد کنید.'); return; }

  const cells = appData.columns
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
  openPaymentModal(personId);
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

window.togglePaid = function(id, colId) {
  if (!isAdmin) return;
  const key = `${id}:${colId}`;
  
  if (appData.paid[key]) {
    delete appData.paid[key];
  } else {
    appData.paid[key] = true;
  }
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
  
  saveData(); closeDeleteColumnModal();
}


// ═══════════ پنل مدیریت ═══════════
let panelTab = 'rates';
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
      <div class="pn-tabs">
        <button class="${panelTab === 'rates' ? 'on' : ''}" onclick="setPanelTab('rates')">💰 نرخ ویژه ساکنین</button>
        <button class="${panelTab === 'cell' ? 'on' : ''}" onclick="setPanelTab('cell')">✏️ ویرایش خانه‌ها</button>
      </div>${body}
    </div>`;
  if (panelTab === 'cell') fillCell();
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
  const table = document.querySelector('.table-wrapper table');
  if (!table) return;
  table.style.zoom = '';
  const w = table.offsetWidth, h = table.offsetHeight; // خواندن اندازه، چیدمان را به‌روز می‌کند
  const z = Math.min(1, 1040 / w, 590 / h);            // عرض/ارتفاع قابل چاپ A4 افقی (px)
  table.style.zoom = z.toFixed(3);
}
function exitPrintFit() {
  document.body.classList.remove('print-fit');
  const table = document.querySelector('.table-wrapper table');
  if (table) table.style.zoom = '';
}
window.addEventListener('beforeprint', enterPrintFit);
window.addEventListener('afterprint', exitPrintFit);

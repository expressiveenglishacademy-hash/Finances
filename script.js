
const ANNUAL_CLOSE_CATEGORY = "retiro del propietario - cierre anual";
const ANNUAL_RESERVE = 300;
function isAnnualClose(item) {
  return item.category === ANNUAL_CLOSE_CATEGORY && String(item.id).startsWith("eea-close-");
}
function annualClosures(data) {
  const result = [];
  for (const item of data.expenses || []) {
    if (!isAnnualClose(item)) continue;
    try {
      const summary = JSON.parse(item.notes);
      if (summary.version === 1 && Number.isInteger(summary.year) && Number.isFinite(summary.closingCash) &&
          !result.some(x => x.year === summary.year)) result.push(summary);
    } catch (_) {}
  }
  return result.sort((a,b) => a.year - b.year);
}
function annualClosePlan(data, year, today, balances) {
  const end = year + "-12-25";
  const history = annualClosures(data);
  if (history.some(x => x.year === year)) throw Error("Este año ya fue cerrado.");
  if (history.some(x => x.year > year)) throw Error("Ya existe un cierre posterior.");
  if (today < end) throw Error("El cierre estará disponible a partir del 25 de diciembre.");
  const previous = history.at(-1);
  const start = previous ? previous.year + "-12-26" : year + "-01-01";
  const rows = [...data.incomes, ...data.expenses, ...data.teacherPayments, ...data.investments];
  if (rows.some(x => !/^\d{4}-\d{2}-\d{2}$/.test(x.date) || x.date > end))
    throw Error("Hay movimientos posteriores al corte o sin fecha válida. Revisa los registros antes de cerrar.");
  const cents = n => Math.round(Number(n) * 100);
  const cash = balances.filter(x => x.name === "Efectivo USD");
  if (cash.length !== 1 || balances.some(x => !Number.isFinite(Number(x.current)) || cents(x.current) < 0))
    throw Error("Revisa las cuentas: debe existir Efectivo USD y no haber saldos negativos.");
  if (new Set(balances.map(x => x.name)).size !== balances.length)
    throw Error("Hay cuentas duplicadas. Revísalas primero.");
  if (cents(cash[0].current) < ANNUAL_RESERVE * 100)
    throw Error("La cuenta Efectivo USD necesita al menos $300. Concilia las cuentas antes del cierre.");
  const period = computePeriodBreakdown(data, start, end);
  const closingCash = balances.reduce((sum,x) => sum + cents(x.current), 0) / 100;
  const summary = {
    version: 1, year, start, end, closingCash, reserve: ANNUAL_RESERVE,
    withdrawal: (cents(closingCash) - ANNUAL_RESERVE * 100) / 100,
    income: period.income, operational: period.operational, teachers: period.teachers,
    investments: period.investments, net: period.balance,
    activeStudents: data.students.filter(x => normalizeStudentStatus(x.status) === "Activo").length,
    accounts: balances.map(x => ({name:x.name, balance:cents(x.current)/100}))
  };
  const sorted = [...balances].sort((a,b) => a.name.localeCompare(b.name));
  const withdrawals = sorted.map((x,i) => ({
    id: "eea-close-" + year + "-" + i,
    date: end, createdAt: new Date().toISOString(),
    description: "Retiro del propietario - cierre " + year,
    category: ANNUAL_CLOSE_CATEGORY,
    amount: (cents(x.current) - (x.name === "Efectivo USD" ? ANNUAL_RESERVE * 100 : 0))/100,
    account: x.name, notes: JSON.stringify(summary)
  })).filter(x => x.amount > 0);
  if (!withdrawals.length) withdrawals.push({
    id:"eea-close-" + year + "-0", date:end, createdAt:new Date().toISOString(),
    description:"Cierre anual sin retiro " + year, category:ANNUAL_CLOSE_CATEGORY,
    amount:0, account:"Efectivo USD", notes:JSON.stringify(summary)
  });
  return {summary, withdrawals};
}
function annualToday() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {timeZone:"America/Managua", year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(p=>[p.type,p.value]));
  return parts.year+"-"+parts.month+"-"+parts.day;
}
function annualPreview(data, year, today) {
  return annualClosePlan(data, year, today, getAccountBalances(data));
}
function renderAnnualClose(data) {
  const panel = document.querySelector("#annualClosePanel");
  if (!panel) return;
  const today = annualToday();
  const year = Number(today.slice(0,4));
  const history = annualClosures(data);
  const periodStart = history.at(-1) ? history.at(-1).year+"-12-26" : year+"-01-01";
  const period = computePeriodBreakdown(data, periodStart, today);
  const cash = getAccountBalances(data).reduce((sum,x)=>sum+Math.round(x.current*100),0)/100;
  panel.querySelector("#annualPreview").textContent = "Período activo desde " + periodStart + " · Ingresos: " + formatCurrency(period.income) + " · Resultado: " + formatCurrency(period.balance) + " · Caja actual: " + formatCurrency(cash);
  const tbody = panel.querySelector("#annualHistory");
  tbody.innerHTML = history.length ? history.map((x,i) => {
    const prev = history[i-1];
    const growth = prev && prev.income > 0 ? ((x.income-prev.income)/prev.income*100).toFixed(1)+"%" : "—";
    return "<tr>"+[x.year, x.end, formatCurrency(x.income), formatCurrency(x.operational+x.teachers+x.investments), formatCurrency(x.net), formatCurrency(x.closingCash), formatCurrency(x.withdrawal), formatCurrency(x.reserve), x.activeStudents, growth].map(v=>"<td>"+escapeHtml(String(v))+"</td>").join("")+"</tr>";
  }).join("") : '<tr><td colspan="10">Todavía no hay cierres anuales registrados.</td></tr>';
  const button = panel.querySelector("#annualCloseBtn");
  const status = panel.querySelector("#annualCloseStatus");
  const download = panel.querySelector("#annualDownload");
  download.disabled = !history.length;
  download.onclick = () => {
    const link = document.createElement("a");
    const url = URL.createObjectURL(new Blob([JSON.stringify(history,null,2)],{type:"application/json"}));
    link.href=url; link.download="EEA-cierres-anuales.json"; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  button.disabled = true;
  if (window.eeaVista || window.eeaRemoteFailed) { status.textContent="El cierre requiere conexión autenticada con la nube."; return; }
  try {
    const plan = annualPreview(data,year,today);
    status.textContent="Caja antes del cierre: "+formatCurrency(plan.summary.closingCash)+" · Retiro: "+formatCurrency(plan.summary.withdrawal)+" · Fondo: $300.00";
    button.disabled = false;
  } catch(e) { status.textContent=e.message; return; }
  button.onclick = async () => {
    button.disabled=true;
    try {
      if (remoteSyncTimer) throw Error("Hay cambios pendientes de sincronizar. Recarga la página antes del cierre.");
      await remoteSyncPromise;
      const fresh = await fetchAllDataFromSupabase();
      const plan = annualPreview(fresh,year,annualToday());
      const message = "Cierre "+year+": caja "+formatCurrency(plan.summary.closingCash)+", retiro "+formatCurrency(plan.summary.withdrawal)+", fondo $300. Confirma que retiraste físicamente ese dinero y que todas las cuentas están conciliadas. Se conservan estudiantes e historial.";
      if (!window.confirm(message) || window.prompt("Escribe CERRAR "+year+" para confirmar.") !== "CERRAR "+year) { button.disabled=false; return; }
      const {error} = await supabaseClient.from("expenses").insert(plan.withdrawals.map(mapExpenseAppToRow));
      if (error) throw error;
      const updated = await fetchAllDataFromSupabase();
      saveData(updated,{skipRemote:true});
      window.location.reload();
    } catch(e) { status.textContent="No se pudo verificar el cierre: "+(e.message || "Error de nube")+". Recarga antes de reintentar."; }
  };
}

const STORAGE_KEY = "eea_finances_app_v4";
const SESSION_KEY = "eea_finances_session";
const DELETE_CODE = "8681";

const SUPABASE_URL = "https://iwxbxiwqpyyissjzyzcu.supabase.co";
const SUPABASE_KEY = "sb_publishable_7sW_vVH2fBS_UPhlsNCANQ_bNhwMfCM";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const PAGE_HREF = {
  dashboard: "index.html",
  estudiantes: "estudiantes.html",
  matricula: "matricula.html",
  ingresos: "ingresos.html",
  historial: "historial-pagos.html",
  gastos: "gastos.html",
  cuentas: "cuentas.html",
  maestros: "maestros.html",
  inversiones: "inversiones.html",
  reportes: "reportes.html",
  porRetirar: "por-retirar.html",
  recordatorios: "recordatorios.html",
  calidad: "calidad.html",
  ajustes: "ajustes.html"
};

function createExemptionsApi() {
  let rows = [];
  let request = null;
  const api = {
    ready: false,
    async load() {
      if (window.eeaVista) {
        rows = [];
        api.ready = true;
        window.eeaExemptionRows = rows;
        window.eeaExemptionsReady = true;
        return rows;
      }

      if (!request) {
        request = (async () => {
          const result = await supabaseClient
            .from("payment_exemptions")
            .select("student_id,period,amount,status")
            .eq("status", "active");

          if (result.error) throw result.error;
          rows = result.data || [];
          api.ready = true;
          window.eeaExemptionRows = rows;
          window.eeaExemptionsReady = true;
          return rows;
        })().catch((error) => {
          request = null;
          api.ready = false;
          window.eeaExemptionsReady = false;
          window.eeaExemptionRows = [];
          throw error;
        });
      }

      return request;
    },
    cents(studentId, period) {
      return rows
        .filter((row) =>
          String(row.status || "active") === "active" &&
          String(row.student_id) === String(studentId) &&
          row.period === period
        )
        .reduce((sum, row) => sum + Math.max(0, Math.round(Number(row.amount || 0) * 100)), 0);
    }
  };

  return api;
}

window.eeaExemptions = window.eeaExemptions || createExemptionsApi();

async function getAuthenticatedSession() {
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) throw error;
  return data.session;
}

async function waitForSession() {
  try {
    const session = await getAuthenticatedSession();
    if (session) return session;
  } catch (error) {
    console.error(error);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (session) => {
      if (settled) return;
      settled = true;
      resolve(session || null);
    };

    const { data: { subscription } } = supabaseClient.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || session) {
        subscription.unsubscribe();
        finish(session);
      }
    });

    window.setTimeout(() => {
      try { subscription.unsubscribe(); } catch (error) { /* already closed */ }
      finish(null);
    }, 1800);
  });
}

function showBootBanner(text, isError) {
  let banner = document.getElementById("bootBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "bootBanner";
    banner.className = "boot-banner";
    document.body.prepend(banner);
  }
  banner.textContent = text;
  banner.hidden = false;
  banner.classList.toggle("is-error", Boolean(isError));
}

function hideBootBanner() {
  const banner = document.getElementById("bootBanner");
  if (banner) banner.hidden = true;
}

function isolateVistaFromSupabase() {
  const result = { data: [], error: null };
  const builder = new Proxy(function () {}, {
    get(_target, prop) {
      if (prop === "then") {
        return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      }
      return () => builder;
    },
    apply() {
      return builder;
    }
  });
  supabaseClient.from = () => builder;
}

function readVistaData() {
  const key = "eea_vista_demo";
  const saved = localStorage.getItem(key);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed && Array.isArray(parsed.students)) {
        parsed.students = normalizeStudents(parsed.students);
      }
      return parsed;
    } catch (error) { /* use the sample */ }
  }
  const data = typeof buildVistaData === "function" ? buildVistaData() : createEmptyData();
  data.students = normalizeStudents(data.students);
  localStorage.setItem(key, JSON.stringify(data));
  return data;
}

function ensureSidebarCaja() {
  if (document.getElementById("sidebarCaja") || document.body.dataset.page === "login") return;
  const footer = document.querySelector(".sidebar-footer");
  if (!footer) return;
  const label = document.createElement("span");
  label.className = "eyebrow";
  label.textContent = "Caja disponible";
  const strong = document.createElement("strong");
  strong.id = "sidebarCaja";
  strong.textContent = "…";
  footer.prepend(strong);
  footer.prepend(label);
}

function setupChrome() {
  ensureSidebarCaja();
  document.querySelectorAll(".brand-block span").forEach((node) => {
    node.textContent = "Embrace the Extraordinary";
  });

  const expected = PAGE_HREF[document.body.dataset.page || ""];
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", Boolean(expected) && link.getAttribute("href") === expected);
  });

  const sidebar = document.querySelector(".sidebar");
  const topbar = document.querySelector(".topbar-actions");
  if (!sidebar || !topbar || document.querySelector("[data-nav-toggle]")) return;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "btn btn-secondary nav-toggle";
  toggle.dataset.navToggle = "true";
  toggle.setAttribute("aria-label", "Abrir menú");
  toggle.textContent = "Menú";
  topbar.prepend(toggle);

  const backdrop = document.createElement("button");
  backdrop.type = "button";
  backdrop.className = "nav-backdrop";
  backdrop.setAttribute("aria-label", "Cerrar menú");
  document.body.appendChild(backdrop);

  const close = () => {
    sidebar.classList.remove("is-open");
    document.body.classList.remove("nav-open");
  };

  toggle.addEventListener("click", () => {
    const open = sidebar.classList.toggle("is-open");
    document.body.classList.toggle("nav-open", open);
  });
  backdrop.addEventListener("click", close);
  sidebar.querySelectorAll("a").forEach((link) => link.addEventListener("click", close));
}

function paintPage(page, data) {
  window.__EEA_DATA__ = data;
  updateSidebarCaja(data);

  const handlers = {
    dashboard: () => renderDashboard(data),
    estudiantes: () => renderStudentsPage(data),
    matricula: () => renderEnrollmentPage(data),
    ingresos: () => renderIncomesPage(data),
    historial: () => renderPaymentHistoryPage(data),
    gastos: () => renderExpensesPage(data),
    cuentas: () => renderAccountsPage(data),
    maestros: () => renderTeachersPage(data),
    inversiones: () => renderInvestmentsPage(data),
    reportes: () => renderReportsPage(data),
    porRetirar: () => typeof renderWithdrawalsPage === "function" && renderWithdrawalsPage(data),
    recordatorios: () => typeof renderRemindersPage === "function" && renderRemindersPage(data),
    calidad: () => typeof renderQualityPage === "function" && renderQualityPage(data),
    ajustes: () => typeof renderSettingsPage === "function" && renderSettingsPage(data)
  };

  if (handlers[page]) handlers[page]();

  if (page === "estudiantes" && typeof renderRemindersPage === "function") {
    renderRemindersPage(data);
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const page = document.body.dataset.page || "";
  window.eeaVista = new URLSearchParams(window.location.search).get("vista") === "1";

  if (!window.eeaVista) seedStorage();

  bindLogout();
  bindResetButtons();
  setupChrome();

  if (page === "login") {
    if (window.eeaVista) return;
    try {
      const session = await waitForSession();
      if (session) {
        window.location.href = "index.html";
        return;
      }
    } catch (error) {
      console.error(error);
    }
    initLogin();
    return;
  }

  if (window.eeaVista) {
    isolateVistaFromSupabase();
    document.body.classList.add("is-vista");
    showBootBanner("Vista de ejemplo. No está conectada a tus datos ni escribe en Supabase.");
    paintPage(page, readVistaData());
    return;
  }

  showBootBanner("Cargando tus datos…");

  try {
    const session = await waitForSession();
    if (!session) {
      localStorage.removeItem(SESSION_KEY);
      window.location.href = "login.html";
      return;
    }

    try {
      await window.eeaExemptions.load();
    } catch (error) {
      console.warn("Exoneraciones no disponibles:", error);
      window.eeaExemptionsUnavailable = true;
    }

    const data = await getData();
    paintPage(page, data);

    if (window.eeaRemoteFailed && !hasBusinessData(data)) {
      showBootBanner("No se pudo leer Supabase y este navegador no tiene una copia. Recarga la página.", true);
      return;
    }

    hideBootBanner();
  } catch (error) {
    console.error(error);
    showBootBanner("No se pudieron mostrar los datos. Recarga la página.", true);
  }
});

const DEFAULT_ACCOUNTS = [
  {
    id: "account_cash_usd",
    name: "Efectivo USD",
    type: "Efectivo",
    initialBalance: 0,
    notes: "Caja en d\u00F3lares"
  },
  {
    id: "account_cash_nio",
    name: "Efectivo C$",
    type: "Efectivo",
    initialBalance: 0,
    notes: "Caja en c\u00F3rdobas"
  },
  {
    id: "account_bank_usd",
    name: "Banco USD",
    type: "Banco",
    initialBalance: 0,
    notes: "Cuenta bancaria en d\u00F3lares"
  },
  {
    id: "account_bank_nio",
    name: "Banco C$",
    type: "Banco",
    initialBalance: 0,
    notes: "Cuenta bancaria en c\u00F3rdobas"
  }
];

function createEmptyData() {
  return {
    incomeCategories: ["Mensualidad"],
    expenseCategories: [
      "publicidad",
      "material did\u00E1ctico",
      "marcadores",
      "impresiones",
      "transporte",
      "otros"
    ],
    investmentCategories: [
      "publicidad",
      "material did\u00E1ctico",
      "equipo",
      "mejoras",
      "otros"
    ],
    accounts: DEFAULT_ACCOUNTS.map((account) => ({ ...account })),
    students: [],
    teachers: [],
    incomes: [],
    expenses: [],
    teacherPayments: [],
    investments: []
  };
}

function seedStorage() {
  const current = localStorage.getItem(STORAGE_KEY);
  const v2 = localStorage.getItem("eea_finances_demo_v2");
  const v1 = localStorage.getItem("eea_finances_demo_v1");

  if (!current) {
    if (v2) {
      localStorage.setItem(STORAGE_KEY, v2);
    } else if (v1) {
      localStorage.setItem(STORAGE_KEY, v1);
    } else {
      saveData(createEmptyData());
    }
  }

  const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") || createEmptyData();
  const base = createEmptyData();

  const merged = {
    incomeCategories: Array.isArray(parsed.incomeCategories) ? parsed.incomeCategories : base.incomeCategories,
    expenseCategories: Array.isArray(parsed.expenseCategories) ? parsed.expenseCategories : base.expenseCategories,
    investmentCategories: Array.isArray(parsed.investmentCategories) ? parsed.investmentCategories : base.investmentCategories,
    accounts: Array.isArray(parsed.accounts) && parsed.accounts.length ? parsed.accounts : base.accounts,
    students: normalizeStudents(Array.isArray(parsed.students) ? parsed.students : []),
    teachers: normalizeTeachers(Array.isArray(parsed.teachers) ? parsed.teachers : []),
    incomes: normalizeLegacyTimestamps(
      Array.isArray(parsed.incomes) ? parsed.incomes : [],
      "income"
    ).map((item) => ({
      ...item,
      currency: item.currency || "USD",
      exchangeRate: Number(item.exchangeRate || 1),
      originalAmount: item.originalAmount ?? item.amount,
      receiptLevel: item.receiptLevel || item.level || ""
    })),
    expenses: normalizeLegacyTimestamps(
      Array.isArray(parsed.expenses) ? parsed.expenses : [],
      "expense"
    ),
    teacherPayments: normalizeLegacyTimestamps(
      Array.isArray(parsed.teacherPayments) ? parsed.teacherPayments : [],
      "teacher"
    ).map((item) => ({
      ...item,
      subcategory: item.subcategory || "Horas laborales regulares",
      currency: item.currency || "USD",
      exchangeRate: Number(item.exchangeRate || 1),
      originalAmount: item.originalAmount ?? item.amount,
      description: item.description || buildTeacherPaymentDescription(
        item.teacher,
        item.subcategory || "Horas laborales regulares"
      )
    })),
    investments: normalizeLegacyTimestamps(
      Array.isArray(parsed.investments) ? parsed.investments : [],
      "investment"
    )
  };

  saveData(merged);
}

function normalizeStudentStatus(status) {
  if (typeof canonicalStudentStatus === "function") return canonicalStudentStatus(status);
  const value = String(status || "Activo").trim().toLowerCase();
  if (value === "inactivo" || value === "dropped off") return "Dropped Off";
  return value ? String(status || "").trim() : "Activo";
}

function normalizeStudents(list) {
  return (Array.isArray(list) ? list : []).map((item) => {
    const droppedOffDate = String(item.droppedOffDate || item.dropped_off_date || "").trim();
    let status = normalizeStudentStatus(item.status);
    if (droppedOffDate && status === "Activo") status = "Dropped Off";
    return {
      ...item,
      status,
      droppedOffDate
    };
  });
}

function normalizeTeachers(list) {
  return list.map((item) => ({
    id: item.id || cryptoRandom(),
    name: item.name || "",
    contact: item.contact || "",
    status: canonicalTeacherStatus(item.status),
    notes: item.notes || "",
    createdAt: item.createdAt || new Date().toISOString()
  }));
}

function normalizeLegacyTimestamps(list, type) {
  const groupedByDate = {};

  list.forEach((item) => {
    const dateKey = item.date || todayValue();
    if (!Object.prototype.hasOwnProperty.call(groupedByDate, dateKey)) {
      groupedByDate[dateKey] = [];
    }
    groupedByDate[dateKey].push(item);
  });

  Object.keys(groupedByDate).forEach((dateKey) => {
    groupedByDate[dateKey].forEach((item, index) => {
      if (!item.createdAt) {
        item.createdAt = buildLegacyTimestamp(dateKey, type, index);
      }
    });
  });

  return list;
}

function buildLegacyTimestamp(dateString, type, index) {
  const baseHours = {
    income: 9,
    expense: 11,
    teacher: 14,
    investment: 16
  };

  const baseMinutes = {
    income: 10,
    expense: 20,
    teacher: 30,
    investment: 40
  };

  const hour = Math.min((baseHours[type] || 10) + Math.floor(index / 3), 20);
  const minute = ((baseMinutes[type] || 0) + index * 7) % 60;
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");

  return `${dateString}T${hh}:${mm}:00`;
}

let remoteSyncReady = false;
let remoteSyncTimer = null;
let remoteSyncPromise = Promise.resolve();

async function resolveRemoteData(localData) {
  const remoteData = await fetchAllDataFromSupabase();
  const localHasBusinessData = hasBusinessData(localData);
  const remoteHasBusinessData = hasBusinessData(remoteData);
  let workingData = remoteHasBusinessData ? remoteData : localData;

  if (localHasBusinessData) {
    const mergedData = mergeDataSets(remoteData, localData);
    try {
      await syncFullDataToSupabase(mergedData);
      const fresh = await fetchAllDataFromSupabase();
      workingData = keepDroppedStudents(fresh, mergedData);
    } catch (error) {
      console.error("Supabase sync kept the merged copy on this browser:", error);
      workingData = mergedData;
    }
  } else if (remoteHasBusinessData) {
    workingData = remoteData;
  } else {
    await syncFullDataToSupabase(localData);
    workingData = await fetchAllDataFromSupabase();
  }

  return workingData;
}

async function getData() {
  if (window.eeaVista) return readVistaData();

  const localData = JSON.parse(localStorage.getItem(STORAGE_KEY)) || createEmptyData();

  try {
    const workingData = await resolveRemoteData(localData);
    remoteSyncReady = true;
    window.eeaRemoteFailed = false;
    saveData(workingData, { skipRemote: true });
    return workingData;
  } catch (error) {
    console.error("Supabase sync failed, retrying once:", error);
    try {
      await supabaseClient.auth.refreshSession();
      const workingData = await resolveRemoteData(localData);
      remoteSyncReady = true;
      window.eeaRemoteFailed = false;
      saveData(workingData, { skipRemote: true });
      return workingData;
    } catch (retryError) {
      console.error("Supabase retry failed, using local fallback:", retryError);
      remoteSyncReady = true;
      window.eeaRemoteFailed = true;
      return localData;
    }
  }
}

function saveData(data, options = {}) {
  if (window.eeaVista) {
    localStorage.setItem("eea_vista_demo", JSON.stringify(data));
    return;
  }

  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));

  if (!options.skipRemote && remoteSyncReady) {
    queueRemoteSync(data);
  }
}

function queueRemoteSync(data) {
  if (remoteSyncTimer) {
    window.clearTimeout(remoteSyncTimer);
  }

  const snapshot = JSON.parse(JSON.stringify(data));

  remoteSyncTimer = window.setTimeout(() => {
    remoteSyncPromise = remoteSyncPromise
      .then(() => syncFullDataToSupabase(snapshot))
      .catch((error) => {
        console.error("Background Supabase sync failed:", error);
      });
  }, 250);
}

function hasBusinessData(data) {
  return Boolean(
    (data.students && data.students.length) ||
    (data.teachers && data.teachers.length) ||
    (data.incomes && data.incomes.length) ||
    (data.expenses && data.expenses.length) ||
    (data.teacherPayments && data.teacherPayments.length) ||
    (data.investments && data.investments.length)
  );
}

function mergeDataSets(remoteData, localData) {
  const merged = {
    ...remoteData,
    incomeCategories: mergeUniqueStrings(remoteData.incomeCategories, localData.incomeCategories),
    expenseCategories: mergeUniqueStrings(remoteData.expenseCategories, localData.expenseCategories),
    investmentCategories: mergeUniqueStrings(remoteData.investmentCategories, localData.investmentCategories),
    accounts: mergeRecordsByKey(
      remoteData.accounts,
      localData.accounts,
      (item) => (item.name || "").trim().toLowerCase() || item.id
    ),
    students: mergeStudentRecords(remoteData.students, localData.students),
    teachers: mergeTeacherRecords(remoteData.teachers, localData.teachers),
    incomes: mergeRecordsByKey(remoteData.incomes, localData.incomes, (item) => item.id),
    expenses: mergeRecordsByKey(remoteData.expenses, localData.expenses, (item) => item.id),
    teacherPayments: mergeRecordsByKey(remoteData.teacherPayments, localData.teacherPayments, (item) => item.id),
    investments: mergeRecordsByKey(remoteData.investments, localData.investments, (item) => item.id)
  };

  return merged;
}

function keepDroppedStudents(fetched, authority) {
  if (!fetched || typeof keepDroppedStudentRows !== "function") return fetched;
  return {
    ...fetched,
    students: keepDroppedStudentRows(fetched.students, authority && authority.students)
  };
}

function mergeUniqueStrings(first = [], second = []) {
  const values = [...(Array.isArray(first) ? first : []), ...(Array.isArray(second) ? second : [])]
    .map((item) => String(item || "").trim())
    .filter(Boolean);

  return Array.from(new Set(values));
}

function mergeRecordsByKey(first = [], second = [], keyBuilder) {
  const map = new Map();

  [...(Array.isArray(first) ? first : []), ...(Array.isArray(second) ? second : [])].forEach((item) => {
    const key = keyBuilder(item);
    if (!key) return;
    map.set(String(key), item);
  });

  return Array.from(map.values());
}

async function fetchAllRows(table, ascending = false) {
  const collected = [];
  const pageSize = 500;
  for (let start=0;;start+=pageSize) {
    const response = await supabaseClient.from(table).select("*").order("created_at",{ascending}).order("id",{ascending:true}).range(start,start+pageSize-1);
    if (response.error) return response;
    const rows = response.data || [];
    collected.push(...rows);
    if (rows.length < pageSize) return {data:collected,error:null};
  }
}
async function fetchAllDataFromSupabase() {
  const [
    studentsResponse,
    teachersResponse,
    incomesResponse,
    expensesResponse,
    teacherPaymentsResponse,
    investmentsResponse,
    accountsResponse,
    settingsResponse
  ] = await Promise.all([
    fetchAllRows("students", false),
    fetchAllRows("teachers", false),
    fetchAllRows("incomes", false),
    fetchAllRows("expenses", false),
    fetchAllRows("teacher_payments", false),
    fetchAllRows("investments", false),
    fetchAllRows("accounts", true),
    supabaseClient.from("app_settings").select("*").order("id", { ascending: true }).limit(1)
  ]);

  const responses = [
    studentsResponse,
    teachersResponse,
    incomesResponse,
    expensesResponse,
    teacherPaymentsResponse,
    investmentsResponse,
    accountsResponse,
    settingsResponse
  ];

  const failed = responses.find((response) => response.error);
  if (failed) throw failed.error;

  const settingsRow = settingsResponse.data && settingsResponse.data.length ? settingsResponse.data[0] : null;
  const defaults = createEmptyData();

  return {
    incomeCategories: Array.isArray(settingsRow?.income_categories) ? settingsRow.income_categories : defaults.incomeCategories,
    expenseCategories: Array.isArray(settingsRow?.expense_categories) ? settingsRow.expense_categories : defaults.expenseCategories,
    investmentCategories: Array.isArray(settingsRow?.investment_categories) ? settingsRow.investment_categories : defaults.investmentCategories,
    accounts: (accountsResponse.data || []).map(mapAccountRowToApp),
    students: (studentsResponse.data || []).map(mapStudentRowToApp),
    teachers: normalizeTeachers((teachersResponse.data || []).map(mapTeacherRowToApp)),
    incomes: normalizeLegacyTimestamps((incomesResponse.data || []).map(mapIncomeRowToApp), "income"),
    expenses: normalizeLegacyTimestamps((expensesResponse.data || []).map(mapExpenseRowToApp), "expense"),
    teacherPayments: normalizeLegacyTimestamps((teacherPaymentsResponse.data || []).map(mapTeacherPaymentRowToApp), "teacher"),
    investments: normalizeLegacyTimestamps((investmentsResponse.data || []).map(mapInvestmentRowToApp), "investment")
  };
}

async function syncFullDataToSupabase(data) {
  await upsertStudentRows((data.students || []).map(mapStudentAppToRow));
  await upsertRows("teachers", normalizeTeachers(data.teachers || []).map(mapTeacherAppToRow));
  await upsertRows("accounts", (data.accounts || []).map(mapAccountAppToRow));
  await upsertRows("incomes", (data.incomes || []).map(mapIncomeAppToRow));
  await upsertRows("expenses", (data.expenses || []).map(mapExpenseAppToRow));
  await upsertRows("teacher_payments", (data.teacherPayments || []).map(mapTeacherPaymentAppToRow));
  await upsertRows("investments", (data.investments || []).map(mapInvestmentAppToRow));

  await deleteMissingRows("students", data.students || []);
  await deleteMissingRows("teachers", data.teachers || []);
  await deleteMissingRows("accounts", data.accounts || []);
  await deleteMissingRows("incomes", data.incomes || []);
  await deleteMissingRows("expenses", data.expenses || []);
  await deleteMissingRows("teacher_payments", data.teacherPayments || []);
  await deleteMissingRows("investments", data.investments || []);

  await saveSettingsToSupabase(data);
}

let studentDropDateColumn = true;

function missingDropDateColumn(error) {
  const message = String(error && (error.message || error.details || error) || "");
  return /dropped_off_date/i.test(message) && /column|schema cache/i.test(message);
}

function studentRowsForSync(rows) {
  if (studentDropDateColumn) return rows;
  return rows.map((row) => {
    const copy = { ...row };
    delete copy.dropped_off_date;
    return copy;
  });
}

async function upsertStudentRows(rows) {
  if (!rows.length) return;

  const payload = studentRowsForSync(rows);
  const { error } = await supabaseClient
    .from("students")
    .upsert(payload, { onConflict: "id" });

  if (error && studentDropDateColumn && missingDropDateColumn(error)) {
    studentDropDateColumn = false;
    const { error: retryError } = await supabaseClient
      .from("students")
      .upsert(studentRowsForSync(rows), { onConflict: "id" });
    if (retryError) throw retryError;
    return;
  }

  if (error) throw error;
}

async function upsertRows(table, rows) {
  if (!rows.length) return;

  const { error } = await supabaseClient
    .from(table)
    .upsert(rows, { onConflict: "id" });

  if (error) throw error;
}

async function deleteMissingRows(table, items) {
  const localIds = new Set((items || []).map((item) => item.id).filter(Boolean));
  const { data, error } = await supabaseClient.from(table).select(table === "expenses" ? "id,category" : "id");
  if (error) throw error;

  const missingIds = (data || [])
    .filter(item => table !== "expenses" || !isAnnualClose(item))
    .map((item) => item.id)
    .filter((id) => id && !localIds.has(id));

  if (!missingIds.length) return;

  const { error: deleteError } = await supabaseClient
    .from(table)
    .delete()
    .in("id", missingIds);

  if (deleteError) throw deleteError;
}

async function saveSettingsToSupabase(data) {
  const existing = await supabaseClient
    .from("app_settings")
    .select("id")
    .order("id", { ascending: true })
    .limit(1);

  if (existing.error) throw existing.error;

  const payload = {
    income_categories: data.incomeCategories || ["Mensualidad"],
    expense_categories: data.expenseCategories || [],
    investment_categories: data.investmentCategories || []
  };

  if (existing.data && existing.data.length) {
    payload.id = existing.data[0].id;
  }

  const { error } = await supabaseClient
    .from("app_settings")
    .upsert(payload, { onConflict: "id" });

  if (error) throw error;
}

async function fetchStudentsFromSupabase() {
  const { data, error } = await supabaseClient
    .from("students")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) throw error;
  return (data || []).map(mapStudentRowToApp);
}

async function syncLocalStudentsToSupabase(students) {
  if (!Array.isArray(students) || !students.length) return;

  for (const student of students) {
    await upsertStudentToSupabase(student);
  }
}

async function upsertStudentToSupabase(student) {
  await upsertStudentRows([mapStudentAppToRow(student)]);
}

async function deleteStudentFromSupabase(studentId) {
  // Deprecated: students are never physically deleted from Finance.
  const student = (await fetchStudentsFromSupabase()).find((item) => item.id === studentId);
  if (!student) return;
  student.status = "Dropped Off";
  student.droppedOffDate = student.droppedOffDate || todayValue();
  await upsertStudentToSupabase(student);
}

function mapStudentRowToApp(row) {
  return normalizeStudents([{
    id: row.id || cryptoRandom(),
    name: row.name || "",
    level: row.level || "",
    monthlyFee: Number(row.monthly_fee || 0),
    dueDay: Number(row.due_day || 1),
    status: row.status,
    droppedOffDate: row.dropped_off_date ? String(row.dropped_off_date).slice(0, 10) : "",
    contact: row.contact || "",
    notes: row.notes || "",
    studentType: row.student_type || "adulto",
    motherName: row.mother_name || "",
    guardianPhone: row.guardian_phone || "",
    assignedTeacher: row.assigned_teacher || "",
    paymentDate: row.payment_date || "",
    materialFee: Number(row.material_fee || 0),
    materialCurrency: row.material_currency || "NIO",
    enrollmentDate: row.enrollment_date || ""
  }])[0];
}

function mapStudentAppToRow(student) {
  const normalized = normalizeStudents([student])[0] || student;
  return {
    id: normalized.id,
    name: normalized.name || "",
    level: normalized.level || "",
    monthly_fee: Number(normalized.monthlyFee || 0),
    due_day: Number(normalized.dueDay || 1),
    status: normalized.status,
    dropped_off_date: normalized.droppedOffDate || null,
    contact: normalized.contact || "",
    notes: student.notes || "",
    student_type: student.studentType || "adulto",
    mother_name: student.motherName || "",
    guardian_phone: student.guardianPhone || "",
    assigned_teacher: student.assignedTeacher || "",
    payment_date: student.paymentDate || null,
    material_fee: Number(student.materialFee || 0),
    material_currency: student.materialCurrency || "NIO",
    enrollment_date: student.enrollmentDate || null
  };
}

function mapTeacherRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    name: row.name || "",
    contact: row.contact || "",
    status: canonicalTeacherStatus(row.status),
    notes: row.notes || "",
    createdAt: row.created_at || new Date().toISOString()
  };
}

function mapTeacherAppToRow(teacher) {
  return {
    id: teacher.id,
    name: teacher.name || "",
    contact: teacher.contact || "",
    status: canonicalTeacherStatus(teacher.status),
    notes: teacher.notes || "",
    created_at: teacher.createdAt || new Date().toISOString()
  };
}

async function upsertTeacherToSupabase(teacher) {
  const { error } = await supabaseClient
    .from("teachers")
    .upsert(mapTeacherAppToRow(teacher), { onConflict: "id" });

  if (error) throw error;
}

function mapAccountRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    name: row.name || "",
    type: row.type || "",
    initialBalance: Number(row.initial_balance || 0),
    notes: row.notes || ""
  };
}

function mapAccountAppToRow(account) {
  return {
    id: account.id,
    name: account.name || "",
    type: account.type || "",
    initial_balance: Number(account.initialBalance || 0),
    notes: account.notes || ""
  };
}

function mapIncomeRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    date: row.date || todayValue(),
    createdAt: row.created_at || new Date().toISOString(),
    student: row.student || "",
    level: row.level || "",
    receiptLevel: row.receipt_level || row.level || "",
    concept: row.concept || "",
    category: row.category || "Mensualidad",
    method: row.method || "",
    currency: row.currency || "USD",
    exchangeRate: Number(row.exchange_rate || 1),
    originalAmount: Number(row.original_amount ?? row.amount ?? 0),
    amount: Number(row.amount || 0),
    notes: row.notes || "",
    account: row.account || ""
  };
}

function mapIncomeAppToRow(item) {
  return {
    id: item.id,
    date: item.date || todayValue(),
    created_at: item.createdAt || new Date().toISOString(),
    student: item.student || "",
    level: item.level || "",
    receipt_level: item.receiptLevel || item.level || "",
    concept: item.concept || "",
    category: item.category || "Mensualidad",
    method: item.method || "",
    currency: item.currency || "USD",
    exchange_rate: Number(item.exchangeRate || 1),
    original_amount: Number(item.originalAmount ?? item.amount ?? 0),
    amount: Number(item.amount || 0),
    notes: item.notes || "",
    account: item.account || ""
  };
}

function mapExpenseRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    date: row.date || todayValue(),
    createdAt: row.created_at || new Date().toISOString(),
    description: row.description || "",
    category: row.category || "otros",
    amount: Number(row.amount || 0),
    account: row.account || "",
    notes: row.notes || ""
  };
}

function mapExpenseAppToRow(item) {
  return {
    id: item.id,
    date: item.date || todayValue(),
    created_at: item.createdAt || new Date().toISOString(),
    description: item.description || "",
    category: item.category || "otros",
    amount: Number(item.amount || 0),
    account: item.account || "",
    notes: item.notes || ""
  };
}

function mapTeacherPaymentRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    teacher: row.teacher || "",
    date: row.date || todayValue(),
    createdAt: row.created_at || new Date().toISOString(),
    subcategory: row.subcategory || "Horas laborales regulares",
    description: row.description || buildTeacherPaymentDescription(row.teacher, row.subcategory),
    currency: row.currency || "USD",
    exchangeRate: Number(row.exchange_rate || 1),
    originalAmount: Number(row.original_amount ?? row.amount ?? 0),
    amount: Number(row.amount || 0),
    period: row.period || "",
    notes: row.notes || ""
  };
}

function mapTeacherPaymentAppToRow(item) {
  return {
    id: item.id,
    teacher: item.teacher || "",
    date: item.date || todayValue(),
    created_at: item.createdAt || new Date().toISOString(),
    subcategory: item.subcategory || "Horas laborales regulares",
    description: item.description || buildTeacherPaymentDescription(item.teacher, item.subcategory),
    currency: item.currency || "USD",
    exchange_rate: Number(item.exchangeRate || 1),
    original_amount: Number(item.originalAmount ?? item.amount ?? 0),
    amount: Number(item.amount || 0),
    period: item.period || "",
    notes: item.notes || ""
  };
}

function mapInvestmentRowToApp(row) {
  return {
    id: row.id || cryptoRandom(),
    date: row.date || todayValue(),
    createdAt: row.created_at || new Date().toISOString(),
    concept: row.concept || "",
    category: row.category || "otros",
    amount: Number(row.amount || 0),
    account: row.account || "",
    notes: row.notes || ""
  };
}

function mapInvestmentAppToRow(item) {
  return {
    id: item.id,
    date: item.date || todayValue(),
    created_at: item.createdAt || new Date().toISOString(),
    concept: item.concept || "",
    category: item.category || "otros",
    amount: Number(item.amount || 0),
    account: item.account || "",
    notes: item.notes || ""
  };
}

function initLogin() {
  const form = document.getElementById("loginForm");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const email = form.email.value.trim();
    const password = form.password.value.trim();

    if (!email || !password) {
      toast("Completa correo y contrase\u00F1a.");
      return;
    }

    const { error } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (error) {
      console.error(error);
      toast("Correo o contrase\u00F1a incorrectos.");
      return;
    }

    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ email, at: new Date().toISOString() })
    );

    window.location.href = "index.html";
  });
}

function bindLogout() {
  document.querySelectorAll("[data-logout]").forEach((button) => {
    button.addEventListener("click", async () => {
      await supabaseClient.auth.signOut();
      localStorage.removeItem(SESSION_KEY);
      window.location.href = "login.html";
    });
  });
}

function bindResetButtons() {
  document.querySelectorAll("[data-reset-demo]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (window.eeaVista) {
        toast("La vista de ejemplo no borra datos reales.");
        return;
      }

      const phrase = document.getElementById("resetPhrase");
      if (phrase) {
        if (phrase.value.trim() !== "RESETEAR") {
          toast("Escribe RESETEAR para continuar. No se borró nada.");
          return;
        }
      } else {
        const typed = window.prompt("Para continuar, escribe RESETEAR en mayúsculas.");
        if (typed === null || typed.trim() !== "RESETEAR") {
          toast("Confirmación incorrecta. No se borró nada.");
          return;
        }
      }

      const confirmed = window.confirm("Se borrar\u00E1n todos los datos guardados. \u00BFDeseas continuar?");
      if (!confirmed) return;

      if ((window.__EEA_DATA__?.expenses || []).some(isAnnualClose)) { toast("No se puede resetear una academia con cierres históricos."); return; }
      const emptyData = createEmptyData();

      if (remoteSyncTimer) {
        window.clearTimeout(remoteSyncTimer);
        remoteSyncTimer = null;
      }

      saveData(emptyData, { skipRemote: true });

      try {
        await syncFullDataToSupabase(emptyData);
      } catch (error) {
        console.error("Reset sync failed:", error);
        toast("No se pudo reiniciar la nube. Intenta de nuevo.");
        return;
      }

      toast("Datos reiniciados correctamente.");
      setTimeout(() => window.location.reload(), 300);
    });
  });
}

function confirmDelete() {
  const entered = window.prompt("Ingresa el código de seguridad para borrar este registro:");
  if (entered === null) return false;
  if (entered.trim() !== DELETE_CODE) {
    toast("Código incorrecto. No se eliminó el registro.");
    return false;
  }
  return true;
}

function renderDashboard(data) {
  const metrics = computeMetrics(data);
  const studentStats = computeStudentStats(data);

  setText("metricIngresosMes", formatCurrency(metrics.incomesMonth));
  setText("metricGastosMes", formatCurrency(metrics.expensesMonth));
  setText("metricBalance", formatCurrency(metrics.balanceMonth));
  setText("metricCaja", formatCurrency(metrics.cajaTotal));
  setText("heroCaja", formatCurrency(metrics.cajaTotal));
  setText("sidebarCaja", formatCurrency(metrics.cajaTotal));

  setText("dashboardStudentsActive", String(studentStats.active));
  setText("dashboardStudentsOnTime", String(studentStats.onTime));
  setText("dashboardStudentsPending", String(studentStats.pending));
  setText("dashboardStudentsLate", String(studentStats.late));

  const lastClose = annualClosures(data).at(-1);
  const recent = buildRecentMovementsWithRunningBalance(data).filter(item => !lastClose || item.date > lastClose.end).slice(0, 8);
  const movementContainer = document.getElementById("recentMovements");

  const recentIncome = recent
    .filter((item) => item.positive)
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const recentDeductions = recent
    .filter((item) => !item.positive)
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const recentNet = recentIncome - recentDeductions;

  setText("recentIncomeTotal", formatCurrency(recentIncome));
  setText("recentDeductionTotal", formatCurrency(recentDeductions));
  setText("recentNetTotal", formatCurrency(recentNet));
  setText("recentBalanceAfter", formatCurrency(metrics.cajaTotal));

  if (movementContainer) {
    movementContainer.innerHTML = recent.length
      ? recent.map((item) => `
        <div class="movement-item">
          <div class="movement-meta">
            <strong>${escapeHtml(item.title)}</strong>
            <small>${item.dateLabel} · ${item.timeLabel} · ${escapeHtml(item.subtitle)}</small>
            <small>Nuevo balance: ${formatCurrency(item.balanceAfter)}</small>
          </div>
          <div class="${item.positive ? "amount-positive" : "amount-negative"}">
            ${item.positive ? "+" : "-"}${formatCurrency(item.amount)}
          </div>
        </div>
      `).join("")
      : emptyMessage("Aún no hay movimientos registrados.");
  }

  const alertsContainer = document.getElementById("studentsAlerts");
  if (alertsContainer) {
    const alerts = studentStats.details
      .filter((item) => item.statusPayment === "Pendiente" || item.statusPayment === "Retrasado")
      .slice(0, 5);

    alertsContainer.innerHTML = alerts.length
      ? alerts.map((student) => `
        <div class="mini-stat-card">
          <span>${escapeHtml(student.name)}</span>
          <strong>${statusBadge(student.statusPayment)}</strong>
          <small>Saldo pendiente: ${formatCurrency(student.pendingAmount)}</small>
        </div>
      `).join("")
      : emptyMessage("No hay alumnos pendientes o retrasados.");
  }

  renderDashboardCharts(metrics, studentStats);

  if (typeof collectQualityWarnings === "function") {
    const warnings = collectQualityWarnings(data, {
      exemptionsUnavailable: window.eeaExemptionsUnavailable === true
    });
    window.__EEA_WARNINGS__ = warnings;
    setText("metricWarnings", String(warnings.length));
  }

  if (typeof renderDashboardInsights === "function") {
    renderDashboardInsights(data);
  }
}

function renderStudentsPage(data) {
  data.students = normalizeStudents(data.students);

  const form = document.getElementById("studentForm");

  if (form) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();

      const payload = {
        id: cryptoRandom(),
        name: form.elements["name"].value.trim(),
        level: form.elements["level"].value.trim(),
        monthlyFee: Number(form.elements["monthlyFee"].value),
        dueDay: Number(form.elements["dueDay"].value),
        status: "Activo",
        contact: form.elements["contact"].value.trim(),
        notes: form.elements["notes"].value.trim(),
        droppedOffDate: ""
      };

      if (!payload.name || !payload.level || payload.monthlyFee <= 0 || payload.dueDay < 1 || payload.dueDay > 31) {
        toast("Completa correctamente los datos del estudiante.");
        return;
      }

      const exists = data.students.some(
        (student) => student.name.toLowerCase() === payload.name.toLowerCase()
      );

      if (exists) {
        toast("Ya existe un estudiante con ese nombre.");
        return;
      }

      if (payload.status === "Dropped Off") {
        payload.droppedOffDate = todayValue();
      }

      data.students.unshift(payload);
      saveData(data);

      try {
        await upsertStudentToSupabase(payload);
      } catch (error) {
        console.error(error);
        toast("No se pudo guardar en la nube. Revisa Supabase.");
        return;
      }

      toast("Estudiante guardado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    });
  }

  const stats = computeStudentStats(data);
  const droppedOffStudents = data.students.filter((student) => isDroppedStudent(student));

  setText("studentsActiveCount", String(stats.active));
  setText("studentsOnTimeCount", String(stats.onTime));
  setText("studentsPendingCount", String(stats.pending));
  setText("studentsLateCount", String(stats.late));
  setText("studentsDroppedOffCount", String(droppedOffStudents.length));

  const summaryCards = document.getElementById("studentsSummaryCards");
  if (summaryCards) {
    summaryCards.innerHTML = stats.details.length
      ? stats.details.slice(0, 5).map((student) => `
        <div class="mini-stat-card">
          <span>${escapeHtml(student.name)}</span>
          <strong>${student.statusPayment}</strong>
          <small>Último pago: ${student.lastPayment ? formatDate(student.lastPayment) : "Sin pago"}</small>
          <small>Due date actual: día ${student.dueDay}</small>
        </div>
      `).join("")
      : emptyMessage("Aún no hay estudiantes activos.");
  }

  const tableBody = document.getElementById("studentsTableBody");
  if (tableBody) {
    tableBody.innerHTML = stats.details.length
      ? stats.details.map((student) => `
        <tr>
          <td>${escapeHtml(student.name)}</td>
          <td>${escapeHtml(student.level)}</td>
          <td>${formatCurrency(student.monthlyFee)}</td>
          <td>${student.lastPayment ? formatDate(student.lastPayment) : "Sin pago"}</td>
          <td>${formatDueDate(student.nextDueDate)}</td>
          <td>${formatCurrency(student.paidThisMonth)}</td>
          <td class="${student.pendingAmount > 0 ? "amount-negative" : "amount-positive"}">${formatCurrency(student.pendingAmount)}</td>
          <td>${statusBadge(student.statusPayment)}</td>
          <td>${statusBadge(student.status)}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-edit-due-date="${student.id}">Cambiar fecha</button>
            <button class="btn btn-secondary btn-sm" data-edit-student="${student.id}">Editar</button>
            <button class="btn btn-secondary btn-sm" data-drop-student="${student.id}">Drop Off</button>
          </td>
        </tr>
      `).join("")
      : `<tr><td colspan="10">No hay estudiantes activos.</td></tr>`;
  }

  const droppedTableBody = document.getElementById("droppedOffTableBody");
  if (droppedTableBody) {
    droppedTableBody.innerHTML = droppedOffStudents.length
      ? droppedOffStudents.map((student) => `
        <tr>
          <td>${escapeHtml(student.name)}</td>
          <td>${escapeHtml(student.level)}</td>
          <td>${formatCurrency(student.monthlyFee)}</td>
          <td>${student.lastPayment ? formatDate(student.lastPayment) : "Sin pago"}</td>
          <td>${student.droppedOffDate ? formatDate(student.droppedOffDate) : "—"}</td>
          <td>${escapeHtml(student.contact || "—")}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-edit-student="${student.id}">Editar</button>
            <button class="btn btn-primary btn-sm" data-reactivate-student="${student.id}">Reactivar</button>
          </td>
        </tr>
      `).join("")
      : `<tr><td colspan="7">No hay estudiantes en Dropped Off.</td></tr>`;
  }

  // Backward-compatible fallback if the HTML does not yet contain a dropped-off table.
  const droppedSection = document.getElementById("droppedOffStudentsSection");
  if (droppedSection) droppedSection.hidden = droppedOffStudents.length === 0;

  bindStudentDueDateButtons(data);
  bindEditStudentButtons(data);
  bindDropStudentButtons(data);
  bindReactivateStudentButtons(data);
}

function getStudentLastPayment(data, student) {
  return data.incomes
    .filter((income) => (income.student || "").toLowerCase() === (student.name || "").toLowerCase())
    .sort((a, b) => new Date(b.date) - new Date(a.date))[0]?.date || null;
}

function bindDropStudentButtons(data) {
  document.querySelectorAll("[data-drop-student]").forEach((button) => {
    button.onclick = async () => {
      const studentId = button.getAttribute("data-drop-student");
      const student = data.students.find((item) => item.id === studentId);
      if (!student) return;

      const confirmed = window.confirm(
        `¿Marcar a ${student.name} como Dropped Off?\n\nEl estudiante dejará de generar cobros y pendientes, pero sus datos y pagos históricos se conservarán.`
      );
      if (!confirmed) return;

      student.status = "Dropped Off";
      student.droppedOffDate = todayValue();
      saveData(data);

      try {
        await upsertStudentToSupabase(student);
      } catch (error) {
        console.error(error);
        toast("No se pudo actualizar el estudiante en la nube.");
        return;
      }

      toast(`${student.name} ahora está en Dropped Off.`);
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function bindReactivateStudentButtons(data) {
  document.querySelectorAll("[data-reactivate-student]").forEach((button) => {
    button.onclick = async () => {
      const studentId = button.getAttribute("data-reactivate-student");
      const student = data.students.find((item) => item.id === studentId);
      if (!student) return;

      const confirmed = window.confirm(
        `¿Reactivar a ${student.name}?\n\nVolverá a aparecer como estudiante activo y podrá generar pendientes de mensualidad.`
      );
      if (!confirmed) return;

      student.status = "Activo";
      student.droppedOffDate = "";
      saveData(data);

      try {
        await upsertStudentToSupabase(student);
      } catch (error) {
        console.error(error);
        toast("No se pudo reactivar el estudiante en la nube.");
        return;
      }

      toast(`${student.name} fue reactivado correctamente.`);
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function bindStudentDueDateButtons(data) {
  document.querySelectorAll("[data-edit-due-date]").forEach((button) => {
    button.onclick = async () => {
      const studentId = button.getAttribute("data-edit-due-date");
      const student = data.students.find((item) => item.id === studentId);

      if (!student) return;

      const newDueDay = window.prompt(
        `Ingresa el nuevo due date para ${student.name} (d\u00EDa del 1 al 31):`,
        String(student.dueDay || "")
      );

      if (newDueDay === null) return;

      const parsedDay = Number(newDueDay);

      if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 31) {
        toast("Debes ingresar un d\u00EDa v\u00E1lido entre 1 y 31.");
        return;
      }

      student.dueDay = parsedDay;
      saveData(data);

      try {
        await upsertStudentToSupabase(student);
      } catch (error) {
        console.error(error);
        toast("No se pudo actualizar en la nube.");
        return;
      }

      toast(`Due date actualizado para ${student.name}.`);
      setTimeout(() => window.location.reload(), 300);
    };
  });
}
function bindEditStudentButtons(data) {
  document.querySelectorAll("[data-edit-student]").forEach((button) => {
    button.onclick = async () => {
      const studentId = button.getAttribute("data-edit-student");
      const student = data.students.find((item) => item.id === studentId);

      if (!student) return;

      const newName = window.prompt("Editar nombre del estudiante:", student.name || "");
      if (newName === null) return;

      const cleanName = newName.trim();
      if (!cleanName) {
        toast("El nombre no puede quedar vac\u00EDo.");
        return;
      }

      const duplicated = data.students.some(
        (item) => item.id !== student.id && (item.name || "").toLowerCase() === cleanName.toLowerCase()
      );

      if (duplicated) {
        toast("Ya existe otro estudiante con ese nombre.");
        return;
      }

      const newLevel = window.prompt("Editar nivel:", student.level || "");
      if (newLevel === null) return;

      const monthlyDefault = student.monthlyFee ?? 0;
      const newMonthlyFee = window.prompt("Editar mensualidad (USD):", String(monthlyDefault));
      if (newMonthlyFee === null) return;

      const parsedMonthlyFee = Number(newMonthlyFee);
      if (!parsedMonthlyFee || parsedMonthlyFee <= 0) {
        toast("La mensualidad debe ser mayor que 0.");
        return;
      }

      const dueDefault = student.dueDay ?? 1;
      const newDueDay = window.prompt("Editar due date (1 al 31):", String(dueDefault));
      if (newDueDay === null) return;

      const parsedDueDay = Number(newDueDay);
      if (!Number.isInteger(parsedDueDay) || parsedDueDay < 1 || parsedDueDay > 31) {
        toast("El due date debe ser un n\u00FAmero entre 1 y 31.");
        return;
      }

      const newContact = window.prompt("Editar contacto:", student.contact || "");
      if (newContact === null) return;

      const newNotes = window.prompt("Editar notas:", student.notes || "");
      if (newNotes === null) return;

      const oldName = student.name;

      student.name = cleanName;
      student.level = newLevel.trim();
      student.monthlyFee = parsedMonthlyFee;
      student.dueDay = parsedDueDay;
      // El estado se cambia mediante Drop Off / Reactivar.
      student.contact = newContact.trim();
      student.notes = newNotes.trim();

      data.incomes.forEach((income) => {
        if ((income.student || "").toLowerCase() === (oldName || "").toLowerCase()) {
          income.student = cleanName;
          if (!income.level && student.level) {
            income.level = student.level;
          }
        }
      });

      saveData(data);

      try {
        await upsertStudentToSupabase(student);
      } catch (error) {
        console.error(error);
        toast("No se pudo actualizar en la nube.");
        return;
      }

      toast("Estudiante actualizado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    };
  });
}
function bindDeleteStudentButtons(data) {
  // Legacy compatibility: old HTML buttons with data-delete-student now perform a soft drop-off.
  document.querySelectorAll("[data-delete-student]").forEach((button) => {
    button.onclick = async () => {
      const studentId = button.getAttribute("data-delete-student");
      const student = data.students.find((item) => item.id === studentId);
      if (!student) return;

      const confirmed = window.confirm(
        `¿Marcar a ${student.name} como Dropped Off? Sus datos y pagos históricos se conservarán.`
      );
      if (!confirmed) return;

      student.status = "Dropped Off";
      student.droppedOffDate = todayValue();
      saveData(data);

      try {
        await upsertStudentToSupabase(student);
      } catch (error) {
        console.error(error);
        toast("No se pudo actualizar el estudiante en la nube.");
        return;
      }

      toast(`${student.name} ahora está en Dropped Off.`);
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function renderEnrollmentPage(data) {
  ensureTeacherCatalog(data);

  const form = document.getElementById("matriculaForm");
  if (!form) return;

  const teacherSelect =
    document.getElementById("matriculaTeacherSelect") ||
    form.querySelector('select[name="docente"]') ||
    null;

  const studentTypeSelect =
    document.getElementById("studentTypeSelect") ||
    form.elements["studentType"] ||
    null;

  const motherNameField = document.getElementById("motherNameField");
  const guardianPhoneField = document.getElementById("guardianPhoneField");
  const receiptPreview = document.getElementById("receiptPreview");
  const downloadButton = document.getElementById("downloadReceipt");

  let latestEnrollmentReceipt = null;

  fillEnrollmentTeacherSelect(teacherSelect, data);

  if (form.elements["paymentDate"]) {
    form.elements["paymentDate"].value = todayValue();
  }

  const toggleDependentFields = () => {
    const isChild = (studentTypeSelect?.value || "adulto") === "nino";

    if (motherNameField && motherNameField.querySelector("input")) {
      motherNameField.classList.toggle("hidden-field", !isChild);
      motherNameField.querySelector("input").required = isChild;
    }

    if (guardianPhoneField && guardianPhoneField.querySelector("input")) {
      guardianPhoneField.classList.toggle("hidden-field", !isChild);
      guardianPhoneField.querySelector("input").required = isChild;
    }
  };

  toggleDependentFields();

  if (studentTypeSelect) {
    studentTypeSelect.addEventListener("change", toggleDependentFields);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const studentType = form.elements["studentType"]?.value || "adulto";
    const nombre = form.elements["nombre"]?.value.trim() || "";
    const nivel = form.elements["nivel"]?.value.trim() || "";
    const docente = form.elements["docente"]?.value.trim() || teacherSelect?.value.trim() || "";
    const mensualidad = Number(form.elements["mensualidad"]?.value || 0);
    const materialNio = Number(form.elements["materialNio"]?.value || form.elements["material"]?.value || 0);
    const paymentDate = form.elements["paymentDate"]?.value || todayValue();
    const dueDay = Number(form.elements["dueDay"]?.value || 1);
    const motherName = form.elements["motherName"]?.value.trim() || "";
    const guardianPhone = form.elements["guardianPhone"]?.value.trim() || "";
    const notes = form.elements["notes"]?.value.trim() || "";

    if (!nombre || !nivel || !docente || mensualidad <= 0 || materialNio < 0 || !paymentDate || dueDay < 1 || dueDay > 31) {
      toast("Completa correctamente todos los campos obligatorios.");
      return;
    }

    if (studentType === "nino" && (!motherName || !guardianPhone)) {
      toast("Para estudiantes ni\u00F1os debes agregar nombre de la mam\u00E1 y tel\u00E9fono.");
      return;
    }

    const exists = data.students.some(
      (student) => (student.name || "").toLowerCase() === nombre.toLowerCase()
    );

    if (exists) {
      toast("Ya existe un estudiante con ese nombre.");
      return;
    }

    const studentPayload = {
      id: cryptoRandom(),
      name: nombre,
      level: nivel,
      monthlyFee: mensualidad,
      dueDay,
      status: "Activo",
      contact: studentType === "nino" ? guardianPhone : "",
      notes,
      studentType,
      motherName,
      guardianPhone,
      assignedTeacher: docente,
      paymentDate,
      materialFee: materialNio,
      materialCurrency: "NIO",
      enrollmentDate: todayValue()
    };

    data.students.unshift(studentPayload);
    saveData(data);

    try {
      await upsertStudentToSupabase(studentPayload);
    } catch (error) {
      console.error(error);
      toast("No se pudo guardar la matr\u00EDcula en la nube.");
      return;
    }

    latestEnrollmentReceipt = {
      studentName: nombre,
      level: nivel,
      assignedTeacher: docente,
      monthlyFeeUsd: mensualidad,
      materialFeeNio: materialNio,
      paymentDate,
      dueDay,
      studentType,
      motherName,
      guardianPhone,
      notes,
      generatedAt: new Date().toISOString()
    };

    if (receiptPreview) {
      receiptPreview.innerHTML = buildEnrollmentReceiptPreview(latestEnrollmentReceipt);
    }

    toast("Matr\u00EDcula guardada correctamente. El estudiante ya aparece en la secci\u00F3n Estudiantes.");

    form.reset();
    if (form.elements["paymentDate"]) {
      form.elements["paymentDate"].value = todayValue();
    }
    fillEnrollmentTeacherSelect(teacherSelect, data);
    toggleDependentFields();
  });

  if (downloadButton) {
    downloadButton.addEventListener("click", () => {
      if (!latestEnrollmentReceipt) {
        toast("Primero genera una matr\u00EDcula para descargar el comprobante.");
        return;
      }

      generateEnrollmentReceiptPDF(latestEnrollmentReceipt);
    });
  }
}
function fillEnrollmentTeacherSelect(select, data) {
  if (!select) return;

  const teacherNames = enrollmentTeacherNames(data.teachers, data.teacherPayments);

  select.innerHTML = teacherNames.length
    ? `<option value="">Selecciona un docente</option>${teacherNames.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}`
    : `<option value="">Primero registra un maestro</option>`;
}

function buildEnrollmentReceiptPreview(receipt) {
  return `
    <div class="mini-stat-card">
      <span>Estudiante</span>
      <strong>${escapeHtml(receipt.studentName)}</strong>
      <small>Nivel: ${escapeHtml(receipt.level)}</small>
      <small>Docente asignado: ${escapeHtml(receipt.assignedTeacher)}</small>
      <small>Fecha de pago: ${formatDate(receipt.paymentDate)}</small>
      <small>Due date: día ${receipt.dueDay}</small>
      <small>Mensualidad: ${formatCurrency(receipt.monthlyFeeUsd)}</small>
      <small>Material: ${formatOriginalCurrency(receipt.materialFeeNio, "NIO")}</small>
      <small>Tipo: ${receipt.studentType === "nino" ? "Niño" : "Adulto"}</small>
      ${receipt.studentType === "nino" ? `<small>Mamá: ${escapeHtml(receipt.motherName)}</small>` : ""}
      ${receipt.studentType === "nino" ? `<small>Teléfono: ${escapeHtml(receipt.guardianPhone)}</small>` : ""}
    </div>
  `;
}

function generateEnrollmentReceiptPDF(receipt) {
  const safeStudentName = sanitizeFileName(receipt.studentName || "estudiante");
  const safeDate = (receipt.paymentDate || todayValue()).replaceAll("-", "_");
  const documentTitle = `Matricula_${safeStudentName}_${safeDate}`;

  const receiptWindow = window.open("", "_blank", "width=920,height=1100");
  if (!receiptWindow) {
    toast("Tu navegador bloqueó la ventana del comprobante.");
    return;
  }

  receiptWindow.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8" />
      <title>${documentTitle}</title>
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: "Segoe UI", Arial, sans-serif;
          background: #eef3f8;
          color: #10233b;
          padding: 32px;
        }
        .receipt-sheet {
          max-width: 880px;
          margin: 0 auto;
          background: #ffffff;
          border-radius: 24px;
          overflow: hidden;
          box-shadow: 0 24px 60px rgba(16, 35, 59, 0.18);
          border: 1px solid rgba(16, 35, 59, 0.08);
        }
        .receipt-top {
          background: linear-gradient(135deg, #0e2238, #18457c 60%, #2f6fd0);
          color: white;
          padding: 36px;
          display: flex;
          justify-content: space-between;
          gap: 24px;
          align-items: center;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 18px;
        }
        .brand img {
          width: 92px;
          height: 92px;
          object-fit: cover;
          background: rgba(255,255,255,0.12);
          border-radius: 18px;
          padding: 6px;
        }
        .brand h1 {
          margin: 0 0 6px;
          font-size: 1.7rem;
        }
        .brand p {
          margin: 0;
          opacity: 0.9;
        }
        .receipt-body {
          padding: 34px;
        }
        .detail-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 18px;
          margin-bottom: 24px;
        }
        .detail-card {
          border: 1px solid rgba(16, 35, 59, 0.08);
          border-radius: 18px;
          padding: 18px;
          background: #fbfdff;
        }
        .detail-card span {
          display: block;
          font-size: 0.8rem;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: #6d7f94;
          margin-bottom: 8px;
        }
        .detail-card strong {
          display: block;
          font-size: 1.08rem;
          color: #10233b;
        }
        .amount-box {
          margin-top: 10px;
          background: linear-gradient(135deg, #0f2742, #173e6c);
          color: white;
          border-radius: 22px;
          padding: 24px;
        }
        .amount-box span {
          display: block;
          opacity: 0.8;
          text-transform: uppercase;
          letter-spacing: 0.14em;
          font-size: 0.82rem;
          margin-bottom: 10px;
        }
        .amount-box strong {
          font-size: 2.3rem;
          display: block;
          margin-bottom: 8px;
        }
        .amount-box small {
          opacity: 0.86;
          display: block;
        }
        .print-actions {
          max-width: 880px;
          margin: 18px auto 0;
          display: flex;
          justify-content: flex-end;
          gap: 12px;
        }
        .print-actions button {
          border: 0;
          border-radius: 12px;
          padding: 12px 16px;
          cursor: pointer;
          font-size: 0.95rem;
        }
        .btn-print {
          background: #1e4f92;
          color: white;
        }
        .btn-close {
          background: #dfe8f2;
          color: #10233b;
        }
        @media print {
          body {
            background: white;
            padding: 0;
          }
          .print-actions {
            display: none;
          }
          .receipt-sheet {
            box-shadow: none;
            border: none;
            border-radius: 0;
          }
        }
      </style>
    </head>
    <body>
      <div class="receipt-sheet">
        <div class="receipt-top">
          <div class="brand">
            <img src="foto8.jpg.jpg" alt="Logo Academia" />
            <div>
              <h1>Expressive English Academy</h1>
              <p>Comprobante de matrícula</p>
            </div>
          </div>
        </div>

        <div class="receipt-body">
          <div class="detail-grid">
            <div class="detail-card">
              <span>Estudiante</span>
              <strong>${escapeHtml(receipt.studentName)}</strong>
            </div>

            <div class="detail-card">
              <span>Nivel</span>
              <strong>${escapeHtml(receipt.level)}</strong>
            </div>

            <div class="detail-card">
              <span>Docente asignado</span>
              <strong>${escapeHtml(receipt.assignedTeacher)}</strong>
            </div>

            <div class="detail-card">
              <span>Fecha de pago</span>
              <strong>${formatDate(receipt.paymentDate)}</strong>
            </div>

            <div class="detail-card">
              <span>Due date</span>
              <strong>Día ${receipt.dueDay}</strong>
            </div>

            <div class="detail-card">
              <span>Tipo de estudiante</span>
              <strong>${receipt.studentType === "nino" ? "Niño" : "Adulto"}</strong>
            </div>

            ${receipt.studentType === "nino" ? `
              <div class="detail-card">
                <span>Nombre de la mamá</span>
                <strong>${escapeHtml(receipt.motherName)}</strong>
              </div>

              <div class="detail-card">
                <span>Teléfono</span>
                <strong>${escapeHtml(receipt.guardianPhone)}</strong>
              </div>
            ` : ""}

            <div class="detail-card">
              <span>Mensualidad</span>
              <strong>${formatCurrency(receipt.monthlyFeeUsd)}</strong>
            </div>

            <div class="detail-card">
              <span>Material</span>
              <strong>${formatOriginalCurrency(receipt.materialFeeNio, "NIO")}</strong>
            </div>
          </div>

          <div class="amount-box">
            <span>Montos iniciales</span>
            <strong>${formatCurrency(receipt.monthlyFeeUsd)}</strong>
            <small>Mensualidad en USD</small>
            <small>${formatOriginalCurrency(receipt.materialFeeNio, "NIO")} de material en córdobas</small>
          </div>
        </div>
      </div>

      <div class="print-actions">
        <button class="btn-close" onclick="window.close()">Cerrar</button>
        <button class="btn-print" onclick="window.print()">Descargar / Guardar PDF</button>
      </div>
    </body>
    </html>
  `);

  receiptWindow.document.close();
}

function renderIncomesPage(data) {
  fillSelect("incomeCategorySelect", data.incomeCategories);
  fillSelect("incomeAccountSelect", data.accounts.map((a) => a.name));

  const form = document.getElementById("incomeForm");
  if (form) {
    form.date.value = todayValue();

    const studentInput = form.elements["student"];
    if (studentInput) {
      studentInput.setAttribute("list", ensureStudentDatalist(data.students));
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const currency = form.elements["currency"].value;
      let exchangeRate = 1;

      if (currency === "NIO") {
        const rateInput = window.prompt("Ingresa la tasa de conversión C$ por 1 USD:", "36.50");
        exchangeRate = Number(rateInput);

        if (!exchangeRate || exchangeRate <= 0) {
          toast("Debes ingresar una tasa válida.");
          return;
        }
      }

      const originalAmount = Number(form.elements["amount"].value);
      const amountUsd = currency === "NIO" ? originalAmount / exchangeRate : originalAmount;

      const payload = {
        id: cryptoRandom(),
        date: form.elements["date"].value,
        createdAt: new Date().toISOString(),
        student: form.elements["student"].value.trim(),
        level: form.elements["level"].value.trim(),
        receiptLevel: form.elements["level"].value.trim(),
        concept: form.elements["concept"].value.trim(),
        category: form.elements["category"].value,
        method: form.elements["method"].value,
        currency,
        exchangeRate,
        originalAmount,
        amount: amountUsd,
        notes: form.elements["notes"].value.trim(),
        account: form.elements["account"].value
      };

      if (!payload.date || !payload.student || !payload.level || !payload.concept || payload.originalAmount <= 0) {
        toast("Completa correctamente todos los campos del ingreso.");
        return;
      }

      const matchedStudent = data.students.find(
        (student) => (student.name || "").toLowerCase() === payload.student.toLowerCase()
      );

      if (matchedStudent && isDroppedStudent(matchedStudent)) {
        toast("Este estudiante está en Dropped Off y no puede recibir una nueva mensualidad.");
        return;
      }

      if (matchedStudent && matchedStudent.status === "Activo" && !payload.level) {
        payload.level = matchedStudent.level || payload.level;
        payload.receiptLevel = payload.level;
      }

      data.incomes.unshift(payload);
      syncIncomeToStudent(data, payload);
      saveData(data);
      toast("Ingreso guardado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    });
  }

  const table = document.getElementById("incomeTableBody");
  if (table) {
    table.innerHTML = data.incomes.length
      ? data.incomes.map((item) => `
        <tr>
          <td>${formatDate(item.date)}</td>
          <td>${escapeHtml(item.student)}</td>
          <td>${escapeHtml(item.level)}</td>
          <td>${escapeHtml(item.category)}</td>
          <td>${escapeHtml(item.concept)}</td>
          <td>${escapeHtml(item.method)}</td>
          <td>${escapeHtml(item.currency || "USD")}</td>
          <td>${formatOriginalCurrency(item.originalAmount ?? item.amount, item.currency || "USD")}</td>
          <td>${item.currency === "NIO" ? item.exchangeRate : "1.00"}</td>
          <td class="amount-positive">${formatCurrency(item.amount)}</td>
          <td>${escapeHtml(item.account)}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-receipt-id="${item.id}">
              Recibo PDF
            </button>
          </td>
          <td>
            <button class="btn btn-secondary btn-sm" data-delete-income="${item.id}">
              Borrar
            </button>
          </td>
        </tr>
      `).join("")
      : `<tr><td colspan="13">No hay ingresos registrados.</td></tr>`;
  }

  bindReceiptButtons(data);
  bindDeleteIncomeButtons(data);

  setText("incomeTotalCount", String(data.incomes.length));
  setText("incomeTotalAmount", formatCurrency(sumBy(data.incomes, "amount")));
  setText("incomeLastStudent", data.incomes[0]?.student || "Sin datos");
}

function bindDeleteIncomeButtons(data) {
  document.querySelectorAll("[data-delete-income]").forEach((button) => {
    button.onclick = () => {
      const id = button.getAttribute("data-delete-income");
      if (!confirmDelete()) return;

      data.incomes = data.incomes.filter((item) => item.id !== id);
      saveData(data);
      toast("Ingreso eliminado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function renderPaymentHistoryPage(data) {
  const searchInput = document.getElementById("paymentHistorySearch");
  const currencySelect = document.getElementById("paymentHistoryCurrency");
  const orderSelect = document.getElementById("paymentHistoryOrder");
  const tableBody = document.getElementById("paymentHistoryTableBody");

  const renderRows = () => {
    let items = [...data.incomes];

    const search = (searchInput?.value || "").trim().toLowerCase();
    const currency = currencySelect?.value || "all";
    const order = orderSelect?.value || "desc";

    if (search) {
      items = items.filter((item) =>
        item.student.toLowerCase().includes(search) ||
        item.level.toLowerCase().includes(search) ||
        item.concept.toLowerCase().includes(search)
      );
    }

    if (currency !== "all") {
      items = items.filter((item) => (item.currency || "USD") === currency);
    }

    items.sort((a, b) => {
      const aTime = new Date(a.createdAt || buildLegacyTimestamp(a.date, "income", 0));
      const bTime = new Date(b.createdAt || buildLegacyTimestamp(b.date, "income", 0));
      return order === "asc" ? aTime - bTime : bTime - aTime;
    });

    if (tableBody) {
      tableBody.innerHTML = items.length
        ? items.map((item) => `
          <tr>
            <td>${formatDate(item.date)}</td>
            <td>${escapeHtml(item.student)}</td>
            <td>${escapeHtml(item.receiptLevel || item.level || "-")}</td>
            <td>${escapeHtml(item.concept)}</td>
            <td>${escapeHtml(item.method)}</td>
            <td>${escapeHtml(item.currency || "USD")}</td>
            <td>${formatOriginalCurrency(item.originalAmount ?? item.amount, item.currency || "USD")}</td>
            <td class="amount-positive">${formatCurrency(item.amount)}</td>
            <td>${escapeHtml(item.account)}</td>
            <td>
              <button class="btn btn-secondary btn-sm" data-receipt-id="${item.id}">
                Generar recibo
              </button>
            </td>
          </tr>
        `).join("")
        : `<tr><td colspan="10">No se encontraron pagos.</td></tr>`;
    }

    bindReceiptButtons(data);
  };

  setText("historyTotalCount", String(data.incomes.length));
  setText("historyTotalAmount", formatCurrency(sumBy(data.incomes, "amount")));
  setText("historyLastDate", data.incomes[0]?.date ? formatDate(data.incomes[0].date) : "-");
  setText("historyReceiptCount", String(data.incomes.length));

  [searchInput, currencySelect, orderSelect].forEach((element) => {
    if (!element) return;
    element.addEventListener("input", renderRows);
    element.addEventListener("change", renderRows);
  });

  renderRows();
}

function bindReceiptButtons(data) {
  document.querySelectorAll("[data-receipt-id]").forEach((button) => {
    button.onclick = () => {
      const id = button.getAttribute("data-receipt-id");
      generateReceiptPDF(data, id);
    };
  });
}

function generateReceiptPDF(data, incomeId) {
  const income = data.incomes.find((item) => item.id === incomeId);
  if (!income) {
    toast("No se encontró el ingreso para generar el recibo.");
    return;
  }

  const editedLevel = window.prompt(
    "Puedes editar el nivel para este recibo:",
    income.receiptLevel || income.level || ""
  );

  if (editedLevel === null) return;

  income.receiptLevel = editedLevel.trim() || income.level || "";
  saveData(data);

  const safeStudentName = sanitizeFileName(income.student || "estudiante");
  const safeDate = (income.date || todayValue()).replaceAll("-", "_");
  const receiptNumber = `REC-${income.date.replaceAll("-", "")}-${income.id.slice(0, 4).toUpperCase()}`;
  const amountOriginal = formatOriginalCurrency(income.originalAmount ?? income.amount, income.currency || "USD");
  const amountUsd = formatCurrency(income.amount);
  const documentTitle = `Recibo_${safeStudentName}_${safeDate}`;

  const receiptWindow = window.open("", "_blank", "width=900,height=1100");

  if (!receiptWindow) {
    toast("Tu navegador bloqueó la ventana del recibo.");
    return;
  }

  receiptWindow.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8" />
      <title>${documentTitle}</title>
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: "Segoe UI", Arial, sans-serif;
          background: #eef3f8;
          color: #10233b;
          padding: 32px;
        }
        .receipt-sheet {
          max-width: 850px;
          margin: 0 auto;
          background: #ffffff;
          border-radius: 24px;
          overflow: hidden;
          box-shadow: 0 24px 60px rgba(16, 35, 59, 0.18);
          border: 1px solid rgba(16, 35, 59, 0.08);
        }
        .receipt-top {
          background: linear-gradient(135deg, #0e2238, #1e4f92 60%, #2f6fd0);
          color: white;
          padding: 36px;
          display: flex;
          justify-content: space-between;
          gap: 24px;
          align-items: center;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 18px;
        }
        .brand img {
          width: 92px;
          height: 92px;
          object-fit: cover;
          background: rgba(255,255,255,0.12);
          border-radius: 18px;
          padding: 6px;
        }
        .brand h1 {
          margin: 0 0 6px;
          font-size: 1.7rem;
        }
        .brand p {
          margin: 0;
          opacity: 0.9;
        }
        .receipt-tag {
          text-align: right;
        }
        .receipt-tag span {
          display: block;
          font-size: 0.82rem;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          opacity: 0.85;
        }
        .receipt-tag strong {
          display: block;
          margin-top: 10px;
          font-size: 1.2rem;
        }
        .receipt-body {
          padding: 34px;
        }
        .intro-box {
          background: linear-gradient(135deg, #f4f8fc, #ffffff);
          border: 1px solid rgba(16, 35, 59, 0.08);
          border-radius: 20px;
          padding: 22px;
          margin-bottom: 24px;
        }
        .intro-box h2 {
          margin: 0 0 8px;
          color: #0f2b4b;
        }
        .intro-box p {
          margin: 0;
          color: #50657f;
          line-height: 1.6;
        }
        .detail-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 18px;
          margin-bottom: 24px;
        }
        .detail-card {
          border: 1px solid rgba(16, 35, 59, 0.08);
          border-radius: 18px;
          padding: 18px;
          background: #fbfdff;
        }
        .detail-card span {
          display: block;
          font-size: 0.8rem;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: #6d7f94;
          margin-bottom: 8px;
        }
        .detail-card strong {
          display: block;
          font-size: 1.08rem;
          color: #10233b;
        }
        .amount-box {
          margin-top: 10px;
          background: linear-gradient(135deg, #0f2742, #173e6c);
          color: white;
          border-radius: 22px;
          padding: 24px;
        }
        .amount-box span {
          display: block;
          opacity: 0.8;
          text-transform: uppercase;
          letter-spacing: 0.14em;
          font-size: 0.82rem;
          margin-bottom: 10px;
        }
        .amount-box strong {
          font-size: 2.3rem;
          display: block;
          margin-bottom: 8px;
        }
        .amount-box small {
          opacity: 0.86;
          display: block;
        }
        .footer-note {
          margin-top: 26px;
          padding-top: 20px;
          border-top: 1px dashed rgba(16, 35, 59, 0.18);
          color: #5c6f85;
          line-height: 1.7;
        }
        .print-actions {
          max-width: 850px;
          margin: 18px auto 0;
          display: flex;
          justify-content: flex-end;
          gap: 12px;
        }
        .print-actions button {
          border: 0;
          border-radius: 12px;
          padding: 12px 16px;
          cursor: pointer;
          font-size: 0.95rem;
        }
        .btn-print {
          background: #1e4f92;
          color: white;
        }
        .btn-close {
          background: #dfe8f2;
          color: #10233b;
        }
        @media print {
          body {
            background: white;
            padding: 0;
          }
          .print-actions {
            display: none;
          }
          .receipt-sheet {
            box-shadow: none;
            border: none;
            border-radius: 0;
          }
        }
      </style>
    </head>
    <body>
      <div class="receipt-sheet">
        <div class="receipt-top">
          <div class="brand">
            <img src="foto8.jpg.jpg" alt="Logo Academia" />
            <div>
              <h1>Expressive English Academy</h1>
              <p>Recibo de pago</p>
            </div>
          </div>

          <div class="receipt-tag">
            <span>Recibo</span>
            <strong>${receiptNumber}</strong>
          </div>
        </div>

        <div class="receipt-body">
          <div class="intro-box">
            <h2>Pago recibido correctamente</h2>
            <p>
              Este documento confirma la recepción del pago realizado a
              Expressive English Academy.
            </p>
          </div>

          <div class="detail-grid">
            <div class="detail-card">
              <span>Fecha de pago</span>
              <strong>${formatDate(income.date)}</strong>
            </div>

            <div class="detail-card">
              <span>Estudiante</span>
              <strong>${escapeHtml(income.student)}</strong>
            </div>

            <div class="detail-card">
              <span>Nivel</span>
              <strong>${escapeHtml(income.receiptLevel || income.level || "-")}</strong>
            </div>

            <div class="detail-card">
              <span>Concepto</span>
              <strong>${escapeHtml(income.concept)}</strong>
            </div>

            <div class="detail-card">
              <span>Método de pago</span>
              <strong>${escapeHtml(income.method)}</strong>
            </div>

            <div class="detail-card">
              <span>Cuenta destino</span>
              <strong>${escapeHtml(income.account)}</strong>
            </div>
          </div>

          <div class="amount-box">
            <span>Monto recibido</span>
            <strong>${amountOriginal}</strong>
            <small>Equivalente en USD: ${amountUsd}</small>
          </div>

          <div class="footer-note">
            Gracias por confiar en Expressive English Academy.
            Este recibo fue generado desde la plataforma privada de administración financiera.
          </div>
        </div>
      </div>

      <div class="print-actions">
        <button class="btn-close" onclick="window.close()">Cerrar</button>
        <button class="btn-print" onclick="window.print()">Descargar / Guardar PDF</button>
      </div>
    </body>
    </html>
  `);

  receiptWindow.document.close();
}

function renderExpensesPage(data) {
  fillSelect("expenseCategorySelect", data.expenseCategories);
  fillSelect("expenseAccountSelect", data.accounts.map((a) => a.name));
  renderTagList("expenseCategoriesList", data.expenseCategories);

  const form = document.getElementById("expenseForm");
  if (form) {
    form.date.value = todayValue();

    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const payload = {
        id: cryptoRandom(),
        date: form.elements["date"].value,
        createdAt: new Date().toISOString(),
        description: form.elements["description"].value.trim(),
        category: form.elements["category"].value,
        amount: Number(form.elements["amount"].value),
        account: form.elements["account"].value,
        notes: form.elements["notes"].value.trim()
      };

      if (!payload.date || !payload.description || payload.amount <= 0) {
        toast("Completa correctamente todos los campos del gasto.");
        return;
      }

      data.expenses.unshift(payload);
      saveData(data);
      toast("Gasto guardado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    });
  }

  const categoryForm = document.getElementById("expenseCategoryForm");
  if (categoryForm) {
    categoryForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = categoryForm.elements["categoryName"].value.trim().toLowerCase();
      if (!name) return;

      if (!data.expenseCategories.includes(name)) {
        data.expenseCategories.push(name);
        saveData(data);
        toast("Categoría agregada.");
        setTimeout(() => window.location.reload(), 300);
      } else {
        toast("Esa categoría ya existe.");
      }
    });
  }

  const table = document.getElementById("expenseTableBody");
  if (table) {
    table.innerHTML = data.expenses.length
      ? data.expenses.map((item) => `
        <tr>
          <td>${formatDate(item.date)}</td>
          <td>${escapeHtml(item.description)}</td>
          <td>${escapeHtml(item.category)}</td>
          <td class="amount-negative">${formatCurrency(item.amount)}</td>
          <td>${escapeHtml(item.account)}</td>
          <td>${escapeHtml(item.notes || "-")}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-delete-expense="${item.id}">
              Borrar
            </button>
          </td>
        </tr>
      `).join("")
      : `<tr><td colspan="7">No hay gastos registrados.</td></tr>`;
  }

  bindDeleteExpenseButtons(data);

  setText("expenseTotalAmount", formatCurrency(sumBy(data.expenses, "amount")));
  setText("expenseTotalCount", String(data.expenses.length));
  setText("expenseTopCategory", topCategory(data.expenses, "category"));
}

function bindDeleteExpenseButtons(data) {
  document.querySelectorAll("[data-delete-expense]").forEach((button) => {
    button.onclick = () => {
      const id = button.getAttribute("data-delete-expense");
      if (data.expenses.some(item => item.id === id && isAnnualClose(item))) { toast("El cierre anual se conserva en el historial."); return; }
      if (!confirmDelete()) return;

      data.expenses = data.expenses.filter((item) => item.id !== id);
      saveData(data);
      toast("Gasto eliminado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function renderAccountsPage(data) {
  const balances = getAccountBalances(data);

  const cards = document.getElementById("accountsCards");
  if (cards) {
    cards.innerHTML = balances.map((account) => `
      <article class="metric-card glass-card">
        <span class="eyebrow">${escapeHtml(account.type)}</span>
        <h3>${formatCurrency(account.current)}</h3>
        <p>${escapeHtml(account.name)}</p>
      </article>
    `).join("");
  }

  const table = document.getElementById("accountsTableBody");
  if (table) {
    table.innerHTML = balances.map((account) => `
      <tr>
        <td>${escapeHtml(account.name)}</td>
        <td>${escapeHtml(account.type)}</td>
        <td>${formatCurrency(account.initialBalance)}</td>
        <td class="${account.current >= 0 ? "amount-positive" : "amount-negative"}">${formatCurrency(account.current)}</td>
        <td>${escapeHtml(account.notes || "-")}</td>
      </tr>
    `).join("");
  }

  const total = balances.reduce((sum, item) => sum + item.current, 0);
  setText("accountsTotal", formatCurrency(total));
  setText("accountsSidebarTotal", formatCurrency(total));
  setText("accountsCount", String(balances.length));
  setText("accountsPrimaryName", balances[0]?.name || "Sin datos");

  const form = document.getElementById("accountForm");
  if (!form) return;

  form.addEventListener("submit", (event) => {
    event.preventDefault();

    const payload = {
      id: cryptoRandom(),
      name: form.elements["name"].value.trim(),
      type: form.elements["type"].value,
      initialBalance: Number(form.elements["initialBalance"].value),
      notes: form.elements["notes"].value.trim()
    };

    if (!payload.name || Number.isNaN(payload.initialBalance)) {
      toast("Completa correctamente la cuenta.");
      return;
    }

    data.accounts.push(payload);
    saveData(data);
    toast("Cuenta guardada correctamente.");
    setTimeout(() => window.location.reload(), 300);
  });
}

function renderTeachersPage(data) {
  ensureTeacherCatalog(data);

  const form = document.getElementById("teacherForm");
  const teacherSelect = document.getElementById("teacherSelect");
  const subcategorySelect = document.getElementById("teacherSubcategorySelect");
  const descriptionPreview = document.getElementById("teacherDescriptionPreview");
  const teacherModal = document.getElementById("teacherModal");
  const teacherProfileForm = document.getElementById("teacherProfileForm");
  const openTeacherModalBtn = document.getElementById("openTeacherModalBtn");
  const openTeacherModalInlineBtn = document.getElementById("openTeacherModalInlineBtn");
  const closeTeacherModalBtn = document.getElementById("closeTeacherModalBtn");

  fillTeacherSelect(teacherSelect, data.teachers);
  updateTeacherDescriptionPreview();

  if (openTeacherModalBtn) {
    openTeacherModalBtn.addEventListener("click", () => openTeacherModal(teacherModal, teacherProfileForm));
  }

  if (openTeacherModalInlineBtn) {
    openTeacherModalInlineBtn.addEventListener("click", () => openTeacherModal(teacherModal, teacherProfileForm));
  }

  if (closeTeacherModalBtn) {
    closeTeacherModalBtn.addEventListener("click", () => closeTeacherModal(teacherModal, teacherProfileForm));
  }

  if (teacherModal) {
    teacherModal.addEventListener("click", (event) => {
      if (event.target === teacherModal) {
        closeTeacherModal(teacherModal, teacherProfileForm);
      }
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && teacherModal?.classList.contains("is-open")) {
      closeTeacherModal(teacherModal, teacherProfileForm);
    }
  });

  if (teacherSelect) {
    teacherSelect.addEventListener("change", updateTeacherDescriptionPreview);
  }

  if (subcategorySelect) {
    subcategorySelect.addEventListener("change", updateTeacherDescriptionPreview);
  }

  if (teacherProfileForm) {
    teacherProfileForm.addEventListener("submit", (event) => {
      event.preventDefault();

      const payload = {
        id: cryptoRandom(),
        name: teacherProfileForm.elements["name"].value.trim(),
        contact: teacherProfileForm.elements["contact"].value.trim(),
        status: teacherProfileForm.elements["status"].value,
        notes: teacherProfileForm.elements["notes"].value.trim(),
        createdAt: new Date().toISOString()
      };

      if (!payload.name) {
        toast("Ingresa el nombre del maestro.");
        return;
      }

      const existing = data.teachers.find(
        (teacher) => eeaNameKey(teacher.name) === eeaNameKey(payload.name)
      );

      if (existing) {
        toast(isArchivedTeacher(existing)
          ? "Ese maestro ya fue quitado y no vuelve a la lista."
          : "Ya existe un maestro con ese nombre.");
        return;
      }

      data.teachers.unshift(payload);
      saveData(data);
      fillTeacherSelect(teacherSelect, data.teachers);
      if (teacherSelect) teacherSelect.value = payload.name;
      updateTeacherDescriptionPreview();
      closeTeacherModal(teacherModal, teacherProfileForm);
      toast("Maestro registrado correctamente.");
      renderTeacherSummary(data);
    });
  }

  if (form) {
    form.date.value = todayValue();

    form.addEventListener("submit", (event) => {
      event.preventDefault();

      const teacher = form.elements["teacher"].value.trim();
      const subcategory = form.elements["subcategory"].value;
      const currency = form.elements["currency"].value;

      let exchangeRate = 1;
      if (currency === "NIO") {
        const rateInput = window.prompt("Ingresa la tasa de conversión C$ por 1 USD:", "36.50");
        exchangeRate = Number(rateInput);

        if (!exchangeRate || exchangeRate <= 0) {
          toast("Debes ingresar una tasa válida.");
          return;
        }
      }

      const originalAmount = Number(form.elements["amount"].value);
      const amountUsd = currency === "NIO" ? originalAmount / exchangeRate : originalAmount;

      const payload = {
        id: cryptoRandom(),
        teacher,
        date: form.elements["date"].value,
        createdAt: new Date().toISOString(),
        subcategory,
        description: buildTeacherPaymentDescription(teacher, subcategory),
        currency,
        exchangeRate,
        originalAmount,
        amount: amountUsd,
        period: form.elements["period"].value.trim(),
        notes: form.elements["notes"].value.trim()
      };

      if (!payload.teacher || !payload.date || payload.originalAmount <= 0 || !payload.period) {
        toast("Completa correctamente todos los campos del pago.");
        return;
      }

      data.teacherPayments.unshift(payload);
      saveData(data);
      toast("Pago registrado correctamente.");
      setTimeout(() => window.location.reload(), 300);
    });
  }

  renderTeacherSummary(data);

  function updateTeacherDescriptionPreview() {
    if (!descriptionPreview) return;
    const teacherName = teacherSelect?.value || "";
    const subcategory = subcategorySelect?.value || "";
    descriptionPreview.value = buildTeacherPaymentDescription(teacherName, subcategory);
  }
}

function renderTeacherSummary(data) {
  const activeTeachers = data.teachers.filter((item) => item.status === "Activo");

  setText("teacherRegisteredCount", String(activeTeachers.length));
  setText("teacherPaymentsCount", String(data.teacherPayments.length));
  setText("teacherPaymentsTotal", formatCurrency(sumBy(data.teacherPayments, "amount")));

  const table = document.getElementById("teacherTableBody");
  if (table) {
    table.innerHTML = data.teacherPayments.length
      ? data.teacherPayments.map((item) => `
        <tr>
          <td>${escapeHtml(item.teacher)}</td>
          <td>${formatDate(item.date)}</td>
          <td>${escapeHtml(item.subcategory || "-")}</td>
          <td>${escapeHtml(item.description || buildTeacherPaymentDescription(item.teacher, item.subcategory))}</td>
          <td>${escapeHtml(item.currency || "USD")}</td>
          <td>${formatOriginalCurrency(item.originalAmount ?? item.amount, item.currency || "USD")}</td>
          <td>${item.currency === "NIO" ? Number(item.exchangeRate || 1).toFixed(2) : "1.00"}</td>
          <td class="amount-negative">${formatCurrency(item.amount)}</td>
          <td>${escapeHtml(item.period)}</td>
          <td>${escapeHtml(item.notes || "-")}</td>
          <td>
            <button class="btn btn-secondary btn-sm" data-teacher-receipt-id="${item.id}">
              Recibo PDF
            </button>
          </td>
        </tr>
      `).join("")
      : `<tr><td colspan="11">No hay pagos a maestros registrados.</td></tr>`;
  }

  bindTeacherReceiptButtons(data);

  const summary = summarizeBy(data.teacherPayments, "teacher");
  const archivedPaymentNames = new Set(
    (data.teachers || [])
      .filter((teacher) => isArchivedTeacher(teacher))
      .map((teacher) => eeaNameKey(teacher.name))
  );
  const summaryContainer = document.getElementById("teacherSummaryCards");
  if (summaryContainer) {
    const entries = Object.entries(summary);
    summaryContainer.innerHTML = entries.length
      ? entries.map(([teacher, amount]) => `
        <div class="mini-stat-card">
          <span>${escapeHtml(teacher)}</span>
          <strong>${formatCurrency(amount)}</strong>
          <small>${archivedPaymentNames.has(eeaNameKey(teacher)) ? "Historial de pagos (maestro quitado)" : "Total acumulado pagado"}</small>
        </div>
      `).join("")
      : emptyMessage("Aún no hay pagos registrados.");
  }

  const roster = visibleTeachers(data.teachers);
  const profilesTable = document.getElementById("teacherProfilesTableBody");
  if (profilesTable) {
    profilesTable.innerHTML = roster.length
      ? roster.map((teacher) => {
        const payments = data.teacherPayments.filter(
          (item) => item.teacher.toLowerCase() === teacher.name.toLowerCase()
        );
        const totalPaid = payments.reduce((sum, item) => sum + Number(item.amount || 0), 0);
        const lastPayment = payments.sort((a, b) => new Date(b.date) - new Date(a.date))[0]?.date || null;

        return `
          <tr>
            <td>${escapeHtml(teacher.name)}</td>
            <td>${escapeHtml(teacher.contact || "-")}</td>
            <td>${escapeHtml(teacher.status)}</td>
            <td>${formatCurrency(totalPaid)}</td>
            <td>${payments.length}</td>
            <td>${lastPayment ? formatDate(lastPayment) : "-"}</td>
            <td>
              <button class="btn btn-secondary btn-sm" data-delete-teacher="${teacher.id}">
                Borrar
              </button>
            </td>
          </tr>
        `;
      }).join("")
      : `<tr><td colspan="7">No hay maestros registrados.</td></tr>`;
  }

  bindDeleteTeacherButtons(data);

  const breakdownContainer = document.getElementById("teacherBreakdownCards");
  if (breakdownContainer) {
    const teachersWithTotals = roster.map((teacher) => {
      const payments = data.teacherPayments.filter(
        (item) => item.teacher.toLowerCase() === teacher.name.toLowerCase()
      );

      const total = payments.reduce((sum, item) => sum + Number(item.amount || 0), 0);
      const bySubcategory = payments.reduce((acc, item) => {
        const key = item.subcategory || "Sin categoría";
        acc[key] = (acc[key] || 0) + Number(item.amount || 0);
        return acc;
      }, {});

      return {
        teacher,
        total,
        paymentCount: payments.length,
        bySubcategory
      };
    });

    breakdownContainer.innerHTML = teachersWithTotals.length
      ? teachersWithTotals.map(({ teacher, total, paymentCount, bySubcategory }) => {
        const subRows = Object.entries(bySubcategory)
          .sort((a, b) => b[1] - a[1])
          .map(([label, amount]) => `
            <div class="teacher-breakdown-item">
              <span>${escapeHtml(label)}</span>
              <strong>${formatCurrency(amount)}</strong>
            </div>
          `)
          .join("");

        return `
          <div class="mini-stat-card">
            <span>${escapeHtml(teacher.name)}</span>
            <strong>${formatCurrency(total)}</strong>
            <small>${paymentCount} pago(s) registrados</small>
            <div class="teacher-breakdown-list">
              ${subRows || `<span>Sin pagos registrados</span>`}
            </div>
          </div>
        `;
      }).join("")
      : emptyMessage("No hay maestros registrados para mostrar el desglose.");
  }
}

function bindTeacherReceiptButtons(data) {
  document.querySelectorAll("[data-teacher-receipt-id]").forEach((button) => {
    button.onclick = () => {
      const id = button.getAttribute("data-teacher-receipt-id");
      generateTeacherReceiptPDF(data, id);
    };
  });
}

function generateTeacherReceiptPDF(data, paymentId) {
  const payment = data.teacherPayments.find((item) => item.id === paymentId);
  if (!payment) {
    toast("No se encontró el pago para generar el recibo.");
    return;
  }

  const teacherProfile = data.teachers.find(
    (item) => item.name.toLowerCase() === payment.teacher.toLowerCase()
  );

  const safeTeacherName = sanitizeFileName(payment.teacher || "maestro");
  const safeDate = (payment.date || todayValue()).replaceAll("-", "_");
  const documentTitle = `Colilla_${safeTeacherName}_${safeDate}`;
  const receiptNumber = `PMA-${payment.date.replaceAll("-", "")}-${payment.id.slice(0, 4).toUpperCase()}`;
  const amountOriginal = formatOriginalCurrency(payment.originalAmount ?? payment.amount, payment.currency || "USD");
  const amountUsd = formatCurrency(payment.amount);

  const receiptWindow = window.open("", "_blank", "width=920,height=1100");
  if (!receiptWindow) {
    toast("Tu navegador bloqueó la ventana del comprobante.");
    return;
  }

  receiptWindow.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8" />
      <title>${documentTitle}</title>
      <style>
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: "Segoe UI", Arial, sans-serif;
          background: #eef3f8;
          color: #10233b;
          padding: 32px;
        }
        .receipt-sheet {
          max-width: 880px;
          margin: 0 auto;
          background: #ffffff;
          border-radius: 24px;
          overflow: hidden;
          box-shadow: 0 24px 60px rgba(16, 35, 59, 0.18);
          border: 1px solid rgba(16, 35, 59, 0.08);
        }
        .receipt-top {
          background: linear-gradient(135deg, #0e2238, #18457c 60%, #2f6fd0);
          color: white;
          padding: 36px;
          display: flex;
          justify-content: space-between;
          gap: 24px;
          align-items: center;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 18px;
        }
        .brand img {
          width: 92px;
          height: 92px;
          object-fit: cover;
          background: rgba(255,255,255,0.12);
          border-radius: 18px;
          padding: 6px;
        }
        .brand h1 {
          margin: 0 0 6px;
          font-size: 1.7rem;
        }
        .brand p {
          margin: 0;
          opacity: 0.9;
        }
        .receipt-tag {
          text-align: right;
        }
        .receipt-tag span {
          display: block;
          font-size: 0.82rem;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          opacity: 0.85;
        }
        .receipt-tag strong {
          display: block;
          margin-top: 10px;
          font-size: 1.2rem;
        }
        .receipt-body {
          padding: 34px;
        }
        .intro-box {
          background: linear-gradient(135deg, #f4f8fc, #ffffff);
          border: 1px solid rgba(16, 35, 59, 0.08);
          border-radius: 20px;
          padding: 22px;
          margin-bottom: 24px;
        }
        .intro-box h2 {
          margin: 0 0 8px;
          color: #0f2b4b;
        }
        .intro-box p {
          margin: 0;
          color: #50657f;
          line-height: 1.6;
        }
        .detail-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 18px;
          margin-bottom: 24px;
        }
        .detail-card {
          border: 1px solid rgba(16, 35, 59, 0.08);
          border-radius: 18px;
          padding: 18px;
          background: #fbfdff;
        }
        .detail-card span {
          display: block;
          font-size: 0.8rem;
          text-transform: uppercase;
          letter-spacing: 0.12em;
          color: #6d7f94;
          margin-bottom: 8px;
        }
        .detail-card strong {
          display: block;
          font-size: 1.08rem;
          color: #10233b;
        }
        .amount-box {
          margin-top: 10px;
          background: linear-gradient(135deg, #0f2742, #173e6c);
          color: white;
          border-radius: 22px;
          padding: 24px;
        }
        .amount-box span {
          display: block;
          opacity: 0.8;
          text-transform: uppercase;
          letter-spacing: 0.14em;
          font-size: 0.82rem;
          margin-bottom: 10px;
        }
        .amount-box strong {
          font-size: 2.3rem;
          display: block;
          margin-bottom: 8px;
        }
        .amount-box small {
          opacity: 0.86;
          display: block;
        }
        .footer-note {
          margin-top: 26px;
          padding-top: 20px;
          border-top: 1px dashed rgba(16, 35, 59, 0.18);
          color: #5c6f85;
          line-height: 1.7;
        }
        .print-actions {
          max-width: 880px;
          margin: 18px auto 0;
          display: flex;
          justify-content: flex-end;
          gap: 12px;
        }
        .print-actions button {
          border: 0;
          border-radius: 12px;
          padding: 12px 16px;
          cursor: pointer;
          font-size: 0.95rem;
        }
        .btn-print {
          background: #1e4f92;
          color: white;
        }
        .btn-close {
          background: #dfe8f2;
          color: #10233b;
        }
        @media print {
          body {
            background: white;
            padding: 0;
          }
          .print-actions {
            display: none;
          }
          .receipt-sheet {
            box-shadow: none;
            border: none;
            border-radius: 0;
          }
        }
      </style>
    </head>
    <body>
      <div class="receipt-sheet">
        <div class="receipt-top">
          <div class="brand">
            <img src="foto8.jpg.jpg" alt="Logo Academia" />
            <div>
              <h1>Expressive English Academy</h1>
              <p>Comprobante de pago a maestro</p>
            </div>
          </div>

          <div class="receipt-tag">
            <span>Colilla</span>
            <strong>${receiptNumber}</strong>
          </div>
        </div>

        <div class="receipt-body">
          <div class="intro-box">
            <h2>Comprobante de pago emitido</h2>
            <p>
              Este documento sirve como constancia del pago realizado al personal docente de
              Expressive English Academy.
            </p>
          </div>

          <div class="detail-grid">
            <div class="detail-card">
              <span>Fecha de pago</span>
              <strong>${formatDate(payment.date)}</strong>
            </div>

            <div class="detail-card">
              <span>Profesor</span>
              <strong>${escapeHtml(payment.teacher)}</strong>
            </div>

            <div class="detail-card">
              <span>Subcategoría</span>
              <strong>${escapeHtml(payment.subcategory || "-")}</strong>
            </div>

            <div class="detail-card">
              <span>Período</span>
              <strong>${escapeHtml(payment.period || "-")}</strong>
            </div>

            <div class="detail-card">
              <span>Descripción</span>
              <strong>${escapeHtml(payment.description || "-")}</strong>
            </div>

            <div class="detail-card">
              <span>Contacto</span>
              <strong>${escapeHtml(teacherProfile?.contact || "-")}</strong>
            </div>
          </div>

          <div class="amount-box">
            <span>Monto pagado</span>
            <strong>${amountOriginal}</strong>
            <small>Equivalente en USD: ${amountUsd}</small>
          </div>

          <div class="footer-note">
            Firmado digitalmente como comprobante interno de pago.
            Este documento puede enviarse al maestro como colilla de pago o constancia.
          </div>
        </div>
      </div>

      <div class="print-actions">
        <button class="btn-close" onclick="window.close()">Cerrar</button>
        <button class="btn-print" onclick="window.print()">Descargar / Guardar PDF</button>
      </div>
    </body>
    </html>
  `);

  receiptWindow.document.close();
}

function bindDeleteTeacherButtons(data) {
  document.querySelectorAll("[data-delete-teacher]").forEach((button) => {
    button.onclick = async () => {
      const teacherId = button.getAttribute("data-delete-teacher");
      const teacher = data.teachers.find((item) => item.id === teacherId);
      if (!teacher || isArchivedTeacher(teacher)) return;

      const confirmed = window.confirm(
        `Se quitará a ${teacher.name} de los maestros activos. Los pagos ya registrados se quedan en el historial y en los reportes. ¿Deseas continuar?`
      );
      if (!confirmed) return;
      if (!confirmDelete()) return;

      data.teachers = archiveTeacherById(data.teachers, teacherId);
      saveData(data);

      const archivedTeacher = data.teachers.find((item) => item.id === teacherId);
      if (!window.eeaVista && archivedTeacher) {
        try {
          await upsertTeacherToSupabase(archivedTeacher);
        } catch (error) {
          console.error(error);
          toast("Quedó quitada en este navegador. Se volverá a guardar en la nube al sincronizar.");
        }
      }

      toast(`${teacher.name} ya no aparece entre los maestros activos. Sus pagos siguen en el historial.`);
      setTimeout(() => window.location.reload(), 300);
    };
  });
}

function ensureTeacherCatalog(data) {
  if (!Array.isArray(data.teachers)) {
    data.teachers = [];
  }

  const names = teacherNamesToImport(data.teachers, data.teacherPayments);
  if (!names.length) return;

  names.forEach((name) => {
    data.teachers.push({
      id: cryptoRandom(),
      name,
      contact: "",
      status: "Activo",
      notes: "Importado desde pagos existentes",
      createdAt: new Date().toISOString()
    });
  });

  saveData(data);
}

function fillTeacherSelect(select, teachers) {
  if (!select) return;

  const activeTeachers = (teachers || []).filter((item) => isActiveTeacher(item));
  select.innerHTML = activeTeachers.length
    ? activeTeachers.map((item) => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`).join("")
    : `<option value="">Primero registra un maestro</option>`;
}

function openTeacherModal(modal, form) {
  if (!modal) return;
  modal.classList.add("is-open");
  document.body.style.overflow = "hidden";
  setTimeout(() => {
    form?.elements["name"]?.focus();
  }, 30);
}

function closeTeacherModal(modal, form) {
  if (!modal) return;
  modal.classList.remove("is-open");
  document.body.style.overflow = "";
  form?.reset();
  if (form?.elements["status"]) {
    form.elements["status"].value = "Activo";
  }
}

function buildTeacherPaymentDescription(teacher, subcategory) {
  const cleanTeacher = teacher || "sin nombre";
  const cleanSubcategory = (subcategory || "pago docente").toLowerCase();
  return `Pago al profesor ${cleanTeacher} por ${cleanSubcategory}`;
}

function renderInvestmentsPage(data) {
  fillSelect("investmentCategorySelect", data.investmentCategories);
  fillSelect("investmentAccountSelect", data.accounts.map((a) => a.name));
  renderTagList("investmentCategoriesList", data.investmentCategories);

  const form = document.getElementById("investmentForm");
  if (!form) return;

  form.date.value = todayValue();

  form.addEventListener("submit", (event) => {
    event.preventDefault();

    const payload = {
      id: cryptoRandom(),
      date: form.elements["date"].value,
      createdAt: new Date().toISOString(),
      concept: form.elements["concept"].value.trim(),
      category: form.elements["category"].value,
      amount: Number(form.elements["amount"].value),
      account: form.elements["account"].value,
      notes: form.elements["notes"].value.trim()
    };

    if (!payload.date || !payload.concept || payload.amount <= 0) {
      toast("Completa correctamente todos los campos de la inversión.");
      return;
    }

    data.investments.unshift(payload);
    saveData(data);
    toast("Inversión guardada correctamente.");
    setTimeout(() => window.location.reload(), 300);
  });

  const categoryForm = document.getElementById("investmentCategoryForm");
  if (categoryForm) {
    categoryForm.addEventListener("submit", (event) => {
      event.preventDefault();

      const name = categoryForm.elements["categoryName"].value.trim().toLowerCase();
      if (!name) return;

      if (!data.investmentCategories.includes(name)) {
        data.investmentCategories.push(name);
        saveData(data);
        toast("Categoría agregada.");
        setTimeout(() => window.location.reload(), 300);
      } else {
        toast("Esa categoría ya existe.");
      }
    });
  }

  const table = document.getElementById("investmentTableBody");
  if (table) {
    table.innerHTML = data.investments.length
      ? data.investments.map((item) => `
        <tr>
          <td>${formatDate(item.date)}</td>
          <td>${escapeHtml(item.concept)}</td>
          <td>${escapeHtml(item.category)}</td>
          <td class="amount-negative">${formatCurrency(item.amount)}</td>
          <td>${escapeHtml(item.account)}</td>
          <td>${escapeHtml(item.notes || "-")}</td>
        </tr>
      `).join("")
      : `<tr><td colspan="6">No hay inversiones registradas.</td></tr>`;
  }

  setText("investmentTotalAmount", formatCurrency(sumBy(data.investments, "amount")));
  setText("investmentTotalCount", String(data.investments.length));
  setText("investmentLastItem", data.investments[0]?.concept || "Sin datos");
}

function renderReportsPage(data) {
  renderAnnualClose(data);
  const startInput = document.getElementById("reportStartDate");
  const endInput = document.getElementById("reportEndDate");
  const applyButton = document.getElementById("applyReportDateBtn");
  const currentMonthButton = document.getElementById("currentMonthReportBtn");
  const downloadButton = document.getElementById("downloadMonthlyReportBtn");

  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const lastClose = annualClosures(data).at(-1);
  const defaultStart = lastClose ? [monthStart, lastClose.year+"-12-26"].sort().at(-1) : monthStart;
  const defaultEnd = [todayValue(), defaultStart].sort().at(-1);

  if (startInput && !startInput.value) startInput.value = defaultStart;
  if (endInput && !endInput.value) endInput.value = defaultEnd;

  function renderSelectedPeriod() {
    const startDate = startInput?.value || defaultStart;
    const endDate = endInput?.value || defaultEnd;

    if (!isValidDateRange(startDate, endDate)) {
      toast("Selecciona un rango de fechas válido.");
      return;
    }

    const metrics = computeMetrics(data);
    const period = computePeriodBreakdown(data, startDate, endDate);
    const studentStats = computeStudentStats(data);

    setText("reportIncome", formatCurrency(period.income));
    setText("reportExpenses", formatCurrency(period.totalExpenses));
    setText("reportBalance", formatCurrency(period.balance));
    setText("reportCaja", formatCurrency(metrics.cajaTotal));
    setText("reportOperationalExpenses", formatCurrency(period.operational));
    setText("reportTeacherExpenses", formatCurrency(period.teachers));
    setText("reportInvestmentExpenses", formatCurrency(period.investments));
    setText("reportNetFlow", formatCurrency(period.balance));

    const comparison = document.getElementById("comparisonBars");
    if (comparison) {
      const maxValue = Math.max(period.income, period.operational, period.teachers, period.investments, period.totalExpenses, 1);
      comparison.innerHTML = `
        <div class="comparison-bar-card"><strong>Ingresos</strong><div class="bar-track"><div class="bar-fill" style="width:${(period.income / maxValue) * 100}%"></div></div><small class="subtle">${formatCurrency(period.income)}</small></div>
        <div class="comparison-bar-card"><strong>Gastos operativos</strong><div class="bar-track"><div class="bar-fill" style="width:${(period.operational / maxValue) * 100}%"></div></div><small class="subtle">${formatCurrency(period.operational)}</small></div>
        <div class="comparison-bar-card"><strong>Pagos a maestros</strong><div class="bar-track"><div class="bar-fill" style="width:${(period.teachers / maxValue) * 100}%"></div></div><small class="subtle">${formatCurrency(period.teachers)}</small></div>
        <div class="comparison-bar-card"><strong>Inversiones</strong><div class="bar-track"><div class="bar-fill" style="width:${(period.investments / maxValue) * 100}%"></div></div><small class="subtle">${formatCurrency(period.investments)}</small></div>`;
    }

    renderExpensePieChart(period);

    const categories = buildCategoryReportForPeriod(data, startDate, endDate);
    const categoryBars = document.getElementById("categoryBars");
    const maxCategory = Math.max(...categories.map((item) => item.amount), 1);
    if (categoryBars) {
      categoryBars.innerHTML = categories.length
        ? categories.map((item) => `<div class="bar-row"><div class="bar-row-head"><strong>${escapeHtml(item.label)}</strong><span>${formatCurrency(item.amount)}</span></div><div class="bar-track"><div class="bar-fill" style="width:${(item.amount / maxCategory) * 100}%"></div></div></div>`).join("")
        : emptyMessage("No hay egresos en el período seleccionado.");
    }

    const summaryTable = document.getElementById("reportSummaryTable");
    if (summaryTable) {
      summaryTable.innerHTML = `
        <tr><td>Período</td><td>${formatDate(startDate)} - ${formatDate(endDate)}</td></tr>
        <tr><td>Ingresos del período</td><td>${formatCurrency(period.income)}</td></tr>
        <tr><td>Gastos operativos del período</td><td>${formatCurrency(period.operational)}</td></tr>
        <tr><td>Pagos a maestros del período</td><td>${formatCurrency(period.teachers)}</td></tr>
        <tr><td>Inversiones del período</td><td>${formatCurrency(period.investments)}</td></tr>
        <tr><td>Total de gastos del período</td><td>${formatCurrency(period.totalExpenses)}</td></tr>
        <tr><td>Balance del período</td><td>${formatCurrency(period.balance)}</td></tr>
        <tr><td>Total en caja</td><td>${formatCurrency(metrics.cajaTotal)}</td></tr>
        <tr><td>Estudiantes activos</td><td>${studentStats.active}</td></tr>
        <tr><td>Al día</td><td>${studentStats.onTime}</td></tr>
        <tr><td>Pendientes</td><td>${studentStats.pending}</td></tr>
        <tr><td>Retrasados</td><td>${studentStats.late}</td></tr>`;
    }
  }

  applyButton?.addEventListener("click", renderSelectedPeriod);
  currentMonthButton?.addEventListener("click", () => {
    if (startInput) startInput.value = defaultStart;
    if (endInput) endInput.value = defaultEnd;
    renderSelectedPeriod();
  });
  downloadButton?.addEventListener("click", () => {
    const startDate = startInput?.value || defaultStart;
    const endDate = endInput?.value || defaultEnd;
    if (!isValidDateRange(startDate, endDate)) {
      toast("Selecciona un rango de fechas válido.");
      return;
    }
    downloadPeriodReport(data, computeStudentStats(data), startDate, endDate);
  });

  renderSelectedPeriod();
}

function renderExpensePieChart(monthly) {
  const pie = document.getElementById("expensePieChart");
  const legend = document.getElementById("expensePieLegend");
  if (!pie || !legend) return;

  const values = [
    { label: "Gastos operativos", value: monthly.operational, color: "#ff8a65" },
    { label: "Pagos a maestros", value: monthly.teachers, color: "#4fc3f7" },
    { label: "Inversiones", value: monthly.investments, color: "#81c784" }
  ];

  const total = values.reduce((sum, item) => sum + item.value, 0);

  if (total <= 0) {
    pie.style.background = "rgba(255,255,255,0.05)";
    legend.innerHTML = emptyMessage("No hay egresos para mostrar este mes.");
    return;
  }

  let currentAngle = 0;
  const segments = values.map((item) => {
    const start = currentAngle;
    const percentage = (item.value / total) * 100;
    currentAngle += percentage;
    return `${item.color} ${start}% ${currentAngle}%`;
  });

  pie.style.background = `conic-gradient(${segments.join(", ")})`;
  pie.style.boxShadow = "inset 0 0 0 18px rgba(7, 17, 31, 0.88), 0 18px 34px rgba(0,0,0,0.25)";

  legend.innerHTML = values.map((item) => `
    <div class="mini-stat-card">
      <span style="display:flex; align-items:center; gap:10px;">
        <span style="width:12px; height:12px; border-radius:50%; background:${item.color}; display:inline-block;"></span>
        ${escapeHtml(item.label)}
      </span>
      <strong>${formatCurrency(item.value)}</strong>
      <small>${total > 0 ? ((item.value / total) * 100).toFixed(1) : 0}% del total de egresos</small>
    </div>
  `).join("");
}

function isDateInRange(dateString, startDate, endDate) {
  if (!dateString || !startDate || !endDate) return false;
  const value = String(dateString).slice(0, 10);
  return value >= startDate && value <= endDate;
}

function isValidDateRange(startDate, endDate) {
  return Boolean(startDate && endDate && startDate <= endDate);
}

function computePeriodBreakdown(data, startDate, endDate) {
  const total = (list) => list
    .filter((item) => isDateInRange(item.date, startDate, endDate))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const income = total(data.incomes);
  const operational = total(data.expenses.filter(item => !isAnnualClose(item)));
  const teachers = total(data.teacherPayments);
  const investments = total(data.investments);
  const totalExpenses = operational + teachers + investments;

  return { income, operational, teachers, investments, totalExpenses, balance: income - totalExpenses };
}

function computeMonthlyBreakdown(data) {
  const month = currentMonth();
  const year = currentYear();

  const income = data.incomes
    .filter((item) => isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const operational = data.expenses
    .filter((item) => !isAnnualClose(item) && isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const teachers = data.teacherPayments
    .filter((item) => isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const investments = data.investments
    .filter((item) => isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const totalExpenses = operational + teachers + investments;
  const balance = income - totalExpenses;

  return {
    income,
    operational,
    teachers,
    investments,
    totalExpenses,
    balance
  };
}

function computeMetrics(data) {
  const lastClose = annualClosures(data).at(-1);
  const active = item => !lastClose || item.date > lastClose.end;
  const totalIncome = sumBy(data.incomes, "amount");
  const totalExpenses =
    sumBy(data.expenses.filter(item => !isAnnualClose(item)), "amount") +
    sumBy(data.teacherPayments, "amount") +
    sumBy(data.investments, "amount");

  const totalBalance = totalIncome - totalExpenses;
  const month = currentMonth();
  const year = currentYear();

  const incomesMonth = data.incomes
    .filter((item) => active(item) && isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const expensesMonth =
    data.expenses.filter((item) => active(item) && !isAnnualClose(item) && isSameMonth(item.date, month, year)).reduce((sum, item) => sum + Number(item.amount || 0), 0) +
    data.teacherPayments.filter((item) => active(item) && isSameMonth(item.date, month, year)).reduce((sum, item) => sum + Number(item.amount || 0), 0) +
    data.investments.filter((item) => active(item) && isSameMonth(item.date, month, year)).reduce((sum, item) => sum + Number(item.amount || 0), 0);

  const balanceMonth = incomesMonth - expensesMonth;
  const cajaTotal = getAccountBalances(data).reduce((sum, item) => sum + item.current, 0);

  return {
    totalIncome,
    totalExpenses,
    totalBalance,
    incomesMonth,
    expensesMonth,
    balanceMonth,
    cajaTotal
  };
}

function computeStudentStats(data) {
  if (typeof computeStudentStatsShared === "function") {
    return computeStudentStatsShared(data);
  }
  return computeStudentStatsLegacy(data);
}

function computeStudentStatsLegacy(data) {
  const activeStudents = data.students.filter((student) => isActiveStudent(student));

  const details = activeStudents.map((student) => {
    const payments = data.incomes
     .filter((income) =>
  String(income.student || "").toLowerCase() ===
    String(student.name || "").toLowerCase() &&
  String(income.category || "Mensualidad").toLowerCase() ===
    "mensualidad"
)
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    const lastPayment = payments[0]?.date || null;
    const paidThisMonth = payments
      .filter((payment) => isSameMonth(payment.date, currentMonth(), currentYear()))
      .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

    const pendingAmount = Math.max(Number(student.monthlyFee || 0) - paidThisMonth, 0);
    const nextDueDate = buildDueDate(student.dueDay);

    let statusPayment = "Pendiente";
    if (pendingAmount <= 0) {
      statusPayment = "Al día";
    } else if (new Date() > nextDueDate) {
      statusPayment = "Retrasado";
    }

    return {
      ...student,
      lastPayment,
      paidThisMonth,
      pendingAmount,
      nextDueDate,
      statusPayment
    };
  });

  return {
    active: activeStudents.length,
    onTime: details.filter((item) => item.statusPayment === "Al día").length,
    pending: details.filter((item) => item.statusPayment === "Pendiente").length,
    late: details.filter((item) => item.statusPayment === "Retrasado").length,
    details: details.sort((a, b) => {
      const order = { "Retrasado": 0, "Pendiente": 1, "Al día": 2 };
      return order[a.statusPayment] - order[b.statusPayment];
    })
  };
}

function getAccountBalances(data) {
  return data.accounts.map((account) => {
    const incomeTotal = data.incomes
      .filter((item) => item.account === account.name)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);

    const expenseTotal = data.expenses
      .filter((item) => item.account === account.name)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);

    const investmentTotal = data.investments
      .filter((item) => item.account === account.name)
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);

    const teacherTotal = account.name === "Banco USD"
      ? sumBy(data.teacherPayments, "amount")
      : 0;

    const current = Number(account.initialBalance || 0) + incomeTotal - expenseTotal - investmentTotal - teacherTotal;
    return { ...account, current };
  });
}

function syncIncomeToStudent(data, income) {
  const foundStudent = data.students.find(
    (student) => student.name.toLowerCase() === income.student.toLowerCase()
  );
  if (!foundStudent) return;
  if (!foundStudent.level && income.level) {
    foundStudent.level = income.level;
  }
}

function buildRecentMovementsWithRunningBalance(data) {
  const initialBalance = data.accounts.reduce(
    (sum, account) => sum + Number(account.initialBalance || 0),
    0
  );

  const entries = [
    ...data.incomes.map((item, index) => ({
      type: "income",
      title: item.student,
      subtitle: `${item.concept} · ${item.account}`,
      amount: Number(item.amount || 0),
      date: item.date,
      createdAt: item.createdAt || buildLegacyTimestamp(item.date, "income", index),
      positive: true
    })),
    ...data.expenses.map((item, index) => ({
      type: "expense",
      title: item.description,
      subtitle: `Gasto · ${item.category} · ${item.account}`,
      amount: Number(item.amount || 0),
      date: item.date,
      createdAt: item.createdAt || buildLegacyTimestamp(item.date, "expense", index),
      positive: false
    })),
    ...data.teacherPayments.map((item, index) => ({
      type: "teacher",
      title: item.teacher,
      subtitle: `${item.subcategory || "Pago a maestro"} · ${item.period}`,
      amount: Number(item.amount || 0),
      date: item.date,
      createdAt: item.createdAt || buildLegacyTimestamp(item.date, "teacher", index),
      positive: false
    })),
    ...data.investments.map((item, index) => ({
      type: "investment",
      title: item.concept,
      subtitle: `Inversión · ${item.category} · ${item.account}`,
      amount: Number(item.amount || 0),
      date: item.date,
      createdAt: item.createdAt || buildLegacyTimestamp(item.date, "investment", index),
      positive: false
    }))
  ];

  const chronological = entries.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  let runningBalance = initialBalance;

  const withBalance = chronological.map((item) => {
    runningBalance += item.positive ? item.amount : -item.amount;
    return {
      ...item,
      balanceAfter: runningBalance,
      dateLabel: formatDate(item.date),
      timeLabel: formatTime(item.createdAt)
    };
  });

  return withBalance.reverse();
}

function buildCategoryReportForPeriod(data, startDate, endDate) {
  const map = {};
  data.expenses.filter((item) => !isAnnualClose(item) && isDateInRange(item.date, startDate, endDate))
    .forEach((item) => addToMap(map, `Gasto: ${capitalize(item.category)}`, item.amount));
  data.investments.filter((item) => isDateInRange(item.date, startDate, endDate))
    .forEach((item) => addToMap(map, `Inversión: ${capitalize(item.category)}`, item.amount));
  const teacherTotal = data.teacherPayments
    .filter((item) => isDateInRange(item.date, startDate, endDate))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
  addToMap(map, "Pagos a maestros", teacherTotal);
  return Object.entries(map).filter(([, amount]) => amount > 0)
    .map(([label, amount]) => ({ label, amount })).sort((a, b) => b.amount - a.amount);
}

function buildCategoryReportFromMonth(data) {
  const month = currentMonth();
  const year = currentYear();
  const map = {};

  data.expenses
    .filter((item) => !isAnnualClose(item) && isSameMonth(item.date, month, year))
    .forEach((item) => addToMap(map, `Gasto: ${capitalize(item.category)}`, item.amount));

  data.investments
    .filter((item) => isSameMonth(item.date, month, year))
    .forEach((item) => addToMap(map, `Inversión: ${capitalize(item.category)}`, item.amount));

  const teacherTotal = data.teacherPayments
    .filter((item) => isSameMonth(item.date, month, year))
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);

  addToMap(map, "Pagos a maestros", teacherTotal);

  return Object.entries(map)
    .filter(([, amount]) => amount > 0)
    .map(([label, amount]) => ({ label, amount }))
    .sort((a, b) => b.amount - a.amount);
}

function summarizeBy(list, field) {
  return list.reduce((acc, item) => {
    acc[item[field]] = (acc[item[field]] || 0) + Number(item.amount || 0);
    return acc;
  }, {});
}

function topCategory(list, field) {
  if (!list.length) return "Sin datos";
  const summary = list.reduce((acc, item) => {
    acc[item[field]] = (acc[item[field]] || 0) + Number(item.amount || 0);
    return acc;
  }, {});
  return Object.entries(summary).sort((a, b) => b[1] - a[1])[0][0];
}

function fillSelect(id, values) {
  const select = document.getElementById(id);
  if (!select) return;
  select.innerHTML = values.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("");
}

function renderTagList(id, items) {
  const container = document.getElementById(id);
  if (!container) return;
  container.innerHTML = items.map((item) => `<div class="tag-item">${escapeHtml(capitalize(item))}</div>`).join("");
}

function ensureStudentDatalist(students) {
  const id = "studentsDatalist";
  let datalist = document.getElementById(id);

  if (!datalist) {
    datalist = document.createElement("datalist");
    datalist.id = id;
    document.body.appendChild(datalist);
  }

  datalist.innerHTML = students
    .filter((student) => isActiveStudent(student))
    .map((student) => `<option value="${escapeHtml(student.name)}"></option>`)
    .join("");

  return id;
}

function buildDueDate(dueDay) {
  const year = currentYear();
  const month = currentMonth();
  const lastDay = new Date(year, month + 1, 0).getDate();
  const safeDay = Math.min(Number(dueDay || 1), lastDay);
  return new Date(year, month, safeDay, 23, 59, 59);
}

function downloadPeriodReport(data, studentStats, startDate, endDate) {
  const incomes = data.incomes.filter((item) => isDateInRange(item.date, startDate, endDate));
  const expenses = data.expenses.filter((item) => !isAnnualClose(item) && isDateInRange(item.date, startDate, endDate));
  const teachers = data.teacherPayments.filter((item) => isDateInRange(item.date, startDate, endDate));
  const investments = data.investments.filter((item) => isDateInRange(item.date, startDate, endDate));
  const enrollments = data.students.filter((item) => {
    const referenceDate = item.enrollmentDate || item.paymentDate || "";
    return isDateInRange(referenceDate, startDate, endDate);
  });
  const period = computePeriodBreakdown(data, startDate, endDate);

  const rows = [
    ["Reporte financiero", `${startDate} a ${endDate}`],
    ["Ingresos del período", period.income],
    ["Gastos operativos del período", period.operational],
    ["Pagos a maestros del período", period.teachers],
    ["Inversiones del período", period.investments],
    ["Total egresos", period.totalExpenses],
    ["Balance del período", period.balance],
    ["Estudiantes activos", studentStats.active],
    ["Al día", studentStats.onTime],
    ["Pendientes", studentStats.pending],
    ["Retrasados", studentStats.late],
    [],
    ["Matriculas"],
    ["Fecha matrícula", "Fecha pago", "Estudiante", "Nivel", "Docente", "Tipo", "Mensualidad USD", "Material C$", "Due date"],
    ...enrollments.map((item) => [item.enrollmentDate || "", item.paymentDate || "", item.name || "", item.level || "", item.assignedTeacher || "", item.studentType === "nino" ? "Niño" : "Adulto", item.monthlyFee || 0, item.materialFee || 0, item.dueDay || ""]),
    [],
    ["Ingresos"],
    ["Fecha", "Estudiante", "Nivel", "Concepto", "Categoría", "Método", "Moneda", "Monto original", "Tasa", "Monto USD", "Cuenta"],
    ...incomes.map((item) => [item.date, item.student, item.level, item.concept, item.category, item.method, item.currency || "USD", item.originalAmount ?? item.amount, item.exchangeRate || 1, item.amount, item.account]),
    [],
    ["Gastos"],
    ["Fecha", "Descripción", "Categoría", "Monto", "Cuenta", "Notas"],
    ...expenses.map((item) => [item.date, item.description, item.category, item.amount, item.account, item.notes || ""]),
    [],
    ["Pagos a maestros"],
    ["Fecha", "Maestro", "Subcategoría", "Descripción", "Moneda", "Monto original", "Tasa", "Monto USD", "Período", "Notas"],
    ...teachers.map((item) => [item.date, item.teacher, item.subcategory || "", item.description || "", item.currency || "USD", item.originalAmount ?? item.amount, item.exchangeRate || 1, item.amount, item.period, item.notes || ""]),
    [],
    ["Inversiones"],
    ["Fecha", "Concepto", "Categoría", "Monto", "Cuenta", "Notas"],
    ...investments.map((item) => [item.date, item.concept, item.category, item.amount, item.account, item.notes || ""])
  ];

  const csv = rows.map((row) => row.map(csvEscape).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `reporte_${sanitizeFileName(startDate)}_a_${sanitizeFileName(endDate)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  toast("Reporte del período descargado.");
}


function updateSidebarCaja(data) {
  const metrics = computeMetrics(data);
  setText("sidebarCaja", formatCurrency(metrics.cajaTotal));
}

function statusBadge(status) {
  const key = {
    "Al día": "ok",
    "Pendiente": "pending",
    "Retrasado": "late",
    "Revisar historial": "review",
    "Activo": "ok",
    "Dropped Off": "muted"
  }[status] || "muted";
  return `<span class="badge badge-${key}">${escapeHtml(status)}</span>`;
}

function renderDashboardCharts(metrics, studentStats) {
  const host = document.getElementById("dashboardCharts");
  if (!host) return;

  const rows = [
    { label: "Ingresos del mes", value: Number(metrics.incomesMonth || 0), className: "" },
    { label: "Egresos del mes", value: Number(metrics.expensesMonth || 0), className: "bar-out" }
  ];
  const max = Math.max(...rows.map((row) => row.value), 1);

  host.innerHTML = `
    ${rows.map((row) => `
      <div class="bar-row">
        <div class="bar-row-head">
          <strong>${row.label}</strong>
          <span>${formatCurrency(row.value)}</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill ${row.className}" style="width:${Math.max(row.value > 0 ? 6 : 0, (row.value / max) * 100)}%"></div>
        </div>
      </div>
    `).join("")}
    <div class="mini-stat-card">
      <span>Balance del mes</span>
      <strong class="${metrics.balanceMonth >= 0 ? "amount-positive" : "amount-negative"}">${formatCurrency(metrics.balanceMonth)}</strong>
    </div>
    <div class="status-split">
      ${statusBadge("Al día")} <span>${studentStats.onTime}</span>
      ${statusBadge("Pendiente")} <span>${studentStats.pending}</span>
      ${statusBadge("Retrasado")} <span>${studentStats.late}</span>
    </div>
  `;
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2
  }).format(Number(value || 0));
}

function formatOriginalCurrency(value, currency) {
  if (currency === "NIO") {
    return new Intl.NumberFormat("es-NI", {
      style: "currency",
      currency: "NIO",
      maximumFractionDigits: 2
    }).format(Number(value || 0));
  }
  return formatCurrency(value);
}

function formatDate(dateString) {
  if (!dateString) return "-";
  return new Date(`${dateString}T00:00:00`).toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatTime(isoString) {
  if (!isoString) return "--:--";
  return new Date(isoString).toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDueDate(date) {
  if (!date) return "-";
  return date.toLocaleDateString("es-MX", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function sumBy(list, field) {
  return list.reduce((sum, item) => sum + Number(item[field] || 0), 0);
}

function currentMonth() {
  return new Date().getMonth();
}

function currentYear() {
  return new Date().getFullYear();
}

function todayValue() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function sanitizeFileName(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function isSameMonth(dateString, month, year) {
  if (!dateString) return false;
  const date = new Date(`${dateString}T00:00:00`);
  return !Number.isNaN(date.getTime()) && date.getMonth() === month && date.getFullYear() === year;
}

function capitalize(text) {
  if (!text) return "";
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function addToMap(map, key, value) {
  map[key] = (map[key] || 0) + Number(value || 0);
}

function csvEscape(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function emptyMessage(message) {
  return `<div class="mini-stat-card"><span>${escapeHtml(message)}</span></div>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toast(message) {
  const existing = document.querySelector(".toast");
  if (existing) existing.remove();

  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  document.body.appendChild(node);

  setTimeout(() => node.remove(), 2200);
}

function cryptoRandom() {
  return Math.random().toString(36).slice(2, 10);
}

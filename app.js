/* ==========================================================================
   MES DEKOR — Finans & İş Takip Paneli
   Supabase Auth + Postgres RLS + Realtime + Storage + SheetJS Export
   ========================================================================== */

(() => {
  "use strict";

  const SUPABASE_URL = "https://qodwudccwxqlbesobbha.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_M18lLxR7xjhyjOc532NIWw_CiKatOoI";

  const EXPENSE_CATEGORIES = [
    "Malzeme & Hammadde",
    "Atölye & Üretim",
    "Montaj & İşçilik",
    "Nakliye & Yakıt",
    "Pazarlama & Reklam",
    "Dijital / Web & Domain",
    "Kuruluş & Demirbaş",
    "Kira & Faturalar",
    "Diğer Gider",
  ];

  const INCOME_CATEGORIES = [
    "Proje Tahsilatı",
    "Kapora / Avans",
    "Ürün Satışı",
    "Sermaye Girişi",
    "Diğer Gelir",
  ];

  const PROJECT_TYPES = [
    "Villa",
    "Restoran & Kafe",
    "Site & Rezidans",
    "Ofis & Klinik",
    "Otel & Lobi",
    "Özel Saksı / Ürün",
    "Diğer",
  ];

  const WORK_STATUSES = ["Teklif", "Devam Ediyor", "Tamamlandı", "İptal"];
  const PAYMENT_METHODS = ["Belirtilmedi", "Havale / EFT", "Nakit", "Kredi Kartı", "Şirket Kartı"];
  const VAT_STATUSES = ["Belirtilmedi", "KDV Dahil", "KDV Hariç", "Faturasız"];

  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
    },
  });

  const state = {
    session: null,
    me: null,
    activeTab: "overview",
    partners: [],
    projects: [],
    transactions: [],
    transfers: [],
    goals: [],
    realtimeChannel: null,
    refreshTimer: null,
    filters: {
      search: "",
      type: "all",
      category: "all",
      projectId: "all",
      partnerId: "all",
      approval: "approved",
    },
    projectFilterStatus: "all",
  };

  // ==================== HELPERS ====================
  const $ = (sel) => document.querySelector(sel);

  function esc(val) {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTL(num, showSign = false) {
    const n = Number(num) || 0;
    const absStr = new Intl.NumberFormat("tr-TR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(n));
    if (n < -0.005) return `-${absStr} ₺`;
    if (showSign && n > 0.005) return `+${absStr} ₺`;
    return `${absStr} ₺`;
  }

  function formatDate(iso) {
    if (!iso) return "—";
    const s = String(iso).slice(0, 10);
    const parts = s.split("-");
    if (parts.length !== 3) return s;
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }

  function todayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function initials(name) {
    return (name || "MD")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join("");
  }

  function isAdmin() {
    return state.me && state.me.role === "admin";
  }

  function partnerById(id) {
    return state.partners.find((p) => Number(p.id) === Number(id)) || null;
  }

  function projectById(id) {
    return state.projects.find((p) => Number(p.id) === Number(id)) || null;
  }

  function showToast(msg, kind = "info") {
    const stack = $("#toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind === "error" ? "is-error" : kind === "success" ? "is-success" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  function openModal(html) {
    $("#modalBox").innerHTML = html;
    $("#modalBackdrop").classList.remove("hidden");
    const closeBtn = $("#modalBox [data-close-modal]");
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
  }

  function closeModal() {
    $("#modalBackdrop").classList.add("hidden");
    $("#modalBox").innerHTML = "";
  }

  // ==================== FINANCIAL ENGINE ====================
  function computeMetrics() {
    const approvedTxns = state.transactions.filter((t) => t.approval_status === "approved");
    const approvedProjects = state.projects.filter((p) => p.approval_status === "approved");
    const approvedTransfers = state.transfers.filter((tr) => tr.approval_status === "approved");

    let totalIncome = 0;
    let totalExpense = 0;
    const expenseByCategory = {};
    const incomeByCategory = {};
    const projectStats = new Map();

    for (const p of approvedProjects) {
      projectStats.set(Number(p.id), {
        project: p,
        contract: Number(p.contract_amount) || 0,
        income: 0,
        expense: 0,
        receivable: 0,
        netProfit: 0,
        projectedProfit: 0,
      });
    }

    for (const t of approvedTxns) {
      const amt = Number(t.amount) || 0;
      if (t.txn_type === "Gelir") {
        totalIncome += amt;
        incomeByCategory[t.category] = (incomeByCategory[t.category] || 0) + amt;
        if (t.project_id && projectStats.has(Number(t.project_id))) {
          projectStats.get(Number(t.project_id)).income += amt;
        }
      } else {
        totalExpense += amt;
        expenseByCategory[t.category] = (expenseByCategory[t.category] || 0) + amt;
        if (t.project_id && projectStats.has(Number(t.project_id))) {
          projectStats.get(Number(t.project_id)).expense += amt;
        }
      }
    }

    let totalContractRevenue = 0;
    let totalReceivable = 0;
    for (const st of projectStats.values()) {
      st.receivable = Math.max(0, st.contract - st.income);
      st.netProfit = st.income - st.expense;
      st.projectedProfit = st.contract - st.expense;
      if (st.project.work_status !== "İptal") {
        totalContractRevenue += st.contract;
        totalReceivable += st.receivable;
      }
    }

    const netProfit = totalIncome - totalExpense;
    const profitMargin = totalIncome > 0 ? (netProfit / totalIncome) * 100 : 0;

    // 3-Partner Accounting & Equalization (Mahsuplaşma)
    const activePartners = state.partners.filter((p) => p.is_active);
    const totalShareWeight = activePartners.reduce((acc, p) => acc + (Number(p.share_percent) || 0), 0) || 100;

    const partnerStats = state.partners.map((p) => {
      const pid = Number(p.id);
      let paidExpense = 0;
      let collectedIncome = 0;
      let txnCount = 0;
      for (const t of approvedTxns) {
        if (Number(t.partner_id) === pid) {
          txnCount += 1;
          if (t.txn_type === "Gider") paidExpense += Number(t.amount) || 0;
          else collectedIncome += Number(t.amount) || 0;
        }
      }
      let transfersOut = 0;
      let transfersIn = 0;
      for (const tr of approvedTransfers) {
        if (Number(tr.from_partner_id) === pid) transfersOut += Number(tr.amount) || 0;
        if (Number(tr.to_partner_id) === pid) transfersIn += Number(tr.amount) || 0;
      }
      const shareRatio = p.is_active ? (Number(p.share_percent) || 0) / totalShareWeight : 0;
      const netContribution = paidExpense - collectedIncome + transfersOut - transfersIn;
      return {
        partner: p,
        shareRatio,
        paidExpense,
        collectedIncome,
        transfersOut,
        transfersIn,
        txnCount,
        netContribution,
        expectedContribution: 0,
        balance: 0,
        profitShare: netProfit * shareRatio,
      };
    });

    const totalPartnerContribution = partnerStats.reduce((acc, ps) => acc + ps.netContribution, 0);
    for (const ps of partnerStats) {
      ps.expectedContribution = totalPartnerContribution * ps.shareRatio;
      ps.balance = ps.netContribution - ps.expectedContribution;
    }

    // Minimal settlement transfer suggestions
    const creditors = partnerStats
      .filter((ps) => ps.balance > 0.5)
      .map((ps) => ({ partner: ps.partner, amount: ps.balance }))
      .sort((a, b) => b.amount - a.amount);
    const debtors = partnerStats
      .filter((ps) => ps.balance < -0.5)
      .map((ps) => ({ partner: ps.partner, amount: Math.abs(ps.balance) }))
      .sort((a, b) => b.amount - a.amount);

    const settlements = [];
    let ci = 0;
    let di = 0;
    while (ci < creditors.length && di < debtors.length) {
      const amt = Math.min(creditors[ci].amount, debtors[di].amount);
      if (amt > 0.5) {
        settlements.push({
          from: debtors[di].partner,
          to: creditors[ci].partner,
          amount: Math.round(amt * 100) / 100,
        });
      }
      creditors[ci].amount -= amt;
      debtors[di].amount -= amt;
      if (creditors[ci].amount <= 0.5) ci++;
      if (debtors[di].amount <= 0.5) di++;
    }

    // Pending items
    const pendingTxns = state.transactions.filter((t) => t.approval_status === "pending");
    const pendingProjects = state.projects.filter((p) => p.approval_status === "pending");
    const pendingTransfers = state.transfers.filter((tr) => tr.approval_status === "pending");
    const pendingCount = pendingTxns.length + pendingProjects.length + pendingTransfers.length;

    return {
      approvedTxns,
      approvedProjects,
      approvedTransfers,
      totalIncome,
      totalExpense,
      netProfit,
      profitMargin,
      totalContractRevenue,
      totalReceivable,
      expenseByCategory,
      incomeByCategory,
      projectStats,
      partnerStats,
      totalPartnerContribution,
      settlements,
      pendingTxns,
      pendingProjects,
      pendingTransfers,
      pendingCount,
    };
  }

  // ==================== DATA LOADING & REALTIME ====================
  async function loadAllData() {
    const [pRes, prRes, tRes, trRes, gRes] = await Promise.all([
      db.from("partners").select("*").order("id", { ascending: true }),
      db.from("projects").select("*").order("created_at", { ascending: false }),
      db.from("transactions").select("*").order("txn_date", { ascending: false }).order("id", { ascending: false }),
      db.from("partner_transfers").select("*").order("transfer_date", { ascending: false }).order("id", { ascending: false }),
      db.from("company_goals").select("*").eq("is_active", true).order("id", { ascending: true }),
    ]);

    if (pRes.error) throw pRes.error;
    if (prRes.error) throw prRes.error;
    if (tRes.error) throw tRes.error;
    if (trRes.error) throw trRes.error;
    if (gRes.error) throw gRes.error;

    state.partners = pRes.data || [];
    state.projects = prRes.data || [];
    state.transactions = tRes.data || [];
    state.transfers = trRes.data || [];
    state.goals = gRes.data || [];

    state.me = state.partners.find((p) => p.user_id === state.session.user.id && p.is_active) || null;
    if (!state.me) {
      await db.auth.signOut();
      throw new Error("Bu e-posta adresi aktif MES DEKOR ortak listesinde bulunamadı.");
    }

    renderChrome();
    renderActiveTab();
  }

  function scheduleRefresh() {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(() => {
      loadAllData().catch((err) => console.error("Realtime refresh error:", err));
    }, 350);
  }

  function subscribeRealtime() {
    if (state.realtimeChannel) {
      db.removeChannel(state.realtimeChannel);
    }
    state.realtimeChannel = db
      .channel("mes-dekor-finans-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "transactions" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "projects" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "partner_transfers" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "partners" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "company_goals" }, scheduleRefresh)
      .subscribe();
  }

  // ==================== HEADER & NAV CHROME ====================
  function renderChrome() {
    const m = computeMetrics();
    $("#userAvatar").textContent = initials(state.me.full_name);
    $("#userNameText").textContent = state.me.full_name.split(" ").slice(0, 2).join(" ");
    $("#userRoleChip").textContent = isAdmin() ? "Yönetici" : "Ortak";

    $("#tabProjectsCount").textContent = m.approvedProjects.length;
    $("#tabLedgerCount").textContent = m.approvedTxns.length;

    const appLabel = isAdmin() ? "Onay Kuyruğu" : "Gönderdiklerim";
    $("#tabApprovalsLabel").textContent = appLabel;

    const tabAppCount = $("#tabApprovalsCount");
    tabAppCount.textContent = m.pendingCount;
    tabAppCount.classList.toggle("is-alert", m.pendingCount > 0);

    const headerPendingBtn = $("#headerPendingBtn");
    const mobileDot = $("#mobilePendingDot");
    if (m.pendingCount > 0) {
      headerPendingBtn.classList.remove("hidden");
      $("#headerPendingCount").textContent = m.pendingCount;
      mobileDot.classList.remove("hidden");
      mobileDot.textContent = m.pendingCount;
    } else {
      headerPendingBtn.classList.add("hidden");
      mobileDot.classList.add("hidden");
    }

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.tab === state.activeTab);
    });
  }

  function setTab(tab) {
    state.activeTab = tab;
    renderChrome();
    renderActiveTab();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function renderActiveTab() {
    const main = $("#appMain");
    const m = computeMetrics();
    if (state.activeTab === "overview") main.innerHTML = renderOverviewTab(m);
    else if (state.activeTab === "projects") main.innerHTML = renderProjectsTab(m);
    else if (state.activeTab === "ledger") main.innerHTML = renderLedgerTab(m);
    else if (state.activeTab === "partners") main.innerHTML = renderPartnersTab(m);
    else if (state.activeTab === "approvals") main.innerHTML = renderApprovalsTab(m);
    bindTabEvents();
  }

  // ==================== GOAL BAR RENDERER ====================
  function renderGoalStrip(m) {
    if (!state.goals.length) {
      return isAdmin()
        ? `<div class="goal-strip" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <span style="font-size:0.86rem;color:var(--ink-sec);">Henüz aktif bir hedef tanımlanmadı.</span>
            <button type="button" class="btn btn-outline btn-sm" data-edit-goal="new">+ Hedef Ekle</button>
          </div>`
        : "";
    }

    const metricLabels = {
      net_profit: "Net Kâr",
      total_income: "Toplam Ciro",
      contract_revenue: "Anlaşmalı Ciro",
      manual: "Biriken Tutar",
    };

    return state.goals.map((g) => {
      const target = Number(g.target_amount) || 1;
      let rawVal = 0;
      if (g.metric_type === "total_income") rawVal = m.totalIncome;
      else if (g.metric_type === "contract_revenue") rawVal = m.totalContractRevenue;
      else if (g.metric_type === "manual") rawVal = Number(g.manual_amount) || 0;
      else rawVal = m.netProfit;

      const progressVal = Math.max(0, rawVal);
      const pct = Math.min(100, (progressVal / target) * 100);
      const remaining = Math.max(0, target - progressVal);
      const isComplete = progressVal >= target;

      let deadlineHtml = "";
      let dailyPaceHtml = "";
      if (g.deadline) {
        const now = new Date();
        const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
        const parts = String(g.deadline).slice(0, 10).split("-").map(Number);
        const dlUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
        const daysLeft = Math.ceil((dlUtc - todayUtc) / 86400000);
        const urgent = !isComplete && daysLeft <= 14;
        const daysText = isComplete
          ? "Hedef Tamamlandı"
          : daysLeft > 0
          ? `${daysLeft} gün kaldı`
          : daysLeft === 0
          ? "Bugün son gün"
          : `${Math.abs(daysLeft)} gün geçti`;
        deadlineHtml = `<span class="goal-deadline ${urgent ? "is-urgent" : ""}">Son gün: ${formatDate(g.deadline)} · ${daysText}</span>`;
        if (!isComplete && daysLeft > 0) {
          const perDay = remaining / daysLeft;
          dailyPaceHtml = `<span>Günlük tempo: <strong class="num">~${formatTL(perDay)} / gün</strong></span>`;
        }
      }

      return `<section class="goal-strip ${isComplete ? "is-complete" : ""}" aria-label="Hedef takip çubuğu">
        <div class="goal-top">
          <div class="goal-title-group">
            <span class="badge ${isComplete ? "badge-profit" : "badge-pine"}">Hedef</span>
            <span class="goal-title">${esc(g.title)}</span>
            <span class="badge badge-neutral">${metricLabels[g.metric_type] || "Net Kâr"}</span>
          </div>
          <div class="goal-right-group">
            ${deadlineHtml}
            ${isAdmin() ? `<button type="button" class="icon-btn" data-edit-goal="${g.id}">Düzenle</button>` : ""}
          </div>
        </div>
        <div class="goal-bar-row">
          <div class="goal-track">
            <div class="goal-fill" style="width:${pct > 0 ? Math.max(2, pct) : 0}%"></div>
          </div>
          <div class="goal-pct num">%${pct.toFixed(1)}</div>
        </div>
        <div class="goal-meta">
          <div class="goal-meta-grid" style="display:flex;gap:16px;flex-wrap:wrap;">
            <span class="goal-meta-cell">Mevcut (${metricLabels[g.metric_type] || "Net Kâr"}) <strong class="num">${formatTL(rawVal)}</strong></span>
            <span class="goal-meta-cell">Hedef <strong class="num">${formatTL(target)}</strong></span>
            <span class="goal-meta-cell">Kalan <strong class="num">${formatTL(remaining)}</strong></span>
          </div>
          ${dailyPaceHtml}
        </div>
      </section>`;
    }).join("");
  }

  // ==================== TAB 1: ÖZET ====================
  function renderOverviewTab(m) {
    const expEntries = Object.entries(m.expenseByCategory).sort((a, b) => b[1] - a[1]);
    const incEntries = Object.entries(m.incomeByCategory).sort((a, b) => b[1] - a[1]);
    const recentTxns = m.approvedTxns.slice(0, 7);

    const pendingBanner = m.pendingCount > 0
      ? `<div class="banner-info" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <span><strong>${m.pendingCount} kayıt onay bekliyor.</strong> ${
            isAdmin()
              ? "Onaylanana kadar aşağıdaki ciro, gider ve kâr rakamlarına dahil edilmez."
              : "Yönetici onayından geçtikten sonra ana hesaplara yansıyacaktır."
          }</span>
          <button type="button" class="btn btn-brass btn-sm" data-goto-tab="approvals">${isAdmin() ? "Onay Kuyruğunu Aç" : "Durumu Gör"}</button>
        </div>`
      : "";

    const expBars = expEntries.length
      ? expEntries.map(([cat, amt]) => {
          const pct = m.totalExpense > 0 ? (amt / m.totalExpense) * 100 : 0;
          return `<div>
            <div class="bar-row-top">
              <span class="bar-label">${esc(cat)}</span>
              <span class="bar-amount num">${formatTL(amt)} <span style="font-weight:500;color:var(--ink-muted);font-size:0.78rem;">(%${pct.toFixed(1)})</span></span>
            </div>
            <div class="bar-track"><div class="bar-fill is-expense" style="width:${Math.max(2, pct)}%"></div></div>
          </div>`;
        }).join("")
      : `<p class="panel-head-sub">Henüz onaylı gider kaydı yok.</p>`;

    const incBars = incEntries.length
      ? `<div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--line-soft);">
          <div style="font-size:0.84rem;font-weight:700;color:var(--profit);margin-bottom:10px;">Gelir Dağılımı</div>
          <div class="bar-list">
            ${incEntries.map(([cat, amt]) => {
              const pct = m.totalIncome > 0 ? (amt / m.totalIncome) * 100 : 0;
              return `<div>
                <div class="bar-row-top">
                  <span class="bar-label">${esc(cat)}</span>
                  <span class="bar-amount num">${formatTL(amt)} <span style="font-weight:500;color:var(--ink-muted);font-size:0.78rem;">(%${pct.toFixed(1)})</span></span>
                </div>
                <div class="bar-track"><div class="bar-fill is-profit" style="width:${Math.max(2, pct)}%"></div></div>
              </div>`;
            }).join("")}
          </div>
        </div>`
      : "";

    const partnerMiniRows = m.partnerStats.map((ps) => {
      const balCls = ps.balance > 0.5 ? "badge-profit" : ps.balance < -0.5 ? "badge-expense" : "badge-neutral";
      const balLbl = ps.balance > 0.5 ? "Alacaklı" : ps.balance < -0.5 ? "Eksik" : "Dengede";
      return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--line-soft);">
        <div>
          <div class="cell-main">${esc(ps.partner.full_name)}</div>
          <div class="cell-sub">${esc(ps.partner.title)} · Ödenen: <span class="num">${formatTL(ps.paidExpense)}</span></div>
        </div>
        <div style="text-align:right;">
          <div class="num" style="font-weight:700;font-size:0.94rem;">${formatTL(ps.balance, true)}</div>
          <span class="badge ${balCls}">${balLbl}</span>
        </div>
      </div>`;
    }).join("");

    const recentRows = recentTxns.length
      ? recentTxns.map((t) => {
          const p = partnerById(t.partner_id);
          const pr = projectById(t.project_id);
          const isGelir = t.txn_type === "Gelir";
          return `<tr>
            <td class="num">${formatDate(t.txn_date)}</td>
            <td>
              <div class="cell-main">${esc(t.description)}</div>
              <div class="cell-sub">${esc(t.category)}${pr ? ` · ${esc(pr.name)}` : ""}</div>
            </td>
            <td>${p ? esc(p.full_name) : "Şirket Kasası"}</td>
            <td class="ta-right num" style="font-weight:700;color:${isGelir ? "var(--profit)" : "var(--expense)"};">
              ${isGelir ? "+" : "-"}${formatTL(t.amount)}
            </td>
          </tr>`;
        }).join("")
      : `<tr><td colspan="4" class="ta-center" style="padding:28px;color:var(--ink-muted);">Henüz onaylı hareket bulunmuyor.</td></tr>`;

    const recentMobileCards = recentTxns.length
      ? recentTxns.map((t) => {
          const p = partnerById(t.partner_id);
          const pr = projectById(t.project_id);
          const isGelir = t.txn_type === "Gelir";
          return `<div class="m-txn-card">
            <div class="m-txn-top">
              <div class="m-txn-title">${esc(t.description)}</div>
              <div class="m-txn-amount num" style="color:${isGelir ? "var(--profit)" : "var(--expense)"};">${isGelir ? "+" : "-"}${formatTL(t.amount)}</div>
            </div>
            <div class="m-txn-meta">
              <span>${formatDate(t.txn_date)}</span>
              <span>·</span>
              <span>${esc(t.category)}</span>
              <span>·</span>
              <span>${p ? esc(p.full_name) : "Şirket Kasası"}</span>
              ${pr ? `<span>· ${esc(pr.name)}</span>` : ""}
            </div>
          </div>`;
        }).join("")
      : `<div style="padding:24px;text-align:center;color:var(--ink-muted);font-size:0.86rem;">Henüz onaylı hareket bulunmuyor.</div>`;

    return `
      <div class="section-header">
        <div>
          <h1>Genel Finans Özeti</h1>
          <p>Onaylanmış tüm ciro, gider, proje ve ortaklık bakiyelerinin canlı görünümü.</p>
        </div>
        <div class="section-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" data-open-project-modal="new">+ Yeni İş / Proje</button>
          <button type="button" class="btn btn-primary btn-sm" data-open-txn-modal="new">+ Gelir / Gider Ekle</button>
        </div>
      </div>

      ${pendingBanner}

      ${renderGoalStrip(m)}

      <section class="ledger-strip" aria-label="Temel finansal göstergeler">
        <div class="ledger-metric is-focal">
          <div class="metric-label">Net Kâr (Nakit)</div>
          <div class="metric-value num">${formatTL(m.netProfit, true)}</div>
          <div class="metric-sub">${
            m.totalIncome > 0
              ? `Kâr marjı %${m.profitMargin.toFixed(1)} · Ortak başı ${formatTL(m.netProfit / Math.max(1, state.partners.filter(p=>p.is_active).length))}`
              : "İlk proje tahsilatı girildiğinde kâr marjı burada hesaplanır"
          }</div>
        </div>
        <div class="ledger-metric">
          <div class="metric-label">Toplam Ciro / Tahsilat</div>
          <div class="metric-value num is-profit">${formatTL(m.totalIncome)}</div>
          <div class="metric-sub">Anlaşmalı ciro: <strong class="num">${formatTL(m.totalContractRevenue)}</strong></div>
        </div>
        <div class="ledger-metric">
          <div class="metric-label">Toplam Gider</div>
          <div class="metric-value num is-expense">${formatTL(m.totalExpense)}</div>
          <div class="metric-sub">${m.approvedTxns.filter(t => t.txn_type === "Gider").length} onaylı gider kalemi</div>
        </div>
        <div class="ledger-metric">
          <div class="metric-label">Bekleyen Alacak</div>
          <div class="metric-value num">${formatTL(m.totalReceivable)}</div>
          <div class="metric-sub">${m.approvedProjects.filter(p => p.work_status !== "İptal").length} aktif/tamamlanan proje</div>
        </div>
      </section>

      <div class="overview-grid">
        <div class="stack-20">
          <section class="panel">
            <div class="panel-head">
              <h2>Son Onaylı Hareketler</h2>
              <button type="button" class="btn btn-outline btn-sm" data-goto-tab="ledger">Tümünü Gör</button>
            </div>
            <div class="table-wrap desktop-only-table">
              <table class="ledger-table">
                <thead>
                  <tr>
                    <th>Tarih</th>
                    <th>Açıklama</th>
                    <th>Ödeyen / Tahsil</th>
                    <th class="ta-right">Tutar</th>
                  </tr>
                </thead>
                <tbody>${recentRows}</tbody>
              </table>
            </div>
            <div class="mobile-card-list">${recentMobileCards}</div>
          </section>

          <section class="panel">
            <div class="panel-head">
              <h2>Kategori Dağılımı</h2>
              <span class="panel-head-sub">Sadece onaylı kayıtlar</span>
            </div>
            <div class="panel-body">
              <div class="bar-list">${expBars}</div>
              ${incBars}
            </div>
          </section>
        </div>

        <div class="stack-20">
          <section class="panel">
            <div class="panel-head">
              <h2>3 Ortak Anlık Denge</h2>
              <button type="button" class="btn btn-outline btn-sm" data-goto-tab="partners">Detay</button>
            </div>
            <div class="panel-body" style="padding-top:6px;padding-bottom:10px;">
              ${partnerMiniRows}
              <div style="margin-top:12px;font-size:0.8rem;color:var(--ink-muted);">
                Eşit 1/3 pay gereği kişi başı düşen katkı: <strong class="num" style="color:var(--ink);">${formatTL(m.totalPartnerContribution / 3)}</strong>
              </div>
            </div>
          </section>

          ${m.settlements.length ? `
          <section class="settlement-box" style="margin-bottom:0;">
            <h3>Hızlı Mahsuplaşma Özeti</h3>
            <ul class="settlement-list">
              ${m.settlements.map((s) => `
                <li class="settlement-item">
                  <span><strong>${esc(s.from.full_name)}</strong> → <strong>${esc(s.to.full_name)}</strong></span>
                  <strong class="num" style="color:var(--pine);">${formatTL(s.amount)}</strong>
                </li>
              `).join("")}
            </ul>
          </section>` : ""}
        </div>
      </div>
    `;
  }

  // ==================== TAB 2: YAPILAN İŞLER / PROJELER ====================
  function renderProjectsTab(m) {
    const list = m.approvedProjects.filter((p) =>
      state.projectFilterStatus === "all" ? true : p.work_status === state.projectFilterStatus
    );

    const cards = list.length
      ? `<div class="projects-list">
          ${list.map((p) => {
            const st = m.projectStats.get(Number(p.id));
            const statusCls = p.work_status === "Tamamlandı"
              ? "badge-profit"
              : p.work_status === "Devam Ediyor"
              ? "badge-pine"
              : p.work_status === "İptal"
              ? "badge-expense"
              : "badge-pending";
            return `<article class="project-card">
              <div class="project-head">
                <div>
                  <div class="project-code">${esc(p.code)} · ${esc(p.project_type)}</div>
                  <h3 class="project-title">${esc(p.name)}</h3>
                  <div class="project-meta">${p.customer_name ? `Müşteri: ${esc(p.customer_name)} · ` : ""}Başlangıç: ${formatDate(p.start_date)}${p.completion_date ? ` · Teslim: ${formatDate(p.completion_date)}` : ""}</div>
                </div>
                <span class="badge ${statusCls}">${esc(p.work_status)}</span>
              </div>

              <div class="project-metrics">
                <div>
                  <div class="pm-lbl">Anlaşma / Ciro</div>
                  <div class="pm-val num">${formatTL(st.contract)}</div>
                </div>
                <div>
                  <div class="pm-lbl">Tahsil Edilen</div>
                  <div class="pm-val num" style="color:var(--profit);">${formatTL(st.income)}</div>
                </div>
                <div>
                  <div class="pm-lbl">Proje Gideri</div>
                  <div class="pm-val num" style="color:var(--expense);">${formatTL(st.expense)}</div>
                </div>
                <div>
                  <div class="pm-lbl">Net Kâr</div>
                  <div class="pm-val num" style="color:${st.netProfit >= 0 ? "var(--profit)" : "var(--expense)"};">${formatTL(st.netProfit, true)}</div>
                </div>
              </div>

              ${p.notes ? `<div style="font-size:0.83rem;color:var(--ink-sec);">${esc(p.notes)}</div>` : ""}

              <div class="project-foot">
                <span style="font-size:0.82rem;color:var(--ink-muted);">
                  Kalan Alacak: <strong class="num" style="color:${st.receivable > 0 ? "var(--warn)" : "var(--profit)"};">${formatTL(st.receivable)}</strong>
                </span>
                <div class="row-actions">
                  <button type="button" class="icon-btn" data-project-add-txn="${p.id}" data-txn-type="Gelir">+ Tahsilat</button>
                  <button type="button" class="icon-btn" data-project-add-txn="${p.id}" data-txn-type="Gider">+ Gider</button>
                  ${isAdmin() ? `<button type="button" class="icon-btn" data-edit-project="${p.id}">Düzenle</button>` : ""}
                  ${isAdmin() ? `<button type="button" class="icon-btn is-danger" data-delete-project="${p.id}">Sil</button>` : ""}
                </div>
              </div>
            </article>`;
          }).join("")}
        </div>`
      : `<div class="panel">
          <div class="empty-state">
            <h3>Henüz onaylı iş / proje kaydı yok</h3>
            <p>İlk villa, kafe, restoran veya özel saksı işinizi eklediğinizde anlaşma tutarı, tahsilat, maliyet ve proje net kârı burada otomatik hesaplanır.</p>
            <button type="button" class="btn btn-primary" data-open-project-modal="new">+ İlk İşi Ekle</button>
          </div>
        </div>`;

    return `
      <div class="section-header">
        <div>
          <h1>Yapılan İşler &amp; Proje Kârlılığı</h1>
          <p>Her projenin cirosu, tahsil edilen tutarı, kalan alacağı ve maliyeti tek ekranda.</p>
        </div>
        <div class="section-actions-single">
          <button type="button" class="btn btn-primary btn-sm" data-open-project-modal="new">+ Yeni İş / Proje</button>
        </div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
        ${["all", ...WORK_STATUSES].map((st) => `
          <button type="button" class="btn btn-sm ${state.projectFilterStatus === st ? "btn-primary" : "btn-outline"}" data-project-status-filter="${st}">
            ${st === "all" ? "Tümü" : st}
          </button>
        `).join("")}
      </div>

      ${cards}
    `;
  }

  // ==================== TAB 3: GELİR & GİDER TABLOSU ====================
  function renderLedgerTab() {
    const f = state.filters;
    const allCats = [...new Set([...EXPENSE_CATEGORIES, ...INCOME_CATEGORIES, ...state.transactions.map((t) => t.category)])];

    const filtered = state.transactions.filter((t) => {
      if (f.approval !== "all" && t.approval_status !== f.approval) return false;
      if (f.type !== "all" && t.txn_type !== f.type) return false;
      if (f.category !== "all" && t.category !== f.category) return false;
      if (f.projectId !== "all") {
        if (f.projectId === "none" && t.project_id !== null) return false;
        if (f.projectId !== "none" && Number(t.project_id) !== Number(f.projectId)) return false;
      }
      if (f.partnerId !== "all") {
        if (f.partnerId === "company" && t.partner_id !== null) return false;
        if (f.partnerId !== "company" && Number(t.partner_id) !== Number(f.partnerId)) return false;
      }
      if (f.search.trim()) {
        const q = f.search.trim().toLocaleLowerCase("tr-TR");
        const hay = `${t.code} ${t.description} ${t.category} ${t.counterparty} ${t.notes}`.toLocaleLowerCase("tr-TR");
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sumGelir = filtered.filter((t) => t.txn_type === "Gelir").reduce((a, t) => a + Number(t.amount), 0);
    const sumGider = filtered.filter((t) => t.txn_type === "Gider").reduce((a, t) => a + Number(t.amount), 0);

    const rows = filtered.length
      ? filtered.map((t) => {
          const p = partnerById(t.partner_id);
          const pr = projectById(t.project_id);
          const isGelir = t.txn_type === "Gelir";
          const statusBadge = t.approval_status === "approved"
            ? ""
            : t.approval_status === "pending"
            ? `<span class="badge badge-pending">Onay Bekliyor</span>`
            : `<span class="badge badge-expense">Reddedildi</span>`;
          return `<tr>
            <td class="num" style="white-space:nowrap;">
              <div class="cell-main">${formatDate(t.txn_date)}</div>
              <div class="cell-sub">${esc(t.code)}</div>
            </td>
            <td>
              <span class="badge ${isGelir ? "badge-profit" : "badge-expense"}">${esc(t.txn_type)}</span>
              ${statusBadge}
            </td>
            <td>
              <div class="cell-main">${esc(t.description)}</div>
              <div class="cell-sub">${esc(t.category)}${t.counterparty ? ` · ${esc(t.counterparty)}` : ""}${t.notes ? ` · ${esc(t.notes)}` : ""}</div>
            </td>
            <td>${pr ? esc(pr.name) : `<span style="color:var(--ink-muted);">Genel</span>`}</td>
            <td>
              <div class="cell-main">${p ? esc(p.full_name) : "Şirket Kasası"}</div>
              <div class="cell-sub">${esc(t.payment_method)}${t.vat_status !== "Belirtilmedi" ? ` · ${esc(t.vat_status)}` : ""}</div>
            </td>
            <td class="ta-right num" style="font-weight:700;white-space:nowrap;color:${isGelir ? "var(--profit)" : "var(--expense)"};">
              ${isGelir ? "+" : "-"}${formatTL(t.amount)}
            </td>
            <td class="ta-right" style="white-space:nowrap;">
              <div class="row-actions">
                ${t.receipt_path ? `<button type="button" class="icon-btn" data-view-receipt="${esc(t.receipt_path)}">Fiş</button>` : ""}
                ${isAdmin() ? `<button type="button" class="icon-btn" data-edit-txn="${t.id}">Düzenle</button>` : ""}
                ${isAdmin() ? `<button type="button" class="icon-btn is-danger" data-delete-txn="${t.id}">Sil</button>` : ""}
              </div>
            </td>
          </tr>`;
        }).join("")
      : `<tr><td colspan="7" class="ta-center" style="padding:36px;color:var(--ink-muted);">Seçili filtrelere uygun kayıt bulunamadı.</td></tr>`;

    const mobileLedgerCards = filtered.length
      ? filtered.map((t) => {
          const p = partnerById(t.partner_id);
          const pr = projectById(t.project_id);
          const isGelir = t.txn_type === "Gelir";
          const statusBadge = t.approval_status === "approved"
            ? ""
            : t.approval_status === "pending"
            ? `<span class="badge badge-pending">Onay Bekliyor</span>`
            : `<span class="badge badge-expense">Reddedildi</span>`;
          const hasActions = Boolean(t.receipt_path) || isAdmin();
          return `<article class="m-txn-card">
            <div class="m-txn-top">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span class="badge ${isGelir ? "badge-profit" : "badge-expense"}">${esc(t.txn_type)}</span>
                <span class="num" style="font-size:0.78rem;color:var(--ink-muted);font-weight:600;">${esc(t.code)} · ${formatDate(t.txn_date)}</span>
                ${statusBadge}
              </div>
              <div class="m-txn-amount num" style="color:${isGelir ? "var(--profit)" : "var(--expense)"};">
                ${isGelir ? "+" : "-"}${formatTL(t.amount)}
              </div>
            </div>
            <div class="m-txn-title">${esc(t.description)}</div>
            <div class="m-txn-meta">
              <span>${esc(t.category)}</span>
              <span>·</span>
              <span>${p ? esc(p.full_name) : "Şirket Kasası"}</span>
              ${pr ? `<span>· ${esc(pr.name)}</span>` : ""}
              ${t.counterparty ? `<span>· ${esc(t.counterparty)}</span>` : ""}
              ${t.payment_method !== "Belirtilmedi" ? `<span>· ${esc(t.payment_method)}</span>` : ""}
            </div>
            ${t.notes ? `<div class="cell-sub">${esc(t.notes)}</div>` : ""}
            ${hasActions ? `<div class="m-txn-foot">
              <div class="row-actions">
                ${t.receipt_path ? `<button type="button" class="icon-btn" data-view-receipt="${esc(t.receipt_path)}">Fişi Gör</button>` : ""}
                ${isAdmin() ? `<button type="button" class="icon-btn" data-edit-txn="${t.id}">Düzenle</button>` : ""}
                ${isAdmin() ? `<button type="button" class="icon-btn is-danger" data-delete-txn="${t.id}">Sil</button>` : ""}
              </div>
            </div>` : ""}
          </article>`;
        }).join("")
      : `<div style="padding:30px 16px;text-align:center;color:var(--ink-muted);font-size:0.88rem;">Seçili filtrelere uygun kayıt bulunamadı.</div>`;

    return `
      <div class="section-header">
        <div>
          <h1>Gelir &amp; Gider Tablosu</h1>
          <p>Filtrelenen toplam: <strong class="num" style="color:var(--profit);">Gelir ${formatTL(sumGelir)}</strong> · <strong class="num" style="color:var(--expense);">Gider ${formatTL(sumGider)}</strong> · <strong class="num">Net ${formatTL(sumGelir - sumGider, true)}</strong></p>
        </div>
        <div class="section-actions" style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="ledgerExportBtn">Excel İndir (.xlsx)</button>
          <button type="button" class="btn btn-primary btn-sm" data-open-txn-modal="new">+ Gelir / Gider Ekle</button>
        </div>
      </div>

      <section class="panel">
        <div class="filter-bar">
          <input type="search" id="fltSearch" placeholder="Açıklama, firma veya not ara..." value="${esc(f.search)}" />
          <select id="fltType">
            <option value="all" ${f.type === "all" ? "selected" : ""}>Tüm Türler</option>
            <option value="Gelir" ${f.type === "Gelir" ? "selected" : ""}>Sadece Gelir</option>
            <option value="Gider" ${f.type === "Gider" ? "selected" : ""}>Sadece Gider</option>
          </select>
          <select id="fltCategory">
            <option value="all" ${f.category === "all" ? "selected" : ""}>Tüm Kategoriler</option>
            ${allCats.map((c) => `<option value="${esc(c)}" ${f.category === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
          <select id="fltProject">
            <option value="all" ${f.projectId === "all" ? "selected" : ""}>Tüm Projeler</option>
            <option value="none" ${f.projectId === "none" ? "selected" : ""}>Genel (Projesiz)</option>
            ${state.projects.filter((p) => p.approval_status === "approved").map((p) => `<option value="${p.id}" ${String(f.projectId) === String(p.id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
          </select>
          <select id="fltPartner">
            <option value="all" ${f.partnerId === "all" ? "selected" : ""}>Tüm Ortaklar</option>
            <option value="company" ${f.partnerId === "company" ? "selected" : ""}>Şirket Kasası</option>
            ${state.partners.map((p) => `<option value="${p.id}" ${String(f.partnerId) === String(p.id) ? "selected" : ""}>${esc(p.full_name)}</option>`).join("")}
          </select>
          <select id="fltApproval">
            <option value="approved" ${f.approval === "approved" ? "selected" : ""}>Onaylılar</option>
            <option value="all" ${f.approval === "all" ? "selected" : ""}>Tümü (Bekleyen Dahil)</option>
            <option value="pending" ${f.approval === "pending" ? "selected" : ""}>Sadece Onay Bekleyenler</option>
          </select>
        </div>

        <div class="table-wrap desktop-only-table">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Tarih / No</th>
                <th>Tür</th>
                <th>Açıklama &amp; Kategori</th>
                <th>Proje</th>
                <th>Ödeyen / Yöntem</th>
                <th class="ta-right">Tutar</th>
                <th class="ta-right">İşlem</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <div class="mobile-card-list">${mobileLedgerCards}</div>
      </section>
    `;
  }

  // ==================== TAB 4: ORTAKLAR & MAHSUPLAŞMA ====================
  function renderPartnersTab(m) {
    const cards = m.partnerStats.map((ps) => {
      const p = ps.partner;
      const balCls = ps.balance > 0.5 ? "is-plus" : ps.balance < -0.5 ? "is-minus" : "";
      const balText = ps.balance > 0.5 ? "Alacaklı (Fazla Ödemiş)" : ps.balance < -0.5 ? "Eksik Pay" : "Tam Dengede";
      const hasAccount = Boolean(p.user_id);

      return `<article class="partner-card">
        <div class="partner-top">
          <div>
            <div class="partner-name">${esc(p.full_name)}</div>
            <div class="partner-title">${esc(p.title)}</div>
          </div>
          <span class="badge ${p.role === "admin" ? "badge-pine" : "badge-neutral"}">
            ${p.role === "admin" ? "Yönetici" : "Ortak"} · %${(ps.shareRatio * 100).toFixed(1)}
          </span>
        </div>

        <div class="partner-stats">
          <div>
            <div class="p-stat-lbl">Cebinden Ödenen</div>
            <div class="p-stat-val num">${formatTL(ps.paidExpense)}</div>
          </div>
          <div>
            <div class="p-stat-lbl">Aldığı Tahsilat</div>
            <div class="p-stat-val num">${formatTL(ps.collectedIncome)}</div>
          </div>
          <div>
            <div class="p-stat-lbl">Eşit Payı (1/3)</div>
            <div class="p-stat-val num">${formatTL(ps.expectedContribution)}</div>
          </div>
          <div>
            <div class="p-stat-lbl">Net Katkı (Transfer Dahil)</div>
            <div class="p-stat-val num">${formatTL(ps.netContribution)}</div>
          </div>
        </div>

        <div class="partner-balance-box ${balCls}">
          <div>
            <div style="font-size:0.78rem;color:var(--ink-sec);font-weight:600;">Mahsuplaşma Farkı</div>
            <div style="font-size:0.76rem;color:var(--ink-muted);">${balText}</div>
          </div>
          <div class="num" style="font-size:1.12rem;font-weight:700;color:${ps.balance > 0.5 ? "var(--profit)" : ps.balance < -0.5 ? "var(--expense)" : "var(--ink)"};">
            ${formatTL(ps.balance, true)}
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px;font-size:0.8rem;color:var(--ink-muted);">
          <span>${hasAccount ? `Giriş aktif (${esc(p.email || "")})` : "Giriş hesabı henüz açılmadı"}</span>
          ${isAdmin() ? `<button type="button" class="btn btn-outline btn-sm" data-manage-partner="${p.id}">${hasAccount ? "Hesabı Yönet" : "Giriş Aç"}</button>` : ""}
        </div>
      </article>`;
    }).join("");

    const settlementSection = m.settlements.length
      ? `<section class="settlement-box">
          <h3>Ortaklık Eşitleme (Mahsuplaşma) Önerisi</h3>
          <p style="font-size:0.84rem;color:var(--ink-sec);margin-bottom:10px;">Herkesin şirket gider ve gelirlerine eşit 1/3 oranında katılması için gereken en az transfer:</p>
          <ul class="settlement-list">
            ${m.settlements.map((s) => `
              <li class="settlement-item">
                <span><strong>${esc(s.from.full_name)}</strong> → <strong>${esc(s.to.full_name)}</strong></span>
                <div style="display:flex;align-items:center;gap:10px;">
                  <strong class="num" style="color:var(--pine);font-size:1rem;">${formatTL(s.amount)}</strong>
                  <button type="button" class="btn btn-primary btn-sm" data-prefill-transfer="${s.from.id}:${s.to.id}:${s.amount}">Ödemeyi Kaydet</button>
                </div>
              </li>
            `).join("")}
          </ul>
        </section>`
      : `<div class="banner-info" style="background:var(--profit-bg);border-color:rgba(23,102,69,0.25);color:var(--profit);">
          Tüm ortaklar şu an tam dengede — mahsuplaşma farkı bulunmuyor.
        </div>`;

    const transferRows = m.approvedTransfers.length
      ? m.approvedTransfers.map((tr) => {
          const fromP = partnerById(tr.from_partner_id);
          const toP = partnerById(tr.to_partner_id);
          return `<tr>
            <td class="num">${formatDate(tr.transfer_date)}</td>
            <td class="cell-main">${fromP ? esc(fromP.full_name) : "—"}</td>
            <td class="cell-main">${toP ? esc(toP.full_name) : "—"}</td>
            <td>${esc(tr.notes || "Mahsuplaşma ödemesi")}</td>
            <td class="ta-right num" style="font-weight:700;">${formatTL(tr.amount)}</td>
            ${isAdmin() ? `<td class="ta-right"><button type="button" class="icon-btn is-danger" data-delete-transfer="${tr.id}">Sil</button></td>` : ""}
          </tr>`;
        }).join("")
      : `<tr><td colspan="${isAdmin() ? 6 : 5}" class="ta-center" style="padding:26px;color:var(--ink-muted);">Henüz ortaklar arası mahsuplaşma transferi kaydedilmedi.</td></tr>`;

    const transferMobileCards = m.approvedTransfers.length
      ? m.approvedTransfers.map((tr) => {
          const fromP = partnerById(tr.from_partner_id);
          const toP = partnerById(tr.to_partner_id);
          return `<div class="m-txn-card">
            <div class="m-txn-top">
              <div class="m-txn-title">${fromP ? esc(fromP.full_name) : "—"} → ${toP ? esc(toP.full_name) : "—"}</div>
              <div class="m-txn-amount num">${formatTL(tr.amount)}</div>
            </div>
            <div class="m-txn-meta">
              <span>${formatDate(tr.transfer_date)}</span>
              <span>·</span>
              <span>${esc(tr.notes || "Mahsuplaşma ödemesi")}</span>
            </div>
            ${isAdmin() ? `<div class="m-txn-foot"><div class="row-actions"><button type="button" class="icon-btn is-danger" data-delete-transfer="${tr.id}">Sil</button></div></div>` : ""}
          </div>`;
        }).join("")
      : `<div style="padding:24px;text-align:center;color:var(--ink-muted);font-size:0.86rem;">Henüz ortaklar arası mahsuplaşma transferi kaydedilmedi.</div>`;

    return `
      <div class="section-header">
        <div>
          <h1>3 Ortak Hesabı &amp; Mahsuplaşma</h1>
          <p>Eşit (%33,3 × 3) ortaklık payına göre kimin ne kadar harcadığı, net kâr payı ve giriş yetkileri.</p>
        </div>
        <div class="section-actions-single">
          <button type="button" class="btn btn-primary btn-sm" data-open-transfer-modal="new">+ Mahsuplaşma Ödemesi Ekle</button>
        </div>
      </div>

      <div class="partners-grid">${cards}</div>

      ${settlementSection}

      <section class="panel">
        <div class="panel-head">
          <h2>Ortaklar Arası Transfer Geçmişi</h2>
          <span class="panel-head-sub hide-mobile">Şirket ciro ve giderini etkilemeden sadece ortak dengesini eşitler</span>
        </div>
        <div class="table-wrap desktop-only-table">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Tarih</th>
                <th>Gönderen</th>
                <th>Alan</th>
                <th>Açıklama</th>
                <th class="ta-right">Tutar</th>
                ${isAdmin() ? `<th class="ta-right">İşlem</th>` : ""}
              </tr>
            </thead>
            <tbody>${transferRows}</tbody>
          </table>
        </div>
        <div class="mobile-card-list">${transferMobileCards}</div>
      </section>
    `;
  }

  // ==================== TAB 5: ONAY KUYRUĞU ====================
  function renderApprovalsTab(m) {
    const admin = isAdmin();
    const pendingItems = [
      ...m.pendingTxns.map((t) => ({ kind: "transaction", created_at: t.created_at, item: t })),
      ...m.pendingProjects.map((p) => ({ kind: "project", created_at: p.created_at, item: p })),
      ...m.pendingTransfers.map((tr) => ({ kind: "transfer", created_at: tr.created_at, item: tr })),
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    const rejectedItems = [
      ...state.transactions.filter((t) => t.approval_status === "rejected").map((t) => ({ kind: "transaction", created_at: t.updated_at, item: t })),
      ...state.projects.filter((p) => p.approval_status === "rejected").map((p) => ({ kind: "project", created_at: p.updated_at, item: p })),
      ...state.transfers.filter((tr) => tr.approval_status === "rejected").map((tr) => ({ kind: "transfer", created_at: tr.updated_at, item: tr })),
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 15);

    const renderItemCard = (entry, isRejected = false) => {
      const { kind, item } = entry;
      const submitter = partnerById(item.submitted_by);
      let badgeHtml = "";
      let title = "";
      let details = [];
      let amountHtml = "";

      if (kind === "transaction") {
        const pr = projectById(item.project_id);
        const payer = partnerById(item.partner_id);
        badgeHtml = `<span class="badge ${item.txn_type === "Gelir" ? "badge-profit" : "badge-expense"}">${esc(item.txn_type)}</span>`;
        title = item.description;
        details = [
          `Tarih: ${formatDate(item.txn_date)}`,
          `Kategori: ${esc(item.category)}`,
          `Ödeyen: ${payer ? esc(payer.full_name) : "Şirket Kasası"}`,
          pr ? `Proje: ${esc(pr.name)}` : "Proje: Genel",
          item.counterparty ? `Firma: ${esc(item.counterparty)}` : "",
        ].filter(Boolean);
        amountHtml = `<div class="approval-amount num" style="color:${item.txn_type === "Gelir" ? "var(--profit)" : "var(--expense)"};">${formatTL(item.amount)}</div>`;
      } else if (kind === "project") {
        badgeHtml = `<span class="badge badge-pine">Yeni İş / Proje</span>`;
        title = `${item.name} (${item.project_type})`;
        details = [
          item.customer_name ? `Müşteri: ${esc(item.customer_name)}` : "",
          `Durum: ${esc(item.work_status)}`,
          `Başlangıç: ${formatDate(item.start_date)}`,
        ].filter(Boolean);
        amountHtml = `<div class="approval-amount num">${formatTL(item.contract_amount)}</div>`;
      } else {
        const fromP = partnerById(item.from_partner_id);
        const toP = partnerById(item.to_partner_id);
        badgeHtml = `<span class="badge badge-neutral">Mahsuplaşma Ödemesi</span>`;
        title = `${fromP ? fromP.full_name : "—"} → ${toP ? toP.full_name : "—"}`;
        details = [`Tarih: ${formatDate(item.transfer_date)}`, item.notes ? esc(item.notes) : ""].filter(Boolean);
        amountHtml = `<div class="approval-amount num">${formatTL(item.amount)}</div>`;
      }

      const actionsHtml = !isRejected
        ? admin
          ? `<div class="approval-actions">
              ${kind === "transaction" && item.receipt_path ? `<button type="button" class="btn btn-outline btn-sm" data-view-receipt="${esc(item.receipt_path)}">Fişi Gör</button>` : ""}
              ${kind === "transaction" ? `<button type="button" class="btn btn-outline btn-sm" data-edit-txn="${item.id}">Düzenle</button>` : ""}
              ${kind === "project" ? `<button type="button" class="btn btn-outline btn-sm" data-edit-project="${item.id}">Düzenle</button>` : ""}
              <button type="button" class="btn btn-danger" data-reject-kind="${kind}" data-reject-id="${item.id}">Reddet</button>
              <button type="button" class="btn btn-approve" data-approve-kind="${kind}" data-approve-id="${item.id}">Onayla</button>
            </div>`
          : `<div class="approval-actions">
              <span class="badge badge-pending">Yönetici Onayı Bekliyor</span>
              <button type="button" class="btn btn-danger" data-cancel-pending-kind="${kind}" data-cancel-pending-id="${item.id}">Geri Çek</button>
            </div>`
        : `<div class="approval-actions">
            <span class="badge badge-expense">Reddedildi</span>
            ${admin ? `<button type="button" class="btn btn-outline btn-sm" data-approve-kind="${kind}" data-approve-id="${item.id}">Yine de Onayla</button>` : ""}
          </div>`;

      return `<article class="approval-card ${isRejected ? "is-rejected" : ""}">
        <div class="approval-info">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${badgeHtml}
            <span style="font-size:0.78rem;color:var(--ink-muted);">Gönderen: <strong>${submitter ? esc(submitter.full_name) : "—"}</strong></span>
          </div>
          <div class="approval-title">${esc(title)}</div>
          <div class="approval-details">${details.map((d) => `<span>${d}</span>`).join("")}</div>
          ${item.notes && kind !== "transfer" ? `<div class="cell-sub" style="margin-top:6px;">Not: ${esc(item.notes)}</div>` : ""}
          ${isRejected && item.rejection_reason ? `<div class="cell-sub" style="margin-top:6px;color:var(--expense);font-weight:600;">Red Sebebi: ${esc(item.rejection_reason)}</div>` : ""}
        </div>
        ${amountHtml}
        ${actionsHtml}
      </article>`;
    };

    const pendingHtml = pendingItems.length
      ? `<div class="approval-list">${pendingItems.map((e) => renderItemCard(e, false)).join("")}</div>`
      : `<div class="panel">
          <div class="empty-state">
            <h3>${admin ? "Bekleyen onay yok" : "Onay bekleyen kaydınız yok"}</h3>
            <p>${
              admin
                ? "Diğer ortaklar yeni bir harcama, gelir veya iş girdiğinde burada canlı olarak görünecek ve tek tıkla onaylayabileceksiniz."
                : "Yeni bir gider, gelir veya iş eklediğinizde burada yönetici onay durumunu takip edebilirsiniz."
            }</p>
          </div>
        </div>`;

    const rejectedHtml = rejectedItems.length
      ? `<div style="margin-top:26px;">
          <h2 style="font-size:1rem;font-weight:700;color:var(--ink-sec);margin-bottom:12px;">Son Reddedilen Kayıtlar</h2>
          <div class="approval-list">${rejectedItems.map((e) => renderItemCard(e, true)).join("")}</div>
        </div>`
      : "";

    return `
      <div class="section-header">
        <div>
          <h1>${admin ? "Yönetici Onay Kuyruğu" : "Gönderdiğim Kayıtlar"}</h1>
          <p>${
            admin
              ? "Ortakların eklediği tüm yeni kayıtlar önce buraya düşer. Onayladığınız anda ciro, gider ve mahsuplaşmaya işlenir."
              : "Eklediğiniz yeni kayıtlar Ali Samet Göktepe onayından geçtikten sonra ana hesaplara işlenir."
          }</p>
        </div>
      </div>
      ${pendingHtml}
      ${rejectedHtml}
    `;
  }

  // ==================== MODALS: TRANSACTION ====================
  function openTransactionModal(existingId = null, defaults = {}) {
    const existing = existingId ? state.transactions.find((t) => Number(t.id) === Number(existingId)) : null;
    const initialType = existing ? existing.txn_type : (defaults.txn_type || "Gider");
    const admin = isAdmin();

    const approvedProjects = state.projects.filter((p) => p.approval_status === "approved");
    const catList = initialType === "Gelir" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    const selectedCat = existing ? existing.category : catList[0];
    const selectedPartner = existing ? (existing.partner_id ?? "company") : state.me.id;

    openModal(`
      <div class="modal-head">
        <h3>${existing ? `Kaydı Düzenle (${esc(existing.code)})` : "Yeni Gelir / Gider Ekle"}</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="txnForm">
        <div class="modal-body">
          ${!admin ? `<div class="banner-info">Bu kayıt eklendiğinde <strong>Ali Samet Göktepe’nin onayına</strong> gönderilir. Onaylanana kadar ana toplamlara dahil edilmez.</div>` : ""}

          <div class="type-toggle">
            <button type="button" id="toggleGiderBtn" class="${initialType === "Gider" ? "is-gider" : ""}">Gider (Harcama)</button>
            <button type="button" id="toggleGelirBtn" class="${initialType === "Gelir" ? "is-gelir" : ""}">Gelir (Tahsilat)</button>
          </div>
          <input type="hidden" id="txnTypeInput" value="${esc(initialType)}" />

          <div class="form-grid-2">
            <div class="field">
              <label for="txnAmount">Tutar (₺)</label>
              <input id="txnAmount" type="number" step="0.01" min="0.01" required placeholder="0,00" value="${existing ? esc(existing.amount) : ""}" />
            </div>
            <div class="field">
              <label for="txnDate">Tarih</label>
              <input id="txnDate" type="date" required value="${existing ? esc(existing.txn_date) : todayIso()}" />
            </div>
          </div>

          <div class="field">
            <label for="txnDesc">Açıklama</label>
            <input id="txnDesc" type="text" required placeholder="Örn: Villa duvarı için yapay sarmaşık alımı" value="${existing ? esc(existing.description) : ""}" />
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="txnCategory">Kategori</label>
              <select id="txnCategory">
                ${catList.map((c) => `<option value="${esc(c)}" ${c === selectedCat ? "selected" : ""}>${esc(c)}</option>`).join("")}
              </select>
            </div>
            <div class="field">
              <label for="txnProject">İlgili İş / Proje</label>
              <select id="txnProject">
                <option value="">Genel (Projesiz)</option>
                ${approvedProjects.map((p) => {
                  const pid = existing ? existing.project_id : defaults.project_id;
                  return `<option value="${p.id}" ${Number(pid) === Number(p.id) ? "selected" : ""}>${esc(p.code)} — ${esc(p.name)}</option>`;
                }).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="txnPartner" id="txnPartnerLabel">${initialType === "Gelir" ? "Tahsil Eden Ortak / Kasa" : "Ödeyen Ortak / Kasa"}</label>
              <select id="txnPartner">
                ${state.partners.map((p) => `<option value="${p.id}" ${String(selectedPartner) === String(p.id) ? "selected" : ""}>${esc(p.full_name)}</option>`).join("")}
                <option value="company" ${selectedPartner === "company" ? "selected" : ""}>Şirket Kasası</option>
              </select>
            </div>
            <div class="field">
              <label for="txnPayment">Ödeme Yöntemi</label>
              <select id="txnPayment">
                ${PAYMENT_METHODS.map((pm) => `<option value="${esc(pm)}" ${(existing?.payment_method || "Belirtilmedi") === pm ? "selected" : ""}>${esc(pm)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="txnCounterparty">Müşteri / Tedarikçi</label>
              <input id="txnCounterparty" type="text" placeholder="İsteğe bağlı" value="${existing ? esc(existing.counterparty) : ""}" />
            </div>
            <div class="field">
              <label for="txnVat">KDV / Fatura Durumu</label>
              <select id="txnVat">
                ${VAT_STATUSES.map((v) => `<option value="${esc(v)}" ${(existing?.vat_status || "Belirtilmedi") === v ? "selected" : ""}>${esc(v)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="field">
            <label for="txnReceipt">Fiş / Dekont Fotoğrafı veya PDF (İsteğe Bağlı)</label>
            <input id="txnReceipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
            <div class="field-hint">${existing?.receipt_path ? "Mevcut fiş yüklü. Yeni dosya seçerseniz üzerine yazılır." : "Maksimum 5 MB — yalnızca ortaklar görebilir."}</div>
          </div>

          <div class="field" style="margin-bottom:0;">
            <label for="txnNotes">Not</label>
            <textarea id="txnNotes" placeholder="Ek açıklama...">${existing ? esc(existing.notes) : ""}</textarea>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="txnSaveBtn" class="btn btn-primary">
            ${existing ? (admin && existing.approval_status === "pending" ? "Kaydet ve Onayla" : "Değişiklikleri Kaydet") : (admin ? "Kaydet ve Onayla" : "Onaya Gönder")}
          </button>
        </div>
      </form>
    `);

    const syncTypeUi = (type) => {
      $("#txnTypeInput").value = type;
      $("#toggleGiderBtn").className = type === "Gider" ? "is-gider" : "";
      $("#toggleGelirBtn").className = type === "Gelir" ? "is-gelir" : "";
      $("#txnPartnerLabel").textContent = type === "Gelir" ? "Tahsil Eden Ortak / Kasa" : "Ödeyen Ortak / Kasa";
      const cats = type === "Gelir" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
      $("#txnCategory").innerHTML = cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    };

    $("#toggleGiderBtn").addEventListener("click", () => syncTypeUi("Gider"));
    $("#toggleGelirBtn").addEventListener("click", () => syncTypeUi("Gelir"));

    $("#txnForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const saveBtn = $("#txnSaveBtn");
      saveBtn.disabled = true;
      saveBtn.textContent = "Kaydediliyor...";
      try {
        let receiptPath = existing ? existing.receipt_path : null;
        const fileInput = $("#txnReceipt");
        if (fileInput.files && fileInput.files[0]) {
          const file = fileInput.files[0];
          if (file.size > 5 * 1024 * 1024) {
            throw new Error("Fiş dosyası 5 MB sınırını aşıyor.");
          }
          const ext = (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
          const safePath = `${state.me.id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
          const { error: upErr } = await db.storage.from("receipts").upload(safePath, file, { upsert: true });
          if (upErr) throw upErr;
          receiptPath = safePath;
        }

        const partnerVal = $("#txnPartner").value;
        const projectVal = $("#txnProject").value;
        const payload = {
          txn_type: $("#txnTypeInput").value,
          amount: Number($("#txnAmount").value),
          txn_date: $("#txnDate").value,
          description: $("#txnDesc").value.trim(),
          category: $("#txnCategory").value,
          project_id: projectVal ? Number(projectVal) : null,
          partner_id: partnerVal === "company" ? null : Number(partnerVal),
          payment_method: $("#txnPayment").value,
          counterparty: $("#txnCounterparty").value.trim(),
          vat_status: $("#txnVat").value,
          receipt_path: receiptPath,
          notes: $("#txnNotes").value.trim(),
        };

        if (existing) {
          if (admin && existing.approval_status === "pending") {
            payload.approval_status = "approved";
            payload.approved_by = state.me.id;
            payload.approved_at = new Date().toISOString();
            payload.rejection_reason = null;
          }
          const { error } = await db.from("transactions").update(payload).eq("id", existing.id);
          if (error) throw error;
          showToast(admin && existing.approval_status === "pending" ? "Kayıt düzenlendi ve onaylandı." : "Kayıt güncellendi.", "success");
        } else {
          payload.submitted_by = state.me.id;
          payload.approval_status = admin ? "approved" : "pending";
          payload.approved_by = admin ? state.me.id : null;
          payload.approved_at = admin ? new Date().toISOString() : null;
          const { error } = await db.from("transactions").insert(payload);
          if (error) throw error;
          showToast(admin ? "Kayıt deftere işlendi." : "Kayıt yönetici onayına gönderildi.", "success");
        }
        closeModal();
        await loadAllData();
      } catch (err) {
        showToast(err.message || "Kayıt sırasında hata oluştu.", "error");
        saveBtn.disabled = false;
        saveBtn.textContent = "Kaydet";
      }
    });
  }

  // ==================== MODALS: PROJECT ====================
  function openProjectModal(existingId = null) {
    const existing = existingId ? state.projects.find((p) => Number(p.id) === Number(existingId)) : null;
    const admin = isAdmin();

    openModal(`
      <div class="modal-head">
        <h3>${existing ? `İşi Düzenle (${esc(existing.code)})` : "Yeni İş / Proje Ekle"}</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="projectForm">
        <div class="modal-body">
          ${!admin ? `<div class="banner-info">Yeni iş kaydı <strong>Ali Samet Göktepe’nin onayına</strong> düşer; onaylandıktan sonra listeye eklenir.</div>` : ""}

          <div class="field">
            <label for="prName">İş / Proje Adı</label>
            <input id="prName" type="text" required placeholder="Örn: Çayyolu Villa Bahçe Duvarı" value="${existing ? esc(existing.name) : ""}" />
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="prCustomer">Müşteri / Firma Adı</label>
              <input id="prCustomer" type="text" placeholder="Örn: Ahmet Bey / Kafe X" value="${existing ? esc(existing.customer_name) : ""}" />
            </div>
            <div class="field">
              <label for="prType">İş Türü</label>
              <select id="prType">
                ${PROJECT_TYPES.map((pt) => `<option value="${esc(pt)}" ${(existing?.project_type || "Villa") === pt ? "selected" : ""}>${esc(pt)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="prAmount">Anlaşma / Ciro Tutarı (₺)</label>
              <input id="prAmount" type="number" step="0.01" min="0" required placeholder="0,00" value="${existing ? esc(existing.contract_amount) : ""}" />
            </div>
            <div class="field">
              <label for="prStatus">İş Durumu</label>
              <select id="prStatus">
                ${WORK_STATUSES.map((ws) => `<option value="${esc(ws)}" ${(existing?.work_status || "Devam Ediyor") === ws ? "selected" : ""}>${esc(ws)}</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="prStart">Başlangıç Tarihi</label>
              <input id="prStart" type="date" required value="${existing ? esc(existing.start_date) : todayIso()}" />
            </div>
            <div class="field">
              <label for="prEnd">Teslim Tarihi (İsteğe Bağlı)</label>
              <input id="prEnd" type="date" value="${existing?.completion_date ? esc(existing.completion_date) : ""}" />
            </div>
          </div>

          <div class="field" style="margin-bottom:0;">
            <label for="prNotes">İş Detayları / Not</label>
            <textarea id="prNotes" placeholder="Ölçü, malzeme, teslimat notları...">${existing ? esc(existing.notes) : ""}</textarea>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="prSaveBtn" class="btn btn-primary">
            ${existing ? (admin && existing.approval_status === "pending" ? "Kaydet ve Onayla" : "Değişiklikleri Kaydet") : (admin ? "Kaydet ve Onayla" : "Onaya Gönder")}
          </button>
        </div>
      </form>
    `);

    $("#projectForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#prSaveBtn");
      btn.disabled = true;
      btn.textContent = "Kaydediliyor...";
      try {
        const payload = {
          name: $("#prName").value.trim(),
          customer_name: $("#prCustomer").value.trim(),
          project_type: $("#prType").value,
          contract_amount: Number($("#prAmount").value) || 0,
          work_status: $("#prStatus").value,
          start_date: $("#prStart").value,
          completion_date: $("#prEnd").value || null,
          notes: $("#prNotes").value.trim(),
        };

        if (existing) {
          if (admin && existing.approval_status === "pending") {
            payload.approval_status = "approved";
            payload.approved_by = state.me.id;
            payload.approved_at = new Date().toISOString();
            payload.rejection_reason = null;
          }
          const { error } = await db.from("projects").update(payload).eq("id", existing.id);
          if (error) throw error;
          showToast("İş kaydı güncellendi.", "success");
        } else {
          payload.submitted_by = state.me.id;
          payload.approval_status = admin ? "approved" : "pending";
          payload.approved_by = admin ? state.me.id : null;
          payload.approved_at = admin ? new Date().toISOString() : null;
          const { error } = await db.from("projects").insert(payload);
          if (error) throw error;
          showToast(admin ? "Yeni iş kaydı eklendi." : "İş kaydı yönetici onayına gönderildi.", "success");
        }
        closeModal();
        await loadAllData();
      } catch (err) {
        showToast(err.message || "İş kaydedilemedi.", "error");
        btn.disabled = false;
        btn.textContent = "Kaydet";
      }
    });
  }

  // ==================== MODALS: PARTNER TRANSFER ====================
  function openTransferModal(prefill = {}) {
    const admin = isAdmin();
    const pOptions = state.partners.map((p) => `<option value="${p.id}">${esc(p.full_name)}</option>`).join("");

    openModal(`
      <div class="modal-head">
        <h3>Ortaklar Arası Mahsuplaşma Ödemesi</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="transferForm">
        <div class="modal-body">
          <div class="banner-info">
            Bu işlem şirket ciro veya giderini değiştirmez; yalnızca ortakların kendi arasındaki harcama farkını eşitler.${
              !admin ? " Kayıt yönetici onayından sonra dengelere yansır." : ""
            }
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="trFrom">Ödemeyi Yapan Ortak</label>
              <select id="trFrom" required>${pOptions}</select>
            </div>
            <div class="field">
              <label for="trTo">Ödemeyi Alan Ortak</label>
              <select id="trTo" required>${pOptions}</select>
            </div>
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="trAmount">Tutar (₺)</label>
              <input id="trAmount" type="number" step="0.01" min="0.01" required value="${prefill.amount ? esc(prefill.amount) : ""}" />
            </div>
            <div class="field">
              <label for="trDate">Tarih</label>
              <input id="trDate" type="date" required value="${todayIso()}" />
            </div>
          </div>
          <div class="field" style="margin-bottom:0;">
            <label for="trNotes">Not</label>
            <input id="trNotes" type="text" placeholder="Örn: Reklam harcaması mahsuplaşması" value="Ortaklık mahsuplaşma ödemesi" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="trSaveBtn" class="btn btn-primary">${admin ? "Kaydet ve Onayla" : "Onaya Gönder"}</button>
        </div>
      </form>
    `);

    if (prefill.fromId) $("#trFrom").value = String(prefill.fromId);
    if (prefill.toId) $("#trTo").value = String(prefill.toId);
    else if (state.partners.length > 1) $("#trTo").value = String(state.partners[1].id);

    $("#transferForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fromId = Number($("#trFrom").value);
      const toId = Number($("#trTo").value);
      if (fromId === toId) {
        showToast("Gönderen ve alan ortak aynı kişi olamaz.", "error");
        return;
      }
      const btn = $("#trSaveBtn");
      btn.disabled = true;
      btn.textContent = "Kaydediliyor...";
      try {
        const { error } = await db.from("partner_transfers").insert({
          from_partner_id: fromId,
          to_partner_id: toId,
          amount: Number($("#trAmount").value),
          transfer_date: $("#trDate").value,
          notes: $("#trNotes").value.trim(),
          submitted_by: state.me.id,
          approval_status: admin ? "approved" : "pending",
          approved_by: admin ? state.me.id : null,
          approved_at: admin ? new Date().toISOString() : null,
        });
        if (error) throw error;
        closeModal();
        showToast(admin ? "Mahsuplaşma ödemesi kaydedildi." : "Ödeme yönetici onayına gönderildi.", "success");
        await loadAllData();
      } catch (err) {
        showToast(err.message || "Transfer kaydedilemedi.", "error");
        btn.disabled = false;
        btn.textContent = "Kaydet";
      }
    });
  }

  // ==================== MODALS: ADMIN PARTNER ACCOUNT MANAGER ====================
  function openManagePartnerModal(partnerId) {
    const p = partnerById(partnerId);
    if (!p || !isAdmin()) return;
    const hasAccount = Boolean(p.user_id);

    openModal(`
      <div class="modal-head">
        <h3>Ortak Hesabı Yönet — ${esc(p.full_name)}</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="managePartnerForm">
        <div class="modal-body">
          <div class="banner-info">
            ${
              hasAccount
                ? "Bu ortağın giriş hesabı aktif. Şifreyi değiştirmek istemiyorsanız şifre alanını boş bırakın."
                : "Bu ortak için e-posta ve bir başlangıç şifresi girip kaydederseniz giriş hesabı anında açılır; e-posta onayı beklemeden giriş yapabilir."
            }
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="mpName">Ad Soyad</label>
              <input id="mpName" type="text" required value="${esc(p.full_name)}" />
            </div>
            <div class="field">
              <label for="mpTitle">Görev / Unvan</label>
              <input id="mpTitle" type="text" required value="${esc(p.title)}" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="mpEmail">Giriş E-postası</label>
              <input id="mpEmail" type="email" ${!hasAccount ? "required" : ""} placeholder="ortak@eposta.com" value="${esc(p.email || "")}" />
            </div>
            <div class="field">
              <label for="mpPass">${hasAccount ? "Yeni Şifre (İsteğe Bağlı)" : "Başlangıç Şifresi (En az 6 karakter)"}</label>
              <input id="mpPass" type="text" ${!hasAccount ? "required minlength='6'" : "minlength='6'"} placeholder="${hasAccount ? "Değiştirmek için yazın" : "Örn: MesDekor2026!"}" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label for="mpShare">Ortaklık Payı (%)</label>
              <input id="mpShare" type="number" step="0.001" min="0.001" max="100" required value="${esc(p.share_percent)}" />
            </div>
            <div class="field">
              <label for="mpActive">Erişim Durumu</label>
              <select id="mpActive" ${p.id === state.me.id ? "disabled" : ""}>
                <option value="true" ${p.is_active ? "selected" : ""}>Aktif (Giriş Yapabilir)</option>
                <option value="false" ${!p.is_active ? "selected" : ""}>Pasif (Erişim Kapalı)</option>
              </select>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="mpSaveBtn" class="btn btn-primary">${hasAccount ? "Güncelle" : "Hesabı Oluştur"}</button>
        </div>
      </form>
    `);

    $("#managePartnerForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#mpSaveBtn");
      btn.disabled = true;
      btn.textContent = "İşleniyor...";
      try {
        const { data: sessionData } = await db.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (!token) throw new Error("Oturum süresi dolmuş, tekrar giriş yapın.");

        const resp = await fetch(`${SUPABASE_URL}/functions/v1/manage-partners`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "apikey": SUPABASE_PUBLISHABLE_KEY,
            "Authorization": `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: "save_partner_account",
            partner_id: p.id,
            full_name: $("#mpName").value.trim(),
            title: $("#mpTitle").value.trim(),
            email: $("#mpEmail").value.trim(),
            password: $("#mpPass").value.trim(),
            share_percent: Number($("#mpShare").value),
            is_active: $("#mpActive").value === "true",
          }),
        });
        const result = await resp.json();
        if (!resp.ok || !result.ok) {
          throw new Error(result.error || "Ortak hesabı güncellenemedi.");
        }
        closeModal();
        showToast(
          result.account_created
            ? `${p.full_name} için giriş hesabı açıldı! Bilgileri kendisiyle paylaşabilirsiniz.`
            : "Ortak bilgileri güncellendi.",
          "success"
        );
        await loadAllData();
      } catch (err) {
        showToast(err.message || "Hata oluştu.", "error");
        btn.disabled = false;
        btn.textContent = "Kaydet";
      }
    });
  }

  // ==================== MODALS: REJECT REASON ====================
  function openRejectModal(kind, id) {
    openModal(`
      <div class="modal-head">
        <h3>Kaydı Reddet</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="rejectForm">
        <div class="modal-body">
          <div class="field" style="margin-bottom:0;">
            <label for="rejectReason">Red Sebebi (Gönderen ortak görebilir)</label>
            <input id="rejectReason" type="text" required placeholder="Örn: Fiş eksik veya tutar hatalı" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="rejectSubmitBtn" class="btn btn-danger">Reddet</button>
        </div>
      </form>
    `);

    $("#rejectForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const table = kind === "transaction" ? "transactions" : kind === "project" ? "projects" : "partner_transfers";
      const reason = $("#rejectReason").value.trim();
      const { error } = await db
        .from(table)
        .update({
          approval_status: "rejected",
          approved_by: state.me.id,
          approved_at: new Date().toISOString(),
          rejection_reason: reason,
        })
        .eq("id", Number(id));
      if (error) {
        showToast(error.message, "error");
        return;
      }
      closeModal();
      showToast("Kayıt reddedildi.", "info");
      await loadAllData();
    });
  }

  // ==================== MODALS: PROFILE & PASSWORD ====================
  function openProfileModal() {
    openModal(`
      <div class="modal-head">
        <h3>Hesap &amp; Şifre Ayarları</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <div class="modal-body">
        <div style="padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--line-soft);">
          <div style="font-weight:700;font-size:1.05rem;color:var(--pine);">${esc(state.me.full_name)}</div>
          <div style="font-size:0.86rem;color:var(--ink-sec);">${esc(state.me.title)} · ${isAdmin() ? "Yönetici (Onay Yetkili)" : "Ortak"}</div>
          <div style="font-size:0.82rem;color:var(--ink-muted);margin-top:4px;">${esc(state.me.email || state.session.user.email)}</div>
        </div>

        <form id="changePasswordForm">
          <div class="field">
            <label for="newPassInput">Yeni Şifreniz (En az 6 karakter)</label>
            <input id="newPassInput" type="password" minlength="6" required placeholder="Yeni şifre belirleyin" />
          </div>
          <button type="submit" id="changePassBtn" class="btn btn-primary btn-full">Şifremi Güncelle</button>
        </form>
      </div>
      <div class="modal-foot" style="justify-content:space-between;">
        <button type="button" id="signOutBtn" class="btn btn-danger">Çıkış Yap</button>
        <button type="button" class="btn btn-outline" data-close-modal>Kapat</button>
      </div>
    `);

    $("#changePasswordForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#changePassBtn");
      btn.disabled = true;
      btn.textContent = "Güncelleniyor...";
      const { error } = await db.auth.updateUser({ password: $("#newPassInput").value });
      if (error) {
        showToast(error.message, "error");
        btn.disabled = false;
        btn.textContent = "Şifremi Güncelle";
        return;
      }
      closeModal();
      showToast("Şifreniz başarıyla güncellendi.", "success");
    });

    $("#signOutBtn").addEventListener("click", async () => {
      closeModal();
      if (state.realtimeChannel) db.removeChannel(state.realtimeChannel);
      await db.auth.signOut();
      state.session = null;
      state.me = null;
      showAuthView();
    });
  }

  // ==================== RECEIPT SIGNED URL VIEWER ====================
  async function viewReceipt(path) {
    try {
      const { data, error } = await db.storage.from("receipts").createSignedUrl(path, 300);
      if (error || !data?.signedUrl) throw error || new Error("Fiş bağlantısı alınamadı.");
      const isPdf = path.toLowerCase().endsWith(".pdf");
      openModal(`
        <div class="modal-head">
          <h3>Fiş / Dekont Görüntüleyici</h3>
          <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
        </div>
        <div class="modal-body" style="text-align:center;">
          ${
            isPdf
              ? `<p style="margin-bottom:14px;">PDF belgesini yeni sekmede açabilirsiniz.</p>
                 <a href="${esc(data.signedUrl)}" target="_blank" rel="noopener" class="btn btn-primary">PDF Belgesini Aç</a>`
              : `<img src="${esc(data.signedUrl)}" alt="Fiş görseli" style="max-width:100%;max-height:68vh;margin:0 auto;border-radius:8px;border:1px solid var(--line);" />`
          }
        </div>
        <div class="modal-foot">
          <a href="${esc(data.signedUrl)}" target="_blank" rel="noopener" class="btn btn-outline">Yeni Sekmede Aç</a>
          <button type="button" class="btn btn-primary" data-close-modal>Kapat</button>
        </div>
      `);
    } catch (err) {
      showToast(err.message || "Fiş açılamadı.", "error");
    }
  }

  // ==================== ACTIONS ====================
  async function approveItem(kind, id) {
    const table = kind === "transaction" ? "transactions" : kind === "project" ? "projects" : "partner_transfers";
    const { error } = await db
      .from(table)
      .update({
        approval_status: "approved",
        approved_by: state.me.id,
        approved_at: new Date().toISOString(),
        rejection_reason: null,
      })
      .eq("id", Number(id));
    if (error) {
      showToast(error.message, "error");
      return;
    }
    showToast("Kayıt onaylandı ve ana hesaplara işlendi.", "success");
    await loadAllData();
  }

  async function deleteRecord(table, id, label) {
    if (!confirm(`Bu ${label} kaydını kalıcı olarak silmek istediğinize emin misiniz?`)) return;
    const { error } = await db.from(table).delete().eq("id", Number(id));
    if (error) {
      showToast(error.message, "error");
      return;
    }
    showToast("Kayıt silindi.", "info");
    await loadAllData();
  }

  // ==================== EXCEL (.XLSX) EXPORT ====================
  function exportExcel() {
    if (!window.XLSX) {
      showToast("Excel kütüphanesi yüklenemedi.", "error");
      return;
    }
    const m = computeMetrics();
    const wb = window.XLSX.utils.book_new();

    const ozetRows = [
      ["MES DEKOR — FİNANS & İŞ TAKİP RAPORU"],
      ["Rapor Tarihi", formatDate(todayIso())],
      [],
      ["Gösterge", "Tutar (TL)"],
      ["Toplam Ciro / Tahsilat", m.totalIncome],
      ["Toplam Gider", m.totalExpense],
      ["Net Kâr (Nakit)", m.netProfit],
      ["Anlaşmalı Proje Cirosu", m.totalContractRevenue],
      ["Bekleyen Alacak", m.totalReceivable],
    ];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ozetRows), "Özet");

    const ggRows = [
      ["Kayıt No", "Tarih", "Tür", "Kategori", "Açıklama", "Proje", "Ödeyen / Tahsil", "Firma / Müşteri", "Ödeme Yöntemi", "Tutar (TL)", "KDV", "Not"],
      ...m.approvedTxns.map((t) => [
        t.code,
        t.txn_date,
        t.txn_type,
        t.category,
        t.description,
        projectById(t.project_id)?.name || "Genel",
        partnerById(t.partner_id)?.full_name || "Şirket Kasası",
        t.counterparty || "",
        t.payment_method,
        Number(t.amount),
        t.vat_status,
        t.notes || "",
      ]),
    ];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ggRows), "Gelir_Gider");

    const prRows = [
      ["Kod", "Proje Adı", "Müşteri", "Tür", "Durum", "Anlaşma (TL)", "Tahsil Edilen (TL)", "Kalan Alacak (TL)", "Proje Gideri (TL)", "Net Kâr (TL)"],
      ...m.approvedProjects.map((p) => {
        const st = m.projectStats.get(Number(p.id));
        return [p.code, p.name, p.customer_name, p.project_type, p.work_status, st.contract, st.income, st.receivable, st.expense, st.netProfit];
      }),
    ];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(prRows), "Yapilan_Isler");

    const ortakRows = [
      ["Ad Soyad", "Görev", "Pay (%)", "Cebinden Ödenen (TL)", "Aldığı Tahsilat (TL)", "Net Katkı (TL)", "Eşit Payı (TL)", "Mahsuplaşma Farkı (TL)"],
      ...m.partnerStats.map((ps) => [
        ps.partner.full_name,
        ps.partner.title,
        Number((ps.shareRatio * 100).toFixed(2)),
        ps.paidExpense,
        ps.collectedIncome,
        ps.netContribution,
        Number(ps.expectedContribution.toFixed(2)),
        Number(ps.balance.toFixed(2)),
      ]),
    ];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ortakRows), "Ortaklar");

    window.XLSX.writeFile(wb, `MES-DEKOR-Finans-${todayIso()}.xlsx`);
    showToast("Excel raporu indirildi.", "success");
  }

  // ==================== MODALS: GOAL EDITOR (ADMIN) ====================
  function openGoalModal(goalId = null) {
    if (!isAdmin()) return;
    const existing = goalId && goalId !== "new" ? state.goals.find((g) => Number(g.id) === Number(goalId)) : null;
    const metric = existing ? existing.metric_type : "net_profit";

    openModal(`
      <div class="modal-head">
        <h3>${existing ? "Hedefi Düzenle" : "Yeni Hedef Ekle"}</h3>
        <button type="button" class="modal-close" data-close-modal aria-label="Kapat">×</button>
      </div>
      <form id="goalForm">
        <div class="modal-body">
          <div class="field">
            <label for="goalTitle">Hedef Başlığı</label>
            <input id="goalTitle" type="text" required placeholder="Örn: Mame'nin Bedelli Parası" value="${existing ? esc(existing.title) : ""}" />
          </div>
          <div class="form-grid-2">
            <div class="field">
              <label for="goalTarget">Hedef Tutarı (₺)</label>
              <input id="goalTarget" type="number" step="0.01" min="1" required value="${existing ? esc(existing.target_amount) : "500000"}" />
            </div>
            <div class="field">
              <label for="goalDeadline">Son Gün (Tarih)</label>
              <input id="goalDeadline" type="date" value="${existing?.deadline ? esc(existing.deadline) : "2027-02-10"}" />
            </div>
          </div>
          <div class="field">
            <label for="goalMetric">İlerleme Nereden Hesaplansın?</label>
            <select id="goalMetric">
              <option value="net_profit" ${metric === "net_profit" ? "selected" : ""}>Net Kâr (Nakit: Tahsilat - Gider)</option>
              <option value="total_income" ${metric === "total_income" ? "selected" : ""}>Toplam Ciro / Tahsilat</option>
              <option value="contract_revenue" ${metric === "contract_revenue" ? "selected" : ""}>Anlaşmalı Proje Cirosu</option>
              <option value="manual" ${metric === "manual" ? "selected" : ""}>Manuel Biriken Tutar (Elle Güncelle)</option>
            </select>
          </div>
          <div class="field ${metric === "manual" ? "" : "hidden"}" id="goalManualWrap" style="margin-bottom:0;">
            <label for="goalManual">Şu Ana Kadar Biriken Tutar (₺)</label>
            <input id="goalManual" type="number" step="0.01" min="0" value="${existing ? esc(existing.manual_amount || 0) : "0"}" />
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn btn-outline" data-close-modal>Vazgeç</button>
          <button type="submit" id="goalSaveBtn" class="btn btn-primary">Kaydet</button>
        </div>
      </form>
    `);

    $("#goalMetric").addEventListener("change", (e) => {
      $("#goalManualWrap").classList.toggle("hidden", e.target.value !== "manual");
    });

    $("#goalForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#goalSaveBtn");
      btn.disabled = true;
      btn.textContent = "Kaydediliyor...";
      try {
        const payload = {
          title: $("#goalTitle").value.trim(),
          target_amount: Number($("#goalTarget").value),
          deadline: $("#goalDeadline").value || null,
          metric_type: $("#goalMetric").value,
          manual_amount: $("#goalMetric").value === "manual" ? (Number($("#goalManual").value) || 0) : 0,
        };
        if (existing) {
          const { error } = await db.from("company_goals").update(payload).eq("id", existing.id);
          if (error) throw error;
        } else {
          payload.created_by = state.me.id;
          payload.is_active = true;
          const { error } = await db.from("company_goals").insert(payload);
          if (error) throw error;
        }
        closeModal();
        showToast("Hedef güncellendi.", "success");
        await loadAllData();
      } catch (err) {
        showToast(err.message || "Hedef kaydedilemedi.", "error");
        btn.disabled = false;
        btn.textContent = "Kaydet";
      }
    });
  }

  // ==================== EVENT BINDING ====================
  function bindTabEvents() {
    document.querySelectorAll("[data-goto-tab]").forEach((el) => {
      el.addEventListener("click", () => setTab(el.dataset.gotoTab));
    });
    document.querySelectorAll("[data-open-txn-modal]").forEach((el) => {
      el.addEventListener("click", () => openTransactionModal());
    });
    document.querySelectorAll("[data-open-project-modal]").forEach((el) => {
      el.addEventListener("click", () => openProjectModal());
    });
    document.querySelectorAll("[data-open-transfer-modal]").forEach((el) => {
      el.addEventListener("click", () => openTransferModal());
    });
    document.querySelectorAll("[data-project-status-filter]").forEach((el) => {
      el.addEventListener("click", () => {
        state.projectFilterStatus = el.dataset.projectStatusFilter;
        renderActiveTab();
      });
    });
    document.querySelectorAll("[data-project-add-txn]").forEach((el) => {
      el.addEventListener("click", () => openTransactionModal(null, {
        project_id: el.dataset.projectAddTxn,
        txn_type: el.dataset.txnType,
      }));
    });
    document.querySelectorAll("[data-edit-txn]").forEach((el) => {
      el.addEventListener("click", () => openTransactionModal(el.dataset.editTxn));
    });
    document.querySelectorAll("[data-delete-txn]").forEach((el) => {
      el.addEventListener("click", () => deleteRecord("transactions", el.dataset.deleteTxn, "gelir/gider"));
    });
    document.querySelectorAll("[data-edit-project]").forEach((el) => {
      el.addEventListener("click", () => openProjectModal(el.dataset.editProject));
    });
    document.querySelectorAll("[data-delete-project]").forEach((el) => {
      el.addEventListener("click", () => deleteRecord("projects", el.dataset.deleteProject, "iş/proje"));
    });
    document.querySelectorAll("[data-delete-transfer]").forEach((el) => {
      el.addEventListener("click", () => deleteRecord("partner_transfers", el.dataset.deleteTransfer, "transfer"));
    });
    document.querySelectorAll("[data-view-receipt]").forEach((el) => {
      el.addEventListener("click", () => viewReceipt(el.dataset.viewReceipt));
    });
    document.querySelectorAll("[data-manage-partner]").forEach((el) => {
      el.addEventListener("click", () => openManagePartnerModal(el.dataset.managePartner));
    });
    document.querySelectorAll("[data-edit-goal]").forEach((el) => {
      el.addEventListener("click", () => openGoalModal(el.dataset.editGoal));
    });
    document.querySelectorAll("[data-prefill-transfer]").forEach((el) => {
      el.addEventListener("click", () => {
        const [fromId, toId, amount] = el.dataset.prefillTransfer.split(":");
        openTransferModal({ fromId, toId, amount });
      });
    });
    document.querySelectorAll("[data-approve-kind]").forEach((el) => {
      el.addEventListener("click", () => approveItem(el.dataset.approveKind, el.dataset.approveId));
    });
    document.querySelectorAll("[data-reject-kind]").forEach((el) => {
      el.addEventListener("click", () => openRejectModal(el.dataset.rejectKind, el.dataset.rejectId));
    });
    document.querySelectorAll("[data-cancel-pending-kind]").forEach((el) => {
      el.addEventListener("click", () => {
        const k = el.dataset.cancelPendingKind;
        const table = k === "transaction" ? "transactions" : k === "project" ? "projects" : "partner_transfers";
        deleteRecord(table, el.dataset.cancelPendingId, "bekleyen kayıt");
      });
    });

    const ledgerExportBtn = $("#ledgerExportBtn");
    if (ledgerExportBtn) ledgerExportBtn.addEventListener("click", exportExcel);

    // Ledger filter bindings
    const fltSearch = $("#fltSearch");
    if (fltSearch) {
      fltSearch.addEventListener("input", (e) => {
        state.filters.search = e.target.value;
        renderActiveTab();
        const input = $("#fltSearch");
        if (input) {
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        }
      });
      $("#fltType").addEventListener("change", (e) => { state.filters.type = e.target.value; renderActiveTab(); });
      $("#fltCategory").addEventListener("change", (e) => { state.filters.category = e.target.value; renderActiveTab(); });
      $("#fltProject").addEventListener("change", (e) => { state.filters.projectId = e.target.value; renderActiveTab(); });
      $("#fltPartner").addEventListener("change", (e) => { state.filters.partnerId = e.target.value; renderActiveTab(); });
      $("#fltApproval").addEventListener("change", (e) => { state.filters.approval = e.target.value; renderActiveTab(); });
    }
  }

  // ==================== VIEW SWITCHING & BOOT ====================
  function showAuthView(errorMsg = "") {
    $("#appView").classList.add("hidden");
    $("#authView").classList.remove("hidden");
    const errEl = $("#loginError");
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }
  }

  function showAppView() {
    $("#authView").classList.add("hidden");
    $("#appView").classList.remove("hidden");
  }

  async function enterSession(session) {
    state.session = session;
    try {
      await loadAllData();
      showAppView();
      subscribeRealtime();
    } catch (err) {
      showAuthView(err.message || "Veriler yüklenemedi.");
    }
  }

  function initGlobalEvents() {
    $("#loginForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = $("#loginSubmitBtn");
      const errEl = $("#loginError");
      errEl.classList.add("hidden");
      btn.disabled = true;
      btn.textContent = "Giriş yapılıyor...";

      const { data, error } = await db.auth.signInWithPassword({
        email: $("#loginEmail").value.trim(),
        password: $("#loginPassword").value,
      });

      btn.disabled = false;
      btn.textContent = "Giriş Yap";

      if (error || !data?.session) {
        errEl.textContent = "E-posta veya şifre hatalı. Lütfen bilgilerinizi kontrol edin.";
        errEl.classList.remove("hidden");
        return;
      }

      await enterSession(data.session);
    });

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => setTab(btn.dataset.tab));
    });

    $("#headerAddTxnBtn").addEventListener("click", () => openTransactionModal());
    $("#headerPendingBtn").addEventListener("click", () => setTab("approvals"));
    $("#userMenuBtn").addEventListener("click", openProfileModal);
    $("#navExportExcelBtn").addEventListener("click", exportExcel);

    $("#modalBackdrop").addEventListener("click", (e) => {
      if (e.target === $("#modalBackdrop")) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !$("#modalBackdrop").classList.contains("hidden")) closeModal();
    });
  }

  async function boot() {
    initGlobalEvents();
    const { data } = await db.auth.getSession();
    if (data?.session) {
      await enterSession(data.session);
    } else {
      showAuthView();
    }
  }

  boot();
})();

(function () {
  "use strict";

  const Store = window.WaferStore;
  const COLUMNS = [
    { key: "name", label: "wafer 名稱", type: "text" },
    { key: "lotId", label: "LOT ID", type: "text" },
    { key: "pcs", label: "PCS", type: "number" },
    { key: "updatedAt", label: "更新時間", type: "text" },
    { key: "status", label: "狀態", type: "text" },
    { key: "tool", label: "使用機台", type: "text" },
    { key: "user", label: "使用者", type: "text" },
    { key: "note", label: "備註", type: "text" }
  ];
  const OPTION_META = {
    statuses: { label: "狀態", field: "status", listId: "listStatuses", countId: "countStatuses" },
    tools: { label: "使用機台", field: "tool", listId: "listTools", countId: "countTools" },
    users: { label: "使用者", field: "user", listId: "listUsers", countId: "countUsers" }
  };
  const STATUS_ROW_CLASS_MAP = {
    "使用中": "row-status-in-use",
    "待送洗": "row-status-pending-clean",
    "送洗中": "row-status-cleaning"
  };
  const ALL_STATUS_ROW_CLASSES = Object.values(STATUS_ROW_CLASS_MAP);

  const Remote = window.Remote;
  let state = Store.createEmptyState();
  let isAdminAuthenticated = false;
  let adminPassword = "";
  let isLoaded = false;
  let lastSnapshot = "";
  let inflightWrites = 0;
  let adminDirty = false;
  let adminInflight = 0;
  let adminApplySelections = false;
  let adminSaveTimer = null;
  let searchQuery = "";
  let sortConfig = { col: null, dir: null }; // dir: "asc" | "desc" | null
  let columnFilters = {}; // { [colKey]: Set<string> }
  let activePopoverCol = null;
  let noteTimers = {};
  let editingOption = null; // { type, index }
  const modifiedRowIds = new Set();

  // DOM 參照
  const el = {
    tableBody: document.getElementById("waferTableBody"),
    emptyState: document.getElementById("emptyState"),
    searchInput: document.getElementById("searchInput"),
    btnClearSearch: document.getElementById("btnClearSearch"),
    activeFilters: document.getElementById("activeFilters"),
    btnClearAllFilters: document.getElementById("btnClearAllFilters"),
    btnResetEmpty: document.getElementById("btnResetEmpty"),
    resultCount: document.getElementById("resultCount"),
    optionsHint: document.getElementById("optionsHint"),
    statTotalRows: document.getElementById("statTotalRows"),
    statTotalPcs: document.getElementById("statTotalPcs"),
    statReady: document.getElementById("statReady"),
    statPending: document.getElementById("statPending"),
    statMissing: document.getElementById("statMissing"),
    btnExportCsv: document.getElementById("btnExportCsv"),
    btnOpenAdmin: document.getElementById("btnOpenAdmin"),
    // Popover
    popover: document.getElementById("filterPopover"),
    popoverTitle: document.getElementById("popoverTitle"),
    btnClosePopover: document.getElementById("btnClosePopover"),
    btnSortAsc: document.getElementById("btnSortAsc"),
    btnSortDesc: document.getElementById("btnSortDesc"),
    popoverSearchInput: document.getElementById("popoverSearchInput"),
    btnPopoverSelectAll: document.getElementById("btnPopoverSelectAll"),
    btnPopoverSelectNone: document.getElementById("btnPopoverSelectNone"),
    popoverList: document.getElementById("popoverList"),
    btnPopoverClear: document.getElementById("btnPopoverClear"),
    btnPopoverApply: document.getElementById("btnPopoverApply"),
    // Modals
    loginModal: document.getElementById("loginModal"),
    loginForm: document.getElementById("loginForm"),
    adminPasswordInput: document.getElementById("adminPasswordInput"),
    btnToggleLoginPw: document.getElementById("btnToggleLoginPw"),
    loginError: document.getElementById("loginError"),
    adminModal: document.getElementById("adminModal"),
    btnLockAdmin: document.getElementById("btnLockAdmin"),
    // Admin Rules
    ruleForm: document.getElementById("ruleForm"),
    ruleNameInput: document.getElementById("ruleNameInput"),
    waferNameDatalist: document.getElementById("waferNameDatalist"),
    ruleStatusSelect: document.getElementById("ruleStatusSelect"),
    ruleLotInput: document.getElementById("ruleLotInput"),
    rulesTableBody: document.getElementById("rulesTableBody"),
    // Admin Rows
    batchDateInput: document.getElementById("batchDateInput"),
    btnUseToday: document.getElementById("btnUseToday"),
    btnApplyBatchDate: document.getElementById("btnApplyBatchDate"),
    btnClearModifiedRows: document.getElementById("btnClearModifiedRows"),
    btnAddRow: document.getElementById("btnAddRow"),
    btnClearSelections: document.getElementById("btnClearSelections"),
    adminRowsTableBody: document.getElementById("adminRowsTableBody"),
    // Admin System
    btnExportJson: document.getElementById("btnExportJson"),
    inputImportJson: document.getElementById("inputImportJson"),
    btnAdminExportCsv: document.getElementById("btnAdminExportCsv"),
    changePasswordForm: document.getElementById("changePasswordForm"),
    currentPwInput: document.getElementById("currentPwInput"),
    newPwInput: document.getElementById("newPwInput"),
    confirmPwInput: document.getElementById("confirmPwInput"),
    btnFactoryReset: document.getElementById("btnFactoryReset"),
    toastContainer: document.getElementById("toastContainer")
  };

  function getRowStatusClass(status) {
    return STATUS_ROW_CLASS_MAP[String(status || "").trim()] || "";
  }

  function applyRowStatusClass(tr, status) {
    if (!tr) return;
    tr.classList.remove(...ALL_STATUS_ROW_CLASSES);
    const cls = getRowStatusClass(status);
    if (cls) tr.classList.add(cls);
  }

  function getValidModifiedRowIds() {
    const existing = new Set(state.rows.map((r) => r.id));
    for (const id of Array.from(modifiedRowIds)) {
      if (!existing.has(id)) modifiedRowIds.delete(id);
    }
    return modifiedRowIds;
  }

  function updateBatchDateButton() {
    const count = getValidModifiedRowIds().size;
    if (el.btnApplyBatchDate) {
      el.btnApplyBatchDate.textContent = `套用到已更動列 (${count})`;
    }
    if (el.btnClearModifiedRows) {
      el.btnClearModifiedRows.classList.toggle("hidden", count === 0);
    }
  }

  function markRowModified(rowId) {
    if (!rowId) return;
    modifiedRowIds.add(rowId);
    updateBatchDateButton();
  }

  // ---- 共用資料同步 ----
  function friendlyError(err) {
    if (!err) return "未知錯誤";
    if (err.network) return "無法連線到共用資料庫";
    if (err.code === "42501") return "管理員密碼錯誤或已被變更，請重新登入後台";
    if (err.code === "22023") return "資料不合法（可能選項已被管理員修改）";
    return err.message || "未知錯誤";
  }

  function setSyncStatus(ok, text) {
    const node = document.getElementById("syncStatus");
    if (!node) return;
    node.textContent = text || (ok ? "已連線至共用資料" : "連線失敗，重試中…");
    node.classList.toggle("sync-ok", Boolean(ok));
    node.classList.toggle("sync-bad", !ok);
  }

  function trackWrite(promise) {
    inflightWrites++;
    return promise.finally(() => { inflightWrites--; });
  }

  // 前台：只改 狀態／使用機台／使用者／備註 的單一欄位
  function saveSelection(rowId, field, value) {
    trackWrite(Remote.setSelection(rowId, field, value)).catch((err) => {
      showToast("儲存失敗：" + friendlyError(err), "error");
      refreshFromRemote(true);
    });
  }

  // 後台：整份設定與資料列儲存（防抖）；applySelections=true 時連同選取一起覆蓋
  function persist(applySelections) {
    if (!isAdminAuthenticated) return;
    if (applySelections === true) adminApplySelections = true;
    adminDirty = true;
    clearTimeout(adminSaveTimer);
    adminSaveTimer = setTimeout(async () => {
      const apply = adminApplySelections;
      adminApplySelections = false;
      adminDirty = false;
      adminInflight++;
      try {
        await Remote.adminSave(adminPassword, state, apply);
        setSyncStatus(true);
      } catch (err) {
        showToast("後台儲存失敗：" + friendlyError(err), "error");
        await refreshFromRemote(true);
      } finally {
        adminInflight--;
      }
    }, 400);
  }

  function isModalOpen() {
    return !el.adminModal.classList.contains("hidden") || !el.loginModal.classList.contains("hidden");
  }

  function isUserEditingTable() {
    const a = document.activeElement;
    return Boolean(a && el.tableBody.contains(a) && (a.matches("select") || a.matches("input")));
  }

  function isBusyForRefresh() {
    return inflightWrites > 0 || adminDirty || adminInflight > 0 || isModalOpen() || isUserEditingTable();
  }

  async function refreshFromRemote(force) {
    try {
      const remote = await Remote.fetchState();
      setSyncStatus(true);
      const snap = JSON.stringify(remote);
      if (isLoaded && !force && snap === lastSnapshot) return;
      if (isLoaded && !force && isBusyForRefresh()) return; // 下個週期再套用，避免打斷正在操作的人
      lastSnapshot = snap;
      state = Store.sanitizeState(remote);
      isLoaded = true;
      renderTable();
      if (isAdminAuthenticated && !el.adminModal.classList.contains("hidden")) renderAdminAll();
    } catch (err) {
      setSyncStatus(false);
      if (!isLoaded) {
        el.tableBody.innerHTML = `<tr><td colspan="8" style="padding:34px;text-align:center;color:var(--amber);">無法載入共用資料：${escapeHtml(friendlyError(err))}（系統會自動重試）</td></tr>`;
      }
    }
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}/${m}/${day}`;
  }

  function showToast(message, type = "info") {
    const node = document.createElement("div");
    node.className = "toast" + (type === "error" ? " toast-error" : type === "warn" ? " toast-warn" : "");
    node.textContent = message;
    el.toastContainer.appendChild(node);
    setTimeout(() => {
      node.style.opacity = "0";
      node.style.transition = "opacity 0.25s ease";
      setTimeout(() => node.remove(), 260);
    }, 2800);
  }

  function getColumnDisplayValue(row, colKey) {
    if (colKey === "lotId") return Store.resolveLotId(row, state.lotRules).text;
    if (colKey === "pcs") return String(row.pcs);
    return String(row[colKey] || "");
  }

  function getFilteredAndSortedRows() {
    const q = searchQuery.trim().toLowerCase();
    let list = state.rows.filter((row) => {
      // 全域搜尋
      if (q) {
        const lotInfo = Store.resolveLotId(row, state.lotRules);
        const haystack = [row.name, lotInfo.text, row.pcs, row.updatedAt, row.status, row.tool, row.user, row.note]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      // 欄位篩選
      for (const colKey of Object.keys(columnFilters)) {
        const selectedSet = columnFilters[colKey];
        if (!selectedSet) continue;
        const val = getColumnDisplayValue(row, colKey);
        if (!selectedSet.has(val)) return false;
      }
      return true;
    });

    if (sortConfig.col && sortConfig.dir) {
      const col = sortConfig.col;
      const factor = sortConfig.dir === "asc" ? 1 : -1;
      list = list.slice().sort((a, b) => {
        if (col === "pcs") {
          return (Number(a.pcs) - Number(b.pcs)) * factor;
        }
        const va = getColumnDisplayValue(a, col);
        const vb = getColumnDisplayValue(b, col);
        return va.localeCompare(vb, "zh-Hant", { numeric: true }) * factor;
      });
    }

    return list;
  }

  function buildSelectOptionsHtml(options, currentValue) {
    const placeholder = options.length === 0 ? "請至後台新增" : "請選擇";
    let html = `<option value="">${placeholder}</option>`;
    const exists = options.includes(currentValue);
    options.forEach((opt) => {
      const sel = opt === currentValue ? " selected" : "";
      html += `<option value="${escapeHtml(opt)}"${sel}>${escapeHtml(opt)}</option>`;
    });
    if (currentValue && !exists) {
      html += `<option value="${escapeHtml(currentValue)}" selected>${escapeHtml(currentValue)}</option>`;
    }
    return html;
  }

  function createLotBadgeHtml(lotInfo) {
    if (lotInfo.state === "ready") {
      return `<span class="lot-pill lot-ready" title="LOT ID：${escapeHtml(lotInfo.text)}（來源：${escapeHtml(lotInfo.source)}）">
        <span class="lot-text">${escapeHtml(lotInfo.text)}</span>
        <button type="button" class="lot-copy-btn" data-copy-lot="${escapeHtml(lotInfo.text)}" title="一鍵複製 LOT ID：${escapeHtml(lotInfo.text)}" aria-label="複製 LOT ID ${escapeHtml(lotInfo.text)}">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" stroke-width="1.5"/>
            <path d="M10.5 5.5V3.8A1.3 1.3 0 0 0 9.2 2.5H3.8A1.3 1.3 0 0 0 2.5 3.8v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span>複製</span>
        </button>
      </span>`;
    }
    if (lotInfo.state === "missing") {
      return `<span class="lot-pill lot-missing" title="請至管理員後台設定此列獨立 LOT ID 或「wafer 名稱＋狀態」規則">${escapeHtml(lotInfo.text)}</span>`;
    }
    return `<span class="lot-pill lot-pending">${escapeHtml(lotInfo.text)}</span>`;
  }

  function updateStats() {
    let totalPcs = 0;
    let readyCount = 0;
    let pendingCount = 0;
    let missingCount = 0;
    state.rows.forEach((row) => {
      totalPcs += Number(row.pcs) || 0;
      const info = Store.resolveLotId(row, state.lotRules);
      if (info.state === "ready") readyCount++;
      else if (info.state === "missing") missingCount++;
      else pendingCount++;
    });
    el.statTotalRows.textContent = String(state.rows.length);
    el.statTotalPcs.textContent = String(totalPcs);
    el.statReady.textContent = String(readyCount);
    el.statPending.textContent = String(pendingCount);
    if (missingCount > 0) {
      el.statMissing.textContent = `另 ${missingCount} 筆未設定 LOT ID`;
      el.statMissing.classList.remove("hidden");
    } else {
      el.statMissing.classList.add("hidden");
    }

    const { statuses, tools, users } = state.options;
    if (!statuses.length || !tools.length || !users.length) {
      const missing = [];
      if (!statuses.length) missing.push("狀態");
      if (!tools.length) missing.push("使用機台");
      if (!users.length) missing.push("使用者");
      el.optionsHint.textContent = `尚未建立下拉選項：${missing.join("、")}（請由「管理員後台」新增）`;
    } else {
      el.optionsHint.textContent = `選項數：狀態 ${statuses.length}｜機台 ${tools.length}｜使用者 ${users.length}`;
    }
  }

  function updateHeaderFilterIndicators() {
    document.querySelectorAll(".filter-btn").forEach((btn) => {
      const col = btn.dataset.filterCol;
      const isFiltered = Boolean(columnFilters[col]);
      const isSorted = sortConfig.col === col && Boolean(sortConfig.dir);
      btn.classList.toggle("active", isFiltered || isSorted);
      btn.classList.toggle("sorted-asc", isSorted && sortConfig.dir === "asc");
      btn.classList.toggle("sorted-desc", isSorted && sortConfig.dir === "desc");
    });

    const chips = [];
    Object.keys(columnFilters).forEach((colKey) => {
      const colDef = COLUMNS.find((c) => c.key === colKey);
      const count = columnFilters[colKey].size;
      chips.push(
        `<span class="filter-chip">${escapeHtml(colDef ? colDef.label : colKey)}：${count} 項` +
        `<button type="button" data-remove-filter="${escapeHtml(colKey)}" title="移除此欄篩選">✕</button></span>`
      );
    });
    if (sortConfig.col && sortConfig.dir) {
      const colDef = COLUMNS.find((c) => c.key === sortConfig.col);
      chips.push(
        `<span class="filter-chip">排序：${escapeHtml(colDef ? colDef.label : sortConfig.col)} ${sortConfig.dir === "asc" ? "▲" : "▼"}` +
        `<button type="button" data-remove-sort="1" title="移除排序">✕</button></span>`
      );
    }
    el.activeFilters.innerHTML = chips.join("");
    const hasAny = chips.length > 0 || Boolean(searchQuery.trim());
    el.btnClearAllFilters.classList.toggle("hidden", !hasAny);
  }

  function renderTable() {
    const rows = getFilteredAndSortedRows();
    updateStats();
    updateHeaderFilterIndicators();
    el.resultCount.textContent = `顯示 ${rows.length} / ${state.rows.length} 筆`;

    if (rows.length === 0) {
      el.tableBody.innerHTML = "";
      el.emptyState.classList.remove("hidden");
      return;
    }
    el.emptyState.classList.add("hidden");

    const showGroupBorder = !sortConfig.col;
    let prevName = null;
    const html = rows.map((row, idx) => {
      const isGroupStart = showGroupBorder && idx > 0 && row.name !== prevName;
      prevName = row.name;
      const lotInfo = Store.resolveLotId(row, state.lotRules);
      const rowClasses = [isGroupStart ? "group-start" : "", getRowStatusClass(row.status)]
        .filter(Boolean)
        .join(" ");

      return `<tr data-row-id="${escapeHtml(row.id)}" class="${rowClasses}">
        <td class="cell-name">${escapeHtml(row.name)}</td>
        <td class="cell-lot">${createLotBadgeHtml(lotInfo)}</td>
        <td class="cell-pcs">${escapeHtml(row.pcs)}</td>
        <td class="cell-date">${escapeHtml(row.updatedAt)}</td>
        <td>
          <select class="cell-select ${row.status ? "is-filled" : "is-empty"}" data-field="status" aria-label="${escapeHtml(row.name)} 狀態">
            ${buildSelectOptionsHtml(state.options.statuses, row.status)}
          </select>
        </td>
        <td>
          <select class="cell-select ${row.tool ? "is-filled" : "is-empty"}" data-field="tool" aria-label="${escapeHtml(row.name)} 使用機台">
            ${buildSelectOptionsHtml(state.options.tools, row.tool)}
          </select>
        </td>
        <td>
          <select class="cell-select ${row.user ? "is-filled" : "is-empty"}" data-field="user" aria-label="${escapeHtml(row.name)} 使用者">
            ${buildSelectOptionsHtml(state.options.users, row.user)}
          </select>
        </td>
        <td>
          <input type="text" class="cell-note-input" data-field="note" value="${escapeHtml(row.note)}" placeholder="輸入備註..." aria-label="${escapeHtml(row.name)} 備註" />
        </td>
      </tr>`;
    }).join("");

    el.tableBody.innerHTML = html;
  }

  // 主表格事件（委派）
  el.tableBody.addEventListener("change", (e) => {
    const target = e.target;
    if (!target.matches(".cell-select")) return;
    const tr = target.closest("tr");
    if (!tr) return;
    const row = state.rows.find((r) => r.id === tr.dataset.rowId);
    if (!row) return;

    const field = target.dataset.field;
    const prevValue = row[field];
    row[field] = target.value;
    target.classList.toggle("is-filled", Boolean(row[field]));
    target.classList.toggle("is-empty", !row[field]);
    if (field === "status") {
      applyRowStatusClass(tr, row.status);
    }
    if (row[field] !== prevValue) {
      markRowModified(row.id);
    }

    saveSelection(row.id, field, row[field]);
    // 立即更新該列 LOT ID（維持不重新渲染整張表，確保焦點不跳動）
    const lotCell = tr.querySelector(".cell-lot");
    if (lotCell) {
      lotCell.innerHTML = createLotBadgeHtml(Store.resolveLotId(row, state.lotRules));
    }
    updateStats();

    // 若該欄位有作用中的篩選器，才重繪以符合篩選條件
    if (columnFilters[field] || columnFilters.lotId || sortConfig.col === field || sortConfig.col === "lotId") {
      renderTable();
    }
  });

  el.tableBody.addEventListener("input", (e) => {
    const target = e.target;
    if (!target.matches(".cell-note-input")) return;
    const tr = target.closest("tr");
    if (!tr) return;
    const rowId = tr.dataset.rowId;
    const row = state.rows.find((r) => r.id === rowId);
    if (!row) return;

    if (target.value !== row.note) {
      markRowModified(rowId);
    }
    row.note = target.value;
    clearTimeout(noteTimers[rowId]);
    noteTimers[rowId] = setTimeout(() => {
      saveSelection(rowId, "note", row.note);
    }, 500);
  });

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // fallback below
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  el.tableBody.addEventListener("click", async (e) => {
    const btn = e.target.closest(".lot-copy-btn");
    if (!btn) return;
    const lotText = btn.dataset.copyLot || "";
    if (!lotText) return;
    const ok = await copyTextToClipboard(lotText);
    if (!ok) {
      showToast("複製失敗，請手動選取 LOT ID", "error");
      return;
    }
    const label = btn.querySelector("span");
    if (label) label.textContent = "已複製";
    btn.classList.add("is-copied");
    clearTimeout(btn._copiedTimer);
    btn._copiedTimer = setTimeout(() => {
      if (label) label.textContent = "複製";
      btn.classList.remove("is-copied");
    }, 1400);
    showToast(`已複製 LOT ID：${lotText}`);
  });

  // 搜尋與篩選列
  el.searchInput.addEventListener("input", () => {
    searchQuery = el.searchInput.value;
    el.btnClearSearch.classList.toggle("hidden", !searchQuery);
    renderTable();
  });

  el.btnClearSearch.addEventListener("click", () => {
    searchQuery = "";
    el.searchInput.value = "";
    el.btnClearSearch.classList.add("hidden");
    renderTable();
  });

  function clearAllFiltersAndSearch() {
    searchQuery = "";
    el.searchInput.value = "";
    el.btnClearSearch.classList.add("hidden");
    columnFilters = {};
    sortConfig = { col: null, dir: null };
    closePopover();
    renderTable();
  }

  el.btnClearAllFilters.addEventListener("click", clearAllFiltersAndSearch);
  el.btnResetEmpty.addEventListener("click", clearAllFiltersAndSearch);

  el.activeFilters.addEventListener("click", (e) => {
    const rmFilter = e.target.dataset.removeFilter;
    if (rmFilter) {
      delete columnFilters[rmFilter];
      renderTable();
      return;
    }
    if (e.target.dataset.removeSort) {
      sortConfig = { col: null, dir: null };
      renderTable();
    }
  });

  // Popover 篩選 / 排序
  function openPopover(colKey, anchorEl) {
    activePopoverCol = colKey;
    const colDef = COLUMNS.find((c) => c.key === colKey);
    el.popoverTitle.textContent = `${colDef ? colDef.label : colKey} — 篩選與排序`;
    el.popoverSearchInput.value = "";
    el.btnSortAsc.classList.toggle("active", sortConfig.col === colKey && sortConfig.dir === "asc");
    el.btnSortDesc.classList.toggle("active", sortConfig.col === colKey && sortConfig.dir === "desc");

    renderPopoverValues(colKey, "");

    el.popover.classList.remove("hidden");
    const rect = anchorEl.getBoundingClientRect();
    const popRect = el.popover.getBoundingClientRect();
    let left = rect.right - popRect.width;
    if (left < 12) left = 12;
    if (left + popRect.width > window.innerWidth - 12) {
      left = window.innerWidth - popRect.width - 12;
    }
    let top = rect.bottom + 8;
    if (top + popRect.height > window.innerHeight - 12) {
      top = Math.max(12, rect.top - popRect.height - 8);
    }
    el.popover.style.left = `${left}px`;
    el.popover.style.top = `${top}px`;
  }

  function renderPopoverValues(colKey, keyword) {
    const counts = new Map();
    state.rows.forEach((row) => {
      const val = getColumnDisplayValue(row, colKey);
      counts.set(val, (counts.get(val) || 0) + 1);
    });
    const keys = Array.from(counts.keys()).sort((a, b) => {
      if (colKey === "pcs") return Number(a) - Number(b);
      if (a === "") return 1;
      if (b === "") return -1;
      return a.localeCompare(b, "zh-Hant", { numeric: true });
    });

    const kw = keyword.trim().toLowerCase();
    const currentSet = columnFilters[colKey];
    const itemsHtml = keys
      .filter((k) => {
        if (!kw) return true;
        const label = k === "" ? "（空白）" : k;
        return label.toLowerCase().includes(kw);
      })
      .map((k) => {
        const label = k === "" ? "（空白）" : k;
        const checked = !currentSet || currentSet.has(k) ? " checked" : "";
        return `<div class="popover-item">
          <label>
            <input type="checkbox" value="${escapeHtml(k)}"${checked} />
            <span title="${escapeHtml(label)}">${escapeHtml(label)}</span>
          </label>
          <span class="popover-item-count">${counts.get(k)}</span>
        </div>`;
      })
      .join("");

    el.popoverList.innerHTML = itemsHtml || `<div class="option-empty">無符合項目</div>`;
  }

  function closePopover() {
    activePopoverCol = null;
    el.popover.classList.add("hidden");
  }

  document.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const colKey = btn.dataset.filterCol;
      if (activePopoverCol === colKey && !el.popover.classList.contains("hidden")) {
        closePopover();
      } else {
        openPopover(colKey, btn);
      }
    });
  });

  el.btnClosePopover.addEventListener("click", closePopover);
  el.popoverSearchInput.addEventListener("input", () => {
    if (activePopoverCol) renderPopoverValues(activePopoverCol, el.popoverSearchInput.value);
  });
  el.btnPopoverSelectAll.addEventListener("click", () => {
    el.popoverList.querySelectorAll('input[type="checkbox"]').forEach((cb) => (cb.checked = true));
  });
  el.btnPopoverSelectNone.addEventListener("click", () => {
    el.popoverList.querySelectorAll('input[type="checkbox"]').forEach((cb) => (cb.checked = false));
  });
  el.btnSortAsc.addEventListener("click", () => {
    if (!activePopoverCol) return;
    sortConfig = { col: activePopoverCol, dir: "asc" };
    closePopover();
    renderTable();
  });
  el.btnSortDesc.addEventListener("click", () => {
    if (!activePopoverCol) return;
    sortConfig = { col: activePopoverCol, dir: "desc" };
    closePopover();
    renderTable();
  });
  el.btnPopoverClear.addEventListener("click", () => {
    if (!activePopoverCol) return;
    delete columnFilters[activePopoverCol];
    if (sortConfig.col === activePopoverCol) sortConfig = { col: null, dir: null };
    closePopover();
    renderTable();
  });
  el.btnPopoverApply.addEventListener("click", () => {
    if (!activePopoverCol) return;
    const allCbs = Array.from(el.popoverList.querySelectorAll('input[type="checkbox"]'));
    const checkedVals = allCbs.filter((cb) => cb.checked).map((cb) => cb.value);

    // 判斷是否為所有可能值都被勾選（若是則視同清除篩選）
    const totalUniqueValues = new Set(state.rows.map((r) => getColumnDisplayValue(r, activePopoverCol))).size;
    if (checkedVals.length === totalUniqueValues && !el.popoverSearchInput.value.trim()) {
      delete columnFilters[activePopoverCol];
    } else {
      columnFilters[activePopoverCol] = new Set(checkedVals);
    }
    closePopover();
    renderTable();
  });

  document.addEventListener("click", (e) => {
    if (!el.popover.classList.contains("hidden") && !el.popover.contains(e.target) && !e.target.closest(".filter-btn")) {
      closePopover();
    }
  });

  // Modal 開關
  function openModal(id) {
    const node = document.getElementById(id);
    if (node) node.classList.remove("hidden");
  }
  function closeModal(id) {
    const node = document.getElementById(id);
    if (node) node.classList.add("hidden");
  }
  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!el.popover.classList.contains("hidden")) closePopover();
      else if (!el.loginModal.classList.contains("hidden")) closeModal("loginModal");
      else if (!el.adminModal.classList.contains("hidden")) closeModal("adminModal");
    }
  });

  // 管理員登入流程
  el.btnOpenAdmin.addEventListener("click", () => {
    closePopover();
    if (isAdminAuthenticated) {
      renderAdminAll();
      openModal("adminModal");
    } else {
      el.adminPasswordInput.value = "";
      el.loginError.classList.add("hidden");
      openModal("loginModal");
      setTimeout(() => el.adminPasswordInput.focus(), 60);
    }
  });

  el.btnToggleLoginPw.addEventListener("click", () => {
    const isPw = el.adminPasswordInput.type === "password";
    el.adminPasswordInput.type = isPw ? "text" : "password";
    el.btnToggleLoginPw.textContent = isPw ? "隱藏" : "顯示";
  });

  el.loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const entered = el.adminPasswordInput.value;
    try {
      const ok = await Remote.adminCheck(entered);
      if (ok === true) {
        isAdminAuthenticated = true;
        adminPassword = entered;
        closeModal("loginModal");
        await refreshFromRemote(true);
        renderAdminAll();
        openModal("adminModal");
        showToast("已進入管理員後台");
      } else {
        el.loginError.textContent = "密碼錯誤，請再試一次。";
        el.loginError.classList.remove("hidden");
        el.adminPasswordInput.select();
      }
    } catch (err) {
      el.loginError.textContent = "無法驗證：" + friendlyError(err);
      el.loginError.classList.remove("hidden");
    }
  });

  el.btnLockAdmin.addEventListener("click", () => {
    isAdminAuthenticated = false;
    adminPassword = "";
    editingOption = null;
    closeModal("adminModal");
    showToast("已鎖定管理員後台");
  });

  // 管理員分頁切換
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === targetId);
      });
      if (targetId === "tabRules") renderAdminRules();
      if (targetId === "tabRows") renderAdminRows();
    });
  });

  function renderAdminAll() {
    renderAdminOptions();
    renderAdminRules();
    renderAdminRows();
  }

  // 分頁 1：下拉選項管理
  function renderAdminOptions() {
    Object.keys(OPTION_META).forEach((type) => {
      const meta = OPTION_META[type];
      const listEl = document.getElementById(meta.listId);
      const countEl = document.getElementById(meta.countId);
      const items = state.options[type];
      countEl.textContent = String(items.length);

      if (items.length === 0) {
        listEl.innerHTML = `<li class="option-empty">尚未新增任何「${meta.label}」選項</li>`;
        return;
      }

      listEl.innerHTML = items.map((val, idx) => {
        const isEditing = editingOption && editingOption.type === type && editingOption.index === idx;
        if (isEditing) {
          return `<li class="option-item" data-type="${type}" data-idx="${idx}">
            <input type="text" class="option-item-input" value="${escapeHtml(val)}" maxlength="40" />
            <button type="button" class="mini-btn" data-action="save-opt">儲存</button>
            <button type="button" class="mini-btn" data-action="cancel-opt">取消</button>
          </li>`;
        }
        return `<li class="option-item" data-type="${type}" data-idx="${idx}">
          <span class="option-item-name" title="${escapeHtml(val)}">${escapeHtml(val)}</span>
          <button type="button" class="mini-btn" data-action="up-opt" title="上移"${idx === 0 ? " disabled" : ""}>▲</button>
          <button type="button" class="mini-btn" data-action="down-opt" title="下移"${idx === items.length - 1 ? " disabled" : ""}>▼</button>
          <button type="button" class="mini-btn" data-action="edit-opt" title="改名">改名</button>
          <button type="button" class="mini-btn mini-btn-danger" data-action="del-opt" title="刪除">刪除</button>
        </li>`;
      }).join("");
    });
  }

  document.querySelectorAll(".option-add-form").forEach((form) => {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const type = form.dataset.addType;
      const input = form.querySelector("input");
      const val = input.value.trim();
      if (!val) return;
      if (state.options[type].includes(val)) {
        showToast(`「${val}」已存在`, "warn");
        return;
      }
      state.options[type].push(val);
      input.value = "";
      persist();
      renderAdminOptions();
      renderAdminRules();
      renderTable();
      showToast(`已新增${OPTION_META[type].label}：「${val}」`);
    });
  });

  document.querySelector(".options-grid").addEventListener("keydown", (e) => {
    if (!e.target.matches(".option-item-input")) return;
    const li = e.target.closest(".option-item");
    if (!li) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const saveBtn = li.querySelector('button[data-action="save-opt"]');
      if (saveBtn) saveBtn.click();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      editingOption = null;
      renderAdminOptions();
    }
  });

  document.querySelector(".options-grid").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const li = btn.closest(".option-item");
    if (!li) return;
    const type = li.dataset.type;
    const idx = Number(li.dataset.idx);
    const items = state.options[type];
    const meta = OPTION_META[type];
    const action = btn.dataset.action;

    if (action === "up-opt" && idx > 0) {
      [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]];
      persist();
      renderAdminOptions();
      renderTable();
    } else if (action === "down-opt" && idx < items.length - 1) {
      [items[idx], items[idx + 1]] = [items[idx + 1], items[idx]];
      persist();
      renderAdminOptions();
      renderTable();
    } else if (action === "edit-opt") {
      editingOption = { type, index: idx };
      renderAdminOptions();
      const input = document.querySelector(`.option-item[data-type="${type}"][data-idx="${idx}"] .option-item-input`);
      if (input) {
        input.focus();
        input.select();
      }
    } else if (action === "cancel-opt") {
      editingOption = null;
      renderAdminOptions();
    } else if (action === "save-opt") {
      const input = li.querySelector(".option-item-input");
      const newVal = input.value.trim();
      const oldVal = items[idx];
      if (!newVal) {
        showToast("選項名稱不可空白", "warn");
        return;
      }
      if (newVal !== oldVal && items.includes(newVal)) {
        showToast(`「${newVal}」已存在`, "warn");
        return;
      }
      items[idx] = newVal;
      // 同步更新資料列
      state.rows.forEach((row) => {
        if (row[meta.field] === oldVal) {
          row[meta.field] = newVal;
          if (newVal !== oldVal) markRowModified(row.id);
        }
      });
      // 若為狀態，同步更新 LOT ID 對照規則鍵名
      if (type === "statuses" && newVal !== oldVal) {
        const updatedRules = {};
        Object.keys(state.lotRules).forEach((key) => {
          const parsed = Store.parseRuleKey(key);
          if (parsed.status === oldVal) {
            updatedRules[Store.makeRuleKey(parsed.name, newVal)] = state.lotRules[key];
          } else {
            updatedRules[key] = state.lotRules[key];
          }
        });
        state.lotRules = updatedRules;
      }
      editingOption = null;
      persist(true);
      renderAdminAll();
      renderTable();
      showToast(`已將「${oldVal}」改名為「${newVal}」`);
    } else if (action === "del-opt") {
      const targetVal = items[idx];
      const usedCount = state.rows.filter((r) => r[meta.field] === targetVal).length;
      const ruleCount = type === "statuses"
        ? Object.keys(state.lotRules).filter((k) => Store.parseRuleKey(k).status === targetVal).length
        : 0;
      let msg = `確定刪除${meta.label}「${targetVal}」嗎？`;
      if (usedCount > 0) msg += `\n將清空 ${usedCount} 筆資料列的此欄位選取。`;
      if (ruleCount > 0) msg += `\n將一併移除 ${ruleCount} 條相關 LOT ID 對照規則。`;
      if (!confirm(msg)) return;

      items.splice(idx, 1);
      state.rows.forEach((row) => {
        if (row[meta.field] === targetVal) {
          row[meta.field] = "";
          markRowModified(row.id);
        }
      });
      if (type === "statuses") {
        Object.keys(state.lotRules).forEach((key) => {
          if (Store.parseRuleKey(key).status === targetVal) {
            delete state.lotRules[key];
          }
        });
      }
      persist(true);
      renderAdminAll();
      renderTable();
      showToast(`已刪除${meta.label}「${targetVal}」`);
    }
  });

  // 分頁 2：LOT ID 規則對照
  function renderAdminRules() {
    // 更新 wafer 名稱 datalist
    const uniqueNames = Array.from(new Set(state.rows.map((r) => r.name)));
    el.waferNameDatalist.innerHTML = uniqueNames.map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");

    // 更新狀態下拉
    const prevStatus = el.ruleStatusSelect.value;
    if (state.options.statuses.length === 0) {
      el.ruleStatusSelect.innerHTML = `<option value="">請先於「下拉選項管理」新增狀態</option>`;
    } else {
      el.ruleStatusSelect.innerHTML = `<option value="">請選擇狀態</option>` +
        state.options.statuses.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
      if (state.options.statuses.includes(prevStatus)) el.ruleStatusSelect.value = prevStatus;
    }

    const entries = Object.keys(state.lotRules).sort((a, b) => a.localeCompare(b, "zh-Hant"));
    if (entries.length === 0) {
      el.rulesTableBody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-muted);padding:24px;">目前尚未設定任何對照規則</td></tr>`;
      return;
    }

    el.rulesTableBody.innerHTML = entries.map((key) => {
      const { name, status } = Store.parseRuleKey(key);
      const lotId = state.lotRules[key];
      return `<tr data-rule-key="${escapeHtml(key)}">
        <td>${escapeHtml(name)}</td>
        <td>${escapeHtml(status)}</td>
        <td class="mono" style="color:var(--accent);font-weight:600;">${escapeHtml(lotId)}</td>
        <td class="text-right">
          <button type="button" class="mini-btn" data-rule-action="edit">編輯</button>
          <button type="button" class="mini-btn mini-btn-danger" data-rule-action="delete">刪除</button>
        </td>
      </tr>`;
    }).join("");
  }

  el.ruleForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = el.ruleNameInput.value.trim();
    const status = el.ruleStatusSelect.value.trim();
    const lotId = el.ruleLotInput.value.trim();
    if (!name || !status || !lotId) {
      showToast("請完整填寫 wafer 名稱、狀態與 LOT ID", "warn");
      return;
    }
    const key = Store.makeRuleKey(name, status);
    const existed = Object.prototype.hasOwnProperty.call(state.lotRules, key);
    state.lotRules[key] = lotId;
    el.ruleLotInput.value = "";
    persist();
    renderAdminRules();
    renderTable();
    showToast(existed ? `已更新規則：${name} ＋ ${status} → ${lotId}` : `已新增規則：${name} ＋ ${status} → ${lotId}`);
  });

  el.rulesTableBody.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-rule-action]");
    if (!btn) return;
    const tr = btn.closest("tr");
    const key = tr.dataset.ruleKey;
    const { name, status } = Store.parseRuleKey(key);

    if (btn.dataset.ruleAction === "edit") {
      el.ruleNameInput.value = name;
      el.ruleStatusSelect.value = status;
      el.ruleLotInput.value = state.lotRules[key] || "";
      el.ruleLotInput.focus();
    } else if (btn.dataset.ruleAction === "delete") {
      if (!confirm(`確定刪除規則「${name} ＋ ${status}」嗎？`)) return;
      delete state.lotRules[key];
      persist();
      renderAdminRules();
      renderTable();
      showToast("已刪除 LOT ID 對照規則");
    }
  });

  // 分頁 3：Wafer 列與更新時間管理
  function renderAdminRows() {
    const validModified = getValidModifiedRowIds();
    el.adminRowsTableBody.innerHTML = state.rows.map((row, idx) => {
      const summary = [
        `狀態：${row.status || "—"}`,
        `機台：${row.tool || "—"}`,
        `使用者：${row.user || "—"}`
      ].join("\n");
      const statusCls = getRowStatusClass(row.status);
      const isModified = validModified.has(row.id);
      return `<tr data-admin-row-id="${escapeHtml(row.id)}" class="${statusCls}">
        <td class="admin-row-index">
          <div>${idx + 1}</div>
          ${isModified ? '<span class="row-modified-badge">已更動</span>' : ""}
        </td>
        <td><input type="text" data-row-field="name" value="${escapeHtml(row.name)}" /></td>
        <td><input type="number" data-row-field="pcs" min="0" value="${escapeHtml(row.pcs)}" /></td>
        <td><input type="text" data-row-field="updatedAt" value="${escapeHtml(row.updatedAt)}" placeholder="YYYY/MM/DD" /></td>
        <td><input type="text" class="mono" data-row-field="customLotId" value="${escapeHtml(row.customLotId)}" placeholder="留空則套用對照規則" /></td>
        <td class="admin-row-summary" style="white-space:pre-line;">${escapeHtml(summary)}</td>
        <td class="text-right">
          <button type="button" class="mini-btn mini-btn-danger" data-row-action="delete">刪除</button>
        </td>
      </tr>`;
    }).join("");
    updateBatchDateButton();
  }

  el.adminRowsTableBody.addEventListener("change", (e) => {
    const input = e.target;
    const field = input.dataset.rowField;
    if (!field) return;
    const tr = input.closest("tr");
    const row = state.rows.find((r) => r.id === tr.dataset.adminRowId);
    if (!row) return;

    const prevValue = row[field];
    if (field === "pcs") {
      row.pcs = Math.max(0, Number(input.value) || 0);
      input.value = String(row.pcs);
    } else {
      row[field] = input.value.trim();
    }
    if (field !== "updatedAt" && row[field] !== prevValue) {
      markRowModified(row.id);
      const idxCell = tr.querySelector(".admin-row-index");
      if (idxCell && !idxCell.querySelector(".row-modified-badge")) {
        const badge = document.createElement("span");
        badge.className = "row-modified-badge";
        badge.textContent = "已更動";
        idxCell.appendChild(badge);
      }
    }
    persist();
    renderTable();
  });

  el.adminRowsTableBody.addEventListener("click", (e) => {
    const btn = e.target.closest('button[data-row-action="delete"]');
    if (!btn) return;
    if (state.rows.length <= 1) {
      showToast("至少需保留 1 筆 Wafer 資料列", "warn");
      return;
    }
    const tr = btn.closest("tr");
    const idx = state.rows.findIndex((r) => r.id === tr.dataset.adminRowId);
    if (idx === -1) return;
    const row = state.rows[idx];
    if (!confirm(`確定刪除第 ${idx + 1} 列「${row.name}」嗎？`)) return;
    state.rows.splice(idx, 1);
    modifiedRowIds.delete(row.id);
    persist();
    renderAdminRows();
    renderTable();
    showToast("已刪除 Wafer 資料列");
  });

  el.btnUseToday.addEventListener("click", () => {
    el.batchDateInput.value = getTodayStr();
  });

  el.btnApplyBatchDate.addEventListener("click", () => {
    const val = el.batchDateInput.value.trim();
    if (!val) {
      showToast("請先輸入日期（例如 2026/12/27）", "warn");
      return;
    }
    const targetIds = getValidModifiedRowIds();
    if (targetIds.size === 0) {
      showToast("目前沒有更動過的資料列，無法套用", "warn");
      return;
    }
    if (!confirm(`確定將已更動的 ${targetIds.size} 列更新時間修改為「${val}」嗎？`)) return;
    let updatedCount = 0;
    state.rows.forEach((r) => {
      if (targetIds.has(r.id)) {
        r.updatedAt = val;
        updatedCount++;
      }
    });
    modifiedRowIds.clear();
    persist();
    renderAdminRows();
    renderTable();
    showToast(`已更新 ${updatedCount} 筆已更動列的更新時間為「${val}」`);
  });

  el.btnClearModifiedRows.addEventListener("click", () => {
    modifiedRowIds.clear();
    renderAdminRows();
    showToast("已清除所有列的更動標記");
  });

  el.btnAddRow.addEventListener("click", () => {
    const newId = "row-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
    state.rows.push({
      id: newId,
      name: "New wafer",
      pcs: 25,
      updatedAt: getTodayStr(),
      customLotId: "",
      status: "",
      tool: "",
      user: "",
      note: ""
    });
    markRowModified(newId);
    persist();
    renderAdminRows();
    renderTable();
    const wrap = el.adminRowsTableBody.closest(".admin-table-wrap");
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
    showToast("已新增一筆 Wafer 列，可直接編輯名稱與參數");
  });

  el.btnClearSelections.addEventListener("click", () => {
    if (!confirm("確定重置所有資料列的「狀態、使用機台、使用者、備註」嗎？（保留 Wafer 列、下拉選項與規則）")) return;
    state.rows.forEach((r) => {
      if (r.status || r.tool || r.user || r.note) {
        markRowModified(r.id);
      }
      r.status = "";
      r.tool = "";
      r.user = "";
      r.note = "";
    });
    persist(true);
    renderAdminRows();
    renderTable();
    showToast("已重置前台所有選取與備註");
  });

  // 匯出 CSV / JSON 與密碼修改
  function csvCell(val) {
    const s = String(val ?? "");
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function exportCsv() {
    const rows = getFilteredAndSortedRows();
    const header = ["wafer 名稱", "LOT ID", "PCS", "更新時間", "狀態", "使用機台", "使用者", "備註"];
    const lines = [header.map(csvCell).join(",")];
    rows.forEach((row) => {
      const lotInfo = Store.resolveLotId(row, state.lotRules);
      lines.push([
        row.name,
        lotInfo.text,
        row.pcs,
        row.updatedAt,
        row.status,
        row.tool,
        row.user,
        row.note
      ].map(csvCell).join(","));
    });
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    downloadBlob(blob, `wafer-control-${getTodayStr().replace(/\//g, "-")}.csv`);
    showToast(`已匯出 ${rows.length} 筆資料至 CSV`);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  el.btnExportCsv.addEventListener("click", exportCsv);
  el.btnAdminExportCsv.addEventListener("click", exportCsv);

  el.btnExportJson.addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json;charset=utf-8;" });
    downloadBlob(blob, `wafer-control-backup-${getTodayStr().replace(/\//g, "-")}.json`);
    showToast("已匯出 JSON 完整備份");
  });

  el.inputImportJson.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.rows) || !parsed.options) {
          throw new Error("格式不正確");
        }
        if (!confirm(`確認匯入「${file.name}」嗎？\n將覆蓋目前資料（共 ${parsed.rows.length} 列）。`)) {
          return;
        }
        state = Store.sanitizeState(parsed);
        if (state.rows.length === 0) throw new Error("沒有資料列");
        modifiedRowIds.clear();
        persist(true);
        columnFilters = {};
        sortConfig = { col: null, dir: null };
        renderAdminAll();
        renderTable();
        showToast(`已成功匯入 ${state.rows.length} 筆資料與後台設定`);
      } catch (err) {
        showToast("JSON 備份檔格式錯誤，無法匯入", "error");
      } finally {
        el.inputImportJson.value = "";
      }
    };
    reader.readAsText(file, "utf-8");
  });

  el.changePasswordForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const current = el.currentPwInput.value;
    const next = el.newPwInput.value;
    const confirmPw = el.confirmPwInput.value;

    if (next.length < 4) {
      showToast("新密碼至少需要 4 碼", "warn");
      return;
    }
    if (next !== confirmPw) {
      showToast("兩次輸入的新密碼不一致", "warn");
      return;
    }
    try {
      const ok = await Remote.adminChangePassword(current, next);
      if (ok !== true) {
        showToast("目前密碼不正確", "error");
        return;
      }
      adminPassword = next;
      el.changePasswordForm.reset();
      showToast("管理員密碼已更新");
    } catch (err) {
      showToast("修改密碼失敗：" + friendlyError(err), "error");
    }
  });

  el.btnFactoryReset.addEventListener("click", () => {
    if (!confirm("確定還原為出廠預設嗎？\n所有自訂下拉選項、規則、獨立 LOT ID 與備註將被清除！")) return;
    state = Store.createFactoryResetState();
    modifiedRowIds.clear();
    persist(true);
    columnFilters = {};
    sortConfig = { col: null, dir: null };
    searchQuery = "";
    el.searchInput.value = "";
    el.btnClearSearch.classList.add("hidden");
    renderAdminAll();
    renderTable();
    showToast("已還原為初始 27 列空白狀態");
  });

  // 初始化：載入共用資料，之後每 5 秒檢查一次別人是否有更新
  el.batchDateInput.value = getTodayStr();
  el.tableBody.innerHTML = `<tr><td colspan="8" style="padding:34px;text-align:center;color:var(--text-secondary);">載入共用資料中…</td></tr>`;
  refreshFromRemote(true);
  setInterval(() => { refreshFromRemote(false); }, 5000);
})();

(function () {
  "use strict";

  const LOT_PLACEHOLDER = "請選取狀態與使用機台";
  const LOT_UNCONFIGURED = "未設定對應 LOT ID";
  const REQUIRED_LOT_STATUS = "使用中";

  function createInitialRows() {
    const groups = [
      { name: "Dummy run wafer", count: 5, pcs: 25 },
      { name: "WTCC wafer", count: 8, pcs: 25 },
      { name: "PM wafer", count: 6, pcs: 25 },
      { name: "FOCAL wafer", count: 4, pcs: 13 },
      { name: "MMO wafer", count: 4, pcs: 13 }
    ];
    const rows = [];
    let idx = 1;
    groups.forEach((group) => {
      for (let i = 0; i < group.count; i++) {
        rows.push({
          id: "row-" + idx++,
          name: group.name,
          pcs: group.pcs,
          updatedAt: "2026/12/26",
          customLotId: "",
          status: "",
          tool: "",
          user: "",
          note: ""
        });
      }
    });
    return rows;
  }

  function createEmptyState() {
    return { options: { statuses: [], tools: [], users: [] }, lotRules: {}, rows: [] };
  }

  function createFactoryResetState() {
    return {
      options: { statuses: [], tools: [], users: [] },
      lotRules: {},
      rows: createInitialRows()
    };
  }

  function sanitizeState(raw) {
    if (!raw || typeof raw !== "object") return createEmptyState();

    const cleanArray = (arr) => {
      if (!Array.isArray(arr)) return [];
      const seen = new Set();
      return arr
        .map((v) => String(v || "").trim())
        .filter((v) => {
          if (!v || seen.has(v)) return false;
          seen.add(v);
          return true;
        });
    };

    const options = {
      statuses: cleanArray(raw.options && raw.options.statuses),
      tools: cleanArray(raw.options && raw.options.tools),
      users: cleanArray(raw.options && raw.options.users)
    };

    const lotRules = {};
    if (raw.lotRules && typeof raw.lotRules === "object") {
      Object.keys(raw.lotRules).forEach((key) => {
        const val = String(raw.lotRules[key] || "").trim();
        if (key.includes("||") && val) lotRules[key] = val;
      });
    }

    const rows = Array.isArray(raw.rows)
      ? raw.rows.map((r, i) => ({
          id: String((r && r.id) || ("row-" + (i + 1))),
          name: String((r && r.name) || "").trim() || "未命名 wafer",
          pcs: Math.max(0, Number.isFinite(Number(r && r.pcs)) ? Number(r.pcs) : 0),
          updatedAt: String((r && r.updatedAt) || "").trim(),
          customLotId: String((r && r.customLotId) || "").trim(),
          status: String((r && r.status) || "").trim(),
          tool: String((r && r.tool) || "").trim(),
          user: String((r && r.user) || "").trim(),
          note: String((r && r.note) || "")
        }))
      : [];

    return { options, lotRules, rows };
  }

  function makeRuleKey(name, status) {
    return `${String(name).trim()}||${String(status).trim()}`;
  }

  function parseRuleKey(key) {
    const idx = key.indexOf("||");
    if (idx === -1) return { name: key, status: "" };
    return { name: key.slice(0, idx), status: key.slice(idx + 2) };
  }

  function resolveLotId(row, lotRules) {
    // 條件：狀態必須為「使用中」，且使用機台、使用者皆有選取
    if (row.status !== REQUIRED_LOT_STATUS || !row.tool || !row.user) {
      return { text: LOT_PLACEHOLDER, state: "pending", source: "" };
    }
    // 優先 1：該列獨立綁定 LOT ID
    if (row.customLotId && row.customLotId.trim()) {
      return { text: row.customLotId.trim(), state: "ready", source: "專屬" };
    }
    // 優先 2：「wafer 名稱 ＋ 狀態」對照規則
    const key = makeRuleKey(row.name, row.status);
    if (lotRules && lotRules[key] && lotRules[key].trim()) {
      return { text: lotRules[key].trim(), state: "ready", source: "規則" };
    }
    return { text: LOT_UNCONFIGURED, state: "missing", source: "" };
  }

  window.WaferStore = {
    LOT_PLACEHOLDER,
    LOT_UNCONFIGURED,
    REQUIRED_LOT_STATUS,
    createEmptyState,
    createFactoryResetState,
    sanitizeState,
    makeRuleKey,
    parseRuleKey,
    resolveLotId
  };
})();

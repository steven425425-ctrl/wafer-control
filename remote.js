(function () {
  "use strict";

  const cfg = window.WAFER_SUPABASE || {};

  function endpoint(name) {
    return String(cfg.url || "").replace(/\/+$/, "") + "/rest/v1/rpc/" + name;
  }

  async function rpc(name, args) {
    if (!cfg.url || !cfg.key) {
      throw new Error("尚未設定 Supabase 連線（請檢查 config.js）");
    }
    let res;
    try {
      res = await fetch(endpoint(name), {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: cfg.key },
        body: JSON.stringify(args || {}),
        cache: "no-store"
      });
    } catch (e) {
      const err = new Error("無法連線到共用資料庫");
      err.network = true;
      throw err;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    if (!res.ok) {
      const err = new Error((data && data.message) || ("HTTP " + res.status));
      err.code = data && data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function rowsPayload(state) {
    return state.rows.map((r) => ({
      id: r.id,
      name: r.name,
      pcs: r.pcs,
      updatedAt: r.updatedAt,
      customLotId: r.customLotId,
      status: r.status,
      tool: r.tool,
      user: r.user,
      note: r.note
    }));
  }

  window.Remote = {
    fetchState() {
      return rpc("get_state", {});
    },
    setSelection(rowId, field, value) {
      return rpc("set_selection", { p_row_id: rowId, p_field: field, p_value: value });
    },
    adminCheck(password) {
      return rpc("admin_check", { p_password: password });
    },
    adminChangePassword(oldPassword, newPassword) {
      return rpc("admin_change_password", { p_old: oldPassword, p_new: newPassword });
    },
    adminSave(password, state, applySelections) {
      return rpc("admin_save_config", {
        p_password: password,
        p_options: state.options,
        p_lot_rules: state.lotRules,
        p_rows: rowsPayload(state),
        p_apply_selections: Boolean(applySelections)
      });
    }
  };
})();

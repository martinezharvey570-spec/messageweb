const api_base = (window.XZ_CONFIG && window.XZ_CONFIG.API_BASE) || "/api";
const chat_cache_key = "xz_chat_cache_v1";
const star_notices_key = "xz_starred_notices_v1";
const chat_cache_key_for = () => `${chat_cache_key}_${me?.id || "anon"}`;
const star_cache_key_for = () => `${star_notices_key}_${me?.id || "anon"}`;

const home_snap_key = () => `xz_home_snap_${me?.id || "anon"}`;
const home_snap_last_key = "xz_home_snap_last";

function save_home_snap() {
  if (!me) return;
  const snap = JSON.stringify({
    n: notices.length,
    p: tasks.filter(t => t.status === "pending").length,
    d: tasks.filter(t => t.status === "completed").length,
    uid: me?.id || 0,
    at: Date.now()
  });
  try {
    localStorage.setItem(home_snap_key(), snap);
    localStorage.setItem(home_snap_last_key, snap);
  } catch {}
}

function restore_home_snap(use_last) {
  let s = null;
  try {
    s = JSON.parse(localStorage.getItem(use_last ? home_snap_last_key : home_snap_key()) || "null");
  } catch {
    return;
  }
  if (!s || !Number.isFinite(s.n) || Date.now() - (s.at || 0) > 7 * 86400000) return;
  $("statNotices").textContent = s.n;
  $("statPending").textContent = Number.isFinite(s.p) ? s.p : "—";
  $("statDone").textContent = Number.isFinite(s.d) ? s.d : "—";
  set_badges(Number(s.p) || 0);
}

let token = localStorage.getItem("xz_token") || "",
  me = null,
  notices = [],
  tasks = [],
  knowledge_docs = [],
  all_knowledge_docs_cache = null,
  starred_notice_ids = new Set(),
  mode = "login",
  timer,
  k_search_timer,
  chat_history = [],
  current_doc_viewing = null,
  cur_page = "home";

let chat_restored = false;

let knowledge_request_seq = 0;
let kb_render_sig = "";

let ai_busy = false;
let ai_abort_handler = null;
let ai_todo_draft = [];
let ai_todo_source_question = "";

window.addEventListener("xz-token-renewed", e => {
  const nt = e && e.detail && e.detail.token;
  if (nt) token = String(nt);
});

function clear_saved_auth(mark_manual_logout = false) {
  window.xzStoreSession?.("", "");
  try {
    document.documentElement.classList.remove("has-saved-auth");
    localStorage.removeItem("xz_token");
    document.cookie = "xz_token_bak=; path=/; max-age=0";
    if (mark_manual_logout) sessionStorage.setItem("xz_manual_logout_v1", "1");
  } catch {}
}

const $ = id => document.getElementById(id);
function debounce(fn, ms) {
  let t = 0;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}
const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

function ico(name, cls = "") {
  const star = name === "sparkles" ? " ico-star" : "";
  return `<svg class="ico${cls ? " " + cls : ""}${star}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

function toast(s) {
  if (typeof s === "string" && /登录已失效|登录已过期/.test(s)) return;
  const el = $("toast");
  if (!el) return;
  const msg = String(s ?? "");
  const kind = /失败|错误|无法|不能|异常|未找到|不能为空|请先|请检查|至少|超时/.test(msg)
    ? "warn"
    : (/成功|已复制|已保存|已更新|已同步|已完成|已添加|已删除|已清空|已导出|已分享|已切换|已识别/.test(msg) ? "ok" : "info");
  const mark = kind === "ok" ? "✓" : (kind === "warn" ? "!" : "✦");
  el.innerHTML = `<span class="toast-ico ${kind}" aria-hidden="true">${mark}</span><span>${esc(msg)}</span>`;
  el.classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove("show"), 2200);
}

function load_starred_notices() {
  try {
    const raw = localStorage.getItem(star_cache_key_for());
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) starred_notice_ids = new Set(arr.map(Number));
    }
  } catch {}
}
function save_starred_notices() {
  try {
    localStorage.setItem(star_cache_key_for(), JSON.stringify([...starred_notice_ids]));
  } catch {}
}

async function copy_text_safe(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/* ---- 欢迎卡片 ---- */
function welcome_html(is_reset = false) {
  return `<div class="bubble-wrap msg-ai">
    <div class="msg-meta">
      <span class="msg-avatar ai">${ico("ai-brand")}</span>
      <span class="msg-sender">校务指南 AI</span>
    </div>
    <div class="bubble msg-ai welcome-bubble">
      <div class="welcome-bubble-head">
        <b>${is_reset ? "对话已重置，随时为您服务！" : "你好！我是「校务指南 AI」全国高校智能办事助手"}</b>
        <p>支持切换全国任意高校，结合校内规章制度与官网实时检索，为您梳理清晰的办事指南：</p>
      </div>
      <div class="welcome-grid">
        <div class="welcome-item">
          <span>${ico("clipboard")}</span>
          <div><b>材料清单</b><small>明确申请表与证明材料</small></div>
        </div>
        <div class="welcome-item">
          <span>${ico("route")}</span>
          <div><b>办理流程</b><small>理清找谁审、去哪办</small></div>
        </div>
        <div class="welcome-item">
          <span>${ico("pin")}</span>
          <div><b>制度依据</b><small>定位具体文件与条款</small></div>
        </div>
        <div class="welcome-item">
          <span>${ico("alert")}</span>
          <div><b>关键提醒</b><small>预警门槛与时间节点</small></div>
        </div>
      </div>
      <div class="welcome-foot">${ico("bulb","ico-xs")}可直接点击上方热门提问，或在下方输入您的具体问题。</div>
    </div>
  </div>`;
}

/* ---- 多对话会话管理 & 本地缓存 (v1.155，自动兼容迁移旧版单对话) ---- */
const chat_sessions_key_for = () => `xz_chat_sessions_v1_${me?.id || "anon"}`;
const chat_draft_key_for = () => `xz_ai_draft_v1_${me?.id || "anon"}`;
let active_chat_session_id = "";
let chat_sessions_cache = [];

function load_chat_sessions_meta() {
  try {
    const raw = localStorage.getItem(chat_sessions_key_for());
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && Array.isArray(parsed.sessions)) {
      chat_sessions_cache = parsed.sessions.slice(0, 15);
      active_chat_session_id = parsed.activeId || (chat_sessions_cache[0]?.id || "");
      return;
    }
  } catch {}
  chat_sessions_cache = [];
  active_chat_session_id = "";
  // 平滑迁移旧版单对话记录
  try {
    const legacyRaw = localStorage.getItem(chat_cache_key_for());
    const legacy = legacyRaw ? JSON.parse(legacyRaw) : [];
    if (Array.isArray(legacy) && legacy.length) {
      const firstUser = legacy.find(m => m && (m.role === "学生" || m.role === "user"));
      const sid = "sess_" + Date.now();
      chat_sessions_cache = [{
        id: sid,
        title: String(firstUser?.content || "校务咨询记录").replace(/\s+/g, " ").trim().slice(0, 20) || "新对话",
        updatedAt: Date.now(),
        messages: legacy.slice(-30)
      }];
      active_chat_session_id = sid;
      persist_chat_sessions_meta();
    }
  } catch {}
}

function persist_chat_sessions_meta() {
  try {
    localStorage.setItem(chat_sessions_key_for(), JSON.stringify({
      activeId: active_chat_session_id,
      sessions: chat_sessions_cache.slice(0, 15)
    }));
  } catch {
    try {
      chat_sessions_cache = chat_sessions_cache.slice(0, 6);
      localStorage.setItem(chat_sessions_key_for(), JSON.stringify({
        activeId: active_chat_session_id,
        sessions: chat_sessions_cache
      }));
    } catch {}
  }
}

function slim_chat_messages(list) {
  return (Array.isArray(list) ? list : []).slice(-30).map(m => ({
    role: m.role,
    content: m.content,
    reasoning: String(m.reasoning || "").slice(0, 1200),
    sources: (m.sources || []).slice(0, 5).map(s => ({
      title: s.title,
      url: s.url,
      date: s.date,
      type: s.type,
      isOfficial: s.isOfficial,
      relevance: s.relevance
    }))
  }));
}

function save_chat_to_local() {
  const slim = slim_chat_messages(chat_history);
  try {
    localStorage.setItem(chat_cache_key_for(), JSON.stringify(slim));
  } catch {
    try { localStorage.removeItem(chat_cache_key_for()); } catch {}
  }
  if (!slim.length) return;
  if (!active_chat_session_id) active_chat_session_id = "sess_" + Date.now();
  const firstUser = slim.find(m => m.role === "学生" || m.role === "user");
  const title = String(firstUser?.content || "校务咨询").replace(/\s+/g, " ").trim().slice(0, 20) || "新对话";
  const idx = chat_sessions_cache.findIndex(s => s.id === active_chat_session_id);
  const entry = { id: active_chat_session_id, title, updatedAt: Date.now(), messages: slim };
  if (idx >= 0) chat_sessions_cache.splice(idx, 1);
  chat_sessions_cache.unshift(entry);
  chat_sessions_cache = chat_sessions_cache.slice(0, 15);
  persist_chat_sessions_meta();
}

function fmt_sess_time(ts) {
  const d = new Date(Number(ts) || Date.now());
  const diff = Date.now() - d.getTime();
  if (diff < 120000) return "刚刚";
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function render_chat_sessions_pop() {
  const listEl = $("chatSessionsList");
  if (!listEl) return;
  if (!chat_sessions_cache.length) {
    listEl.innerHTML = `<div class="chat-sess-empty">暂无历史对话，开始提问会自动保存。</div>`;
    return;
  }
  listEl.innerHTML = chat_sessions_cache.map(s => {
    const isAct = s.id === active_chat_session_id;
    const count = Math.max(1, Math.ceil((s.messages?.length || 0) / 2));
    return `<div class="chat-sess-item${isAct ? " is-active" : ""}" data-sess-id="${esc(s.id)}">
      <button type="button" class="chat-sess-open" data-sess-open="${esc(s.id)}">
        <b>${esc(s.title || "新对话")}</b>
        <small>${fmt_sess_time(s.updatedAt)} · ${count}轮</small>
      </button>
      <button type="button" class="chat-sess-del" data-sess-del="${esc(s.id)}" title="删除该对话" aria-label="删除该对话">${ico("close", "ico-xs")}</button>
    </div>`;
  }).join("");
}

function switch_chat_session(sessId) {
  const target = chat_sessions_cache.find(s => s.id === sessId);
  if (!target) return;
  active_chat_session_id = target.id;
  persist_chat_sessions_meta();
  const box = $("messages");
  chat_history = [];
  if (box) box.innerHTML = welcome_html(false);
  (target.messages || []).forEach(item => {
    if (!item || !item.content) return;
    const is_user = item.role === "学生" || item.role === "user";
    create_message(item.content, is_user ? "user" : "ai", item.sources || [], true, item.reasoning || "");
  });
  save_chat_to_local();
  render_chat_sessions_pop();
  $("chatSessionsPop")?.classList.add("hide");
  $("chatHistoryBtn")?.setAttribute("aria-expanded", "false");
  sync_scroll_btn(false);
}

function start_new_chat_session(showToast = true) {
  if (ai_busy && typeof ai_abort_handler === "function") ai_abort_handler();
  if (chat_history.length) save_chat_to_local();
  active_chat_session_id = "sess_" + Date.now();
  chat_history = [];
  try { localStorage.removeItem(chat_cache_key_for()); } catch {}
  persist_chat_sessions_meta();
  const box = $("messages");
  if (box) box.innerHTML = welcome_html(true);
  render_chat_sessions_pop();
  $("chatSessionsPop")?.classList.add("hide");
  $("chatHistoryBtn")?.setAttribute("aria-expanded", "false");
  sync_scroll_btn(false);
  $("question")?.focus();
  if (showToast) toast("已开启新对话");
}

function restore_chat_from_local() {
  load_chat_sessions_meta();
  const box = $("messages");
  try {
    let list = [];
    const activeSess = chat_sessions_cache.find(s => s.id === active_chat_session_id);
    if (activeSess && Array.isArray(activeSess.messages) && activeSess.messages.length) {
      list = activeSess.messages;
    } else {
      const raw = localStorage.getItem(chat_cache_key_for());
      list = raw ? JSON.parse(raw) : [];
    }
    if (!Array.isArray(list) || !list.length) {
      if (box && !box.querySelector(".bubble-wrap")) box.innerHTML = welcome_html(false);
      return;
    }

    chat_history = [];
    if (box) box.innerHTML = welcome_html(false);
    list.forEach(item => {
      if (!item || !item.content) return;
      const is_user = item.role === "学生" || item.role === "user";
      create_message(item.content, is_user ? "user" : "ai", item.sources || [], true, item.reasoning || "");
    });
  } catch {
    if (box && !box.querySelector(".bubble-wrap")) box.innerHTML = welcome_html(false);
  }
  render_chat_sessions_pop();
}

function ensure_chat_restored() {
  if (!chat_restored) {
    chat_restored = true;
    restore_chat_from_local();
    try {
      const savedDraft = localStorage.getItem(chat_draft_key_for());
      const qBox = $("question");
      if (savedDraft && qBox && !qBox.value) {
        qBox.value = savedDraft;
        auto_resize_question();
        sync_ask_idle();
      }
    } catch {}
  }
  const box = $("messages");
  if (box && !box.querySelector(".bubble-wrap")) {
    box.innerHTML = welcome_html(false);
  }
}

/* ---- 深浅色 ---- */
function sync_theme_icon(is_dark) {
  const html = ico(is_dark ? "moon" : "sun");
  const btn = $("themeToggle");
  if (btn) btn.innerHTML = html;
  const authBtn = $("authThemeToggle");
  if (authBtn) authBtn.innerHTML = html;
}

function sync_theme_root(is_dark) {
  const root = document.documentElement;
  const dark = !!is_dark;
  root.classList.toggle("dark", dark);
  if (document.body) document.body.classList.toggle("dark", dark);
  const booting = root.classList.contains("app-booting");
  const on_auth = !booting && $("auth") && !$("auth").classList.contains("hide");
  const isMobileAuth = on_auth && window.innerWidth <= 900;
  const topBg = booting
    ? (dark ? "#0b1120" : "#f8fafc")
    : (isMobileAuth ? (dark ? "#123c9e" : "#164bc9") : (dark ? "#0b1120" : "#eef4ff"));
  root.style.background = topBg;
  root.style.colorScheme = dark ? "dark" : "light";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", topBg);
  try {
    window.dispatchEvent(new CustomEvent("xz-theme-sync", { detail: { isDark: dark, onAuth: !!on_auth, booting: !!booting } }));
  } catch {}
}

function init_theme() {
  try {
    const is_dark = localStorage.getItem("xz_theme") === "dark";
    document.body.classList.toggle("dark", is_dark);
    sync_theme_root(is_dark);
    sync_theme_icon(is_dark);
  } catch {}
}
init_theme();

function handle_toggle_theme() {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  const is_dark = document.body.classList.toggle("dark");
  sync_theme_root(is_dark);
  void root.offsetHeight;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => root.classList.remove("theme-switching"));
  });
  try {
    localStorage.setItem("xz_theme", is_dark ? "dark" : "light");
  } catch {}
  sync_theme_icon(is_dark);
  toast(is_dark ? "已切换至深色模式" : "已切换至浅色模式");
}
$("themeToggle")?.addEventListener("click", handle_toggle_theme);

$("togglePwd")?.addEventListener("click", e => {
  const pwd = $("password");
  if (!pwd) return;
  const is_pwd = pwd.type === "password";
  pwd.type = is_pwd ? "text" : "password";
  e.currentTarget.innerHTML = ico(is_pwd ? "eye-off" : "eye");
});

let sessionEpoch = 0;
function handle_session_expired(manual = false) {
  ++sessionEpoch;
  window.dispatchEvent(new Event("xz-session-end"));
  window.close_ai_studio?.();
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  closeFloatingMenus();
  if (typeof ai_abort_handler === "function") ai_abort_handler();
  reset_schedule_session();
  token = "";
  me = null;
  notices = [];
  tasks = [];
  clear_saved_auth(manual);
  chat_history = [];
  active_chat_session_id = "";
  chat_sessions_cache = [];
  chat_restored = false;
  ai_todo_draft = [];
  starred_notice_ids = new Set();
  pending_ai_images = [];
  pending_ai_files = [];
  ai_abort_handler = null;
  for (const id of ["question","homeAiInput","password","displayName","schedAiPasteText","schedImgFile"]) {
    if ($(id)) $(id).value = "";
  }
  set_ask_busy(false);
  render_ask_attachments();
  auto_resize_question();
  $("chatSessionsList")?.replaceChildren();
  if ($("messages")) $("messages").innerHTML = welcome_html(false);
  document.body.classList.remove("on-ai-page");
  try { localStorage.removeItem(home_snap_last_key); } catch {}
  $("auth")?.classList.remove("hide");
  $("app")?.classList.add("hide");
}

async function api(path, opt = {}) {
  const requestToken = token, epoch = sessionEpoch;
  let r;
  const ctrl = new AbortController();
  const killer = setTimeout(() => ctrl.abort(), opt.timeoutMs || 15000);
  const forwardAbort = () => ctrl.abort(opt.signal.reason);
  if (opt.signal?.aborted) forwardAbort();
  else opt.signal?.addEventListener("abort", forwardAbort, { once: true });
  try {
    r = await fetch(api_base + path, {
      ...opt,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(opt.headers || {})
      }
    });
  } catch (e) {
    clearTimeout(killer);
    if (opt.signal?.aborted) throw e;
    if (e && e.name === "AbortError") throw Error("请求超时，请检查网络后重试。");
    throw Error("无法连接后端，请确认网络或 API 服务状态。");
  } finally {
    clearTimeout(killer);
    opt.signal?.removeEventListener("abort", forwardAbort);
  }
  clearTimeout(killer);
  let d = await r.json().catch(() => ({}));
  if (epoch !== sessionEpoch) throw Object.assign(Error("会话已结束"), { silent: true, name: "AbortError" });
  if (!r.ok) {
    const err = Error(d.detail || "请求失败");
    err.status = r.status;
    if (r.status === 401 && token && token === requestToken) {
      handle_session_expired();
      err.silent = true;
    }
    throw err;
  }
  return d;
}

function auth_mode(m) {
  mode = m;
  $("loginTab").classList.toggle("selected", m === "login");
  $("regTab").classList.toggle("selected", m === "register");
  $("nameWrap").classList.toggle("hide", m === "login");
  $("displayName").required = m === "register";
  $("authTitle").textContent = m === "login" ? "欢迎回来" : "创建学生账号";
  $("authDesc").textContent =
    m === "login"
      ? "登录后查看校园通知与个人待办"
      : "注册学生账号后即可使用全部功能";
  $("authSubmit").textContent = m === "login" ? "登录" : "注册并登录";
  $("quickDemoStudent")?.classList.toggle("hide", m !== "login");
}
$("loginTab").onclick = () => auth_mode("login");
$("regTab").onclick = () => auth_mode("register");

$("authForm").onsubmit = async e => {
  e.preventDefault();
  const submit_btn = $("authSubmit");
  const prev_text = submit_btn.textContent;
  submit_btn.disabled = true;
  submit_btn.textContent = "处理中…";
  try {
    let body = {
      username: $("username").value.trim(),
      password: $("password").value
    };
    if (mode === "register") {
      body.display_name = $("displayName").value.trim();
    }
    let d = await api(mode === "login" ? "/auth/login" : "/auth/register", {
      method: "POST",
      body: JSON.stringify(body)
    });
    token = d.token;
    window.xzStoreSession?.(body.username, token);
    $("password").value = "";
    try {
      sessionStorage.removeItem("xz_manual_logout_v1");
      localStorage.setItem("xz_token", token);
    } catch {}
    await enter();
  } catch (e) {
    toast(e.message);
  } finally {
    submit_btn.disabled = false;
    submit_btn.textContent = prev_text;
  }
};

$("quickDemoStudent")?.addEventListener("click", () => {
  auth_mode("login");
  $("username").value = "demo_student";
  $("password").value = "demo123456";
  $("authForm").requestSubmit();
});

$("logout").onclick = () => {
  handle_session_expired(true);
  if ($("username")) $("username").value = "";
  if ($("password")) $("password").value = "";
  if ($("displayName")) $("displayName").value = "";
  sync_theme_root(document.documentElement.classList.contains("dark"));
  auth_mode("login");
};

/* ---- 个人资料 ---- */
function open_profile_modal() {
  if (!me) return;
  $("profUsername").value = me.username || "";
  $("profDisplayName").value = me.display_name || "";
  $("profCurrentPwd").value = "";
  $("profNewPwd").value = "";
  $("profileDialog")?.showModal();
}
$("userProfileBtn")?.addEventListener("click", open_profile_modal);
$("closeProfileDialog")?.addEventListener("click", () => $("profileDialog")?.close());
$("cancelProfileDialog")?.addEventListener("click", () => $("profileDialog")?.close());

$("profileForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const display_name = $("profDisplayName").value.trim();
  const current_password = $("profCurrentPwd").value;
  const new_password = $("profNewPwd").value;
  if (!display_name) return toast("显示姓名不能为空");
  if (new_password && !current_password) {
    return toast("修改密码时请填写当前密码");
  }
  try {
    const res = await api("/me", {
      method: "PATCH",
      body: JSON.stringify({
        display_name,
        ...(new_password ? { current_password, new_password } : {})
      })
    });
    if (res.token) {
      token = res.token;
      window.xzStoreSession?.(me?.username, token);
      try { localStorage.setItem("xz_token", res.token); } catch {}
    }
    me = res.user || { ...me, display_name };
    $("userName").textContent = me.display_name;
    $("welcomeName").textContent = me.display_name;
    $("avatar").textContent = me.display_name.slice(0, 1);
    $("profileDialog")?.close();
    toast(res.message || "个人资料已更新");
  } catch (err) {
    toast(err.message);
  }
});

const menu_btn = $("menu");
const sidebar_el = $("sidebar");
function toggle_sidebar() {
  sidebar_el.classList.toggle("open");
}
menu_btn?.addEventListener("click", toggle_sidebar);

document.addEventListener("click", e => {
  if (!sidebar_el.classList.contains("open")) return;
  if (!sidebar_el.contains(e.target) && e.target !== menu_btn) {
    sidebar_el.classList.remove("open");
  }
});

// 全局快捷键 Ctrl+K / Cmd+K 由下方 Spotlight 聚合搜索弹窗统一接管

$("toggleAiConfig")?.addEventListener("click", () => {
  if (window.innerWidth >= 761) return;
  const bar = $("aiOptionsBar");
  if (!bar) return;
  const is_open = bar.classList.toggle("open");
  $("toggleAiConfig").classList.toggle("added", is_open);
  $("toggleAiConfig").setAttribute("aria-expanded",String(is_open));
  if (is_open) {
    requestAnimationFrame(() => window.sync_nav_sliders?.());
    setTimeout(() => window.sync_nav_sliders?.(), 60);
  }
});

document.querySelectorAll(".nav, .tab-item").forEach(b => {
  b.onclick = () => go(b.dataset.page);
});
document.querySelectorAll("[data-goto]").forEach(b => {
  b.onclick = () => go(b.dataset.goto);
});
document.querySelectorAll("[data-goto-task]").forEach(b => {
  b.onclick = () => {
    $("taskFilter").value = b.dataset.gotoTask;
    render_tasks();
    go("tasks");
  };
});
document.querySelectorAll("[data-quick-ai]").forEach(b => {
  b.onclick = () => {
    go("ai");
    $("question").value = b.dataset.quickAi;
    auto_resize_question();
    $("question").focus();
  };
});

// 首页「校务指南 AI」卡片内输入条直接提问并进入完整对话
const homeAiFormEl = $("homeAiForm");
const homeAiInputEl = $("homeAiInput");
const homeAiSendBtnEl = $("homeAiSendBtn");
const syncHomeAiBtn = () => {
  if (!homeAiInputEl || !homeAiSendBtnEl) return;
  homeAiSendBtnEl.classList.toggle("is-idle", !homeAiInputEl.value.trim());
};
homeAiInputEl?.addEventListener("input", syncHomeAiBtn);
homeAiFormEl?.addEventListener("submit", e => {
  e.preventDefault();
  const q = (homeAiInputEl?.value || "").trim();
  if (!q) {
    go("ai");
    $("question")?.focus();
    return;
  }
  homeAiInputEl.value = "";
  syncHomeAiBtn();
  go("ai");
  const qBox = $("question");
  if (qBox) {
    qBox.value = q;
    qBox.dispatchEvent(new Event("input", { bubbles: true }));
    auto_resize_question();
    $("askForm")?.requestSubmit();
  }
});

/* ---- 消息区滚动（兼容桌面容器滚动与移动端整页自然滚动） ---- */
function is_window_ai_scroll() {
  const msg_el = $("messages");
  if (!msg_el || !document.body.classList.contains("on-ai-page")) return false;
  return getComputedStyle(msg_el).overflowY === "visible";
}
function get_ai_scroll_metrics() {
  const msg_el = $("messages");
  if (is_window_ai_scroll()) {
    const doc = document.scrollingElement || document.documentElement;
    const top = window.scrollY || window.pageYOffset || doc.scrollTop || 0;
    const vh = Math.max(window.innerHeight || 0, doc.clientHeight || 0, document.documentElement.clientHeight || 0);
    const total = Math.max(doc.scrollHeight || 0, vh);
    const maxTop = Math.max(0, total - vh);
    let dist = Math.max(0, maxTop - top);
    if (msg_el && msg_el.lastElementChild) {
      const lastRect = msg_el.lastElementChild.getBoundingClientRect();
      const visibleBottom = $("askForm")?.getBoundingClientRect().top || (window.innerHeight || vh) - 132;
      const elDist = Math.max(0, Math.round(lastRect.bottom - visibleBottom));
      dist = Math.min(dist, elDist);
    }
    return { isWindow: true, el: doc, top, client: vh, total, maxTop, dist };
  }
  if (!msg_el) return null;
  const maxTop = Math.max(0, msg_el.scrollHeight - msg_el.clientHeight);
  const dist = Math.max(0, maxTop - msg_el.scrollTop);
  return { isWindow: false, el: msg_el, top: msg_el.scrollTop, client: msg_el.clientHeight, total: msg_el.scrollHeight, maxTop, dist };
}
function sync_scroll_btn(respectLock = false) {
  if (respectLock && Date.now() < scroll_btn_lock_until) return;
  const btn = $("scrollBottomBtn");
  const m = get_ai_scroll_metrics();
  if (!btn || !m) return;
  const shouldHide = !document.body.classList.contains("on-ai-page") || m.dist < 180 || m.maxTop <= 96;
  btn.classList.toggle("hide", shouldHide);
  if (!shouldHide) {
    const askWrap = document.querySelector("#askForm .ask-input-wrap") || $("askForm");
    if (askWrap) {
      const aRect = askWrap.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      const gap = window.innerWidth <= 1000 ? 14 : 12;
      if (cs.position === "fixed") {
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const minBottom = window.innerWidth <= 1000 ? 156 : 84;
        const nextBottom = Math.max(minBottom, Math.round(vh - aRect.top + gap)) + "px";
        btn.style.setProperty("--scroll-btn-bottom", nextBottom);
        btn.style.bottom = nextBottom;
      } else {
        const pRect = btn.offsetParent?.getBoundingClientRect?.();
        if (pRect) {
          const nextBottom = Math.max(84, Math.round(pRect.bottom - aRect.top + gap)) + "px";
          btn.style.setProperty("--scroll-btn-bottom", nextBottom);
          btn.style.bottom = nextBottom;
        }
      }
    }
  } else {
    btn.style.removeProperty("--scroll-btn-bottom");
    btn.style.bottom = "";
  }
}
let scroll_btn_lock_until = 0;

/**
 * Scroll once right after sending so the user's bubble stays in the reading zone.
 * Streaming chunks grow downward below it without pulling the viewport to the bottom.
 */
function scroll_to_message_anchor(targetEl) {
  const m = get_ai_scroll_metrics();
  if (!m) return;
  if (!targetEl || !targetEl.isConnected) {
    sync_scroll_btn(false);
    return;
  }
  scroll_btn_lock_until = 0;
  if (m.isWindow) {
    const hdr = document.querySelector("main > header");
    const group = $("aiHeaderGroup");
    const hdrBottom = Math.max(hdr?.getBoundingClientRect().bottom || 0,
      group && getComputedStyle(group).position === "sticky" ? group.getBoundingClientRect().bottom : 0);
    const tRect = targetEl.getBoundingClientRect();
    const curTop = window.scrollY || window.pageYOffset || m.el.scrollTop || 0;
    const desiredTop = Math.max(0, Math.round(curTop + tRect.top - (hdrBottom + 12)));
    const targetTop = Math.min(m.maxTop, desiredTop);
    if (Math.abs(targetTop - curTop) > 4) {
      window.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  } else {
    const cRect = m.el.getBoundingClientRect();
    const tRect = targetEl.getBoundingClientRect();
    const desiredTop = Math.max(0, Math.round(m.el.scrollTop + (tRect.top - cRect.top) - 14));
    const targetTop = Math.min(m.maxTop, desiredTop);
    if (Math.abs(targetTop - m.el.scrollTop) > 4) {
      m.el.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  }
  sync_scroll_btn(false);
}

let ai_user_scrolled_up = false;
const on_ai_scroll = () => {
  if (!document.body.classList.contains("on-ai-page")) return;
  if (ai_busy) {
    const m = get_ai_scroll_metrics();
    if (m && m.dist > 48 && Date.now() >= scroll_btn_lock_until) {
      ai_user_scrolled_up = true;
    }
  }
  sync_scroll_btn(true);
};
$("messages")?.addEventListener("scroll", on_ai_scroll, { passive: true });
window.addEventListener("scroll", () => {
  if (is_window_ai_scroll()) on_ai_scroll();
}, { passive: true });

$("scrollBottomBtn")?.addEventListener("click", e => {
  const btn = e.currentTarget || $("scrollBottomBtn");
  if (btn) {
    btn.classList.add("hide");
    try { btn.blur(); } catch {}
  }
  const m = get_ai_scroll_metrics();
  if (!m) return;
  scroll_btn_lock_until = Date.now() + 700;
  if (m.isWindow) {
    window.scrollTo({ top: m.total, behavior: "smooth" });
  } else {
    m.el.scrollTo({ top: m.el.scrollHeight, behavior: "smooth" });
  }
  setTimeout(() => {
    scroll_btn_lock_until = 0;
    sync_scroll_btn(false);
  }, 720);
});

function follow_bottom() {
  // 流式输出期间禁止自动滚到底部；仅刷新“回到底部”按钮显隐，由用户点击决定何时回底
  sync_scroll_btn(true);
}

function scroll_messages_to_bottom(force = false) {
  const m = get_ai_scroll_metrics();
  if (!m) return;
  if (force) {
    scroll_btn_lock_until = Date.now() + 700;
    $("scrollBottomBtn")?.classList.add("hide");
    if (m.isWindow) {
      window.scrollTo({ top: m.total, behavior: "smooth" });
    } else {
      m.el.scrollTo({ top: m.el.scrollHeight, behavior: "smooth" });
    }
    setTimeout(() => {
      scroll_btn_lock_until = 0;
      sync_scroll_btn(false);
    }, 720);
  } else {
    sync_scroll_btn(true);
  }
}

const TOOLBOX_PAGES = new Set(["parser", "academic", "guide", "schedtools"]);
let last_toolbox_page = "parser";

function closeFloatingMenus() {
  $("chatSessionsPop")?.classList.add("hide");
  $("chatHistoryBtn")?.setAttribute("aria-expanded","false");
  document.querySelectorAll(".xz-select.open").forEach(el => el.classList.remove("open"));
}
function go(p) {
  closeFloatingMenus();
  if (p === "toolbox") p = last_toolbox_page || "parser";
  if (p !== "ai" && typeof window.close_ai_studio === "function") window.close_ai_studio(true);
  const isToolbox = TOOLBOX_PAGES.has(p);
  if (isToolbox) last_toolbox_page = p;
  cur_page = p;
  ["home", "notices", "tasks", "ai", "knowledge", "schedule", "parser", "academic", "guide", "schedtools", "users", "analytics"].forEach(x =>
    $(`${x}Page`)?.classList.toggle("hide", x !== p)
  );
  $("toolboxTopbar")?.classList.toggle("hide", !isToolbox);
  $("toolboxTabs")?.querySelectorAll(".tb-tab[data-tb]").forEach(b => {
    const on = b.dataset.tb === p;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.body.classList.toggle("on-ai-page", p === "ai");
  document.querySelectorAll(".nav").forEach(b =>
    b.classList.toggle("active", b.dataset.page === p || (b.dataset.page === "toolbox" && isToolbox))
  );
  document.querySelectorAll(".tab-item").forEach(b =>
    b.classList.toggle("active", b.dataset.page === p)
  );
  const crumbGroupEl = $("crumbGroup");
  if (crumbGroupEl) {
    if (p === "users" || p === "analytics") crumbGroupEl.textContent = "系统管理";
    else if (p === "ai" || isToolbox) crumbGroupEl.textContent = "智能助手";
    else crumbGroupEl.textContent = "日常事务";
  }
  $("crumb").textContent = {
    home: "总览",
    notices: "通知公告",
    tasks: "我的待办",
    ai: "校务指南 AI",
    knowledge: "校规制度库",
    schedule: "超级课表",
    parser: "群通知拆解",
    academic: "学业与奖助",
    guide: "校园办事向导",
    schedtools: "超级课表助手",
    users: "用户管理",
    analytics: "数据统计"
  }[p] || "总览";
  sidebar_el.classList.remove("open");
  if (typeof window.close_all_date_pickers === "function") window.close_all_date_pickers();
  document.querySelectorAll(".xz-select.open").forEach(s => s.classList.remove("open"));
  if (typeof window.sync_nav_sliders === "function") window.sync_nav_sliders();
  window.scrollTo(0, 0);
  if (p === "ai") {
    ensure_chat_restored();
    check_ai();
    setTimeout(() => {
      sync_hot_nav();
      sync_scroll_btn(false);
    }, 60);
  } else {
    $("scrollBottomBtn")?.classList.add("hide");
  }
  if (p === "knowledge") load_knowledge();
  if (p === "schedule") {
    if (typeof bind_schedule_events === "function") bind_schedule_events();
    if (typeof render_schedule_all === "function") render_schedule_all();
  }
  if (p === "parser" && typeof window.init_parser_page === "function") window.init_parser_page();
  if (p === "academic" && typeof window.init_academic_page === "function") window.init_academic_page();
  if (p === "guide" && typeof window.init_guide_page === "function") window.init_guide_page();
  if (p === "schedtools" && typeof window.init_schedtools_page === "function") window.init_schedtools_page();
  if (typeof window.sync_nav_sliders === "function") {
    requestAnimationFrame(() => window.sync_nav_sliders());
    setTimeout(() => window.sync_nav_sliders(), 60);
  }
  if (p === "users") load_users();
  if (p === "analytics") load_stats();
}

let boot_gate_done = false;
function set_boot_progress(pct, text, isError = false) {
  const splash = $("appBootSplash");
  const bar = $("appBootBarFill");
  const pctEl = $("appBootPct");
  const status = $("appBootStatus");
  const clamped = Number.isFinite(pct) ? Math.round(Math.max(8, Math.min(100, pct))) : null;
  if (bar && clamped !== null) bar.style.width = clamped + "%";
  if (pctEl && clamped !== null) pctEl.textContent = clamped + "%";
  if (status && text) status.textContent = text;
  if (splash) splash.classList.toggle("is-error", !!isError);
}

function next_paint() {
  return new Promise(resolve => {
    let settled = false;
    const fin = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    setTimeout(fin, 80);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => requestAnimationFrame(fin));
    } else {
      setTimeout(fin, 16);
    }
  });
}

function wait_assets_ready() {
  const loadDone = document.readyState === "complete"
    ? Promise.resolve()
    : new Promise(resolve => {
        const done = () => resolve();
        window.addEventListener("load", done, { once: true });
        setTimeout(done, 4500);
      });
  const fontsDone = (document.fonts && document.fonts.ready)
    ? Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1800))])
    : Promise.resolve();
  return Promise.all([loadDone, fontsDone]).then(() => next_paint());
}

async function finish_boot_gate(showAuth) {
  const authEl = $("auth");
  const appEl = $("app");
  const splash = $("appBootSplash");
  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const startTs = Number(window.__XZ_BOOT_TS__) || 0;
  if (!reduced && startTs > 0 && splash && !splash.classList.contains("is-done")) {
    const elapsed = Date.now() - startTs;
    const remain = 720 - elapsed;
    if (remain > 40) {
      await new Promise(r => setTimeout(r, Math.min(remain, 720)));
    }
  }
  if (authEl) authEl.classList.toggle("hide", !showAuth);
  if (appEl) appEl.classList.toggle("hide", !!showAuth);
  document.documentElement.classList.remove("app-booting", "has-saved-auth");
  sync_theme_root(document.documentElement.classList.contains("dark"));
  await next_paint();
  if (splash && !splash.classList.contains("is-done")) {
    if (!reduced) {
      splash.classList.add("is-ready");
      await new Promise(r => setTimeout(r, 220));
    }
    splash.classList.add("is-done");
    setTimeout(() => {
      if (splash.classList.contains("is-done")) splash.style.display = "none";
    }, 380);
  }
  boot_gate_done = true;
  try { window.AndroidBridge?.onAppDataReady?.(); } catch {}
}

$("appBootRetryBtn")?.addEventListener("click", async () => {
  set_boot_progress(28, "正在重新连接校园服务…", false);
  if (!token) {
    try { token = localStorage.getItem("xz_token") || ""; } catch {}
  }
  if (token) {
    await enter(true);
  } else {
    await Promise.allSettled([
      Promise.race([check_ai(), new Promise(r => setTimeout(r, 4000))]),
      wait_assets_ready()
    ]);
    set_boot_progress(100, "校园服务已就绪 ✨", false);
    await finish_boot_gate(true);
  }
});

async function enter(isBoot = false) {
  if (!token) {
    try { token = localStorage.getItem("xz_token") || ""; } catch {}
  }
  if (isBoot && !boot_gate_done) {
    set_boot_progress(45, "正在翻阅 117 份校园规章并验证身份…", false);
  }
  try {
    me = await api("/me");
  } catch (e) {
    if (e.status === 401) {
      await wait_assets_ready();
      if (isBoot && !boot_gate_done) {
        set_boot_progress(100, "请先登录账号", false);
        await finish_boot_gate(true);
      } else {
        $("auth").classList.remove("hide");
        $("app").classList.add("hide");
        sync_theme_root(document.documentElement.classList.contains("dark"));
        try { window.AndroidBridge?.onAppDataReady?.(); } catch {}
      }
      return;
    }
    if (isBoot && !boot_gate_done) {
      set_boot_progress(35, (e && e.message ? e.message : "网络连接异常") + "，请点击重试", true);
      return;
    }
    if (!me) {
      document.documentElement.classList.remove("has-saved-auth");
      $("auth").classList.remove("hide");
      $("app").classList.add("hide");
      sync_theme_root(document.documentElement.classList.contains("dark"));
    }
    toast(e.message);
    try { window.AndroidBridge?.onAppDataReady?.(); } catch {}
    return;
  }

  try {
    if (isBoot && !boot_gate_done) {
      set_boot_progress(75, "正在核对本周课表、通知与待办…", false);
    }
    const sched_req = (typeof load_schedule === "function")
      ? Promise.race([Promise.resolve(load_schedule()), new Promise(r => setTimeout(r, 4500))]).catch(() => {})
      : Promise.resolve();
    const ai_req = Promise.race([check_ai(), new Promise(r => setTimeout(r, 4000))]).catch(() => {});

    const data_req = Promise.allSettled([api("/notices"), api("/tasks")]);
    const [[n, t]] = await Promise.all([data_req, sched_req, ai_req, wait_assets_ready()]);
    if (!token || !me) return;
    if (n.status === "fulfilled") notices = Array.isArray(n.value) ? n.value : [];
    if (t.status === "fulfilled") tasks = Array.isArray(t.value) ? t.value : [];
    if (n.status === "rejected" || t.status === "rejected") toast("部分数据暂未同步，已显示可用内容，稍后可重试。");
  } catch (e) {
    if (isBoot && !boot_gate_done) {
      set_boot_progress(60, (e && e.message ? e.message : "数据同步失败") + "，请点击重试", true);
      return;
    }
    toast(e.message);
  }

  $("userName").textContent = me.display_name;
  $("welcomeName").textContent = me.display_name;
  $("avatar").textContent = me.display_name.slice(0, 1);
  $("userRole").textContent = me.role === "admin" ? "系统管理员" : "学生用户";
  $("newNotice").classList.toggle("hide", me.role !== "admin");
  let d = new Date();
  $("today").textContent = d.toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long"
  });
  $("dateBig").textContent = d.toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit"
  });
  document
    .querySelectorAll(".admin-only")
    .forEach(el => el.classList.toggle("hide", me.role !== "admin"));
  load_starred_notices();
  render_home();
  render_notices();
  render_tasks();
  if (typeof render_schedule_all === "function") render_schedule_all();
  if (cur_page === "home") go("home");

  if (!boot_gate_done) {
    set_boot_progress(100, "一切就绪，欢迎回来 ✨", false);
    await finish_boot_gate(false);
  } else {
    document.documentElement.classList.remove("has-saved-auth");
    $("auth").classList.add("hide");
    $("app").classList.remove("hide");
    sync_theme_root(document.documentElement.classList.contains("dark"));
    try { window.AndroidBridge?.onAppDataReady?.(); } catch {}
  }
}

async function refresh() {
  try {
    const [n, t] = await Promise.all([api("/notices"), api("/tasks")]);
    if (!me) return;
    notices = n;
    tasks = t;
    render_home();
    render_notices();
    render_tasks();
  } catch (e) {
    toast(e.message);
  }
}

function date(s) {
  if (!s) return "未设置截止日期";
  let d = new Date(s);
  return isNaN(d) ? s : d.toLocaleDateString("zh-CN");
}

function due_markup(due_str, status) {
  if (!due_str) return `<span>未设置截止日期</span>`;
  if (status === "completed") return `<span>${ico("clock","ico-xs")}截止日期：${esc(due_str)}</span>`;
  const now = new Date();
  const today_local = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const due_parts = String(due_str).slice(0, 10).split("-").map(Number);
  const due_local = due_parts.length === 3 ? new Date(due_parts[0], due_parts[1] - 1, due_parts[2]) : new Date(due_str);
  const diff = Math.round((due_local - today_local) / 86400000);
  if (!isNaN(diff)) {
    if (diff < 0) {
      return `<span class="due-tag overdue">${ico("alert","ico-xs")}已逾期 (${esc(due_str)})</span>`;
    }
    if (diff <= 3) {
      return `<span class="due-tag soon">${ico("alert","ico-xs")}剩 ${diff} 天截止 (${esc(due_str)})</span>`;
    }
  }
  return `<span>${ico("clock","ico-xs")}截止日期：${esc(due_str)}</span>`;
}

function set_badges(pending_count) {
  const nav_badge = $("navTaskBadge");
  const mob_badge = $("mobTaskBadge");
  if (nav_badge) {
    nav_badge.textContent = pending_count;
    nav_badge.classList.toggle("hide", pending_count === 0);
  }
  if (mob_badge) {
    mob_badge.textContent = pending_count;
    mob_badge.classList.toggle("hide", pending_count === 0);
  }
}

function render_home() {
  const pending_count = tasks.filter(t => t.status === "pending").length;
  const done_count = tasks.filter(t => t.status === "completed").length;
  $("statNotices").textContent = notices.length;
  $("statPending").textContent = pending_count;
  $("statDone").textContent = done_count;
  set_badges(pending_count);

  const recentList = notices.slice(0, 3);
  $("recent").innerHTML =
    recentList
      .map(
        (n, idx) => `<div class="notice-row">
          <span class="bullet"></span>
          <div style="flex:1;min-width:0">
            <h4>${esc(n.title)}</h4>
            <p>${esc(String(n.body || "").replace(/\s*\n+\s*/g, " · ").trim())}</p>
            <div class="meta">
              <span class="tag">${esc(n.category)}</span>
              <span>${date(n.created_at)}</span>
              ${n.deadline ? `<span>${ico("clock","ico-xs")}截止：${esc(n.deadline)}</span>` : ""}
              <button type="button" class="notice-ai-link" data-recent-ai="${idx}" title="让校务指南 AI 解读此通知">${ico("sparkles", "ico-xs")}AI 解读</button>
            </div>
          </div>
        </div>`
      )
      .join("") || '<div class="empty">暂无通知公告</div>';

  $("recent").querySelectorAll("[data-recent-ai]").forEach(btn => {
    btn.addEventListener("click", () => {
      const item = recentList[Number(btn.dataset.recentAi)];
      if (!item) return;
      const bodyText = String(item.body || "").replace(/\s+/g, " ").trim().slice(0, 900);
      const prompt = `请帮我解读校内通知《${item.title}》，提取关键时间节点、办理要求、准备材料与待办事项：\n${bodyText}`;
      go("ai");
      const qBox = $("question");
      if (qBox) {
        qBox.value = prompt;
        qBox.dispatchEvent(new Event("input", { bubbles: true }));
        auto_resize_question();
        $("askForm")?.requestSubmit();
      }
    });
  });

  save_home_snap();
}

function render_notices() {
  let q = ($("search").value || "").toLowerCase(),
    cat = $("category").value;
  $("clearSearch")?.classList.toggle("hide", !q);

  const active_pill_cat = document.querySelector("#catPills .pill-btn.active")?.dataset.cat ?? "";
  const only_starred = active_pill_cat === "__starred__";

  const star_badge = $("starCountBadge");
  if (star_badge) star_badge.textContent = starred_notice_ids.size ? `(${starred_notice_ids.size})` : "";

  let list = notices.filter(n => {
    if (only_starred && !starred_notice_ids.has(Number(n.id))) return false;
    if (!only_starred && cat && n.category !== cat) return false;
    if (q && !(n.title + n.body + (n.publisher || "")).toLowerCase().includes(q)) return false;
    return true;
  });

  list = [...list].sort((a, b) => {
    const sa = starred_notice_ids.has(Number(a.id)) ? 1 : 0;
    const sb = starred_notice_ids.has(Number(b.id)) ? 1 : 0;
    return sb - sa;
  });

  const admin = me?.role === "admin";
  const task_notice_ids = new Set(tasks.map(t => Number(t.notice_id)));

  $("noticeCards").innerHTML =
    list
      .map(n => {
        const already_in_task = task_notice_ids.has(Number(n.id));
        const is_starred = starred_notice_ids.has(Number(n.id));
        return `<article class="notice-card ${is_starred ? "starred" : ""}">
          <div class="notice-top">
            <div class="notice-tags">
              <span class="tag">${esc(n.category)}</span>
              ${is_starred ? `<span class="tag star-tag">${ico("star-fill","ico-xs")}已置顶收藏</span>` : ""}
            </div>
            <div class="notice-actions">
              <button type="button" class="ai-btn" data-ai-notice="${n.id}">${ico("sparkles")}AI 解读</button>
              <button type="button" class="outline ${already_in_task ? "added" : ""}" data-add="${n.id}">
                ${already_in_task ? ico("check", "ico-xs") + "已在待办" : ico("plus", "ico-xs") + "加入待办"}
              </button>
              <button type="button" class="outline icon-only ${is_starred ? "starred-btn" : ""}" data-star-notice="${n.id}"
                title="${is_starred ? "取消收藏" : "收藏并置顶"}" aria-label="${is_starred ? "取消收藏" : "收藏并置顶"}">
                ${is_starred ? ico("star-fill") : ico("star")}
              </button>
              <button type="button" class="outline icon-only" data-copy-notice="${n.id}" title="复制通知全文" aria-label="复制通知全文">${ico("copy")}</button>
              ${admin ? `<button type="button" class="outline icon-only" data-edit-notice="${n.id}" title="编辑通知" aria-label="编辑通知">${ico("edit")}</button>` : ""}
              ${admin ? `<button type="button" class="danger icon-only" data-delete-notice="${n.id}" title="删除通知" aria-label="删除通知">${ico("trash")}</button>` : ""}
            </div>
          </div>
          <h3>${esc(n.title)}</h3>
          <p>${esc(n.body)}</p>
          <div class="meta">
            <span>发布人：${esc(n.publisher || "—")}</span>
            <span>发布于：${date(n.created_at)}</span>
            <span>适用对象：${esc(n.audience || "全体学生")}</span>
            ${n.deadline ? `<span>${ico("clock","ico-xs")}截止：${esc(n.deadline)}</span>` : ""}
          </div>
        </article>`;
      })
      .join("") || '<div class="panel empty">没有找到符合条件的通知公告。</div>';

}

$("search").oninput = debounce(render_notices, 120);
$("clearSearch")?.addEventListener("click", () => {
  $("search").value = "";
  render_notices();
});
$("category").onchange = () => {
  document.querySelectorAll("#catPills .pill-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.cat === $("category").value);
  });
  render_notices();
};
document.querySelectorAll("#catPills .pill-btn").forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll("#catPills .pill-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    if (btn.dataset.cat !== "__starred__") {
      $("category").value = btn.dataset.cat;
      if (typeof sync_xz_select === "function") sync_xz_select($("category"));
    }
    render_notices();
  };
});

/* ---- 我的待办 ---- */
$("taskFilter").onchange = render_tasks;
$("taskSearch")?.addEventListener("input", debounce(render_tasks, 120));

$("addTaskForm")?.addEventListener("submit", async e => {
  e.preventDefault();
  const title = $("newTaskTitle").value.trim();
  const due_date = $("newTaskDue").value;
  if (!title) return;
  try {
    await api("/tasks", {
      method: "POST",
      body: JSON.stringify({ title, due_date })
    });
    $("newTaskTitle").value = "";
    $("newTaskDue").value = "";
    tasks = await api("/tasks");
    render_tasks();
    render_home();
    toast("已添加个人待办事项");
  } catch (err) {
    toast(err.message);
  }
});

$("markAllDone")?.addEventListener("click", async () => {
  const pending_list = tasks.filter(t => t.status === "pending");
  if (!pending_list.length) return toast("当前没有待处理的任务");
  try {
    try {
      await api("/tasks/complete-all", { method: "POST" });
    } catch {
      await Promise.all(
        pending_list.map(t =>
          api("/tasks/" + t.id, {
            method: "PATCH",
            body: JSON.stringify({ status: "completed" })
          })
        )
      );
    }
    tasks = await api("/tasks");
    render_tasks();
    render_home();
    toast(`已将 ${pending_list.length} 项待办全部标为完成`);
  } catch (e) {
    toast(e.message);
  }
});

$("clearCompletedTasks")?.addEventListener("click", async () => {
  const done_list = tasks.filter(t => t.status === "completed");
  if (!done_list.length) return toast("当前没有已完成的任务可清理");
  if (!(await ui_confirm(`确定清理全部 ${done_list.length} 项已完成的待办事项吗？`, { title: "清理已完成待办", danger: true }))) return;
  try {
    const res = await api("/tasks/completed", { method: "DELETE" });
    tasks = await api("/tasks");
    render_tasks();
    render_home();
    render_notices();
    toast(res.message || "已清理已完成待办");
  } catch (e) {
    toast(e.message);
  }
});

$("closeEditTaskDialog")?.addEventListener("click", () => $("editTaskDialog").close());
$("cancelEditTaskDialog")?.addEventListener("click", () => $("editTaskDialog").close());
$("editTaskForm")?.addEventListener("submit", async event => {
  event.preventDefault();
  const id = Number($("editTaskId").value);
  const title = $("editTaskTitle").value.trim();
  if (!title) return toast("请填写待办标题");
  const btn = $("saveEditTask");
  btn.disabled = true;
  try {
    await api("/tasks/" + id, { method: "PATCH", body: JSON.stringify({ title, due_date: $("editTaskDue").value }) });
    tasks = await api("/tasks");
    render_tasks(); render_home();
    $("editTaskDialog").close();
    toast("待办内容与截止日期已更新");
  } catch (e) { toast(e.message || "保存失败"); }
  finally { btn.disabled = false; }
});

function render_tasks() {
  let f = $("taskFilter").value,
    q = ($("taskSearch")?.value || "").toLowerCase().trim(),
    list = tasks.filter(
      t => (f === "all" || t.status === f) && (!q || t.title.toLowerCase().includes(q))
    ),
    p = tasks.filter(t => t.status === "pending").length,
    d = tasks.length - p;

  $("taskTotal").textContent = tasks.length;
  $("taskOpen").textContent = p;
  $("taskDone").textContent = d;

  const pct = tasks.length ? Math.round((d / tasks.length) * 100) : 0;
  if ($("taskPercent")) $("taskPercent").textContent = pct + "%";
  if ($("taskProgressBar")) $("taskProgressBar").style.width = pct + "%";

  $("taskList").innerHTML =
    list
      .map(
        t => `<div class="taskrow ${t.status === "completed" ? "done" : ""}">
          <input type="checkbox" data-task="${t.id}" ${t.status === "completed" ? "checked" : ""}>
          <div class="tasktext">
            <b data-edit-task="${t.id}" title="点击修改待办内容">${esc(t.title)}</b>
            <small>
              ${due_markup(t.due_date, t.status)}
              <span>· ${t.notice_id ? "来自通知" : "个人待办"}</span>
              <span>· 创建于 ${t.created_at ? esc(date(t.created_at)) : "—"}</span>
            </small>
          </div>
          <span class="tag">${t.status === "completed" ? "已完成" : "待处理"}</span>
          <button type="button" class="task-del-btn" data-del-task="${t.id}" title="删除此待办" aria-label="删除此待办">${ico("trash")}</button>
        </div>`
      )
      .join("") ||
    '<div class="empty">暂无符合条件的待办事项。可在上方添加个人待办，或使用“AI 拆解通知 / 校务指南 AI”一键导入。</div>';

}

$("newNotice").onclick = () => {
  $("nEditId").value = "";
  $("dialogTitle").textContent = "发布校园通知";
  $("submitNoticeBtn").textContent = "确认发布";
  $("noticeForm").reset();
  $("nAudience").value = "全体学生";
  $("nTasksWrap")?.classList.remove("hide");
  $("dialog").showModal();
};
$("closeDialog").onclick = () => $("dialog").close();
$("cancelDialog").onclick = () => $("dialog").close();

$("noticeForm").onsubmit = async e => {
  e.preventDefault();
  const edit_id = $("nEditId").value;
  try {
    if (edit_id) {
      await api("/notices/" + edit_id, {
        method: "PATCH",
        body: JSON.stringify({
          title: $("nTitle").value.trim(),
          category: $("nCategory").value,
          audience: $("nAudience").value.trim(),
          deadline: $("nDeadline").value,
          body: $("nBody").value.trim()
        })
      });
      toast("通知修改已保存，关联待办已同步更新");
    } else {
      await api("/notices", {
        method: "POST",
        body: JSON.stringify({
          title: $("nTitle").value.trim(),
          category: $("nCategory").value,
          audience: $("nAudience").value.trim(),
          deadline: $("nDeadline").value,
          body: $("nBody").value.trim(),
          create_tasks: $("nTasks").checked
        })
      });
      toast("通知发布成功");
    }
    $("dialog").close();
    $("noticeForm").reset();
    $("nAudience").value = "全体学生";
    await refresh();
  } catch (e) {
    toast(e.message);
  }
};

/* ---- 全站横向区域抓取拖动（仅桌面鼠标拖动，不影响普通点击和移动端触摸滚动） ---- */
(function init_global_grab_scroll() {
  const selector = [
    '#knowledgePage .cat-pills', '#noticesPage #catPills', '#knowledgePills',
    '#schedDeskDateStrip', '#schedDateStrip', '#schedDeskWeekStrip', '#schedWeekStrip',
    '.sched-week-strip', '.sched-date-strip', '.sched-wg-wrap', '.sched-matrix-inner',
    '.doc-font-group', '.doc-m-font-seg', '.sched-m-seg', '.sched-d-seg'
  ].join(',');
  let active = null;
  let suppressClickEl = null;
  let suppressClickUntil = 0;

  function eligible(el) {
    if (!el || el.matches('.suggestions')) return false;
    return el.scrollWidth > el.clientWidth + 4;
  }
  document.addEventListener('pointerdown', e => {
    suppressClickEl = null;
    suppressClickUntil = 0;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const target = e.target instanceof Element ? e.target : e.target?.parentElement;
    const el = target ? target.closest(selector) : null;
    if (!eligible(el)) return;
    active = { el, id:e.pointerId, x:e.clientX, left:el.scrollLeft, moved:false };
    el.classList.add('is-grab-scroll');
  }, {passive:true});
  document.addEventListener('pointermove', e => {
    if (!active || active.id !== e.pointerId) return;
    const dx = e.clientX - active.x;
    if (!active.moved && Math.abs(dx) < 7) return;
    if (!active.moved) {
      active.moved = true;
      active.el.classList.add('is-grab-scrolling');
      try { active.el.setPointerCapture(e.pointerId); } catch (_) {}
    }
    active.el.scrollLeft = active.left - dx;
    if (e.cancelable) e.preventDefault();
  }, {passive:false});
  function finish(e) {
    if (!active || (e && active.id !== e.pointerId)) return;
    if (active.moved) {
      suppressClickEl = active.el;
      suppressClickUntil = Date.now() + 420;
      try { if (active.el.hasPointerCapture?.(active.id)) active.el.releasePointerCapture(active.id); } catch (_) {}
    }
    active.el.classList.remove('is-grab-scroll','is-grab-scrolling');
    active = null;
  }
  document.addEventListener('pointerup', finish, {passive:true});
  document.addEventListener('pointercancel', finish, {passive:true});
  document.addEventListener('click', e => {
    if (suppressClickEl && Date.now() < suppressClickUntil && suppressClickEl.contains(e.target)) {
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    }
    suppressClickEl = null;
    suppressClickUntil = 0;
  }, true);
})();

/* ---- 热门提问横向滚动 ---- */
function sync_hot_nav() {
  const track = $("suggestionsTrack");
  const prev_btn = $("sugPrev");
  const next_btn = $("sugNext");
  if (!track || !prev_btn || !next_btn) return;
  const max_scroll = track.scrollWidth - track.clientWidth;
  prev_btn.classList.toggle("hide", track.scrollLeft <= 6);
  next_btn.classList.toggle("hide", max_scroll <= 6 || track.scrollLeft >= max_scroll - 6);
}

function init_hot_bar() {
  const track = $("suggestionsTrack");
  const prev_btn = $("sugPrev");
  const next_btn = $("sugNext");
  if (!track) return;

  prev_btn?.addEventListener("click", () => {
    track.scrollBy({ left: -260, behavior: "smooth" });
  });
  next_btn?.addEventListener("click", () => {
    track.scrollBy({ left: 260, behavior: "smooth" });
  });

  track.addEventListener("scroll", sync_hot_nav, { passive: true });
  window.addEventListener("resize", sync_hot_nav);

  track.addEventListener(
    "wheel",
    e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        track.scrollLeft += e.deltaY;
      }
    },
    { passive: false }
  );

  let is_down = false;
  let start_x = 0;
  let scroll_start = 0;
  let dragged = false;

  track.addEventListener("mousedown", e => {
    is_down = true;
    dragged = false;
    track.classList.add("dragging");
    start_x = e.pageX - track.offsetLeft;
    scroll_start = track.scrollLeft;
  });

  window.addEventListener("mouseup", () => {
    if (!is_down) return;
    is_down = false;
    track.classList.remove("dragging");
  });

  track.addEventListener("mousemove", e => {
    if (!is_down) return;
    const x = e.pageX - track.offsetLeft;
    const walk = (x - start_x) * 1.25;
    if (Math.abs(walk) > 6) {
      dragged = true;
      e.preventDefault();
      track.scrollLeft = scroll_start - walk;
    }
  });

  track.querySelectorAll("button").forEach(b => {
    b.onclick = e => {
      if (dragged) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      $("question").value = b.dataset.q || b.textContent;
      auto_resize_question();
      $("question").focus();
    };
  });

  setTimeout(sync_hot_nav, 100);
}
init_hot_bar();

/* ---- 校规制度库 ---- */
let kb_total = 0; 
function kb_total_text() {
  return kb_total > 0 ? String(kb_total) : "…";
}
function apply_kb_count(total, chunks) {
  const n = Number(total);
  if (!Number.isFinite(n) || n <= 0) return;
  kb_total = n;
  document.querySelectorAll("[data-kb-count]").forEach(el => { el.textContent = String(n); });
  document.querySelectorAll("[data-kb-count-title]").forEach(el => {
    el.title = `点击查阅 ${n} 份校规制度原文`;
  });
  const stat = $("statKnowledge");
  if (stat) stat.textContent = String(n);
  const allKbPill = document.querySelector('#knowledgePills .pill-btn[data-kdept=""]');
  if (allKbPill) allKbPill.textContent = `全部 (${n})`;
  const chunk_num = Number(chunks);
  if (Number.isFinite(chunk_num) && chunk_num > 0) {
    document.querySelectorAll("[data-kb-chunks]").forEach(el => { el.textContent = String(chunk_num); });
  }
}
function set_kb_counts(total, docs = []) {
  const n = Number(total);
  if (Number.isFinite(n) && n > 0) apply_kb_count(n);
  const dept_counts = { "教务处": 0, "学生工作部": 0 };
  for (const doc of docs || []) if (Object.prototype.hasOwnProperty.call(dept_counts, doc.dept)) dept_counts[doc.dept]++;
  document.querySelectorAll("#knowledgePills .pill-btn[data-kdept]").forEach(btn => {
    const dept = btn.dataset.kdept || "";
    const base = btn.dataset.baseLabel || (dept || "全部");
    if (!dept) btn.textContent = `${base} (${kb_total_text()})`;
    else if (docs.length) btn.textContent = `${base} (${dept_counts[dept] || 0})`;
  });
  const select = $("knowledgeDept");
  if (select && docs.length) {
    [...select.options].forEach(option => {
      const dept = option.value;
      const base = option.dataset.baseLabel || option.textContent.replace(/\s*（\d+）$/, "");
      option.dataset.baseLabel = base;
      if (!dept) option.textContent = `${base}（${kb_total_text()}）`;
      else if (Object.prototype.hasOwnProperty.call(dept_counts, dept)) option.textContent = `${base}（${dept_counts[dept] || 0}）`;
    });
  }
}
function clip_snippet(content, title = "") {
  let text = String(content || "").replace(/^\s*【\d{3}】\s*/, "");
  if (title && text.startsWith(title)) text = text.slice(title.length);
  text = text.replace(/^\s*【(?:部门|栏目|日期|链接)】[^\n]*(?:\n|$)/gm, "");
  return text.trim();
}
function set_result_meta({ shown = 0, query = "", dept = "", matched = 0, loading = false, failed = false } = {}) {
  const el = $("knowledgeResultMeta");
  if (!el) return;
  if (loading) { el.textContent = "正在加载制度目录…"; return; }
  if (failed) { el.textContent = "制度目录加载失败，请检查网络后重试。"; return; }
  const filter = query ? `关键词“${query}”` : (dept ? `部门“${dept}”` : "全部制度");
  el.textContent = query
    ? `${filter}：找到 ${shown} 份相关文件${matched ? `，另有 ${matched} 条款片段可直接阅读` : ""}。目录共 ${kb_total_text()} 份唯一标题文件。`
    : `${filter}：当前显示 ${shown} / ${kb_total_text()} 份文件。`;
}

function render_knowledge_grid(docs, matched_chunks = [], q = "") {
  kb_render_sig = `${docs.length}|${q}|${$("knowledgeDept")?.value || ""}|${kb_total}|${matched_chunks.length}`;
  const matched_box = $("knowledgeMatchedBox");
  const matched_list = $("knowledgeMatchedList");
  if (q && matched_chunks.length && matched_box && matched_list) {
    matched_box.classList.remove("hide");
    matched_list.innerHTML = matched_chunks
      .map(c => {
        const text = clip_snippet(c.content, c.docTitle || c.name);
        return `<article class="notice-card">
          <div class="notice-top">
            <div class="notice-tags">
              <span class="tag">${esc(c.dept || "学校制度")}</span>
              <span class="pill">${esc(c.category || "规章条款")}</span>
            </div>
            <div class="notice-actions">
              <button type="button" class="outline" data-read-doc="${esc(c.docTitle || c.name)}">${ico("book")}阅读整篇制度</button>
              <button type="button" class="ai-btn" data-ask-doc="${esc(c.docTitle || c.name)}">${ico("sparkles")}AI 解读</button>
            </div>
          </div>
          <h3>${esc(c.name)}</h3>
          <p>${esc(text.slice(0, 360))}${text.length > 360 ? "…" : ""}</p>
        </article>`;
      })
      .join("");
  } else if (matched_box) {
    matched_box.classList.add("hide");
  }

  const grid = $("knowledgeGrid");
  if (grid) {
    const total_txt = esc(kb_total_text());
    grid.innerHTML =
      docs
        .map(
          d => `<article class="knowledge-card${d.is_custom ? " is-custom-doc" : ""}">
            <div>
              <div class="notice-top knowledge-card-top">
                <span class="tag">${esc(d.dept || "学校部门")}</span>
                ${d.is_custom ? `<span class="tag custom-kb-tag">补充规定</span>` : ""}
                <span class="doc-index" title="目录内唯一序号">档案 ${esc(d.catalog_no || String(d.id || 0).padStart(3, "0"))}/${total_txt}</span>
                <small class="muted">${esc(d.date || "日期未标注")}</small>
              </div>
              <h4>${esc(d.title)}</h4>
              <p>${esc(d.preview || "")}</p>
            </div>
            <div class="knowledge-card-foot">
              <small class="muted">${esc(d.category || "规章制度")} · ${d.chunk_count || 1} 节</small>
              <div class="knowledge-card-actions">
                ${d.is_custom && me?.role === "admin" ? `<button type="button" class="outline danger-soft" data-del-custom-doc="${esc(String(d.custom_id || ""))}">${ico("trash")}移除</button>` : ""}
                <button type="button" class="outline" data-read-doc="${esc(d.title)}">${ico("book")}查看原文</button>
                <button type="button" class="ai-btn" data-ask-doc="${esc(d.title)}">${ico("sparkles")}解读</button>
              </div>
            </div>
          </article>`
        )
        .join("") || '<div class="panel empty" style="grid-column:1/-1">没有找到匹配的规章制度文件。</div>';
  }
}

async function load_knowledge() {
  const q = ($("knowledgeSearch")?.value || "").trim();
  const dept = $("knowledgeDept")?.value || "";
  const grid = $("knowledgeGrid");
  const matched_box = $("knowledgeMatchedBox");
  const request_seq = ++knowledge_request_seq;
  $("clearKnowledgeSearch")?.classList.toggle("hide", !q);

  if (!q && all_knowledge_docs_cache) {
    const filtered = dept ? all_knowledge_docs_cache.filter(d => d.dept === dept) : all_knowledge_docs_cache;
    knowledge_docs = filtered;
    set_kb_counts(kb_total, all_knowledge_docs_cache);
    set_result_meta({ shown: filtered.length, dept });
    const sig = `${filtered.length}||${dept}|${kb_total}|0`;
    if (sig !== kb_render_sig) render_knowledge_grid(filtered, [], "");
    return;
  }
  if (grid) grid.setAttribute("aria-busy", "true");
  set_result_meta({ loading: true });
  if (grid && !knowledge_docs.length) {
    grid.innerHTML = Array.from({ length: 4 }, () => `<article class="knowledge-card kb-skeleton" aria-hidden="true"><div class="kb-sk-line w-30"></div><div class="kb-sk-line w-70"></div><div class="kb-sk-line w-90"></div></article>`).join("");
  }
  try {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (dept) params.set("dept", dept);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const data = await api("/knowledge" + qs);
    if (request_seq !== knowledge_request_seq) return;
    if (!data || !Array.isArray(data.docs)) throw Error("制度目录返回格式异常，请稍后重试。");
    knowledge_docs = data.docs;
    const total_docs = Number(data.total_docs ?? (all_knowledge_docs_cache ? all_knowledge_docs_cache.length : knowledge_docs.length));
    if (!q && !dept && knowledge_docs.length) all_knowledge_docs_cache = knowledge_docs;
    if (!q && !dept) set_kb_counts(total_docs, knowledge_docs);
    else if (all_knowledge_docs_cache) set_kb_counts(total_docs, all_knowledge_docs_cache);
    const matched_chunks = Array.isArray(data.matched_chunks) ? data.matched_chunks : [];
    set_result_meta({ shown: knowledge_docs.length, query: q, dept, matched: matched_chunks.length });
    render_knowledge_grid(knowledge_docs, matched_chunks, q);
  } catch (e) {
    if (request_seq !== knowledge_request_seq) return;
    if (grid) grid.innerHTML = `<div class="panel empty" style="grid-column:1/-1" role="alert">${esc(e.message || "制度目录加载失败")}<br><button type="button" class="outline" id="retryKnowledgeBtn" style="margin-top:10px">重新加载</button></div>`;
    set_result_meta({ failed: true });
    if (matched_box) matched_box.classList.add("hide");
    $("retryKnowledgeBtn")?.addEventListener("click", load_knowledge, { once: true });
    toast(e.message || "制度目录加载失败，请检查网络后重试");
  } finally {
    if (request_seq === knowledge_request_seq && grid) grid.removeAttribute("aria-busy");
  }
}
/* ---- 制度原文阅读器 ---- */
const doc_font_key = "kbDocFontScale";
let doc_font_scale = (() => {
  const v = Number(localStorage.getItem(doc_font_key));
  return Number.isFinite(v) && v >= 0.8 && v <= 1.5 ? v : 1;
})();
let doc_outline_heads = [];

function apply_font_scale() {
  const paper = $("docDialogBody");
  if (paper) paper.style.fontSize = `${(16.5 * doc_font_scale).toFixed(1)}px`;
  const level = doc_font_scale > 1.001 ? 1 : (doc_font_scale < 0.999 ? -1 : 0);
  document.querySelectorAll("[data-font]").forEach(b => {
    b.classList.toggle("active", Number(b.dataset.font) === level);
  });
}

function render_doc_html(text) {
  const lines = String(text || "").replace(/\r/g, "").split("\n").map(x => x.trim()).filter(Boolean);
  const out = [];
  let sec_id = 0;
  const is_cell_line = s =>
    s.length <= 26 &&
    !/[。；：！？”]$/.test(s) &&
    !/^第[一二三四五六七八九十百零\d]+[章条]/.test(s) &&
    !/^[一二三四五六七八九十]+、/.test(s) &&
    !/^附件/.test(s);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (is_cell_line(line)) {
      let j = i;
      while (j < lines.length && is_cell_line(lines[j])) j++;
      const run = lines.slice(i, j);
      if (run.length >= 4) {
        out.push('<div class="doc-table">' + run.map(x => `<div class="doc-trow">${esc(x)}</div>`).join("") + "</div>");
        i = j - 1;
        continue;
      }
    }

    if (line.length <= 42 && /^第[一二三四五六七八九十百零\d]+章[\s　]/.test(line)) {
      out.push(`<h3 class="doc-h2" id="doc-sec-${++sec_id}">${esc(line)}</h3>`);
      continue;
    }
    const art = line.match(/^(第[一二三四五六七八九十百零\d]+条)[\s　]*(.*)$/);
    if (art) {
      const rest = art[2].trim();
      const cls = rest && rest.length <= 14 && !/[。；，]/.test(rest) ? "doc-p doc-ptitle" : "doc-p";
      out.push(`<p class="${cls}"><span class="doc-no">${esc(art[1])}</span>${esc(rest)}</p>`);
      continue;
    }
    if (line.length <= 42 && /^[一二三四五六七八九十]+、/.test(line)) {
      out.push(`<h4 class="doc-h3" id="doc-sec-${++sec_id}">${esc(line)}</h4>`);
      continue;
    }
    if (/^[（(][一二三四五六七八九十]+[）)]/.test(line)) {
      out.push(`<p class="doc-p doc-li2">${esc(line)}</p>`);
      continue;
    }
    if (/^\d+[.、]/.test(line)) {
      out.push(`<p class="doc-p doc-li">${esc(line)}</p>`);
      continue;
    }
    if (/^(办理步骤|办理流程|办理程序|申请条件|受理条件|所需材料|办理材料|注意事项|适用范围|办理时限|办理地点|咨询电话|联系方式|说明|备注)$/.test(line)) {
      out.push(`<h4 class="doc-h3" id="doc-sec-${++sec_id}">${esc(line)}</h4>`);
      continue;
    }
    if (/^附件[:：]/.test(line)) {
      const items = [line.replace(/^附件[:：]\s*/, "")];
      let j = i + 1;
      while (j < lines.length && /^(\d+[.、]|附件\s*\d+)/.test(lines[j])) {
        items.push(lines[j]);
        j++;
      }
      out.push(
        '<div class="doc-attach"><div class="doc-attach-head">附件清单</div>' +
          items.map(t => `<div class="doc-attach-item">${esc(t)}</div>`).join("") +
          "</div>"
      );
      i = j - 1;
      continue;
    }
    if (/〔\d{4}〕\s*\d+\s*号$/.test(line) && line.length <= 30) {
      out.push(`<p class="doc-docnum">${esc(line)}</p>`);
      continue;
    }
    if (line.length <= 24 && /^(二[〇零一二三四五六七八九]{3}|\d{4})年.{1,3}月.{1,3}日$/.test(line)) {
      out.push(`<p class="doc-sign">${esc(line)}</p>`);
      continue;
    }
    if (i >= lines.length - 4 && line.length <= 14 && /^(西安文理学院|教务处|学生工作部|学生工作处|党政办公室)/.test(line)) {
      out.push(`<p class="doc-sign">${esc(line)}</p>`);
      continue;
    }
    out.push(`<p class="doc-p">${esc(line)}</p>`);
  }
  return out.join("");
}

function build_outline(paper) {
  const box = $("docOutline");
  if (!box) return;
  doc_outline_heads = [...paper.querySelectorAll(".doc-h2, .doc-h3")];
  const scroll = $("docReaderScroll");
  if (doc_outline_heads.length < 2) {
    box.classList.add("hide");
    box.innerHTML = "";
    scroll?.classList.add("no-outline");
    return;
  }
  scroll?.classList.remove("no-outline");
  box.classList.remove("hide");
  box.innerHTML =
    '<div class="doc-outline-title">章节目录</div>' +
    doc_outline_heads
      .map(h => {
        const lv2 = h.classList.contains("doc-h3");
        return `<button type="button" class="doc-outline-item${lv2 ? " lv2" : ""}" data-target="${h.id}">${esc(h.textContent.slice(0, 30))}</button>`;
      })
      .join("");
  box.querySelectorAll("[data-target]").forEach(btn => {
    btn.onclick = () => {
      const target = document.getElementById(btn.dataset.target);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      if (window.innerWidth < 900) document.body.classList.remove("doc-outline-open");
      set_outline_active(btn.dataset.target);
    };
  });
}

function set_outline_active(id) {
  document.querySelectorAll(".doc-outline-item").forEach(b => {
    b.classList.toggle("active", b.dataset.target === id);
  });
}

function sync_doc_progress() {
  const sc = $("docReaderScroll");
  const bar = $("docReaderProgress");
  if (!sc || !bar) return;
  const max = sc.scrollHeight - sc.clientHeight;
  const pct = max > 8 ? Math.min(100, Math.max(0, (sc.scrollTop / max) * 100)) : 100;
  bar.style.width = `${pct}%`;
  if (!doc_outline_heads.length) return;
  const top = sc.getBoundingClientRect().top + 72;
  let current = doc_outline_heads[0];
  for (const h of doc_outline_heads) {
    if (h.getBoundingClientRect().top <= top) current = h;
    else break;
  }
  if (current?.id) set_outline_active(current.id);
}

async function open_doc_reader(doc_title, highlight_articles = []) {
  if (!doc_title) return;
  const clean_title = String(doc_title).split(" · ")[0].trim();
  const hlList = Array.isArray(highlight_articles)
    ? highlight_articles.map(s => String(s || "").trim()).filter(Boolean)
    : [];
  try {
    const data = await api("/knowledge?doc=" + encodeURIComponent(clean_title));
    const doc = data.doc || { title: clean_title, dept: "学校部门", category: "规章制度", url: "https://jwc.xawl.edu.cn/" };
    if (Number(data.total_docs) > 0) apply_kb_count(data.total_docs);
    const chunks = Array.isArray(data.chunks) ? data.chunks : [];
    const full_text = chunks.map(c => c.content).join("\n");
    current_doc_viewing = { ...doc, fullText: full_text };

    $("docDialogDept").textContent = doc.dept || "学校部门";
    $("docDialogCategory").textContent = doc.category || "规章制度";
    $("docDialogDate").textContent = doc.date || "";
    $("docDialogTitle").textContent = doc.title || clean_title;
    $("docDialogIndex").textContent = `档案 ${doc.catalog_no || "—"}/${kb_total_text()}`;

    const paper = $("docDialogBody");
    const paperTitle = `<h1 class="doc-paper-title">${esc(doc.title || clean_title)}</h1>`;
    paper.innerHTML = paperTitle + (render_doc_html(full_text) || '<p class="doc-p">暂无正文内容</p>');
    apply_font_scale();
    build_outline(paper);

    let firstHlEl = null;
    const hitLabels = [];
    if (hlList.length) {
      const blocks = [...paper.querySelectorAll("p, h2, h3, li")];
      for (const art of hlList) {
        const matched = blocks.find(el => (el.textContent || "").includes(art));
        if (matched) {
          matched.classList.add("doc-clause-hl");
          if (!firstHlEl) firstHlEl = matched;
          if (!hitLabels.includes(art)) hitLabels.push(art);
        }
      }
      if (hitLabels.length) {
        const banner = document.createElement("div");
        banner.className = "doc-hl-banner";
        banner.innerHTML = `<span class="doc-hl-spark">✦</span><span>已为你自动定位 AI 引用条款：<b>${esc(hitLabels.join("、"))}</b></span>`;
        const h1 = paper.querySelector(".doc-paper-title");
        if (h1 && h1.nextSibling) paper.insertBefore(banner, h1.nextSibling);
        else paper.prepend(banner);
      }
    }

    const chars = full_text.replace(/\s/g, "").length;
    const meta = $("docReaderMeta");
    if (meta) meta.textContent = `${chars.toLocaleString("zh-CN")} 字 · ${chunks.length} 节`;

    const link = $("docDialogUrl");
    if (link) {
      const url = doc.url || "";
      link.href = url || "#";
      link.classList.toggle("hide", !url);
    }

    $("docDialog")?.showModal();
    const sc = $("docReaderScroll");
    if (firstHlEl) {
      requestAnimationFrame(() => {
        firstHlEl.scrollIntoView({ behavior: "smooth", block: "center" });
        sync_doc_progress();
      });
    } else {
      if (sc) sc.scrollTop = 0;
      requestAnimationFrame(sync_doc_progress);
    }
  } catch (e) {
    toast(e.message || "未能加载该制度原文");
  }
}

$("docReaderScroll")?.addEventListener("scroll", sync_doc_progress, { passive: true });
document.querySelectorAll("[data-font]").forEach(btn => {
  btn.onclick = () => {
    const delta = Number(btn.dataset.font);
    doc_font_scale = delta === 0 ? 1 : Math.min(1.4, Math.max(0.85, Number((doc_font_scale + delta * 0.1).toFixed(2))));
    try { localStorage.setItem(doc_font_key, String(doc_font_scale)); } catch {}
    apply_font_scale();
  };
});
$("docOutlineToggle")?.addEventListener("click", () => {
  if (window.innerWidth > 900) document.body.classList.toggle("doc-outline-hidden");
  else document.body.classList.toggle("doc-outline-open");
});
$("docDialog")?.addEventListener("click", e => {
  if (e.target === $("docDialog")) $("docDialog")?.close();
});
$("docDialog")?.addEventListener("close", () => {
  document.body.classList.remove("doc-outline-open");
  document.body.classList.remove("doc-outline-hidden");
});

$("closeDocDialog")?.addEventListener("click", () => $("docDialog")?.close());
$("copyDocTextBtn")?.addEventListener("click", async () => {
  if (!current_doc_viewing?.fullText) return;
  const ok = await copy_text_safe(`《${current_doc_viewing.title}》\n\n${current_doc_viewing.fullText}`);
  toast(ok ? "制度全文已复制到剪贴板" : "复制失败");
});
$("askAiDocBtn")?.addEventListener("click", () => {
  if (!current_doc_viewing?.title) return;
  const title = current_doc_viewing.title;
  $("docDialog")?.close();
  go("ai");
  $("question").value = `请帮我详细解读《${title}》的核心办理要求、所需材料和关键注意事项。`;
  auto_resize_question();
  $("askForm").requestSubmit();
});

$("knowledgeDept")?.addEventListener("change", () => {
  document.querySelectorAll("#knowledgePills .pill-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.kdept !== undefined && b.dataset.kdept === $("knowledgeDept").value && !$("knowledgeSearch").value.trim());
  });
  load_knowledge();
});
$("knowledgeSearch")?.addEventListener("input", () => {
  clearTimeout(k_search_timer);
  k_search_timer = setTimeout(load_knowledge, 240);
});
$("knowledgeSearch")?.addEventListener("keydown", e => {
  if (e.key === "Enter") {
    e.preventDefault();
    clearTimeout(k_search_timer);
    load_knowledge();
  }
});
$("clearKnowledgeSearch")?.addEventListener("click", () => {
  $("knowledgeSearch").value = "";
  document.querySelectorAll("#knowledgePills .pill-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.kdept !== undefined && b.dataset.kdept === $("knowledgeDept").value);
  });
  load_knowledge();
});
document.querySelectorAll("#knowledgePills .pill-btn").forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll("#knowledgePills .pill-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    if (btn.dataset.kdept !== undefined) {
      $("knowledgeDept").value = btn.dataset.kdept;
      $("knowledgeSearch").value = "";
    } else if (btn.dataset.kq !== undefined) {
      $("knowledgeDept").value = "";
      $("knowledgeSearch").value = btn.dataset.kq;
    }
    if (typeof sync_xz_select === "function") sync_xz_select($("knowledgeDept"));
    load_knowledge();
  };
});

/* ---- AI 问答 ---- */
async function check_ai() {
  try {
    let d = await api("/health");
    $("aiStatus").textContent = d.ai_configured ? "在线" : "未配置";
    $("aiStatus").classList.toggle("ready", d.ai_configured);
    apply_kb_count(d.knowledge_files, d.knowledge_chunks);
  } catch {
    $("aiStatus").classList.remove("ready");
    $("aiStatus").textContent = "离线";
  }
}

const md_url_trail_re = /[.,;:!?'")\]}>】）》」』，。、；：！？…·～`]+$/;

function trim_url_tail(input) {
  let s = String(input || "").trim();
  for (let guard = 0; guard < 10; guard++) {
    const m = s.match(md_url_trail_re);
    if (!m) break;
    let cut = m[0];
    const opens = (s.match(/\(/g) || []).length;
    const closes = (s.match(/\)/g) || []).length;
    if (closes <= opens) cut = cut.replace(/\)/g, "");
    if (!cut) break;
    s = s.slice(0, s.length - cut.length);
  }
  return s;
}

function short_url_text(url) {
  const s = String(url).replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return s.length <= 56 ? s : `${s.slice(0, 32)}…${s.slice(-18)}`;
}

function md_anchor(url, text) {
  const href = trim_url_tail(url);
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) return esc(String(text || url || ""));
  const label = String(text || "").trim() || short_url_text(href);
  return (
    `<a class="md-link" href="${esc(href)}" target="_blank" rel="noopener noreferrer"` +
    ` title="${esc(href)}">${esc(label)}</a>`
  );
}

const emoji_svg_map = [
  [/📌/gu, "pin"],
  [/📍|🏢|🏫/gu, "map-pin"],
  [/🚑|🆘|🎯/gu, "target"],
  [/📋|📝/gu, "clipboard"],
  [/🧭|🔄/gu, "route"],
  [/⚠️?|❗|❕|🚨|🌡️?/gu, "alert"],
  [/✅|☑️?|✔️?/gu, "check-square"],
  [/❌|❎/gu, "x-circle"],
  [/💡/gu, "bulb"],
  [/🌐|📎|🔗/gu, "link"],
  [/📄|📑|📃|🪪/gu, "file-text"],
  [/📚|📖/gu, "book"],
  [/🔍|🔎/gu, "search"],
  [/⏰|⏳|🕒/gu, "clock"],
  [/📅|🗓️?/gu, "calendar"],
  [/🔔|📢|📞|📱|☎️/gu, "bell"],
  [/🎓/gu, "graduation"],
  [/🏆|🥇/gu, "award"],
  [/🔑|🔒/gu, "key"],
  [/✨|🤖/gu, "ai-brand"],
  [/⭐|🌟/gu, "star"]
];

function render_math_expr(tex, displayMode = false) {
  const expr = String(tex || "").trim();
  if (!expr) return "";
  if (typeof window !== "undefined" && window.katex && typeof window.katex.renderToString === "function") {
    try {
      const html = window.katex.renderToString(expr, { displayMode, throwOnError: false, strict: false });
      return displayMode ? `<div class="md-math-block">${html}</div>` : `<span class="md-math-inline">${html}</span>`;
    } catch {}
  }
  return displayMode
    ? `<div class="md-math-block"><code class="md-math-fallback">${esc(expr)}</code></div>`
    : `<code class="md-math-fallback">${esc(expr)}</code>`;
}

function parse_inline_markdown(raw) {
  const slots = [];
  const keep = html => {
    slots.push(html);
    return `\u0000${slots.length - 1}\u0000`;
  };

  let s = String(raw ?? "");

  // 1. 先保护行内代码，避免代码里的 $ 或反斜杠被当成公式
  s = s.replace(/`([^`\n]+)`/g, (m, code) => keep(`<code class="md-code">${esc(code)}</code>`));

  // 2. 保护并渲染行内/行级公式（$$...$$、\[...\]、\(...\)、$...$，避免误伤纯价格 $100）
  s = s.replace(/\$\$([^\n]+?)\$\$/g, (m, expr) => keep(render_math_expr(expr, true)));
  s = s.replace(/\\\[([^\n]+?)\\\]/g, (m, expr) => keep(render_math_expr(expr, true)));
  s = s.replace(/\\\((.+?)\\\)/g, (m, expr) => keep(render_math_expr(expr, false)));
  s = s.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g, (m, pre, expr) => {
    const t = expr.trim();
    if (/^\d+(?:[.,]\d+)?$/.test(t)) return m;
    return pre + keep(render_math_expr(t, false));
  });

  s = s.replace(
    /\[([^\]\n]{1,160})\]\(\s*<?((?:https?:\/\/|mailto:)(?:[^\s()]|\([^\s()]*\))+)>?\s*\)/g,
    (m, text, url) => keep(md_anchor(url, text))
  );

  s = s.replace(
    /(^|[^\w./@%-])((?:https?:\/\/)[^\s<>"'`()[\]{}）】》」』，。；：！？]+)/g,
    (m, pre, url) => pre + keep(md_anchor(url, ""))
  );

  for (const [re, iconName] of emoji_svg_map) {
    s = s.replace(re, () => keep(ico(iconName, `ico-xs md-ico-${iconName}`)));
  }
  s = s.replace(/[\p{Extended_Pictographic}\u200d\uFE0F]+/gu, "");

  s = esc(s);
  s = s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");

  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => slots[Number(i)] ?? "");
}

const cn_num = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function cn_to_num(s) {
  const t = String(s || "").trim();
  if (/^\d+$/.test(t)) return t;
  if (t === "十") return "10";
  if (t.length === 2 && t[0] === "十") return "1" + cn_num[t[1]];
  if (t.length === 2 && t[1] === "十") return cn_num[t[0]] + "0";
  return String(cn_num[t] || t);
}

const md_section_kinds = [
  [/结论|依据|政策|适用|判断|题意|考点|思路/, "decision", "target"],
  [/对比|比较|算账|方案|权衡|区别/, "decision", "sliders"],
  [/奖|助|贷|绩点|学分|学位/, "materials", "award"],
  [/材料|表单|清单|证件|附件/, "materials", "clipboard"],
  [/流程|步骤|动线|顺序|程序|分步|拆解|解析|推导|过程|概念|逐项/, "flow", "route"],
  [/时间|日期|节点|截止|安排/, "flow", "clock"],
  [/红线|注意|风险|警示|禁止|违规|提醒|验算|易错/, "warn", "alert"],
  [/行动|待办|下一步|要做|执行|兜底|备选|B计划|最终答案|答案/, "action", "check-square"],
  [/确认|追问|需要你|补充|提示|技巧|话术/, "ask", "bulb"],
];

function md_section_kind(title) {
  for (const [re, kind, icon] of md_section_kinds) if (re.test(title)) return [kind, icon];
  return ["note", "file-text"];
}

function format_markdown_safe(text) {
  const raw = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/<!--\s*(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)[\s\S]*?(?:(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)?-->|$)/g, "");
  if (!raw.trim()) return "";

  const lines = raw.split("\n");
  const out = [];
  let in_code_block = false;
  let code_lines = [];
  let in_math_block = false;
  let math_close_token = "";
  let math_lines = [];
  let list_type = null;
  let list_items = [];
  let table_rows = [];
  let quote_lines = [];
  let cur_sec_kind = "";

  const strip_redundant_lead_ico = (s) => {
    if (!cur_sec_kind || cur_sec_kind === "note") return s;
    if (cur_sec_kind === "warn") {
      return s.replace(/^(\*{0,2})\s*(?:⚠️?|❗|❕|🚨|💡|📌)\s*/u, "$1");
    }
    if (cur_sec_kind === "action" || cur_sec_kind === "decision" || cur_sec_kind === "flow") {
      return s.replace(/^(\*{0,2})\s*(?:✅|☑️?|✔️?|🎯)\s*/u, "$1");
    }
    return s;
  };

  const flush_quote = () => {
    if (!quote_lines.length) return;
    const rawJoined = quote_lines.join("\n").trim();
    if (!rawJoined) { quote_lines = []; return; }
    const looksLikeTemplate = /\[(?:姓名|学号|学院|专业|班级|课程|日期|时间|处分|文件号)|(?:[\[【][^\]】\n]{1,12}[\]】][^，,]{0,6}|老师|辅导员|教务处?老师)(?:您)?好|尊敬的|关于[^\n]{2,20}申请|申请人[：:]/.test(rawJoined);
    const isWarnQ = !looksLikeTemplate && /红线|注意|切勿|严禁|警告|缺考|作弊|处分|风险|无效/.test(rawJoined);
    const isQuestionQ = !looksLikeTemplate && !isWarnQ && (
      /(?:^|\n)\s*[A-D][.．、]\s*\S/.test(rawJoined)
      || /(?:关系是|下列说法|下列关于|正确的是|错误的是|下列选项|题目[：:]|已知[^\n]{1,36}(?:求|设|则)|求证|解方程)/.test(rawJoined)
    );
    const bodyHtml = quote_lines
      .filter((ln, idx, arr) => ln.trim() || (idx > 0 && idx < arr.length - 1))
      .map(ln => (ln.trim() ? `<div>${parse_inline_markdown(ln)}</div>` : `<div class="md-q-gap"></div>`))
      .join("");
    const isCopyable = looksLikeTemplate;
    const qIco = ico(isWarnQ ? "alert" : (looksLikeTemplate ? "copy" : (isQuestionQ ? "book" : "bulb")), `ico-xs ${isWarnQ ? "md-ico-alert" : (looksLikeTemplate ? "md-ico-pin" : "md-ico-bulb")}`);
    const qLabel = isWarnQ ? "注意事项" : (looksLikeTemplate ? "话术模板" : (isQuestionQ ? "原题还原" : "重点摘录"));
    const cleanCopyTxt = rawJoined.replace(/^[“"「]+|[”"」]+$/g, "").trim();
    const copyBtn = isCopyable
      ? `<button type="button" class="md-copy-snippet-btn" data-copy-snippet="${esc(cleanCopyTxt)}" title="一键复制这段话术或模板">${ico("copy", "ico-xs")}<span>复制此段</span></button>`
      : "";
    out.push(
      `<blockquote class="md-quote${isWarnQ ? " is-warn" : ""}${isCopyable ? " is-copyable" : ""}${isQuestionQ ? " is-question" : ""}"><div class="md-quote-head"><span class="md-quote-badge">${qIco}<span>${qLabel}</span></span>${copyBtn}</div><div class="md-quote-body">${bodyHtml}</div></blockquote>`
    );
    quote_lines = [];
  };

  const flush_list = () => {
    if (!list_type || !list_items.length) return;
    const cls = list_type === "ol" ? "md-ol" : "md-list";
    out.push(`<${list_type} class="${cls}">${list_items.join("")}</${list_type}>`);
    list_type = null;
    list_items = [];
  };

  const flush_table = () => {
    if (!table_rows.length) return;
    if (table_rows.length === 1) {
      out.push(`<p class="md-p">${parse_inline_markdown(table_rows[0])}</p>`);
      table_rows = [];
      return;
    }
    const parse_cells = row =>
      row
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map(c => parse_inline_markdown(c.trim()));
    const headers = parse_cells(table_rows[0]);
    const start_idx = /^\|[\s:-]+\|/.test(table_rows[1].trim()) ? 2 : 1;
    const body_html = table_rows
      .slice(start_idx)
      .map(r => `<tr>${parse_cells(r).map(c => `<td>${c}</td>`).join("")}</tr>`)
      .join("");
    out.push(
      `<div class="md-table-wrap"><table class="md-table"><thead><tr>${headers
        .map(h => `<th>${h}</th>`)
        .join("")}</tr></thead><tbody>${body_html}</tbody></table></div>`
    );
    table_rows = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      flush_quote();
      flush_list();
      flush_table();
      if (!in_code_block) {
        in_code_block = true;
        code_lines = [];
      } else {
        const codeTxt = code_lines.join("\n");
        const preCopyBtn = codeTxt.trim().length >= 8
          ? `<button type="button" class="md-copy-snippet-btn is-pre" data-copy-snippet="${esc(codeTxt)}" title="复制这段内容">${ico("copy", "ico-xs")}<span>复制</span></button>`
          : "";
        out.push(`<div class="md-pre-wrap">${preCopyBtn}<pre class="md-pre"><code>${esc(codeTxt)}</code></pre></div>`);
        in_code_block = false;
      }
      continue;
    }
    if (in_code_block) {
      code_lines.push(line);
      continue;
    }

    if (in_math_block) {
      if (trimmed === math_close_token || (math_close_token === "$$" && trimmed.endsWith("$$")) || (math_close_token === "\\]" && trimmed.endsWith("\\]"))) {
        const tail = trimmed === math_close_token ? "" : trimmed.slice(0, -math_close_token.length);
        if (tail.trim()) math_lines.push(tail);
        out.push(render_math_expr(math_lines.join("\n"), true));
        in_math_block = false;
        math_close_token = "";
        math_lines = [];
      } else {
        math_lines.push(line);
      }
      continue;
    }
    if ((trimmed === "$$" || trimmed === "\\[") || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$")) || (trimmed.startsWith("\\[") && !trimmed.includes("\\]"))) {
      flush_quote();
      flush_list();
      flush_table();
      in_math_block = true;
      math_close_token = trimmed.startsWith("\\[") ? "\\]" : "$$";
      const firstPart = trimmed.slice(2).trim();
      math_lines = firstPart ? [firstPart] : [];
      continue;
    }
    if ((trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) || (trimmed.startsWith("\\[") && trimmed.endsWith("\\]") && trimmed.length > 4)) {
      flush_quote();
      flush_list();
      flush_table();
      out.push(render_math_expr(trimmed.slice(2, -2), true));
      continue;
    }

    if (/^>\s*(.*)$/.test(trimmed)) {
      flush_list();
      flush_table();
      quote_lines.push(trimmed.replace(/^>\s*/, ""));
      continue;
    } else if (quote_lines.length) {
      flush_quote();
    }

    if (/^\|.+\|$/.test(trimmed)) {
      flush_quote();
      flush_list();
      table_rows.push(trimmed);
      continue;
    } else if (table_rows.length) {
      flush_table();
    }

    if (!trimmed) {
      flush_quote();
      flush_list();
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      flush_list();
      out.push('<hr class="md-hr">');
      continue;
    }

    const bracketSecMatch = trimmed.match(
      /^(?:[-*•]\s*)?(?:#{1,4}\s*)?\**\s*(?:[\p{Extended_Pictographic}\u200d\uFE0F✅☑️✔️⚠️❗❕🚨]*)\s*\**\s*【([^】\n]{2,24})】\s*\**\s*[：:]?\s*\**\s*(.*)$/u
    );
    let emojiSecMatch = !bracketSecMatch ? trimmed.match(
      /^(?:[-*•]\s*)?(?:#{1,4}\s*|\*\*)\s*(?:[\p{Extended_Pictographic}\u200d\uFE0F✅☑️✔️⚠️❗❕🚨]+)\s*\**\s*([^：:*#\n【】]{2,20}?)\s*\**\s*(?:[：:]\s*\**\s*(.*)|$)$/u
    ) : null;
    if (emojiSecMatch && (cur_sec_kind === "action" || cur_sec_kind === "warn")) {
      const candTitle = emojiSecMatch[1].replace(/\*+/g, "").trim();
      if (md_section_kind(candTitle)[0] === "note") emojiSecMatch = null;
    }
    const sec_match = bracketSecMatch || emojiSecMatch;
    if (sec_match) {
      flush_list();
      flush_table();
      const sec_title = sec_match[1].replace(/\*+/g, "").trim();
      const sec_rest = (sec_match[2] || "").replace(/^\*+\s*/, "").trim();
      const [kind, icon] = md_section_kind(sec_title);
      cur_sec_kind = kind;
      out.push(
        `<div class="md-section md-section-${kind}">${ico(icon)}` +
          `<span class="md-section-title">${esc(sec_title)}</span>` +
          (sec_rest ? `<span class="md-section-rest">${parse_inline_markdown(strip_redundant_lead_ico(sec_rest))}</span>` : "") +
          `</div>`
      );
      continue;
    }

    const h_match = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (h_match) {
      flush_list();
      const level = h_match[1].length;
      const plainH = h_match[2].replace(/\*\*/g, "").trim();
      const [hKind, hIcon] = md_section_kind(plainH);
      if (plainH.length <= 24 && hKind !== "note") {
        cur_sec_kind = hKind;
        out.push(`<div class="md-section md-section-${hKind}">${ico(hIcon)}<span class="md-section-title">${esc(plainH)}</span></div>`);
        continue;
      }
      cur_sec_kind = "";
      const content = parse_inline_markdown(h_match[2]);
      if (level <= 2) {
        out.push(`<h2 class="md-h2">${content}</h2>`);
      } else if (level === 3) {
        out.push(`<h3 class="md-h3">${content}</h3>`);
      } else {
        out.push(`<h4 class="md-h4">${content}</h4>`);
      }
      continue;
    }

    const step_match = trimmed.match(
      /^(?:[-*•]\s*)?(?:\*{1,2})?第\s*([0-9一二三四五六七八九十]+)\s*步(?:\*{1,2})?\s*[：:.、｜|]?\s*(?:\*{1,2})?\s*(.+)$/
    );
    if (step_match) {
      flush_list();
      const stepBody = step_match[2].replace(/^\*{1,2}\s*/, "");
      out.push(
        `<div class="md-step"><i>${esc(cn_to_num(step_match[1]))}</i><div>${parse_inline_markdown(stepBody)}</div></div>`
      );
      continue;
    }

    const ul_match = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ul_match) {
      if (list_type && list_type !== "ul") flush_list();
      list_type = "ul";
      list_items.push(`<li>${parse_inline_markdown(strip_redundant_lead_ico(ul_match[1]))}</li>`);
      continue;
    }

    const ol_match = trimmed.match(/^\d+[.、]\s+(.+)$/);
    if (ol_match) {
      if (list_type && list_type !== "ol") flush_list();
      list_type = "ol";
      list_items.push(`<li>${parse_inline_markdown(strip_redundant_lead_ico(ol_match[1]))}</li>`);
      continue;
    }

    flush_list();
    const unquoted = trimmed.replace(/^[“"「]+|[”"」]+$/g, "").trim();
    const isPlainTplPara =
      unquoted.length >= 22 &&
      /^(?:[\[【][^\]】\n]{1,12}[\]】][^，,\n]{0,6}您好|(?:老师|辅导员|教务处?老师)(?:\/(?:老师|辅导员|导员))?(?:您)?好|尊敬的|申请人[：:]|本人[\[【]姓名[\]】]|我是[\[【]学院[\]】])/.test(unquoted) &&
      /(?:\[[^\]\n]{1,16}\]|【[^】\n]{1,16}】|谢谢(?:您|老师)|麻烦(?:您|老师)|恳请)/.test(unquoted);
    if (isPlainTplPara) {
      quote_lines.push(unquoted);
      flush_quote();
    } else {
      out.push(`<p class="md-p">${parse_inline_markdown(strip_redundant_lead_ico(trimmed))}</p>`);
    }
  }

  if (in_math_block && math_lines.length) {
    out.push(render_math_expr(math_lines.join("\n"), true));
  }
  if (in_code_block && code_lines.length) {
    const codeTxt = code_lines.join("\n");
    out.push(`<div class="md-pre-wrap"><button type="button" class="md-copy-snippet-btn is-pre" data-copy-snippet="${esc(codeTxt)}" title="复制这段内容">${ico("copy", "ico-xs")}<span>复制</span></button><pre class="md-pre"><code>${esc(codeTxt)}</code></pre></div>`);
  }
  flush_quote();
  flush_list();
  flush_table();

  return `<div class="md-content">${out.join("")}</div>`;
}

const todo_action_re = /(?:提交|递交|送交|申请|预约|办理|登录|填写|填报|上传|下载|打印|携带|准备|核对|确认|联系|咨询|领取|缴纳|缴费|签字|签署|盖章|补交|发送|参加|查询|前往|完成|保存|录入|回复|反馈|报备|备案|沟通|递送)/;
const todo_section_actions = ["下一步行动", "行动清单", "行动建议", "待办建议", "你需要做的事", "您需要做的事", "你需要做", "接下来要做", "下一步要做", "建议你现在做", "建议您现在做", "你现在要做的"];
const todo_section_flow = ["办理流程", "分步办理流程", "具体步骤", "办理步骤", "操作步骤", "办理动线", "办理程序"];
const todo_section_end = ["注意事项", "关键红线", "政策解读", "相关规定", "参考依据", "补充说明", "常见问题", "温馨提示", "结论", "总结", "政策依据", "办理结论", "所需材料", "材料清单", "来源", "参考资料", "需要你确认", "需向您确认", "下一步建议", "其他说明"];
const todo_non_student = /^(?:学校|学院|教务处|学生处|学生工作部|学工部|辅导员|任课教师|教学秘书|审核部门|工作人员|系统|平台|二级学院)(?:将|会|负责|统一|组织|进行|审核|办理|发布|通知|根据)/;
const todo_noise = /^(?:以上|如下|具体如下|请注意|可以参考|根据上述|总的来说|综上所述|如需帮助|例如|比如|通常|一般来说|可能|可以考虑)/;

function guess_due_date(text) {
  const s = String(text || "");
  const now = new Date();
  let y = 0, m = 0, d = 0;
  const full = s.match(/(20\d{2})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/);
  const month_day = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  if (full) { y = +full[1]; m = +full[2]; d = +full[3]; }
  else if (month_day) { y = now.getFullYear(); m = +month_day[1]; d = +month_day[2]; }
  else return "";
  if (m < 1 || m > 12 || d < 1 || d > 31) return "";
  const pad = n => String(n).padStart(2, "0");
  let date = `${y}-${pad(m)}-${pad(d)}`;
  if (!full && new Date(`${date}T23:59:59`) < now) date = `${y + 1}-${pad(m)}-${pad(d)}`;
  return date;
}

function pick_steps(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n")
    .map(line => line.replace(/^\s{0,3}#{1,6}\s*/, "").replace(/\*\*/g, "").replace(/^>\s*/, "").trim())
    .filter(Boolean);

  const section_of = line => {
    const bare = line
      .replace(/^[^\u4e00-\u9fa5A-Za-z0-9【\[（(]{1,4}\s*/, "")
      .replace(/^[【\[（(]\s*/, "")
      .replace(/\s*[】\]）)]\s*[：:]?\s*$/, "")
      .replace(/[：:]\s*$/, "")
      .trim();
    if (!bare || bare.length > 16) return "";
    if (todo_section_actions.some(k => bare === k || bare.startsWith(k))) return "actions";
    if (todo_section_flow.some(k => bare === k || bare.startsWith(k))) return "flow";
    if (todo_section_end.some(k => bare === k || bare.startsWith(k))) return "end";
    return "";
  };

  const item_re = /^(?:第\s*[一二三四五六七八九十\d]+\s*步\s*[：:.、]?|(?:[1-9]\d?)\s*[.、)）](?!\d)|[（(]\s*[1-9]\d?\s*[)）]|[①-⑳]|[-*•▪·]|\[\s?[xX]?\s?\])\s*(.+)$/;

  const tidy = raw => String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^(?:第\s*[一二三四五六七八九十\d]+\s*步)\s*[：:.、]?\s*/, "")
    .replace(/^(?:请您?|建议您?|你(?:需要|要|得)?|您(?:需要|要|得)?|务必|记得|下一步)\s*[，,]?\s*/, "")
    .replace(/[。；;，,]+$/g, "")
    .trim();

  const acceptable = t => {
    if (!t || t.length < 4 || t.length > 60) return false;
    if (todo_noise.test(t) || todo_non_student.test(t)) return false;
    if (/^(?:无需|不需要|不必)/.test(t)) return false;
    if (/(?:无需|无须|不需要|不必)(?:再|另行|亲自|单独)?(?:申请|办理|提交|前往|盖章|跑)/.test(t)) return false;
    if (/^(?:具体|详细|相关|以上|如下|其中)/.test(t)) return false;
    if (!todo_action_re.test(t)) return false;
    if (/^《[^》]+》$/.test(t)) return false;
    return true;
  };

  const action_items = [];
  const flow_items = [];
  let active = "";
  for (const line of lines) {
    const kind = section_of(line);
    if (kind === "actions" || kind === "flow") { active = kind; continue; }
    if (kind === "end") { active = ""; continue; }
    if (!active) continue;
    const m = line.match(item_re);
    if (!m) continue;
    const title = tidy(m[1]);
    if (!acceptable(title)) continue;
    (active === "actions" ? action_items : flow_items).push(title);
  }

  let picked = action_items.length ? action_items : flow_items;

  if (!picked.length) {
    picked = [];
    const sentences = String(text ?? "").replace(/\r/g, "")
      .split(/[\n。；;]/)
      .map(s => s.replace(/\*\*/g, "").replace(/^[#>\s\-*•▪·]+/, "").trim())
      .filter(s => s.length >= 6 && s.length <= 80);
    for (const s of sentences) {
      const title = tidy(s.replace(/^(?:\d{1,2}\s*[.、)）]|[①-⑳])\s*/, ""));
      if (!acceptable(title)) continue;
      const has_signal = /(系统|教务|平台|网站|学院|办公室|科室|教务处|学生处|辅导员|线下|线上|窗口|材料|表格|证明|原件|复印件|前|之前|截止|工作日|小时|天内|月\d|\d+月)/.test(title);
      if (!has_signal) continue;
      picked.push(title);
      if (picked.length >= 3) break;
    }
  }

  const seen = new Set();
  return picked
    .filter(item => {
      const key = item.toLowerCase().replace(/[\s，。；;：:、,.!?！？]/g, "");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 3)
    .map(title => ({ title, due_date: guess_due_date(title) }));
}
function pick_sources(sources) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(sources) ? sources : []) {
    if (!item || typeof item.url !== "string" || !item.url.trim()) continue;
    let u;
    try { u = new URL(item.url); } catch { continue; }
    if (u.protocol !== "https:" && u.protocol !== "http:") continue;
    const path = u.pathname.replace(/\/+$/, "").toLowerCase();
    if (["", "/", "/index.htm", "/index.html", "/index.jsp", "/index.php", "/tzgg.htm", "/tzgg.html", "/通知公告"].includes(path)) continue;
    if (item.type === "web" && Number.isFinite(Number(item.relevance)) && Number(item.relevance) < 0.3) continue;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (/^(baidu|m\.baidu|zhidao\.baidu|wenku\.baidu|so|sogou|bing|google|sm)\.(com|cn)$/.test(host)) continue;
    if (/(^|\.)(docin|doc88|book118|renrendoc|zxxk|docer|mbalib)\.(com|cn)$/.test(host)) continue;
    const key = (u.hostname.replace(/^www\./, "") + path).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 5) break;
  }
  return out;
}

const meta_talk_sentence_res = [
  /(链接|网址|URL|来源)[^。！？\n]{0,24}(伪造|编造|虚构|捏造|造假|真伪|真实性|虚假|不实)/i,
  /(伪造|编造|虚构|捏造)[^。！？\n]{0,12}(链接|网址|URL|来源)/i,
  /(以上|以下|下方|下列|下面|这些|本文|本次)[^。！？\n]{0,10}(链接|网址|来源)[^。！？\n]{0,20}(均|都|已|可|真实|有效|官方|来自|核对|验证)/,
  /(链接|网址|来源)[^。！？\n]{0,12}(均|都)(为|是|来自|可|已)[^。！？\n]{0,12}(官网|官方|原文|真实|有效|核对)/,
  /(链接|网址)[^。！？\n]{0,12}(放心|安全|保真|不会失效|均可打开)/,
  /(未|没有|不)(会)?(自行)?(拼接|生成|编造|伪造)[^。！？\n]{0,8}(链接|网址|URL)/i,
  /(检索|搜索|查找|匹配)[^。！？\n]{0,12}(过程|日志|记录)[^。！？\n]{0,10}(不|无|省略|此处|如下)/,
];

const hidden_meta_block_re = /<!--\s*(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)[\s\S]*?(?:(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)?-->|$)/g;

function strip_meta_talk(text) {
  let out = String(text || "");
  if (!out) return out;
  out = out.replace(/\[\/?INLINE\]/gi, "");
  const savedBlocks = [];
  out = out.replace(hidden_meta_block_re, m => {
    savedBlocks.push(m);
    return "";
  });
  out = out.replace(/[（(]\s*(注|说明|备注|提示)\s*[:：][^）)]{0,160}[）)]/g, m =>
    /链接|网址|来源|检索|搜索|伪造|编造|真实|有效|URL/i.test(m) ? "" : m
  );
  out = (out.match(/[^。！？；\n]+[。！？；\n]*/g) || [])
    .filter(seg => !meta_talk_sentence_res.some(re => re.test(seg)))
    .join("");
  const cleaned = out
    .replace(/[ \t]+([，。；：、！？])/g, "$1")
    .replace(/[（(]\s*[)）]/g, "")
    .replace(/^[ \t]*[-*·][ \t]*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
  return savedBlocks.length ? `${cleaned}\n${savedBlocks.join("\n")}`.trim() : cleaned;
}

function clean_links(text, sources) {
  const norm = u => {
    try { return new URL(u).href.replace(/\/$/, ""); } catch { return ""; }
  };
  const allowed = new Set(pick_sources(sources).map(s => norm(s.url)).filter(Boolean));
  let out = strip_meta_talk(text);
  const savedBlocks = [];
  out = out.replace(hidden_meta_block_re, m => {
    savedBlocks.push(m);
    return "";
  });
  out = out.replace(/\[([^\]]{1,240})\]\((https?:\/\/[^\s)]+)(?:\s+[^)]*)?\)/gi,
    (all, label, url) => (allowed.has(norm(url)) ? all : label)
  );
  out = out.replace(/https?:\/\/[^\s<>"'`()[\]{}）】》」』，。；：！？]+/gi, url => {
    const bare = url.replace(/[，。；;！？!?]+$/, "");
    return allowed.has(norm(bare)) ? url : "";
  });
  const cleaned = out.replace(/[ \t]+([，。；：、！？])/g, "$1").replace(/[（(]\s*[)）]/g, "").trim();
  return savedBlocks.length ? `${cleaned}\n${savedBlocks.join("\n")}`.trim() : cleaned;
}

function tidy_title(value) {
  return String(value || "").toLowerCase().replace(/[\s，。；;：:、,.!?！？]/g, "").replace(/^(办理事项|跟进咨询事项|待办)[:：]/, "");
}

const answer_tail_ok = /[。！？…」』”"'）)\]】》!?.~～]$/;
const answer_tail_bad = /[，、,;；:：·（(\[【《〈“"'\-—]$/;
const answer_tail_cut = /[的该和与或及以于并且是在对为把被从此等而但就都也还很更最不没无]$/;

function looks_done(text) {
  const t = String(text || "")
    .replace(hidden_meta_block_re, "")
    .trimEnd();
  if (!t) return false;
  const openers = (t.match(/[（(\[【《〈“‘]/g) || []).length;
  const closers = (t.match(/[）)\]】》〉”’]/g) || []).length;
  if (openers > closers) return false;
  if (answer_tail_bad.test(t)) return false;
  if (answer_tail_cut.test(t)) return false;
  if (answer_tail_ok.test(t)) return true;
  const last_line = t.split("\n").map(s => s.trim()).filter(Boolean).pop() || "";
  if (/^(?:\d{1,2}[.、)）]|[①-⑳]|[-*•▪])/.test(last_line)
    && last_line.replace(/^(?:\d{1,2}[.、)）]|[①-⑳]|[-*•▪])\s*/, "").length >= 10) return true;
  return t.length <= 20;
}

function review_todos(items, source_question = "") {
  ai_todo_source_question = source_question;
  const existing = new Set(tasks.filter(t => t.status === "pending").map(t => tidy_title(t.title)));
  const seen = new Set();
  ai_todo_draft = (items || []).map(item => typeof item === "string" ? { title: item, due_date: "", selected: true } : ({ title: String(item.title || ""), due_date: item.due_date || "", selected: item.selected !== false }))
    .filter(item => item.title.trim())
    .filter(item => { const key = tidy_title(item.title); if (!key || seen.has(key)) return false; seen.add(key); return true; })
    .map(item => ({ ...item, duplicate: existing.has(tidy_title(item.title)) }));

  const list = $("aiTodoList");
  if (!list) return toast("待办审核界面尚未加载，请刷新页面后重试");
  const manual_mode = !ai_todo_draft.length;
  if (manual_mode) {
    ai_todo_draft = [{ title: "", due_date: "", selected: true, duplicate: false, manual: true }];
  }
  list.innerHTML = ai_todo_draft.map((item, index) => `
    <div class="ai-todo-draft ${item.duplicate ? "is-duplicate" : ""}" data-draft-row="${index}">
      <label class="ai-todo-select"><input type="checkbox" data-draft-select="${index}" ${item.selected && !item.duplicate ? "checked" : ""} ${item.duplicate ? "disabled" : ""}><span>${item.duplicate ? "疑似重复" : manual_mode ? "新待办" : `步骤 ${index + 1}`}</span></label>
      <div class="ai-todo-fields">
        <input data-draft-title="${index}" maxlength="200" value="${esc(item.title)}" placeholder="${manual_mode ? "例如：登录教务系统提交缓考申请（考试前完成）" : ""}" aria-label="待办标题 ${index + 1}" ${item.duplicate ? "disabled" : ""}>
        <label>截止日期（选填）<input type="date" data-draft-due="${index}" value="${esc(item.due_date)}" ${item.duplicate ? "disabled" : ""}></label>
      </div>
    </div>`).join("");
  $("aiTodoCount").textContent = manual_mode
    ? "这条回答里没有现成动作，直接写一条要办的事即可"
    : `${ai_todo_draft.filter(x => !x.duplicate).length} 条可添加 · ${ai_todo_draft.filter(x => x.duplicate).length} 条疑似重复`;
  $("aiTodoDialog").showModal();
  if (manual_mode) setTimeout(() => document.querySelector('[data-draft-title="0"]')?.focus(), 60);
}

$("closeAiTodoDialog")?.addEventListener("click", () => $("aiTodoDialog").close());
$("cancelAiTodoDialog")?.addEventListener("click", () => $("aiTodoDialog").close());
$("aiTodoList")?.addEventListener("input", event => {
  const el = event.target;
  if (el.matches("[data-draft-title]")) ai_todo_draft[Number(el.dataset.draftTitle)].title = el.value;
  if (el.matches("[data-draft-due]")) ai_todo_draft[Number(el.dataset.draftDue)].due_date = el.value;
});
$("aiTodoList")?.addEventListener("change", event => {
  const el = event.target;
  if (el.matches("[data-draft-select]")) ai_todo_draft[Number(el.dataset.draftSelect)].selected = el.checked;
});
$("confirmAiTodoImport")?.addEventListener("click", async () => {
  const selected = ai_todo_draft.filter((item, index) => {
    const check = document.querySelector(`[data-draft-select="${index}"]`);
    const title = document.querySelector(`[data-draft-title="${index}"]`);
    const due = document.querySelector(`[data-draft-due="${index}"]`);
    item.title = (title?.value || "").trim();
    item.due_date = due?.value || "";
    item.selected = !!check?.checked;
    return item.selected && !item.duplicate && item.title.length >= 2;
  });
  if (!selected.length) return toast("请至少勾选一条有效待办事项");
  const btn = $("confirmAiTodoImport");
  btn.disabled = true;
  btn.textContent = "正在保存…";
  try {
    const res = await api("/tasks/batch", { method: "POST", body: JSON.stringify({ items: selected.map(({ title, due_date }) => ({ title, due_date })) }) });
    tasks = await api("/tasks");
    render_tasks(); render_home();
    $("aiTodoDialog").close();
    toast(res.message || `已保存 ${selected.length} 条待办`);
  } catch (e) {
    toast(e.message || "保存失败，请稍后重试");
  } finally {
    btn.disabled = false;
    btn.textContent = "确认添加到我的待办";
  }
});

function src_title(item) {
  let t = String(item.title || item.url || "").trim();
  const parts = t.split(/\s+-\s+/);
  if (parts.length > 1) {
    const site_like = p => p.length <= 12 && /(学院|大学|教务处|学生处|中心|部|网|首页)/.test(p);
    const tail = parts[parts.length - 1];
    if (tail.length >= 8 && parts.slice(0, -1).every(site_like)) {
      return tail;
    }
    const head = parts[0];
    const rest = parts.slice(1).filter(p => p && !head.includes(p) && !p.includes(head));
    t = [head, ...rest].join(" · ");
  }
  return t.replace(/^(.{6,}?)-[\u4e00-\u9fa5]{2,12}(学院|大学|教务处|学生处|图书馆|中心)$/, "$1");
}

function add_sources(parent_el, sources, label) {
  const valid_sources = pick_sources(sources);
  if (!valid_sources.length) return;
  const src = document.createElement("div");
  src.className = "ai-sources";
  const title = document.createElement("b");
  const clean_label = String(label || "")
    .replace(/^[\s\p{Extended_Pictographic}\u200d\uFE0F📎🌐🔗]+/gu, "")
    .trim();
  title.innerHTML = `${ico("link", "ico-xs")}${esc(clean_label || "可直接打开的原文链接")}`;
  src.appendChild(title);
  valid_sources.forEach((item, i) => {
    const row = document.createElement("div");
    row.className = "source-item-row";
    const a = document.createElement("a");
    a.href = item.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const full = src_title(item);
    const shown = full.length > 48 ? full.slice(0, 48) + "…" : full;
    a.textContent = `${i + 1}. ${shown}`;
    a.title = `${full}${item.date ? "（" + date(item.date) + " 发布）" : ""}`;
    row.appendChild(a);

    const meta = document.createElement("span");
    meta.className = "source-meta";
    let host = "";
    try { host = new URL(item.url).hostname.replace(/^www\./, ""); } catch { host = ""; }
    if (item.isOfficial) {
      const badge = document.createElement("b");
      badge.className = "src-badge official";
      badge.textContent = "官网";
      meta.appendChild(badge);
    }
    meta.appendChild(document.createTextNode([host, item.date ? date(item.date) : ""].filter(Boolean).join(" · ")));
    if (meta.textContent.trim()) row.appendChild(meta);
    src.appendChild(row);
  });
  parent_el.appendChild(src);
}

function add_confidence(parent_el, confidence, sources) {
  const map = {
    high: { text: "依据充分", cls: "high", tip: "已找到与问题对应的校内文件或官网页面" },
    medium: { text: "依据有限", cls: "medium", tip: "只找到部分相关材料，具体细节以主管部门最新通知为准" },
    low: { text: "未找到原文", cls: "low", tip: "校内文件库与官网均未检索到直接依据，以下为办理路径建议" }
  };
  const info = map[confidence];
  if (!info) return;
  if (info.cls === "high" && (!sources || !sources.length)) return;
  const el = document.createElement("div");
  el.className = "ai-confidence " + info.cls;
  el.title = info.tip;
  el.innerHTML = `<i></i><span>${info.text}</span><small>${info.tip}</small>`;
  parent_el.appendChild(el);
}

function add_follow_ups(parent_el, items) {
  const limit = window.innerWidth <= 760 ? 2 : 3;
  const list = (Array.isArray(items) ? items : [])
    .map(s => String(s || "").trim())
    .filter(Boolean)
    .slice(0, limit);
  if (!list.length) return;
  const box = document.createElement("div");
  box.className = "followup-box";
  const label = document.createElement("small");
  label.textContent = "你可能还想问";
  box.appendChild(label);
  const chips = document.createElement("div");
  chips.className = "followup-chips";
  list.forEach(text => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.innerHTML = `<span class="fu-arr" aria-hidden="true">↗</span><span>${esc(text)}</span>`;
    btn.onclick = () => {
      const q = $("question");
      if (!q) return;
      if (ai_busy) return toast("请等待当前回答完成或先点停止");
      q.value = text;
      auto_resize_question();
      $("askForm").requestSubmit();
    };
    chips.appendChild(btn);
  });
  box.appendChild(chips);
  parent_el.appendChild(box);
}

function has_links(sources) {
  return pick_sources(sources).length > 0;
}

function add_doc_chips(parent_el, titles, citations_map = {}) {
  const list = Array.isArray(titles)
    ? [...new Set(titles.map(t => String(typeof t === "string" ? t : (t?.title || t?.name || "")).trim()).filter(Boolean))].slice(0, 4)
    : [];
  if (!list.length) return;
  const cmap = citations_map && typeof citations_map === "object" ? citations_map : {};
  const box = document.createElement("div");
  box.className = "followup-box knowledge-ref-box";
  const label = document.createElement("small");
  label.innerHTML = `${ico("link", "ico-xs")}本次回答参考的校内文件（${list.length}）· 点击定位条款原文`;
  box.appendChild(label);
  const chips = document.createElement("div");
  chips.className = "followup-chips";
  list.forEach(title => {
    const arts = Array.isArray(cmap[title]) ? cmap[title] : [];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "doc-ref-chip";
    btn.textContent = arts.length ? `${title} · ${arts[0]}` : title;
    btn.title = arts.length ? `查看制度原文并定位 ${arts.join("、")}` : "查看制度原文";
    btn.onclick = () => {
      if (typeof open_doc_reader === "function") open_doc_reader(title, arts);
    };
    chips.appendChild(btn);
  });
  box.appendChild(chips);
  parent_el.appendChild(box);
}

function add_ai_footer_meta(wrap_el, tools_el, opts = {}) {
  const { showConf, confidence, showSrc, sources, sources_label, answer_docs, doc_citations } = opts;
  const validLinks = showSrc ? pick_sources(sources) : [];
  const docTitles = showSrc && !validLinks.length && Array.isArray(answer_docs)
    ? [...new Set(answer_docs.map(t => String(typeof t === "string" ? t : (t?.title || t?.name || "")).trim()).filter(Boolean))].slice(0, 4)
    : [];
  const hasRef = validLinks.length > 0 || docTitles.length > 0;

  const confMap = {
    high: { text: "依据充分", cls: "high", tip: "已找到与问题对应的校内文件或官网页面" },
    medium: { text: "依据有限", cls: "medium", tip: "只找到部分相关材料，具体细节以主管部门最新通知为准" },
    low: { text: "参考建议", cls: "low", tip: "校内文件库与官网暂未查到直达条文，以下为通用办理建议" }
  };
  let confInfo = showConf ? confMap[confidence] : null;
  if (confInfo && confInfo.cls === "high" && !hasRef && (!sources || !sources.length)) confInfo = null;
  if (!confInfo && !hasRef) return;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ai-meta-toggle" + (confInfo ? (" is-" + confInfo.cls) : " is-ref");
  toggle.setAttribute("aria-expanded", "false");

  const refCountText = validLinks.length
    ? `${validLinks.length}条来源`
    : (docTitles.length ? `${docTitles.length}份文件` : "");
  const dotHtml = confInfo ? `<i class="ai-meta-dot" aria-hidden="true"></i>` : `${ico("link", "ico-xs")}`;
  const mainParts = [confInfo ? confInfo.text : "参考依据", refCountText].filter(Boolean);
  const mainLabel = mainParts.join(" · ");

  toggle.innerHTML = `${dotHtml}<span>${esc(mainLabel)}</span><span class="ai-meta-caret" aria-hidden="true">▾</span>`;
  toggle.title = confInfo ? confInfo.tip : "点击展开查看参考原文依据";

  const drawer = document.createElement("div");
  drawer.className = "ai-ref-drawer hide";
  if (confInfo) {
    const tipEl = document.createElement("div");
    tipEl.className = "ai-confidence " + confInfo.cls;
    tipEl.innerHTML = `<i></i><span>${confInfo.text}</span><small>${confInfo.tip}</small>`;
    drawer.appendChild(tipEl);
  }
  if (validLinks.length) {
    add_sources(drawer, sources, sources_label);
  } else if (docTitles.length) {
    add_doc_chips(drawer, docTitles, doc_citations);
  }

  toggle.onclick = () => {
    const open = drawer.classList.toggle("hide");
    const isExpanded = !open;
    toggle.classList.toggle("is-open", isExpanded);
    toggle.setAttribute("aria-expanded", String(isExpanded));
  };

  if (tools_el) {
    tools_el.appendChild(toggle);
  } else {
    wrap_el.appendChild(toggle);
  }
  wrap_el.appendChild(drawer);
}

function add_tools(wrap_el, text_getter, retry_question = "", action_opts = {}) {
  const tools = document.createElement("div");
  tools.className = "bubble-tools";

  const copy_btn = document.createElement("button");
  copy_btn.type = "button";
  copy_btn.className = "bt-copy";
  copy_btn.innerHTML = `${ico("copy", "ico-xs")}<span class="t-full">复制回答</span><span class="t-short">复制</span>`;
  copy_btn.onclick = async () => {
    const raw = typeof text_getter === "function" ? text_getter() : text_getter;
    const text = String(raw || "")
      .replace(/<!--(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)[\s\S]*?(?:(?:AGENT_ACTIONS|SCHEDULE_ACTION|UI_META)-->|$)/g, "")
      .trim();
    const ok = await copy_text_safe(text);
    toast(ok ? "回答已复制到剪贴板" : "复制失败，请长按文字复制");
  };
  tools.appendChild(copy_btn);

  const answer_text = typeof text_getter === "function" ? text_getter() : text_getter;
  setTimeout(() => { if (typeof apply_ai_schedule_action === "function") apply_ai_schedule_action(answer_text, tools, action_opts); }, 0);
  const steps = pick_steps(answer_text);
  const todo_btn = document.createElement("button");
  todo_btn.type = "button";
  todo_btn.className = "todo-action-btn";
  if (steps.length) {
    todo_btn.innerHTML = `${ico("check-square", "ico-xs")}<span class="t-full">加入待办（${steps.length} 条）</span><span class="t-short">待办(${steps.length})</span>`;
    todo_btn.title = "先检查、编辑并选择要保存的事项，不会直接把整段回答拆成任务";
    todo_btn.onclick = () => review_todos(steps, retry_question);
  } else {
    todo_btn.classList.add("is-manual");
    todo_btn.innerHTML = `${ico("plus", "ico-xs")}<span class="t-full">自己加一条待办</span><span class="t-short">记待办</span>`;
    todo_btn.title = "这条回答里没有可直接执行的行动，可以自己写一条";
    todo_btn.onclick = () => review_todos([], retry_question);
  }
  tools.appendChild(todo_btn);

  if (retry_question) {
    const retry_btn = document.createElement("button");
    retry_btn.type = "button";
    retry_btn.className = "bt-retry";
    retry_btn.innerHTML = `${ico("refresh", "ico-xs")}<span class="t-full">重新生成</span><span class="t-short">重试</span>`;
    retry_btn.onclick = () => {
      $("question").value = retry_question;
      auto_resize_question();
      $("askForm").requestSubmit();
    };
    tools.appendChild(retry_btn);
  }

  wrap_el.appendChild(tools);
  return tools;
}

function create_msg_meta(who) {
  const meta = document.createElement("div");
  meta.className = "msg-meta";
  if (who === "user") {
    const user_char = me && me.display_name ? me.display_name.slice(0, 1) : "我";
    meta.innerHTML = `<span class="msg-avatar user">${esc(user_char)}</span><span class="msg-sender">我</span>`;
  } else {
    meta.innerHTML = `<span class="msg-avatar ai">${ico("ai-brand")}</span><span class="msg-sender">校务指南 AI</span>`;
  }
  return meta;
}

function create_message(s, who = "", sources = [], is_restoring = false, reasoning = "") {
  const raw_text = String(s ?? "").trim();
  const clean_text = who === "user" ? raw_text : clean_links(raw_text, sources);
  if (!clean_text) return;

  chat_history.push({
    role: who === "user" ? "学生" : "校务指南 AI",
    content: clean_text,
    sources: sources || [],
    reasoning: reasoning || ""
  });
  if (!is_restoring) save_chat_to_local();

  const role_class = who === "user" ? "msg-user" : "msg-ai";
  const wrap = document.createElement("div");
  wrap.className = "bubble-wrap " + role_class;
  wrap.appendChild(create_msg_meta(who));

  const d = document.createElement("div");
  d.className = "bubble " + role_class;
  if (who === "user") {
    d.textContent = clean_text;
  } else {
    // 深度思考仅在后端静默计算，前端不渲染推理过程折叠框
    d.innerHTML = format_markdown_safe(clean_text);
  }
  wrap.appendChild(d);

  if (who === "user" && clean_text) {
    const userOps = document.createElement("div");
    userOps.className = "user-msg-ops";
    userOps.innerHTML = `<button type="button" class="user-msg-op-btn" data-user-edit title="修改并重新发送">${ico("edit", "ico-xs")}<span>编辑</span></button><button type="button" class="user-msg-op-btn" data-user-copy title="复制我的提问">${ico("copy", "ico-xs")}<span>复制</span></button>`;
    userOps.querySelector("[data-user-edit]").onclick = () => {
      const qBox = $("question");
      if (!qBox) return;
      qBox.value = clean_text;
      qBox.dispatchEvent(new Event("input", { bubbles: true }));
      auto_resize_question();
      qBox.focus();
      toast("已放回输入框，补充修改后可直接重发");
    };
    userOps.querySelector("[data-user-copy]").onclick = async () => {
      const ok = await copy_text_safe(clean_text);
      toast(ok ? "已复制你的提问" : "复制失败");
    };
    wrap.appendChild(userOps);
  }

  let tools_el = null;
  if (who !== "user") {
    tools_el = add_tools(wrap, () => clean_text, "", { allowWrite: true, allowNav: true });
  }

  if (sources && sources.length) {
    add_ai_footer_meta(wrap, tools_el, { showConf: false, showSrc: true, sources });
  }

  $("messages").appendChild(wrap);
  sync_scroll_btn(true);
  return wrap;
}

const doClearCurrentChat = () => {
  if (ai_busy && typeof ai_abort_handler === "function") ai_abort_handler();
  chat_history = [];
  if (active_chat_session_id) {
    chat_sessions_cache = chat_sessions_cache.filter(s => s.id !== active_chat_session_id);
    active_chat_session_id = "";
    persist_chat_sessions_meta();
  }
  try { localStorage.removeItem(chat_cache_key_for()); } catch {}
  $("messages").innerHTML = welcome_html(true);
  render_chat_sessions_pop();
  sync_scroll_btn(false);
  toast("当前对话已清空");
};
$("clearChat")?.addEventListener("click", doClearCurrentChat);
$("chatSessClearBtn")?.addEventListener("click", () => {
  $("chatSessionsPop")?.classList.add("hide");
  doClearCurrentChat();
});
function position_chat_sessions_pop() {
  const pop = $("chatSessionsPop");
  const btn = $("chatHistoryBtn");
  if (!pop) return;
  if (pop.parentElement !== document.body) {
    document.body.appendChild(pop);
  }
  const vw = window.innerWidth || document.documentElement.clientWidth || 390;
  const vh = window.innerHeight || document.documentElement.clientHeight || 844;
  const rect = btn ? btn.getBoundingClientRect() : null;
  if (rect && rect.width > 0 && rect.height > 0) {
    const top = Math.min(Math.max(12, Math.round(rect.bottom + 8)), Math.max(12, vh - 240));
    const popW = Math.min(330, Math.max(220, vw - 24));
    const maxRight = Math.max(12, vw - popW - 12);
    const right = Math.min(maxRight, Math.max(12, Math.round(vw - rect.right)));
    pop.style.top = top + "px";
    pop.style.right = right + "px";
    pop.style.left = "auto";
    pop.style.maxHeight = Math.max(220, Math.min(420, vh - top - 16)) + "px";
  } else {
    pop.style.top = "64px";
    pop.style.right = "12px";
    pop.style.left = "auto";
  }
}

$("newChatBtn")?.addEventListener("click", () => start_new_chat_session(true));
$("chatSessNewBtn")?.addEventListener("click", () => start_new_chat_session(true));
$("chatSessExportBtn")?.addEventListener("click", () => {
  $("chatSessionsPop")?.classList.add("hide");
  $("exportChat")?.click();
});
$("chatHistoryBtn")?.addEventListener("click", e => {
  e.preventDefault();
  e.stopPropagation();
  const pop = $("chatSessionsPop");
  if (!pop) return;
  if (!chat_sessions_cache.length) load_chat_sessions_meta();
  if (chat_history.length) save_chat_to_local();
  render_chat_sessions_pop();
  const willOpen = pop.classList.contains("hide");
  if (willOpen) {
    position_chat_sessions_pop();
    pop.classList.remove("hide");
  } else {
    pop.classList.add("hide");
  }
  $("chatHistoryBtn")?.setAttribute("aria-expanded", String(willOpen));
});
window.addEventListener("resize", () => {
  const pop = $("chatSessionsPop");
  if (pop && !pop.classList.contains("hide")) position_chat_sessions_pop();
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const pop = $("chatSessionsPop");
  if (pop && !pop.classList.contains("hide")) {
    pop.classList.add("hide");
    $("chatHistoryBtn")?.setAttribute("aria-expanded", "false");
  }
});
$("chatSessionsList")?.addEventListener("click", e => {
  const delBtn = e.target.closest("[data-sess-del]");
  if (delBtn) {
    e.stopPropagation();
    const delId = delBtn.dataset.sessDel;
    const wasActive = delId === active_chat_session_id;
    chat_sessions_cache = chat_sessions_cache.filter(s => s.id !== delId);
    if (wasActive) {
      active_chat_session_id = chat_sessions_cache[0]?.id || "";
      if (active_chat_session_id) switch_chat_session(active_chat_session_id);
      else start_new_chat_session(false);
    } else {
      persist_chat_sessions_meta();
      render_chat_sessions_pop();
    }
    toast("已移除该历史对话");
    return;
  }
  const openBtn = e.target.closest("[data-sess-open]");
  if (openBtn) switch_chat_session(openBtn.dataset.sessOpen);
});
document.addEventListener("click", e => {
  const pop = $("chatSessionsPop");
  if (!pop || pop.classList.contains("hide")) return;
  if (!pop.contains(e.target) && e.target !== $("chatHistoryBtn") && !e.target.closest?.("#chatHistoryBtn")) {
    pop.classList.add("hide");
    $("chatHistoryBtn")?.setAttribute("aria-expanded", "false");
  }
});

// 单段话术/模板「复制此段」全局事件委托（兼容实时流式与历史恢复）
$("messages")?.addEventListener("click", async e => {
  const btn = e.target.closest(".md-copy-snippet-btn");
  if (!btn) return;
  const txt = btn.dataset.copySnippet || "";
  if (!txt) return;
  const ok = await copy_text_safe(txt);
  if (ok) {
    const hasPlaceholder = /\[[^\]]{1,16}\]/.test(txt);
    const span = btn.querySelector("span");
    const prev = span?.textContent || "复制此段";
    if (span) span.textContent = "已复制";
    btn.classList.add("is-copied");
    setTimeout(() => {
      if (span) span.textContent = prev;
      btn.classList.remove("is-copied");
    }, 1500);
    toast(hasPlaceholder ? "已复制话术，记得替换 [ ] 里的姓名或学号" : "已复制这段内容");
  } else {
    toast("复制失败，请长按文本复制");
  }
});

$("exportChat")?.addEventListener("click", () => {
  if (!chat_history.length) return toast("当前暂无可导出的对话记录");
  const content = chat_history
    .map(m => {
      let s = `【${m.role}】\n${m.content}\n`;
      const src_list = pick_sources(m.sources);
      if (src_list.length) {
        s +=
          "\n引用来源（可核验）：\n" +
          src_list
            .map(
              (x, i) =>
                `  ${i + 1}. ${x.title || x.url}${x.isOfficial ? "（学校官网）" : ""}${x.date ? "（" + x.date + " 发布）" : ""}\n     ${x.url}`
            )
            .join("\n");
      }
      return s;
    })
    .join("\n----------------------------------------\n");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `校务指南AI咨询记录_${new Date().toISOString().slice(0, 10)}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("咨询记录已导出");
});

let pending_ai_images = [];
let pending_ai_files = [];

function format_att_size(bytes) {
  const n = Number(bytes || 0);
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function get_att_file_meta(name) {
  const ext = String(name || "").split(".").pop().toLowerCase();
  if (ext === "pdf") return { badge: "PDF", cls: "is-pdf" };
  if (ext === "doc" || ext === "docx") return { badge: "DOC", cls: "is-docx" };
  if (ext === "xls" || ext === "xlsx" || ext === "csv") return { badge: "XLS", cls: "is-xlsx" };
  if (/^(py|js|ts|c|cpp|h|java|go|rs|html|css|json|sql|sh)$/.test(ext)) return { badge: ext.toUpperCase().slice(0, 4), cls: "is-code" };
  return { badge: (ext && ext.length <= 4 ? ext.toUpperCase() : "TXT"), cls: "is-txt" };
}

function open_img_lightbox(src) {
  const box = $("imgLightbox");
  const img = $("imgLightboxImg");
  if (!box || !img || !src) return;
  img.src = src;
  box.classList.remove("hide");
}
function close_img_lightbox() {
  const box = $("imgLightbox");
  if (!box) return;
  box.classList.add("hide");
}
(function bind_img_lightbox() {
  $("imgLightboxClose")?.addEventListener("click", close_img_lightbox);
  $("imgLightbox")?.addEventListener("click", e => {
    if (e.target === $("imgLightbox")) close_img_lightbox();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !$("imgLightbox")?.classList.contains("hide")) close_img_lightbox();
  });
  $("messages")?.addEventListener("click", e => {
    const img = e.target.closest?.(".msg-att-imgs img");
    if (img && img.src) open_img_lightbox(img.src);
  });
})();

function render_ask_attachments() {
  const box = $("askAttachPreview");
  const wrap = document.querySelector("#askForm .ask-input-wrap");
  if (!box) return;
  const hasAny = pending_ai_images.length > 0 || pending_ai_files.length > 0;
  wrap?.classList.toggle("has-attachments", hasAny);
  if (!hasAny) {
    box.classList.add("hide");
    box.innerHTML = "";
    sync_ask_idle();
    return;
  }
  box.classList.remove("hide");
  const imgsHtml = pending_ai_images.map((src, i) =>
    `<div class="ask-thumb-item"><button type="button" class="ask-thumb-btn" data-zoom-img="${i}" title="点击放大查看图片"><img src="${src}" alt="预览图"></button><button type="button" class="ask-att-del" data-del-img="${i}" aria-label="移除图片" title="移除图片">×</button></div>`
  ).join("");
  const filesHtml = pending_ai_files.map((f, i) => {
    const meta = get_att_file_meta(f.name);
    const sub = f.loading
      ? "正在解析内容…"
      : [format_att_size(f.size), f.text ? `${Math.max(1, Math.round(f.text.length / 100) / 10)}k 字` : "已就绪"].filter(Boolean).join(" · ");
    return `<div class="ask-file-chip${f.loading ? " is-loading" : ""}"><span class="ask-file-badge ${meta.cls}">${f.loading ? '<i class="ask-att-spin"></i>' : esc(meta.badge)}</span><div class="ask-file-meta"><span class="ask-file-name" title="${esc(f.name)}">${esc(f.name)}</span><small class="ask-file-sub">${esc(sub)}</small></div><button type="button" class="ask-att-del" data-del-file="${i}" aria-label="移除文件" title="移除文件">×</button></div>`;
  }).join("");
  box.innerHTML = imgsHtml + filesHtml;
  box.querySelectorAll("[data-zoom-img]").forEach(btn => {
    btn.onclick = () => {
      const src = pending_ai_images[Number(btn.dataset.zoomImg)];
      if (src) open_img_lightbox(src);
    };
  });
  box.querySelectorAll("[data-del-img]").forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      pending_ai_images.splice(Number(btn.dataset.delImg), 1);
      render_ask_attachments();
    };
  });
  box.querySelectorAll("[data-del-file]").forEach(btn => {
    btn.onclick = e => {
      e.stopPropagation();
      pending_ai_files.splice(Number(btn.dataset.delFile), 1);
      render_ask_attachments();
    };
  });
  sync_ask_idle();
  if (typeof sync_scroll_btn === "function") requestAnimationFrame(() => sync_scroll_btn(false));
}

function compress_image_file(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片格式不支持"));
      img.onload = () => {
        const maxSide = 2048;
        let w = img.width, h = img.height;
        if (w > maxSide || h > maxSide) {
          if (w >= h) { h = Math.round(h * maxSide / w); w = maxSide; }
          else { w = Math.round(w * maxSide / h); h = maxSide; }
        }
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const ctx = cv.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL("image/jpeg", 0.92));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function handle_image_select(fileList) {
  const arr = [...(fileList || [])].filter(f => f && f.type.startsWith("image/"));
  if (!arr.length) return;
  for (const f of arr) {
    if (pending_ai_images.length >= 3) {
      toast("最多一次上传 3 张图片");
      break;
    }
    try {
      const dataUrl = await compress_image_file(f);
      pending_ai_images.push(dataUrl);
    } catch {
      toast("图片处理失败，请换一张试试");
    }
  }
  render_ask_attachments();
}

async function handle_text_file_select(fileList) {
  const arr = [...(fileList || [])];
  for (const f of arr) {
    if (pending_ai_files.length >= 2) {
      toast("最多一次附带 2 个文档");
      break;
    }
    const fname = (f.name || "").toLowerCase();
    const ftype = (f.type || "").toLowerCase();
    if (ftype.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(fname)) {
      await handle_image_select([f]);
      continue;
    }
    const placeholder = { name: f.name, size: f.size || 0, text: "", loading: true };
    pending_ai_files.push(placeholder);
    render_ask_attachments();
    const removePlaceholder = () => {
      const idx = pending_ai_files.indexOf(placeholder);
      if (idx >= 0) pending_ai_files.splice(idx, 1);
    };
    try {
      if (ftype === "application/pdf" || fname.endsWith(".pdf")) {
        const res = await window.extract_pdf_for_schedule(f);
        if (res.text) {
          placeholder.text = res.text.slice(0, 24000);
          placeholder.loading = false;
        } else if (res.image) {
          removePlaceholder();
          if (pending_ai_images.length < 3) pending_ai_images.push(res.image);
        } else {
          removePlaceholder();
          toast("PDF 未提取到文字或页面图像");
        }
        render_ask_attachments();
        continue;
      }
      if (fname.endsWith(".xlsx") || fname.endsWith(".xls")) {
        const res = await window.extract_xlsx_for_schedule(f);
        if (res.text) {
          placeholder.text = res.text.slice(0, 24000);
          placeholder.loading = false;
        } else {
          removePlaceholder();
        }
        render_ask_attachments();
        continue;
      }
      if (fname.endsWith(".docx")) {
        const res = await window.extract_docx_for_ai(f);
        if (res.text) {
          placeholder.text = res.text.slice(0, 24000);
          placeholder.loading = false;
        } else {
          removePlaceholder();
        }
        render_ask_attachments();
        continue;
      }
      const txt = await f.text();
      if (!txt || /[\x00-\x08\x0E-\x1F]/.test(txt.slice(0, 200))) {
        removePlaceholder();
        toast("暂不支持该二进制格式，请转为 PDF、Word、Excel 或截图");
        render_ask_attachments();
        continue;
      }
      placeholder.text = txt.slice(0, 24000);
      placeholder.loading = false;
    } catch (err) {
      removePlaceholder();
      toast(err?.message || `读取 ${f.name} 失败`);
    }
    render_ask_attachments();
  }
  render_ask_attachments();
}

(function bind_ask_attach_and_voice() {
  const btn = $("askAttachBtn");
  const pop = $("askAttachPop");
  const closePop = () => {
    pop?.classList.remove("open");
    btn?.classList.remove("open");
  };
  window.__closeAskAttachPop = closePop;
  btn?.addEventListener("click", e => {
    e.stopPropagation();
    const slashMenu = $("aiSlashMenu");
    if (slashMenu && !slashMenu.classList.contains("hide")) {
      window.__closeAiSlashMenu?.();
    }
    const open = !pop?.classList.contains("open");
    pop?.classList.toggle("open", open);
    btn?.classList.toggle("open", open);
  });
  document.addEventListener("pointerdown", e => {
    if (!pop?.classList.contains("open")) return;
    if (!pop.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) closePop();
  }, { passive: true });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && pop?.classList.contains("open")) closePop();
  });
  $("messages")?.addEventListener("scroll", () => {
    if (pop?.classList.contains("open")) closePop();
  }, { passive: true });
  pop?.addEventListener("click", e => e.stopPropagation());

  if (typeof ResizeObserver === "function") {
    const askWrap = document.querySelector("#askForm .ask-input-wrap");
    if (askWrap) {
      new ResizeObserver(() => {
        if (typeof sync_scroll_btn === "function") sync_scroll_btn(false);
      }).observe(askWrap);
    }
  }

  $("askCamBtn")?.addEventListener("click", () => { closePop(); $("askCamInput")?.click(); });
  $("askImgBtn")?.addEventListener("click", () => { closePop(); $("askImgInput")?.click(); });
  $("askFileBtn")?.addEventListener("click", () => { closePop(); $("askFileInput")?.click(); });
  $("askSolveBtn")?.addEventListener("click", () => {
    closePop();
    const qEl = $("question");
    if (qEl) {
      const cur = qEl.value.trim();
      if (!/^\/解题\b/.test(cur)) {
        qEl.value = cur ? `/解题 ${cur}` : "/解题 ";
        qEl.dispatchEvent(new Event("input", { bubbles: true }));
        auto_resize_question();
      }
      qEl.focus();
    }
    toast("已进入解题引导：可直接输入题目，或点左下角 + 拍照/传题图");
  });

  $("askCamInput")?.addEventListener("change", e => { handle_image_select(e.target.files); e.target.value = ""; });
  $("askImgInput")?.addEventListener("change", e => { handle_image_select(e.target.files); e.target.value = ""; });
  $("askFileInput")?.addEventListener("change", e => { handle_text_file_select(e.target.files); e.target.value = ""; });

})();

function sync_ask_idle() {
  const el = $("question");
  const b = $("askSubmitBtn");
  if (!el || !b) return;
  const hasContent = Boolean(el.value.trim()) || pending_ai_images.length > 0 || pending_ai_files.length > 0;
  if (ai_busy) {
    b.classList.remove("is-idle");
    return;
  }
  b.classList.toggle("is-idle", !hasContent);
  b.setAttribute("aria-label", "发送");
  b.title = "发送";
  b.innerHTML = ico("arrow-up");
}

function auto_resize_question() {
  const el = $("question");
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 120) + "px";
  sync_ask_idle();
  if (typeof sync_scroll_btn === "function") requestAnimationFrame(() => sync_scroll_btn(false));
}

$("question")?.addEventListener("input", auto_resize_question);
sync_ask_idle();

function set_placeholder() {
  const el = $("question");
  if (!el) return;
  el.placeholder = "输入办事问题";
}
set_placeholder();
let ph_timer;
window.addEventListener("resize", () => {
  clearTimeout(ph_timer);
  ph_timer = setTimeout(set_placeholder, 150);
});

$("question")?.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey && window.innerWidth > 720) {
    e.preventDefault();
    $("askForm").requestSubmit();
  }
});

/* ---- 提问主流程 ---- */
function set_ask_busy(busy) {
  ai_busy = busy;
  const b = $("askSubmitBtn");
  if (!b) return;
  b.classList.toggle("is-stop", busy);
  b.setAttribute("aria-label", busy ? "停止生成" : "发送");
  b.title = busy ? "停止生成" : "发送";
  b.innerHTML = busy ? ico("stop") : ico("arrow-up");
  sync_ask_idle();
  if (typeof sync_scroll_btn === "function") requestAnimationFrame(() => sync_scroll_btn(false));
}

$("askSubmitBtn")?.addEventListener("click", e => {
  if (ai_busy) {
    e.preventDefault();
    if (typeof ai_abort_handler === "function") ai_abort_handler();
  }
});

$("askForm").onsubmit = async e => {
  e.preventDefault();
  if (ai_busy) return;
  const askEpoch = sessionEpoch;
  if (pending_ai_files.some(f => f.loading)) {
    toast("文档正在解析中，请稍候 1~2 秒再发送");
    return;
  }
  let q = $("question").value.trim();
  const imgs = pending_ai_images.slice();
  const files = pending_ai_files.filter(f => f && f.text).slice();
  if (!q && !imgs.length && !files.length) return;
  if (!q && imgs.length) q = "请帮我精准识别这张图片内容：若是学科题目请还原题干并分步详细解答，若是校务通知或课表请梳理重点。";
  if (!q && files.length) q = "请帮我梳理并解读所附文档的核心内容（若包含习题请逐题详细解答）。";
  $("question").value = "";
  try { localStorage.removeItem(chat_draft_key_for()); } catch {}
  pending_ai_images = [];
  pending_ai_files = [];
  render_ask_attachments();
  auto_resize_question();

  if (window.innerWidth < 761) {
    $("aiOptionsBar")?.classList.remove("open");
    $("toggleAiConfig")?.setAttribute("aria-expanded","false");
    $("toggleAiConfig")?.classList.remove("added");
  }

  const userMsgEl = create_message(q, "user");
  if (imgs.length && userMsgEl) {
    const bubble = userMsgEl.querySelector(".bubble");
    if (bubble) {
      const wrap = document.createElement("div");
      wrap.className = "msg-att-imgs";
      wrap.innerHTML = imgs.filter(src => typeof src === "string" && /^data:image\//i.test(src)).map(src => `<img src="${esc(src)}" alt="上传图片">`).join("");
      bubble.prepend(wrap);
    }
  }
  const filePrefix = files.length
    ? files.map(f => `【附带文档：${f.name}】\n${f.text}`).join("\n\n") + "\n\n"
    : "";
  const fullQuestion = filePrefix + q;

  const controller = new AbortController();
  let aborted = false;
  ai_user_scrolled_up = false;
  set_ask_busy(true);
  ai_abort_handler = () => {
    aborted = true;
    try { controller.abort(); } catch {}
  };

  const wrap = document.createElement("div");
  wrap.className = "bubble-wrap msg-ai is-generating";
  wrap.appendChild(create_msg_meta("ai"));

  const bubble = document.createElement("div");
  bubble.className = "bubble msg-ai";
  const want_thinking = $("aiThinking")?.checked !== false;
  const thinking_status_html = `<div class="ai-thinking-status"><span>${ico("ai-brand", "ico-xs")}${want_thinking ? "正在开启深度思考并检索校规库" : "正在检索校规库并生成回答"}</span><span class="pulse-dots"><i></i><i></i><i></i></span></div>`;
  bubble.innerHTML = thinking_status_html;
  wrap.appendChild(bubble);
  $("messages").appendChild(wrap);
  scroll_to_message_anchor(userMsgEl);

  let full_answer = "";
  let full_reasoning = "";
  let sources = [];
  let sources_label = "";
  let confidence = "";
  let ui_policy = null;
  let agent_trace = null;
  let grounding_info = null;
  let allow_write_actions = false;
  let allow_nav_actions = false;
  let follow_ups = [];
  let answer_docs = [];
  let doc_citations = {};
  let suggested_actions = [];
  let streamed_content = false;
  let delta_chunks = 0;
  let is_cached_hit = false;
  let retried = false;
  let finish_reason = "";
  let truncated_flag = false;
  let continued_times = 0;
  let cut_by_timeout = false;
  let soft_error = "";
  let meta_model = "";

  const paint_bubble = (is_streaming, custom_text) => {
    let html = "";
    const text_to_show = custom_text !== undefined ? custom_text : full_answer;
    // 深度思考仅在后端静默推理，前端不渲染 ai-reasoning 折叠框
    const display_text = strip_meta_talk(text_to_show).trim();
    if (display_text) {
      html += format_markdown_safe(display_text);
    } else if (is_streaming) {
      if (bubble.querySelector(".ai-thinking-status")) return;
      html += thinking_status_html;
    } else if (text_to_show.trim()) {
      html += format_markdown_safe(text_to_show.trim());
    }
    if (!html) {
      html = `<span class="muted">正在整理回答内容…</span>`;
    }
    bubble.innerHTML = html;
  };

  let paint_tick = 0;
  const render_streaming_bubble = (is_streaming = true) => {
    if (!is_streaming) {
      if (paint_tick) {
        cancelAnimationFrame(paint_tick);
        paint_tick = 0;
      }
      paint_bubble(false);
      return;
    }
    if (paint_tick) return;
    paint_tick = requestAnimationFrame(() => {
      paint_tick = 0;
      paint_bubble(true);
      sync_scroll_btn(true);
    });
  };

  const friendly_error = err => {
    const msg = String((err && err.message) || err || "未知错误");
    if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg)) {
      return "网络连接中断（请求未能到达服务器，或数据传输被中断）。请检查网络后重试；若反复出现，可尝试切换网络或暂时关闭“联网搜索”再试。";
    }
    return msg;
  };

  const run_ask = async (continue_from = "") => {
    const selSchool = typeof get_selected_school === "function" ? get_selected_school() : { n: "西安文理学院", d: "xawl.edu.cn" };
    const reqModel = $("aiModel")?.value || "deepseek-flash";
    const reqThink = $("aiThinking")?.checked !== false;
    const reqMode = reqModel === "deepseek-v4-pro" ? "deep" : (!reqThink ? "fast" : "auto");
    const payload = {
      question: fullQuestion,
      ...(imgs.length ? { images: imgs } : {}),
      model: reqModel,
      mode: reqMode,
      thinking: reqThink,
      reasoning_effort: $("aiEffort")?.value || "high",
      school_name: selSchool.n,
      school_domain: selSchool.d || "",
      ...(active_chat_session_id ? { session_id: active_chat_session_id } : {}),
      ...(continue_from ? { continue_from: continue_from.slice(-4000) } : {}),
      history: chat_history.slice(-13, -1).map(m => ({
        role: m.role === "学生" ? "user" : "assistant",
        content: String(m.content).slice(0, 2000)
      }))
    };

    const res = await fetch(api_base + "/ai/ask", {
      method: "POST",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {})
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      if (res.status === 401 && askEpoch === sessionEpoch) handle_session_expired();
      const err_json = await res.json().catch(() => ({}));
      throw new Error(err_json.detail || "请求失败（HTTP " + res.status + "）");
    }

    const content_type = (res.headers.get("content-type") || "").toLowerCase();

    if (content_type.includes("application/json")) {
      const d = await res.json();
      const text = String(d.answer || d.choices?.[0]?.message?.content || "").trim();
      const think = String(d.reasoning || d.choices?.[0]?.message?.reasoning_content || "").trim();
      full_answer = continue_from ? full_answer + text : text;
      full_reasoning = continue_from ? full_reasoning + think : think;
      sources = d.sources || sources;
      sources_label = d.sources_label || sources_label;
      if (full_answer) {
        render_streaming_bubble(false);
      }
    } else if (!res.body) {
      const text = await res.text();
      full_answer = continue_from ? full_answer + text : text;
      if (full_answer) render_streaming_bubble(false);
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let raw_fallback = "";
      const isProInitial = ($("aiModel")?.value || "") === "deepseek-v4-pro";
      const streamDeadline = Date.now() + 300000;
      let idle_ms = Number(window.XZ_AI_IDLE_MS) || (isProInitial ? 95000 : 45000);

      const process_line = line => {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) return;
        const data_str = trimmed.replace(/^data:\s*/, "").trim();
        if (data_str === "[DONE]") return;

        let parsed;
        try {
          parsed = JSON.parse(data_str);
        } catch {
          return;
        }

        if (parsed.error) {
          soft_error = String(parsed.error);
          return;
        }

        if (parsed.type === "status") {
          const label = bubble.querySelector(".ai-thinking-status span");
          if (label && parsed.label) label.textContent = String(parsed.label);
          return;
        }
        if (parsed.type === "meta") {
          if (parsed.model) meta_model = String(parsed.model);
          sources = parsed.sources || [];
          sources_label = parsed.sources_label || "";
          confidence = parsed.confidence || "";
          if (parsed.ui_policy && typeof parsed.ui_policy === "object") ui_policy = parsed.ui_policy;
          if (typeof parsed.allow_write_actions === "boolean") allow_write_actions = parsed.allow_write_actions;
          if (typeof parsed.allow_nav_actions === "boolean") allow_nav_actions = parsed.allow_nav_actions;
          if (parsed.cached === true) is_cached_hit = true;
          if (Array.isArray(parsed.followups)) follow_ups = parsed.followups;
          if (Array.isArray(parsed.knowledge_docs)) answer_docs = parsed.knowledge_docs;
          if (parsed.doc_citations && typeof parsed.doc_citations === "object") doc_citations = parsed.doc_citations;
          if (Array.isArray(parsed.suggested_actions)) suggested_actions = parsed.suggested_actions;
          return;
        }

        if (parsed.type === "ui_meta") {
          if (parsed.ui_policy && typeof parsed.ui_policy === "object") {
            ui_policy = { ...(ui_policy || {}), ...parsed.ui_policy };
          }
          if (typeof parsed.allow_write_actions === "boolean") allow_write_actions = parsed.allow_write_actions;
          if (Array.isArray(parsed.followups)) follow_ups = parsed.followups;
          return;
        }

        if (parsed.type === "truncated") {
          truncated_flag = true;
          return;
        }

        if (parsed.choices?.[0]?.finish_reason) {
          finish_reason = String(parsed.choices[0].finish_reason);
        }

        const delta_reason =
          parsed.choices?.[0]?.delta?.reasoning_content ??
          parsed.choices?.[0]?.delta?.reasoning ??
          parsed.choices?.[0]?.delta?.thinking ??
          parsed.choices?.[0]?.delta?.thinking_content ??
          parsed.reasoning ??
          "";
        let delta_content =
          parsed.choices?.[0]?.delta?.content ??
          parsed.choices?.[0]?.message?.content ??
          parsed.answer ??
          "";

        if (delta_reason) {
          full_reasoning += delta_reason;
          render_streaming_bubble(true);
        }

        if (delta_content) {
          if (continue_from && /智能生成服务暂时繁忙/.test(delta_content)) {
            return;
          }
          delta_chunks++;
          full_answer += delta_content;
          if (/<think>/i.test(full_answer)) {
            const closedRe = /<think>([\s\S]*?)<\/think>/gi;
            let matchedClosed = false;
            full_answer = full_answer.replace(closedRe, (_, inner) => {
              if (inner && inner.trim()) {
                full_reasoning += (full_reasoning ? "\n" : "") + inner.trim();
              }
              matchedClosed = true;
              return "";
            });
            const openIdx = full_answer.search(/<think>/i);
            if (openIdx !== -1) {
              const liveThink = full_answer.slice(openIdx + 7);
              const baseAns = full_answer.slice(0, openIdx);
              const liveReasonDisplay = full_reasoning + (liveThink.trim() ? (full_reasoning ? "\n" : "") + liveThink : "");
              if (liveReasonDisplay.trim()) {
                const prevR = full_reasoning;
                full_reasoning = liveReasonDisplay;
                paint_bubble(true, baseAns);
                full_reasoning = prevR;
                return;
              }
            } else if (matchedClosed) {
              render_streaming_bubble(true);
            }
          }
          if (full_answer.trim()) {
            streamed_content = true;
            if (!is_cached_hit) {
              render_streaming_bubble(true);
            }
          }
        }
      };

      const aborted_promise = new Promise((_, reject) => {
        const on_abort = () => {
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        };
        if (controller.signal.aborted) on_abort();
        else controller.signal.addEventListener("abort", on_abort, { once: true });
      });
      aborted_promise.catch(() => {});

      while (true) {
        if (aborted) {
          try { await reader.cancel(); } catch {}
          break;
        }
        let idle_timer = null;
        const idle_promise = new Promise((_, reject) => {
          idle_timer = setTimeout(() => {
            const e = new Error("idle-timeout");
            e.name = "IdleTimeout";
            reject(e);
          }, Math.min(idle_ms, Math.max(0, streamDeadline - Date.now())));
        });
        let chunk;
        try {
          chunk = await Promise.race([reader.read(), aborted_promise, idle_promise]);
        } catch (read_err) {
          try { await reader.cancel(); } catch {}
          if (read_err && read_err.name === "IdleTimeout") {
            cut_by_timeout = true;
            break;
          }
          throw read_err;
        } finally {
          clearTimeout(idle_timer);
        }
        const { done, value } = chunk;
        if (done) break;
        const isProStream = meta_model === "deepseek-v4-pro" || ($("aiModel")?.value || "") === "deepseek-v4-pro";
        idle_ms = Number(window.XZ_AI_IDLE_MS) || (isProStream ? 105000 : 60000);
        const chunk_text = decoder.decode(value, { stream: true });
        raw_fallback += chunk_text;
        buffer += chunk_text;
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          process_line(line);
        }
      }
      if (aborted) {
        const stop_err = new Error("aborted");
        stop_err.name = "AbortError";
        throw stop_err;
      }
      const tailChunk = decoder.decode();
      if (tailChunk) { buffer += tailChunk; raw_fallback += tailChunk; }
      if (buffer.trim()) {
        process_line(buffer);
      }

      if (!full_answer.trim() && raw_fallback.trim().startsWith("{")) {
        try {
          const d = JSON.parse(raw_fallback.trim());
          const fbReason = d.reasoning || d.choices?.[0]?.message?.reasoning_content || d.choices?.[0]?.message?.reasoning || "";
          if (fbReason && !full_reasoning.trim()) full_reasoning = String(fbReason).trim();
          full_answer = String(d.answer || d.choices?.[0]?.message?.content || "").trim();
          sources = d.sources || sources;
          if (full_answer) render_streaming_bubble(false);
        } catch {}
      }
    }

    if (soft_error && !full_answer.trim()) throw new Error(soft_error);
    full_answer = clean_links(full_answer.trim(), sources);
  };

  const finalize = () => {
    if (!full_answer) {
      full_answer = "模型未返回有效内容，请尝试取消勾选“深度思考”或重新发送问题。";
      bubble.innerHTML = `<span class="muted">${esc(full_answer)}</span>`;
      const box = document.createElement("div");
      box.className = "bubble-tools";
      const again = document.createElement("button");
      again.type = "button";
      again.innerHTML = `${ico("refresh", "ico-xs")}重新生成`;
      again.onclick = () => {
        wrap.remove();
        $("question").value = q;
        $("askForm").requestSubmit();
      };
      box.appendChild(again);
      wrap.appendChild(box);
      return;
    }
    const uiMetaMatch = full_answer.match(/<!--\s*UI_META\s*([\s\S]*?)\s*(?:UI_META)?-->/);
    if (uiMetaMatch) {
      try {
        const parsedUi = JSON.parse(uiMetaMatch[1].trim());
        if (parsedUi && typeof parsedUi === "object") {
          ui_policy = {
            ...(ui_policy || {}),
            ...(typeof parsedUi.show_confidence === "boolean" ? { show_confidence: parsedUi.show_confidence } : {}),
            ...(typeof parsedUi.show_sources === "boolean" ? { show_sources: parsedUi.show_sources } : {}),
            ...(Array.isArray(parsedUi.followups) ? { show_followups: parsedUi.followups.length > 0 } : {})
          };
          if (Array.isArray(parsedUi.followups)) {
            follow_ups = parsedUi.followups.map(s => String(s || "").trim()).filter(Boolean).slice(0, 3);
          }
        }
      } catch {}
    }
    const clean_saved_answer = full_answer
      .replace(/<!--\s*UI_META[\s\S]*?(?:(?:UI_META)?-->|$)/g, "")
      .trim();
    const showConf = ui_policy ? ui_policy.show_confidence === true : Boolean(confidence);
    const showSrc = ui_policy ? ui_policy.show_sources === true : (has_links(sources) || (answer_docs && answer_docs.length > 0));
    const showFu = ui_policy ? (ui_policy.show_followups !== false && follow_ups.length > 0) : follow_ups.length > 0;

    render_streaming_bubble(false);
    chat_history.push({
      role: "校务指南 AI",
      content: clean_saved_answer,
      sources: showSrc ? (sources || []) : [],
      reasoning: full_reasoning.trim()
    });
    save_chat_to_local();
    const tools_el = add_tools(wrap, () => clean_saved_answer, q, { allowWrite: allow_write_actions, allowNav: allow_nav_actions, question: q, model: meta_model });
    add_ai_footer_meta(wrap, tools_el, {
      showConf,
      confidence,
      showSrc,
      sources,
      sources_label,
      answer_docs,
      doc_citations
    });
    window.render_ai_agent_actions?.(wrap, suggested_actions, q, clean_saved_answer);
    if (showFu) add_follow_ups(wrap, follow_ups);
    if (soft_error) {
      const note = document.createElement("div");
      note.className = "stopped-note";
      note.innerHTML = `${ico("alert", "ico-xs")}生成过程被中断，以上为已收到的内容`;
      bubble.appendChild(note);
    } else if ($("aiStatus") && $("aiStatus").textContent !== "在线") {
      $("aiStatus").textContent = "在线";
      $("aiStatus").classList.add("ready");
    }
    if (!ai_user_scrolled_up) {
      scroll_messages_to_bottom(true);
    } else {
      sync_scroll_btn(true);
    }
  };

  const ask_with_continuation = async () => {
    let continuing_note = null;
    await run_ask("");
    for (let i = 0; i < 2; i++) {
      if (aborted) break;
      const need_continue =
        !cut_by_timeout && (
          finish_reason === "length" ||
          truncated_flag
        );
      if (!need_continue) break;
      if (!full_answer.trim()) break;
      const length_before = full_answer.length;
      finish_reason = "";
      truncated_flag = false;
      continued_times++;
      if (!continuing_note) {
        continuing_note = document.createElement("div");
        continuing_note.className = "ai-continuing-note";
        continuing_note.textContent = "内容较长，正在接着写完…";
        bubble.appendChild(continuing_note);
      }
      await run_ask(full_answer);
      if (full_answer.length <= length_before + 5) break;
    }
    continuing_note?.remove();
    if (!aborted && full_answer.length > 40 && (is_cached_hit || delta_chunks <= 2)) {
      const total_len = full_answer.length;
      const step = Math.max(14, Math.min(36, Math.ceil(total_len / 28)));
      let pos = 0;
      await new Promise(resolve => {
        const tick = () => {
          if (aborted) return resolve();
          pos = Math.min(total_len, pos + step);
          paint_bubble(pos < total_len, full_answer.slice(0, pos));
          sync_scroll_btn(true);
          if (pos >= total_len) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }
  };

  const handle_stopped = () => {
    if (paint_tick) {
      cancelAnimationFrame(paint_tick);
      paint_tick = 0;
    }
    const partial = clean_links(full_answer.trim(), sources);
    if (!partial) {
      bubble.innerHTML = `<span class="muted">已停止生成</span>`;
      return;
    }
    full_answer = partial;
    render_streaming_bubble(false);
    const stop_note = document.createElement("div");
    stop_note.className = "stopped-note";
    stop_note.innerHTML = `${ico("stop", "ico-xs")}已停止生成，以上为已输出的部分内容`;
    bubble.appendChild(stop_note);
    chat_history.push({
      role: "校务指南 AI",
      content: full_answer + "\n\n（此回答由用户中途停止生成）",
      sources: sources || [],
      reasoning: full_reasoning.trim()
    });
    save_chat_to_local();
    const showConf = ui_policy ? ui_policy.show_confidence === true : false;
    const showSrc = ui_policy ? ui_policy.show_sources === true : false;
    const showFu = ui_policy ? (ui_policy.show_followups === true && follow_ups.length > 0) : false;
    const tools_el = add_tools(wrap, () => full_answer, q);
    add_ai_footer_meta(wrap, tools_el, {
      showConf,
      confidence,
      showSrc,
      sources,
      sources_label,
      answer_docs,
      doc_citations
    });
    if (showFu) add_follow_ups(wrap, follow_ups);
    toast("已停止生成，保留已输出内容");
  };

  try {
    await ask_with_continuation();
    if (askEpoch !== sessionEpoch) return;
    if (aborted) {
      handle_stopped();
    } else if (cut_by_timeout && !full_answer.trim()) {
      bubble.innerHTML = `<span style="color:#d92d20">${ico("alert", "ico-xs")}服务器长时间没有返回内容，请稍后重试。</span>`;
    } else {
      finalize();
      if (cut_by_timeout && full_answer.trim()) {
        const cut_note = document.createElement("div");
        cut_note.className = "stopped-note";
        cut_note.innerHTML = `${ico("clock", "ico-xs")}网络响应超时，以上为已收到的内容`;
        bubble.appendChild(cut_note);
        toast("网络较慢，已保留已生成的内容");
      }
    }
  } catch (err) {
    if (askEpoch !== sessionEpoch) return;
    const is_abort = err && (err.name === "AbortError" || /aborted|abort/i.test(String(err.message || "")));
    const is_network_err =
      err instanceof TypeError ||
      /failed to fetch|networkerror|load failed/i.test(String(err.message || ""));
    if (is_abort || aborted) {
      handle_stopped();
    } else if (is_network_err && !streamed_content && !retried) {
      retried = true;
      full_reasoning = "";
      full_answer = "";
      sources = [];
      finish_reason = "";
      truncated_flag = false;
      bubble.innerHTML = `<div class="ai-thinking-status"><span>${ico("refresh", "ico-xs")}网络波动，正在自动重试</span><span class="pulse-dots"><i></i><i></i><i></i></span></div>`;
      try {
        await ask_with_continuation();
    if (askEpoch !== sessionEpoch) return;
        if (aborted) handle_stopped();
        else finalize();
      } catch (err2) {
        bubble.innerHTML = `<span style="color:#d92d20">${ico("alert", "ico-xs")}请求出错：${esc(friendly_error(err2))}</span>`;
      }
    } else {
      bubble.innerHTML = `<span style="color:#d92d20">${ico("alert", "ico-xs")}请求出错：${esc(friendly_error(err))}</span>`;
    }
  } finally {
    if (askEpoch !== sessionEpoch) return;
    wrap.classList.remove("is-generating");
    ai_abort_handler = null;
    set_ask_busy(false);
    sync_scroll_btn(true);
  }
};

$("aiThinking")?.addEventListener("change", () => {
  const effort = $("aiEffort");
  if (effort) effort.disabled = !$("aiThinking").checked;
});

(async () => {
  if (!token) {
    try { token = localStorage.getItem("xz_token") || ""; } catch {}
  }
  if (token) {
    await enter(true);
    return;
  }
  set_boot_progress(52, "校务指南 AI 正在热身 ✨", false);
  await Promise.allSettled([
    Promise.race([check_ai(), new Promise(r => setTimeout(r, 4000))]),
    wait_assets_ready()
  ]);
  set_boot_progress(100, "校园服务已就绪，请登录 ✨", false);
  await finish_boot_gate(true);
})();

async function load_users() {
  try {
    if (me?.role !== "admin") {
      toast("仅管理员可以管理用户");
      return;
    }
    let list = await api("/users");
    let q = ($("userSearch").value || "").toLowerCase();
    list = list.filter(u =>
      (u.username + u.display_name + u.role).toLowerCase().includes(q)
    );
    $("userList").innerHTML =
      list
        .map(
          u => `<div class="taskrow user-row">
            <span class="tag">${u.role === "admin" ? "管理员" : "学生"}</span>
            <div class="tasktext">
              <b>${esc(u.display_name)}</b>
              <small>用户名：${esc(u.username)} · 注册：${date(u.created_at)}</small>
            </div>
            <div class="user-row-ops">
              <select data-role="${u.id}" ${u.id === me.id ? "disabled" : ""}>
                <option value="student" ${u.role === "student" ? "selected" : ""}>学生</option>
                <option value="admin" ${u.role === "admin" ? "selected" : ""}>管理员</option>
              </select>
              <button type="button" class="outline" data-reset-pwd="${u.id}" data-uname="${esc(u.display_name)}">${ico("key", "ico-xs")}重置密码</button>
              ${
                u.id === me?.id
                  ? '<span class="muted user-self-tag">当前账号</span>'
                  : `<button class="danger" data-delete-user="${u.id}">删除用户</button>`
              }
            </div>
          </div>`
        )
        .join("") || '<p class="muted">暂无用户。</p>';

    if (typeof enhance_selects === "function") enhance_selects($("userList"));
    document.querySelectorAll("[data-role]").forEach(sel => {
      sel.onchange = async () => {
        try {
          await api("/users/" + sel.dataset.role, {
            method: "PATCH",
            body: JSON.stringify({ role: sel.value })
          });
          toast("角色已更新");
          load_users();
        } catch (e) {
          toast(e.message);
          load_users();
        }
      };
    });

    document.querySelectorAll("[data-reset-pwd]").forEach(b => {
      b.onclick = async () => {
        const id = Number(b.dataset.resetPwd);
        const name = b.dataset.uname || "该用户";
        const new_pwd = await ui_prompt(`请输入用户“${name}”的新密码（至少 8 位）：`, { title: "重置用户密码", placeholder: "输入至少 8 位新密码", type: "password", minLength: 8 });
        if (!new_pwd) return;
        if (new_pwd.length < 8) return toast("密码长度至少需要 8 位");
        try {
          await api("/users/" + id, {
            method: "PATCH",
            body: JSON.stringify({ reset_password: new_pwd })
          });
          toast(`已重置“${name}”的登录密码`);
        } catch (e) {
          toast(e.message);
        }
      };
    });

    document.querySelectorAll("[data-delete-user]").forEach(b => {
      b.onclick = async () => {
        const id = Number(b.dataset.deleteUser);
        if (id === Number(me.id)) return toast("不能删除当前登录的账号");
        const row = b.closest(".user-row"),
          name = row?.querySelector(".tasktext b")?.textContent || "该用户";
        if (!(await ui_confirm(`确定删除用户“${name}”吗？该用户的待办也会删除，此操作不可撤销。`, { title: "删除用户", danger: true })))
          return;
        b.disabled = true;
        try {
          const d = await api("/users/" + id, { method: "DELETE" });
          toast(d.message || "用户删除成功");
          await load_users();
          await load_stats();
        } catch (e) {
          toast(e.message);
          b.disabled = false;
        }
      };
    });
  } catch (e) {
    toast(e.message);
  }
}

async function load_stats() {
  try {
    if ($("aNotices") && ($("aNotices").textContent === "0" || !$("aNotices").textContent.trim())) $("aNotices").textContent = "—";
    if ($("aStudents") && ($("aStudents").textContent === "0" || !$("aStudents").textContent.trim())) $("aStudents").textContent = "—";
    if ($("aCompletion") && ($("aCompletion").textContent === "0%" || !$("aCompletion").textContent.trim())) $("aCompletion").textContent = "—";
    const s = (await api("/stats")) || {};
    apply_kb_count(s.knowledge_files, s.knowledge_chunks);

    const is_num = v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
    const shown = (v, fallback = "—") => (is_num(v) ? String(Number(v)) : fallback);
    const num = (v, d = 0) => (is_num(v) ? Number(v) : d);

    const knowledge_files = num(s.knowledge_files, kb_total);
    const knowledge_chunks = num(s.knowledge_chunks);
    const student_count = num(s.student_count);
    const user_count = num(s.user_count, student_count);
    const task_count = num(s.task_count, num(s.pending_count) + num(s.completed_count));
    const pending_count = num(s.pending_count);
    const done_count = num(s.completed_count);
    const rate = is_num(s.completion_rate)
      ? Math.max(0, Math.min(100, Math.round(Number(s.completion_rate))))
      : task_count
      ? Math.round((done_count / task_count) * 100)
      : 0;
    const has_rate = is_num(s.completion_rate) || task_count > 0;

    $("aNotices").textContent = shown(s.notice_count);
    $("aStudents").textContent = shown(s.student_count);
    $("aCompletion").textContent = has_rate ? `${rate}%` : "—";

    const pct_of = n => (task_count ? Math.round((n / task_count) * 1000) / 10 : 0);

    $("statsDetails").innerHTML = `
      <div class="stat-dash">
        <div class="stat-ring-box">
          <div class="stat-ring">
            <svg viewBox="0 0 44 44" role="img" aria-label="任务完成率 ${has_rate ? rate + "%" : "暂无数据"}">
              <circle class="ring-track" cx="22" cy="22" r="18"/>
              ${has_rate ? `<circle class="ring-fill" cx="22" cy="22" r="18" pathLength="100" style="stroke-dasharray:${rate} 100"/>` : ""}
            </svg>
            <div class="ring-label"><b>${has_rate ? rate + "%" : "—"}</b><small>任务完成率</small></div>
          </div>
          <p class="stat-ring-note">已完成 ${done_count} 项 · 待处理 ${pending_count} 项</p>
        </div>

        <div class="stat-metrics">
          <div class="stat-metric">
            <span>账号总数</span>
            <b>${shown(s.user_count, String(user_count))}</b>
            <small>含学生 ${shown(s.student_count, String(student_count))} 人</small>
          </div>
          <div class="stat-metric">
            <span>任务总数</span>
            <b>${shown(s.task_count, String(task_count))}</b>
            <small>待处理 ${shown(s.pending_count, String(pending_count))} · 已完成 ${shown(s.completed_count, String(done_count))}</small>
          </div>
          <div class="stat-metric">
            <span>内置校规制度库</span>
            <b>${knowledge_files || "—"}</b>
            <small>${knowledge_chunks ? `含 ${knowledge_chunks} 节制度章节条款` : "学校规章制度与办事指南"}</small>
          </div>
        </div>
      </div>

      <div class="stat-bars">
        <div class="stat-bar-head"><span>任务构成</span><small>共 ${task_count} 项</small></div>
        <div class="stat-bar">
          <i class="bar-done" style="width:${pct_of(done_count)}%"></i>
          <i class="bar-open" style="width:${pct_of(pending_count)}%"></i>
        </div>
        <div class="stat-bar-legend">
          <span><i class="dot done"></i>已完成 ${done_count}</span>
          <span><i class="dot open"></i>待处理 ${pending_count}</span>
        </div>
      </div>`;
    window.load_gov_insights?.();
  } catch (e) {
    toast(e.message);
  }
}

$("userSearch")?.addEventListener("input", () => load_users());
$("reloadUsers")?.addEventListener("click", load_users);
$("reloadStats")?.addEventListener("click", load_stats);
/* ---- 列表按钮统一委托 ---- */
const LIST_ACTION_SEL = [
  "[data-star-notice]", "[data-add]", "[data-copy-notice]", "[data-ai-notice]",
  "[data-edit-notice]", "[data-delete-notice]",
  "[data-read-doc]", "[data-ask-doc]",
  "[data-edit-task]", "[data-del-task]"
].join(",");

const notice_by_id = id => notices.find(n => String(n.id) === String(id));
const task_by_id = id => tasks.find(t => String(t.id) === String(id));
const in_flight_task_deletes = new Set();

document.addEventListener("click", async e => {
  const target = e.target;
  const el = target && target.closest ? target.closest(LIST_ACTION_SEL) : null;
  if (!el) return;
  const d = el.dataset;

  if (d.starNotice !== undefined) {
    const id = Number(d.starNotice);
    if (starred_notice_ids.has(id)) {
      starred_notice_ids.delete(id);
      toast("已取消收藏");
    } else {
      starred_notice_ids.add(id);
      toast("已收藏并置顶该通知");
    }
    save_starred_notices();
    render_notices();
    return;
  }

  if (d.add !== undefined) {
    if (el.disabled) return;
    el.disabled = true;
    try {
      const res = await api("/tasks/from-notice/" + d.add, { method: "POST" });
      toast(res.message);
      tasks = await api("/tasks");
      render_tasks();
      render_home();
      render_notices();
    } catch (err) {
      toast(err.message);
      el.disabled = false;
    }
    return;
  }

  if (d.copyNotice !== undefined) {
    const n = notice_by_id(d.copyNotice);
    if (!n) return;
    const text = `【${n.category}】${n.title}\n${n.body}\n适用对象：${n.audience}${n.deadline ? "\n截止日期：" + n.deadline : ""}`;
    const ok = await copy_text_safe(text);
    toast(ok ? "通知内容已复制到剪贴板" : "复制失败，请手动长按复制");
    return;
  }

  if (d.aiNotice !== undefined) {
    const n = notice_by_id(d.aiNotice);
    if (!n) return;
    go("ai");
    $("question").value = `请帮我解读以下校园通知，并梳理出【所需材料】、【分步办理流程】和【重要时间节点】：\n标题：《${n.title}》\n内容：${n.body}${n.deadline ? "\n截止日期：" + n.deadline : ""}`;
    auto_resize_question();
    $("askForm").requestSubmit();
    return;
  }

  if (d.editNotice !== undefined) {
    const n = notice_by_id(d.editNotice);
    if (!n) return;
    $("nEditId").value = String(n.id);
    $("dialogTitle").textContent = "编辑校园通知";
    $("submitNoticeBtn").textContent = "保存修改";
    $("nTitle").value = n.title || "";
    $("nCategory").value = n.category || "校园通知";
    $("nAudience").value = n.audience || "全体学生";
    $("nDeadline").value = n.deadline || "";
    $("nBody").value = n.body || "";
    $("nTasksWrap")?.classList.add("hide");
    $("dialog").showModal();
    return;
  }

  if (d.deleteNotice !== undefined) {
    if (me?.role !== "admin") return toast("仅管理员可以删除通知");
    if (!(await ui_confirm("确定删除这条通知吗？相关待办也会一并删除，此操作不可撤销。", { title: "删除通知", danger: true }))) return;
    el.disabled = true;
    try {
      const res = await api("/notices/" + d.deleteNotice, { method: "DELETE" });
      toast(res.message || "通知删除成功");
      await refresh();
    } catch (err) {
      toast(err.message);
      el.disabled = false;
    }
    return;
  }

  if (d.readDoc !== undefined) {
    open_doc_reader(d.readDoc);
    return;
  }

  if (d.askDoc !== undefined) {
    const title = d.askDoc;
    go("ai");
    $("question").value = `请根据《${title}》为我梳理该制度的核心适用对象、关键规定、所需材料表单以及红线注意事项。`;
    auto_resize_question();
    $("askForm").requestSubmit();
    return;
  }

  if (d.editTask !== undefined) {
    const t = task_by_id(d.editTask);
    if (!t) return;
    $("editTaskId").value = String(t.id);
    $("editTaskTitle").value = t.title;
    $("editTaskDue").value = t.due_date || "";
    $("editTaskDialog").showModal();
    $("editTaskTitle").focus();
    return;
  }

  if (d.delTask !== undefined) {
    const tid = String(d.delTask);
    if (el.disabled || in_flight_task_deletes.has(tid)) return;
    const t = task_by_id(d.delTask);
    in_flight_task_deletes.add(tid);
    el.disabled = true;
    try {
      if (!(await ui_confirm(`确定删除待办“${t?.title || "此事项"}”吗？`, { title: "删除待办", danger: true }))) return;
      await api("/tasks/" + tid, { method: "DELETE" });
      tasks = await api("/tasks");
      render_tasks();
      render_home();
      render_notices();
      toast("待办已删除");
    } catch (err) {
      toast(err.message);
    } finally {
      in_flight_task_deletes.delete(tid);
      if (el.isConnected) el.disabled = false;
    }
  }
});

document.addEventListener("change", async e => {
  const target = e.target;
  const c = target && target.closest ? target.closest("[data-task]") : null;
  if (!c) return;
  try {
    await api("/tasks/" + c.dataset.task, {
      method: "PATCH",
      body: JSON.stringify({ status: c.checked ? "completed" : "pending" })
    });
    tasks = await api("/tasks");
    render_tasks();
    render_home();
    render_notices();
  } catch (err) {
    toast(err.message);
    render_tasks();
  }
});

/* ---- 全国本科高校选择弹窗逻辑 ---- */
const PRESET_SCHOOLS = [{"n":"西安文理学院","d":"xawl.edu.cn","p":"陕西·西安","a":"西文理 xawl xwly"},{"n":"北京大学","d":"pku.edu.cn","p":"北京","a":"北大 pku"},{"n":"中国人民大学","d":"ruc.edu.cn","p":"北京","a":"人大 ruc"},{"n":"清华大学","d":"tsinghua.edu.cn","p":"北京","a":"清华 thu"},{"n":"北京交通大学","d":"bjtu.edu.cn","p":"北京","a":"北交 bjtu"},{"n":"北京工业大学","d":"bjut.edu.cn","p":"北京","a":"北工大 bjut"},{"n":"北京航空航天大学","d":"buaa.edu.cn","p":"北京","a":"北航 buaa"},{"n":"北京理工大学","d":"bit.edu.cn","p":"北京","a":"北理 bit"},{"n":"北京科技大学","d":"ustb.edu.cn","p":"北京","a":"北科 ustb"},{"n":"北方工业大学","d":"ncut.edu.cn","p":"北京","a":""},{"n":"北京化工大学","d":"buct.edu.cn","p":"北京","a":"北化 buct"},{"n":"北京工商大学","d":"btbu.edu.cn","p":"北京","a":""},{"n":"北京服装学院","d":"bift.edu.cn","p":"北京","a":""},{"n":"北京邮电大学","d":"bupt.edu.cn","p":"北京","a":"北邮 bupt"},{"n":"北京印刷学院","d":"bigc.edu.cn","p":"北京","a":""},{"n":"北京建筑大学","d":"bucea.edu.cn","p":"北京","a":""},{"n":"北京石油化工学院","d":"bipt.edu.cn","p":"北京","a":""},{"n":"北京电子科技学院","d":"","p":"北京","a":""},{"n":"中国农业大学","d":"cau.edu.cn","p":"北京","a":"农大 cau"},{"n":"北京农学院","d":"","p":"北京","a":""},{"n":"北京林业大学","d":"bjfu.edu.cn","p":"北京","a":""},{"n":"北京协和医学院","d":"","p":"北京","a":""},{"n":"首都医科大学","d":"ccmu.edu.cn","p":"北京","a":""},{"n":"北京中医药大学","d":"bucm.edu.cn","p":"北京","a":""},{"n":"北京师范大学","d":"bnu.edu.cn","p":"北京","a":"北师大 bnu"},{"n":"首都师范大学","d":"cnu.edu.cn","p":"北京","a":"首师大 cnu"},{"n":"首都体育学院","d":"","p":"北京","a":""},{"n":"北京外国语大学","d":"bfsu.edu.cn","p":"北京","a":"北外 bfsu"},{"n":"北京第二外国语学院","d":"","p":"北京","a":""},{"n":"北京语言大学","d":"blcu.edu.cn","p":"北京","a":""},{"n":"中国传媒大学","d":"cuc.edu.cn","p":"北京","a":"中传 cuc"},{"n":"中央财经大学","d":"cufe.edu.cn","p":"北京","a":"央财 cufe"},{"n":"对外经济贸易大学","d":"uibe.edu.cn","p":"北京","a":"贸大 uibe"},{"n":"北京物资学院","d":"","p":"北京","a":""},{"n":"首都经济贸易大学","d":"","p":"北京","a":""},{"n":"中国消防救援学院","d":"","p":"北京","a":""},{"n":"外交学院","d":"","p":"北京","a":""},{"n":"中国人民公安大学","d":"","p":"北京","a":""},{"n":"国际关系学院","d":"","p":"北京","a":""},{"n":"北京体育大学","d":"bsu.edu.cn","p":"北京","a":""},{"n":"中央音乐学院","d":"","p":"北京","a":""},{"n":"中国音乐学院","d":"","p":"北京","a":""},{"n":"中央美术学院","d":"","p":"北京","a":""},{"n":"中央戏剧学院","d":"","p":"北京","a":""},{"n":"中国戏曲学院","d":"","p":"北京","a":""},{"n":"北京电影学院","d":"bfa.edu.cn","p":"北京","a":""},{"n":"北京舞蹈学院","d":"","p":"北京","a":""},{"n":"中央民族大学","d":"muc.edu.cn","p":"北京","a":"民大 muc"},{"n":"中国政法大学","d":"cupl.edu.cn","p":"北京","a":"法大 cupl"},{"n":"华北电力大学","d":"ncepu.edu.cn","p":"北京","a":"华电 ncepu"},{"n":"中华女子学院","d":"","p":"北京","a":""},{"n":"北京信息科技大学","d":"bistu.edu.cn","p":"北京","a":""},{"n":"中国矿业大学（北京）","d":"","p":"北京","a":""},{"n":"中国石油大学（北京）","d":"","p":"北京","a":""},{"n":"中国地质大学（北京）","d":"","p":"北京","a":""},{"n":"北京联合大学","d":"buu.edu.cn","p":"北京","a":""},{"n":"中国青年政治学院","d":"","p":"北京","a":""},{"n":"首钢工学院","d":"","p":"北京","a":""},{"n":"中国劳动关系学院","d":"","p":"北京","a":""},{"n":"北京警察学院","d":"","p":"北京","a":""},{"n":"中国科学院大学","d":"ucas.ac.cn","p":"北京","a":""},{"n":"中国社会科学院大学","d":"ucass.edu.cn","p":"北京","a":""},{"n":"北京科技职业大学","d":"","p":"北京","a":""},{"n":"民政职业大学","d":"","p":"北京","a":""},{"n":"南开大学","d":"nankai.edu.cn","p":"天津","a":"南开 nku"},{"n":"天津大学","d":"tju.edu.cn","p":"天津","a":"天大 tju"},{"n":"天津科技大学","d":"tust.edu.cn","p":"天津","a":""},{"n":"天津工业大学","d":"tiangong.edu.cn","p":"天津","a":"天工 tiangong"},{"n":"中国民航大学","d":"cauc.edu.cn","p":"天津","a":""},{"n":"天津理工大学","d":"tjut.edu.cn","p":"天津","a":""},{"n":"天津农学院","d":"","p":"天津","a":""},{"n":"天津医科大学","d":"tmu.edu.cn","p":"天津","a":"天医 tmu"},{"n":"天津中医药大学","d":"","p":"天津","a":""},{"n":"天津师范大学","d":"tjnu.edu.cn","p":"天津","a":"天师大 tjnu"},{"n":"天津职业技术师范大学","d":"","p":"天津","a":""},{"n":"天津外国语大学","d":"","p":"天津","a":""},{"n":"天津商业大学","d":"","p":"天津","a":""},{"n":"天津财经大学","d":"","p":"天津","a":""},{"n":"天津体育学院","d":"","p":"天津","a":""},{"n":"天津音乐学院","d":"","p":"天津","a":""},{"n":"天津美术学院","d":"","p":"天津","a":""},{"n":"天津城建大学","d":"","p":"天津","a":""},{"n":"天津中德应用技术大学","d":"","p":"天津","a":""},{"n":"天津职业大学","d":"","p":"天津","a":""},{"n":"天津警察学院","d":"","p":"天津","a":""},{"n":"河北大学","d":"hbu.edu.cn","p":"河北·保定","a":"河大 hbu"},{"n":"河北工程大学","d":"","p":"河北·邯郸","a":""},{"n":"河北地质大学","d":"","p":"河北·石家庄","a":""},{"n":"河北工业大学","d":"hebut.edu.cn","p":"天津","a":"河工大 hebut"},{"n":"华北理工大学","d":"ncst.edu.cn","p":"河北·唐山","a":""},{"n":"河北科技大学","d":"","p":"河北·石家庄","a":""},{"n":"河北建筑工程学院","d":"","p":"河北·张家口","a":""},{"n":"河北水利电力学院","d":"","p":"河北·沧州","a":""},{"n":"河北农业大学","d":"","p":"河北·保定","a":""},{"n":"河北医科大学","d":"","p":"河北·石家庄","a":""},{"n":"河北北方学院","d":"","p":"河北·张家口","a":""},{"n":"承德医学院","d":"","p":"河北·承德","a":""},{"n":"河北师范大学","d":"hebtu.edu.cn","p":"河北·石家庄","a":"河师大 hebtu"},{"n":"保定学院","d":"","p":"河北·保定","a":""},{"n":"河北民族师范学院","d":"","p":"河北·承德","a":""},{"n":"唐山师范学院","d":"","p":"河北·唐山","a":""},{"n":"廊坊师范学院","d":"","p":"河北·廊坊","a":""},{"n":"衡水学院","d":"","p":"河北·衡水","a":""},{"n":"石家庄学院","d":"","p":"河北·石家庄","a":""},{"n":"邯郸学院","d":"","p":"河北·邯郸","a":""},{"n":"邢台学院","d":"","p":"河北·邢台","a":""},{"n":"沧州师范学院","d":"","p":"河北·沧州","a":""},{"n":"石家庄铁道大学","d":"stdu.edu.cn","p":"河北·石家庄","a":""},{"n":"燕山大学","d":"ysu.edu.cn","p":"河北·秦皇岛","a":"燕大 ysu"},{"n":"河北科技师范学院","d":"","p":"河北·秦皇岛","a":""},{"n":"唐山学院","d":"","p":"河北·唐山","a":""},{"n":"应急管理大学","d":"","p":"河北·廊坊","a":""},{"n":"中国人民警察大学","d":"","p":"河北·廊坊","a":""},{"n":"河北体育学院","d":"","p":"河北·石家庄","a":""},{"n":"河北金融学院","d":"","p":"河北·保定","a":""},{"n":"北华航天工业学院","d":"","p":"河北·廊坊","a":""},{"n":"河北经贸大学","d":"","p":"河北·石家庄","a":""},{"n":"中央司法警官学院","d":"","p":"河北·保定","a":""},{"n":"河北工业职业技术大学","d":"","p":"河北·石家庄","a":""},{"n":"河北科技工程职业技术大学","d":"","p":"河北·邢台","a":""},{"n":"河北石油职业技术大学","d":"","p":"河北·承德","a":""},{"n":"河北中医药大学","d":"","p":"河北·石家庄","a":""},{"n":"张家口学院","d":"","p":"河北·张家口","a":""},{"n":"河北环境工程学院","d":"","p":"河北·秦皇岛","a":""},{"n":"唐山工业职业技术大学","d":"","p":"河北·唐山","a":""},{"n":"邢台医学院","d":"","p":"河北·邢台","a":""},{"n":"山西大学","d":"sxu.edu.cn","p":"山西·太原","a":"山大 sxu"},{"n":"太原科技大学","d":"","p":"山西·太原","a":""},{"n":"中北大学","d":"nuc.edu.cn","p":"山西·太原","a":"中北 nuc"},{"n":"太原理工大学","d":"tyut.edu.cn","p":"山西·太原","a":"太理 tyut"},{"n":"山西农业大学","d":"","p":"山西·晋中","a":""},{"n":"山西医科大学","d":"sxmu.edu.cn","p":"山西·太原","a":""},{"n":"长治医学院","d":"","p":"山西·长治","a":""},{"n":"山西师范大学","d":"","p":"山西·太原","a":""},{"n":"太原师范学院","d":"","p":"山西·太原","a":""},{"n":"山西大同大学","d":"","p":"山西·大同","a":""},{"n":"晋中学院","d":"","p":"山西·晋中","a":""},{"n":"长治学院","d":"","p":"山西·长治","a":""},{"n":"运城学院","d":"","p":"山西·运城","a":""},{"n":"忻州师范学院","d":"","p":"山西·忻州","a":""},{"n":"山西财经大学","d":"sxufe.edu.cn","p":"山西·太原","a":""},{"n":"山西中医药大学","d":"","p":"山西·太原","a":""},{"n":"吕梁学院","d":"","p":"山西·吕梁","a":""},{"n":"太原学院","d":"","p":"山西·太原","a":""},{"n":"山西警察学院","d":"","p":"山西·太原","a":""},{"n":"山西工程科技职业大学","d":"","p":"山西·太原","a":""},{"n":"山西工学院","d":"","p":"山西·朔州","a":""},{"n":"山西电子科技学院","d":"","p":"山西·临汾","a":""},{"n":"山西科技学院","d":"","p":"山西·晋城","a":""},{"n":"太原工业学院","d":"","p":"山西·太原","a":""},{"n":"山西传媒学院","d":"","p":"山西·太原","a":""},{"n":"山西工程技术学院","d":"","p":"山西·阳泉","a":""},{"n":"山西能源学院","d":"","p":"山西·晋中","a":""},{"n":"山西文化旅游职业大学","d":"","p":"山西·太原","a":""},{"n":"内蒙古大学","d":"imu.edu.cn","p":"内蒙古·呼和浩特","a":"内大 imu"},{"n":"内蒙古科技大学","d":"","p":"内蒙古·包头","a":""},{"n":"内蒙古工业大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古农业大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古医科大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古师范大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古民族大学","d":"","p":"内蒙古·通辽","a":""},{"n":"赤峰大学","d":"","p":"内蒙古·赤峰","a":""},{"n":"内蒙古财经大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"呼伦贝尔学院","d":"","p":"内蒙古·呼伦贝尔","a":""},{"n":"集宁师范学院","d":"","p":"内蒙古·乌兰察布","a":""},{"n":"河套学院","d":"","p":"内蒙古·巴彦淖尔","a":""},{"n":"呼和浩特民族学院","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古艺术学院","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"鄂尔多斯应用技术学院","d":"","p":"内蒙古·鄂尔多斯","a":""},{"n":"内蒙古建筑职业技术大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"兴安职业技术大学","d":"","p":"内蒙古·兴安","a":""},{"n":"呼和浩特职业技术大学","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"内蒙古警察学院","d":"","p":"内蒙古·呼和浩特","a":""},{"n":"辽宁大学","d":"lnu.edu.cn","p":"辽宁·沈阳","a":"辽大 lnu"},{"n":"大连理工大学","d":"dlut.edu.cn","p":"辽宁·大连","a":"大工 dlut"},{"n":"沈阳工业大学","d":"sut.edu.cn","p":"辽宁·沈阳","a":"沈工大 sut"},{"n":"沈阳航空航天大学","d":"sau.edu.cn","p":"辽宁·沈阳","a":""},{"n":"沈阳理工大学","d":"","p":"辽宁·沈阳","a":""},{"n":"东北大学","d":"neu.edu.cn","p":"辽宁·沈阳","a":"东大 neu"},{"n":"辽宁科技大学","d":"","p":"辽宁·鞍山","a":""},{"n":"辽宁工程技术大学","d":"","p":"辽宁·阜新","a":""},{"n":"辽宁石油化工大学","d":"","p":"辽宁·抚顺","a":""},{"n":"沈阳化工大学","d":"","p":"辽宁·沈阳","a":""},{"n":"大连交通大学","d":"","p":"辽宁·大连","a":""},{"n":"大连海事大学","d":"dlmu.edu.cn","p":"辽宁·大连","a":"海大 dlmu"},{"n":"大连工业大学","d":"","p":"辽宁·大连","a":""},{"n":"沈阳建筑大学","d":"","p":"辽宁·沈阳","a":""},{"n":"辽宁工业大学","d":"","p":"辽宁·锦州","a":""},{"n":"沈阳农业大学","d":"","p":"辽宁·沈阳","a":""},{"n":"大连海洋大学","d":"","p":"辽宁·大连","a":""},{"n":"中国医科大学","d":"","p":"辽宁·沈阳","a":""},{"n":"锦州医科大学","d":"","p":"辽宁·锦州","a":""},{"n":"大连医科大学","d":"","p":"辽宁·大连","a":""},{"n":"辽宁中医药大学","d":"","p":"辽宁·沈阳","a":""},{"n":"沈阳药科大学","d":"","p":"辽宁·沈阳","a":""},{"n":"沈阳医学院","d":"","p":"辽宁·沈阳","a":""},{"n":"辽宁师范大学","d":"","p":"辽宁·大连","a":""},{"n":"沈阳师范大学","d":"","p":"辽宁·沈阳","a":""},{"n":"渤海大学","d":"","p":"辽宁·锦州","a":""},{"n":"鞍山师范学院","d":"","p":"辽宁·鞍山","a":""},{"n":"大连外国语大学","d":"","p":"辽宁·大连","a":""},{"n":"东北财经大学","d":"dufe.edu.cn","p":"辽宁·大连","a":""},{"n":"中国刑事警察学院","d":"","p":"辽宁·沈阳","a":""},{"n":"沈阳体育学院","d":"","p":"辽宁·沈阳","a":""},{"n":"沈阳音乐学院","d":"","p":"辽宁·沈阳","a":""},{"n":"鲁迅美术学院","d":"","p":"辽宁·沈阳","a":""},{"n":"沈阳大学","d":"","p":"辽宁·沈阳","a":""},{"n":"大连大学","d":"","p":"辽宁·大连","a":""},{"n":"辽宁科技学院","d":"","p":"辽宁·本溪","a":""},{"n":"辽宁警察学院","d":"","p":"辽宁·大连","a":""},{"n":"沈阳工程学院","d":"","p":"辽宁·沈阳","a":""},{"n":"辽东学院","d":"","p":"辽宁·丹东","a":""},{"n":"大连民族大学","d":"","p":"辽宁·大连","a":""},{"n":"营口理工学院","d":"","p":"辽宁·营口","a":""},{"n":"朝阳师范学院","d":"","p":"辽宁·朝阳","a":""},{"n":"吉林大学","d":"jlu.edu.cn","p":"吉林·长春","a":"吉大 jlu"},{"n":"延边大学","d":"ybu.edu.cn","p":"吉林·延边","a":"延大 ybu"},{"n":"长春理工大学","d":"cust.edu.cn","p":"吉林·长春","a":""},{"n":"东北电力大学","d":"","p":"吉林·吉林市","a":""},{"n":"长春工业大学","d":"","p":"吉林·长春","a":""},{"n":"吉林建筑大学","d":"","p":"吉林·长春","a":""},{"n":"吉林化工大学","d":"","p":"吉林·吉林市","a":""},{"n":"吉林农业大学","d":"","p":"吉林·长春","a":""},{"n":"长春中医药大学","d":"","p":"吉林·长春","a":""},{"n":"东北师范大学","d":"nenu.edu.cn","p":"吉林·长春","a":"东师 nenu"},{"n":"北华大学","d":"","p":"吉林·吉林市","a":""},{"n":"通化师范学院","d":"","p":"吉林·通化","a":""},{"n":"吉林师范大学","d":"","p":"吉林·四平","a":""},{"n":"吉林工程技术师范学院","d":"","p":"吉林·长春","a":""},{"n":"长春师范大学","d":"","p":"吉林·长春","a":""},{"n":"白城师范学院","d":"","p":"吉林·白城","a":""},{"n":"吉林财经大学","d":"","p":"吉林·长春","a":""},{"n":"吉林体育学院","d":"","p":"吉林·长春","a":""},{"n":"吉林艺术学院","d":"","p":"吉林·长春","a":""},{"n":"吉林工商学院","d":"","p":"吉林·长春","a":""},{"n":"长春工程学院","d":"","p":"吉林·长春","a":""},{"n":"吉林农业科技学院","d":"","p":"吉林·吉林市","a":""},{"n":"吉林警察学院","d":"","p":"吉林·长春","a":""},{"n":"长春大学","d":"","p":"吉林·长春","a":""},{"n":"吉林医药学院","d":"","p":"吉林·吉林市","a":""},{"n":"长春汽车职业技术大学","d":"","p":"吉林·长春","a":""},{"n":"长春职业技术大学","d":"","p":"吉林·长春","a":""},{"n":"吉林铁道职业技术大学","d":"","p":"吉林·吉林市","a":""},{"n":"黑龙江大学","d":"hlju.edu.cn","p":"黑龙江·哈尔滨","a":"黑大 hlju"},{"n":"哈尔滨工业大学","d":"hit.edu.cn","p":"黑龙江·哈尔滨","a":"哈工大 hit"},{"n":"哈尔滨理工大学","d":"hrbust.edu.cn","p":"黑龙江·哈尔滨","a":""},{"n":"哈尔滨工程大学","d":"hrbeu.edu.cn","p":"黑龙江·哈尔滨","a":"哈工程 hrbeu"},{"n":"黑龙江科技大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"东北石油大学","d":"","p":"黑龙江·大庆","a":""},{"n":"佳木斯大学","d":"","p":"黑龙江·佳木斯","a":""},{"n":"黑龙江八一农垦大学","d":"","p":"黑龙江·大庆","a":""},{"n":"东北农业大学","d":"neau.edu.cn","p":"黑龙江·哈尔滨","a":"东农 neau"},{"n":"东北林业大学","d":"nefu.edu.cn","p":"黑龙江·哈尔滨","a":"东林 nefu"},{"n":"哈尔滨医科大学","d":"hrbmu.edu.cn","p":"黑龙江·哈尔滨","a":""},{"n":"黑龙江中医药大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"牡丹江医科大学","d":"","p":"黑龙江·牡丹江","a":""},{"n":"哈尔滨师范大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"齐齐哈尔大学","d":"","p":"黑龙江·齐齐哈尔","a":""},{"n":"牡丹江师范学院","d":"","p":"黑龙江·牡丹江","a":""},{"n":"哈尔滨学院","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"大庆师范学院","d":"","p":"黑龙江·大庆","a":""},{"n":"绥化学院","d":"","p":"黑龙江·绥化","a":""},{"n":"哈尔滨商业大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"哈尔滨体育学院","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"哈尔滨金融学院","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"齐齐哈尔医学院","d":"","p":"黑龙江·齐齐哈尔","a":""},{"n":"黑龙江工业学院","d":"","p":"黑龙江·鸡西","a":""},{"n":"黑龙江工程学院","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"黑河学院","d":"","p":"黑龙江·黑河","a":""},{"n":"哈尔滨音乐学院","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"哈尔滨建筑科技职业大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"黑龙江农业工程职业技术大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"哈尔滨职业技术大学","d":"","p":"黑龙江·哈尔滨","a":""},{"n":"复旦大学","d":"fudan.edu.cn","p":"上海","a":"复旦 fudan"},{"n":"同济大学","d":"tongji.edu.cn","p":"上海","a":"同济 tongji"},{"n":"上海交通大学","d":"sjtu.edu.cn","p":"上海","a":"上交 sjtu"},{"n":"华东理工大学","d":"ecust.edu.cn","p":"上海","a":"华理 ecust"},{"n":"上海理工大学","d":"usst.edu.cn","p":"上海","a":"上理 usst"},{"n":"上海海事大学","d":"shmtu.edu.cn","p":"上海","a":""},{"n":"东华大学","d":"dhu.edu.cn","p":"上海","a":"东华 dhu"},{"n":"上海电力大学","d":"shiep.edu.cn","p":"上海","a":""},{"n":"上海应用技术大学","d":"","p":"上海","a":""},{"n":"上海健康医学院","d":"","p":"上海","a":""},{"n":"上海海洋大学","d":"","p":"上海","a":""},{"n":"上海中医药大学","d":"","p":"上海","a":""},{"n":"华东师范大学","d":"ecnu.edu.cn","p":"上海","a":"华师大 ecnu"},{"n":"上海师范大学","d":"shnu.edu.cn","p":"上海","a":"上师大 shnu"},{"n":"上海外国语大学","d":"shisu.edu.cn","p":"上海","a":"上外 shisu"},{"n":"上海财经大学","d":"sufe.edu.cn","p":"上海","a":"上财 sufe"},{"n":"上海对外经贸大学","d":"","p":"上海","a":""},{"n":"上海海关学院","d":"","p":"上海","a":""},{"n":"华东政法大学","d":"","p":"上海","a":""},{"n":"上海体育大学","d":"","p":"上海","a":""},{"n":"上海音乐学院","d":"","p":"上海","a":""},{"n":"上海戏剧学院","d":"","p":"上海","a":""},{"n":"上海大学","d":"shu.edu.cn","p":"上海","a":"上大 shu"},{"n":"上海公安学院","d":"","p":"上海","a":""},{"n":"上海工程技术大学","d":"","p":"上海","a":""},{"n":"上海立信会计金融学院","d":"","p":"上海","a":""},{"n":"上海电机学院","d":"","p":"上海","a":""},{"n":"上海政法学院","d":"","p":"上海","a":""},{"n":"上海第二工业大学","d":"","p":"上海","a":""},{"n":"上海商学院","d":"","p":"上海","a":""},{"n":"上海科技大学","d":"shanghaitech.edu.cn","p":"上海","a":""},{"n":"南京大学","d":"nju.edu.cn","p":"江苏·南京","a":"南大 nju"},{"n":"苏州大学","d":"suda.edu.cn","p":"江苏·苏州","a":"苏大 suda"},{"n":"东南大学","d":"seu.edu.cn","p":"江苏·南京","a":"东大 seu"},{"n":"南京航空航天大学","d":"nuaa.edu.cn","p":"江苏·南京","a":"南航 nuaa"},{"n":"南京理工大学","d":"njust.edu.cn","p":"江苏·南京","a":"南理工 njust"},{"n":"江苏科技大学","d":"","p":"江苏·镇江","a":""},{"n":"中国矿业大学","d":"cumt.edu.cn","p":"江苏·徐州","a":"矿大 cumt"},{"n":"南京工业大学","d":"njtech.edu.cn","p":"江苏·南京","a":""},{"n":"常州大学","d":"cczu.edu.cn","p":"江苏·常州","a":""},{"n":"南京邮电大学","d":"njupt.edu.cn","p":"江苏·南京","a":"南邮 njupt"},{"n":"河海大学","d":"hhu.edu.cn","p":"江苏·南京","a":"河海 hhu"},{"n":"江南大学","d":"jiangnan.edu.cn","p":"江苏·无锡","a":"江南 jiangnan"},{"n":"南京林业大学","d":"njfu.edu.cn","p":"江苏·南京","a":""},{"n":"江苏大学","d":"ujs.edu.cn","p":"江苏·镇江","a":"江大 ujs"},{"n":"南京信息工程大学","d":"nuist.edu.cn","p":"江苏·南京","a":"南信大 nuist"},{"n":"南通大学","d":"ntu.edu.cn","p":"江苏·南通","a":""},{"n":"盐城工学院","d":"","p":"江苏·盐城","a":""},{"n":"南京农业大学","d":"njau.edu.cn","p":"江苏·南京","a":"南农 njau"},{"n":"南京医科大学","d":"njmu.edu.cn","p":"江苏·南京","a":""},{"n":"徐州医科大学","d":"","p":"江苏·徐州","a":""},{"n":"南京中医药大学","d":"","p":"江苏·南京","a":""},{"n":"中国药科大学","d":"cpu.edu.cn","p":"江苏·南京","a":"药大 cpu"},{"n":"南京师范大学","d":"njnu.edu.cn","p":"江苏·南京","a":"南师大 njnu"},{"n":"江苏师范大学","d":"","p":"江苏·徐州","a":""},{"n":"淮阴师范学院","d":"","p":"江苏·淮安","a":""},{"n":"盐城师范学院","d":"","p":"江苏·盐城","a":""},{"n":"南京财经大学","d":"","p":"江苏·南京","a":""},{"n":"江苏警官学院","d":"","p":"江苏·南京","a":""},{"n":"南京体育学院","d":"","p":"江苏·南京","a":""},{"n":"南京艺术学院","d":"","p":"江苏·南京","a":""},{"n":"苏州科技大学","d":"","p":"江苏·苏州","a":""},{"n":"苏州工学院","d":"","p":"江苏·苏州","a":""},{"n":"南京工业职业技术大学","d":"","p":"江苏·南京","a":""},{"n":"淮安大学","d":"","p":"江苏·淮安","a":""},{"n":"常州工学院","d":"","p":"江苏·常州","a":""},{"n":"扬州大学","d":"yzu.edu.cn","p":"江苏·扬州","a":"扬大 yzu"},{"n":"南京工程学院","d":"","p":"江苏·南京","a":""},{"n":"南京审计大学","d":"nau.edu.cn","p":"江苏·南京","a":""},{"n":"南京晓庄学院","d":"","p":"江苏·南京","a":""},{"n":"江苏理工学院","d":"","p":"江苏·常州","a":""},{"n":"江苏海洋大学","d":"","p":"江苏·连云港","a":""},{"n":"徐州工程学院","d":"","p":"江苏·徐州","a":""},{"n":"南京特殊教育师范学院","d":"","p":"江苏·南京","a":""},{"n":"南京警察学院","d":"","p":"江苏·南京","a":""},{"n":"泰州学院","d":"","p":"江苏·泰州","a":""},{"n":"金陵科技学院","d":"","p":"江苏·南京","a":""},{"n":"无锡学院","d":"","p":"江苏·无锡","a":""},{"n":"苏州城市学院","d":"","p":"江苏·苏州","a":""},{"n":"宿迁学院","d":"","p":"江苏·宿迁","a":""},{"n":"江苏第二师范学院","d":"","p":"江苏·南京","a":""},{"n":"无锡职业技术大学","d":"","p":"江苏·无锡","a":""},{"n":"江苏建筑职业技术大学","d":"","p":"江苏·徐州","a":""},{"n":"苏州职业技术大学","d":"","p":"江苏·苏州","a":""},{"n":"扬州职业技术大学","d":"","p":"江苏·扬州","a":""},{"n":"连云港师范学院","d":"","p":"江苏·连云港","a":""},{"n":"常州信息职业技术大学","d":"","p":"江苏·常州","a":""},{"n":"浙江大学","d":"zju.edu.cn","p":"浙江·杭州","a":"浙大 zju"},{"n":"杭州电子科技大学","d":"hdu.edu.cn","p":"浙江·杭州","a":"杭电 hdu"},{"n":"浙江工业大学","d":"zjut.edu.cn","p":"浙江·杭州","a":"浙工大 zjut"},{"n":"浙江理工大学","d":"zstu.edu.cn","p":"浙江·杭州","a":"浙理工 zstu"},{"n":"浙江海洋大学","d":"","p":"浙江·舟山","a":""},{"n":"浙江农林大学","d":"","p":"浙江·杭州","a":""},{"n":"温州医科大学","d":"","p":"浙江·温州","a":""},{"n":"浙江中医药大学","d":"","p":"浙江·杭州","a":""},{"n":"浙江师范大学","d":"zjnu.edu.cn","p":"浙江·金华","a":"浙师大 zjnu"},{"n":"杭州师范大学","d":"hznu.edu.cn","p":"浙江·杭州","a":""},{"n":"湖州师范大学","d":"","p":"浙江·湖州","a":""},{"n":"绍兴大学","d":"","p":"浙江·绍兴","a":""},{"n":"台州学院","d":"","p":"浙江·台州","a":""},{"n":"温州大学","d":"wzu.edu.cn","p":"浙江·温州","a":"温大 wzu"},{"n":"丽水学院","d":"","p":"浙江·丽水","a":""},{"n":"浙江工商大学","d":"","p":"浙江·杭州","a":""},{"n":"嘉兴大学","d":"","p":"浙江·嘉兴","a":""},{"n":"中国美术学院","d":"","p":"浙江·杭州","a":""},{"n":"中国计量大学","d":"cjlu.edu.cn","p":"浙江·杭州","a":""},{"n":"浙江万里学院","d":"","p":"浙江·宁波","a":""},{"n":"浙江科技大学","d":"","p":"浙江·杭州","a":""},{"n":"宁波工程学院","d":"","p":"浙江·宁波","a":""},{"n":"浙江水利水电学院","d":"","p":"浙江·杭州","a":""},{"n":"浙江财经大学","d":"zufe.edu.cn","p":"浙江·杭州","a":""},{"n":"浙江警察学院","d":"","p":"浙江·杭州","a":""},{"n":"衢州学院","d":"","p":"浙江·衢州","a":""},{"n":"宁波大学","d":"nbu.edu.cn","p":"浙江·宁波","a":"宁大 nbu"},{"n":"浙江传媒学院","d":"","p":"浙江·杭州","a":""},{"n":"浙大城市学院","d":"","p":"浙江·杭州","a":""},{"n":"浙大宁波理工学院","d":"","p":"浙江·宁波","a":""},{"n":"杭州医学院","d":"","p":"浙江·杭州","a":""},{"n":"湖州学院","d":"","p":"浙江·湖州","a":""},{"n":"绍兴理工学院","d":"","p":"浙江·绍兴","a":""},{"n":"温州理工学院","d":"","p":"浙江·温州","a":""},{"n":"嘉兴南湖学院","d":"","p":"浙江·嘉兴","a":""},{"n":"浙江外国语学院","d":"","p":"浙江·杭州","a":""},{"n":"浙江音乐学院","d":"","p":"浙江·杭州","a":""},{"n":"浙江药科职业大学","d":"","p":"浙江·宁波","a":""},{"n":"宁波职业技术大学","d":"","p":"浙江·宁波","a":""},{"n":"温州职业技术大学","d":"","p":"浙江·温州","a":""},{"n":"金华职业技术大学","d":"","p":"浙江·金华","a":""},{"n":"浙江机电职业技术大学","d":"","p":"浙江·杭州","a":""},{"n":"杭州职业技术大学","d":"","p":"浙江·杭州","a":""},{"n":"安徽大学","d":"ahu.edu.cn","p":"安徽·合肥","a":"安大 ahu"},{"n":"中国科学技术大学","d":"ustc.edu.cn","p":"安徽·合肥","a":"中科大 ustc"},{"n":"合肥工业大学","d":"hfut.edu.cn","p":"安徽·合肥","a":"合工大 hfut"},{"n":"安徽工业大学","d":"ahut.edu.cn","p":"安徽·马鞍山","a":""},{"n":"安徽理工大学","d":"aust.edu.cn","p":"安徽·淮南","a":""},{"n":"安徽工程大学","d":"","p":"安徽·芜湖","a":""},{"n":"安徽农业大学","d":"","p":"安徽·合肥","a":""},{"n":"安徽医科大学","d":"ahmu.edu.cn","p":"安徽·合肥","a":""},{"n":"蚌埠医科大学","d":"","p":"安徽·蚌埠","a":""},{"n":"皖南医科大学","d":"","p":"安徽·芜湖","a":""},{"n":"安徽中医药大学","d":"","p":"安徽·合肥","a":""},{"n":"安徽师范大学","d":"ahnu.edu.cn","p":"安徽·芜湖","a":"安师大 ahnu"},{"n":"阜阳师范大学","d":"","p":"安徽·阜阳","a":""},{"n":"安庆师范大学","d":"","p":"安徽·安庆","a":""},{"n":"淮北师范大学","d":"","p":"安徽·淮北","a":""},{"n":"黄山学院","d":"","p":"安徽·黄山","a":""},{"n":"皖西学院","d":"","p":"安徽·六安","a":""},{"n":"滁州学院","d":"","p":"安徽·滁州","a":""},{"n":"安徽财经大学","d":"aufe.edu.cn","p":"安徽·蚌埠","a":""},{"n":"宿州学院","d":"","p":"安徽·宿州","a":""},{"n":"巢湖学院","d":"","p":"安徽·合肥","a":""},{"n":"淮南师范学院","d":"","p":"安徽·淮南","a":""},{"n":"铜陵学院","d":"","p":"安徽·铜陵","a":""},{"n":"安徽建筑大学","d":"","p":"安徽·合肥","a":""},{"n":"安徽科技工程大学","d":"","p":"安徽·滁州","a":""},{"n":"合肥大学","d":"","p":"安徽·合肥","a":""},{"n":"蚌埠学院","d":"","p":"安徽·蚌埠","a":""},{"n":"池州学院","d":"","p":"安徽·池州","a":""},{"n":"亳州学院","d":"","p":"安徽·亳州","a":""},{"n":"合肥理工学院","d":"","p":"安徽·合肥","a":""},{"n":"合肥师范学院","d":"","p":"安徽·合肥","a":""},{"n":"安徽艺术学院","d":"","p":"安徽·合肥","a":""},{"n":"安徽职业技术大学","d":"","p":"安徽·合肥","a":""},{"n":"芜湖职业技术大学","d":"","p":"安徽·芜湖","a":""},{"n":"安徽应用技术职业大学","d":"","p":"安徽·芜湖","a":""},{"n":"安徽第二医学院","d":"","p":"安徽·合肥","a":""},{"n":"厦门大学","d":"xmu.edu.cn","p":"福建·厦门","a":"厦大 xmu"},{"n":"华侨大学","d":"hqu.edu.cn","p":"福建·泉州","a":"华大 hqu"},{"n":"福州大学","d":"fzu.edu.cn","p":"福建·福州","a":"福大 fzu"},{"n":"福建理工大学","d":"","p":"福建·福州","a":""},{"n":"福建农林大学","d":"fafu.edu.cn","p":"福建·福州","a":""},{"n":"集美大学","d":"jmu.edu.cn","p":"福建·厦门","a":""},{"n":"福建医科大学","d":"","p":"福建·福州","a":""},{"n":"福建中医药大学","d":"","p":"福建·福州","a":""},{"n":"福建师范大学","d":"fjnu.edu.cn","p":"福建·福州","a":"福师大 fjnu"},{"n":"闽江大学","d":"","p":"福建·福州","a":""},{"n":"武夷学院","d":"","p":"福建·南平","a":""},{"n":"宁德师范学院","d":"","p":"福建·宁德","a":""},{"n":"泉州师范学院","d":"","p":"福建·泉州","a":""},{"n":"闽南师范大学","d":"","p":"福建·漳州","a":""},{"n":"厦门理工学院","d":"","p":"福建·厦门","a":""},{"n":"三明学院","d":"","p":"福建·三明","a":""},{"n":"龙岩学院","d":"","p":"福建·龙岩","a":""},{"n":"福建商学院","d":"","p":"福建·福州","a":""},{"n":"福建警察学院","d":"","p":"福建·福州","a":""},{"n":"莆田学院","d":"","p":"福建·莆田","a":""},{"n":"厦门医学院","d":"","p":"福建·厦门","a":""},{"n":"福建江夏学院","d":"","p":"福建·福州","a":""},{"n":"福建技术师范学院","d":"","p":"福建·福州","a":""},{"n":"黎明职业大学","d":"","p":"福建·泉州","a":""},{"n":"福州职业技术大学","d":"","p":"福建·福州","a":""},{"n":"南昌大学","d":"ncu.edu.cn","p":"江西·南昌","a":"昌大 ncu"},{"n":"华东交通大学","d":"","p":"江西·南昌","a":""},{"n":"东华理工大学","d":"ecut.edu.cn","p":"江西·抚州","a":""},{"n":"南昌航空大学","d":"nchu.edu.cn","p":"江西·南昌","a":""},{"n":"江西理工大学","d":"jxust.edu.cn","p":"江西·赣州","a":""},{"n":"景德镇陶瓷大学","d":"","p":"江西·景德镇","a":""},{"n":"江西农业大学","d":"","p":"江西·南昌","a":""},{"n":"江西中医药大学","d":"","p":"江西·南昌","a":""},{"n":"赣南医科大学","d":"","p":"江西·赣州","a":""},{"n":"江西师范大学","d":"jxnu.edu.cn","p":"江西·南昌","a":"江师大 jxnu"},{"n":"上饶师范学院","d":"","p":"江西·上饶","a":""},{"n":"宜春学院","d":"","p":"江西·宜春","a":""},{"n":"赣南师范大学","d":"","p":"江西·赣州","a":""},{"n":"井冈山大学","d":"","p":"江西·吉安","a":""},{"n":"江西财经大学","d":"jxufe.edu.cn","p":"江西·南昌","a":"江财 jxufe"},{"n":"景德镇学院","d":"","p":"江西·景德镇","a":""},{"n":"萍乡学院","d":"","p":"江西·萍乡","a":""},{"n":"江西科技师范大学","d":"","p":"江西·南昌","a":""},{"n":"江西水利电力大学","d":"","p":"江西·南昌","a":""},{"n":"江西警察学院","d":"","p":"江西·南昌","a":""},{"n":"新余学院","d":"","p":"江西·新余","a":""},{"n":"九江学院","d":"","p":"江西·九江","a":""},{"n":"赣东学院","d":"","p":"江西·抚州","a":""},{"n":"赣南科技学院","d":"","p":"江西·赣州","a":""},{"n":"南昌医学院","d":"","p":"江西·南昌","a":""},{"n":"豫章师范学院","d":"","p":"江西·南昌","a":""},{"n":"南昌师范学院","d":"","p":"江西·南昌","a":""},{"n":"江西职业技术大学","d":"","p":"江西·九江","a":""},{"n":"江西外语外贸职业大学","d":"","p":"江西·南昌","a":""},{"n":"抚州医药学院","d":"","p":"江西·抚州","a":""},{"n":"江西飞行学院","d":"","p":"江西·南昌","a":""},{"n":"山东大学","d":"sdu.edu.cn","p":"山东·济南","a":"山大 sdu"},{"n":"中国海洋大学","d":"ouc.edu.cn","p":"山东·青岛","a":"海大 ouc"},{"n":"山东科技大学","d":"sdust.edu.cn","p":"山东·青岛","a":"山科 sdust"},{"n":"中国石油大学（华东）","d":"","p":"山东·青岛","a":""},{"n":"青岛科技大学","d":"qust.edu.cn","p":"山东·青岛","a":""},{"n":"济南大学","d":"ujn.edu.cn","p":"山东·济南","a":"济大 ujn"},{"n":"青岛理工大学","d":"qtech.edu.cn","p":"山东·青岛","a":""},{"n":"山东建筑大学","d":"","p":"山东·济南","a":""},{"n":"齐鲁工业大学","d":"qlu.edu.cn","p":"山东·济南","a":""},{"n":"山东理工大学","d":"sdut.edu.cn","p":"山东·淄博","a":""},{"n":"山东农业大学","d":"sdau.edu.cn","p":"山东·泰安","a":""},{"n":"青岛农业大学","d":"","p":"山东·青岛","a":""},{"n":"山东第二医科大学","d":"","p":"山东·潍坊","a":""},{"n":"山东第一医科大学","d":"","p":"山东·济南","a":""},{"n":"山东医药大学","d":"","p":"山东·滨州","a":""},{"n":"山东中医药大学","d":"","p":"山东·济南","a":""},{"n":"济宁医学院","d":"","p":"山东·济宁","a":""},{"n":"山东师范大学","d":"sdnu.edu.cn","p":"山东·济南","a":"山师 sdnu"},{"n":"曲阜师范大学","d":"qfnu.edu.cn","p":"山东·济宁","a":""},{"n":"聊城大学","d":"","p":"山东·聊城","a":""},{"n":"德州学院","d":"","p":"山东·德州","a":""},{"n":"山东航空学院","d":"","p":"山东·滨州","a":""},{"n":"鲁东大学","d":"ldu.edu.cn","p":"山东·烟台","a":""},{"n":"临沂大学","d":"","p":"山东·临沂","a":""},{"n":"泰山学院","d":"","p":"山东·泰安","a":""},{"n":"济宁学院","d":"","p":"山东·济宁","a":""},{"n":"菏泽学院","d":"","p":"山东·菏泽","a":""},{"n":"山东财经大学","d":"sdufe.edu.cn","p":"山东·济南","a":""},{"n":"山东体育学院","d":"","p":"山东·济南","a":""},{"n":"山东艺术学院","d":"","p":"山东·济南","a":""},{"n":"枣庄学院","d":"","p":"山东·枣庄","a":""},{"n":"山东工艺美术学院","d":"","p":"山东·济南","a":""},{"n":"青岛大学","d":"qdu.edu.cn","p":"山东·青岛","a":"青大 qdu"},{"n":"烟台大学","d":"ytu.edu.cn","p":"山东·烟台","a":""},{"n":"潍坊学院","d":"","p":"山东·潍坊","a":""},{"n":"山东警察学院","d":"","p":"山东·济南","a":""},{"n":"山东交通学院","d":"","p":"山东·济南","a":""},{"n":"山东工商学院","d":"","p":"山东·烟台","a":""},{"n":"山东女子学院","d":"","p":"山东·济南","a":""},{"n":"山东石油化工学院","d":"","p":"山东·东营","a":""},{"n":"山东政法学院","d":"","p":"山东·济南","a":""},{"n":"齐鲁师范学院","d":"","p":"山东·济南","a":""},{"n":"山东青年政治学院","d":"","p":"山东·济南","a":""},{"n":"山东管理学院","d":"","p":"山东·济南","a":""},{"n":"山东农业工程学院","d":"","p":"山东·济南","a":""},{"n":"山东商业职业技术大学","d":"","p":"山东·济南","a":""},{"n":"日照职业技术大学","d":"","p":"山东·日照","a":""},{"n":"滨州职业技术大学","d":"","p":"山东·滨州","a":""},{"n":"山东科技职业大学","d":"","p":"山东·潍坊","a":""},{"n":"淄博职业技术大学","d":"","p":"山东·淄博","a":""},{"n":"华北水利水电大学","d":"ncwu.edu.cn","p":"河南·郑州","a":""},{"n":"郑州大学","d":"zzu.edu.cn","p":"河南·郑州","a":"郑大 zzu"},{"n":"河南理工大学","d":"hpu.edu.cn","p":"河南·焦作","a":"河理工 hpu"},{"n":"郑州轻工业大学","d":"","p":"河南·郑州","a":""},{"n":"河南工业大学","d":"haut.edu.cn","p":"河南·郑州","a":""},{"n":"河南科技大学","d":"haust.edu.cn","p":"河南·洛阳","a":""},{"n":"中原工学院","d":"","p":"河南·郑州","a":""},{"n":"河南农业大学","d":"henau.edu.cn","p":"河南·郑州","a":""},{"n":"河南科技学院","d":"","p":"河南·新乡","a":""},{"n":"河南牧业经济学院","d":"","p":"河南·郑州","a":""},{"n":"河南中医药大学","d":"","p":"河南·郑州","a":""},{"n":"河南医药大学","d":"","p":"河南·新乡","a":""},{"n":"河南大学","d":"henu.edu.cn","p":"河南·开封","a":"河大 henu"},{"n":"河南师范大学","d":"htu.edu.cn","p":"河南·新乡","a":"河师大 htu"},{"n":"信阳师范大学","d":"","p":"河南·信阳","a":""},{"n":"周口师范学院","d":"","p":"河南·周口","a":""},{"n":"安阳师范学院","d":"","p":"河南·安阳","a":""},{"n":"许昌学院","d":"","p":"河南·许昌","a":""},{"n":"南阳师范学院","d":"","p":"河南·南阳","a":""},{"n":"洛阳师范学院","d":"","p":"河南·洛阳","a":""},{"n":"商丘师范学院","d":"","p":"河南·商丘","a":""},{"n":"河南财经政法大学","d":"","p":"河南·郑州","a":""},{"n":"郑州航空工业管理学院","d":"","p":"河南·郑州","a":""},{"n":"黄淮学院","d":"","p":"河南·驻马店","a":""},{"n":"平顶山学院","d":"","p":"河南·平顶山","a":""},{"n":"郑州工程技术学院","d":"","p":"河南·郑州","a":""},{"n":"洛阳理工学院","d":"","p":"河南·洛阳","a":""},{"n":"新乡学院","d":"","p":"河南·新乡","a":""},{"n":"信阳农林学院","d":"","p":"河南·信阳","a":""},{"n":"河南工学院","d":"","p":"河南·新乡","a":""},{"n":"安阳工学院","d":"","p":"河南·安阳","a":""},{"n":"河南工程学院","d":"","p":"河南·郑州","a":""},{"n":"河南财政金融学院","d":"","p":"河南·郑州","a":""},{"n":"南阳理工学院","d":"","p":"河南·南阳","a":""},{"n":"河南城建学院","d":"","p":"河南·平顶山","a":""},{"n":"河南警察学院","d":"","p":"河南·郑州","a":""},{"n":"郑州警察学院","d":"","p":"河南·郑州","a":""},{"n":"郑州师范学院","d":"","p":"河南·郑州","a":""},{"n":"郑州铁路职业技术大学","d":"","p":"河南·郑州","a":""},{"n":"黄河水利职业技术大学","d":"","p":"河南·开封","a":""},{"n":"河南工业职业技术大学","d":"","p":"河南·南阳","a":""},{"n":"武汉大学","d":"whu.edu.cn","p":"湖北·武汉","a":"武大 whu"},{"n":"华中科技大学","d":"hust.edu.cn","p":"湖北·武汉","a":"华科 hust"},{"n":"武汉科技大学","d":"wust.edu.cn","p":"湖北·武汉","a":""},{"n":"长江大学","d":"yangtzeu.edu.cn","p":"湖北·荆州","a":""},{"n":"武汉工程大学","d":"wit.edu.cn","p":"湖北·武汉","a":""},{"n":"中国地质大学（武汉）","d":"","p":"湖北·武汉","a":""},{"n":"武汉纺织大学","d":"","p":"湖北·武汉","a":""},{"n":"武汉轻工大学","d":"","p":"湖北·武汉","a":""},{"n":"武汉理工大学","d":"whut.edu.cn","p":"湖北·武汉","a":"武理工 whut"},{"n":"湖北工业大学","d":"hbut.edu.cn","p":"湖北·武汉","a":""},{"n":"华中农业大学","d":"hzau.edu.cn","p":"湖北·武汉","a":"华农 hzau"},{"n":"湖北中医药大学","d":"","p":"湖北·武汉","a":""},{"n":"华中师范大学","d":"ccnu.edu.cn","p":"湖北·武汉","a":"华师 ccnu"},{"n":"湖北大学","d":"hubu.edu.cn","p":"湖北·武汉","a":"湖大 hubu"},{"n":"湖北师范大学","d":"","p":"湖北·黄石","a":""},{"n":"黄冈师范学院","d":"","p":"湖北·黄冈","a":""},{"n":"湖北民族大学","d":"","p":"湖北·恩施","a":""},{"n":"汉江师范学院","d":"","p":"湖北·十堰","a":""},{"n":"湖北文理学院","d":"","p":"湖北·襄阳","a":""},{"n":"中南财经政法大学","d":"zuel.edu.cn","p":"湖北·武汉","a":"中南大 zuel"},{"n":"武汉体育学院","d":"","p":"湖北·武汉","a":""},{"n":"湖北美术学院","d":"","p":"湖北·武汉","a":""},{"n":"中南民族大学","d":"","p":"湖北·武汉","a":""},{"n":"湖北汽车工业学院","d":"","p":"湖北·十堰","a":""},{"n":"湖北工程学院","d":"","p":"湖北·孝感","a":""},{"n":"湖北理工学院","d":"","p":"湖北·黄石","a":""},{"n":"湖北科技学院","d":"","p":"湖北·咸宁","a":""},{"n":"湖北医药学院","d":"","p":"湖北·十堰","a":""},{"n":"江汉大学","d":"","p":"湖北·武汉","a":""},{"n":"三峡大学","d":"ctgu.edu.cn","p":"湖北·宜昌","a":""},{"n":"湖北警官学院","d":"","p":"湖北·武汉","a":""},{"n":"荆楚理工学院","d":"","p":"湖北·荆门","a":""},{"n":"武汉音乐学院","d":"","p":"湖北·武汉","a":""},{"n":"湖北经济学院","d":"","p":"湖北·武汉","a":""},{"n":"武汉商学院","d":"","p":"湖北·武汉","a":""},{"n":"湖北第二师范学院","d":"","p":"湖北·武汉","a":""},{"n":"武汉职业技术大学","d":"","p":"湖北·武汉","a":""},{"n":"黄冈职业技术大学","d":"","p":"湖北·黄冈","a":""},{"n":"襄阳职业技术大学","d":"","p":"湖北·襄阳","a":""},{"n":"湖北三峡职业技术大学","d":"","p":"湖北·宜昌","a":""},{"n":"湘潭大学","d":"xtu.edu.cn","p":"湖南·湘潭","a":"湘大 xtu"},{"n":"吉首大学","d":"","p":"湖南·湘西","a":""},{"n":"湖南大学","d":"hnu.edu.cn","p":"湖南·长沙","a":"湖大 hnu"},{"n":"中南大学","d":"csu.edu.cn","p":"湖南·长沙","a":"中南 csu"},{"n":"湖南科技大学","d":"hnust.edu.cn","p":"湖南·湘潭","a":""},{"n":"长沙理工大学","d":"csust.edu.cn","p":"湖南·长沙","a":"长理 csust"},{"n":"湖南农业大学","d":"hunau.edu.cn","p":"湖南·长沙","a":""},{"n":"中南林业科技大学","d":"","p":"湖南·长沙","a":""},{"n":"湖南中医药大学","d":"","p":"湖南·长沙","a":""},{"n":"湖南师范大学","d":"hunnu.edu.cn","p":"湖南·长沙","a":"湖师大 hunnu"},{"n":"湖南理工大学","d":"","p":"湖南·岳阳","a":""},{"n":"湘南学院","d":"","p":"湖南·郴州","a":""},{"n":"衡阳师范学院","d":"","p":"湖南·衡阳","a":""},{"n":"邵阳学院","d":"","p":"湖南·邵阳","a":""},{"n":"怀化学院","d":"","p":"湖南·怀化","a":""},{"n":"湖南文理学院","d":"","p":"湖南·常德","a":""},{"n":"湖南科技学院","d":"","p":"湖南·永州","a":""},{"n":"湖南人文科技学院","d":"","p":"湖南·娄底","a":""},{"n":"湖南工商大学","d":"","p":"湖南·长沙","a":""},{"n":"南华大学","d":"usc.edu.cn","p":"湖南·衡阳","a":""},{"n":"长沙学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南工程学院","d":"","p":"湖南·湘潭","a":""},{"n":"湖南城市学院","d":"","p":"湖南·益阳","a":""},{"n":"湖南工学院","d":"","p":"湖南·衡阳","a":""},{"n":"湖南财政经济学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南警察学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南工业大学","d":"hut.edu.cn","p":"湖南·株洲","a":""},{"n":"湖南女子学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南第一师范学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南医药学院","d":"","p":"湖南·怀化","a":""},{"n":"长沙工业学院","d":"","p":"湖南·长沙","a":""},{"n":"长沙师范学院","d":"","p":"湖南·长沙","a":""},{"n":"湖南化工职业技术大学","d":"","p":"湖南·株洲","a":""},{"n":"湖南工艺美术职业大学","d":"","p":"湖南·益阳","a":""},{"n":"湖南汽车工程职业大学","d":"","p":"湖南·株洲","a":""},{"n":"中山大学","d":"sysu.edu.cn","p":"广东·广州","a":"中大 sysu"},{"n":"暨南大学","d":"jnu.edu.cn","p":"广东·广州","a":"暨大 jnu"},{"n":"汕头大学","d":"stu.edu.cn","p":"广东·汕头","a":""},{"n":"华南理工大学","d":"scut.edu.cn","p":"广东·广州","a":"华工 scut"},{"n":"华南农业大学","d":"scau.edu.cn","p":"广东·广州","a":"华农 scau"},{"n":"广东海洋大学","d":"gdou.edu.cn","p":"广东·湛江","a":""},{"n":"广州医科大学","d":"","p":"广东·广州","a":""},{"n":"广东医科大学","d":"","p":"广东·湛江","a":""},{"n":"广州中医药大学","d":"","p":"广东·广州","a":""},{"n":"广东药科大学","d":"","p":"广东·广州","a":""},{"n":"华南师范大学","d":"scnu.edu.cn","p":"广东·广州","a":"华师 scnu"},{"n":"韶关学院","d":"","p":"广东·韶关","a":""},{"n":"惠州学院","d":"","p":"广东·惠州","a":""},{"n":"韩山师范学院","d":"","p":"广东·潮州","a":""},{"n":"岭南师范学院","d":"","p":"广东·湛江","a":""},{"n":"肇庆学院","d":"","p":"广东·肇庆","a":""},{"n":"嘉应学院","d":"","p":"广东·梅州","a":""},{"n":"广州体育学院","d":"","p":"广东·广州","a":""},{"n":"广州美术学院","d":"","p":"广东·广州","a":""},{"n":"星海音乐学院","d":"","p":"广东·广州","a":""},{"n":"广东技术师范大学","d":"","p":"广东·广州","a":""},{"n":"深圳大学","d":"szu.edu.cn","p":"广东·深圳","a":"深大 szu"},{"n":"广东财经大学","d":"gdufe.edu.cn","p":"广东·广州","a":""},{"n":"广州大学","d":"gzhu.edu.cn","p":"广东·广州","a":"广大 gzhu"},{"n":"广州航海学院","d":"","p":"广东·广州","a":""},{"n":"广东警官学院","d":"","p":"广东·广州","a":""},{"n":"仲恺农业工程学院","d":"","p":"广东·广州","a":""},{"n":"五邑大学","d":"","p":"广东·江门","a":""},{"n":"广东金融学院","d":"","p":"广东·广州","a":""},{"n":"广东石油化工学院","d":"","p":"广东·茂名","a":""},{"n":"东莞理工学院","d":"","p":"广东·东莞","a":""},{"n":"广东工业大学","d":"gdut.edu.cn","p":"广东·广州","a":"广工 gdut"},{"n":"广东外语外贸大学","d":"gdufs.edu.cn","p":"广东·广州","a":""},{"n":"佛山大学","d":"","p":"广东·佛山","a":""},{"n":"南方医科大学","d":"smu.edu.cn","p":"广东·广州","a":""},{"n":"广东第二师范学院","d":"","p":"广东·广州","a":""},{"n":"南方科技大学","d":"sustech.edu.cn","p":"广东·深圳","a":"南科大 sustech"},{"n":"深圳技术大学","d":"sztu.edu.cn","p":"广东·深圳","a":""},{"n":"顺德职业技术大学","d":"","p":"广东·佛山","a":""},{"n":"广东轻工职业技术大学","d":"","p":"广东·广州","a":""},{"n":"深圳职业技术大学","d":"","p":"广东·深圳","a":""},{"n":"广州职业技术大学","d":"","p":"广东·广州","a":""},{"n":"深圳信息职业技术大学","d":"","p":"广东·深圳","a":""},{"n":"肇庆医学院","d":"","p":"广东·肇庆","a":""},{"n":"广西大学","d":"gxu.edu.cn","p":"广西·南宁","a":"西大 gxu"},{"n":"广西科技大学","d":"","p":"广西·柳州","a":""},{"n":"桂林电子科技大学","d":"guet.edu.cn","p":"广西·桂林","a":"桂电 guet"},{"n":"桂林理工大学","d":"glut.edu.cn","p":"广西·桂林","a":""},{"n":"广西医科大学","d":"gxmu.edu.cn","p":"广西·南宁","a":""},{"n":"右江民族医学院","d":"","p":"广西·百色","a":""},{"n":"广西中医药大学","d":"","p":"广西·南宁","a":""},{"n":"桂林医科大学","d":"","p":"广西·桂林","a":""},{"n":"广西师范大学","d":"gxnu.edu.cn","p":"广西·桂林","a":"广师大 gxnu"},{"n":"南宁师范大学","d":"","p":"广西·南宁","a":""},{"n":"广西民族师范学院","d":"","p":"广西·崇左","a":""},{"n":"河池学院","d":"","p":"广西·河池","a":""},{"n":"玉林师范学院","d":"","p":"广西·玉林","a":""},{"n":"广西艺术学院","d":"","p":"广西·南宁","a":""},{"n":"广西民族大学","d":"","p":"广西·南宁","a":""},{"n":"百色学院","d":"","p":"广西·百色","a":""},{"n":"梧州学院","d":"","p":"广西·梧州","a":""},{"n":"广西科技师范学院","d":"","p":"广西·来宾","a":""},{"n":"广西财经学院","d":"","p":"广西·南宁","a":""},{"n":"北部湾大学","d":"","p":"广西·钦州","a":""},{"n":"桂林航天工业学院","d":"","p":"广西·桂林","a":""},{"n":"桂林旅游学院","d":"","p":"广西·桂林","a":""},{"n":"贺州学院","d":"","p":"广西·贺州","a":""},{"n":"广西警察学院","d":"","p":"广西·南宁","a":""},{"n":"广西农业职业技术大学","d":"","p":"广西·南宁","a":""},{"n":"广西工业学院","d":"","p":"广西·北海","a":""},{"n":"广西职业师范学院","d":"","p":"广西·南宁","a":""},{"n":"南宁职业技术大学","d":"","p":"广西·南宁","a":""},{"n":"桂林师范学院","d":"","p":"广西·桂林","a":""},{"n":"广西职业技术大学","d":"","p":"广西·南宁","a":""},{"n":"柳州职业技术大学","d":"","p":"广西·柳州","a":""},{"n":"海南大学","d":"hainanu.edu.cn","p":"海南·海口","a":"海大 hainanu"},{"n":"海南热带海洋学院","d":"","p":"海南·三亚","a":""},{"n":"海南师范大学","d":"","p":"海南·海口","a":""},{"n":"海南医科大学","d":"","p":"海南·海口","a":""},{"n":"琼台师范学院","d":"","p":"海南·海口","a":""},{"n":"海南经贸职业大学","d":"","p":"海南·海口","a":""},{"n":"重庆大学","d":"cqu.edu.cn","p":"重庆","a":"重大 cqu"},{"n":"重庆邮电大学","d":"cqupt.edu.cn","p":"重庆","a":"重邮 cqupt"},{"n":"重庆交通大学","d":"cqjtu.edu.cn","p":"重庆","a":""},{"n":"重庆医科大学","d":"cqmu.edu.cn","p":"重庆","a":"重医 cqmu"},{"n":"西南大学","d":"swu.edu.cn","p":"重庆","a":"西大 swu"},{"n":"重庆师范大学","d":"cqnu.edu.cn","p":"重庆","a":"重师 cqnu"},{"n":"重庆文理学院","d":"","p":"重庆","a":""},{"n":"重庆三峡科技大学","d":"","p":"重庆","a":""},{"n":"长江师范学院","d":"","p":"重庆","a":""},{"n":"四川外国语大学","d":"","p":"重庆","a":""},{"n":"西南政法大学","d":"swupl.edu.cn","p":"重庆","a":"西政 swupl"},{"n":"四川美术学院","d":"","p":"重庆","a":""},{"n":"重庆科技大学","d":"","p":"重庆","a":""},{"n":"重庆理工大学","d":"cqut.edu.cn","p":"重庆","a":""},{"n":"重庆工商大学","d":"ctbu.edu.cn","p":"重庆","a":""},{"n":"重庆警察学院","d":"","p":"重庆","a":""},{"n":"重庆第二师范学院","d":"","p":"重庆","a":""},{"n":"重庆工业职业技术大学","d":"","p":"重庆","a":""},{"n":"重庆电子科技职业大学","d":"","p":"重庆","a":""},{"n":"重庆城市管理职业大学","d":"","p":"重庆","a":""},{"n":"重庆工程职业技术大学","d":"","p":"重庆","a":""},{"n":"四川大学","d":"scu.edu.cn","p":"四川·成都","a":"川大 scu"},{"n":"西南交通大学","d":"swjtu.edu.cn","p":"四川·成都","a":"西南交大 swjtu"},{"n":"电子科技大学","d":"uestc.edu.cn","p":"四川·成都","a":"成电 uestc"},{"n":"西南石油大学","d":"swpu.edu.cn","p":"四川·成都","a":""},{"n":"成都理工大学","d":"cdut.edu.cn","p":"四川·成都","a":"成理 cdut"},{"n":"西南科技大学","d":"swust.edu.cn","p":"四川·绵阳","a":""},{"n":"成都信息工程大学","d":"cuit.edu.cn","p":"四川·成都","a":""},{"n":"四川轻化工大学","d":"","p":"四川·自贡","a":""},{"n":"西华大学","d":"xhu.edu.cn","p":"四川·成都","a":""},{"n":"中国民用航空飞行学院","d":"","p":"四川·德阳","a":""},{"n":"四川农业大学","d":"sicau.edu.cn","p":"四川·雅安","a":"川农 sicau"},{"n":"西昌学院","d":"","p":"四川·凉山","a":""},{"n":"西南医科大学","d":"","p":"四川·泸州","a":""},{"n":"成都中医药大学","d":"","p":"四川·成都","a":""},{"n":"川北医学院","d":"","p":"四川·南充","a":""},{"n":"四川师范大学","d":"sicnu.edu.cn","p":"四川·成都","a":"川师 sicnu"},{"n":"西华师范大学","d":"","p":"四川·南充","a":""},{"n":"绵阳师范学院","d":"","p":"四川·绵阳","a":""},{"n":"内江师范学院","d":"","p":"四川·内江","a":""},{"n":"宜宾学院","d":"","p":"四川·宜宾","a":""},{"n":"四川文理学院","d":"","p":"四川·达州","a":""},{"n":"阿坝师范学院","d":"","p":"四川·阿坝","a":""},{"n":"乐山师范学院","d":"","p":"四川·乐山","a":""},{"n":"西南财经大学","d":"swufe.edu.cn","p":"四川·成都","a":"西财 swufe"},{"n":"成都体育学院","d":"","p":"四川·成都","a":""},{"n":"四川音乐学院","d":"","p":"四川·成都","a":""},{"n":"西南民族大学","d":"","p":"四川·成都","a":""},{"n":"成都大学","d":"","p":"四川·成都","a":""},{"n":"成都工业学院","d":"","p":"四川·成都","a":""},{"n":"攀枝花学院","d":"","p":"四川·攀枝花","a":""},{"n":"四川旅游学院","d":"","p":"四川·成都","a":""},{"n":"四川民族学院","d":"","p":"四川·甘孜","a":""},{"n":"四川警察学院","d":"","p":"四川·泸州","a":""},{"n":"成都医学院","d":"","p":"四川·成都","a":""},{"n":"成都师范学院","d":"","p":"四川·成都","a":""},{"n":"成都轻工职业技术大学","d":"","p":"四川·成都","a":""},{"n":"成都航空职业技术大学","d":"","p":"四川·成都","a":""},{"n":"四川交通职业技术大学","d":"","p":"四川·成都","a":""},{"n":"四川工程职业技术大学","d":"","p":"四川·德阳","a":""},{"n":"四川建筑职业技术大学","d":"","p":"四川·德阳","a":""},{"n":"贵州大学","d":"gzu.edu.cn","p":"贵州·贵阳","a":"贵大 gzu"},{"n":"贵州医科大学","d":"","p":"贵州·贵阳","a":""},{"n":"遵义医科大学","d":"","p":"贵州·遵义","a":""},{"n":"贵州中医药大学","d":"","p":"贵州·贵阳","a":""},{"n":"贵州师范大学","d":"gznu.edu.cn","p":"贵州·贵阳","a":"贵师大 gznu"},{"n":"遵义师范学院","d":"","p":"贵州·遵义","a":""},{"n":"铜仁学院","d":"","p":"贵州·铜仁","a":""},{"n":"兴义民族师范学院","d":"","p":"贵州·黔西南","a":""},{"n":"安顺学院","d":"","p":"贵州·安顺","a":""},{"n":"贵州工程应用技术学院","d":"","p":"贵州·毕节","a":""},{"n":"凯里学院","d":"","p":"贵州·黔东南","a":""},{"n":"黔南民族师范学院","d":"","p":"贵州·黔南","a":""},{"n":"贵州财经大学","d":"","p":"贵州·贵阳","a":""},{"n":"贵州民族大学","d":"","p":"贵州·贵阳","a":""},{"n":"贵阳学院","d":"","p":"贵州·贵阳","a":""},{"n":"六盘水师范学院","d":"","p":"贵州·六盘水","a":""},{"n":"贵州商学院","d":"","p":"贵州·贵阳","a":""},{"n":"贵州警察学院","d":"","p":"贵州·贵阳","a":""},{"n":"贵阳康养职业大学","d":"","p":"贵州·贵阳","a":""},{"n":"贵州师范学院","d":"","p":"贵州·贵阳","a":""},{"n":"贵州理工学院","d":"","p":"贵州·贵阳","a":""},{"n":"贵州交通职业大学","d":"","p":"贵州·贵阳","a":""},{"n":"贵州工业职业技术大学","d":"","p":"贵州·贵阳","a":""},{"n":"铜仁职业技术大学","d":"","p":"贵州·铜仁","a":""},{"n":"贵州轻工职业大学","d":"","p":"贵州·贵阳","a":""},{"n":"云南大学","d":"ynu.edu.cn","p":"云南·昆明","a":"云大 ynu"},{"n":"昆明理工大学","d":"kust.edu.cn","p":"云南·昆明","a":"昆工 kust"},{"n":"云南农业大学","d":"","p":"云南·昆明","a":""},{"n":"西南林业大学","d":"swfu.edu.cn","p":"云南·昆明","a":""},{"n":"昆明医科大学","d":"kmmu.edu.cn","p":"云南·昆明","a":""},{"n":"大理大学","d":"","p":"云南·大理","a":""},{"n":"云南中医药大学","d":"","p":"云南·昆明","a":""},{"n":"云南师范大学","d":"ynnu.edu.cn","p":"云南·昆明","a":"云师 ynnu"},{"n":"昭通学院","d":"","p":"云南·昭通","a":""},{"n":"曲靖师范学院","d":"","p":"云南·曲靖","a":""},{"n":"普洱学院","d":"","p":"云南·普洱","a":""},{"n":"保山学院","d":"","p":"云南·保山","a":""},{"n":"红河学院","d":"","p":"云南·红河","a":""},{"n":"云南财经大学","d":"","p":"云南·昆明","a":""},{"n":"云南艺术学院","d":"","p":"云南·昆明","a":""},{"n":"云南民族大学","d":"","p":"云南·昆明","a":""},{"n":"玉溪师范学院","d":"","p":"云南·玉溪","a":""},{"n":"楚雄师范学院","d":"","p":"云南·楚雄","a":""},{"n":"云南警官学院","d":"","p":"云南·昆明","a":""},{"n":"昆明学院","d":"","p":"云南·昆明","a":""},{"n":"文山学院","d":"","p":"云南·文山","a":""},{"n":"滇西科技师范学院","d":"","p":"云南·临沧","a":""},{"n":"滇西应用技术大学","d":"","p":"云南·大理","a":""},{"n":"昆明冶金职业大学","d":"","p":"云南·昆明","a":""},{"n":"云南交通职业技术大学","d":"","p":"云南·昆明","a":""},{"n":"曲靖健康医学院","d":"","p":"云南·曲靖","a":""},{"n":"丽江师范学院","d":"","p":"云南·丽江","a":""},{"n":"德宏师范学院","d":"","p":"云南·德宏","a":""},{"n":"西藏农牧大学","d":"","p":"西藏·林芝","a":""},{"n":"西藏大学","d":"utibet.edu.cn","p":"西藏·拉萨","a":"藏大 utibet"},{"n":"西藏民族大学","d":"xzmu.edu.cn","p":"陕西·咸阳","a":"西民大 xzmu"},{"n":"西藏藏医药大学","d":"","p":"西藏·拉萨","a":""},{"n":"拉萨师范学院","d":"","p":"西藏·拉萨","a":""},{"n":"西北大学","d":"nwu.edu.cn","p":"陕西·西安","a":"西大 nwu"},{"n":"西安交通大学","d":"xjtu.edu.cn","p":"陕西·西安","a":"西交 xjtu"},{"n":"西北工业大学","d":"nwpu.edu.cn","p":"陕西·西安","a":"西工大 nwpu"},{"n":"西安理工大学","d":"xaut.edu.cn","p":"陕西·西安","a":"西理工 xaut"},{"n":"西安电子科技大学","d":"xidian.edu.cn","p":"陕西·西安","a":"西电 xidian"},{"n":"西安工业大学","d":"xatu.edu.cn","p":"陕西·西安","a":"西工院 xatu"},{"n":"西安建筑科技大学","d":"xauat.edu.cn","p":"陕西·西安","a":"西建大 xauat"},{"n":"西安科技大学","d":"xust.edu.cn","p":"陕西·西安","a":"西科大 xust"},{"n":"西安石油大学","d":"xsyu.edu.cn","p":"陕西·西安","a":"西石大 xsyu"},{"n":"陕西科技大学","d":"sust.edu.cn","p":"陕西·西安","a":"陕科大 sust"},{"n":"西安工程大学","d":"xpu.edu.cn","p":"陕西·西安","a":"西工程 xpu"},{"n":"长安大学","d":"chd.edu.cn","p":"陕西·西安","a":"长大 chd"},{"n":"西北农林科技大学","d":"nwafu.edu.cn","p":"陕西·咸阳","a":"西农 nwafu"},{"n":"陕西中医药大学","d":"sntcm.edu.cn","p":"陕西·咸阳","a":""},{"n":"陕西师范大学","d":"snnu.edu.cn","p":"陕西·西安","a":"陕师大 snnu"},{"n":"延安大学","d":"yau.edu.cn","p":"陕西·延安","a":"延大 yau"},{"n":"陕西理工大学","d":"snut.edu.cn","p":"陕西·汉中","a":"陕理工 snut"},{"n":"宝鸡文理学院","d":"bjwlxy.edu.cn","p":"陕西·宝鸡","a":"宝文理 bjwlxy"},{"n":"咸阳师范学院","d":"xync.edu.cn","p":"陕西·咸阳","a":"咸师 xync"},{"n":"渭南师范学院","d":"wnu.edu.cn","p":"陕西·渭南","a":"渭师 wnu"},{"n":"西安外国语大学","d":"xisu.edu.cn","p":"陕西·西安","a":"西外 xisu"},{"n":"西北政法大学","d":"nwupl.edu.cn","p":"陕西·西安","a":"西法大 nwupl"},{"n":"西安体育学院","d":"xaipe.edu.cn","p":"陕西·西安","a":"西体 xaipe"},{"n":"西安音乐学院","d":"xacom.edu.cn","p":"陕西·西安","a":"西音 xacom"},{"n":"西安美术学院","d":"xafa.edu.cn","p":"陕西·西安","a":"西美 xafa"},{"n":"榆林大学","d":"","p":"陕西·榆林","a":""},{"n":"商洛学院","d":"slxy.cn","p":"陕西·商洛","a":"商洛 slxy"},{"n":"安康学院","d":"aku.edu.cn","p":"陕西·安康","a":"安康 aku"},{"n":"西安财经大学","d":"xaufe.edu.cn","p":"陕西·西安","a":"西财 xaufe"},{"n":"西安邮电大学","d":"xupt.edu.cn","p":"陕西·西安","a":"西邮 xupt"},{"n":"西安航空学院","d":"xaau.edu.cn","p":"陕西·西安","a":""},{"n":"西安医学院","d":"xiyi.edu.cn","p":"陕西·西安","a":"西医 xiyi"},{"n":"陕西学前师范学院","d":"snsy.edu.cn","p":"陕西·西安","a":"陕师院 snsy"},{"n":"陕西工业职业技术大学","d":"sxpi.edu.cn","p":"陕西·咸阳","a":""},{"n":"陕西农林职业技术大学","d":"nwsuaf.edu.cn","p":"陕西·咸阳","a":""},{"n":"陕西警察学院","d":"","p":"陕西·西安","a":""},{"n":"兰州大学","d":"lzu.edu.cn","p":"甘肃·兰州","a":"兰大 lzu"},{"n":"兰州理工大学","d":"lut.edu.cn","p":"甘肃·兰州","a":"兰理工 lut"},{"n":"兰州交通大学","d":"lzjtu.edu.cn","p":"甘肃·兰州","a":"兰交大 lzjtu"},{"n":"甘肃农业大学","d":"","p":"甘肃·兰州","a":""},{"n":"甘肃中医药大学","d":"","p":"甘肃·兰州","a":""},{"n":"西北师范大学","d":"nwnu.edu.cn","p":"甘肃·兰州","a":"西北师大 nwnu"},{"n":"兰州城市学院","d":"","p":"甘肃·兰州","a":""},{"n":"陇东学院","d":"","p":"甘肃·庆阳","a":""},{"n":"天水师范大学","d":"","p":"甘肃·天水","a":""},{"n":"河西学院","d":"","p":"甘肃·张掖","a":""},{"n":"兰州财经大学","d":"","p":"甘肃·兰州","a":""},{"n":"西北民族大学","d":"","p":"甘肃·兰州","a":""},{"n":"甘肃政法大学","d":"","p":"甘肃·兰州","a":""},{"n":"甘肃民族师范学院","d":"","p":"甘肃·甘南","a":""},{"n":"兰州文理学院","d":"","p":"甘肃·兰州","a":""},{"n":"甘肃医学院","d":"","p":"甘肃·平凉","a":""},{"n":"兰州工业学院","d":"","p":"甘肃·兰州","a":""},{"n":"兰州石化职业技术大学","d":"","p":"甘肃·兰州","a":""},{"n":"兰州资源环境职业技术大学","d":"","p":"甘肃·兰州","a":""},{"n":"陇南师范学院","d":"","p":"甘肃·陇南","a":""},{"n":"酒泉职业技术大学","d":"","p":"甘肃·酒泉","a":""},{"n":"甘肃警察学院","d":"","p":"甘肃·兰州","a":""},{"n":"甘肃林业职业技术大学","d":"","p":"甘肃·天水","a":""},{"n":"甘肃工业职业技术大学","d":"","p":"甘肃·天水","a":""},{"n":"武威职业技术大学","d":"","p":"甘肃·武威","a":""},{"n":"青海大学","d":"qhu.edu.cn","p":"青海·西宁","a":"青大 qhu"},{"n":"青海师范大学","d":"","p":"青海·西宁","a":""},{"n":"青海民族大学","d":"","p":"青海·西宁","a":""},{"n":"青海职业技术大学","d":"","p":"青海·西宁","a":""},{"n":"宁夏大学","d":"nxu.edu.cn","p":"宁夏·银川","a":"宁大 nxu"},{"n":"宁夏医科大学","d":"","p":"宁夏·银川","a":""},{"n":"宁夏师范大学","d":"","p":"宁夏·固原","a":""},{"n":"北方民族大学","d":"","p":"宁夏·银川","a":""},{"n":"宁夏职业技术大学","d":"","p":"宁夏·银川","a":""},{"n":"宁夏工商职业技术大学","d":"","p":"宁夏·银川","a":""},{"n":"新疆大学","d":"xju.edu.cn","p":"新疆·乌鲁木齐","a":"新大 xju"},{"n":"塔里木大学","d":"","p":"新疆·阿拉尔","a":""},{"n":"新疆农业大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"石河子大学","d":"shzu.edu.cn","p":"新疆·石河子","a":"石大 shzu"},{"n":"新疆医科大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆师范大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"喀什大学","d":"","p":"新疆·喀什","a":""},{"n":"伊犁师范大学","d":"","p":"新疆·伊犁","a":""},{"n":"新疆财经大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆艺术学院","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆工程学院","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"昌吉学院","d":"","p":"新疆·昌吉","a":""},{"n":"新疆警察学院","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆理工学院","d":"","p":"新疆·阿克苏","a":""},{"n":"新疆第二医学院","d":"","p":"新疆·克拉玛依","a":""},{"n":"新疆科技学院","d":"","p":"新疆·巴音郭楞","a":""},{"n":"新疆政法学院","d":"","p":"新疆·图木舒克","a":""},{"n":"新疆和田学院","d":"","p":"新疆·和田","a":""},{"n":"新疆农业职业技术大学","d":"","p":"新疆·昌吉","a":""},{"n":"乌鲁木齐职业大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆工业职业技术大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"新疆交通职业技术大学","d":"","p":"新疆·乌鲁木齐","a":""},{"n":"石河子职业技术大学","d":"","p":"新疆·石河子","a":""},{"n":"新疆能源铁道职业技术大学","d":"","p":"新疆·哈密","a":""},{"n":"新疆工程职业大学","d":"","p":"新疆·铁门关","a":""},{"n":"空军军医大学","d":"","p":"陕西·西安","a":""},{"n":"重庆中医药学院","d":"","p":"重庆","a":""},{"n":"安徽公安学院","d":"","p":"安徽·合肥","a":""},{"n":"康复大学","d":"","p":"山东·青岛","a":""},{"n":"河南体育学院","d":"","p":"河南·郑州","a":""},{"n":"深圳理工大学","d":"","p":"广东·深圳","a":""},{"n":"青海理工学院","d":"","p":"青海·西宁","a":""},{"n":"新疆工业学院","d":"","p":"新疆·和田","a":""},{"n":"山西医药学院","d":"","p":"山西·吕梁","a":""},{"n":"大湾区大学","d":"","p":"广东·东莞","a":""},{"n":"海南警察学院","d":"","p":"海南·海口","a":""},{"n":"西安戏剧学院","d":"","p":"陕西·西安","a":""},{"n":"新疆理工职业大学","d":"","p":"新疆·喀什","a":""},{"n":"河南信息科技学院","d":"","p":"河南·鹤壁","a":""},{"n":"网络空间安全学院","d":"","p":"湖北·武汉","a":""},{"n":"河南能源化工学院","d":"","p":"河南·濮阳","a":""},{"n":"河南国医学院","d":"","p":"河南·南阳","a":""},{"n":"河南应用工程学院","d":"","p":"河南·三门峡","a":""},{"n":"广安理工学院","d":"","p":"四川·广安","a":""},{"n":"成都美术学院","d":"","p":"四川·资阳","a":""}];

function get_selected_school() {
  try {
    const raw = localStorage.getItem("xz_school_v1");
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && obj.n) return obj;
    }
  } catch {}
  return { n: "西安文理学院", d: "xawl.edu.cn" };
}

function sync_school_ui() {
  const s = get_selected_school();
  const lbl = $("aiSchoolLabel");
  if (lbl) lbl.textContent = s.n;
  const welcomeSub = document.querySelector(".welcome-bubble-head > p, .welcome-card > p");
  if (welcomeSub) {
    if (s.n === "西安文理学院") {
      welcomeSub.textContent = "基于学校正式规章制度与附件模板，为您梳理清晰的办事指南：";
    } else {
      welcomeSub.textContent = `当前已切换至【${s.n}】官网实时检索模式，优先依据该校官网公开文件为您解答：`;
    }
  }
}

function set_selected_school(n, d) {
  try {
    localStorage.setItem("xz_school_v1", JSON.stringify({ n, d: d || "" }));
  } catch {}
  sync_school_ui();
  $("schoolDialog")?.close();
  toast(`已切换检索高校：${n}`);
}

function render_school_list(kw = "") {
  const box = $("schoolList");
  const customBox = $("schoolCustomAction");
  if (!box) return;
  const cur = get_selected_school();
  const q = String(kw || "").trim().toLowerCase();
  const matched = q
    ? PRESET_SCHOOLS.filter(s =>
        s.n.toLowerCase().includes(q) ||
        s.p.toLowerCase().includes(q) ||
        s.a.toLowerCase().includes(q) ||
        s.d.toLowerCase().includes(q)
      )
    : PRESET_SCHOOLS;

  box.innerHTML = matched.slice(0, 120).map(s => {
    const active = cur.n === s.n ? " active" : "";
    return `<button type="button" class="school-item${active}" data-sn="${esc(s.n)}" data-sd="${esc(s.d)}"><span>${esc(s.n)}</span><small>${esc(s.p)}${s.d ? ' · ' + esc(s.d) : ' · 自动匹配官网'}</small></button>`;
  }).join("") || '<div class="empty" style="padding:14px 0">未在内置名录中找到，可点击上方按钮直接使用该校名称检索官网</div>';

  box.querySelectorAll(".school-item").forEach(btn => {
    btn.onclick = () => set_selected_school(btn.dataset.sn, btn.dataset.sd);
  });

  if (customBox) {
    const exact = matched.some(s => s.n === kw.trim());
    if (kw.trim().length >= 2 && !exact) {
      customBox.classList.remove("hide");
      customBox.innerHTML = `<button type="button" id="useCustomSchoolBtn">🔍 直接使用「${esc(kw.trim())}」联网检索官网</button>`;
      $("useCustomSchoolBtn").onclick = () => set_selected_school(kw.trim(), "");
    } else {
      customBox.classList.add("hide");
      customBox.innerHTML = "";
    }
  }
}

$("aiSchoolBtn")?.addEventListener("click", () => {
  const inp = $("schoolSearchInput");
  if (inp) inp.value = "";
  render_school_list("");
  $("schoolDialog")?.showModal();
  setTimeout(() => inp?.focus(), 60);
});
$("closeSchoolDialog")?.addEventListener("click", () => $("schoolDialog")?.close());
$("schoolSearchInput")?.addEventListener("input", e => render_school_list(e.target.value));
sync_school_ui();

/* ---- 回答模式统一滑块（极速 / 智能 / 专家）+ 草稿防丢 ---- */
(function init_ai_preset_controls() {
  const seg = $("aiPresetSeg");
  const modelSel = $("aiModel");
  const effortSel = $("aiEffort");
  const thinkChk = $("aiThinking");
  const PRESETS = {
    fast: { model: "deepseek-flash", effort: "low", thinking: false },
    auto: { model: "deepseek-flash", effort: "high", thinking: true },
    deep: { model: "deepseek-v4-pro", effort: "max", thinking: true }
  };

  function sync_preset_btn(presetKey) {
    seg?.querySelectorAll(".ai-seg-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.preset === presetKey);
    });
  }

  window.sync_ai_preset_from_native = () => {
    if (!modelSel || !thinkChk) return;
    const key = modelSel.value === "deepseek-v4-pro" ? "deep" : (!thinkChk.checked ? "fast" : "auto");
    sync_preset_btn(key);
  };

  function apply_preset(key, persist = true) {
    const cfg = PRESETS[key] || PRESETS.auto;
    if (modelSel) { modelSel.value = cfg.model; modelSel.dispatchEvent(new Event("change", { bubbles: true })); }
    if (effortSel) { effortSel.value = cfg.effort; effortSel.dispatchEvent(new Event("change", { bubbles: true })); }
    if (thinkChk) { thinkChk.checked = !!cfg.thinking; thinkChk.dispatchEvent(new Event("change", { bubbles: true })); }
    sync_preset_btn(key);
    if (persist) {
      try { localStorage.setItem("xz_ai_preset_v1", key); } catch {}
    }
  }

  let savedPreset = "auto";
  try {
    const p = localStorage.getItem("xz_ai_preset_v1");
    if (p && PRESETS[p]) savedPreset = p;
  } catch {}
  apply_preset(savedPreset, false);

  seg?.querySelectorAll(".ai-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.preset || "auto";
      apply_preset(k, true);
    });
  });

  // 提问输入框未发送草稿自动保存（防切换/刷新丢失）
  const qBox = $("question");
  if (qBox) {
    const saveDraft = debounce(epoch => {
      if (epoch !== sessionEpoch) return;
      try {
        const v = qBox.value;
        if (v && v.trim()) localStorage.setItem(chat_draft_key_for(), v);
        else localStorage.removeItem(chat_draft_key_for());
      } catch {}
    }, 220);
    qBox.addEventListener("input", () => saveDraft(sessionEpoch));
  }
})();

/* ---- v50: 全站统一自定义弹窗 (ui_confirm / ui_prompt) 与下拉框 (enhance_selects) ---- */
function ui_confirm(message, opts = {}) {
  return new Promise(resolve => {
    const dlg = $("uiConfirmDialog");
    if (!dlg) return resolve(window.confirm(message));
    $("uiConfirmTitle").textContent = opts.title || "确认操作";
    $("uiConfirmSub").textContent = opts.sub || (opts.danger ? "此操作可能无法撤销，请确认" : "请确认是否继续");
    $("uiConfirmMsg").textContent = message || "";
    const okBtn = $("okUiConfirm");
    okBtn.textContent = opts.okText || (opts.danger ? "确认删除" : "确定");
    okBtn.className = opts.danger ? "danger" : "primary";
    const cancelBtn = $("cancelUiConfirm");
    if (cancelBtn) cancelBtn.textContent = opts.cancelText || "取消";

    let settled = false;
    const done = val => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(val);
    };
    $("closeUiConfirm").onclick = () => done(false);
    $("cancelUiConfirm").onclick = () => done(false);
    okBtn.onclick = () => done(true);
    dlg.oncancel = () => done(false);
    dlg.showModal();
  });
}

function ui_prompt(message, opts = {}) {
  return new Promise(resolve => {
    const dlg = $("uiPromptDialog");
    const form = $("uiPromptForm");
    const inp = $("uiPromptInput");
    if (!dlg || !form || !inp) return resolve(window.prompt(message));

    $("uiPromptTitle").textContent = opts.title || "输入信息";
    $("uiPromptSub").textContent = opts.sub || "填写完成后点击确定";
    $("uiPromptMsg").textContent = message || "";
    inp.type = opts.type || "text";
    inp.placeholder = opts.placeholder || "请输入内容";
    inp.value = opts.defaultValue || "";
    if (opts.minLength) inp.minLength = opts.minLength;
    else inp.removeAttribute("minlength");

    let settled = false;
    const done = val => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(val);
    };
    $("closeUiPrompt").onclick = () => done(null);
    $("cancelUiPrompt").onclick = () => done(null);
    dlg.oncancel = () => done(null);
    form.onsubmit = e => {
      e.preventDefault();
      done(inp.value);
    };
    dlg.showModal();
    setTimeout(() => inp.focus(), 60);
  });
}

function sync_xz_select(sel) {
  const wrap = sel._xzWrap;
  if (!wrap) return;
  const label = wrap.querySelector(".xz-select-val");
  const curOpt = sel.options[sel.selectedIndex] || sel.options[0];
  if (label && curOpt) label.textContent = curOpt.textContent;
  wrap.querySelectorAll(".xz-select-opt").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.val === sel.value);
    const chk = btn.querySelector(".xz-select-check");
    if (chk) chk.style.visibility = btn.dataset.val === sel.value ? "visible" : "hidden";
  });
}

function enhance_selects(root = document) {
  if (!root) return;
  root.querySelectorAll("select:not(.hide):not(.xz-native-select-hidden)").forEach(sel => {
    sel.classList.add("xz-native-select-hidden");
    const wrap = document.createElement("div");
    wrap.className = "xz-select" + (sel.closest(".twocol, form") ? " is-full" : "");
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "xz-select-trigger";
    trigger.disabled = sel.disabled;
    trigger.innerHTML = `<span class="xz-select-val"></span><svg class="xz-select-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;

    const menu = document.createElement("div");
    menu.className = "xz-select-menu";

    const rebuildOptions = () => {
      menu.innerHTML = [...sel.options].map(opt =>
        `<button type="button" class="xz-select-opt" data-val="${esc(opt.value)}"><span>${esc(opt.textContent)}</span><svg class="xz-select-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 9.5 17 19 7.5"/></svg></button>`
      ).join("");
      menu.querySelectorAll(".xz-select-opt").forEach(optBtn => {
        optBtn.onclick = e => {
          e.stopPropagation();
          sel.value = optBtn.dataset.val;
          sync_xz_select(sel);
          wrap.classList.remove("open");
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        };
      });
      sync_xz_select(sel);
    };

    trigger.onclick = e => {
      e.stopPropagation();
      const willOpen = !wrap.classList.contains("open");
      document.querySelectorAll(".xz-select.open").forEach(o => o.classList.remove("open"));
      if (willOpen) {
        const rect = trigger.getBoundingClientRect();
        const above = rect.top - (document.querySelector("main > header")?.getBoundingClientRect().bottom || 0) - 10;
        const below = window.innerHeight - rect.bottom - 80;
        const up = below < 210 && above > below;
        wrap.classList.toggle("drop-up", up);
        menu.style.setProperty("max-height", Math.max(44, Math.min(270, up ? above : below)) + "px", "important");
        wrap.classList.add("open");
      }
    };

    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    sel.parentNode.insertBefore(wrap, sel.nextSibling);
    sel._xzWrap = wrap;
    rebuildOptions();

    sel.addEventListener("change", () => sync_xz_select(sel));
  });
}

document.addEventListener("click", () => {
  document.querySelectorAll(".xz-select.open").forEach(o => o.classList.remove("open"));
});

enhance_selects(document);

// 监听快捷跳转（如首页点击待办卡片会直接改 taskFilter.value），定时或交互时自动同步
document.querySelectorAll("[data-goto-task]").forEach(b => {
  b.addEventListener("click", () => setTimeout(() => {
    const tf = $("taskFilter");
    if (tf) sync_xz_select(tf);
  }, 20));
});

/* ---- v56 / v1.155: 监听 AI 对话条数，开始聊天后自动收起热门提问条释放空间 ---- */
(function init_ai_has_chat_observer() {
  const msgBox = $("messages");
  if (!msgBox) return;
  const sync = () => {
    const hasUserOrAiMsg = msgBox.querySelectorAll(".bubble:not(.welcome-bubble)").length > 0;
    document.body.classList.toggle("ai-has-chat", hasUserOrAiMsg);
  };
  sync();
  new MutationObserver(sync).observe(msgBox, { childList: true });
})();

/* ---- v58: 移动端侧边栏遮罩点击关闭与层级同步 ---- */
(function init_sidebar_backdrop() {
  const sb = $("sidebar");
  const bd = $("sidebarBackdrop");
  if (!sb) return;
  const syncOpen = () => {
    document.body.classList.toggle("sidebar-open", sb.classList.contains("open"));
  };
  new MutationObserver(syncOpen).observe(sb, { attributes: true, attributeFilter: ["class"] });
  bd?.addEventListener("click", () => {
    sb.classList.remove("open");
    syncOpen();
  });
})();

/* ---- v1.001: 电脑端侧边栏收起/展开切换与状态记忆 ---- */
(function init_desktop_sidebar_rail() {
  const KEY = "xz_sidebar_collapsed";
  const btn = $("desktopSidebarToggle");
  try {
    if (localStorage.getItem(KEY) === "1") {
      document.body.classList.add("sidebar-collapsed");
    }
  } catch {}
  btn?.addEventListener("click", () => {
    const collapsed = document.body.classList.toggle("sidebar-collapsed");
    try { localStorage.setItem(KEY, collapsed ? "1" : "0"); } catch {}
  });
})();

/* ---- v1.003 / 方案一恢复：电脑端收起/展开模型配置与热门提问记忆（默认展开、与移动端解耦） ---- */
(function init_desktop_ai_panel_toggle() {
  const KEY = "xz_desktop_ai_panel_collapsed";
  const btn = $("toggleAiConfig");
  const syncBtnState = () => {
    if (!btn) return;
    if (window.innerWidth >= 761) {
      const collapsed = document.body.classList.contains("ai-panel-collapsed");
      btn.classList.toggle("added", !collapsed);
      btn.setAttribute("aria-expanded", String(!collapsed));
      btn.title = collapsed ? "展开模式与热门提问" : "收起模式与热门提问";
    }
  };
  try {
    if (localStorage.getItem(KEY) === "1") {
      document.body.classList.add("ai-panel-collapsed");
    } else {
      document.body.classList.remove("ai-panel-collapsed");
    }
  } catch {
    document.body.classList.remove("ai-panel-collapsed");
  }
  const syncLayout = () => {
    if (innerWidth >= 761) return syncBtnState();
    const open = !!$("aiOptionsBar")?.classList.contains("open");
    btn?.classList.toggle("added",open);
    btn?.setAttribute("aria-expanded",String(open));
    if (btn) btn.title = "模式选项";
  };
  syncLayout();
  matchMedia("(min-width:761px)").addEventListener?.("change",syncLayout);
  const header = document.querySelector("main > header"), form = $("askForm"), group = $("aiHeaderGroup");
  const measure = () => {
    const style = document.documentElement.style;
    if (group) style.setProperty("--ai-tools-height", (getComputedStyle(group).position === "sticky" ? group.offsetHeight : 0)+"px");
    if (header?.offsetHeight) style.setProperty("--app-header-height",header.offsetHeight+"px");
    if (form?.offsetHeight && document.body.classList.contains("on-ai-page")) sync_scroll_btn(true);
    if (form?.offsetHeight) style.setProperty("--chat-reserve", Math.max(0,innerHeight-form.getBoundingClientRect().top+16)+"px");
  };
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(measure);
    [header,form,group].filter(Boolean).forEach(el => observer.observe(el));
  }
  window.visualViewport?.addEventListener("resize",measure);
  window.addEventListener("resize",measure);
  document.addEventListener("scroll", e => {
    if (!e.target.closest?.(".xz-select-menu,#chatSessionsPop")) closeFloatingMenus();
  },{capture:true, passive:true});
  const status = $("aiStatus"), small = $("aiMobileStatus");
  if (status && small) {
    const mirror = () => { small.textContent = status.textContent; small.className = status.className; };
    new MutationObserver(mirror).observe(status,{attributes:true,childList:true,subtree:true,characterData:true});
    mirror();
  }
  btn?.addEventListener("click", () => {
    if (window.innerWidth >= 761) {
      const collapsed = document.body.classList.toggle("ai-panel-collapsed");
      try { localStorage.setItem(KEY, collapsed ? "1" : "0"); } catch {}
      syncBtnState();
      if (!collapsed) {
        requestAnimationFrame(() => window.sync_nav_sliders?.());
        setTimeout(() => window.sync_nav_sliders?.(), 80);
      }
    }
  });
})();

/* ---- v1.007 / v1.107: 全站自定义液态玻璃日历组件 (替换所有静态与动态 <input type="date">) ---- */
(function init_custom_date_pickers() {
  const localTodayStr = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  };

  function enhanceDateInput(inp) {
    if (!inp || inp.dataset.xzDateDone) return;
    inp.dataset.xzDateDone = "1";
    inp.classList.add("xz-native-select-hidden");

    const wrap = document.createElement("div");
    wrap.className = "xz-date-wrap";
    const trig = document.createElement("button");
    trig.type = "button";
    trig.className = "xz-date-trigger";
    const pop = document.createElement("div");
    pop.className = "xz-cal-pop";

    const placeholderText = inp.dataset.placeholder || "选择日期（选填）";
    const noClear = inp.dataset.noClear === "1";

    let viewDate = inp.value ? new Date(inp.value + "T00:00:00") : new Date();
    if (Number.isNaN(viewDate.getTime())) viewDate = new Date();

    const syncText = () => {
      if (inp.value) {
        trig.classList.remove("is-empty");
        trig.innerHTML = `<span>${inp.value}</span><svg class="ico ico-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85"><rect x="3.5" y="4.5" width="17" height="16" rx="2.5"/><path d="M8 2.8v3.4M16 2.8v3.4M3.5 9.5h17"/></svg>`;
      } else {
        trig.classList.add("is-empty");
        trig.innerHTML = `<span>${placeholderText}</span><svg class="ico ico-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85"><rect x="3.5" y="4.5" width="17" height="16" rx="2.5"/><path d="M8 2.8v3.4M16 2.8v3.4M3.5 9.5h17"/></svg>`;
      }
    };

    const positionPop = () => {
      const hostRoot = inp.closest("dialog") || document.body;
      if (pop.parentNode !== hostRoot) hostRoot.appendChild(pop);
      pop.style.position = "fixed";
      pop.style.zIndex = "1100";
      pop.style.right = "auto";
      pop.style.bottom = "auto";
      pop.style.transform = "none";
      pop.style.left = "0px";
      pop.style.top = "0px";
      const tr = trig.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      const vw = window.innerWidth || document.documentElement.clientWidth || 360;
      const vh = window.innerHeight || document.documentElement.clientHeight || 800;
      const safeBottom = vw <= 1000 && hostRoot === document.body ? 82 : 14;
      const safeTop = hostRoot === document.body ? (document.querySelector("main > header")?.getBoundingClientRect().bottom || 0) + 10 : 12;
      pop.style.maxHeight = Math.max(70, vh - safeTop - safeBottom) + "px";
      pop.style.overflowY = "auto";
      const left = Math.max(12, Math.min(vw - pr.width - 12, tr.left));
      let top = tr.bottom + 6;
      if (top + pr.height > vh - safeBottom && tr.top - pr.height - 6 >= safeTop) {
        top = tr.top - pr.height - 6;
      } else if (top + pr.height > vh - safeBottom) {
        top = Math.max(safeTop, vh - pr.height - safeBottom);
      }
      pop.style.left = Math.round(left) + "px";
      pop.style.top = Math.round(top) + "px";
    };

    const triggerPopUpdate = () => {
      document.querySelectorAll(".xz-cal-pop.open").forEach(p => {
        p.classList.remove("open");
        if (p._ownerInp && !p._ownerInp.isConnected) p.remove();
      });
    };
    pop._ownerInp = inp;

    const closePop = () => {
      pop.classList.remove("open");
      if (wrap.isConnected && pop.parentNode !== wrap) wrap.appendChild(pop);
    };

    const renderCal = () => {
      const y = viewDate.getFullYear(), m = viewDate.getMonth();
      const firstDay = new Date(y, m, 1).getDay();
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const todayStr = localTodayStr();
      let cells = ["日", "一", "二", "三", "四", "五", "六"].map(w => `<div class="xz-cal-wd">${w}</div>`).join("");
      for (let i = 0; i < firstDay; i++) cells += `<div></div>`;
      for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const cls = ["xz-cal-day", inp.value === ds ? "selected" : "", ds === todayStr ? "today" : ""].filter(Boolean).join(" ");
        cells += `<button type="button" class="${cls}" data-ds="${ds}">${d}</button>`;
      }
      pop.innerHTML = `
        <div class="xz-cal-head">
          <div class="xz-cal-nav-group">
            <button type="button" data-cal-prev-year title="上一年">«</button>
            <button type="button" data-cal-prev title="上一月">‹</button>
          </div>
          <span>${y} 年 ${m + 1} 月</span>
          <div class="xz-cal-nav-group">
            <button type="button" data-cal-next title="下一月">›</button>
            <button type="button" data-cal-next-year title="下一年">»</button>
          </div>
        </div>
        <div class="xz-cal-grid">${cells}</div>
        <div class="xz-cal-foot">
          ${noClear ? `<span></span>` : `<button type="button" data-cal-clear>清空</button>`}
          <button type="button" data-cal-today>今天</button>
        </div>`;

      pop.querySelector("[data-cal-prev-year]").onclick = e => { e.stopPropagation(); viewDate = new Date(y - 1, m, 1); renderCal(); };
      pop.querySelector("[data-cal-prev]").onclick = e => { e.stopPropagation(); viewDate = new Date(y, m - 1, 1); renderCal(); };
      pop.querySelector("[data-cal-next]").onclick = e => { e.stopPropagation(); viewDate = new Date(y, m + 1, 1); renderCal(); };
      pop.querySelector("[data-cal-next-year]").onclick = e => { e.stopPropagation(); viewDate = new Date(y + 1, m, 1); renderCal(); };
      const clrBtn = pop.querySelector("[data-cal-clear]");
      if (clrBtn) {
        clrBtn.onclick = e => { e.stopPropagation(); inp.value = ""; syncText(); closePop(); inp.dispatchEvent(new Event("change", { bubbles: true })); };
      }
      pop.querySelector("[data-cal-today]").onclick = e => { e.stopPropagation(); inp.value = todayStr; syncText(); closePop(); inp.dispatchEvent(new Event("change", { bubbles: true })); };
      pop.querySelectorAll("[data-ds]").forEach(b => {
        b.onclick = e => {
          e.stopPropagation();
          inp.value = b.dataset.ds;
          syncText();
          closePop();
          inp.dispatchEvent(new Event("change", { bubbles: true }));
        };
      });
    };

    trig.onclick = e => {
      e.stopPropagation();
      const willOpen = !pop.classList.contains("open");
      triggerPopUpdate();
      if (willOpen) {
        if (inp.value) {
          const parsed = new Date(inp.value + "T00:00:00");
          if (!Number.isNaN(parsed.getTime())) viewDate = parsed;
        }
        renderCal();
        pop.classList.add("open");
        positionPop();
      } else {
        closePop();
      }
    };

    pop.addEventListener("click", e => e.stopPropagation());
    inp.addEventListener("change", syncText);
    wrap.appendChild(trig);
    wrap.appendChild(pop);
    inp.parentNode.insertBefore(wrap, inp.nextSibling);
    syncText();
  }

  window.enhance_date_pickers = (root = document) => {
    document.querySelectorAll("body > .xz-cal-pop").forEach(p => {
      if (p._ownerInp && !p._ownerInp.isConnected) p.remove();
    });
    const scope = root && typeof root.querySelectorAll === "function" ? root : document;
    scope.querySelectorAll('input[type="date"]').forEach(enhanceDateInput);
  };

  window.enhance_date_pickers(document);

  let scanQueued = false;
  if (typeof MutationObserver === "function" && document.body) {
    new MutationObserver(() => {
      if (scanQueued) return;
      scanQueued = true;
      queueMicrotask(() => {
        scanQueued = false;
        window.enhance_date_pickers(document);
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  window.close_all_date_pickers = () => {
    document.querySelectorAll(".xz-cal-pop.open").forEach(p => p.classList.remove("open"));
  };
  document.addEventListener("click", window.close_all_date_pickers);
  window.addEventListener("resize", window.close_all_date_pickers, { passive: true });
  window.addEventListener("scroll", e => {
    if (e.target && e.target.closest && e.target.closest(".xz-cal-pop")) return;
    window.close_all_date_pickers();
  }, { passive: true });
})();

/* ---- v1.009: 移动端阅读器顶部纯符号按钮联动 ---- */
(function init_mobile_doc_top_actions() {
  $("copyDocTextBtnTop")?.addEventListener("click", () => $("copyDocTextBtn")?.click());
  $("askAiDocBtnTop")?.addEventListener("click", () => $("askAiDocBtn")?.click());
  const footUrl = $("docDialogUrl");
  const topUrl = $("docDialogUrlTop");
  if (footUrl && topUrl) {
    new MutationObserver(() => {
      topUrl.href = footUrl.href || "#";
      topUrl.classList.toggle("hide", footUrl.classList.contains("hide"));
    }).observe(footUrl, { attributes: true, attributeFilter: ["href", "class"] });
  }
})();

/* ---- v1.010: 手机端极简阅读器交互（Aa/⋯浮层、滚动标题同步、回到顶部） ---- */
(function init_mobile_doc_v1010() {
  const aaBtn = $("docMobileAaBtn");
  const moreBtn = $("docMobileMoreBtn");
  const aaPop = $("docMobileAaPop");
  const morePop = $("docMobileMorePop");

  const closePops = () => {
    aaPop?.classList.remove("open");
    morePop?.classList.remove("open");
  };

  aaBtn?.addEventListener("click", e => {
    e.stopPropagation();
    const willOpen = !aaPop?.classList.contains("open");
    closePops();
    if (willOpen) aaPop?.classList.add("open");
  });

  moreBtn?.addEventListener("click", e => {
    e.stopPropagation();
    const willOpen = !morePop?.classList.contains("open");
    closePops();
    if (willOpen) morePop?.classList.add("open");
  });

  document.addEventListener("click", closePops);
  $("docMobileClose")?.addEventListener("click", () => { closePops(); $("closeDocDialog")?.click(); });
  $("docMobileAiBtn")?.addEventListener("click", () => { closePops(); $("askAiDocBtn")?.click(); });
  $("docMobileOutlineBtn")?.addEventListener("click", () => { closePops(); $("docOutlineToggle")?.click(); });
  $("docMobileCopyBtn")?.addEventListener("click", () => { closePops(); $("copyDocTextBtn")?.click(); });

  document.querySelectorAll("[data-m-font]").forEach(b => {
    b.addEventListener("click", e => {
      e.stopPropagation();
      const target = document.querySelector(`.doc-font-group button[data-font="${b.dataset.mFont}"]`);
      target?.click();
    });
  });

  // 同步官网原文链接 & 标题/标签到滚动区顶部
  const footUrl = $("docDialogUrl");
  const mUrl = $("docMobileUrlBtn");
  if (footUrl && mUrl) {
    new MutationObserver(() => {
      mUrl.href = footUrl.href || "#";
      mUrl.classList.toggle("hide", footUrl.classList.contains("hide"));
    }).observe(footUrl, { attributes: true, attributeFilter: ["href", "class"] });
  }

  const syncHero = () => {
    const titleEl = $("docDialogTitle");
    const mTitle = $("docMobileHeroTitle");
    const mMeta = $("docMobileHeroMeta");
    const badges = document.querySelector("#docDialog .doc-dialog-badges");
    if (titleEl && mTitle) mTitle.textContent = titleEl.textContent || "";
    if (badges && mMeta) mMeta.innerHTML = badges.innerHTML;
  };
  const titleEl = $("docDialogTitle");
  if (titleEl) {
    new MutationObserver(syncHero).observe(titleEl, { childList: true, characterData: true, subtree: true });
  }

  // 回到顶部按钮
  const sc = $("docReaderScroll");
  const backTop = $("docBackTopBtn");
  if (sc && backTop) {
    sc.addEventListener("scroll", () => {
      backTop.classList.toggle("show", sc.scrollTop > 260);
    }, { passive: true });
    backTop.addEventListener("click", () => sc.scrollTo({ top: 0, behavior: "smooth" }));
  }
})();



// ==================== 超级课表模块（v1.036） ====================
const SCHED_TIMES = {
  winter: {
    label: "秋冬季作息",
    range: "10月1日 – 4月30日",
    rows: [
      { n: "预备", t: "07:50" },
      { n: "第一节", t: "08:00 – 08:50" },
      { n: "第二节", t: "09:00 – 09:50" },
      { n: "课间操", t: "09:50 – 10:10", br: true },
      { n: "第三节", t: "10:10 – 11:00" },
      { n: "第四节", t: "11:10 – 12:00" },
      { n: "午餐午休", t: "12:00 – 13:50", br: true },
      { n: "预备", t: "13:50", br: true },
      { n: "第五节", t: "14:00 – 14:50" },
      { n: "第六节", t: "15:00 – 15:50" },
      { n: "课间操", t: "15:50 – 16:10", br: true },
      { n: "第七节", t: "16:10 – 17:00" },
      { n: "第八节", t: "17:10 – 18:00" },
      { n: "晚餐", t: "18:00 – 19:00", br: true },
      { n: "第九节", t: "19:00 – 19:50" },
      { n: "第十节", t: "20:00 – 20:50" },
      { n: "熄灯", t: "22:00", br: true }
    ],
    periods: [
      { n: 1, s: "08:00", e: "08:50" }, { n: 2, s: "09:00", e: "09:50" },
      { n: 3, s: "10:10", e: "11:00" }, { n: 4, s: "11:10", e: "12:00" },
      { n: 5, s: "14:00", e: "14:50" }, { n: 6, s: "15:00", e: "15:50" },
      { n: 7, s: "16:10", e: "17:00" }, { n: 8, s: "17:10", e: "18:00" },
      { n: 9, s: "19:00", e: "19:50" }, { n: 10, s: "20:00", e: "20:50" }
    ]
  },
  summer: {
    label: "春夏季作息",
    range: "5月1日 – 9月30日",
    rows: [
      { n: "预备", t: "07:50" },
      { n: "第一节", t: "08:00 – 08:50" },
      { n: "第二节", t: "09:00 – 09:50" },
      { n: "课间操", t: "09:50 – 10:10", br: true },
      { n: "第三节", t: "10:10 – 11:00" },
      { n: "第四节", t: "11:10 – 12:00" },
      { n: "午餐午休", t: "12:00 – 14:20", br: true },
      { n: "预备", t: "14:20", br: true },
      { n: "第五节", t: "14:30 – 15:20" },
      { n: "第六节", t: "15:30 – 16:20" },
      { n: "课间操", t: "16:20 – 16:40", br: true },
      { n: "第七节", t: "16:40 – 17:30" },
      { n: "第八节", t: "17:40 – 18:30" },
      { n: "晚餐", t: "18:30 – 19:30", br: true },
      { n: "第九节", t: "19:30 – 20:20" },
      { n: "第十节", t: "20:30 – 21:20" },
      { n: "熄灯", t: "22:30", br: true }
    ],
    periods: [
      { n: 1, s: "08:00", e: "08:50" }, { n: 2, s: "09:00", e: "09:50" },
      { n: 3, s: "10:10", e: "11:00" }, { n: 4, s: "11:10", e: "12:00" },
      { n: 5, s: "14:30", e: "15:20" }, { n: 6, s: "15:30", e: "16:20" },
      { n: 7, s: "16:40", e: "17:30" }, { n: 8, s: "17:40", e: "18:30" },
      { n: 9, s: "19:30", e: "20:20" }, { n: 10, s: "20:30", e: "21:20" }
    ]
  }
};

const SCHED_TYPE_COLOR = {
  "理论": "var(--sc-theory, #2563eb)",
  "实验": "var(--sc-lab, #10b981)",
  "上机": "var(--sc-pc, #f59e0b)",
  "线上": "var(--sc-online, #06b6d4)",
  "体育": "var(--sc-sport, #ef4444)",
  "其他": "var(--sc-other, #7c3aed)"
};
const SCHED_DAY_NAMES = ["", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];
const SCHED_DAY_SHORT = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const SCHED_BLOCKS = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]];

const schedState = {
  startDate: "2026-08-31",
  totalWeeks: 18,
  courses: [],
  selectedWeek: 1,
  selectedDay: 1,
  mobTab: "today",
  editingIdx: -1,
  bound: false,
  saveTimer: null,
  syncAbortCtrl: null,
  dirty: false,
  lastMin: -1,
  isScrolling: false,
  scrollTimer: null
};

let schedSyncSeq = 0;

function reset_schedule_session() {
  ++schedSyncSeq;
  schedState.version = null;
  clearTimeout(schedState.saveTimer);
  clearTimeout(schedState.scrollTimer);
  schedState.syncAbortCtrl?.abort();
  Object.assign(schedState, {
    startDate: "2026-08-31", totalWeeks: 18, courses: [], selectedWeek: 1, selectedDay: 1,
    mobTab: "today", editingIdx: -1, saveTimer: null, syncAbortCtrl: null, dirty: false,
    lastMin: -1, isScrolling: false, scrollTimer: null
  });
}

function schedEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function schedPad(n) { return n < 10 ? "0" + n : "" + n; }
function schedToMin(t) {
  const parts = String(t || "0:0").split(":").map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
}
function schedFmtDate(d) {
  return d.getFullYear() + "-" + schedPad(d.getMonth() + 1) + "-" + schedPad(d.getDate());
}
function schedFmtShort(d) { return (d.getMonth() + 1) + "月" + d.getDate() + "日"; }
function schedStartOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function schedAddDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function schedParseDate(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ""))
    ? new Date(str + "T00:00:00")
    : new Date("2026-08-31T00:00:00");
}
function schedGetWeekNumber(date, startStr) {
  const s = schedStartOfDay(schedParseDate(startStr));
  const diff = Math.round((schedStartOfDay(date) - s) / 86400000);
  return diff < 0 ? 0 : Math.floor(diff / 7) + 1;
}
function schedGetDateOf(weekNo, dayOfWeek, startStr) {
  return schedAddDays(schedParseDate(startStr), (weekNo - 1) * 7 + (dayOfWeek - 1));
}
function schedGetSeason(date) {
  const m = date.getMonth() + 1;
  return (m >= 5 && m <= 9) ? "summer" : "winter";
}
function schedSeasonHtml(seasonKey, short) {
  const isW = seasonKey === "winter";
  const ico = isW ? "#i-snowflake" : "#i-sun";
  const txt = short ? (isW ? "秋冬季" : "春夏季") : SCHED_TIMES[seasonKey].label;
  return `<svg class="ico" aria-hidden="true"><use href="${ico}"/></svg><span>${txt}</span>`;
}
function schedParseWeeks(str) {
  const set = new Set();
  if (!str) return set;
  for (let p of String(str).split(/[,，、]/)) {
    p = p.trim();
    if (!p) continue;
    let m;
    if ((m = p.match(/^(\d+)\s*[-–~]\s*(\d+)\s*[（(]\s*单\s*[）)]$/))) {
      for (let w = +m[1]; w <= +m[2]; w++) if (w % 2 === 1) set.add(w);
    } else if ((m = p.match(/^(\d+)\s*[-–~]\s*(\d+)\s*[（(]\s*双\s*[）)]$/))) {
      for (let w = +m[1]; w <= +m[2]; w++) if (w % 2 === 0) set.add(w);
    } else if ((m = p.match(/^(\d+)\s*[-–~]\s*(\d+)$/))) {
      for (let w = +m[1]; w <= +m[2]; w++) set.add(w);
    } else if (/^\d+$/.test(p)) {
      set.add(+p);
    }
  }
  return set;
}
function schedCacheKey() {
  return "xz_sched_v1_" + (me?.id || "guest");
}
function schedSetSyncLabel(text, saving) {
  const el = $("schedSyncBadge");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("is-saving", !!saving);
}
function schedPayload() {
  return { start_date:schedState.startDate, total_weeks:schedState.totalWeeks,
    courses:schedState.courses, base_updated_at:schedState.version ?? null };
}
function schedSaveLocal() {
  try {
    localStorage.setItem(schedCacheKey(),JSON.stringify({...schedPayload(),dirty:schedState.dirty}));
    return true;
  } catch { return false; }
}
function schedQueueSync() {
  ++schedSyncSeq;
  schedState.dirty = true;
  if (!schedSaveLocal()) toast("本地空间不足，课表同步前请勿关闭页面");
  clearTimeout(schedState.saveTimer);
  schedSetSyncLabel("正在同步…",true);
  schedState.saveTimer = setTimeout(syncSchedule,450);
}
async function syncSchedule() {
  schedState.saveTimer = null;
  if (!token || !schedState.dirty || schedState.syncAbortCtrl) return;
  if (schedState.version == null) return load_schedule();
  const seq = schedSyncSeq;
  const ctrl = schedState.syncAbortCtrl = new AbortController();
  try {
    const result = await api("/schedule",{method:"PUT",signal:ctrl.signal,body:JSON.stringify(schedPayload())});
    if (ctrl.signal.aborted) return;
    schedState.version = result.updated_at;
    if (seq === schedSyncSeq && result.count === schedState.courses.length) {
      schedState.dirty = false;
      schedSetSyncLabel("已同步云端",false);
    } else if (seq === schedSyncSeq) { schedSetSyncLabel("部分未同步",false); toast(`有 ${schedState.courses.length-result.count} 条课程未通过校验，已保留本地编辑`); }
    schedSaveLocal();
  } catch (err) {
    if (ctrl.signal.aborted) return;
    if (err.status === 409) {
      schedState.syncAbortCtrl = null;
      return load_schedule();
    }
    const msg = schedSaveLocal() ? "课表仅保存在本机，联网后重试" : "课表保存失败，请勿关闭页面";
    schedSetSyncLabel(msg,false);
    toast(msg);
  } finally {
    if (schedState.syncAbortCtrl === ctrl) {
      schedState.syncAbortCtrl = null;
      if (seq !== schedSyncSeq && !schedState.saveTimer) void syncSchedule();
    }
  }
}
window.addEventListener("online",()=>{ if (me && schedState.dirty) void load_schedule(); });
let scheduleLoadId = 0;
async function load_schedule() {
  bind_schedule_events();
  if (schedState.syncAbortCtrl) return;
  const id = ++scheduleLoadId, seq = schedSyncSeq;
  const stale = () => id !== scheduleLoadId || seq !== schedSyncSeq || schedState.syncAbortCtrl;
  function apply(d) {
    schedState.startDate = d.start_date || schedState.startDate;
    schedState.totalWeeks = Number(d.total_weeks) || 18;
    schedState.courses = d.courses;
  }
  try {
    const d = !schedState.dirty && JSON.parse(localStorage.getItem(schedCacheKey()) || "null");
    if (Array.isArray(d?.courses)) {
      apply(d);
      schedState.version = d.base_updated_at ?? null;
      schedState.dirty = !!d.dirty;
    }
  } catch {}
  try {
    const remote = await api("/schedule");
    if (stale() || !Array.isArray(remote?.courses)) return;
    const version = remote.updated_at || "";
    let conflict = false;
    if (schedState.dirty && (schedState.version ?? "") !== version) {
      const same = remote.start_date === schedState.startDate && remote.total_weeks === schedState.totalWeeks
        && JSON.stringify(remote.courses) === JSON.stringify(schedState.courses);
      if (same) schedState.dirty = false;
      else if (confirm("云端课表已变更。确定用本机课表覆盖云端吗？取消将保留两份，暂不同步。")) {
        schedState.version = version;
      } else if (confirm("改用云端课表并放弃本机未同步修改吗？取消将继续保留两份。")) {
        schedState.dirty = false;
      } else {
        schedSetSyncLabel("版本冲突，保留本机编辑",false);
        conflict = true;
      }
    }
    if (!conflict) schedState.version = version;
    if (schedState.dirty) { if (!conflict) schedQueueSync(); }
    else {
      apply(remote);
      schedSaveLocal();
      schedSetSyncLabel("已同步云端", false);
    }
  } catch {
    if (stale()) return;
    schedSetSyncLabel(schedState.dirty ? "本机修改待同步" : "离线缓存",false);
  }

  const now = new Date();
  const w = schedGetWeekNumber(now, schedState.startDate);
  schedState.selectedWeek = Math.max(1, Math.min(schedState.totalWeeks, w || 1));
  schedState.selectedDay = now.getDay() || 7;
  render_home_schedule_strip();
  if (cur_page === "schedule") render_schedule_all();
}

function schedCoursesOfDay(weekNo, day) {
  return schedState.courses
    .map((c, i) => ({ ...c, _idx: i }))
    .filter(c => Number(c.day) === day && schedParseWeeks(c.weeks).has(weekNo))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

function schedBuildHeroHtml(now, dayCourses, weekNo, day, isToday) {
  const tagText = `第 ${weekNo} 周 · ${SCHED_DAY_NAMES[day]}`;
  const targetDate = schedGetDateOf(weekNo, day, schedState.startDate);
  const periods = SCHED_TIMES[schedGetSeason(targetDate)].periods;

  if (!dayCourses.length) {
    return {
      empty: true,
      html: `<div class="sched-hero-tag"><span class="dot"></span>${tagText}</div>
        <h3 class="sched-hero-title">${isToday ? "今天没有安排课程" : "这一天没有安排课程"}</h3>
        <div class="sched-hero-meta"><span><svg class="ico" aria-hidden="true"><use href="#i-calendar"/></svg>${schedState.courses.length ? "适合自习、阅读或适当运动" : "点击“添加课程”录入你的课表"}</span></div>`
    };
  }

  if (!isToday) {
    const first = dayCourses[0];
    const s = periods.find(p => p.n === Number(first.start));
    const e = periods.find(p => p.n === Number(first.end));
    return {
      empty: false,
      html: `<div class="sched-hero-tag"><span class="dot"></span>${tagText}</div>
        <h3 class="sched-hero-title">${schedEsc(first.name)}</h3>
        <div class="sched-hero-meta">
          <span><svg class="ico" aria-hidden="true"><use href="#i-user"/></svg>${schedEsc(first.teacher || "未填教师")}</span>
          <span><svg class="ico" aria-hidden="true"><use href="#i-map-pin"/></svg>${schedEsc(first.room || "未填地点")}</span>
        </div>
        <div class="sched-hero-count">
          <span class="unit">当日共 ${dayCourses.length} 门课程</span>
          ${s && e ? `<span class="sched-hero-endtime"><svg class="ico" aria-hidden="true"><use href="#i-clock"/></svg>首节 ${s.s} – ${e.e}</span>` : ""}
        </div>`
    };
  }

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items = [];
  for (const c of dayCourses) {
    const s = periods.find(p => p.n === Number(c.start));
    const e = periods.find(p => p.n === Number(c.end));
    if (s && e) items.push({ c, sMin: schedToMin(s.s), eMin: schedToMin(e.e), sText: s.s, eText: e.e });
  }
  items.sort((a, b) => a.sMin - b.sMin);
  let cur = null, next = null;
  for (const it of items) {
    if (nowMin >= it.sMin && nowMin < it.eMin) { cur = it; break; }
    if (nowMin < it.sMin && !next) next = it;
  }

  if (cur) {
    const pct = Math.min(100, Math.max(2, ((nowMin - cur.sMin) / (cur.eMin - cur.sMin)) * 100)).toFixed(1);
    return {
      empty: false,
      html: `<div class="sched-hero-tag"><span class="dot"></span>正在上课 · ${tagText}</div>
        <h3 class="sched-hero-title">${schedEsc(cur.c.name)}</h3>
        <div class="sched-hero-meta">
          <span><svg class="ico" aria-hidden="true"><use href="#i-user"/></svg>${schedEsc(cur.c.teacher || "—")}</span>
          <span><svg class="ico" aria-hidden="true"><use href="#i-map-pin"/></svg>${schedEsc(cur.c.room || "—")}</span>
        </div>
        <div class="sched-hero-count">
          <span class="num">${cur.eMin - nowMin}</span>
          <span class="unit">分钟后下课</span>
          <span class="sched-hero-endtime"><svg class="ico" aria-hidden="true"><use href="#i-clock"/></svg>${cur.eText} 下课</span>
        </div>
        <div class="sched-hero-progress"><i style="width:${pct}%"></i></div>`
    };
  }

  if (next) {
    return {
      empty: false,
      html: `<div class="sched-hero-tag"><span class="dot"></span>下一节 · ${tagText}</div>
        <h3 class="sched-hero-title">${schedEsc(next.c.name)}</h3>
        <div class="sched-hero-meta">
          <span><svg class="ico" aria-hidden="true"><use href="#i-user"/></svg>${schedEsc(next.c.teacher || "—")}</span>
          <span><svg class="ico" aria-hidden="true"><use href="#i-map-pin"/></svg>${schedEsc(next.c.room || "—")}</span>
        </div>
        <div class="sched-hero-count">
          <span class="num">${next.sMin - nowMin}</span>
          <span class="unit">分钟后上课</span>
          <span class="sched-hero-endtime"><svg class="ico" aria-hidden="true"><use href="#i-clock"/></svg>${next.sText} – ${next.eText}</span>
        </div>`
    };
  }

  return {
    empty: false,
    html: `<div class="sched-hero-tag"><span class="dot"></span>${tagText}</div>
      <h3 class="sched-hero-title">今日课程已全部结束</h3>
      <div class="sched-hero-meta"><span><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg>今日共完成 ${items.length} 门课程，好好休息</span></div>`
  };
}

function schedBuildTimelineNodes(courses, now, weekNo, day, isToday) {
  if (!courses.length) {
    const emptyHint = !schedState.courses.length
      ? `<div class="sched-empty-actions">
           <button type="button" class="sched-btn-primary" data-empty-act="add"><svg class="ico" aria-hidden="true"><use href="#i-plus"/></svg><span>添加第一门课</span></button>
           <button type="button" class="sched-btn-ghost" data-empty-act="img"><svg class="ico ico-star" aria-hidden="true"><use href="#i-ai-brand"/></svg><span>AI 导课表</span></button>
         </div>`
      : `<div style="font-size:12px;opacity:.8">可以去自习或点击上方“+”添加课程</div>`;
    return `<div class="sched-empty-box">
      <svg class="ico-big" aria-hidden="true"><use href="#i-calendar"/></svg>
      <div>${isToday ? "今天" : "这一天"}暂无课程安排</div>
      ${emptyHint}
    </div>`;
  }
  const periods = SCHED_TIMES[schedGetSeason(schedGetDateOf(weekNo, day, schedState.startDate))].periods;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  let html = "";
  for (const c of courses) {
    const s = periods.find(p => p.n === Number(c.start));
    const e = periods.find(p => p.n === Number(c.end));
    if (!s || !e) continue;
    const sMin = schedToMin(s.s), eMin = schedToMin(e.e);
    let cls = "sched-lesson";
    if (isToday) {
      if (nowMin >= sMin && nowMin < eMin) cls += " active";
      else if (nowMin >= eMin) cls += " past";
    }
    const color = SCHED_TYPE_COLOR[c.type] || SCHED_TYPE_COLOR["理论"];
    html += `<div class="${cls}" data-edit-idx="${c._idx}">
      <div class="sched-lesson-time"><span class="t">${s.s}</span><span class="p"><b>下课</b>${e.e}</span></div>
      <div class="sched-lesson-bar" data-type="${schedEsc(c.type || "理论")}" style="background:${color}"></div>
      <div class="sched-lesson-body">
        <div class="sched-lesson-name">${schedEsc(c.name)}<span class="sched-badge" data-type="${schedEsc(c.type || "理论")}" style="background:${color}">${schedEsc(c.type || "理论")}</span></div>
        <div class="sched-lesson-info">
          ${c.room ? `<span><svg class="ico" aria-hidden="true"><use href="#i-map-pin"/></svg>${schedEsc(c.room)}</span>` : ""}
          ${c.teacher ? `<span><svg class="ico" aria-hidden="true"><use href="#i-user"/></svg>${schedEsc(c.teacher)}</span>` : ""}
          <span><svg class="ico" aria-hidden="true"><use href="#i-calendar"/></svg>${schedEsc(c.weeks)} 周</span>
        </div>
      </div>
    </div>`;
  }
  return html;
}

function render_schedule_desktop(now) {
  const weekNo = schedState.selectedWeek;
  const day = schedState.selectedDay;
  const todayWeek = schedGetWeekNumber(now, schedState.startDate);
  const todayDay = now.getDay() || 7;
  const monday = schedGetDateOf(weekNo, 1, schedState.startDate);
  const sunday = schedGetDateOf(weekNo, 7, schedState.startDate);
  const season = schedGetSeason(schedAddDays(monday, 3));
  const periods = SCHED_TIMES[season].periods;

  const rng = $("schedDesktopRange");
  if (rng) rng.textContent = `第 ${weekNo} 周 · ${schedFmtShort(monday)} – ${schedFmtShort(sunday)}`;
  const sb = $("schedDesktopSeasonBadge");
  if (sb) {
    sb.className = "sched-season-badge" + (season === "winter" ? " is-winter" : "");
    sb.innerHTML = schedSeasonHtml(season, false);
  }

  // 桌面端周次胶囊条（与移动端统一视觉）
  const dwStrip = $("schedDeskWeekStrip");
  if (dwStrip) {
    let wh = "";
    for (let w = 1; w <= schedState.totalWeeks; w++) {
      wh += `<button type="button" class="sched-week-chip${w === weekNo ? " on" : ""}${w === todayWeek ? " cur" : ""}" data-w="${w}">第${w}周</button>`;
    }
    dwStrip.innerHTML = wh;
  }

  // 桌面端日期胶囊条（带“今”角标）
  const ddStrip = $("schedDeskDateStrip");
  if (ddStrip) {
    let dh = "";
    for (let d = 1; d <= 7; d++) {
      const cd = schedGetDateOf(weekNo, d, schedState.startDate);
      const isT = weekNo === todayWeek && d === todayDay;
      dh += `<button type="button" class="sched-date-chip${d === day ? " on" : ""}${isT ? " today" : ""}" data-d="${d}">
        <span class="dw">${SCHED_DAY_SHORT[d]}</span>
        <span class="dd">${cd.getMonth() + 1}/${cd.getDate()}</span>
      </button>`;
    }
    ddStrip.innerHTML = dh;
  }

  // 左栏：原版黄金比例 Hero + 选中日课程时间轴
  const sideIsToday = weekNo === todayWeek && day === todayDay;
  const sideCourses = schedCoursesOfDay(weekNo, day);
  const heroObj = schedBuildHeroHtml(now, sideCourses, weekNo, day, sideIsToday);
  const heroEl = $("schedDesktopHero");
  if (heroEl) {
    heroEl.className = "sched-hero" + (heroObj.empty ? " empty" : "");
    heroEl.innerHTML = heroObj.html;
  }
  const tTitle = $("schedDesktopTodayTitle");
  if (tTitle) tTitle.textContent = sideIsToday ? "今日课程" : `${SCHED_DAY_NAMES[day]} 课程`;
  const tDate = $("schedDesktopTodayDate");
  if (tDate) tDate.textContent = `${schedFmtShort(schedGetDateOf(weekNo, day, schedState.startDate))} · 第 ${weekNo} 周`;
  const tl = $("schedDesktopTimeline");
  if (tl) tl.innerHTML = schedBuildTimelineNodes(sideCourses, now, weekNo, day, sideIsToday);

  // 右栏：7x5 周课表矩阵（点击表头同步左栏日期）
  const matrix = $("schedDesktopMatrix");
  if (matrix) {
    let html = `<div class="sched-m-head" style="display:flex;align-items:center;justify-content:center;cursor:default;">节次</div>`;
    for (let d = 1; d <= 7; d++) {
      const cd = schedGetDateOf(weekNo, d, schedState.startDate);
      const isT = weekNo === todayWeek && d === todayDay;
      html += `<div class="sched-m-head${isT ? " today" : ""}" data-desk-day="${d}">${SCHED_DAY_SHORT[d]}<small>${cd.getMonth() + 1}/${cd.getDate()}</small></div>`;
    }
    for (const pair of SCHED_BLOCKS) {
      const ps = periods.find(p => p.n === pair[0]);
      const pe = periods.find(p => p.n === pair[1]);
      html += `<div class="sched-m-period"><b>${pair[0]}-${pair[1]}</b><span>${ps ? ps.s : ""}</span><span>${pe ? pe.e : ""}</span></div>`;
      for (let d = 1; d <= 7; d++) {
        const isT = weekNo === todayWeek && d === todayDay;
        const matched = schedState.courses
          .map((c, i) => ({ ...c, _idx: i }))
          .filter(c => Number(c.day) === d && Number(c.start) >= pair[0] && Number(c.start) <= pair[1] && schedParseWeeks(c.weeks).has(weekNo));
        let cards = "";
        for (const c of matched) {
          const col = SCHED_TYPE_COLOR[c.type] || SCHED_TYPE_COLOR["理论"];
          cards += `<div class="sched-card-item" data-edit-idx="${c._idx}" data-type="${schedEsc(c.type || "理论")}" style="background:${col}">
            <div class="sc-n">${schedEsc(c.name)}${(c.end - c.start + 1) > 2 ? `<span class="sched-span-badge">${c.end - c.start + 1}节</span>` : ""}</div>
            <div class="sc-r">${schedEsc(c.room || c.teacher || "")}</div>
          </div>`;
        }
        html += `<div class="sched-m-cell${isT ? " today" : ""}" data-add-day="${d}" data-add-start="${pair[0]}" data-add-end="${pair[1]}">${cards}</div>`;
      }
    }
    matrix.innerHTML = html;
  }

  // 右栏：作息对照双卡
  render_timetable_cards($("schedDesktopInlineTimetable"), null, now);
}

function render_schedule_mobile(now) {
  const weekNo = schedState.selectedWeek;
  const day = schedState.selectedDay;
  const todayWeek = schedGetWeekNumber(now, schedState.startDate);
  const todayDay = now.getDay() || 7;
  const isToday = weekNo === todayWeek && day === todayDay;
  const targetDate = schedGetDateOf(weekNo, day, schedState.startDate);
  const season = schedGetSeason(targetDate);

  const mb = $("schedMobSeasonBadge");
  if (mb) {
    mb.className = "sched-season-badge" + (season === "winter" ? " is-winter" : "");
    mb.innerHTML = schedSeasonHtml(season, true);
  }

  // Week strip
  const wStrip = $("schedWeekStrip");
  if (wStrip) {
    let wh = "";
    for (let w = 1; w <= schedState.totalWeeks; w++) {
      wh += `<button type="button" class="sched-week-chip${w === weekNo ? " on" : ""}${w === todayWeek ? " cur" : ""}" data-w="${w}">第${w}周</button>`;
    }
    wStrip.innerHTML = wh;
    const sel = wStrip.querySelector(".sched-week-chip.on");
    if (sel) {
      const targetLeft = sel.offsetLeft - (wStrip.clientWidth - sel.offsetWidth) / 2;
      wStrip.scrollLeft = Math.max(0, targetLeft);
    }
  }

  // Date strip
  const dStrip = $("schedDateStrip");
  if (dStrip) {
    let dh = "";
    for (let d = 1; d <= 7; d++) {
      const cd = schedGetDateOf(weekNo, d, schedState.startDate);
      const isT = weekNo === todayWeek && d === todayDay;
      dh += `<button type="button" class="sched-date-chip${d === day ? " on" : ""}${isT ? " today" : ""}" data-d="${d}">
        <span class="dw">${SCHED_DAY_SHORT[d]}</span>
        <span class="dd">${cd.getMonth() + 1}/${cd.getDate()}</span>
      </button>`;
    }
    dStrip.innerHTML = dh;
  }

  // Today tab
  const dayCourses = schedCoursesOfDay(weekNo, day);
  const heroObj = schedBuildHeroHtml(now, dayCourses, weekNo, day, isToday);
  const mobHero = $("schedMobHero");
  if (mobHero) {
    mobHero.className = "sched-hero" + (heroObj.empty ? " empty" : "");
    mobHero.innerHTML = heroObj.html;
  }
  const mDayLbl = $("schedMobDayLabel");
  if (mDayLbl) mDayLbl.textContent = isToday ? "今日课程" : `${SCHED_DAY_NAMES[day]} 课程`;
  const mDate = $("schedMobTodayDate");
  if (mDate) mDate.textContent = `${schedFmtShort(targetDate)} · ${SCHED_DAY_NAMES[day]}`;
  const mTl = $("schedMobTimeline");
  if (mTl) mTl.innerHTML = schedBuildTimelineNodes(dayCourses, now, weekNo, day, isToday);

  // Week grid tab
  const monday = schedGetDateOf(weekNo, 1, schedState.startDate);
  const sunday = schedGetDateOf(weekNo, 7, schedState.startDate);
  const wSeason = schedGetSeason(schedAddDays(monday, 3));
  const periods = SCHED_TIMES[wSeason].periods;
  const wTitle = $("schedMobWeekTitle");
  if (wTitle) wTitle.textContent = `第 ${weekNo} 周 · ${SCHED_TIMES[wSeason].label}`;
  const wRange = $("schedMobWeekRange");
  if (wRange) wRange.textContent = `${schedFmtShort(monday)} – ${schedFmtShort(sunday)}`;

  const wg = $("schedMobWeekGrid");
  if (wg) {
    let gh = `<div class="sched-m-head" style="display:flex;align-items:center;justify-content:center;">节次</div>`;
    for (let d = 1; d <= 7; d++) {
      const cd = schedGetDateOf(weekNo, d, schedState.startDate);
      const isT = weekNo === todayWeek && d === todayDay;
      gh += `<div class="sched-m-head${isT ? " today" : ""}" data-jump-day="${d}">${SCHED_DAY_SHORT[d]}<small>${cd.getMonth() + 1}/${cd.getDate()}</small></div>`;
    }
    for (const pair of SCHED_BLOCKS) {
      const ps = periods.find(p => p.n === pair[0]);
      const pe = periods.find(p => p.n === pair[1]);
      gh += `<div class="sched-m-period"><b>${pair[0]}-${pair[1]}</b><span>${ps ? ps.s : ""}</span><span>${pe ? pe.e : ""}</span></div>`;
      for (let d = 1; d <= 7; d++) {
        const isT = weekNo === todayWeek && d === todayDay;
        const matched = schedState.courses
          .map((c, i) => ({ ...c, _idx: i }))
          .filter(c => Number(c.day) === d && Number(c.start) >= pair[0] && Number(c.start) <= pair[1] && schedParseWeeks(c.weeks).has(weekNo));
        let cards = "";
        for (const c of matched) {
          const col = SCHED_TYPE_COLOR[c.type] || SCHED_TYPE_COLOR["理论"];
          cards += `<div class="sched-card-item" data-edit-idx="${c._idx}" data-type="${schedEsc(c.type || "理论")}" style="background:${col}">
            <div class="sc-n">${schedEsc(c.name)}${(c.end - c.start + 1) > 2 ? `<span class="sched-span-badge">${c.end - c.start + 1}节</span>` : ""}</div>
            <div class="sc-r">${schedEsc(c.room || "")}</div>
          </div>`;
        }
        gh += `<div class="sched-m-cell${isT ? " today" : ""}" data-add-day="${d}" data-add-start="${pair[0]}" data-add-end="${pair[1]}">${cards}</div>`;
      }
    }
    wg.innerHTML = gh;
  }

  // Timetable tab
  render_timetable_cards($("schedMobTimetableContainer"), $("schedMobSeasonTag"), now);
}

function render_timetable_cards(container, tagEl, now) {
  if (!container) return;
  const curSeason = schedGetSeason(now);
  const sch = SCHED_TIMES[curSeason];
  if (tagEl) tagEl.textContent = `当前生效：${sch.label}（${sch.range}）`;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  let activePeriod = 0;
  for (const p of sch.periods) {
    if (nowMin >= schedToMin(p.s) && nowMin < schedToMin(p.e)) { activePeriod = p.n; break; }
  }
  const numMap = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
  const makeCard = key => {
    const s = SCHED_TIMES[key];
    const isCur = key === curSeason;
    let rows = "";
    for (const r of s.rows) {
      let cls = "sched-tt-row" + (r.br ? " break" : "");
      const m = /^第([一二三四五六七八九十]+)节$/.exec(r.n);
      if (m && isCur && numMap[m[1]] === activePeriod) cls += " active";
      rows += `<div class="${cls}"><span class="n">${r.n}</span><span class="t">${r.t}</span></div>`;
    }
    return `<div class="sched-tt-card">
      <div class="sched-tt-head"><span>${s.label}</span><span class="tag${isCur ? " on" : ""}">${isCur ? "当前执行" : s.range}</span></div>
      ${rows}
    </div>`;
  };
  container.innerHTML = makeCard(curSeason) + makeCard(curSeason === "winter" ? "summer" : "winter");
}

function render_schedule_all() {
  const now = new Date();
  render_home_schedule_strip();
  render_schedule_desktop(now);
  render_schedule_mobile(now);
  render_schedule_manage();
}

function open_schedule_course_dlg(idx, prefill) {
  schedState.editingIdx = typeof idx === "number" ? idx : -1;
  const isEdit = schedState.editingIdx >= 0;
  $("schedCourseDlgTitle").textContent = isEdit ? "编辑课程" : "添加课程";
  $("btnSchedDeleteCourse").classList.toggle("hide", !isEdit);
  const c = isEdit ? schedState.courses[schedState.editingIdx] : {
    name: "",
    day: prefill?.day || schedState.selectedDay || 1,
    start: prefill?.start || 1,
    end: prefill?.end || 2,
    weeks: "1-" + schedState.totalWeeks,
    room: "",
    teacher: "",
    type: "理论"
  };
  $("scName").value = c.name || "";
  $("scDay").value = String(c.day || 1);
  $("scType").value = c.type || "理论";
  $("scStart").value = String(c.start || 1);
  $("scEnd").value = String(c.end || 2);
  ["scDay", "scType", "scStart", "scEnd"].forEach(id => { const el = $(id); if (el) sync_xz_select(el); });
  $("scWeeks").value = c.weeks || "1-" + schedState.totalWeeks;
  $("scRoom").value = c.room || "";
  $("scTeacher").value = c.teacher || "";
  $("schedEditToolsRow")?.classList.toggle("hide", !isEdit);
  render_sched_weeks_grid();
  $("scheduleCourseDialog")?.showModal();
}

function render_schedule_manage() {
  const sorted = schedState.courses
    .map((c, i) => ({ ...c, _idx: i }))
    .sort((a, b) => a.day - b.day || a.start - b.start);

  const listHtml = !sorted.length
    ? `<div style="text-align:center;padding:22px;color:var(--muted);font-size:13px">还没有录入任何课程</div>`
    : `<div class="sched-manage-grid">` + sorted.map(c => {
        const col = SCHED_TYPE_COLOR[c.type] || SCHED_TYPE_COLOR["理论"];
        return `<div class="sched-clist-item">
          <div class="bar" style="background:${col}"></div>
          <div class="body" data-edit-idx="${c._idx}">
            <div class="n">${schedEsc(c.name)}</div>
            <div class="m">${SCHED_DAY_SHORT[c.day]} · 第${c.start}-${c.end}节 · ${schedEsc(c.weeks)}周 · ${schedEsc(c.room || "未填地点")}</div>
          </div>
          <button type="button" class="del" data-del-idx="${c._idx}" aria-label="删除"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg></button>
        </div>`;
      }).join("") + `</div>`;

  const html = `
    <div class="sched-manage-card" style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;">
      <div><b style="font-size:15px;color:var(--ink);display:block;">课表设置与管理</b><small style="font-size:12px;color:var(--muted);">修改后自动同步至云端</small></div>
      <button type="button" class="sched-btn-ghost" data-manage-act="back"><svg class="ico" aria-hidden="true"><use href="#i-chevron-left"/></svg><span>返回课表</span></button>
    </div>
    <div class="sched-sub-tools sched-sub-tools-single" style="margin-bottom:0">
      <button type="button" class="sched-sub-card is-accent" data-manage-act="ai-import">
        <svg class="ico ico-star" aria-hidden="true"><use href="#i-ai-brand"/></svg>
        <div><b>AI 导课表</b><small>支持 PDF、表格、截图或直接粘贴文本导入</small></div>
      </button>
    </div>

    <div class="sched-manage-card">
      <div class="sched-manage-card-head"><b>学期参数设置</b><small style="color:var(--muted)">修改后自动同步云端</small></div>
      <div class="sched-field-row">
        <div class="sched-field">
          <label>第 1 周周一日期</label>
          <input type="date" data-manage-start data-no-clear="1" data-placeholder="选择开学日期" value="${schedEsc(schedState.startDate)}">
        </div>
        <div class="sched-field">
          <label>学期总周数</label>
          <input type="number" min="1" max="30" data-manage-weeks value="${schedState.totalWeeks}">
        </div>
      </div>
    </div>

    <div class="sched-manage-card">
      <div class="sched-manage-card-head">
        <b>已录入课程（${sorted.length}）</b>
        <button type="button" class="sched-link-btn" data-manage-act="add"><svg class="ico" aria-hidden="true"><use href="#i-plus"/></svg><span>添加课程</span></button>
      </div>
      ${listHtml}
    </div>

    <div class="sched-manage-card">
      <div class="sched-manage-card-head"><b>备份与数据管理</b></div>
      <div class="sched-dlg-actions" style="margin-top:0">
        <button type="button" class="sched-btn-ghost" style="flex:1" data-manage-act="export"><svg class="ico" aria-hidden="true"><use href="#i-download"/></svg><span>导出 JSON</span></button>
        <button type="button" class="sched-btn-ghost" style="flex:1" data-manage-act="import"><svg class="ico" aria-hidden="true"><use href="#i-upload"/></svg><span>导入 JSON</span></button>
      </div>
      <button type="button" class="sched-btn-danger" style="width:100%;margin-top:8px" data-manage-act="clear"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg><span>清空所有课程</span></button>
    </div>
  `;

  if ($("schedDeskManageHost")) {
    $("schedDeskManageHost").innerHTML = html;
    if (typeof window.enhance_date_pickers === "function") window.enhance_date_pickers($("schedDeskManageHost"));
  }
  if ($("schedMobManageHost")) {
    $("schedMobManageHost").innerHTML = html;
    if (typeof window.enhance_date_pickers === "function") window.enhance_date_pickers($("schedMobManageHost"));
  }
}

function render_setting_course_list() { render_schedule_manage(); }
function open_schedule_settings_dlg() {
  const isDeskManage = !$("schedDeskViewManage")?.classList.contains("hide");
  const isMobManage = !$("schedMobViewManage")?.classList.contains("hide");
  switch_desk_sched_tab(isDeskManage ? "matrix" : "manage");
  switch_mob_sched_tab(isMobManage ? "today" : "manage");
}

function switch_desk_sched_tab(t) {
  document.querySelectorAll(".sched-dseg-btn").forEach(x => x.classList.toggle("on", x.dataset.dtab === t));
  $("schedDeskViewMatrix")?.classList.toggle("hide", t !== "matrix");
  $("schedDeskViewTimetable")?.classList.toggle("hide", t !== "timetable");
  $("schedDeskViewManage")?.classList.toggle("hide", t !== "manage");
  $("schedOpenSettings")?.classList.toggle("is-active", t === "manage");
  $("schedDeskWeekStrip")?.classList.toggle("hide", t === "manage");
  $("schedDeskDateStrip")?.classList.toggle("hide", t === "manage");
}

function switch_mob_sched_tab(t) {
  schedState.mobTab = t;
  document.querySelectorAll(".sched-seg-btn").forEach(b => b.classList.toggle("on", b.dataset.stab === t));
  $("schedMobViewToday")?.classList.toggle("hide", t !== "today");
  $("schedMobViewWeek")?.classList.toggle("hide", t !== "week");
  $("schedMobViewTimetable")?.classList.toggle("hide", t !== "timetable");
  $("schedMobViewManage")?.classList.toggle("hide", t !== "manage");
  $("schedMobSettings")?.classList.toggle("is-ai", t === "manage");
  document.querySelector(".sched-m-sticky")?.classList.toggle("is-manage-mode", t === "manage");
  if (t === "manage") window.scrollTo({ top: 0, behavior: "smooth" });
}

function bind_schedule_events() {
  if (schedState.bound) return;
  schedState.bound = true;

  const goToday = () => {
    const now = new Date();
    const w = schedGetWeekNumber(now, schedState.startDate);
    schedState.selectedWeek = Math.max(1, Math.min(schedState.totalWeeks, w || 1));
    schedState.selectedDay = now.getDay() || 7;
    render_schedule_all();
    toast("已回到当前周与今天");
  };
  $("schedDesktopToday")?.addEventListener("click", goToday);
  $("schedMobToday")?.addEventListener("click", () => {
    goToday();
    switch_mob_sched_tab("today");
  });

  $("schedDesktopAdd")?.addEventListener("click", () => open_schedule_course_dlg(-1));
  $("schedMobAdd")?.addEventListener("click", () => open_schedule_course_dlg(-1));
  $("schedOpenSettings")?.addEventListener("click", open_schedule_settings_dlg);
  $("schedMobSettings")?.addEventListener("click", open_schedule_settings_dlg);

    // 移动端周条 & 日期条 & 分段切换
  $("schedWeekStrip")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-w]");
    if (!btn) return;
    schedState.selectedWeek = Number(btn.dataset.w);
    render_schedule_all();
  });
  $("schedDateStrip")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-d]");
    if (!btn) return;
    schedState.selectedDay = Number(btn.dataset.d);
    render_schedule_all();
  });


  document.querySelectorAll(".sched-seg-btn").forEach(b => {
    b.addEventListener("click", () => switch_mob_sched_tab(b.dataset.stab));
  });

  // 点击课表卡片/格子事件委托
  $("schedulePage")?.addEventListener("click", e => {
    const deskDay = e.target.closest("[data-desk-day]");
    if (deskDay) {
      schedState.selectedDay = Number(deskDay.dataset.deskDay);
      render_schedule_all();
      return;
    }
    const jump = e.target.closest("[data-jump-day]");
    if (jump) {
      schedState.selectedDay = Number(jump.dataset.jumpDay);
      render_schedule_all();
      switch_mob_sched_tab("today");
      return;
    }
    const editEl = e.target.closest("[data-edit-idx]");
    if (editEl) {
      e.stopPropagation();
      open_schedule_course_dlg(Number(editEl.dataset.editIdx));
      return;
    }
    const addCell = e.target.closest("[data-add-day]");
    if (addCell) {
      open_schedule_course_dlg(-1, {
        day: Number(addCell.dataset.addDay),
        start: Number(addCell.dataset.addStart),
        end: Number(addCell.dataset.addEnd)
      });
    }
  });

  // 移动端单日视图左右滑切天
  const mobToday = $("schedMobViewToday");
  if (mobToday) {
    let sx = 0, sy = 0, st = 0;
    mobToday.addEventListener("touchstart", e => {
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now();
    }, { passive: true });
    mobToday.addEventListener("touchend", e => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Date.now() - st < 360 && Math.abs(dx) > 48 && Math.abs(dy) < 40) {
        if (dx < 0) {
          if (schedState.selectedDay < 7) schedState.selectedDay++;
          else if (schedState.selectedWeek < schedState.totalWeeks) { schedState.selectedWeek++; schedState.selectedDay = 1; }
        } else {
          if (schedState.selectedDay > 1) schedState.selectedDay--;
          else if (schedState.selectedWeek > 1) { schedState.selectedWeek--; schedState.selectedDay = 7; }
        }
        render_schedule_all();
      }
    }, { passive: true });
  }

  // 对话框关闭与提交
  $("closeSchedCourseDlg")?.addEventListener("click", () => $("scheduleCourseDialog")?.close());
  $("closeSchedTimetableDlg")?.addEventListener("click", () => $("scheduleTimetableDialog")?.close());

  $("schedCourseForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const name = $("scName").value.trim();
    if (!name) { toast("请填写课程名称"); return; }
    const start = Number($("scStart").value);
    const end = Number($("scEnd").value);
    if (end < start) { toast("结束节次不能小于开始节次"); return; }
    const item = {
      name,
      day: Number($("scDay").value),
      start,
      end,
      weeks: $("scWeeks").value.trim() || ("1-" + schedState.totalWeeks),
      room: $("scRoom").value.trim(),
      teacher: $("scTeacher").value.trim(),
      type: $("scType").value
    };
    if (schedState.editingIdx >= 0) {
      schedState.courses[schedState.editingIdx] = item;
      toast("课程已更新");
    } else {
      schedState.courses.push(item);
      toast("课程已添加");
    }
    $("scheduleCourseDialog")?.close();
    schedQueueSync();
    render_schedule_all();
    render_setting_course_list();
  });

  $("btnSchedDeleteCourse")?.addEventListener("click", () => {
    if (schedState.editingIdx < 0) return;
    if (!confirm("确定删除这门课程吗？")) return;
    schedState.courses.splice(schedState.editingIdx, 1);
    $("scheduleCourseDialog")?.close();
    schedQueueSync();
    render_schedule_all();
    render_setting_course_list();
    toast("已删除课程");
  });

  // 滚动静默 + 分钟级实时刷新
  window.addEventListener("scroll", () => {
    schedState.isScrolling = true;
    clearTimeout(schedState.scrollTimer);
    schedState.scrollTimer = setTimeout(() => { schedState.isScrolling = false; }, 450);
  }, { passive: true });

  setInterval(() => {
    if (cur_page !== "schedule" || schedState.isScrolling) return;
    const now = new Date();
    const m = now.getHours() * 60 + now.getMinutes();
    if (m === schedState.lastMin) return;
    schedState.lastMin = m;
    render_schedule_all();
  }, 10000);
}


function format_sched_weeks_set(set) {
  const arr = [...set].filter(n => n >= 1 && n <= schedState.totalWeeks).sort((a, b) => a - b);
  if (!arr.length) return "";
  const ranges = [];
  let s = arr[0], p = arr[0];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] === p + 1) p = arr[i];
    else { ranges.push(s === p ? `${s}` : `${s}-${p}`); s = p = arr[i]; }
  }
  ranges.push(s === p ? `${s}` : `${s}-${p}`);
  return ranges.join(",");
}

function render_sched_weeks_grid() {
  const grid = $("scWeeksGrid");
  if (!grid) return;
  const set = schedParseWeeks($("scWeeks")?.value || "");
  let html = "";
  for (let w = 1; w <= schedState.totalWeeks; w++) {
    html += `<button type="button" class="sched-wk-btn${set.has(w) ? " on" : ""}" data-wk="${w}">${w}</button>`;
  }
  grid.innerHTML = html;
}

function render_home_schedule_strip() {
  const strip = $("homeScheduleStrip");
  if (!strip) return;
  const now = new Date();
  const weekNo = schedGetWeekNumber(now, schedState.startDate);
  const day = now.getDay() || 7;
  if (!schedState.courses.length) {
    strip.classList.remove("hide");
    strip.innerHTML = `<div class="home-sched-left">
      <div class="home-sched-ico"><svg class="ico" aria-hidden="true"><use href="#i-calendar"/></svg></div>
      <div class="home-sched-text"><b>超级课表已就绪</b><small>支持 AI 截图一键导课表、春夏季/秋冬季自动切换</small></div>
    </div><span class="home-sched-pill">去录入</span>`;
    return;
  }
  const effWeek = Math.max(1, Math.min(schedState.totalWeeks, weekNo || 1));
  const dayCourses = schedCoursesOfDay(effWeek, day);
  const periods = SCHED_TIMES[schedGetSeason(now)].periods;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  let cur = null, next = null;
  for (const c of dayCourses) {
    const s = periods.find(p => p.n === Number(c.start));
    const e = periods.find(p => p.n === Number(c.end));
    if (!s || !e) continue;
    const sMin = schedToMin(s.s), eMin = schedToMin(e.e);
    if (nowMin >= sMin && nowMin < eMin) { cur = { c, s, e, eMin }; break; }
    if (nowMin < sMin && !next) next = { c, s, e, sMin };
  }
  strip.classList.remove("hide");
  if (cur) {
    strip.innerHTML = `<div class="home-sched-left">
      <div class="home-sched-ico"><svg class="ico" aria-hidden="true"><use href="#i-clock"/></svg></div>
      <div class="home-sched-text"><b>正在上课：${schedEsc(cur.c.name)}</b><small>${schedEsc(cur.c.room || "未填教室")} · ${cur.s.s}–${cur.e.e}</small></div>
    </div><span class="home-sched-pill">余 ${cur.eMin - nowMin} 分钟</span>`;
  } else if (next) {
    strip.innerHTML = `<div class="home-sched-left">
      <div class="home-sched-ico"><svg class="ico" aria-hidden="true"><use href="#i-calendar"/></svg></div>
      <div class="home-sched-text"><b>下一节：${schedEsc(next.c.name)}</b><small>${schedEsc(next.c.room || "未填教室")} · ${next.s.s} 上课</small></div>
    </div><span class="home-sched-pill">${next.sMin - nowMin} 分钟后</span>`;
  } else {
    strip.innerHTML = `<div class="home-sched-left">
      <div class="home-sched-ico"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg></div>
      <div class="home-sched-text"><b>今日课程已结束（第 ${effWeek} 周）</b><small>${dayCourses.length ? "今日共 " + dayCourses.length + " 门课" : "今日无课"} · 点击查看完整课表</small></div>
    </div><span class="home-sched-pill">看课表</span>`;
  }
}

async function compress_sched_image(file) {
  const slices = await compress_sched_image_slices(file);
  return slices[0];
}

async function compress_sched_image_slices(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = ev => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片格式不支持"));
      img.onload = () => {
        const renderCrop = (sx, sy, sw, sh, maxDim, scaleUp = 1) => {
          let tw = Math.max(1, Math.round(sw * scaleUp));
          let th = Math.max(1, Math.round(sh * scaleUp));
          if (tw > maxDim || th > maxDim) {
            const ratio = Math.min(maxDim / tw, maxDim / th);
            tw = Math.max(1, Math.round(tw * ratio));
            th = Math.max(1, Math.round(th * ratio));
          }
          const canvas = document.createElement("canvas");
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
          return canvas.toDataURL("image/jpeg", 0.92);
        };
        const iw = img.width || 1, ih = img.height || 1;
        const maxSide = Math.max(iw, ih);
        // 低清压缩课表图（如微信/QQ 转发的 724×1024 竖图）：经真实 API 实测 2× 高清放大 + 上下重叠双切片可彻底消除假教室脑补
        if (maxSide < 1500 && ih / iw >= 1.15 && ih >= 600) {
          const sliceH = Math.round(ih * 0.55);
          const topSlice = renderCrop(0, 0, iw, sliceH, 2200, 2);
          const bottomSlice = renderCrop(0, ih - sliceH, iw, sliceH, 2200, 2);
          resolve([topSlice, bottomSlice]);
        } else if (ih / iw >= 1.32 && ih >= 900) {
          // 高清 A4 竖图 / 超长手机截图：保持原分辨率上下重叠双切片
          const sliceH = Math.round(ih * 0.56);
          const topSlice = renderCrop(0, 0, iw, sliceH, 2200, 1);
          const bottomSlice = renderCrop(0, ih - sliceH, iw, sliceH, 2200, 1);
          resolve([topSlice, bottomSlice]);
        } else {
          const scaleUp = maxSide < 1200 ? 1.8 : 1;
          resolve([renderCrop(0, 0, iw, ih, 2400, scaleUp)]);
        }
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

(function bind_sched_ux_extras() {
  $("homeScheduleStrip")?.addEventListener("click", () => go("schedule"));

  let pendingAiFiles = [];
  let pendingParsedCourses = null;
  let pendingParsedWarnings = [];
  let activeSchedAiCtrl = null;
  let schedAiUserAborted = false;

  function resetParsePreview() {
    pendingParsedHealth = pendingParsedWorkload = pendingStartDate = null;
    pendingParsedDiffSummary = "";
    pendingParsedSelfHealed = false;
    pendingParsedCourses = null;
    pendingParsedWarnings = [];
    pendingParsedNotes = "";
    pendingRefineUndoSnapshot = null;
    editingParsedIdx = -1;
    render_ai_parsed_workbench();
  }
  window.addEventListener("xz-session-end", () => {
    stop_sched_ai_task(false);
    pendingAiFiles = [];
    resetParsePreview();
  });
  const set_sched_ai_running = running => {
    if ($("schedAiConfirmBtn")) $("schedAiConfirmBtn").disabled = !!running;
    const runBtn = $("schedAiRunBtn");
    const stopBtn = $("schedAiStopBtn");
    if (runBtn) runBtn.disabled = !!running;
    if (stopBtn) stopBtn.classList.toggle("hide", !running);
  };

  const stop_sched_ai_task = (showTip = true) => {
    if (!activeSchedAiCtrl) return;
    schedAiUserAborted = true;
    if (!aiImportRefining) resetParsePreview();
    else { aiImportRefining = false; render_ai_parsed_workbench(); }
    try { activeSchedAiCtrl.abort(); } catch {}
    activeSchedAiCtrl = null;
    set_sched_ai_running(false);
    if (showTip) {
      schedSetSyncLabel("已停止解析", false);
      set_ai_import_status("已停止本次 AI 导入，可重新选择文件或再次识别");
      toast("已停止本次 AI 导入");
    }
  };

  $("schedAiStopBtn")?.addEventListener("click", () => stop_sched_ai_task(true));
  $("scheduleAiImportDialog")?.addEventListener("close", () => {
    if (activeSchedAiCtrl) stop_sched_ai_task(false);
  });
  let pendingStartDate = null;
  let pendingParsedNotes = "";
  let pendingParsedHealth = null;
  let pendingParsedSelfHealed = false;
  let pendingParsedWorkload = null;
  let pendingParsedDiffSummary = "";
  let pendingRefineUndoSnapshot = null;
  let editingParsedIdx = -1;
  let aiImportRefining = false;

  const SCHED_TYPES_LIST = ["理论", "实验", "上机", "线上", "体育", "其他"];
  const schedAiDraftKey = () => `xz_sched_ai_draft_v1_${me?.id || "anon"}`;

  function normalize_ai_warnings(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .map(w => {
        if (typeof w === "string") {
          const msg = w.trim();
          return msg ? { type: "note", indices: [], message: msg } : null;
        }
        if (w && typeof w === "object") {
          const msg = String(w.message || w.reason || w.text || "").trim();
          return msg ? { ...w, indices: Array.isArray(w.indices) ? w.indices : [], message: msg } : null;
        }
        return null;
      })
      .filter(Boolean);
  }

  function save_ai_import_draft() {
    try {
      const list = Array.isArray(pendingParsedCourses) ? pendingParsedCourses : [];
      if (!list.length) {
        localStorage.removeItem(schedAiDraftKey());
        return;
      }
      localStorage.setItem(schedAiDraftKey(), JSON.stringify({
        ts: Date.now(),
        courses: list,
        warnings: normalize_ai_warnings(pendingParsedWarnings),
        startDate: pendingStartDate, notes: pendingParsedNotes || ""
      }));
    } catch {}
  }

  function load_ai_import_draft() {
    try {
      const raw = localStorage.getItem(schedAiDraftKey());
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (!d || !Array.isArray(d.courses) || !d.courses.length) return null;
      if (d.ts && Date.now() - Number(d.ts) > 7 * 86400 * 1000) {
        localStorage.removeItem(schedAiDraftKey());
        return null;
      }
      return d;
    } catch { return null; }
  }

  function clear_ai_import_draft() {
    try { localStorage.removeItem(schedAiDraftKey()); } catch {}
  }

  function audit_parsed_courses_client(courses) {
    const list = Array.isArray(courses) ? courses : [];
    const warnings = [];
    const weekSets = list.map(c => schedParseWeeks(c.weeks || "1-18"));
    for (let i = 0; i < list.length; i++) {
      if (!String(list[i].room || "").trim()) {
        warnings.push({ type: "missing_room", indices: [i], message: `《${list[i].name}》（${SCHED_DAY_SHORT[list[i].day] || ""} 第${list[i].start}-${list[i].end}节）缺少上课地点` });
      }
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (a.day !== b.day) continue;
        if (Math.max(a.start, b.start) > Math.min(a.end, b.end)) continue;
        let overlap = false;
        for (const w of weekSets[i]) { if (weekSets[j].has(w)) { overlap = true; break; } }
        if (overlap) {
          warnings.push({
            type: "conflict",
            indices: [i, j],
            message: `${SCHED_DAY_SHORT[a.day] || ""} 第${Math.max(a.start, b.start)}-${Math.min(a.end, b.end)}节：《${a.name}》与《${b.name}》周次时间重叠`
          });
        }
      }
    }
    return warnings.slice(0, 12);
  }

  function update_ai_confirm_btn() {
    const btn = $("schedAiConfirmBtn");
    const runBtn = $("schedAiRunBtn");
    const count = Array.isArray(pendingParsedCourses) ? pendingParsedCourses.length : 0;
    if (btn) {
      btn.classList.toggle("hide", count === 0);
      const span = btn.querySelector("span");
      if (span) span.textContent = count ? `确认导入 (${count}条)` : "确认导入课表";
    }
    if (runBtn) {
      runBtn.classList.toggle("is-secondary", count > 0);
      const rSpan = runBtn.querySelector("span");
      if (rSpan) rSpan.textContent = count > 0 ? "重新识别" : "开始 AI 深度识别";
    }
  }

  function format_picked_ai_files_label(files) {
    if (!files || !files.length) return "支持多张教务截图、PDF、Excel/CSV、Word、TXT 等任意格式";
    const totalKb = Math.max(1, Math.round(files.reduce((s, f) => s + (f.size || 0), 0) / 1024));
    if (files.length === 1) return `已选择：${files[0].name}（${totalKb} KB）`;
    const names = files.map(f => f.name).slice(0, 3).join("、") + (files.length > 3 ? "…" : "");
    return `已选择 ${files.length} 个文件：${names}（共 ${totalKb} KB）`;
  }

  function accept_picked_ai_files(fileList) {
    const arr = Array.from(fileList || []).filter(Boolean);
    if (!arr.length) return;
    const isImg = f => {
      const t = (f.type || "").toLowerCase();
      const n = (f.name || "").toLowerCase();
      return t.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(n);
    };
    const imgs = arr.filter(isImg);
    if (imgs.length > 0) {
      pendingAiFiles = imgs.slice(0, 4);
      if (imgs.length > 4) toast("单次最多支持 4 张课表截图，已自动取前 4 张");
    } else {
      pendingAiFiles = [arr[0]];
    }
    set_ai_import_status("");
    if ($("schedAiFileLabel")) $("schedAiFileLabel").textContent = format_picked_ai_files_label(pendingAiFiles);
  }

  function render_ai_parsed_workbench() {
    const prevEl = $("schedAiPreview");
    if (!prevEl) return;
    const list = Array.isArray(pendingParsedCourses) ? pendingParsedCourses : [];
    if (!list.length) {
      prevEl.innerHTML = "";
      prevEl.classList.add("hide");
      update_ai_confirm_btn();
      return;
    }

    const cleanWarnings = normalize_ai_warnings(pendingParsedWarnings);
    pendingParsedWarnings = cleanWarnings;
    save_ai_import_draft();

    const warnIdxSet = new Set();
    cleanWarnings.forEach(w => {
      if (Array.isArray(w.indices)) w.indices.forEach(i => warnIdxSet.add(Number(i)));
    });

    const dayOpts = d => [1, 2, 3, 4, 5, 6, 7].map(n => `<option value="${n}"${Number(d) === n ? " selected" : ""}>${SCHED_DAY_SHORT[n]}</option>`).join("");
    const periodOpts = v => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}"${Number(v) === n ? " selected" : ""}>第${n}节</option>`).join("");
    const typeOpts = t => SCHED_TYPES_LIST.map(tp => `<option value="${tp}"${(t || "理论") === tp ? " selected" : ""}>${tp}</option>`).join("");

    const notesHtml = pendingParsedNotes
      ? `<div class="sched-ai-wb-notes"><span>AI 备注：</span>${schedEsc(pendingParsedNotes)}</div>`
      : "";

    const healthHtml = (Number.isFinite(pendingParsedHealth) || pendingParsedWorkload || pendingParsedDiffSummary)
      ? `<div class="sched-ai-health-bar">
          ${Number.isFinite(pendingParsedHealth) ? `<span class="sched-ai-health-chip ${pendingParsedHealth >= 85 ? "is-good" : "is-warn"}">完整度 ${pendingParsedHealth} 分</span>` : ""}
          ${pendingParsedSelfHealed ? `<span class="sched-ai-health-chip is-healed">已自动修正</span>` : ""}
          ${pendingParsedWorkload ? `<span class="sched-ai-health-meta">周 ${pendingParsedWorkload.weekly_periods || 0} 节 · 早八 ${pendingParsedWorkload.early8_count || 0} 次 · 最忙 ${schedEsc(pendingParsedWorkload.busiest_day || "无")}</span>` : ""}
          ${pendingParsedDiffSummary ? `<span class="sched-ai-health-diff">${schedEsc(pendingParsedDiffSummary)}</span>` : ""}
        </div>`
      : "";

    const warnHtml = cleanWarnings.length
      ? `<div class="sched-ai-warn-box">
          <div class="sched-ai-warn-title">发现 ${cleanWarnings.length} 处需复核提示（可点击下方条目直接修改）</div>
          <ul>${cleanWarnings.slice(0, 5).map(w => `<li>${schedEsc(w.message)}</li>`).join("")}${cleanWarnings.length > 5 ? `<li>…其余 ${cleanWarnings.length - 5} 处已在下方高亮标出</li>` : ""}</ul>
        </div>`
      : "";

    const itemsHtml = list.map((c, idx) => {
      const col = SCHED_TYPE_COLOR[c.type] || SCHED_TYPE_COLOR["理论"];
      const hasWarn = warnIdxSet.has(idx);
      const isEditing = editingParsedIdx === idx;
      const metaParts = [
        `${SCHED_DAY_SHORT[c.day] || "周一"} 第${c.start}-${c.end}节`,
        `${c.weeks || "1-18"}周`,
        c.room ? c.room : "未填地点",
        c.teacher ? c.teacher : ""
      ].filter(Boolean).join(" · ");

      const editorHtml = isEditing ? `
        <div class="sched-ai-inline-editor" data-wb-editor="${idx}">
          <div class="sched-ai-ed-grid">
            <label class="sched-ai-ed-field is-full">
              <span>课程名称</span>
              <input type="text" data-ed-k="name" value="${schedEsc(c.name || "")}" placeholder="课程名称">
            </label>
            <label class="sched-ai-ed-field">
              <span>星期</span>
              <select data-ed-k="day">${dayOpts(c.day)}</select>
            </label>
            <label class="sched-ai-ed-field">
              <span>开始节</span>
              <select data-ed-k="start">${periodOpts(c.start)}</select>
            </label>
            <label class="sched-ai-ed-field">
              <span>结束节</span>
              <select data-ed-k="end">${periodOpts(c.end)}</select>
            </label>
            <label class="sched-ai-ed-field">
              <span>周次</span>
              <input type="text" data-ed-k="weeks" value="${schedEsc(c.weeks || "1-18")}" placeholder="1-16 或 1-15(单)">
            </label>
            <label class="sched-ai-ed-field">
              <span>教室/地点</span>
              <input type="text" data-ed-k="room" value="${schedEsc(c.room || "")}" placeholder="如 明德楼B201">
            </label>
            <label class="sched-ai-ed-field">
              <span>教师</span>
              <input type="text" data-ed-k="teacher" value="${schedEsc(c.teacher || "")}" placeholder="任课教师">
            </label>
            <label class="sched-ai-ed-field">
              <span>类型</span>
              <select data-ed-k="type">${typeOpts(c.type)}</select>
            </label>
          </div>
          <div class="sched-ai-ed-actions">
            <button type="button" class="sched-ai-ed-save" data-wb-act="save" data-wb-idx="${idx}">保存修改</button>
            <button type="button" class="sched-ai-ed-cancel" data-wb-act="cancel" data-wb-idx="${idx}">取消</button>
          </div>
        </div>` : "";

      const confNum = Number.isFinite(Number(c.confidence)) ? Number(c.confidence) : null;
      const confBadge = confNum !== null
        ? `<span class="sched-ai-conf-tag ${confNum >= 90 ? "is-hi" : (confNum >= 75 ? "is-mid" : "is-lo")}">${confNum}%</span>`
        : "";
      return `<div class="sched-ai-wb-item${hasWarn ? " has-warn" : ""}${isEditing ? " is-editing" : ""}" data-wb-row="${idx}">
        <div class="sched-ai-wb-row">
          <span class="sched-ai-wb-bar" style="background:${col}"></span>
          <div class="sched-ai-wb-main" data-wb-act="edit" data-wb-idx="${idx}" title="点击编辑这条课程">
            <div class="sched-ai-wb-name">${schedEsc(c.name)}<span class="sched-ai-wb-type">${schedEsc(c.type || "理论")}</span>${confBadge}${hasWarn ? `<span class="sched-ai-wb-flag">待核对</span>` : ""}</div>
            <div class="sched-ai-wb-meta">${schedEsc(metaParts)}</div>
          </div>
          <div class="sched-ai-wb-ops">
            <button type="button" class="sched-ai-wb-btn" data-wb-act="edit" data-wb-idx="${idx}" aria-label="编辑课程" title="编辑"><svg class="ico" aria-hidden="true"><use href="#i-edit"/></svg></button>
            <button type="button" class="sched-ai-wb-btn is-del" data-wb-act="del" data-wb-idx="${idx}" aria-label="删除课程" title="删除"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg></button>
          </div>
        </div>
        ${editorHtml}
      </div>`;
    }).join("");

    prevEl.innerHTML = `
      <div class="sched-ai-wb-head">
        <div>
          <b>识别核对工作台（共 ${list.length} 条）</b>
          <small>已自动暂存草稿 · 点击课程可逐条修改，或在下方用自然语言批量修正</small>
        </div>
        <div class="sched-ai-wb-head-ops">
          <button type="button" class="sched-ai-wb-add" data-wb-act="add">+ 补加一条</button>
          <button type="button" class="sched-ai-wb-clear" data-wb-act="clear-draft">清空草稿</button>
        </div>
      </div>
      ${healthHtml}
      ${notesHtml}
      ${warnHtml}
      <div class="sched-ai-wb-list">${itemsHtml}</div>
      <div class="sched-ai-refine-bar">
        <div class="sched-ai-refine-top">
          <label for="schedAiRefineInput">AI 自然语言二次修正</label>
          ${pendingRefineUndoSnapshot ? `<button type="button" class="sched-ai-undo-btn" data-wb-act="undo-refine" title="恢复上次 AI 修正前的课表">撤销上次修正</button>` : ""}
        </div>
        <div class="sched-ai-refine-row">
          <input type="text" id="schedAiRefineInput" placeholder="如：把下午的课都往后挪一节；删掉体育；高数改成1-16周" ${aiImportRefining ? "disabled" : ""}>
          <button type="button" id="schedAiRefineBtn" class="sched-ai-refine-btn" data-wb-act="refine" ${aiImportRefining ? "disabled" : ""}>${aiImportRefining ? "修正中…" : "AI 修正"}</button>
        </div>
      </div>`;
    prevEl.classList.remove("hide");
    update_ai_confirm_btn();
  }

  function save_inline_wb_editor(idx) {
    if (!Array.isArray(pendingParsedCourses) || idx < 0 || idx >= pendingParsedCourses.length) return false;
    const box = $("schedAiPreview")?.querySelector(`[data-wb-editor="${idx}"]`);
    if (!box) return false;
    const getVal = k => String(box.querySelector(`[data-ed-k="${k}"]`)?.value || "").trim();
    const name = getVal("name");
    if (!name) {
      toast("课程名称不能为空");
      box.querySelector('[data-ed-k="name"]')?.focus();
      return false;
    }
    const day = Math.min(7, Math.max(1, parseInt(getVal("day"), 10) || 1));
    let start = Math.min(10, Math.max(1, parseInt(getVal("start"), 10) || 1));
    let end = Math.min(10, Math.max(1, parseInt(getVal("end"), 10) || start));
    if (end < start) { const tmp = start; start = end; end = tmp; }
    const weeks = getVal("weeks") || ("1-" + schedState.totalWeeks);
    const room = getVal("room");
    const teacher = getVal("teacher");
    const type = SCHED_TYPES_LIST.includes(getVal("type")) ? getVal("type") : "理论";
    pendingParsedCourses[idx] = { name, day, start, end, weeks, room, teacher, type };
    editingParsedIdx = -1;
    pendingParsedWarnings = audit_parsed_courses_client(pendingParsedCourses);
    render_ai_parsed_workbench();
    set_ai_import_status(`已更新课程，当前共 ${pendingParsedCourses.length} 条，核对无误后点击“确认导入课表”。`);
    toast("课程条目已更新");
    return true;
  }

  async function run_ai_schedule_refine() {
    if (aiImportRefining || !Array.isArray(pendingParsedCourses) || !pendingParsedCourses.length) return;
    const inp = $("schedAiRefineInput");
    const instruction = String(inp?.value || "").trim();
    if (!instruction) {
      toast("请先输入想让 AI 修改的内容");
      inp?.focus();
      return;
    }
    if (editingParsedIdx >= 0) save_inline_wb_editor(editingParsedIdx);
    aiImportRefining = true;
    schedAiUserAborted = false;
    const ctrl = new AbortController();
    activeSchedAiCtrl = ctrl;
    set_sched_ai_running(true);
    render_ai_parsed_workbench();
    set_ai_import_status("正在按你的要求批量修正课表（可随时点击“停止导入”）…");
    let timer = setTimeout(() => ctrl.abort(), 105000);
    try {
      const resp = await fetch(api_base + "/schedule/refine", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {})
        },
        body: JSON.stringify({ courses: pendingParsedCourses, instruction }),
        signal: ctrl.signal
      });
      const res = await resp.json().catch(() => ({}));
      if (activeSchedAiCtrl !== ctrl) return;
      if (resp.status === 401) return handle_session_expired();
      if (!resp.ok) throw new Error(res?.detail || res?.error || "课表修正失败，请重试");
      const updated = Array.isArray(res?.courses) ? res.courses : [];
      pendingRefineUndoSnapshot = pendingParsedCourses.map(c => ({ ...c }));
      pendingParsedCourses = updated;
      pendingParsedWarnings = Array.isArray(res?.warnings) ? res.warnings : audit_parsed_courses_client(updated);
      pendingParsedHealth = Number.isFinite(Number(res?.health_score)) ? Number(res.health_score) : null;
      pendingParsedWorkload = res?.workload || null;
      const d = res?.diff;
      pendingParsedDiffSummary = d ? `本次补丁：+${(d.added || []).length} / 改${(d.updated || []).length} / -${(d.deleted || []).length}${res?.scope_guard_reverted ? `（已拦截 ${res.scope_guard_reverted} 处越界修改）` : ""}` : "";
      editingParsedIdx = -1;
      aiImportRefining = false;
      render_ai_parsed_workbench();
      const summary = res?.summary || `AI 已完成课表修正（当前 ${updated.length} 条）`;
      set_ai_import_status(summary);
      toast(summary);
    } catch (err) {
      if (activeSchedAiCtrl !== ctrl) return;
      aiImportRefining = false;
      render_ai_parsed_workbench();
      if (schedAiUserAborted) {
        set_ai_import_status("已停止本次 AI 课表修正");
      } else {
        const msg = err?.name === "AbortError" ? "AI 修正超时，请重试" : (err?.message || "AI 修正失败，请重试");
        set_ai_import_status(msg, true);
        toast(msg);
      }
    } finally {
      clearTimeout(timer);
      if (activeSchedAiCtrl === ctrl) { activeSchedAiCtrl = null; set_sched_ai_running(false); }
    }
  }

  $("schedAiPreview")?.addEventListener("click", e => {
    const actEl = e.target.closest("[data-wb-act]");
    if (!actEl) return;
    const act = actEl.dataset.wbAct;
    const idx = Number(actEl.dataset.wbIdx);
    if (act === "add") {
      if (!Array.isArray(pendingParsedCourses)) pendingParsedCourses = [];
      pendingParsedCourses.push({
        name: "新课程",
        day: 1,
        start: 1,
        end: 2,
        weeks: "1-" + schedState.totalWeeks,
        room: "",
        teacher: "",
        type: "理论"
      });
      editingParsedIdx = pendingParsedCourses.length - 1;
      pendingParsedWarnings = audit_parsed_courses_client(pendingParsedCourses);
      render_ai_parsed_workbench();
      const row = $("schedAiPreview")?.querySelector(`[data-wb-row="${editingParsedIdx}"]`);
      row?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      row?.querySelector('[data-ed-k="name"]')?.focus();
      return;
    }
    if (act === "edit") {
      editingParsedIdx = editingParsedIdx === idx ? -1 : idx;
      render_ai_parsed_workbench();
      return;
    }
    if (act === "cancel") {
      editingParsedIdx = -1;
      render_ai_parsed_workbench();
      return;
    }
    if (act === "save") {
      save_inline_wb_editor(idx);
      return;
    }
    if (act === "del") {
      if (!Array.isArray(pendingParsedCourses) || idx < 0 || idx >= pendingParsedCourses.length) return;
      pendingParsedCourses.splice(idx, 1);
      if (editingParsedIdx === idx) editingParsedIdx = -1;
      else if (editingParsedIdx > idx) editingParsedIdx--;
      pendingParsedWarnings = audit_parsed_courses_client(pendingParsedCourses);
      render_ai_parsed_workbench();
      set_ai_import_status(pendingParsedCourses.length
        ? `已删除 1 条，剩余 ${pendingParsedCourses.length} 条课程待确认导入。`
        : "已清空全部识别结果，可重新识别或点击“+ 补加一条”手动录入。");
      return;
    }
    if (act === "clear-draft") {
      pendingParsedCourses = null;
      pendingParsedWarnings = [];
      pendingParsedNotes = "";
      pendingParsedHealth = null;
      pendingParsedSelfHealed = false;
      pendingParsedWorkload = null;
      pendingParsedDiffSummary = "";
      pendingRefineUndoSnapshot = null;
      editingParsedIdx = -1;
      clear_ai_import_draft();
      render_ai_parsed_workbench();
      set_ai_import_status("已清空暂存草稿，可重新上传文件或粘贴文字识别。");
      toast("已清空课表识别草稿");
      return;
    }
    if (act === "undo-refine") {
      if (!Array.isArray(pendingRefineUndoSnapshot) || !pendingRefineUndoSnapshot.length) return;
      pendingParsedCourses = pendingRefineUndoSnapshot;
      pendingRefineUndoSnapshot = null;
      pendingParsedDiffSummary = "已撤销上次 AI 修正";
      pendingParsedWarnings = audit_parsed_courses_client(pendingParsedCourses);
      render_ai_parsed_workbench();
      set_ai_import_status(`已恢复至修正前课表（共 ${pendingParsedCourses.length} 条）`);
      toast("已撤销上次修正");
      return;
    }
    if (act === "refine") {
      run_ai_schedule_refine();
    }
  });

  $("schedAiPreview")?.addEventListener("keydown", e => {
    if (e.key === "Enter" && e.target && e.target.id === "schedAiRefineInput") {
      e.preventDefault();
      run_ai_schedule_refine();
    }
  });

  window.extract_docx_for_ai = async function extract_docx_for_ai(file) {
    await window.load_ext_script_any([
      "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js",
      "https://cdn.jsdelivr.net/npm/mammoth@1.6.0/mammoth.browser.min.js",
      "https://unpkg.com/mammoth@1.6.0/mammoth.browser.min.js"
    ]);
    const buf = await file.arrayBuffer();
    const res = await window.mammoth.extractRawText({ arrayBuffer: buf });
    return { text: String(res?.value || "").trim() };
  };

  const openAiImportModal = () => {
    pendingAiFiles = [];
    editingParsedIdx = -1;
    aiImportRefining = false;
    if ($("schedAiFileLabel")) $("schedAiFileLabel").textContent = format_picked_ai_files_label([]);
    if ($("schedAiPasteText")) $("schedAiPasteText").value = "";

    const savedDraft = (!Array.isArray(pendingParsedCourses) || !pendingParsedCourses.length)
      ? load_ai_import_draft()
      : null;
    if (savedDraft) {
      pendingStartDate = savedDraft.startDate || null;
      pendingParsedCourses = savedDraft.courses;
      pendingParsedWarnings = normalize_ai_warnings(savedDraft.warnings);
      pendingParsedNotes = String(savedDraft.notes || "");
    }

    if (Array.isArray(pendingParsedCourses) && pendingParsedCourses.length) {
      render_ai_parsed_workbench();
      set_ai_import_status(`已自动恢复上次未导入的 ${pendingParsedCourses.length} 条识别草稿，可继续核对或点“清空草稿”重写。`);
    } else {
      pendingParsedCourses = null;
      pendingParsedWarnings = [];
      pendingParsedNotes = "";
      $("schedAiPreview")?.classList.add("hide");
      if ($("schedAiPreview")) $("schedAiPreview").innerHTML = "";
      update_ai_confirm_btn();
      set_ai_import_status("");
    }
    $("scheduleAiImportDialog")?.showModal();
  };

  $("schedImportImgBtn")?.addEventListener("click", openAiImportModal);
  $("closeSchedAiImportDlg")?.addEventListener("click", () => {
    save_ai_import_draft();
    $("scheduleAiImportDialog")?.close();
  });
  $("schedAiSaveCloseBtn")?.addEventListener("click", () => {
    const hasDraft = Array.isArray(pendingParsedCourses) && pendingParsedCourses.length > 0;
    save_ai_import_draft();
    $("scheduleAiImportDialog")?.close();
    if (hasDraft) toast(`已暂存 ${pendingParsedCourses.length} 条课表草稿，下次打开可继续核对`);
  });
  ["scheduleCourseDialog", "scheduleSettingDialog", "scheduleTimetableDialog", "scheduleAiImportDialog"].forEach(id => {
    const dlg = $(id);
    dlg?.addEventListener("click", e => {
      if (e.target === dlg) dlg.close();
    });
  });

  // 桌面端周次条、日期条、分段切换
  $("schedDeskWeekStrip")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-w]");
    if (!btn) return;
    schedState.selectedWeek = Number(btn.dataset.w);
    render_schedule_all();
  });
  $("schedDeskDateStrip")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-d]");
    if (!btn) return;
    schedState.selectedDay = Number(btn.dataset.d);
    render_schedule_all();
  });
  document.querySelectorAll(".sched-dseg-btn").forEach(b => {
    b.addEventListener("click", () => switch_desk_sched_tab(b.dataset.dtab));
  });

  $("schedulePage")?.addEventListener("change", e => {
    const startInp = e.target.closest("[data-manage-start]");
    if (startInp && startInp.value) {
      schedState.startDate = startInp.value;
      schedQueueSync();
      render_schedule_all();
      toast("开学日期已更新");
      return;
    }
    const wkInp = e.target.closest("[data-manage-weeks]");
    if (wkInp) {
      const v = Math.min(30, Math.max(1, parseInt(wkInp.value, 10) || 18));
      schedState.totalWeeks = v;
      if (schedState.selectedWeek > v) schedState.selectedWeek = v;
      schedQueueSync();
      render_schedule_all();
    }
  });

  $("schedulePage")?.addEventListener("click", e => {
    const delBtn = e.target.closest("[data-del-idx]");
    if (delBtn) {
      e.stopPropagation();
      const idx = Number(delBtn.dataset.delIdx);
      if (!confirm("确定删除这门课程吗？")) return;
      schedState.courses.splice(idx, 1);
      schedQueueSync();
      render_schedule_all();
      toast("已删除课程");
      return;
    }
    const mAct = e.target.closest("[data-manage-act]");
    if (mAct) {
      const act = mAct.dataset.manageAct;
      if (act === "back") { switch_desk_sched_tab("matrix"); switch_mob_sched_tab("today"); }
      else if (act === "ai-import") openAiImportModal();
      else if (act === "add") open_schedule_course_dlg(-1);
      else if (act === "export") {
        const data = { startDate: schedState.startDate, totalWeeks: schedState.totalWeeks, courses: schedState.courses };
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
        a.download = "超级课表备份_" + schedFmtDate(new Date()) + ".json";
        a.click();
        toast("已导出 JSON 备份");
      }
      else if (act === "import") $("schedImportFile")?.click();
      else if (act === "clear") {
        if (!confirm("确定清空所有已录入的课程吗？")) return;
        schedState.courses = [];
        schedQueueSync();
        render_schedule_all();
        toast("已清空课表");
      }
      return;
    }
    const act = e.target.closest("[data-empty-act]");
    if (!act) return;
    if (act.dataset.emptyAct === "add") open_schedule_course_dlg(-1);
    if (act.dataset.emptyAct === "img") openAiImportModal();
  });

  $("schedAiConfirmBtn")?.addEventListener("click", () => {
    if (!Array.isArray(pendingParsedCourses) || !pendingParsedCourses.length) return;
    if (editingParsedIdx >= 0) {
      if (!save_inline_wb_editor(editingParsedIdx)) return;
    }
    const mode = document.querySelector('input[name="schedImportMode"]:checked')?.value || "merge";
    if (pendingStartDate) schedState.startDate = pendingStartDate;
    pendingStartDate = null;
    schedState.courses = mode === "replace" ? pendingParsedCourses : [...schedState.courses, ...pendingParsedCourses];
    const count = pendingParsedCourses.length;
    pendingParsedCourses = null;
    pendingParsedWarnings = [];
    pendingParsedNotes = "";
    editingParsedIdx = -1;
    clear_ai_import_draft();
    schedQueueSync();
    render_schedule_all();
    $("scheduleAiImportDialog")?.close();
    toast(`已确认导入 ${count} 条课程，正在同步`);
  });

  $("schedImgFile")?.addEventListener("change", e => {
    const files = e.target.files;
    accept_picked_ai_files(files);
    e.target.value = "";
  });

  window.load_ext_script_any = function load_ext_script_any(urls) {
    return new Promise(async (resolve, reject) => {
      for (const url of urls) {
        if (document.querySelector(`script[src="${url}"]`)) { resolve(); return; }
        const ok = await new Promise(res => {
          const s = document.createElement("script");
          s.src = url;
          s.onload = () => res(true);
          s.onerror = () => { s.remove(); res(false); };
          document.head.appendChild(s);
        });
        if (ok) { resolve(); return; }
      }
      reject(new Error("解析组件加载失败，请检查网络连接"));
    });
  }

  function set_ai_import_status(msg, isErr) {
    const el = $("schedAiStatus");
    if (!el) return;
    if (!msg) { el.classList.add("hide"); return; }
    el.textContent = msg;
    el.classList.toggle("is-err", !!isErr);
    el.classList.remove("hide");
  }

  window.extract_pdf_for_schedule = async function extract_pdf_for_schedule(file) {
    set_ai_import_status("正在加载 PDF 解析引擎（含中文字库）…");
    await load_ext_script_any([
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js"
    ]);
    const pdfjsLib = window.pdfjsLib;
    if (!pdfjsLib) throw new Error("PDF 引擎初始化失败");
    const buf = await file.arrayBuffer();
    // 禁用跨域 Worker 并配置 CJK CMap（解决正方教务系统导出 PDF 非嵌入中文字体空白问题！）
    const pdf = await pdfjsLib.getDocument({
      data: buf,
      disableWorker: true,
      cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/standard_fonts/"
    }).promise;
    set_ai_import_status(`正在按表格版面精准提取 PDF（共 ${pdf.numPages} 页）…`);

    // 1. 版面感知分列重构：按“星期一~星期日”表头横坐标把跨页课程精准归入对应星期列并自动缝合跨页折行
    const DAYS = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7 };
    const dayOf = s => { const m = String(s).replace(/\s+/g, "").match(/^(?:星期|周)([一二三四五六日天])$/); return m ? DAYS[m[1]] : 0; };
    const pageItems = [];
    let flatText = "";
    const maxPages = Math.min(pdf.numPages, 8);
    for (let p = 1; p <= maxPages; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const line = tc.items.map(it => it.str).join(" ").trim();
      if (line) flatText += line + "\n";
      const items = [];
      for (const it of tc.items) {
        const str = String(it.str || "");
        if (!str.trim()) continue;
        const m = pdfjsLib.Util.transform(vp.transform, it.transform);
        const x = m[4], y = m[5], w = Number(it.width) || 0;
        items.push({ p, s: str, x, y, cx: x + w / 2, w });
      }
      pageItems.push({ p, items });
    }

    let cols = null;
    for (const pg of pageItems) {
      const hs = pg.items.map(i => ({ i, d: dayOf(i.s) })).filter(o => o.d);
      if (hs.length >= 5) {
        const ys = hs.map(o => o.i.y).sort((a, b) => a - b);
        const mid = ys[Math.floor(ys.length / 2)];
        const row = hs.filter(o => Math.abs(o.i.y - mid) < 16).sort((a, b) => a.d - b.d);
        if (row.length >= 5) {
          cols = row.map(o => ({ d: o.d, x: o.i.x, cx: o.i.cx }));
          cols.hy = mid;
          break;
        }
      }
    }

    if (cols) {
      const gaps = [];
      for (let k = 1; k < cols.length; k++) gaps.push(cols[k].cx - cols[k - 1].cx);
      const colW = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)] || 100;
      const leftBound = cols[0].cx - colW * 0.52;
      const rightBound = cols[cols.length - 1].cx + colW * 0.55;
      const perDay = new Map();
      const misc = [];
      for (const pg of pageItems) {
        const footerIt = pg.items.find(it => /^其他课程[：:]/.test(it.s.trim()));
        const footerY = footerIt ? footerIt.y - 6 : 99999;
        for (const it of pg.items) {
          if (dayOf(it.s)) continue;
          if (pg.p === 1 && it.y <= cols.hy + 6) continue;
          if (it.y >= footerY || it.w > colW * 1.35) { misc.push(it); continue; }
          if (it.x < leftBound - 10 || it.x > rightBound) continue;
          let best = cols[0], bd = Infinity;
          for (const c of cols) {
            const dd = Math.abs((it.x + Math.min(it.w, colW) * 0.3) - c.cx);
            if (dd < bd) { bd = dd; best = c; }
          }
          if (!perDay.has(best.d)) perDay.set(best.d, []);
          perDay.get(best.d).push(it);
        }
      }
      const nm = ["", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"];
      const out = [];
      for (const c of cols) {
        out.push(`【${nm[c.d]}】`);
        const arr = (perDay.get(c.d) || []).sort((a, b) => (a.p - b.p) || (a.y - b.y) || (a.x - b.x));
        let cur = "", prev = null;
        for (const it of arr) {
          const piece = it.s.replace(/\s+/g, "");
          if (!prev) cur = piece;
          else {
            const samePage = it.p === prev.p;
            const dy = samePage ? (it.y - prev.y) : 999;
            const startsCourse = /[★☆◆■]$/.test(piece) && !/^[:：\/(（]/.test(piece);
            const endsPrevCourse = /(?:教师[:：][\u4e00-\u9fa5]{2,4}|职称[:：][^\n/]{2,10})$/.test(cur) && !/^[\/:：]/.test(piece);
            const pageBreakContinue = !samePage && (/^(?:\(\d+-\d+节\)|[\u4e00-\u9fa5]{1,3}\/职称)/.test(piece) || /[★☆◆■]$/.test(cur) || /教师[:：][\u4e00-\u9fa5]{1,2}$/.test(cur));
            if (pageBreakContinue) cur += piece;
            else if (!samePage || dy > 18 || (endsPrevCourse && dy > 6) || (startsCourse && dy > 8 && cur.includes("教师"))) {
              if (cur) out.push(cur);
              cur = piece;
            } else cur += piece;
          }
          prev = it;
        }
        if (cur) out.push(cur);
      }
      if (misc.length) {
        out.push("【其他说明】");
        misc.sort((a, b) => (a.p - b.p) || (a.y - b.y) || (a.x - b.x));
        out.push(misc.map(m => m.s.trim()).join(" "));
      }
      const structuredText = out.join("\n").trim();
      if (structuredText.length >= 40) return { text: structuredText };
    }

    if (flatText.trim().length >= 30) {
      return { text: flatText.trim() };
    }
    // 2. 扫描版 PDF：最多渲染前 4 页高清图（避免漏掉第 2 页！）
    const renderCount = Math.min(pdf.numPages, 4);
    set_ai_import_status(`检测到扫描版 PDF，正在将前 ${renderCount} 页转为高清图片识别…`);
    const imgs = [];
    for (let p = 1; p <= renderCount; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 2.2 });
      const canvas = document.createElement("canvas");
      canvas.width = vp.width; canvas.height = vp.height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      imgs.push(canvas.toDataURL("image/jpeg", 0.90));
    }
    return { images: imgs, image: imgs[0] };
  }

  window.extract_xlsx_for_schedule = async function extract_xlsx_for_schedule(file) {
    set_ai_import_status("正在加载表格解析引擎…");
    await load_ext_script_any([
      "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js",
      "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js",
      "https://unpkg.com/xlsx@0.18.5/dist/xlsx.full.min.js"
    ]);
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: "array" });
    let txt = "";
    for (const name of wb.SheetNames.slice(0, 3)) {
      txt += `[工作表:${name}]\n` + window.XLSX.utils.sheet_to_csv(wb.Sheets[name]) + "\n";
    }
    return { text: txt };
  }

  // 拖拽文件支持（支持多张课表截图）
  const dropEl = $("schedAiPickFileBtn");
  if (dropEl) {
    dropEl.addEventListener("dragover", e => { e.preventDefault(); dropEl.style.borderColor = "var(--blue)"; });
    dropEl.addEventListener("dragleave", () => { dropEl.style.borderColor = ""; });
    dropEl.addEventListener("drop", e => {
      e.preventDefault();
      dropEl.style.borderColor = "";
      if (e.dataTransfer?.files?.length) accept_picked_ai_files(e.dataTransfer.files);
    });
  }

  $("schedAiRunBtn")?.addEventListener("click", async () => {
    const pasted = ($("schedAiPasteText")?.value || "").trim();
    if (!pendingAiFiles.length && !pasted) {
      set_ai_import_status("请先选择课表文件，或粘贴课表文字", true);
      return;
    }
    const mode = document.querySelector('input[name="schedImportMode"]:checked')?.value || "merge";
    const btn = $("schedAiRunBtn");
    schedAiUserAborted = false;
    resetParsePreview();
    set_sched_ai_running(true);
    set_ai_import_status("正在准备高清识图与课表解析…");
    schedSetSyncLabel("AI 深度解析中…", true);

    let localTick = null;
    let ctrl = new AbortController();
    activeSchedAiCtrl = ctrl;
    let timeoutId = null;

    try {
      let payload = {};
      if (pendingAiFiles.length) {
        const first = pendingAiFiles[0];
        const fname = (first.name || "").toLowerCase();
        const ftype = (first.type || "").toLowerCase();
        const isImg = ftype.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/.test(fname);
        if (isImg) {
          set_ai_import_status(`正在高清预处理 ${pendingAiFiles.length} 张课表图片…`);
          const imgs = [];
          for (const f of pendingAiFiles.slice(0, 4)) {
            if (schedAiUserAborted || ctrl.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
            const slices = await compress_sched_image_slices(f);
            for (const s of slices) {
              if (imgs.length < 6) imgs.push(s);
            }
          }
          payload.images = imgs;
          payload.image = imgs[0];
          if (pasted) payload.text = pasted;
        } else if (ftype === "application/pdf" || fname.endsWith(".pdf")) {
          payload = await extract_pdf_for_schedule(first);
          if (pasted) payload.text = (payload.text ? payload.text + "\n" : "") + pasted;
        } else if (fname.endsWith(".xlsx") || fname.endsWith(".xls")) {
          payload = await extract_xlsx_for_schedule(first);
          if (pasted) payload.text += "\n" + pasted;
        } else if (fname.endsWith(".docx")) {
          set_ai_import_status("正在读取 Word 文档内容…");
          payload = await window.extract_docx_for_ai(first);
          if (pasted) payload.text = (payload.text ? payload.text + "\n" : "") + pasted;
        } else if (fname.endsWith(".json")) {
          const raw = await first.text();
          if (activeSchedAiCtrl !== ctrl) return;
          try {
            const j = JSON.parse(raw);
            const arr = Array.isArray(j) ? j : (Array.isArray(j.courses) ? j.courses : null);
            if (arr && arr.length && arr[0].name && arr[0].day) {
              pendingParsedCourses = arr;
              pendingParsedWarnings = audit_parsed_courses_client(arr);
              pendingParsedNotes = "已直接载入标准课表文件，可在下方核对或修改后确认导入。";
              editingParsedIdx = -1;
              pendingStartDate = j.startDate || null;
              render_ai_parsed_workbench();
              set_ai_import_status(`已解析出 ${arr.length} 条课程，核对无误后点击“确认导入课表”。`);
              return;
            }
          } catch {}
          payload.text = raw + (pasted ? "\n" + pasted : "");
        } else {
          payload.text = (await first.text()) + (pasted ? "\n" + pasted : "");
        }
      } else {
        payload.text = pasted;
      }

      if (schedAiUserAborted || ctrl.signal.aborted) {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      }

      const startedAt = Date.now();
      let lastStage = payload.images?.length
        ? (payload.images.length > pendingAiFiles.length
            ? "已自动切分长图，正在高清逐格识图…"
            : "正在高清识图并逐列核对星期与节次…")
        : "正在用强力 AI 深度思考解析课表结构…";
      set_ai_import_status(`${lastStage}（可随时点击“停止导入”）`);

      localTick = setInterval(() => {
        const sec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        set_ai_import_status(`${lastStage}（已用时 ${sec} 秒）`);
      }, 1000);

      timeoutId = setTimeout(() => ctrl.abort(), 185000);

      pendingParsedCourses = [];
      pendingParsedWarnings = [];
      pendingParsedDiffSummary = "";
      pendingRefineUndoSnapshot = null;
      const resp = await fetch(api_base + "/schedule/parse", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {})
        },
        body: JSON.stringify({ ...payload, stream: true }),
        signal: ctrl.signal
      });

      if (activeSchedAiCtrl !== ctrl) return;
      if (resp.status === 401) return handle_session_expired();
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      let res = null;

      if (ct.includes("text/event-stream") && resp.body) {
        const reader = resp.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (activeSchedAiCtrl !== ctrl) return;
          buf += done ? dec.decode() : dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = done ? "" : lines.pop() || "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const d = line.slice(5).trim();
            if (!d || d === "[DONE]") continue;
            let ev = null;
            try { ev = JSON.parse(d); } catch { continue; }
            if (ev.type === "progress" && ev.stage) {
              lastStage = ev.stage;
              const sec = Number.isFinite(ev.elapsed) ? ev.elapsed : Math.round((Date.now() - startedAt) / 1000);
              set_ai_import_status(`${lastStage}（已用时 ${sec} 秒）`);
            } else if (ev.type === "course" && ev.course) {
              set_ai_import_status("已识别课程：" + (ev.course.name || "") + "，正在核对完整课表…");
            } else if (ev.type === "result") {
              res = ev;
            } else if (ev.type === "error") {
              throw new Error(ev.detail || ev.error || "课表解析失败");
            }
          }
          if (done) break;
        }
      } else {
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data?.detail || data?.error || data?.message || `课表解析失败（HTTP ${resp.status}）`);
        res = data;
      }

      if (activeSchedAiCtrl !== ctrl) return;
      const parsed = Array.isArray(res?.courses) ? res.courses : [];
      if (!parsed.length) {
        resetParsePreview();
        set_ai_import_status(!res ? "解析连接中断，未收到完整课表，请重试" : "未识别到有效课程，请确认内容清晰或尝试直接粘贴文字", true);
        return;
      }

      pendingParsedCourses = parsed;
      pendingParsedWarnings = Array.isArray(res?.warnings) ? res.warnings : audit_parsed_courses_client(parsed);
      pendingParsedNotes = String(res?.notes || "").trim();
      pendingParsedHealth = Number.isFinite(Number(res?.health_score)) ? Number(res.health_score) : null;
      pendingParsedSelfHealed = res?.self_healed === true;
      pendingParsedWorkload = res?.workload || null;
      pendingParsedDiffSummary = "";
      editingParsedIdx = -1;
      render_ai_parsed_workbench();
      requestAnimationFrame(() => $("schedAiPreview")?.scrollIntoView({ behavior: "smooth", block: "start" }));
      schedSetSyncLabel("识别完成，待确认", false);
      set_ai_import_status(pendingParsedWarnings.length
        ? `识别完成！共 ${parsed.length} 条课程（含 ${pendingParsedWarnings.length} 处提醒），修改核对后点“确认导入课表”。`
        : `识别完成！共 ${parsed.length} 条课程，可在下方微调或直接点击“确认导入课表”。`);
    } catch (err) {
      if (activeSchedAiCtrl !== ctrl) return;
      resetParsePreview();
      if (schedAiUserAborted) {
        schedSetSyncLabel("已停止解析", false);
        set_ai_import_status("已停止本次 AI 导入，可重新选择文件或再次识别");
      } else {
        schedSetSyncLabel("导入失败", false);
        const msg = err && err.name === "AbortError"
          ? "深度解析超时，建议分批上传或改用文字/表格导入"
          : (err?.message || "课表解析失败，请重试");
        set_ai_import_status(msg, true);
      }
    } finally {
      if (localTick) clearInterval(localTick);
      if (timeoutId) clearTimeout(timeoutId);
      if (activeSchedAiCtrl === ctrl) { activeSchedAiCtrl = null; set_sched_ai_running(false); }
    }
  });

  // 可视化周次点选器双向联动
  $("scWeeksGrid")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-wk]");
    if (!btn) return;
    const wk = Number(btn.dataset.wk);
    const set = schedParseWeeks($("scWeeks")?.value || "");
    if (set.has(wk)) set.delete(wk); else set.add(wk);
    $("scWeeks").value = format_sched_weeks_set(set);
    render_sched_weeks_grid();
  });
  $("scWeeks")?.addEventListener("input", render_sched_weeks_grid);
  document.querySelectorAll("[data-wq]").forEach(btn => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.wq;
      const set = new Set();
      if (mode === "all") for (let w = 1; w <= schedState.totalWeeks; w++) set.add(w);
      if (mode === "odd") for (let w = 1; w <= schedState.totalWeeks; w += 2) set.add(w);
      if (mode === "even") for (let w = 2; w <= schedState.totalWeeks; w += 2) set.add(w);
      $("scWeeks").value = format_sched_weeks_set(set);
      render_sched_weeks_grid();
    });
  });

  // 复制为新课程
  $("btnSchedDuplicateCourse")?.addEventListener("click", () => {
    schedState.editingIdx = -1;
    $("schedCourseDlgTitle").textContent = "复制为新课程（请修改星期或节次）";
    $("btnSchedDeleteCourse")?.classList.add("hide");
    $("schedEditToolsRow")?.classList.add("hide");
    toast("已切换为新建副本，改好时间后点保存即可");
  });

  // 一键记为待办
  $("btnSchedToTask")?.addEventListener("click", async () => {
    const name = ($("scName")?.value || "").trim();
    if (!name) return;
    const note = prompt("输入这门课的待办内容：", `【${name}】完成课后作业`);
    if (!note || !note.trim()) return;
    try {
      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({ title: note.trim(), due_date: "" })
      });
      if (typeof load_tasks === "function") load_tasks();
      toast("已添加到「我的待办」");
    } catch (err) {
      toast(err?.message || "添加待办失败");
    }
  });
})();

async function execute_single_schedule_act(act) {
  const courses = Array.isArray(act.courses) ? act.courses : [];
  const hasStart = /^\d{4}-\d{2}-\d{2}$/.test(String(act.start_date || ""));
  const hasWeeks = Number(act.total_weeks) >= 1 && Number(act.total_weeks) <= 30;
  if (hasStart) schedState.startDate = act.start_date;
  if (hasWeeks) schedState.totalWeeks = Number(act.total_weeks);

  if (act.mode === "merge" && courses.length) {
    schedState.courses = [...schedState.courses, ...courses];
  } else if (act.mode === "replace" && courses.length) {
    schedState.courses = courses;
  } else if (act.mode === "delete" && act.match) {
    const targetName = String(act.match.name || "").trim();
    const targetDay = act.match.day ? Number(act.match.day) : 0;
    const targetStart = act.match.start ? Number(act.match.start) : 0;
    schedState.courses = schedState.courses.filter(c => {
      const nameOk = !targetName || String(c.name || "").includes(targetName);
      const dayOk = !targetDay || Number(c.day) === targetDay;
      const startOk = !targetStart || Number(c.start) === targetStart;
      return !(nameOk && dayOk && startOk);
    });
  }
  schedQueueSync();
  render_schedule_all();
}

async function apply_ai_schedule_action(rawText, toolsEl, opts = {}) {
  if (!toolsEl || toolsEl.dataset.schedRendered) return;
  const allowWrite = opts && opts.allowWrite === true;
  const allowNav = opts && opts.allowNav === true;
  const txt = String(rawText || "");
  const actions = [];

  const agentMatches = [...txt.matchAll(/<!--\s*AGENT_ACTIONS\s*([\s\S]*?)\s*(?:AGENT_ACTIONS)?-->/g)];
  for (const m of agentMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed)) actions.push(...parsed);
      else if (parsed && typeof parsed === "object") actions.push(parsed);
    } catch {}
  }
  const schedMatches = [...txt.matchAll(/<!--\s*SCHEDULE_ACTION\s*([\s\S]*?)\s*(?:SCHEDULE_ACTION)?-->/g)];
  for (const m of schedMatches) {
    try {
      const obj = JSON.parse(m[1].trim());
      if (obj && obj.mode) actions.push({ type: "schedule", ...obj });
    } catch {}
  }

  if (!actions.length) return;
  toolsEl.dataset.schedRendered = "1";

  const plainAnswerLen = txt.replace(hidden_meta_block_re, "").trim().length;
  const deferNavAsCard = plainAnswerLen > 45;
  const PAGE_LABELS = {
    home: "总览工作台", notices: "通知公告", tasks: "我的待办", ai: "校务指南 AI",
    knowledge: "校规制度库", schedule: "超级课表", parser: "群通知拆解",
    academic: "学业与奖助", guide: "校园办事向导", schedtools: "超级课表助手",
    users: "用户管理", analytics: "数据统计"
  };
  const TOOL_LABELS = {
    notice_parser: "群通知拆解", parser: "群通知拆解",
    gpa_calc: "GPA 绩点计算", academic_check: "学业与奖助自查", academic: "学业与奖助自查",
    eligibility: "奖助资格自查", guide_wizard: "校园办事向导", guide: "校园办事向导",
    sched_tools: "超级课表助手", sched_exams: "考试倒计时", sched_free: "本周空档查询",
    sched_ics: "导出日历 (.ics)", custom_kb: "新增校规文件", school_picker: "切换目标高校"
  };

  const autoLogs = [];
  const confirmActs = [];

  for (const act of actions) {
    if (!act || !act.type) continue;
    if (act.type === "open_doc" && act.title) {
      if (!allowNav && !allowWrite) continue;
      const docTitle = String(act.title || "").trim();
      if (docTitle && typeof open_doc_reader === "function") {
        if (deferNavAsCard) {
          confirmActs.push({ type: "nav_card", icon: "book", label: `查阅校规原文《${docTitle}》`, btnText: "立即查看原文", run: () => open_doc_reader(docTitle) });
        } else {
          autoLogs.push(`已为你打开校规原文《${docTitle}》`);
          setTimeout(() => open_doc_reader(docTitle), 320);
        }
      }
    } else if (act.type === "navigate" && act.page) {
      if (!allowNav && !allowWrite) continue;
      const allowedPages = new Set(["home", "notices", "tasks", "ai", "knowledge", "schedule", "parser", "academic", "guide", "schedtools", "users", "analytics"]);
      if (allowedPages.has(act.page)) {
        const pLabel = PAGE_LABELS[act.page] || act.page;
        const studioPages = new Set(["parser", "academic", "guide", "schedtools", "schedule", "tasks"]);
        const canInStudio = cur_page === "ai" && studioPages.has(act.page) && typeof window.open_ai_studio === "function";
        if (deferNavAsCard) {
          confirmActs.push({
            type: "nav_card",
            icon: act.page === "schedule" ? "calendar" : (act.page === "tasks" ? "check-square" : "sparkles"),
            shortLabel: pLabel,
            label: canInStudio ? `在工具舱打开「${pLabel}」` : `前往「${pLabel}」`,
            btnText: canInStudio ? `同屏打开${pLabel}` : "立即跳转",
            fullPage: canInStudio ? act.page : "",
            run: () => (canInStudio ? window.open_ai_studio(act.page) : go(act.page))
          });
        } else {
          autoLogs.push(`已为你打开「${pLabel}」`);
          setTimeout(() => (canInStudio ? window.open_ai_studio(act.page) : go(act.page)), 360);
        }
      }
    } else if (act.type === "open_tool" && act.tool) {
      if (!allowNav && !allowWrite) continue;
      const tLabel = TOOL_LABELS[act.tool] || "校务工具";
      if (deferNavAsCard) {
        confirmActs.push({ type: "nav_card", icon: "sparkles", label: `打开「${tLabel}」`, btnText: `打开${tLabel}`, run: () => window.invoke_campus_tool?.(act.tool, act) });
      } else {
        autoLogs.push(`已为你打开「${tLabel}」`);
        setTimeout(() => window.invoke_campus_tool?.(act.tool, act), 320);
      }
    } else if (act.type === "prefill_guide") {
      if (!allowNav && !allowWrite) continue;
      if (deferNavAsCard) {
        confirmActs.push({ type: "nav_card", icon: "clipboard", label: "打开校园办事向导并预填申请表", btnText: "前往办事向导", run: () => window.invoke_campus_tool?.("guide_wizard", act) });
      } else {
        autoLogs.push(`已为你打开办事向导并预填申请表`);
        setTimeout(() => window.invoke_campus_tool?.("guide_wizard", act), 320);
      }
    } else if (act.type === "check_eligibility") {
      if (!allowNav && !allowWrite) continue;
      if (deferNavAsCard) {
        confirmActs.push({ type: "nav_card", icon: "award", label: "打开奖助资格自查（已同步条件）", btnText: "前往奖助自查", run: () => window.invoke_campus_tool?.("eligibility", act) });
      } else {
        autoLogs.push(`已为你打开奖助资格自查`);
        setTimeout(() => window.invoke_campus_tool?.("eligibility", act), 320);
      }
    } else if (act.type === "import_gpa" && Array.isArray(act.courses) && act.courses.length) {
      confirmActs.push(act);
    } else if (act.type === "add_exams" && Array.isArray(act.items) && act.items.length) {
      confirmActs.push(act);
    } else if (act.type === "add_custom_kb" && me?.role === "admin") {
      autoLogs.push(`已为你打开新增校规文件表单`);
      setTimeout(() => window.open_custom_doc_dialog?.(act), 320);
    } else if (!allowWrite) {
      // 第三道物理安全锁：后端未授权写操作时，前端绝不静默执行任何待办/课表/公告写入
      continue;
    } else if (act.type === "add_tasks" && Array.isArray(act.items) && act.items.length) {
      const validItems = act.items.slice(0, 6).filter(it => String(it?.title || "").trim());
      if (validItems.length) confirmActs.push({ ...act, items: validItems });
    } else if ((act.type === "complete_task" || act.type === "delete_task") && act.id) {
      confirmActs.push(act);
    } else if (act.type === "schedule") {
      confirmActs.push(act);
    } else if (act.type === "publish_notice" && me?.role === "admin") {
      confirmActs.push(act);
    }
  }

  if (autoLogs.length) {
    const noteEl = document.createElement("div");
    noteEl.className = "sched-chat-confirm";
    noteEl.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>${schedEsc(autoLogs.join("；"))}</span></div>`;
    toolsEl.parentElement?.insertBefore(noteEl, toolsEl.nextSibling);
    toast(autoLogs[0]);
  }

  if (confirmActs.some(a => a.type === "add_tasks")) {
    toolsEl.querySelector(".todo-action-btn")?.classList.add("hide");
  }

  if (confirmActs.length) {
    const hub = document.createElement("div");
    hub.className = confirmActs.length >= 2 ? "ai-hub-card is-multi" : "ai-hub-card";

    const getTabMeta = act => {
      if (act.type === "add_tasks") return { icon: "check-square", text: `待办 (${act.items.length})` };
      if (act.type === "complete_task") return { icon: "check-square", text: "完成待办" };
      if (act.type === "delete_task") return { icon: "trash", text: "删除待办" };
      if (act.type === "schedule") return { icon: "calendar", text: `课表${Array.isArray(act.courses) && act.courses.length ? ` (${act.courses.length})` : ""}` };
      if (act.type === "publish_notice") return { icon: "bell", text: "发布公告" };
      if (act.type === "import_gpa") return { icon: "gauge", text: `GPA (${act.courses.length})` };
      if (act.type === "add_exams") return { icon: "clock", text: `考试 (${act.items.length})` };
      return { icon: act.icon || "sparkles", text: act.shortLabel || String(act.btnText || act.label || "工具").replace(/^(立即|同屏|打开|前往)/, "").slice(0, 8) };
    };

    const tabBar = confirmActs.length >= 2 ? document.createElement("div") : null;
    if (tabBar) {
      tabBar.className = "ai-hub-tabs";
      tabBar.setAttribute("role", "tablist");
      hub.appendChild(tabBar);
    }

    const bodyHost = document.createElement("div");
    bodyHost.className = "ai-hub-body";
    hub.appendChild(bodyHost);

    const panes = [];
    const tabBtns = [];

    const activateIdx = i => {
      tabBtns.forEach((b, idx) => {
        b.classList.toggle("active", idx === i);
        b.setAttribute("aria-selected", idx === i ? "true" : "false");
      });
      panes.forEach((p, idx) => p.classList.toggle("hide", idx !== i));
    };

    const markTabDone = i => {
      if (tabBtns[i]) tabBtns[i].classList.add("is-done");
    };

    confirmActs.forEach((act, idx) => {
      if (tabBar) {
        const meta = getTabMeta(act);
        const tb = document.createElement("button");
        tb.type = "button";
        tb.className = "ai-hub-tab" + (idx === 0 ? " active" : "");
        tb.setAttribute("role", "tab");
        tb.setAttribute("aria-selected", idx === 0 ? "true" : "false");
        tb.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-${schedEsc(meta.icon)}"/></svg><span>${schedEsc(meta.text)}</span>`;
        tb.onclick = () => activateIdx(idx);
        tabBar.appendChild(tb);
        tabBtns.push(tb);
      }

      const card = document.createElement("div");
      card.className = "ai-hub-pane" + (idx === 0 ? "" : " hide");

      if (act.type === "nav_card") {
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-${schedEsc(act.icon || "sparkles")}"/></svg><span>${schedEsc(act.label)}</span></div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="go">${schedEsc(act.btnText || "立即打开")}</button>
            ${act.fullPage ? `<button type="button" class="sched-btn-ghost" data-act="full">全页查看</button>` : ""}
          </div>`;
        card.querySelector('[data-act="go"]').onclick = () => {
          if (typeof act.run === "function") act.run();
        };
        card.querySelector('[data-act="full"]')?.addEventListener("click", () => go(act.fullPage));
      } else if (act.type === "add_tasks") {
        const previewLines = act.items.map(it =>
          `• ${schedEsc(it.title)}${it.due_date ? "（截止 " + schedEsc(it.due_date) + "）" : ""}`
        ).join("<br>");
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check-square"/></svg><span>待确认添加 ${act.items.length} 条待办</span></div>
          <div class="sched-chat-confirm-list">${previewLines}</div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认加入待办</button>
            <button type="button" class="sched-btn-ghost" data-act="open-studio">查看我的待办</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">暂不添加</button>
          </div>`;
        card.querySelector('[data-act="open-studio"]')?.addEventListener("click", () => window.open_ai_studio?.("tasks"));
        card.querySelector('[data-act="confirm"]').onclick = async () => {
          let added = 0;
          for (const it of act.items) {
            try {
              await api("/tasks", {
                method: "POST",
                body: JSON.stringify({ title: String(it.title).trim(), due_date: String(it.due_date || "").trim() })
              });
              added++;
            } catch {}
          }
          try {
            tasks = await api("/tasks");
            render_tasks();
            render_home();
            window.refresh_ai_studio_live?.();
          } catch {}
          toast(added ? `已添加 ${added} 条待办` : "添加待办失败");
          markTabDone(idx);
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已确认添加 ${added} 条待办</span></div>`;
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已忽略该待办建议</span></div>`;
          toast("已忽略该待办建议");
        };
      } else if (act.type === "complete_task") {
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check-square"/></svg><span>待确认完成待办：「${schedEsc(act.title || act.id)}」</span></div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认标记完成</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">取消</button>
          </div>`;
        card.querySelector('[data-act="confirm"]').onclick = async () => {
          try {
            await api("/tasks/" + Number(act.id), { method: "PATCH", body: JSON.stringify({ status: "completed" }) });
            tasks = await api("/tasks");
            render_tasks();
            render_home();
            window.refresh_ai_studio_live?.();
            toast("已标记为完成");
            markTabDone(idx);
            card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已标记完成「${schedEsc(act.title || act.id)}」</span></div>`;
          } catch { toast("操作失败"); }
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消操作</span></div>`;
        };
      } else if (act.type === "delete_task") {
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg><span>待确认删除待办：「${schedEsc(act.title || act.id)}」</span></div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认删除</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">取消</button>
          </div>`;
        card.querySelector('[data-act="confirm"]').onclick = async () => {
          try {
            await api("/tasks/" + Number(act.id), { method: "DELETE" });
            tasks = await api("/tasks");
            render_tasks();
            render_home();
            window.refresh_ai_studio_live?.();
            toast("已删除待办");
            markTabDone(idx);
            card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已删除待办「${schedEsc(act.title || act.id)}」</span></div>`;
          } catch { toast("删除失败"); }
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消删除</span></div>`;
        };
      } else if (act.type === "schedule") {
        const courses = Array.isArray(act.courses) ? act.courses : [];
        const isReplace = act.mode === "replace";
        const previewLines = courses.slice(0, 5).map(c =>
          `• ${SCHED_DAY_SHORT[c.day] || ""} 第${c.start}-${c.end}节《${schedEsc(c.name)}》${c.room ? " @ " + schedEsc(c.room) : ""}`
        ).join("<br>");
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico ico-star" aria-hidden="true"><use href="#i-ai-brand"/></svg><span>${isReplace ? `待确认：整套替换为 ${courses.length} 条新课程` : `待确认：更新超级课表（${courses.length ? courses.length + " 条课程" : "课表调整"}）`}</span></div>
          ${previewLines ? `<div class="sched-chat-confirm-list">${previewLines}${courses.length > 5 ? `<br>…等共 ${courses.length} 条` : ""}</div>` : ""}
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">${isReplace ? "确认覆盖并同步" : "确认写入课表"}</button>
            <button type="button" class="sched-btn-ghost" data-act="open-studio">同屏对照课表</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">暂不应用</button>
          </div>`;
        card.querySelector('[data-act="open-studio"]')?.addEventListener("click", () => window.open_ai_studio?.("schedule"));
        card.querySelector('[data-act="confirm"]').onclick = async () => {
          await execute_single_schedule_act(act);
          window.refresh_ai_studio_live?.();
          toast("已确认更新课表并同步云端");
          markTabDone(idx);
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已写入超级课表并同步云端</span></div>`;
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消课表修改</span></div>`;
          toast("已取消课表修改");
        };
      } else if (act.type === "publish_notice") {
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico ico-star" aria-hidden="true"><use href="#i-bell"/></svg><span>管理员公告待确认：《${schedEsc(act.title || "校园通知")}》</span></div>
          <div class="sched-chat-confirm-list">${schedEsc(String(act.body || "").slice(0, 140))}</div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认发布全校公告</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">取消</button>
          </div>`;
        card.querySelector('[data-act="confirm"]').onclick = async () => {
          try {
            await api("/notices", {
              method: "POST",
              body: JSON.stringify({
                title: act.title || "校园通知",
                category: act.category || "校园通知",
                audience: act.audience || "全体学生",
                body: act.body || "",
                deadline: act.deadline || ""
              })
            });
            await refresh();
            toast("公告已正式发布");
            markTabDone(idx);
            card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已正式发布通知公告</span></div>`;
          } catch (err) {
            toast(err?.message || "发布失败");
          }
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消发布</span></div>`;
        };
      } else if (act.type === "import_gpa") {
        const list = act.courses.slice(0, 12);
        const preview = list.map(c => `• ${schedEsc(c.name)}（${Number(c.credit) || 3} 学分 · ${Number(c.score) || 0} 分）`).join("<br>");
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-gauge"/></svg><span>待确认：导入 ${list.length} 门课程并同屏打开 GPA 换算</span></div>
          <div class="sched-chat-confirm-list">${preview}</div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认导入并同屏核算</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">取消</button>
          </div>`;
        card.querySelector('[data-act="confirm"]').onclick = () => {
          window.invoke_campus_tool?.("import_gpa", { courses: list });
          markTabDone(idx);
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已导入 ${list.length} 门课程并在工具舱打开 GPA 核算</span></div>`;
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消导入</span></div>`;
        };
      } else if (act.type === "add_exams") {
        const list = act.items.slice(0, 8);
        const preview = list.map(it => `• ${schedEsc(it.title)}${it.date ? "（" + schedEsc(it.date) + "）" : ""}${it.place ? " @ " + schedEsc(it.place) : ""}`).join("<br>");
        card.innerHTML = `
          <div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-clock"/></svg><span>待确认：加入 ${list.length} 场考试倒计时</span></div>
          <div class="sched-chat-confirm-list">${preview}</div>
          <div class="sched-chat-confirm-actions">
            <button type="button" class="sched-btn-primary" data-act="confirm">确认写入并同屏查看</button>
            <button type="button" class="sched-btn-ghost" data-act="cancel">取消</button>
          </div>`;
        card.querySelector('[data-act="confirm"]').onclick = () => {
          window.invoke_campus_tool?.("add_exams", { items: list });
          markTabDone(idx);
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg><span>已写入考试倒计时并在工具舱打开</span></div>`;
        };
        card.querySelector('[data-act="cancel"]').onclick = () => {
          card.innerHTML = `<div class="sched-chat-confirm-head"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg><span>已取消写入</span></div>`;
        };
      }

      bodyHost.appendChild(card);
      panes.push(card);
    });

    if (panes.length) {
      toolsEl.parentElement?.insertBefore(hub, toolsEl.nextSibling);
    }
  }
}

(function init_all_dialog_swipe_to_close() {
  const hasScrolledDescendant = (target, stopAt) => {
    let el = target instanceof Element ? target : target?.parentElement;
    while (el && el !== stopAt) {
      if (el.scrollTop > 1) return true;
      el = el.parentElement;
    }
    if (stopAt.scrollTop > 1) return true;
    // 还要检查弹窗内部的主滚动容器（如 .ct-body / .spotlight-body / .school-list / .sched-ai-body），即便手指落点在卡片间隙
    const mainBodies = stopAt.querySelectorAll(".ct-body, .spotlight-body, .school-list, .sched-ai-body, .sched-ai-preview, .sched-dlg-form");
    for (const b of mainBodies) {
      if (b.scrollTop > 1) return true;
    }
    return false;
  };

  const isHorizontalScroller = (target, stopAt) => {
    let el = target instanceof Element ? target : target?.parentElement;
    while (el && el !== stopAt) {
      if (el.scrollWidth > el.clientWidth + 4) {
        const ox = getComputedStyle(el).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "overlay") return true;
      }
      el = el.parentElement;
    }
    return false;
  };

  document.querySelectorAll("dialog:not(#docDialog)").forEach(dlg => {
    // 点击弹窗外部遮罩关闭
    dlg.addEventListener("click", e => {
      if (e.target === dlg) dlg.close();
    });

    let startX = 0, startY = 0, startTime = 0, curY = 0;
    let dragging = false, allowDrag = false, inHeaderZone = false, touchTarget = null;

    dlg.addEventListener("touchstart", e => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const rect = dlg.getBoundingClientRect();
      touchTarget = e.target;
      startX = t.clientX;
      startY = t.clientY;
      startTime = Date.now();
      curY = 0;
      dragging = false;

      // 在输入框/文本域/下拉框内绝不劫持下拉关闭
      if (touchTarget instanceof Element && touchTarget.closest("input, textarea, select, [contenteditable]")) {
        allowDrag = false;
        return;
      }

      const inHeaderEl = touchTarget instanceof Element && !!touchTarget.closest(".dialoghead, .spotlight-head, .sched-ai-head");
      inHeaderZone = inHeaderEl || (t.clientY - rect.top) <= 56;
      // 严苛防误滑法则：如果弹窗内滚动区已经向下滑过（scrollTop > 1），无论手指从哪开始，一律禁止在滚回顶部的同一笔手势里触发下拉关闭弹窗！
      // 用户必须先滑回最顶端松手，再在顶端或顶部抓手向下拉，才能关闭弹窗。
      const alreadyScrolled = hasScrolledDescendant(touchTarget, dlg);
      allowDrag = !alreadyScrolled;
    }, { passive: true });

    dlg.addEventListener("touchmove", e => {
      if (!allowDrag || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      // 一旦判定为向上滚动内容或横向滑动标签条，本次手势永久放弃下拉关闭，绝不中途抢手势
      if (!dragging) {
        if (dy < -6) {
          allowDrag = false;
          return;
        }
        if (Math.abs(dx) > 8 && Math.abs(dx) >= Math.abs(dy) * 0.85) {
          allowDrag = false;
          return;
        }
        if (!inHeaderZone && isHorizontalScroller(touchTarget, dlg) && Math.abs(dx) > 4) {
          allowDrag = false;
          return;
        }
        if (!inHeaderZone && hasScrolledDescendant(touchTarget, dlg)) {
          allowDrag = false;
          return;
        }
      }

      if (dy <= 0) {
        if (dragging) {
          curY = 0;
          dlg.style.transform = "";
        }
        return;
      }

      const threshold = inHeaderZone ? 10 : 18;
      if (dy > threshold && (dragging || dy > Math.abs(dx) * 1.4)) {
        dragging = true;
        curY = dy;
        dlg.style.transition = "none";
        dlg.style.transform = `translateY(${dy}px)`;
        if (e.cancelable) e.preventDefault();
      }
    }, { passive: false });

    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      const dt = Math.max(1, Date.now() - startTime);
      const velocity = curY / dt;
      if (curY > 92 || (curY > 44 && velocity > 0.55)) {
        dlg.style.transition = "transform 0.18s cubic-bezier(0.32, 0.72, 0.3, 1)";
        dlg.style.transform = "translateY(100%)";
        setTimeout(() => {
          dlg.close();
          dlg.style.transition = "";
          dlg.style.transform = "";
        }, 175);
      } else {
        dlg.style.transition = "transform 0.22s cubic-bezier(0.32, 0.72, 0.3, 1)";
        dlg.style.transform = "translateY(0)";
        setTimeout(() => {
          dlg.style.transition = "";
          dlg.style.transform = "";
        }, 220);
      }
    };

    dlg.addEventListener("touchend", finishDrag, { passive: true });
    dlg.addEventListener("touchcancel", finishDrag, { passive: true });
  });
})();


// ==================== v1.083 全站 GPU 液态玻璃胶囊滑动+按压一体联动引擎（零误弹、高帧率） ====================
(function init_sliding_glass_pills() {
  const sliderSyncers = [];
  window.sync_nav_sliders = () => {
    sliderSyncers.forEach(fn => { try { fn(); } catch {} });
  };
  function bindSlider(container, itemSel, activeSel, pillVariant) {
    if (!container || container.dataset.lgSlideBound) return;
    container.dataset.lgSlideBound = "1";
    container.classList.add("lg-slide-host");

    const ensurePill = () => {
      let pill = container.querySelector(":scope > .lg-slide-pill");
      if (!pill) {
        pill = document.createElement("span");
        pill.className = "lg-slide-pill " + pillVariant;
        pill.setAttribute("aria-hidden", "true");
        container.insertBefore(pill, container.firstChild);
      }
      return pill;
    };

    let rafId = 0;
    let isInternal = false;
    let pressingActive = false;
    let lastClickAt = 0;
    let wasHidden = container.offsetWidth === 0 || container.offsetHeight === 0;

    const applyTransform = (pill, x, y, press) => {
      pill.style.transform = press
        ? `translate3d(${x}px, ${y}px, 0) scale3d(0.965, 0.965, 1)`
        : `translate3d(${x}px, ${y}px, 0)`;
    };

    const snapPill = (pill, x, y, w, h) => {
      pill.style.transition = "none";
      pill.style.width = w + "px";
      pill.style.height = h + "px";
      applyTransform(pill, x, y, false);
      pill.classList.add("is-ready");
      void pill.offsetWidth;
      pill.style.transition = "";
    };

    const syncNow = (instant) => {
      isInternal = true;
      try {
        const pill = ensurePill();
        const items = container.querySelectorAll(itemSel);
        items.forEach(el => {
          el.classList.add("lg-slide-item");
          el.classList.remove("lg-slide-active-clean");
        });
        const active = container.querySelector(activeSel);
        if (!active || active.offsetWidth === 0 || active.offsetHeight === 0) {
          wasHidden = true;
          pill.classList.remove("is-ready", "is-pressing");
          return;
        }
        active.classList.add("lg-slide-active-clean");
        const x = active.offsetLeft;
        const y = active.offsetTop;
        const w = active.offsetWidth;
        const h = active.offsetHeight;

        const isBrandNewPill = !pill.classList.contains("is-ready") || pill.style.width === "";
        const justClicked = (Date.now() - lastClickAt) < 600;
        const hasPrev = container.dataset.lgPrevW !== undefined;
        const prevX = Number(container.dataset.lgPrevX || x);
        const prevY = Number(container.dataset.lgPrevY || y);
        const prevW = Number(container.dataset.lgPrevW || w);
        const prevH = Number(container.dataset.lgPrevH || h);
        const moved = hasPrev && (prevX !== x || prevY !== y || prevW !== w || prevH !== h);

        // 1. 容器刚从隐藏切为显示、或未曾发生点击而重绘时：必须瞬时落位，绝不能从第1周(0,0)往右弹飞！
        if (instant || wasHidden || (isBrandNewPill && (!justClicked || !hasPrev))) {
          wasHidden = false;
          snapPill(pill, x, y, w, h);
        } else if (isBrandNewPill && justClicked && moved) {
          // 2. 仅当用户刚刚点击并触发了 innerHTML 重绘时，先瞬移到旧坐标再下一帧丝滑滑向新坐标
          wasHidden = false;
          snapPill(pill, prevX, prevY, prevW, prevH);
          requestAnimationFrame(() => {
            pill.style.width = w + "px";
            pill.style.height = h + "px";
            applyTransform(pill, x, y, false);
          });
        } else {
          // 3. 常规点击切换：直接同帧纯 GPU translate3d 滑动
          wasHidden = false;
          if (pill.style.width !== w + "px") pill.style.width = w + "px";
          if (pill.style.height !== h + "px") pill.style.height = h + "px";
          applyTransform(pill, x, y, pressingActive && active.classList.contains("is-pressing"));
          pill.classList.add("is-ready");
        }

        container.dataset.lgPrevX = String(x);
        container.dataset.lgPrevY = String(y);
        container.dataset.lgPrevW = String(w);
        container.dataset.lgPrevH = String(h);
      } finally {
        queueMicrotask(() => { isInternal = false; });
      }
    };

    const sync = (instant, immediate) => {
      cancelAnimationFrame(rafId);
      if (immediate) {
        syncNow(instant);
      } else {
        rafId = requestAnimationFrame(() => syncNow(instant));
      }
    };

    const clearPress = () => {
      if (!pressingActive) return;
      pressingActive = false;
      container.querySelectorAll(".lg-slide-item.is-pressing").forEach(el => el.classList.remove("is-pressing"));
      const pill = container.querySelector(":scope > .lg-slide-pill");
      if (pill) {
        pill.classList.remove("is-pressing");
        const x = Number(container.dataset.lgPrevX || 0);
        const y = Number(container.dataset.lgPrevY || 0);
        if (container.dataset.lgPrevW !== undefined) applyTransform(pill, x, y, false);
      }
    };

    container.addEventListener("pointerdown", (e) => {
      const item = e.target && e.target.closest ? e.target.closest(itemSel) : null;
      if (!item || !container.contains(item)) return;
      lastClickAt = Date.now();
      pressingActive = true;
      item.classList.add("is-pressing");
      const active = container.querySelector(activeSel);
      const pill = container.querySelector(":scope > .lg-slide-pill");
      if (pill && active === item && container.dataset.lgPrevW !== undefined) {
        pill.classList.add("is-pressing");
        applyTransform(pill, Number(container.dataset.lgPrevX || 0), Number(container.dataset.lgPrevY || 0), true);
      }
    }, { passive: true });

    container.addEventListener("pointerup", clearPress, { passive: true });
    container.addEventListener("pointercancel", clearPress, { passive: true });
    container.addEventListener("pointerleave", clearPress, { passive: true });

    container.addEventListener("click", () => {
      lastClickAt = Date.now();
      clearPress();
      queueMicrotask(() => sync(false, true));
    }, { passive: true });

    const mo = new MutationObserver(() => {
      if (!isInternal) sync(false, false);
    });
    mo.observe(container, { attributes: true, childList: true, subtree: true, attributeFilter: ["class"] });
    window.addEventListener("resize", () => sync(true, false), { passive: true });
    if (window.ResizeObserver) {
      let lastCW = container.clientWidth, lastCH = container.clientHeight;
      new ResizeObserver(() => {
        const cw = container.clientWidth, ch = container.clientHeight;
        if (cw !== lastCW || ch !== lastCH) {
          lastCW = cw;
          lastCH = ch;
          sync(true, false);
        }
      }).observe(container);
    }
    sync(true, true);
    sliderSyncers.push(() => sync(false, false));
  }

  const setupAll = () => {
    bindSlider(document.querySelector(".mobile-tabbar"), ".tab-item", ".tab-item.active", "is-nav-glass");
    bindSlider(document.getElementById("sidebar"), ".nav", ".nav.active", "is-nav-glass");
    bindSlider(document.getElementById("toolboxTabs"), ".tb-tab", ".tb-tab.active", "is-blue");
    document.getElementById("toolboxTabs")?.addEventListener("click", e => {
      const btn = e.target.closest(".tb-tab[data-tb]");
      if (btn) go(btn.dataset.tb);
    });
    document.querySelectorAll(".ai-seg").forEach(el => bindSlider(el, ".ai-seg-btn", ".ai-seg-btn.active", "is-blue"));
    bindSlider(document.querySelector(".sched-m-seg"), ".sched-seg-btn", ".sched-seg-btn.on", "is-blue");
    document.querySelectorAll(".sched-d-seg").forEach(el => bindSlider(el, ".sched-dseg-btn", ".sched-dseg-btn.on", "is-blue"));
    bindSlider(document.querySelector(".authbox .tabs"), "button", "button.selected", "is-blue");
    document.querySelectorAll("#docDialog .doc-font-group, .doc-m-font-seg").forEach(el =>
      bindSlider(el, "button", "button.active", "is-blue")
    );
    bindSlider(document.querySelector(".cat-pills"), ".pill-btn", ".pill-btn.active", "is-blue");
    bindSlider(document.getElementById("knowledgePills"), ".pill", ".pill.active", "is-blue");
    bindSlider(document.getElementById("schedDeskDateStrip"), ".sched-date-chip", ".sched-date-chip.on", "is-blue");
    bindSlider(document.getElementById("schedDateStrip"), ".sched-date-chip", ".sched-date-chip.on", "is-blue");
    bindSlider(document.getElementById("schedDeskWeekStrip"), ".sched-week-chip", ".sched-week-chip.on", "is-blue");
    bindSlider(document.getElementById("schedWeekStrip"), ".sched-week-chip", ".sched-week-chip.on", "is-blue");
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setupAll);
  } else {
    setupAll();
  }
})();

/* ================================================================
   v1.114: 1) 移动端软键盘防顶起底栏（.kb-open 双路感知）
           2) 登录页深浅色切换同步（#authThemeToggle）
           3) 全局 Ctrl+K 玻璃聚合搜索（Spotlight）
   ================================================================ */
(function init_v114_ux_suite() {
  // 1. 移动端软键盘防顶起 6-Tab 底栏
  const isTextEditable = el => {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return !el.readOnly && !el.disabled;
    if (tag === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return !["checkbox", "radio", "button", "submit", "reset", "file", "range", "color", "hidden"].includes(t) && !el.readOnly && !el.disabled;
    }
    return false;
  };

  let baseWinH = window.innerHeight || 0;
  let kbBlurTimer = 0;
  let hadViewportShrink = false;

  const setKbOpen = open => {
    const active = Boolean(open) && window.innerWidth <= 960;
    document.body.classList.toggle("kb-open", active);
  };

  const evaluateKeyboard = () => {
    if (window.innerWidth > 960) {
      hadViewportShrink = false;
      setKbOpen(false);
      return;
    }
    const ae = document.activeElement;
    const focused = isTextEditable(ae);
    const vvH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    if (vvH > baseWinH) baseWinH = vvH;
    const shrink = baseWinH - vvH;
    if (shrink >= 120) {
      hadViewportShrink = true;
      if (focused) {
        clearTimeout(kbBlurTimer);
        setKbOpen(true);
      }
    } else if (hadViewportShrink && shrink < 80) {
      // 用户按返回键收起软键盘但输入框仍保有焦点时，也立刻恢复底部导航栏
      hadViewportShrink = false;
      setKbOpen(false);
    } else if (!focused && shrink < 90) {
      setKbOpen(false);
    }
  };

  document.addEventListener("focusin", e => {
    if (window.innerWidth <= 960 && isTextEditable(e.target)) {
      clearTimeout(kbBlurTimer);
      setKbOpen(true);
    }
  }, true);

  document.addEventListener("focusout", () => {
    clearTimeout(kbBlurTimer);
    kbBlurTimer = setTimeout(() => {
      if (!isTextEditable(document.activeElement)) setKbOpen(false);
    }, 120);
  }, true);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", evaluateKeyboard, { passive: true });
  }
  window.addEventListener("orientationchange", () => {
    baseWinH = window.innerHeight || 0;
    setKbOpen(false);
  }, { passive: true });

  // 2. 登录页主题切换按钮与站内 #themeToggle 100% 同步
  $("authThemeToggle")?.addEventListener("click", () => {
    if (typeof handle_toggle_theme === "function") handle_toggle_theme();
    else $("themeToggle")?.click();
  });
  sync_theme_icon(document.documentElement.classList.contains("dark"));

  // 3. 全局 Ctrl+K 玻璃聚合搜索（Spotlight）
  const dlg = $("globalSearchDialog");
  const inp = $("globalSearchInput");
  const bodyEl = $("globalSearchBody");
  let spItems = [];
  let spActiveIdx = 0;
  let spReqSeq = 0;

  const ensureKbCatalogLoaded = async () => {
    if (Array.isArray(all_knowledge_docs_cache) && all_knowledge_docs_cache.length) return all_knowledge_docs_cache;
    if (Array.isArray(knowledge_docs) && knowledge_docs.length) return knowledge_docs;
    try {
      const res = await api("/knowledge");
      const docs = Array.isArray(res?.docs) ? res.docs : [];
      if (docs.length) all_knowledge_docs_cache = docs;
      return docs;
    } catch {
      return [];
    }
  };

  const paintSpotlightItems = items => {
    if (!bodyEl) return;
    spItems = items;
    spActiveIdx = 0;
    let lastGroup = "";
    bodyEl.innerHTML = items.map((it, idx) => {
      const grp = it.group !== lastGroup ? `<div class="spotlight-group">${esc(it.group)}</div>` : "";
      lastGroup = it.group;
      const modCls = it.mod ? ` mod-${it.mod}` : "";
      return `${grp}<button type="button" class="spotlight-item${idx === 0 ? " is-active" : ""}" data-sp-idx="${idx}">
        <span class="spotlight-ico${modCls}">${ico(it.icon)}</span>
        <span class="spotlight-text"><b>${esc(it.title)}</b><small>${esc(it.sub || "")}</small></span>
        <span class="spotlight-go">↵</span>
      </button>`;
    }).join("");
  };

  const renderSpotlight = async rawQ => {
    if (!bodyEl) return;
    const reqSeq = ++spReqSeq;
    const q = String(rawQ || "").trim();
    const ql = q.toLowerCase();
    const buildItems = kbList => {
      const items = [];
      if (!q) {
        items.push(
          { group: "快捷入口", mod: "ai", icon: "ai-brand", title: "咨询校务指南 AI", sub: "服务全国高校 · 校规问答、课表查询与办事指南", run: () => { go("ai"); setTimeout(() => $("question")?.focus(), 120); } },
          { group: "快捷入口", mod: "schedule", icon: "calendar", title: "打开超级课表", sub: "查看本周课程与 AI 导课表工作台", run: () => go("schedule") },
          { group: "快捷入口", mod: "knowledge", icon: "book", title: "浏览校规制度库", sub: `查阅 ${kb_total_text()} 份规章制度与校园服务指南`, run: () => go("knowledge") },
          { group: "快捷入口", mod: "notices", icon: "bell", title: "查看校园通知公告", sub: "最新教务与学工通知动态", run: () => go("notices") },
          { group: "快捷入口", mod: "tasks", icon: "check-square", title: "管理我的待办", sub: "查看未完成事项与进度", run: () => go("tasks") },
          { group: "效率工具", mod: "ai", icon: "sparkles", title: "群通知与截图一键拆解", sub: "粘贴班级群消息或上传聊天截图，自动生成待办与考试日程", run: () => window.open_notice_parser?.() },
          { group: "效率工具", mod: "notices", icon: "award", title: "奖助学金与评优资格自查", sub: "核对国家奖学金、励志奖学金、助学金与学位授予条件", run: () => window.open_eligibility_dialog?.() },
          { group: "效率工具", mod: "home", icon: "clipboard", title: "校园办事向导与文书生成", sub: "材料清单核对、流程指引与一键导出 Word 申请表", run: () => window.open_guide_wizard?.() },
          { group: "效率工具", mod: "knowledge", icon: "gauge", title: "学业绩点 (GPA) 计算", sub: "计算平均学分绩点与加权平均分，核对学士学位要求", run: () => window.open_gpa_calc?.() },
          { group: "效率工具", mod: "schedule", icon: "clock", title: "超级课表助手（倒计时 · 空档 · 导出日历）", sub: "考试倒计时、本周空闲时段与 .ics 手机日历导出", run: () => window.open_sched_tools?.("exams") }
        );
        return { items, seenDocTitles: new Set() };
      }
      const guideHits = (Array.isArray(window.CAMPUS_GUIDES) ? window.CAMPUS_GUIDES : []).filter(g => {
        const hay = `${g.name || ""} ${g.dept || ""} ${g.docTitle || ""} ${g.docFormTitle || ""} ${(g.materials || []).join(" ")}`.toLowerCase();
        return hay.includes(ql);
      });
      guideHits.slice(0, 3).forEach(g => {
        items.push({
          group: "办事向导与文书生成",
          mod: "guide",
          icon: "clipboard",
          title: `办事向导：${g.name}`,
          sub: `${g.dept} · 勾选材料清单并导出《${g.docFormTitle}》`,
          run: () => window.open_guide_wizard?.(g.id)
        });
      });

      const seenDocTitles = new Set();
      const pushKbDoc = d => {
        if (!d || !d.title || seenDocTitles.has(d.title)) return;
        seenDocTitles.add(d.title);
        items.push({
          group: "校规制度原文",
          mod: "knowledge",
          icon: "book",
          title: d.title,
          sub: `${d.dept || "学校部门"} · ${d.category || "规章制度"}`,
          run: () => open_doc_reader(d.title)
        });
      };
      (Array.isArray(kbList) ? kbList : []).filter(d => {
        const hay = `${d.title || ""} ${d.dept || ""} ${d.category || ""} ${d.preview || ""}`.toLowerCase();
        return hay.includes(ql);
      }).slice(0, 6).forEach(pushKbDoc);
      guideHits.forEach(g => {
        if (seenDocTitles.size >= 6 || !g.docTitle) return;
        const found = (Array.isArray(kbList) ? kbList : []).find(d => d.title === g.docTitle) || { title: g.docTitle, dept: g.dept, category: "核心校规依据" };
        pushKbDoc(found);
      });

      (Array.isArray(notices) ? notices : []).filter(n =>
        `${n.title || ""} ${n.body || ""} ${n.category || ""}`.toLowerCase().includes(ql)
      ).slice(0, 4).forEach(n => {
        items.push({
          group: "校园通知公告",
          mod: "notices",
          icon: "bell",
          title: n.title,
          sub: `${n.category || "通知"}${n.deadline ? " · 截止 " + n.deadline : ""}`,
          run: () => {
            go("notices");
            const ns = $("search");
            if (ns) {
              ns.value = q;
              ns.dispatchEvent(new Event("input"));
            }
          }
        });
      });

      (Array.isArray(schedState?.courses) ? schedState.courses : []).filter(c =>
        `${c.name || ""} ${c.room || ""} ${c.teacher || ""}`.toLowerCase().includes(ql)
      ).slice(0, 4).forEach(c => {
        items.push({
          group: "超级课表",
          mod: "schedule",
          icon: "calendar",
          title: c.name,
          sub: `${SCHED_DAY_SHORT[c.day] || ""} 第${c.start}-${c.end}节 · ${c.weeks || ""}周${c.room ? " · " + c.room : ""}`,
          run: () => go("schedule")
        });
      });

      (Array.isArray(tasks) ? tasks : []).filter(t =>
        String(t.title || "").toLowerCase().includes(ql)
      ).slice(0, 4).forEach(t => {
        items.push({
          group: "我的待办",
          mod: "tasks",
          icon: "check-square",
          title: t.title,
          sub: `${t.status === "completed" ? "已完成" : "待处理"}${t.due_date ? " · 截止 " + t.due_date : ""}`,
          run: () => go("tasks")
        });
      });

      items.push({
        group: "校务指南 AI",
        mod: "ai",
        icon: "ai-brand",
        title: `直接问 AI：「${q}」`,
        sub: "结合学校规章制度提供解答与办事指引",
        run: () => {
          go("ai");
          const qEl = $("question");
          if (qEl) {
            qEl.value = q;
            if (typeof auto_resize_question === "function") auto_resize_question();
            $("askForm")?.requestSubmit();
          }
        }
      });
      return { items, seenDocTitles };
    };

    // 1. 立即同步渲染本地命中结果（0ms 响应，绝不卡死在默认菜单）
    const cachedKb = (Array.isArray(all_knowledge_docs_cache) && all_knowledge_docs_cache.length)
      ? all_knowledge_docs_cache
      : (Array.isArray(knowledge_docs) ? knowledge_docs : []);
    const first = buildItems(cachedKb);
    paintSpotlightItems(first.items);

    if (!q) return;

    // 2. 异步补全目录与后端全文检索并平滑刷新
    let mergedKb = cachedKb;
    if (!mergedKb.length) {
      mergedKb = await ensureKbCatalogLoaded();
    }
    if (reqSeq !== spReqSeq) return;
    if (first.seenDocTitles.size < 3 && ql.length >= 2) {
      try {
        const remoteKb = await api("/knowledge?q=" + encodeURIComponent(q));
        const remoteDocs = Array.isArray(remoteKb?.docs) ? remoteKb.docs : [];
        if (remoteDocs.length) {
          const map = new Map();
          [...remoteDocs, ...mergedKb].forEach(d => { if (d && d.title && !map.has(d.title)) map.set(d.title, d); });
          mergedKb = Array.from(map.values());
        }
      } catch {}
    }
    if (reqSeq !== spReqSeq) return;
    const second = buildItems(mergedKb);
    paintSpotlightItems(second.items);
  };

  const syncActiveRow = () => {
    if (!bodyEl) return;
    bodyEl.querySelectorAll(".spotlight-item").forEach((el, i) => {
      const on = i === spActiveIdx;
      el.classList.toggle("is-active", on);
      if (on) el.scrollIntoView({ block: "nearest" });
    });
  };

  const openSpotlight = () => {
    if (!dlg || !$("app") || $("app").classList.contains("hide")) return;
    if (inp) inp.value = "";
    renderSpotlight("");
    if (!dlg.open) dlg.showModal();
    setTimeout(() => inp?.focus(), 40);
  };

  const runSpotlightItem = idx => {
    const it = spItems[idx];
    if (!it) return;
    dlg?.close();
    if (typeof it.run === "function") it.run();
  };

  $("globalSearchBtn")?.addEventListener("click", openSpotlight);
  $("closeGlobalSearchDlg")?.addEventListener("click", () => dlg?.close());
  dlg?.addEventListener("click", e => { if (e.target === dlg) dlg.close(); });

  let spTimer = 0;
  const triggerSpotlightQuery = () => {
    clearTimeout(spTimer);
    spTimer = setTimeout(() => renderSpotlight(inp?.value || ""), 50);
  };
  inp?.addEventListener("input", triggerSpotlightQuery);
  inp?.addEventListener("compositionend", triggerSpotlightQuery);
  inp?.addEventListener("search", triggerSpotlightQuery);

  inp?.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dlg?.close();
      return;
    }
    if (!spItems.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      spActiveIdx = (spActiveIdx + 1) % spItems.length;
      syncActiveRow();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      spActiveIdx = (spActiveIdx - 1 + spItems.length) % spItems.length;
      syncActiveRow();
    } else if (e.key === "Enter") {
      e.preventDefault();
      runSpotlightItem(spActiveIdx);
    }
  });
  dlg?.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      dlg.close();
    }
  });

  bodyEl?.addEventListener("click", e => {
    const btn = e.target.closest("[data-sp-idx]");
    if (!btn) return;
    runSpotlightItem(Number(btn.dataset.spIdx));
  });

  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "k") {
      e.preventDefault();
      if (dlg?.open) dlg.close();
      else openSpotlight();
    }
  });
})();

/* ================================================================
   v1.116: 全站高价值校园实用工具套件
           1) 校园办事向导与标准 Word/PDF 申请表一键生成
           2) 学业 GPA 换算与本校学位红线预警
           3) 超级课表助手（考试倒计时 · 本周空档查询 · .ics 手机日历导出）
   ================================================================ */
(function init_v116_campus_tools() {
  /* ---------- 1. 校园办事向导与文书生成 ---------- */
  const CAMPUS_GUIDES = [
    {
      id: "defer",
      name: "缓考申请",
      dept: "教务处",
      office: "所在二级学院教务办 → 教务处考试科",
      docTitle: "西安文理学院考试管理规定",
      docFormTitle: "西安文理学院本科生课程缓考申请表",
      reasonPlaceholder: "例如：因突发急性肠胃炎/发热住院，无法按时参加《高等数学》期末考试，已附二级甲等以上医院诊断证明，特申请缓考。",
      materials: [
        "《西安文理学院学生缓考申请表》（一式两份）",
        "二级甲等及以上医院出具的诊断证明、病历及缴费票据（因病缓考必备）",
        "学生证与身份证复印件",
        "因直系亲属变故或校级竞赛冲突申请的，附相关单位证明材料"
      ],
      steps: [
        "务必在考试开始前提出申请（急诊突发情况须第一时间向辅导员与任课教师报备，并在考后规定工作日内补交证明）。",
        "填写并打印《缓考申请表》，附医院证明材料交由辅导员与所在二级学院教学院长审核签字盖章。",
        "经学院汇总报教务处审批备案后生效；缓考通常安排在下一学期初随补考一并进行，成绩按正常考试记载。"
      ]
    },
    {
      id: "major",
      name: "转专业申请",
      dept: "教务处",
      office: "转出学院教务办 → 转入学院考核组 → 教务处学籍科",
      docTitle: "西安文理学院普通本科生转专业及大类专业分流管理办法",
      docFormTitle: "西安文理学院普通本科生转专业申请表",
      reasonPlaceholder: "例如：本人在大一期间已修课程平均学分绩点良好、无不及格科目，对计算机/软件工程方向具有浓厚学术兴趣并已自学相关课程，特申请转入目标专业。",
      materials: [
        "《西安文理学院本科生转专业申请表》",
        "教务系统导出并加盖学院公章的历学期全科成绩单及绩点证明",
        "个人学业规划与转专业理由说明（附竞赛获奖或特长证明更佳）",
        "身份证与学生证复印件"
      ],
      steps: [
        "关注每学年教务处发布的转专业及大类分流通知，对照转入学院公布的接收人数与成绩/GPA 门槛。",
        "在规定时间内通过教务系统或纸质渠道提交《转专业申请表》及成绩单，经转出学院审核同意。",
        "按时参加转入学院组织的笔试、上机或综合面试考核，经学校公示无异议后办理学籍异动与课程学分置换。"
      ]
    },
    {
      id: "suspend",
      name: "休学 / 复学",
      dept: "教务处",
      office: "所在二级学院 → 学生工作部 / 校医院 → 教务处学籍科",
      docTitle: "学生申请休学、复学办理流程",
      docFormTitle: "西安文理学院本科生休学（复学）申请表",
      reasonPlaceholder: "例如：因健康治疗/创新创业/家庭特殊原因，拟申请自 2026 年 9 月至 2027 年 8 月休学一学年，期满后按期返校复学。",
      materials: [
        "《西安文理学院学生休学 / 复学申请表》",
        "因病休学：二级甲等以上医院诊断证明及校医院复核意见；因病复学须附医院康复诊断证明",
        "家长知情同意书及家长身份证复印件",
        "学生证、离校/退宿交接手续单"
      ],
      steps: [
        "向辅导员与所在学院提交休学或复学书面申请及相关佐证材料，家长须书面知情确认。",
        "因病办理者先经校医院审核诊断证明；创业休学须附工商营业执照或孵化项目材料。",
        "学院审核签章后报教务处审批发文，休学期满前须提前一个月提交复学申请并办理注册选课。"
      ]
    },
    {
      id: "aid",
      name: "困难认定与资助",
      dept: "学生资助管理中心",
      office: "所在二级学院资助工作小组 → 学生资助管理中心",
      docTitle: "西安文理学院家庭经济困难学生认定工作实施办法（修订）",
      docFormTitle: "西安文理学院家庭经济困难情况个人说明",
      reasonPlaceholder: "例如：家庭主要劳动力务农/收入较低，且家中有两位在校就读子女及长辈需长期医疗支出，家庭经济负担较重，特申请本学年家庭经济困难认定。",
      materials: [
        "《陕西省家庭经济困难学生认定申请表》（手写签名承诺）",
        "建档立卡、低保、特困供养、残疾、孤儿或突发重病/受灾等相关证明复印件（如有）",
        "个人身份证与家庭户口簿复印件",
        "本人已绑定学校的银行卡信息（用于助学金发放）"
      ],
      steps: [
        "每年秋季学期开学初按学院通知填写《家庭经济困难学生认定申请表》并如实说明家庭情况。",
        "经班级民主评议小组评议、学院认定工作组审核并在适当范围内公示（严格保护个人隐私）。",
        "认定通过后建立困难生档案，可依次申请国家助学金、国家励志奖学金、勤工助学岗位及临时困难补助。"
      ]
    },
    {
      id: "studentid",
      name: "学生证与优惠卡",
      dept: "学生工作部",
      office: "所在二级学院学工办 → 学生工作部（029-88215725）",
      docTitle: "西安文理学院学生证补办与火车票学生优惠卡办理指南",
      docFormTitle: "西安文理学院学生证补办 / 优惠卡变更申请表",
      reasonPlaceholder: "例如：本人不慎遗失学生证（或火车票优惠卡消磁/家庭住址变更为 XX 省 XX 市），现申请补办学生证并办理学生火车票优惠资质核验。",
      materials: [
        "《西安文理学院学生证补办申请表》（经辅导员及学院签章）",
        "近期一寸免冠蓝/白底证件照 1 张",
        "身份证复印件；如需变更火车票乘车区间，须附家庭新住址户籍或居住证明"
      ],
      steps: [
        "确认证件遗失后，填写《学生证补办申请表》并贴好证件照，交所在学院学工办审核盖章。",
        "由学院汇总或本人按通知时段交至学生工作部（处）统一印制补发新证并加盖钢印。",
        "每年记得在铁路 12306 App 完成学生资质在线核验或按学院通知完成优惠卡充磁，确保寒暑假正常购票。"
      ]
    },
    {
      id: "army",
      name: "参军入伍与补偿",
      dept: "学生工作部",
      office: "学校武装部 / 学生资助管理中心 / 教务处",
      docTitle: "学生参军入伍保留学籍流程",
      docFormTitle: "西安文理学院应征入伍保留学籍及资助申请说明",
      reasonPlaceholder: "例如：本人已通过 2026 年秋季应征入伍体检政审并取得《入伍通知书》，现申请保留学籍至退役后两年，并申请应征入伍服兵役国家学费补偿。",
      materials: [
        "《应征入伍普通高等学校录取新生/在校生保留学籍申请表》",
        "《入伍通知书》原件及复印件",
        "全国征兵网打印并经入伍地征兵办盖章的《高校学生国家教育资助申请表》",
        "本人身份证、学生证及绑定银行卡复印件"
      ],
      steps: [
        "在全国征兵网完成报名并体检政审通过取得《入伍通知书》后，第一时间联系学校武装部与辅导员。",
        "提交保留学籍材料至教务处办理学籍保留（保留至退役后两年内），同时向资助中心提交学费补偿/代偿申请。",
        "退役返校复学时持《退役证》办理复学，并自动享受全日制退役士兵学费减免与国家助学金政策。"
      ]
    },
    {
      id: "cert",
      name: "毕业/学位证补办",
      dept: "教务处",
      office: "学校档案馆（029-88215404）→ 教务处学籍科",
      docTitle: "毕业证书、学位证书补办",
      docFormTitle: "西安文理学院毕业证明书 / 学位证明书补办申请表",
      reasonPlaceholder: "例如：本人系 XXXX 届 XX 专业毕业生，因保管不慎遗失毕业证书/学位证书原件，现申请查档并补办与原件同等法律效力的证明书。",
      materials: [
        "《补办毕业证明书 / 学位证明书申请表》",
        "本人有效身份证原件及复印件（委托他人代办需附亲笔授权委托书及双方身份证）",
        "学校档案馆查档出具的录取花名册与毕业/学位授予审批表复印件（加盖档案馆公章）",
        "近期二寸蓝底免冠证件照（纸质版及同底电子版）"
      ],
      steps: [
        "先携带身份证到学校档案馆（029-88215404）调取本人当年录取与毕业/学位审批底档并盖章。",
        "向教务处学籍科提交申请表、档案复印件、身份证复印件及蓝底照片审核核验。",
        "审核通过后由学校按教育部规定制作《毕业证明书》或《学位证明书》（与原证书具有同等法律效力，并同步更新学信网）。"
      ]
    },
    {
      id: "appeal",
      name: "处分解除与申诉",
      dept: "学生工作部",
      office: "所在二级学院 → 学生工作部 / 学生申诉处理委员会",
      docTitle: "西安文理学院学生申诉处理与违纪处分解除指南",
      docFormTitle: "西安文理学院学生违纪处分解除（申诉）申请书",
      reasonPlaceholder: "例如：本人在处分期内深刻反思错误、严格遵守校纪校规、积极参与学习与志愿活动且无任何再违纪行为，现处分期已满，特申请解除处分。",
      materials: [
        "《解除处分申请书》或《学生申诉申请书》（申诉须在收到决定书 10 个工作日内提交）",
        "处分期内个人思想汇报及表现总结（解除处分必备）",
        "班级评议意见、辅导员鉴定意见及获奖/志愿服务证明（如有）"
      ],
      steps: [
        "【解除处分】处分期满后，向所在班级和辅导员递交书面解除申请与思想汇报，经班级评议与学院审核后报学工部审批。",
        "【学生申诉】如对处分或退学处理决定不服，务必在收到决定书 10 个工作日内向学生申诉处理委员会提交书面申诉及事实证据。"
      ]
    }
  ];

  let activeGuideId = CAMPUS_GUIDES[0].id;
  const guideCheckKey = () => "xz_guide_chk_" + (me?.username || "guest");
  const loadGuideChecks = () => {
    try { return JSON.parse(localStorage.getItem(guideCheckKey()) || "{}"); } catch { return {}; }
  };
  const saveGuideChecks = map => {
    try { localStorage.setItem(guideCheckKey(), JSON.stringify(map)); } catch {}
  };

  const buildWordHtml = (guide, form) => {
    const today = new Date().toISOString().slice(0, 10);
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(guide.docFormTitle)}</title>
<style>
  body { font-family: "SimSun", "Songti SC", serif; color: #111; margin: 28px 34px; line-height: 1.75; }
  h1 { text-align: center; font-size: 20pt; margin: 0 0 18px; letter-spacing: 1px; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5pt; }
  td { border: 1px solid #222; padding: 9px 11px; vertical-align: top; }
  .lbl { width: 16%; font-weight: bold; text-align: center; background: #f8fafc; }
  .tall { height: 110px; }
  .sign { text-align: right; margin-top: 26px; }
  .foot { margin-top: 12px; font-size: 9.5pt; color: #555; }
</style></head><body>
<h1>${esc(guide.docFormTitle)}</h1>
<table>
  <tr>
    <td class="lbl">姓 名</td><td>${esc(form.name || (me?.display_name || ""))}</td>
    <td class="lbl">学 号</td><td>${esc(form.sno || "")}</td>
  </tr>
  <tr>
    <td class="lbl">学院 / 专业</td><td>${esc(form.college || "")}</td>
    <td class="lbl">联系电话</td><td>${esc(form.phone || "")}</td>
  </tr>
  <tr>
    <td class="lbl">办理类别</td><td>${esc(guide.name)}</td>
    <td class="lbl">申请日期</td><td>${esc(today)}</td>
  </tr>
  <tr>
    <td class="lbl">申请事由<br>与情况说明</td>
    <td colspan="3" class="tall">${esc(form.reason || "").replace(/\n/g, "<br>")}<div class="sign">申请人签字：______________ &nbsp;&nbsp; ${esc(today)}</div></td>
  </tr>
  <tr>
    <td class="lbl">辅导员 /<br>学院意见</td>
    <td colspan="3" class="tall"><div class="sign">负责人签字（盖章）：______________ &nbsp;&nbsp; 年 &nbsp;&nbsp; 月 &nbsp;&nbsp; 日</div></td>
  </tr>
  <tr>
    <td class="lbl">${esc(guide.dept)}<br>审批意见</td>
    <td colspan="3" class="tall"><div class="sign">审批人签字（盖章）：______________ &nbsp;&nbsp; 年 &nbsp;&nbsp; 月 &nbsp;&nbsp; 日</div></td>
  </tr>
</table>
<p class="foot">依据制度：《${esc(guide.docTitle)}》｜受理路径：${esc(guide.office)}（请双面或单面 A4 打印并附相关证明材料提交）</p>
</body></html>`;
  };

  const renderGuideWizard = () => {
    const tabsEl = $("guideTabs");
    const detailEl = $("guideDetail");
    if (!tabsEl || !detailEl) return;

    tabsEl.innerHTML = CAMPUS_GUIDES.map(g =>
      `<button type="button" class="pill-btn${g.id === activeGuideId ? " active" : ""}" data-gid="${g.id}">${esc(g.name)}</button>`
    ).join("");

    const guide = CAMPUS_GUIDES.find(g => g.id === activeGuideId) || CAMPUS_GUIDES[0];
    const checks = loadGuideChecks();
    const doneSet = new Set(Array.isArray(checks[guide.id]) ? checks[guide.id] : []);

    detailEl.innerHTML = `
      <div class="ct-card">
        <div class="ct-card-head">
          <b>${ico("clipboard")}材料准备清单（${doneSet.size}/${guide.materials.length}）</b>
          <div class="ct-card-head-ops">
            <button type="button" class="outline" id="guideReadDocBtn">${ico("book", "ico-xs")}查阅制度原文</button>
            <button type="button" class="primary" id="guideToTodoBtn">${ico("check-square", "ico-xs")}未勾项加待办</button>
          </div>
        </div>
        <div class="ct-check-list">
          ${guide.materials.map((m, idx) => {
            const on = doneSet.has(idx);
            return `<label class="ct-check-item${on ? " is-done" : ""}"><input type="checkbox" data-gm-idx="${idx}" ${on ? "checked" : ""}><span>${esc(m)}</span></label>`;
          }).join("")}
        </div>
      </div>

      <div class="ct-card">
        <div class="ct-card-head">
          <b>${ico("route")}办理流程与受理路径</b>
          <span class="ct-badge">${esc(guide.dept)}</span>
        </div>
        <small class="muted">受理部门：${esc(guide.office)}</small>
        <ol class="ct-step-list">
          ${guide.steps.map((s, idx) => `<li><span class="ct-step-num">${idx + 1}</span><span>${esc(s)}</span></li>`).join("")}
        </ol>
      </div>

      <div class="ct-card">
        <div class="ct-card-head">
          <b>${ico("file-text")}一键生成标准申请表（Word / 打印 PDF）</b>
        </div>
        <div class="ct-doc-form">
          <input id="gwName" placeholder="学生姓名" value="${esc(me?.display_name || "")}">
          <input id="gwSno" placeholder="学号（选填）">
          <input id="gwCollege" placeholder="学院 / 专业班级（如：信息工程学院 软工2301）">
          <input id="gwPhone" placeholder="联系电话（选填）">
          <textarea id="gwReason" placeholder="${esc(guide.reasonPlaceholder)}"></textarea>
        </div>
        <div class="ct-foot-actions">
          <button type="button" class="outline" id="guidePrintPdfBtn">${ico("file-text", "ico-xs")}打印 / 存 PDF</button>
          <button type="button" class="primary" id="guideExportDocBtn">${ico("download", "ico-xs")}导出 Word 申请表</button>
        </div>
      </div>
    `;

    detailEl.querySelectorAll("[data-gm-idx]").forEach(cb => {
      cb.addEventListener("change", () => {
        const idx = Number(cb.dataset.gmIdx);
        const cur = loadGuideChecks();
        const set = new Set(Array.isArray(cur[guide.id]) ? cur[guide.id] : []);
        if (cb.checked) set.add(idx); else set.delete(idx);
        cur[guide.id] = [...set];
        saveGuideChecks(cur);
        renderGuideWizard();
      });
    });

    $("guideReadDocBtn")?.addEventListener("click", () => {
      $("guideWizardDialog")?.close();
      open_doc_reader(guide.docTitle);
    });

    $("guideToTodoBtn")?.addEventListener("click", async () => {
      const pending = guide.materials.filter((_, i) => !doneSet.has(i));
      if (!pending.length) return toast("所有材料都已勾选完成！");
      let okCount = 0;
      for (const item of pending.slice(0, 6)) {
        try {
          await api("/tasks", {
            method: "POST",
            body: JSON.stringify({ title: `[${guide.name}] 准备：${item.slice(0, 60)}`, due_date: "" })
          });
          okCount++;
        } catch {}
      }
      if (okCount > 0) {
        if (typeof load_tasks === "function") load_tasks();
        toast(`已将 ${okCount} 项待准备材料加入“我的待办”`);
      } else {
        toast("加入待办失败，请检查登录状态后重试");
      }
    });

    const readForm = () => ({
      name: $("gwName")?.value.trim() || "",
      sno: $("gwSno")?.value.trim() || "",
      college: $("gwCollege")?.value.trim() || "",
      phone: $("gwPhone")?.value.trim() || "",
      reason: $("gwReason")?.value.trim() || guide.reasonPlaceholder
    });

    $("guideExportDocBtn")?.addEventListener("click", () => {
      const curSchool = typeof get_selected_school === "function" ? (get_selected_school()?.n || "西安文理学院") : "西安文理学院";
      const dynGuide = { ...guide, docFormTitle: guide.docFormTitle.replace("西安文理学院", curSchool) };
      const html = buildWordHtml(dynGuide, readForm());
      const blob = new Blob(["\ufeff" + html], { type: "application/msword;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${dynGuide.docFormTitle}.doc`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      toast(`已生成「${curSchool}」标准 Word 申请表，可直接打印签字提交`);
    });

    $("guidePrintPdfBtn")?.addEventListener("click", () => {
      const curSchool = typeof get_selected_school === "function" ? (get_selected_school()?.n || "西安文理学院") : "西安文理学院";
      const dynGuide = { ...guide, docFormTitle: guide.docFormTitle.replace("西安文理学院", curSchool) };
      const html = buildWordHtml(dynGuide, readForm());
      const win = window.open("", "_blank", "width=860,height=920");
      if (!win) return toast("浏览器拦截了打印窗口，可改用“导出 Word 申请表”");
      win.document.open();
      win.document.write(html);
      win.document.close();
      setTimeout(() => { try { win.print(); } catch {} }, 250);
    });
  };

  $("guideTabs")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-gid]");
    if (!btn) return;
    activeGuideId = btn.dataset.gid;
    renderGuideWizard();
  });

  window.CAMPUS_GUIDES = CAMPUS_GUIDES;
  window.init_guide_page = () => {
    renderGuideWizard();
  };
  const GUIDE_ID_ALIASES = { leave: "suspend", student_id: "studentid", military: "army", diploma: "cert" };
  window.open_guide_wizard = guideId => {
    const resolved = GUIDE_ID_ALIASES[guideId] || guideId;
    if (resolved && CAMPUS_GUIDES.some(g => g.id === resolved)) activeGuideId = resolved;
    go("guide");
    renderGuideWizard();
  };
  $("openGuideWizardBtn")?.addEventListener("click", () => window.open_guide_wizard());
  $("openGuideFromKbBtn")?.addEventListener("click", () => window.open_guide_wizard());

  /* ---------- 2. 学业 GPA 换算与学位预警（默认空状态，绝不预填假成绩） ---------- */
  const gpaStorageKey = () => "xz_gpa_courses_" + (me?.username || "guest");
  const loadGpaCourses = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(gpaStorageKey()) || "null");
      if (Array.isArray(arr)) return arr;
    } catch {}
    return [];
  };
  const saveGpaCourses = arr => {
    try { localStorage.setItem(gpaStorageKey(), JSON.stringify(arr)); } catch {}
  };
  const scoreToGp = s => {
    const n = Number(s);
    if (!Number.isFinite(n) || n < 60) return 0;
    return Math.min(5, Math.max(1, Number(((n - 50) / 10).toFixed(2))));
  };

  let gpaCourses = loadGpaCourses();
  const computeGpaMetrics = list => {
    let totalCred = 0, weightedGp = 0, weightedScore = 0, failCount = 0;
    list.forEach(c => {
      const cr = Math.max(0.5, Number(c.credit) || 0);
      const sc = Math.min(100, Math.max(0, Number(c.score) || 0));
      const gp = scoreToGp(sc);
      totalCred += cr;
      weightedGp += cr * gp;
      weightedScore += cr * sc;
      if (sc < 60) failCount++;
    });
    const gpa = totalCred > 0 ? weightedGp / totalCred : 0;
    const avg = totalCred > 0 ? weightedScore / totalCred : 0;
    return { totalCred, gpa, avg, failCount };
  };

  const renderGpaCalc = () => {
    const sumEl = $("gpaSummary");
    const alertEl = $("gpaAlertBox");
    const listEl = $("gpaCourseList");
    if (!sumEl || !alertEl || !listEl) return;

    const hasCourses = gpaCourses.length > 0;
    const m = computeGpaMetrics(gpaCourses);
    const gpaCls = !hasCourses ? "" : (m.gpa < 2.0 ? "is-red" : (m.gpa < 2.4 ? "is-amber" : "is-blue"));
    const failCls = !hasCourses ? "" : (m.failCount > 0 ? "is-red" : "is-green");

    sumEl.innerHTML = `
      <div class="ct-kpi ${gpaCls}"><small>平均学分绩点 (GPA)</small><b>${hasCourses ? m.gpa.toFixed(2) : "—"}</b></div>
      <div class="ct-kpi ${hasCourses ? "is-indigo" : ""}"><small>加权平均分</small><b>${hasCourses ? m.avg.toFixed(1) : "—"}</b></div>
      <div class="ct-kpi"><small>已录总学分</small><b>${m.totalCred.toFixed(1)}</b></div>
      <div class="ct-kpi ${failCls}"><small>不及格门数</small><b>${m.failCount}</b></div>
    `;

    if (!hasCourses) {
      alertEl.className = "ct-alert-banner is-info";
      alertEl.innerHTML = `${ico("bulb", "ico-xs")}<span><b>尚未录入课程成绩：</b>在下方输入课程名称、学分与成绩，系统将实时核算 GPA 与学士学位达标状态。</span>`;
    } else if (m.failCount > 0 || m.gpa < 2.0) {
      alertEl.className = "ct-alert-banner is-danger";
      alertEl.innerHTML = `${ico("alert", "ico-xs")}<span><b>学位绩点提醒：</b>当前 GPA 为 ${m.gpa.toFixed(2)}（不及格 ${m.failCount} 门）。按学士学位授予标准，申请学士学位一般须达平均学分绩点 2.0 及以上，建议及时完成重修报名。</span>`;
    } else if (m.gpa < 2.4) {
      alertEl.className = "ct-alert-banner is-warn";
      alertEl.innerHTML = `${ico("bulb", "ico-xs")}<span><b>学业提升提示：</b>当前 GPA 为 ${m.gpa.toFixed(2)}，已达到学位要求（2.0），建议优先巩固高学分专业课成绩。</span>`;
    } else {
      alertEl.className = "ct-alert-banner is-ok";
      const extra = m.gpa >= 3.5 ? "，具备冲刺国家奖学金、校级一等奖学金及优秀毕业生竞争力！" : "，保持当前节奏可顺利满足学士学位授予绩点要求。";
      alertEl.innerHTML = `${ico("check", "ico-xs")}<span><b>学位达标状态良好：</b>当前 GPA 为 ${m.gpa.toFixed(2)}，零挂科${extra}</span>`;
    }

    listEl.innerHTML = hasCourses
      ? gpaCourses.map((c, idx) => {
          const gp = scoreToGp(c.score);
          const badgeCls = c.score < 60 ? "is-urgent" : (c.score >= 85 ? "is-safe" : "");
          return `<div class="ct-row">
            <div class="ct-row-main">
              <b>${esc(c.name)}</b>
              <small>${Number(c.credit)} 学分 · 成绩 ${Number(c.score)} 分</small>
            </div>
            <div class="ct-row-right">
              <span class="ct-badge ${badgeCls}">绩点 ${gp.toFixed(2)}</span>
              <button type="button" class="ct-del-btn" data-gpa-del="${idx}" aria-label="删除课程">${ico("trash")}</button>
            </div>
          </div>`;
        }).join("")
      : `<div class="ct-row"><small class="muted">暂无已录入课程，添加成绩后自动保存在本地</small></div>`;
  };

  $("gpaAddForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const name = $("gpaCourseName")?.value.trim();
    const credit = Number($("gpaCourseCredit")?.value);
    const score = Number($("gpaCourseScore")?.value);
    if (!name || !Number.isFinite(credit) || !Number.isFinite(score)) return;
    gpaCourses.push({ name, credit: Math.max(0.5, credit), score: Math.min(100, Math.max(0, score)) });
    saveGpaCourses(gpaCourses);
    $("gpaCourseName").value = "";
    $("gpaCourseScore").value = "";
    renderGpaCalc();
  });

  $("gpaCourseList")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-gpa-del]");
    if (!btn) return;
    gpaCourses.splice(Number(btn.dataset.gpaDel), 1);
    saveGpaCourses(gpaCourses);
    renderGpaCalc();
  });

  $("gpaResetDemoBtn")?.addEventListener("click", () => {
    if (!gpaCourses.length) return toast("当前暂无课程记录");
    gpaCourses = [];
    saveGpaCourses(gpaCourses);
    renderGpaCalc();
    toast("已清空全部课程记录");
  });

  $("gpaAskAiBtn")?.addEventListener("click", () => {
    if (!gpaCourses.length) return toast("请先录入至少一门课程成绩后再让 AI 诊断");
    const m = computeGpaMetrics(gpaCourses);
    $("gpaCalcDialog")?.close();
    go("ai");
    const qEl = $("question");
    if (qEl) {
      qEl.value = `我目前平均学分绩点 GPA 为 ${m.gpa.toFixed(2)}，已修 ${m.totalCred.toFixed(1)} 学分，不及格 ${m.failCount} 门。请对照本校学士学位授予和评优奖学金规定，给我一份简明的学业与提分建议。`;
      if (typeof auto_resize_question === "function") auto_resize_question();
      $("askForm")?.requestSubmit();
    }
  });

  window.init_academic_page = () => {
    gpaCourses = loadGpaCourses();
    renderGpaCalc();
    window.render_eligibility?.();
  };
  window.open_gpa_calc = (tab = "gpa") => {
    gpaCourses = loadGpaCourses();
    go("academic");
    renderGpaCalc();
    window.switch_academic_tab?.(tab);
  };
  $("openGpaCalcBtn")?.addEventListener("click", () => window.open_gpa_calc("gpa"));

  /* ---------- 3. 超级课表助手（考试倒计时 · 本周空档 · .ics 日历导出） ---------- */
  const examStorageKey = () => "xz_sched_exams_" + (me?.username || "guest");
  const loadExams = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(examStorageKey()) || "[]");
      if (Array.isArray(arr)) return arr;
    } catch {}
    return [];
  };
  const saveExams = arr => {
    try { localStorage.setItem(examStorageKey(), JSON.stringify(arr)); } catch {}
  };

  let examsList = loadExams();
  const renderExamsList = () => {
    const el = $("examList");
    if (!el) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sorted = examsList.map((ex, idx) => {
      const dt = new Date(ex.date + "T00:00:00");
      const diff = Number.isNaN(dt.getTime()) ? 999 : Math.round((dt - today) / 86400000);
      return { ...ex, idx, diff };
    }).sort((a, b) => a.diff - b.diff);

    el.innerHTML = sorted.length
      ? sorted.map(ex => {
          const badgeText = ex.diff < 0 ? `已过 ${Math.abs(ex.diff)} 天` : (ex.diff === 0 ? "就在今天" : `剩 ${ex.diff} 天`);
          const cls = ex.diff <= 7 && ex.diff >= 0 ? "is-urgent" : (ex.diff <= 21 && ex.diff > 7 ? "is-soon" : "is-safe");
          return `<div class="ct-row">
            <div class="ct-row-main">
              <b>${esc(ex.title)}</b>
              <small>${esc(ex.date)}${ex.place ? " · " + esc(ex.place) : ""}</small>
            </div>
            <div class="ct-row-right">
              <span class="ct-badge ${cls}">${badgeText}</span>
              <button type="button" class="ct-del-btn" data-ex-del="${ex.idx}" aria-label="删除考试">${ico("trash")}</button>
            </div>
          </div>`;
        }).join("")
      : `<div class="ct-row"><small class="muted">还没有考试倒计时，可在上方添加期末考试、四六级或论文截止日期</small></div>`;
  };

  $("examAddForm")?.addEventListener("submit", e => {
    e.preventDefault();
    const title = $("examTitle")?.value.trim();
    const date = $("examDate")?.value;
    const place = $("examPlace")?.value.trim() || "";
    if (!title || !date) return;
    examsList.push({ title, date, place });
    saveExams(examsList);
    $("examTitle").value = "";
    $("examPlace").value = "";
    renderExamsList();
    toast("已添加考试倒计时");
  });

  $("examList")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-ex-del]");
    if (!btn) return;
    examsList.splice(Number(btn.dataset.exDel), 1);
    saveExams(examsList);
    renderExamsList();
  });

  const BLOCKS_5 = [
    { label: "1-2 节 (08:00-09:50)", s: 1, e: 2 },
    { label: "3-4 节 (10:10-12:00)", s: 3, e: 4 },
    { label: "5-6 节 (14:00-15:50)", s: 5, e: 6 },
    { label: "7-8 节 (16:10-18:00)", s: 7, e: 8 },
    { label: "9-10 节 (19:00-20:50)", s: 9, e: 10 }
  ];
  const DAY_CN = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

  const renderFreeSlots = async () => {
    const grid = $("freeSlotsGrid");
    const sum = $("freeSlotsSummary");
    if (!grid) return;
    if ((!Array.isArray(schedState?.courses) || !schedState.courses.length) && typeof load_schedule === "function") {
      try { await load_schedule(); } catch {}
    }
    const todayWeek = typeof schedGetWeekNumber === "function"
      ? Math.max(1, Math.min(Number(schedState?.totalWeeks || 18), schedGetWeekNumber(new Date(), schedState?.startDate || "2026-08-31") || 1))
      : 1;
    const curWeek = schedState?.bound && Number(schedState?.selectedWeek) >= 1
      ? Number(schedState.selectedWeek)
      : todayWeek;
    const courses = Array.isArray(schedState?.courses) ? schedState.courses : [];
    const activeCourses = courses.filter(c => {
      if (typeof schedParseWeeks === "function") {
        const set = schedParseWeeks(c.weeks || "1-18");
        return !set.size || set.has(curWeek);
      }
      return true;
    });
    if (sum) sum.textContent = `第 ${curWeek} 周 · 共 ${activeCourses.length} 节排课`;

    const rows = [];
    for (let d = 1; d <= 7; d++) {
      const dayCourses = activeCourses.filter(c => Number(c.day) === d);
      const frees = BLOCKS_5.filter(b => !dayCourses.some(c => Number(c.start) <= b.e && Number(c.end) >= b.s));
      rows.push(`<div class="ct-row">
        <div class="ct-row-main">
          <b>${DAY_CN[d]}（空闲 ${frees.length} 大节）</b>
          <small>${frees.length ? frees.map(f => f.label.split(" ")[0]).join(" · ") : "当天全天满课"}</small>
        </div>
        <div class="ct-row-right">
          ${frees.length ? `<button type="button" class="outline" style="height:30px;min-height:30px;padding:0 11px;font-size:12px" data-free-todo="${DAY_CN[d]} ${frees[0].label}">+ 加入待办</button>` : `<span class="ct-badge is-soon">满课</span>`}
        </div>
      </div>`);
    }
    grid.innerHTML = rows.join("");
  };

  $("freeSlotsGrid")?.addEventListener("click", async e => {
    const btn = e.target.closest("[data-free-todo]");
    if (!btn) return;
    const label = btn.dataset.freeTodo;
    try {
      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({ title: `利用空档安排自习/事务（${label}）`, due_date: "" })
      });
      if (typeof load_tasks === "function") load_tasks();
      toast(`已将「${label}」加入我的待办`);
    } catch {
      toast("加入待办失败，请重试");
    }
  });
  $("refreshFreeSlotsBtn")?.addEventListener("click", renderFreeSlots);

  const renderIcsMeta = () => {
    const el = $("icsExportStats");
    if (!el) return;
    const list = Array.isArray(schedState?.courses) ? schedState.courses : [];
    const sd = schedState?.startDate || "2026-08-31";
    el.innerHTML = `
      <span class="ct-badge">当前课程 ${list.length} 门</span>
      <span class="ct-badge is-safe">开学周一 ${esc(sd)}</span>
      <span class="ct-badge">含课前 15 分钟提醒</span>
    `;
  };

  const PERIOD_START_HM = { 1: [8, 0], 2: [8, 55], 3: [10, 10], 4: [11, 5], 5: [14, 0], 6: [14, 55], 7: [16, 10], 8: [17, 5], 9: [19, 0], 10: [19, 55] };
  const PERIOD_END_HM = { 1: [8, 50], 2: [9, 50], 3: [11, 0], 4: [12, 0], 5: [14, 50], 6: [15, 50], 7: [17, 0], 8: [18, 0], 9: [19, 50], 10: [20, 50] };

  $("exportSchedIcsBtn")?.addEventListener("click", () => {
    const list = Array.isArray(schedState?.courses) ? schedState.courses : [];
    if (!list.length) return toast("当前课表暂无课程，请先添加或导入课表");
    const baseDate = new Date((schedState?.startDate || "2026-08-31") + "T00:00:00");
    if (Number.isNaN(baseDate.getTime())) return toast("开学日期格式无效，请先在课表设置中核对");
    const pad2 = n => String(n).padStart(2, "0");
    const fmtIcsDt = (d, hm) => `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(hm[0])}${pad2(hm[1])}00`;
    const escIcs = s => String(s || "").replace(/[\\,;]/g, m => "\\" + m).replace(/\n/g, "\\n");

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//XiaoWuZhiLi//Campus Schedule//CN",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:校务智理超级课表"
    ];
    let evtCount = 0;
    list.forEach((c, idx) => {
      const day = Math.min(7, Math.max(1, Number(c.day) || 1));
      const sP = Math.min(10, Math.max(1, Number(c.start) || 1));
      const eP = Math.min(10, Math.max(sP, Number(c.end) || sP));
      const wks = typeof schedParseWeeks === "function" ? [...schedParseWeeks(c.weeks || "1-18")] : [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16];
      const hmS = PERIOD_START_HM[sP] || [8, 0];
      const hmE = PERIOD_END_HM[eP] || [9, 50];
      wks.forEach(w => {
        const dt = new Date(baseDate.getTime() + ((w - 1) * 7 + (day - 1)) * 86400000);
        evtCount++;
        lines.push(
          "BEGIN:VEVENT",
          `UID:xawl-sched-${idx}-w${w}@messageweb.xyz`,
          `DTSTART;TZID=Asia/Shanghai:${fmtIcsDt(dt, hmS)}`,
          `DTEND;TZID=Asia/Shanghai:${fmtIcsDt(dt, hmE)}`,
          `SUMMARY:${escIcs(c.name || "课程")}`,
          `LOCATION:${escIcs(c.room || "校内教室")}`,
          `DESCRIPTION:${escIcs(`教师：${c.teacher || "未填"}｜第${w}周 第${sP}-${eP}节`)}`,
          "BEGIN:VALARM",
          "TRIGGER:-PT15M",
          "ACTION:DISPLAY",
          `DESCRIPTION:${escIcs((c.name || "课程") + " 即将开始")}`,
          "END:VALARM",
          "END:VEVENT"
        );
      });
    });
    lines.push("END:VCALENDAR");
    const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "校务智理_超级课表.ics";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
    toast(`已导出 ${evtCount} 条课程日程（.ics），可直接导入手机日历`);
  });

  const switchSchedToolsTab = tab => {
    $("schedToolsTabs")?.querySelectorAll("[data-sttab]").forEach(b => b.classList.toggle("on", b.dataset.sttab === tab));
    $("stPaneExams")?.classList.toggle("hide", tab !== "exams");
    $("stPaneFree")?.classList.toggle("hide", tab !== "free");
    $("stPaneIcs")?.classList.toggle("hide", tab !== "ics");
    if (tab === "exams") renderExamsList();
    if (tab === "free") renderFreeSlots();
    if (tab === "ics") renderIcsMeta();
  };
  $("schedToolsTabs")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-sttab]");
    if (!btn) return;
    switchSchedToolsTab(btn.dataset.sttab);
  });

  window.init_schedtools_page = () => {
    examsList = loadExams();
    const curOn = $("schedToolsTabs")?.querySelector(".sched-dseg-btn.on")?.dataset.sttab || "exams";
    switchSchedToolsTab(curOn);
  };
  window.open_sched_tools = (tab = "exams") => {
    examsList = loadExams();
    go("schedtools");
    switchSchedToolsTab(tab);
  };
  $("schedOpenToolsBtn")?.addEventListener("click", () => window.open_sched_tools("exams"));
  $("openSchedToolsHomeBtn")?.addEventListener("click", () => window.open_sched_tools("exams"));
  $("schedMobTools")?.addEventListener("click", () => window.open_sched_tools("exams"));
})();


/* ==================== v1.118 国奖级五大引擎（群通知拆解 / 知识库热更新 / 治理驾驶舱 / 奖助红线自检 / AI Agent 站内联动） ==================== */
(() => {
  /* ---------- 工具：通用图片高清压缩（用于群聊截图识图） ---------- */
  const compressNoticeImage = (file, maxSide = 2048, quality = 0.92) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片格式不支持"));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL("image/jpeg", quality));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });

  /* ---------- P0-1：多模态「群通知 / 截图」一键智能拆解器 ---------- */
  let npImages = [];
  let npLastData = null;
  let npAbortCtrl = null;

  const renderNpThumbs = () => {
    const box = $("noticeParserThumbs");
    const status = $("noticeParserImgStatus");
    if (!box) return;
    if (!npImages.length) {
      box.classList.add("hide");
      box.innerHTML = "";
      if (status) status.textContent = "";
      return;
    }
    box.classList.remove("hide");
    if (status) status.textContent = `已选 ${npImages.length} 张截图`;
    box.innerHTML = npImages.map((src, i) => `
      <div class="np-thumb">
        <img src="${src}" alt="群聊截图 ${i + 1}">
        <button type="button" data-np-rm-img="${i}" title="移除图片">&times;</button>
      </div>
    `).join("");
  };

  const renderNpResult = (data) => {
    npLastData = data;
    const box = $("noticeParserResult");
    if (!box) return;
    box.classList.remove("hide");
    $("npStudioSamplesCard")?.classList.add("hide");
    const tasksList = Array.isArray(data.tasks) ? data.tasks : [];
    const examsList = Array.isArray(data.exams) ? data.exams : [];
    const docsList = Array.isArray(data.related_docs) ? data.related_docs : [];

    box.innerHTML = `
      <div class="ct-alert-banner is-ok">
        ${ico("sparkles", "ico-xs")}
        <span><b>拆解完成：</b>${esc(data.summary || `共识别 ${tasksList.length} 项待办与 ${examsList.length} 项日程`)}</span>
      </div>

      ${tasksList.length ? `
        <div class="ct-card">
          <div class="ct-card-head">
            <b>${ico("check-square", "ico-xs")}提取出的待办事项 (${tasksList.length})</b>
            <small class="muted">勾选后一键写入「我的待办」</small>
          </div>
          <div class="ct-checklist">
            ${tasksList.map((t, i) => `
              <label class="ct-check-item">
                <input type="checkbox" data-np-task="${i}" checked>
                <div class="np-item-copy">
                  <b>${esc(t.title)}</b>
                  <small class="muted">${t.due_date ? `截止 ${esc(t.due_date)}` : "未注明截止日期"}${t.detail && t.detail !== t.title ? ` · ${esc(t.detail.slice(0, 72))}` : ""}</small>
                </div>
              </label>
            `).join("")}
          </div>
        </div>
      ` : ""}

      ${examsList.length ? `
        <div class="ct-card">
          <div class="ct-card-head">
            <b>${ico("bell-alarm", "ico-xs")}提取出的考试与重要日程 (${examsList.length})</b>
            <small class="muted">勾选后一键加入「考试倒计时」</small>
          </div>
          <div class="ct-checklist">
            ${examsList.map((ex, i) => `
              <label class="ct-check-item">
                <input type="checkbox" data-np-exam="${i}" checked>
                <div class="np-item-copy">
                  <b>${esc(ex.title)}</b>
                  <small class="muted">${esc(ex.date || "待定")}${ex.place ? ` · ${esc(ex.place)}` : ""}</small>
                </div>
              </label>
            `).join("")}
          </div>
        </div>
      ` : ""}

      ${docsList.length ? `
        <div class="ct-card">
          <div class="ct-card-head">
            <b>${ico("book", "ico-xs")}自动关联的校规依据</b>
            <small class="muted">点击直达原文条款</small>
          </div>
          <div class="np-doc-chips">
            ${docsList.map(d => `
              <button type="button" class="pill-btn" data-np-open-doc="${esc(d.title)}">
                ${ico("book", "ico-xs")}<span>${esc(d.title)}</span>
              </button>
            `).join("")}
          </div>
        </div>
      ` : ""}

      <div class="ct-foot-actions">
        <button type="button" id="npResetBtn" class="outline">清空重来</button>
        <button type="button" id="npCommitBtn" class="primary">${ico("check")}一键写入待办与倒计时</button>
      </div>
    `;

    box.querySelectorAll("[data-np-open-doc]").forEach(btn => {
      btn.addEventListener("click", () => {
        $("noticeParserDialog")?.close();
        open_doc_reader(btn.dataset.npOpenDoc);
      });
    });

    $("npResetBtn")?.addEventListener("click", () => {
      npImages = [];
      npLastData = null;
      if ($("noticeParserText")) $("noticeParserText").value = "";
      renderNpThumbs();
      box.classList.add("hide");
      box.innerHTML = "";
      $("npStudioSamplesCard")?.classList.remove("hide");
    });

    $("npCommitBtn")?.addEventListener("click", async () => {
      const btn = $("npCommitBtn");
      const checkedTasks = [...box.querySelectorAll("[data-np-task]:checked")].map(el => tasksList[Number(el.dataset.npTask)]).filter(Boolean);
      const checkedExams = [...box.querySelectorAll("[data-np-exam]:checked")].map(el => examsList[Number(el.dataset.npExam)]).filter(Boolean);
      if (!checkedTasks.length && !checkedExams.length) return toast("请至少勾选一项要写入的待办或日程");
      if (btn) { btn.disabled = true; btn.textContent = "正在写入…"; }

      let addedTasks = 0;
      for (const t of checkedTasks) {
        try {
          await api("/tasks", {
            method: "POST",
            body: JSON.stringify({ title: String(t.title || "").slice(0, 180), due_date: String(t.due_date || "") })
          });
          addedTasks++;
        } catch {}
      }

      let addedExams = 0;
      if (checkedExams.length) {
        try {
          const exKey = "xz_sched_exams_" + (me?.username || "guest");
          const curExams = JSON.parse(localStorage.getItem(exKey) || "[]");
          const arr = Array.isArray(curExams) ? curExams : [];
          for (const ex of checkedExams) {
            arr.push({
              id: "ex_np_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
              title: String(ex.title || "").slice(0, 48),
              date: /^\d{4}-\d{2}-\d{2}$/.test(String(ex.date || "")) ? ex.date : new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
              place: String(ex.place || "").slice(0, 40)
            });
            addedExams++;
          }
          localStorage.setItem(exKey, JSON.stringify(arr));
        } catch {}
      }

      if (addedTasks > 0 && typeof load_tasks === "function") load_tasks();
      if (btn) { btn.disabled = false; btn.innerHTML = `${ico("check")}一键写入待办与倒计时`; }
      toast(`写入成功：新增 ${addedTasks} 项待办${addedExams ? `、${addedExams} 场考试倒计时` : ""}`);
      $("noticeParserDialog")?.close();
    });
  };

  window.init_parser_page = () => {
    renderNpThumbs();
  };
  window.open_notice_parser = (prefillText = "") => {
    go("parser");
    if (prefillText && $("noticeParserText")) {
      $("noticeParserText").value = String(prefillText).slice(0, 6000);
    }
    renderNpThumbs();
  };

  $("openNoticeParserBtn")?.addEventListener("click", () => window.open_notice_parser());
  $("openNoticeParserFromTasksBtn")?.addEventListener("click", () => window.open_notice_parser());
  $("noticeParserPickImgBtn")?.addEventListener("click", () => $("noticeParserFiles")?.click());
  $("noticeParserFiles")?.addEventListener("change", async e => {
    const files = [...(e.target.files || [])].slice(0, 4 - npImages.length);
    for (const f of files) {
      try {
        const dataUrl = await compressNoticeImage(f, 2048, 0.92);
        npImages.push(dataUrl);
      } catch (err) { toast(err.message || "图片处理失败"); }
    }
    e.target.value = "";
    renderNpThumbs();
  });
  $("noticeParserThumbs")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-np-rm-img]");
    if (!btn) return;
    npImages.splice(Number(btn.dataset.npRmImg), 1);
    renderNpThumbs();
  });
  $("noticeParserDemoBtn")?.addEventListener("click", () => {
    if ($("noticeParserText")) {
      $("noticeParserText").value = "【辅导员通知】@全体同学：1. 请本周五 17:00 前把《四六级报名信息核对表》与本学年《家庭经济困难认定申请表》纸质版交至明德楼 304 学工办；2. 12月18日 09:00《数据结构与算法》期末考试，地点博学楼 B204，请务必携带学生证与身份证；3. 如因病无法参加期末考试，务必在开考前提交缓考申请与二甲医院诊断证明。";
    }
  });
  document.querySelectorAll("#npStudioSamplesCard .np-sample-btn[data-np-sample]").forEach(btn => {
    btn.addEventListener("click", () => {
      const ta = $("noticeParserText");
      if (ta) {
        ta.value = btn.dataset.npSample || "";
        ta.focus();
      }
    });
  });
  $("noticeParserStopBtn")?.addEventListener("click", () => {
    if (npAbortCtrl) {
      try { npAbortCtrl.abort(); } catch {}
      npAbortCtrl = null;
      toast("已停止群通知拆解");
    }
  });
  $("noticeParserRunBtn")?.addEventListener("click", async () => {
    const text = ($("noticeParserText")?.value || "").trim();
    if (!text && !npImages.length) return toast("请先粘贴群通知文字或上传群聊截图");
    const runBtn = $("noticeParserRunBtn");
    const stopBtn = $("noticeParserStopBtn");
    if (npAbortCtrl) { try { npAbortCtrl.abort(); } catch {} }
    npAbortCtrl = new AbortController();
    if (runBtn) { runBtn.disabled = true; runBtn.innerHTML = `${ico("sparkles")}正在智能拆解…`; }
    stopBtn?.classList.remove("hide");
    try {
      const today = new Date().toISOString().slice(0, 10);
      const res = await fetch(`${api_base}/ai/parse-notice`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ text, images: npImages, today }),
        signal: npAbortCtrl.signal
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "拆解失败，请稍后重试");
      renderNpResult(j);
    } catch (e) {
      if (e.name !== "AbortError") toast(e.message || "拆解失败");
    } finally {
      npAbortCtrl = null;
      if (runBtn) { runBtn.disabled = false; runBtn.innerHTML = `${ico("ai-brand", "ico-star")}开始智能拆解`; }
      stopBtn?.classList.add("hide");
    }
  });

  /* ---------- P0-2：校务知识库在线更新（管理员新增/删除补充校规） ---------- */
  window.open_custom_doc_dialog = (prefill = {}) => {
    if (!me || me.role !== "admin") return toast("仅系统管理员可新增或修改校规文件");
    const dlg = $("customDocDialog");
    if (!dlg) return;
    $("customDocId").value = prefill.custom_id ? String(prefill.custom_id) : "";
    $("customDocDlgTitle").textContent = prefill.custom_id ? "编辑校规文件" : "新增校规与补充通知";
    $("customDocTitle").value = prefill.title || "";
    if (prefill.dept && $("customDocDept")) $("customDocDept").value = prefill.dept;
    $("customDocNo").value = prefill.doc_no || "";
    $("customDocContent").value = prefill.content || "";
    if (!dlg.open) {
      dlg.showModal();
      try { dlg.focus({ preventScroll: true }); } catch {}
    }
  };

  $("openCustomDocBtn")?.addEventListener("click", () => window.open_custom_doc_dialog());
  $("openCustomDocFromStatsBtn")?.addEventListener("click", () => window.open_custom_doc_dialog());
  $("closeCustomDocDlg")?.addEventListener("click", () => $("customDocDialog")?.close());
  $("cancelCustomDocBtn")?.addEventListener("click", () => $("customDocDialog")?.close());

  $("customDocForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("saveCustomDocBtn");
    const payload = {
      custom_id: Number($("customDocId")?.value || 0) || undefined,
      title: ($("customDocTitle")?.value || "").trim(),
      dept: ($("customDocDept")?.value || "教务处").trim(),
      doc_no: ($("customDocNo")?.value || "").trim(),
      content: ($("customDocContent")?.value || "").trim()
    };
    if (btn) { btn.disabled = true; btn.textContent = "保存中…"; }
    try {
      const r = await api("/knowledge/custom", { method: "POST", body: JSON.stringify(payload) });
      toast(r.message || "校规文件已保存");
      $("customDocDialog")?.close();
      all_knowledge_docs_cache = null;
      if (typeof load_knowledge === "function") load_knowledge();
      if (typeof load_stats === "function" && !$("analyticsPage")?.classList.contains("hide")) load_stats();
    } catch (err) {
      toast(err.message || "保存失败");
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = `${ico("check")}保存并立即生效`; }
    }
  });

  document.addEventListener("click", async e => {
    const delBtn = e.target.closest("[data-del-custom-doc]");
    if (!delBtn) return;
    const cid = delBtn.dataset.delCustomDoc;
    if (!cid) return;
    if (!confirm("确定删除这份补充校规文件吗？")) return;
    try {
      await api(`/knowledge/custom/${encodeURIComponent(cid)}`, { method: "DELETE" });
      toast("已删除该校规文件");
      all_knowledge_docs_cache = null;
      if (typeof load_knowledge === "function") load_knowledge();
    } catch (err) {
      toast(err.message || "移除失败");
    }
  });

  /* ---------- P0-3：数据统计与常见咨询分析 ---------- */
  window.load_gov_insights = async () => {
    const hotEl = $("govHotTopics");
    const blindEl = $("govBlindSpots");
    const metaEl = $("govQueryMeta");
    if (!hotEl || !blindEl) return;
    try {
      const data = await api("/analytics/insights");
      const total = Number(data?.total_queries || 0);
      const rate = Number(data?.high_conf_rate ?? 100);
      const customCnt = Number(data?.custom_docs_count || 0);
      if (metaEl) {
        metaEl.textContent = total
          ? `累计问答 ${total} 次 · 制度匹配率 ${rate}%${customCnt ? ` · 新增补充规定 ${customCnt} 份` : ""}`
          : `师生使用「校务指南 AI」提问后，这里会自动统计常见咨询问题`;
      }

      const topics = Array.isArray(data?.hot_topics) ? data.hot_topics : [];
      if (!topics.length) {
        hotEl.innerHTML = `<div class="gov-empty muted">暂无咨询统计记录。师生在「校务指南 AI」提问后，这里会自动汇总常见问题并支持一键起草答疑通知。</div>`;
      } else {
        hotEl.innerHTML = topics.map((t, idx) => `
          <div class="gov-topic-row">
            <div class="gov-topic-top">
              <div class="gov-topic-title">
                <span class="gov-rank">${String(idx + 1).padStart(2, "0")}</span>
                <b>${esc(t.label)}</b>
                <small class="gov-dept-sep">· ${esc(t.dept)}</small>
              </div>
              <div class="gov-topic-right">
                <span class="gov-stat-num">${t.count} 次 · ${t.pct}%</span>
                <button type="button" class="outline gov-draft-btn" data-gov-draft="${idx}">${ico("sparkles", "ico-xs")}生成通知</button>
              </div>
            </div>
            <div class="gov-bar-track"><i style="width:${Math.max(8, t.pct)}%"></i></div>
            ${Array.isArray(t.samples) && t.samples.length ? `<small class="muted gov-sample">${esc(t.samples.slice(0, 2).join(" ｜ "))}</small>` : ""}
          </div>
        `).join("");

        hotEl.querySelectorAll("[data-gov-draft]").forEach(btn => {
          btn.addEventListener("click", async () => {
            const topicObj = topics[Number(btn.dataset.govDraft)];
            if (!topicObj) return;
            const oldHtml = btn.innerHTML;
            btn.disabled = true;
            btn.textContent = "起草中…";
            try {
              const r = await api("/analytics/draft-notice", {
                method: "POST",
                timeoutMs: 25000,
                body: JSON.stringify({ topic: topicObj.label, dept: topicObj.dept, samples: topicObj.samples || [] })
              });
              const draft = r?.draft;
              if (draft) {
                go("notices");
                setTimeout(() => {
                  const nDlg = $("dialog");
                  if ($("nEditId")) $("nEditId").value = "";
                  if ($("dialogTitle")) $("dialogTitle").textContent = "发布校园通知";
                  if ($("submitNoticeBtn")) $("submitNoticeBtn").textContent = "确认发布";
                  if ($("nTitle")) $("nTitle").value = draft.title || "";
                  if ($("nCategory") && draft.category) {
                    $("nCategory").value = draft.category;
                    if (typeof sync_xz_select === "function") sync_xz_select($("nCategory"));
                  }
                  if ($("nAudience") && draft.audience) $("nAudience").value = draft.audience;
                  if ($("nDeadline")) $("nDeadline").value = draft.deadline || "";
                  if ($("nBody")) $("nBody").value = draft.body || "";
                  $("nTasksWrap")?.classList.remove("hide");
                  if (nDlg && !nDlg.open) nDlg.showModal();
                  toast("已根据校规生成通知草稿，请核对后发布");
                }, 120);
              }
            } catch (err) {
              toast(err.message || "生成通知草稿失败");
            } finally {
              btn.disabled = false;
              btn.innerHTML = oldHtml;
            }
          });
        });
      }

      const spots = Array.isArray(data?.blind_spots) ? data.blind_spots : [];
      if (!spots.length) {
        blindEl.innerHTML = `<div class="gov-empty muted">${ico("check-square", "ico-xs")} 当前暂无待补充规定的问题，现有 ${Number(data?.total_docs_count || kb_total || 127)} 份校规制度已覆盖近期咨询。</div>`;
      } else {
        blindEl.innerHTML = spots.map((s, idx) => `
          <div class="gov-spot-row">
            <div class="gov-spot-main">
              <b>${esc(s.question)}</b>
              <small class="muted">归类：${esc(s.topic)} · 建议归口：${esc(s.dept)}</small>
            </div>
            <button type="button" class="outline gov-add-kb-btn" data-gov-spot="${idx}">${ico("plus", "ico-xs")}补充规定</button>
          </div>
        `).join("");
        blindEl.querySelectorAll("[data-gov-spot]").forEach(btn => {
          btn.addEventListener("click", () => {
            const sp = spots[Number(btn.dataset.govSpot)];
            if (!sp) return;
            window.open_custom_doc_dialog({
              title: `关于「${sp.question.slice(0, 28)}」的校务补充说明`,
              dept: sp.dept,
              content: `针对近期学生常问问题“${sp.question}”，现补充明确办理依据与流程如下：\n1. 受理部门：${sp.dept}\n2. 办理条件与材料：\n3. 办理时间与咨询电话：`
            });
          });
        });
      }
    } catch {
      hotEl.innerHTML = `<div class="gov-empty muted">统计数据加载失败，请点击右上角刷新重试。</div>`;
    }
  };

  /* ---------- P1-1：奖助学金 · 评优 · 毕业资格自查（默认空状态，不虚构假绩点） ---------- */
  const renderEligibility = () => {
    const rawGpa = ($("eligGpa")?.value || "").trim();
    const sumEl = $("eligSummary");
    const listEl = $("eligResults");
    if (!rawGpa || !Number.isFinite(parseFloat(rawGpa))) {
      if (sumEl) {
        sumEl.innerHTML = `
          <div class="ct-kpi"><small>已达标项目</small><b>—</b></div>
          <div class="ct-kpi"><small>差一步达标</small><b>—</b></div>
          <div class="ct-kpi"><small>未达条件</small><b>—</b></div>
          <div class="ct-kpi"><small>可申奖助预估</small><b>—</b></div>
        `;
      }
      if (listEl) {
        listEl.innerHTML = `<div class="ct-row"><small class="muted">请输入平均学分绩点 GPA（或在「GPA 绩点计算」中录入课程成绩自动带入），即可核对 7 项奖助学金、评优与学位申请条件。</small></div>`;
      }
      return;
    }
    const gpa = Math.max(0, Math.min(5, parseFloat(rawGpa) || 0));
    const rank = Number($("eligRank")?.value || 10);
    const fail = $("eligFail")?.value || "none";
    const punish = $("eligPunish")?.value || "none";
    const hasAid = !!$("eligAid")?.checked;
    const hasHonor = !!$("eligHonor")?.checked;

    const noFail = fail === "none";
    const noActivePunish = punish !== "active";
    const cleanRecord = punish === "none";

    const items = [
      {
        name: "国家奖学金（8000 元/年）",
        mutex: "与国家励志奖学金不可兼得",
        doc: "西安文理学院学生奖学金评定办法",
        guide: "aid",
        amount: 8000,
        eval: () => {
          if (!noFail || !cleanRecord) return { state: "red", tag: "暂不符合", reason: !noFail ? "要求学年内全部课程一次通过（存在挂科/补考记录即不符合申请条件）。" : "要求在校期间无任何违纪处分记录。" };
          if (rank <= 10 || (rank <= 30 && hasHonor)) return { state: "ok", tag: "已达标可申", reason: rank <= 10 ? `专业排名进入前 ${rank}% 且无挂科处分，符合国家奖学金评选条件。` : "排名在前 30% 内且具备省级以上突出获奖，满足申请条件。" };
          return { state: "warn", tag: "差一步达标", reason: `需智育/综测进入前 10%（或前 30% 且获省级以上竞赛奖项），当前排名为前 ${rank}%。` };
        }
      },
      {
        name: "国家励志奖学金（6000 元/年）",
        mutex: "与国家奖学金不可兼得 · 可兼得助学金",
        doc: "西安文理学院国家励志奖学金评定办法",
        guide: "aid",
        amount: 6000,
        eval: () => {
          if (!hasAid) return { state: "warn", tag: "需先做困难认定", reason: "申请前提为本学年已通过家庭经济困难学生认定，请先在“办事向导”查看认定材料。" };
          if (!noFail || !noActivePunish) return { state: "red", tag: "暂不符合", reason: !noFail ? "要求学年无不及格课程记录。" : "处分期内不可申报国家励志奖学金。" };
          if (rank <= 25 || (rank <= 30 && gpa >= 3.0)) return { state: "ok", tag: "已达标可申", reason: "已通过困难认定且成绩优良无挂科，符合国家励志奖学金申报条件。" };
          return { state: "warn", tag: "差一步达标", reason: `需成绩排名进入前 20%~30% 且绩点稳步提升（当前 GPA ${gpa.toFixed(2)}）。` };
        }
      },
      {
        name: "国家助学金（2800~4400 元/年）",
        mutex: "可与各类奖学金兼得",
        doc: "西安文理学院家庭经济困难学生认定工作实施办法（修订）",
        guide: "aid",
        amount: 3500,
        eval: () => {
          if (!noActivePunish) return { state: "red", tag: "暂不符合", reason: "尚在违纪处分期内，暂不符合国家助学金受助条件。" };
          if (!hasAid) return { state: "warn", tag: "需完成困难认定", reason: "须先提交家庭经济困难认定材料并审核通过，即可按档次受助。" };
          return { state: "ok", tag: "已达标可申", reason: "已完成家庭经济困难认定且遵纪守法，可按特困/困难/一般困难分档享受资助。" };
        }
      },
      {
        name: "校级优秀学生奖学金（一/二/三等）",
        mutex: "按综测分档评定",
        doc: "西安文理学院学生奖学金评定办法",
        guide: "aid",
        amount: 2000,
        eval: () => {
          if (!noFail || !noActivePunish) return { state: "red", tag: "暂不符合", reason: !noFail ? "学年存在不及格课程时，通常不具备当学年校级奖学金评定资格。" : "违纪处分期内暂不具备评优评奖资格。" };
          if (rank <= 10 && gpa >= 3.3) return { state: "ok", tag: "可冲刺一等奖", reason: `GPA ${gpa.toFixed(2)} 且排名前 ${rank}%，具备申请一等奖学金与校级三好学生条件。` };
          if (rank <= 30 && gpa >= 2.6) return { state: "ok", tag: "可申二/三等奖", reason: `GPA ${gpa.toFixed(2)} 且排名前 ${rank}%，符合校级二/三等奖学金参评条件。` };
          return { state: "warn", tag: "差一步达标", reason: "建议将专业排名提升至前 30% 且 GPA 达到 2.6 以上。" };
        }
      },
      {
        name: "普通本科生转专业申请资格",
        mutex: "需通过转入学院考核",
        doc: "西安文理学院普通本科生转专业及大类专业分流管理办法",
        guide: "major",
        amount: 0,
        eval: () => {
          if (!noActivePunish) return { state: "red", tag: "暂不符合", reason: "受违纪处分尚未解除期间，不得申请转专业。" };
          if (fail === "active") return { state: "warn", tag: "需注意重修", reason: "存在未通过课程可能影响接收学院综合排名与学分核算，建议及时重修。" };
          if (rank <= 20 || gpa >= 3.0) return { state: "ok", tag: "竞争优势强", reason: "无处分且学业成绩优良，申请热门转入专业具有较强竞争优势。" };
          return { state: "ok", tag: "可报名参评", reason: "符合基本申请资格，需重点准备转入学院的笔试与面试考核。" };
        }
      },
      {
        name: "学士学位授予条件核对",
        mutex: "毕业学位授予标准",
        doc: "西安文理学院学士学位授予工作实施细则",
        guide: "cert",
        amount: 0,
        eval: () => {
          if (!noActivePunish) return { state: "red", tag: "需解除处分", reason: "违纪处分未解除前无法正常授予学士学位，请务必对照《处分解除指南》按期申请解除。" };
          if (gpa < 2.0 || fail === "active") return { state: "red", tag: "学分/绩点提醒", reason: gpa < 2.0 ? `当前平均学分绩点 ${gpa.toFixed(2)} 低于 2.0 授予标准（差 ${(2.0 - gpa).toFixed(2)}），请尽快重修低分课程。` : "尚有未通过课程，请务必在毕业前完成重修并修满培养方案学分。" };
          return { state: "ok", tag: "符合授予条件", reason: `GPA ${gpa.toFixed(2)}（≥ 2.0）、无未解除处分，正常修满学分并通过毕业论文答辩即可授予学位。` };
        }
      },
      {
        name: "入党积极分子团组织推优",
        mutex: "德智体美劳综合考察",
        doc: "西安文理学院发展党员工作全流程指南",
        guide: "appeal",
        amount: 0,
        eval: () => {
          if (!noActivePunish || fail === "active") return { state: "red", tag: "暂不符合推优", reason: !noActivePunish ? "处分期内暂不具备团组织推优资格。" : "一般要求近一学年无挂科或已全部重修通过。" };
          if (rank <= 30 && gpa >= 2.5) return { state: "ok", tag: "符合推优标准", reason: "学业表现优良、无违纪记录，可向所在团支部提交入党申请与推优材料。" };
          return { state: "warn", tag: "建议提升成绩", reason: "建议保持专业前 50% 且无挂科，并积极参加志愿服务与第二课堂活动。" };
        }
      }
    ];

    const evaluated = items.map(it => ({ ...it, res: it.eval() }));
    const okCount = evaluated.filter(x => x.res.state === "ok").length;
    const warnCount = evaluated.filter(x => x.res.state === "warn").length;
    const redCount = evaluated.filter(x => x.res.state === "red").length;

    // 精确按互斥规则估算最高可申请资助金额：max(国奖, 励志, 校奖) + 助学金
    const okSet = new Set(evaluated.filter(x => x.res.state === "ok").map(x => x.name));
    const scholarshipMax = Math.max(
      okSet.has("国家奖学金（8000 元/年）") ? 8000 : 0,
      okSet.has("国家励志奖学金（6000 元/年）") ? 6000 : 0,
      okSet.has("校级优秀学生奖学金（一/二/三等）") ? 2000 : 0
    );
    const aidAmt = okSet.has("国家助学金（2800~4400 元/年）") ? 3500 : 0;
    const maxMoney = scholarshipMax + aidAmt;

    if (sumEl) {
      sumEl.innerHTML = `
        <div class="ct-kpi"><small>已达标项目</small><b style="color:#059669">${okCount} 项</b></div>
        <div class="ct-kpi"><small>差一步达标</small><b style="color:#d97706">${warnCount} 项</b></div>
        <div class="ct-kpi"><small>未达条件</small><b style="color:${redCount ? "#e11d48" : "#059669"}">${redCount} 项</b></div>
        <div class="ct-kpi"><small>可申奖助预估</small><b style="color:#2563eb">${maxMoney ? `¥${maxMoney}` : "—"}</b></div>
      `;
    }

    if (listEl) {
      listEl.innerHTML = evaluated.map(x => `
        <div class="elig-row is-${x.res.state}">
          <div class="elig-row-main">
            <div class="elig-row-head">
              <b>${esc(x.name)}</b>
              <span class="elig-dot-pill is-${x.res.state}"><i></i>${esc(x.res.tag)}</span>
            </div>
            <small class="muted">${esc(x.res.reason)} <span class="elig-mutex-txt">（${esc(x.mutex)}）</span></small>
          </div>
          <div class="elig-row-ops">
            <button type="button" class="outline" data-elig-doc="${esc(x.doc)}">依据</button>
            <button type="button" class="outline" data-elig-guide="${esc(x.guide)}">办理</button>
          </div>
        </div>
      `).join("");

      listEl.querySelectorAll("[data-elig-doc]").forEach(btn => {
        btn.addEventListener("click", () => {
          $("gpaCalcDialog")?.close();
          open_doc_reader(btn.dataset.eligDoc);
        });
      });
      listEl.querySelectorAll("[data-elig-guide]").forEach(btn => {
        btn.addEventListener("click", () => {
          $("gpaCalcDialog")?.close();
          window.open_guide_wizard?.(btn.dataset.eligGuide);
        });
      });
    }
  };

  window.render_eligibility = renderEligibility;

  const syncGpaToEligibility = () => {
    try {
      const saved = JSON.parse(localStorage.getItem("xz_gpa_courses_" + (me?.username || "guest")) || localStorage.getItem("xz_gpa_courses_v1") || "null");
      if (Array.isArray(saved) && saved.length) {
        let tc = 0, tw = 0, fails = 0;
        saved.forEach(c => {
          const cr = Math.max(0.5, Number(c.credit) || 0);
          const sc = Math.max(0, Math.min(100, Number(c.score) || 0));
          const gp = sc < 60 ? 0 : Math.min(5, Math.max(1, (sc - 50) / 10));
          tc += cr; tw += cr * gp;
          if (sc < 60) fails++;
        });
        if (tc > 0 && $("eligGpa")) $("eligGpa").value = (tw / tc).toFixed(2);
        if (fails > 0 && $("eligFail")) $("eligFail").value = "active";
        else if ($("eligFail") && $("eligFail").value === "active" && fails === 0) $("eligFail").value = "none";
      }
    } catch {}
  };

  window.switch_academic_tab = (tab = "gpa") => {
    const t = tab === "elig" ? "elig" : "gpa";
    $("academicTabs")?.querySelectorAll("[data-actab]").forEach(b => b.classList.toggle("on", b.dataset.actab === t));
    $("acPaneGpa")?.classList.toggle("hide", t !== "gpa");
    $("acPaneElig")?.classList.toggle("hide", t !== "elig");
    if (t === "elig") {
      syncGpaToEligibility();
      renderEligibility();
    }
    if (typeof window.sync_nav_sliders === "function") {
      requestAnimationFrame(() => window.sync_nav_sliders());
      setTimeout(() => window.sync_nav_sliders(), 45);
    }
  };

  $("academicTabs")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-actab]");
    if (!btn) return;
    window.switch_academic_tab(btn.dataset.actab);
  });

  window.open_eligibility_dialog = () => {
    window.open_gpa_calc?.("elig");
  };

  $("gpaToEligibilityBtn")?.addEventListener("click", () => {
    window.switch_academic_tab("elig");
  });
  ["eligGpa", "eligRank", "eligFail", "eligPunish", "eligAid", "eligHonor"].forEach(id => {
    $(id)?.addEventListener("input", renderEligibility);
    $(id)?.addEventListener("change", renderEligibility);
  });

  /* ---------- P1-2：校务指南 AI Agent 对话内原生站内动作胶囊（与原站追问胶囊同源） ---------- */
  const inferClientAgentActions = (question, answerText) => {
    const hay = `${question || ""} ${(answerText || "").slice(0, 420)}`;
    const out = [];
    const add = (id, label, icon, payload) => {
      if (out.length >= 3 || out.some(a => a.id === id)) return;
      out.push({ id, label, icon, payload });
    };
    if (/缓考/.test(hay)) add("guide_defer", "缓考办事向导", "guide", { action: "guide", tab: "defer" });
    else if (/转专业/.test(hay)) add("guide_major", "转专业向导", "guide", { action: "guide", tab: "major" });
    else if (/休学|复学/.test(hay)) add("guide_leave", "休学复学向导", "guide", { action: "guide", tab: "leave" });
    else if (/困难认定|助学金|资助|贷款/.test(hay)) add("guide_aid", "困难资助向导", "guide", { action: "guide", tab: "aid" });
    else if (/学生证|火车票|优惠卡/.test(hay)) add("guide_id", "学生证补办向导", "guide", { action: "guide", tab: "student_id" });
    else if (/参军|入伍|征兵|退役/.test(hay)) add("guide_mil", "参军入伍向导", "guide", { action: "guide", tab: "military" });
    else if (/毕业证|学位证.*补办/.test(hay)) add("guide_dip", "证书补办向导", "guide", { action: "guide", tab: "diploma" });
    else if (/处分|申诉|解除/.test(hay)) add("guide_app", "申诉解除向导", "guide", { action: "guide", tab: "appeal" });

    if (/奖学金|励志|助学金|评优|三好|推优|学位授予/.test(hay)) add("elig", "奖助红线自检", "award", { action: "eligibility" });
    if (/绩点|gpa|挂科|重修|学士学位/i.test(hay)) add("gpa", "GPA 核算预警", "gpa", { action: "gpa" });
    if (/课表|空闲|考试时间|倒计时/.test(hay)) add("sched", "课表与倒计时", "schedule", { action: "schedule" });
    if (/提交|材料|截止|步骤|流程/.test(hay) && (answerText || "").length >= 60) add("parse", "拆解为待办", "todo", { action: "parse_answer" });
    return out.slice(0, 3);
  };

  window.render_ai_agent_actions = () => {};
})();


/* ==================== v1.120 全场景工具直达调度器 & AI 全功能调用增强 ==================== */
(() => {
  window.invoke_campus_tool = (tool, payload = {}) => {
    // 若在移动端侧边栏内点击，先收起侧边抽屉
    document.body.classList.remove("nav-open");
    $("sidebar")?.classList.remove("open");
    $("sidebarBackdrop")?.classList.remove("show");

    const t = String(tool || "").trim();
    const stayInAiStudio = cur_page === "ai" && !payload.forceFullPage && typeof window.open_ai_studio === "function";
    if (t === "notice_parser" || t === "parser") {
      if (stayInAiStudio) {
        window.open_ai_studio("parser");
        if (payload.prefill && $("noticeParserText")) $("noticeParserText").value = String(payload.prefill);
      } else {
        window.open_notice_parser?.(payload.prefill || "");
      }
    } else if (t === "academic_check" || t === "gpa_calc" || t === "academic") {
      if (stayInAiStudio) {
        window.open_ai_studio("academic", { subTab: "gpa" });
      } else {
        window.open_gpa_calc?.("gpa");
      }
    } else if (t === "eligibility") {
      if (stayInAiStudio) {
        window.open_ai_studio("academic", { subTab: "elig" });
      } else {
        window.open_gpa_calc?.("elig");
      }
      setTimeout(() => {
        if (payload.gpa !== undefined && $("eligGpa")) $("eligGpa").value = String(payload.gpa);
        if (payload.rank && $("eligRank")) $("eligRank").value = String(payload.rank);
        if (payload.fail && $("eligFail")) $("eligFail").value = String(payload.fail);
        if (payload.punish && $("eligPunish")) $("eligPunish").value = String(payload.punish);
        if (typeof payload.aid === "boolean" && $("eligAid")) $("eligAid").checked = payload.aid;
        if (typeof payload.honor === "boolean" && $("eligHonor")) $("eligHonor").checked = payload.honor;
        $("eligGpa")?.dispatchEvent(new Event("input", { bubbles: true }));
      }, 60);
    } else if (t === "import_gpa" && Array.isArray(payload.courses) && payload.courses.length) {
      try {
        const key = "xz_gpa_courses_" + (me?.username || "guest");
        const cur = JSON.parse(localStorage.getItem(key) || "[]");
        const next = [...(Array.isArray(cur) ? cur : []), ...payload.courses.map(c => ({
          name: String(c.name || "课程").slice(0, 40),
          credit: Math.max(0.5, Number(c.credit) || 3),
          score: Math.min(100, Math.max(0, Number(c.score) || 0))
        }))];
        localStorage.setItem(key, JSON.stringify(next));
      } catch {}
      if (stayInAiStudio) window.open_ai_studio("academic", { subTab: "gpa" });
      else window.open_gpa_calc?.("gpa");
      toast(`已导入 ${payload.courses.length} 门课程并核算 GPA`);
    } else if (t === "guide_wizard" || t === "guide") {
      const tab = payload.tab || "defer";
      if (stayInAiStudio) {
        window.open_ai_studio("guide", { subTab: tab });
      } else {
        window.open_guide_wizard?.(tab);
      }
      if (payload.reason) {
        setTimeout(() => {
          if ($("gwReason")) $("gwReason").value = String(payload.reason);
        }, 60);
      }
    } else if (t === "sched_tools" || t === "sched_exams" || t === "schedtools") {
      if (stayInAiStudio) window.open_ai_studio("schedtools", { subTab: "exams" });
      else window.open_sched_tools?.("exams");
    } else if (t === "sched_free") {
      if (stayInAiStudio) window.open_ai_studio("schedtools", { subTab: "free" });
      else window.open_sched_tools?.("free");
    } else if (t === "sched_ics") {
      if (stayInAiStudio) window.open_ai_studio("schedtools", { subTab: "ics" });
      else window.open_sched_tools?.("ics");
    } else if (t === "add_exams" && Array.isArray(payload.items) && payload.items.length) {
      try {
        const exKey = "xz_sched_exams_" + (me?.username || "guest");
        const cur = JSON.parse(localStorage.getItem(exKey) || "[]");
        const arr = Array.isArray(cur) ? cur : [];
        payload.items.forEach(ex => {
          arr.push({
            id: "ex_ai_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
            title: String(ex.title || "考试").slice(0, 48),
            date: /^\d{4}-\d{2}-\d{2}$/.test(String(ex.date || "")) ? ex.date : new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
            place: String(ex.place || "").slice(0, 40)
          });
        });
        localStorage.setItem(exKey, JSON.stringify(arr));
      } catch {}
      if (stayInAiStudio) window.open_ai_studio("schedtools", { subTab: "exams" });
      else window.open_sched_tools?.("exams");
      toast(`已添加 ${payload.items.length} 场考试倒计时`);
    } else if (t === "schedule") {
      if (stayInAiStudio) window.open_ai_studio("schedule");
      else go("schedule");
    } else if (t === "tasks") {
      if (stayInAiStudio) window.open_ai_studio("tasks");
      else go("tasks");
    } else if (t === "custom_kb") {
      window.open_custom_doc_dialog?.(payload);
    } else if (t === "school_picker") {
      $("aiSchoolBtn")?.click();
    }
  };

  // 全局委托：全站任意位置带有 [data-open-tool] 的按钮一键调起对应工具
  document.addEventListener("click", e => {
    const btn = e.target.closest("[data-open-tool]");
    if (!btn) return;
    e.preventDefault();
    const tool = btn.dataset.openTool;
    const tab = btn.dataset.toolTab || "";
    window.invoke_campus_tool(tool, { tab });
  });
})();

/* ==================== v1.139 AI 界面一体化工具舱（同屏切换全站工具 + 双向联调） ==================== */
(function init_ai_studio_workbench() {
  const PORTAL_MAP = {
    parser: { pageId: "parserPage", init: () => window.init_parser_page?.() },
    academic: { pageId: "academicPage", init: opts => { window.init_academic_page?.(); if (opts?.subTab) window.switch_academic_tab?.(opts.subTab); } },
    guide: { pageId: "guidePage", init: opts => { window.init_guide_page?.(); if (opts?.subTab) window.render_guide_scene?.(opts.subTab); } },
    schedtools: { pageId: "schedtoolsPage", init: opts => { window.init_schedtools_page?.(); if (opts?.subTab) { const b = $("schedToolsTabs")?.querySelector(`[data-sttab="${opts.subTab}"]`); b?.click(); } } }
  };

  let studioOpen = false;
  let activeTab = "parser";
  let mountedToolKey = null;
  let mountedPanelEl = null;
  let studioSchedDay = (new Date().getDay() || 7);

  const restoreMountedPanel = () => {
    if (!mountedToolKey || !mountedPanelEl) return;
    const homeSec = $(PORTAL_MAP[mountedToolKey]?.pageId);
    if (homeSec && mountedPanelEl.parentElement !== homeSec) {
      homeSec.appendChild(mountedPanelEl);
    }
    mountedToolKey = null;
    mountedPanelEl = null;
  };

  const renderStudioSchedulePane = host => {
    const now = new Date();
    const weekNo = typeof schedGetWeekNumber === "function"
      ? Math.max(1, Math.min(schedState.totalWeeks || 18, schedGetWeekNumber(now, schedState.startDate) || 1))
      : 1;
    const dayNames = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    const courses = typeof schedCoursesOfDay === "function" ? schedCoursesOfDay(weekNo, studioSchedDay) : [];
    const season = typeof schedCurrentSeason === "function" ? schedCurrentSeason(now) : "winter";
    const periods = (typeof SCHED_PERIODS !== "undefined" && SCHED_PERIODS[season]) || [];
    const pTime = n => periods.find(p => p.n === Number(n)) || { s: `第${n}节`, e: "" };

    const dayPills = [1, 2, 3, 4, 5, 6, 7].map(d =>
      `<button type="button" class="ai-st-day-pill${d === studioSchedDay ? " active" : ""}" data-st-day="${d}">${dayNames[d]}</button>`
    ).join("");

    const listHtml = courses.length
      ? courses.map(c => {
          const st = pTime(c.start);
          const ed = pTime(c.end);
          return `<div class="ai-st-course-row">
            <div class="ai-st-course-time"><b>${schedEsc(st.s || "")}</b><small>${schedEsc(ed.e || "")}</small></div>
            <div class="ai-st-course-main">
              <b>${schedEsc(c.name || "未命名课程")}</b>
              <small>第${c.start}-${c.end}节 · ${schedEsc(c.room || "待定教室")}${c.teacher ? " · " + schedEsc(c.teacher) : ""}</small>
            </div>
          </div>`;
        }).join("")
      : `<div class="ai-st-empty">第 ${weekNo} 周 · ${dayNames[studioSchedDay]} 暂无排课</div>`;

    host.innerHTML = `
      <div class="ai-st-live-card">
        <div class="ai-st-live-head">
          <div><b>第 ${weekNo} 周 · ${dayNames[studioSchedDay]}课表</b><small>共 ${courses.length} 门课</small></div>
          <div class="ai-st-live-ops">
            <button type="button" class="outline" data-st-act="ai-import">AI 导课表</button>
            <button type="button" class="outline" data-st-act="go-schedule">完整课表</button>
          </div>
        </div>
        <div class="ai-st-day-row">${dayPills}</div>
        <div class="ai-st-course-list">${listHtml}</div>
      </div>`;

    host.querySelectorAll("[data-st-day]").forEach(btn => {
      btn.onclick = () => {
        studioSchedDay = Number(btn.dataset.stDay);
        renderStudioSchedulePane(host);
      };
    });
    host.querySelector('[data-st-act="ai-import"]')?.addEventListener("click", () => $("schedImportImgBtn")?.click());
    host.querySelector('[data-st-act="go-schedule"]')?.addEventListener("click", () => go("schedule"));
  };

  const renderStudioTasksPane = host => {
    const list = Array.isArray(tasks) ? tasks : [];
    const pending = list.filter(t => t.status !== "completed");
    const done = list.filter(t => t.status === "completed");

    const rowsHtml = list.length
      ? list.slice(0, 25).map(t => `
          <label class="ai-st-task-row${t.status === "completed" ? " is-done" : ""}">
            <input type="checkbox" data-st-task-id="${t.id}" ${t.status === "completed" ? "checked" : ""}>
            <div>
              <b>${schedEsc(t.title || "")}</b>
              ${t.due_date ? `<small>截止：${schedEsc(t.due_date)}</small>` : ""}
            </div>
          </label>`).join("")
      : `<div class="ai-st-empty">当前没有待办事项，可在上方快速添加</div>`;

    host.innerHTML = `
      <div class="ai-st-live-card">
        <div class="ai-st-live-head">
          <div><b>我的待办清单</b><small>待处理 ${pending.length} · 已完成 ${done.length}</small></div>
          <button type="button" class="outline" data-st-act="go-tasks">全部待办</button>
        </div>
        <form id="aiStudioQuickTaskForm" class="ai-st-task-form">
          <input id="aiStudioQuickTaskInput" placeholder="快速新增一条待办…" maxlength="120" required>
          <button type="submit" class="primary">添加</button>
        </form>
        <div class="ai-st-task-list">${rowsHtml}</div>
      </div>`;

    host.querySelector('[data-st-act="go-tasks"]')?.addEventListener("click", () => go("tasks"));
    host.querySelector("#aiStudioQuickTaskForm")?.addEventListener("submit", async e => {
      e.preventDefault();
      const inp = host.querySelector("#aiStudioQuickTaskInput");
      const title = String(inp?.value || "").trim();
      if (!title) return;
      try {
        await api("/tasks", { method: "POST", body: JSON.stringify({ title, due_date: "" }) });
        tasks = await api("/tasks");
        render_tasks();
        render_home();
        renderStudioTasksPane(host);
        toast("已加入待办");
      } catch { toast("添加失败，请先登录"); }
    });
    host.querySelectorAll("[data-st-task-id]").forEach(cb => {
      cb.onchange = async () => {
        const id = Number(cb.dataset.stTaskId);
        const status = cb.checked ? "completed" : "pending";
        try {
          await api("/tasks/" + id, { method: "PATCH", body: JSON.stringify({ status }) });
          tasks = await api("/tasks");
          render_tasks();
          render_home();
          renderStudioTasksPane(host);
        } catch {
          cb.checked = !cb.checked;
          toast("状态更新失败");
        }
      };
    });
  };

  const renderActiveStudioTab = (tab, opts = {}) => {
    activeTab = tab || "parser";
    $("aiStudioTabs")?.querySelectorAll(".ai-st-tab[data-studio-tab]").forEach(b => {
      const on = b.dataset.studioTab === activeTab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
      if (on) {
        try { b.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" }); } catch {}
      }
    });

    const mount = $("aiStudioMount");
    const live = $("aiStudioLivePane");
    if (!mount || !live) return;

    restoreMountedPanel();

    if (PORTAL_MAP[activeTab]) {
      live.classList.add("hide");
      live.innerHTML = "";
      mount.classList.remove("hide");
      const spec = PORTAL_MAP[activeTab];
      const homeSec = $(spec.pageId);
      const panel = homeSec?.querySelector(".ct-page-panel");
      if (panel) {
        mount.innerHTML = "";
        mount.appendChild(panel);
        mountedToolKey = activeTab;
        mountedPanelEl = panel;
      }
      spec.init(opts);
      requestAnimationFrame(() => window.sync_nav_sliders?.());
    } else {
      mount.classList.add("hide");
      live.classList.remove("hide");
      if (activeTab === "schedule") renderStudioSchedulePane(live);
      else if (activeTab === "tasks") renderStudioTasksPane(live);
    }
  };

  window.open_ai_studio = (tab = activeTab || "parser", opts = {}) => {
    if (cur_page !== "ai") go("ai");
    studioOpen = true;
    $("aiWorkspace")?.classList.add("studio-open");
    $("aiStudioDrawer")?.classList.remove("hide");
    $("aiStudioBackdrop")?.classList.remove("hide");
    $("toggleAiStudio")?.classList.add("is-active");
    renderActiveStudioTab(tab, opts);
  };

  window.close_ai_studio = (silent = false) => {
    if (!studioOpen && !mountedToolKey) return;
    studioOpen = false;
    restoreMountedPanel();
    $("aiWorkspace")?.classList.remove("studio-open");
    $("aiStudioDrawer")?.classList.add("hide");
    $("aiStudioBackdrop")?.classList.add("hide");
    $("toggleAiStudio")?.classList.remove("is-active");
    if (!silent) requestAnimationFrame(() => window.sync_nav_sliders?.());
  };

  window.refresh_ai_studio_live = () => {
    if (!studioOpen) return;
    const live = $("aiStudioLivePane");
    if (!live || live.classList.contains("hide")) return;
    if (activeTab === "schedule") renderStudioSchedulePane(live);
    else if (activeTab === "tasks") renderStudioTasksPane(live);
  };

  $("toggleAiStudio")?.addEventListener("click", () => {
    if (studioOpen) window.close_ai_studio();
    else window.open_ai_studio(activeTab || "parser");
  });
  $("closeAiStudio")?.addEventListener("click", () => window.close_ai_studio());
  $("aiStudioBackdrop")?.addEventListener("click", () => window.close_ai_studio());
  $("aiStudioTabs")?.addEventListener("click", e => {
    const btn = e.target.closest(".ai-st-tab[data-studio-tab]");
    if (btn) renderActiveStudioTab(btn.dataset.studioTab);
  });

  // 双向联调：一键把当前工具舱内容带入 AI 对话输入框
  $("aiStudioSendToAi")?.addEventListener("click", () => {
    let prompt = "";
    if (activeTab === "parser") {
      const txt = ($("noticeParserText")?.value || "").trim();
      prompt = txt ? `请帮我解读以下群通知并提取关键办理步骤与截止时间：\n${txt.slice(0, 600)}` : "请帮我拆解一下最近需要注意的校园通知重点与待办事项。";
    } else if (activeTab === "academic") {
      const gpaVal = $("eligGpa")?.value || "";
      prompt = gpaVal ? `我目前 GPA 为 ${gpaVal}，请结合西安文理学院制度帮我分析学位授予风险和可申报的奖助学金方案。` : "请结合西安文理学院规定，帮我说明 GPA 绩点计算规则与奖学金申报条件。";
    } else if (activeTab === "guide") {
      const activeGuide = $("guideTabs")?.querySelector(".pill-btn.active")?.textContent?.trim() || "校园事务";
      prompt = `我想办理「${activeGuide}」，请列出最关键的材料清单、审批部门和注意事项。`;
    } else if (activeTab === "schedtools" || activeTab === "schedule") {
      prompt = "请结合我当前的个人课表和作息时间，帮我梳理今天与本周的课程安排和空闲时段建议。";
    } else if (activeTab === "tasks") {
      const pending = (Array.isArray(tasks) ? tasks : []).filter(t => t.status !== "completed");
      prompt = pending.length
        ? `我当前有 ${pending.length} 条未完成待办（${pending.slice(0, 4).map(t => t.title).join("、")}），请帮我按轻重缓急安排处理顺序。`
        : "我目前待办都已清空，请提醒我本学期近期有哪些常见的教务/学工重要时间节点。";
    }
    const qEl = $("question");
    if (qEl && prompt) {
      qEl.value = prompt;
      qEl.dispatchEvent(new Event("input", { bubbles: true }));
      if (window.innerWidth <= 1023) window.close_ai_studio();
      qEl.focus();
      toast("已填入当前工具上下文，点发送即可让 AI 深度分析");
    }
  });
})();

/* ---- v1.144 快捷指令面板（配合方案一：所有校规/联网/课表均由 AI 后台全自动判断，前端零繁琐开关） ---- */
(function init_ai_slash_commands() {
  const setNativeSeg = (targetId, val) => {
    const sel = $(targetId);
    if (sel) {
      sel.value = val;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      window.sync_ai_preset_from_native?.();
    }
  };

  const SLASH_COMMANDS = [
    { cmd: "/解题", label: "拍照/文字解题", icon: "i-edit", desc: "支持文字题、拍题图与习题文档，分步详细推导并规范渲染公式", fill: "/解题 " },
    { cmd: "/查校规", label: "查校规", icon: "i-book", desc: "自动检索本校 117 份正式制度并必要时联网核验官网", fill: "请结合西安文理学院正式制度，告诉我：", model: "deepseek-flash" },
    { cmd: "/对比制度", label: "对比制度", icon: "i-sliders", desc: "横向对比两项制度或奖学金的申请条件与限制", fill: "请用清晰表格对比以下两项制度的申请条件、标准和注意事项：", model: "deepseek-v4-pro" },
    { cmd: "/算绩点", label: "算绩点", icon: "i-award", desc: "按本校五分制精确核算 GPA、学位余量与奖助资格", fill: "帮我按学校五分制精确核算 GPA 并评估学位和奖学金资格，并生成导入确认卡：" },
    { cmd: "/写申请书", label: "写申请书", icon: "i-edit", desc: "结合本校规定起草缓考、转专业或休学正式申请", fill: "请依据学校相关规定，帮我起草一份格式规范的申请书并附材料清单，事由如下：", model: "deepseek-v4-pro" },
    { cmd: "/拆通知", label: "拆通知", icon: "i-sparkles", desc: "打开群通知拆解工具，一键提取待办与截止时间", action: () => window.open_ai_studio?.("parser") },
    { cmd: "/导课表", label: "导课表", icon: "i-calendar", desc: "打开 AI 智能导课表，支持原版 PDF、表格与截图", action: () => { go("schedule"); setTimeout(() => $("schedImportImgBtn")?.click() || $("scheduleAiImportDialog")?.showModal(), 120); } },
    { cmd: "/查空档", label: "查空档与早八", icon: "i-clock", desc: "AI 自动读取个人课表，分析早八分布与自习空档", fill: "请读取我的个人课表，帮我分析本周课程安排、早八分布以及适合去图书馆自习的空档时段。" }
  ];

  const qEl = $("question");
  const menuEl = $("aiSlashMenu");
  let activeIdx = 0;
  let visibleCmds = [];

  const closeSlash = () => {
    menuEl?.classList.add("hide");
    visibleCmds = [];
  };
  window.__closeAiSlashMenu = closeSlash;

  const applySlashCmd = (item) => {
    closeSlash();
    if (!item) return;
    if (typeof item.action === "function") {
      if (qEl && qEl.value.trim().startsWith("/")) { qEl.value = ""; auto_resize_question(); }
      item.action();
      return;
    }
    if (item.model) setNativeSeg("aiModel", item.model);
    if (qEl) {
      qEl.value = item.fill || "";
      qEl.dispatchEvent(new Event("input", { bubbles: true }));
      auto_resize_question();
      qEl.focus();
    }
  };

  const renderSlashMenu = (filterText = "") => {
    if (!menuEl) return;
    const kw = String(filterText || "").replace(/^\/+/, "").trim().toLowerCase();
    visibleCmds = SLASH_COMMANDS.filter(c => !kw || c.cmd.toLowerCase().includes(kw) || c.label.toLowerCase().includes(kw) || c.desc.toLowerCase().includes(kw));
    if (!visibleCmds.length) { closeSlash(); return; }
    activeIdx = Math.min(activeIdx, visibleCmds.length - 1);
    menuEl.innerHTML = `<div class="ai-slash-head"><span>快捷指令</span><div class="ai-slash-head-right"><small>↑↓ 选择 · Enter 确认</small><button type="button" class="ai-slash-close" aria-label="关闭快捷指令" title="关闭">×</button></div></div>` +
      visibleCmds.map((c, i) => `
        <button type="button" class="ai-slash-item${i === activeIdx ? " is-active" : ""}" data-slash-idx="${i}" role="option">
          <span class="ai-slash-ico"><svg class="ico" aria-hidden="true"><use href="#${c.icon}"/></svg></span>
          <span class="ai-slash-body">
            <span class="ai-slash-title">${esc(c.label)}</span>
            <span class="ai-slash-desc">${esc(c.desc)}</span>
          </span>
        </button>
      `).join("");
    menuEl.classList.remove("hide");
  };

  qEl?.addEventListener("input", () => {
    const val = qEl.value;
    if (val.startsWith("/") && !val.includes("\n") && val.length <= 16) {
      activeIdx = 0;
      window.__closeAskAttachPop?.();
      renderSlashMenu(val);
    } else {
      closeSlash();
    }
  });

  qEl?.addEventListener("keydown", e => {
    if (!menuEl || menuEl.classList.contains("hide") || !visibleCmds.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % visibleCmds.length;
      renderSlashMenu(qEl.value);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + visibleCmds.length) % visibleCmds.length;
      renderSlashMenu(qEl.value);
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      applySlashCmd(visibleCmds[activeIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeSlash();
    }
  });

  menuEl?.addEventListener("click", e => {
    if (e.target.closest?.(".ai-slash-close")) {
      e.stopPropagation();
      closeSlash();
      return;
    }
    const btn = e.target.closest("[data-slash-idx]");
    if (!btn) return;
    applySlashCmd(visibleCmds[Number(btn.dataset.slashIdx)]);
  });

  $("askSlashMenuTrigger")?.addEventListener("click", e => {
    e.stopPropagation();
    window.__closeAskAttachPop?.();
    if (menuEl && !menuEl.classList.contains("hide")) {
      closeSlash();
      return;
    }
    activeIdx = 0;
    renderSlashMenu("");
    qEl?.focus();
  });

  document.addEventListener("pointerdown", e => {
    if (!menuEl || menuEl.classList.contains("hide")) return;
    const isTrigger = e.target === $("askSlashMenuTrigger") || e.target.closest?.("#askSlashMenuTrigger");
    const isTextarea = e.target === qEl;
    if (isTextarea && !(qEl?.value || "").startsWith("/")) {
      closeSlash();
      return;
    }
    if (!menuEl.contains(e.target) && !isTrigger && !isTextarea) closeSlash();
  }, { passive: true });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && menuEl && !menuEl.classList.contains("hide")) closeSlash();
  });
  $("messages")?.addEventListener("scroll", () => {
    if (menuEl && !menuEl.classList.contains("hide")) closeSlash();
  }, { passive: true });
})();

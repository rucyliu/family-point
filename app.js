/**
 * ============================================================
 * app.js
 * 前端核心控制器（LIFF 認證 / GAS API / 本地快取 / 4 頁籤與模組掛鉤）
 * ============================================================
 */

const APP_CONFIG = {
  LIFF_ID: '2012842361-Lcl8XCf6',       // 填入 LINE Developers 產出的 LIFF ID
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbybJDE6sB1IVsMGKQHd6us3pH7k4ZW0VqT8e33zxyjothDjWf17sSKoa3lDzzzLMaqy/exec',   // 填入 GAS 部署的 Web App /exec 網址
  CACHE_KEY: 'chore_ledger_bootstrap_v1'
};

/** 全域前端狀態 */
const AppState = {
  isMockMode: false,
  auth: null,            // { line_user_id, display_name, picture_url }
  liffEnv: {
    inClient: false,
    contextType: 'external', // 'group' | 'room' | 'utou' | 'external'
    groupId: ''
  },
  currentUser: null,
  users: [],
  config: {},
  chores: [],
  dateContext: null,
  activeTab: 'checkin',
  selectedCalendarDate: '',
  lastSyncedAt: ''
};

/* ============================================================
 * 工具：非阻斷式頂部 Toast 與 HTML 跳脫
 * ============================================================ */
const Toast = {
  show(message, type = 'info', durationMs = 2800) {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    const iconMap = {
      info: 'fa-circle-info',
      success: 'fa-circle-check',
      warn: 'fa-triangle-exclamation',
      error: 'fa-circle-xmark'
    };

    el.className = `toast toast-${type}`;
    el.innerHTML = `<i class="fa-solid ${iconMap[type] || iconMap.info}"></i><span>${escapeHtml(message)}</span>`;
    container.appendChild(el);

    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => el.remove(), 250);
    }, durationMs);
  }
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ============================================================
 * GAS API 通訊層（使用 text/plain 避開 CORS Preflight）
 * ============================================================ */
async function callGasApi(action, payload = {}) {
  if (AppState.isMockMode) {
    return mockGasResponse(action, payload);
  }

  const res = await fetch(APP_CONFIG.GAS_API_URL, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action,
      auth: AppState.auth,
      payload
    })
  });

  if (!res.ok) {
    throw new Error(`HTTP 錯誤 (${res.status})`);
  }

  const json = await res.json();
  if (!json.success) {
    const errMsg = json.error?.message || '伺服器回傳錯誤';
    const err = new Error(errMsg);
    err.code = json.error?.code;
    throw err;
  }
  return json.data;
}

/* ============================================================
 * LIFF 身分認證與環境偵測
 * ============================================================ */
async function initLiffAuth() {
  const isConfigured =
    APP_CONFIG.LIFF_ID &&
    APP_CONFIG.LIFF_ID !== 'YOUR_LIFF_ID' &&
    APP_CONFIG.GAS_API_URL &&
    APP_CONFIG.GAS_API_URL !== 'YOUR_GAS_URL';

  if (!isConfigured || typeof liff === 'undefined') {
    AppState.isMockMode = true;
    AppState.auth = {
      line_user_id: 'U_PREVIEW_001',
      display_name: '預覽成員 A',
      picture_url: ''
    };
    AppState.liffEnv = {
      inClient: false,
      contextType: 'external',
      groupId: ''
    };
    return;
  }

  await liff.init({ liffId: APP_CONFIG.LIFF_ID });

  if (!liff.isLoggedIn()) {
    liff.login();
    return;
  }

  const profile = await liff.getProfile();
  const ctx = liff.getContext();

  AppState.auth = {
    line_user_id: profile.userId,
    display_name: profile.displayName,
    picture_url: profile.pictureUrl || ''
  };

  AppState.liffEnv = {
    inClient: liff.isInClient(),
    contextType: ctx?.type || 'external',
    groupId: ctx?.type === 'group' ? (ctx.groupId || '') : ''
  };
}

/* ============================================================
 * Bootstrap 載入與本地快取策略（SWR：先呈現快取，背景同步）
 * ============================================================ */
function applyBootstrapData(data, fromCache = false) {
  AppState.currentUser = data.current_user;
  AppState.users = data.users || [];
  AppState.config = data.config || {};
  AppState.chores = data.chores || [];
  AppState.dateContext = data.date_context || {};

  if (!AppState.selectedCalendarDate && AppState.dateContext.today_ymd) {
    AppState.selectedCalendarDate = AppState.dateContext.today_ymd;
  }

  if (!fromCache) {
    AppState.lastSyncedAt = new Date().toLocaleTimeString('zh-TW', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    try {
      localStorage.setItem(APP_CONFIG.CACHE_KEY, JSON.stringify({
        savedAt: Date.now(),
        data
      }));
    } catch (_) { /* 忽略無痕模式儲存限制 */ }
  }

  document.getElementById('loading-skeleton').classList.add('hidden');
  renderAll();
}

async function syncBootstrap(showSuccessToast = false) {
  const refreshBtn = document.getElementById('btn-refresh');
  refreshBtn.classList.add('spinning');

  try {
    const data = await callGasApi('bootstrap', {});
    applyBootstrapData(data, false);

    // 手動刷新時，一併重拉當前頁籤的業務模組狀態
    if (showSuccessToast) {
      if (AppState.activeTab === 'checkin' && window.CheckinModule) {
        await window.CheckinModule.loadState(true);
      } else if (AppState.activeTab === 'pricing' && window.PricingModule) {
        await window.PricingModule.loadState(true);
      }
      Toast.show('已同步最新家事資料', 'success');
    }
  } catch (err) {
    console.error('[Bootstrap Error]', err);
    Toast.show(`同步失敗：${err.message}`, 'error', 4000);
    document.getElementById('loading-skeleton').classList.add('hidden');
    showActiveTabView();
  } finally {
    refreshBtn.classList.remove('spinning');
  }
}

/* ============================================================
 * 非群組環境判斷與首次家庭群組綁定
 * ============================================================ */
function renderEnvironmentBanner() {
  const banner = document.getElementById('env-banner');
  const iconEl = document.getElementById('env-banner-icon');
  const titleEl = document.getElementById('env-banner-title');
  const descEl = document.getElementById('env-banner-desc');
  const actionsEl = document.getElementById('env-banner-actions');

  banner.className = 'env-banner';
  actionsEl.innerHTML = '';

  const boundGroupId = String(AppState.config.family_group_id || '').trim();
  const { inClient, contextType, groupId } = AppState.liffEnv;

  if (AppState.isMockMode) {
    banner.classList.add('tone-sage');
    iconEl.className = 'fa-solid fa-flask';
    titleEl.textContent = '目前為本地預覽模式';
    descEl.textContent = '請於 app.js 填入 LIFF_ID 與 GAS_API_URL 以啟用真實同步與群組通知。';
    return;
  }

  if (!boundGroupId && inClient && contextType === 'group' && groupId) {
    banner.classList.add('tone-sage');
    iconEl.className = 'fa-solid fa-link';
    titleEl.textContent = '尚未綁定雙人家庭群組';
    descEl.textContent = '綁定目前群組後，打卡戰報卡片將一鍵直接發送至此聊天室。';

    const bindBtn = document.createElement('button');
    bindBtn.type = 'button';
    bindBtn.className = 'btn btn-primary';
    bindBtn.innerHTML = '<i class="fa-solid fa-check"></i> 綁定此群組';
    bindBtn.addEventListener('click', () => handleBindGroup(groupId, false, bindBtn));
    actionsEl.appendChild(bindBtn);
    return;
  }

  if (boundGroupId && inClient && contextType === 'group' && groupId === boundGroupId) {
    banner.classList.add('hidden');
    return;
  }

  if (boundGroupId && inClient && contextType === 'group' && groupId !== boundGroupId) {
    banner.classList.add('tone-warn');
    iconEl.className = 'fa-solid fa-triangle-exclamation';
    titleEl.textContent = '目前不在已綁定的家庭群組中';
    descEl.textContent = '為避免誤發戰報，已停用一鍵直發。請切回家庭群組公告開啟，或重新綁定此群組。';

    const rebindBtn = document.createElement('button');
    rebindBtn.type = 'button';
    rebindBtn.className = 'btn btn-outline-warn';
    rebindBtn.textContent = '改綁此群組';
    rebindBtn.addEventListener('click', () => handleBindGroup(groupId, true, rebindBtn));
    actionsEl.appendChild(rebindBtn);
    return;
  }

  banner.classList.add('tone-warn');
  iconEl.className = 'fa-solid fa-arrow-up-right-from-square';
  titleEl.textContent = '非家庭群組內開啟（已切換降級模式）';
  descEl.textContent = '打卡仍可正常記錄點數；若要一鍵自動發送群組戰報，請從雙人 LINE 群組置頂連結開啟。';
}

async function handleBindGroup(groupId, forceOverwrite, btnEl) {
  btnEl.disabled = true;
  btnEl.textContent = '綁定中...';
  try {
    const res = await callGasApi('bind_family_group', {
      group_id: groupId,
      force_overwrite: forceOverwrite
    });
    AppState.config.family_group_id = res.family_group_id;
    Toast.show('家庭群組綁定成功！', 'success');
    renderEnvironmentBanner();
    renderStatsView();
  } catch (err) {
    Toast.show(`綁定失敗：${err.message}`, 'error');
    btnEl.disabled = false;
    btnEl.textContent = forceOverwrite ? '改綁此群組' : '綁定此群組';
  }
}

/* ============================================================
 * 各視圖渲染與模組委派
 * ============================================================ */
function renderAll() {
  renderHeader();
  renderEnvironmentBanner();
  renderCheckinView();
  renderCalendarView();
  renderPricingView();
  renderStatsView();
  showActiveTabView();
}

function renderHeader() {
  const user = AppState.currentUser;
  const phaseBadge = document.getElementById('phase-badge');
  const isActive = AppState.config.current_phase === 'active';

  phaseBadge.textContent = isActive ? '運作中' : '建置定價中';
  phaseBadge.classList.toggle('is-active', isActive);

  if (user) {
    document.getElementById('user-name').textContent = user.display_name || '成員';
    document.getElementById('user-dot').style.background = user.theme_color || '#7C8A76';
  }
}

function renderCheckinView() {
  if (window.CheckinModule) {
    window.CheckinModule.renderFromBootstrap();
  }
}

function renderPricingView() {
  if (window.PricingModule) {
    window.PricingModule.renderFromBootstrap();
  }
}

function renderCalendarView() {
  const todayYmd = AppState.dateContext?.today_ymd || new Date().toISOString().slice(0, 10);
  const [year, month] = todayYmd.split('-').map(Number);

  document.getElementById('calendar-month-title').textContent = `${year} 年 ${month} 月`;

  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startOffset = (firstDay.getDay() + 6) % 7;

  const gridEl = document.getElementById('calendar-grid');
  const cells = [];

  for (let i = 0; i < startOffset; i++) {
    cells.push('<span class="cal-cell is-empty"></span>');
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const ymd = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const isToday = ymd === todayYmd;
    const isSelected = ymd === AppState.selectedCalendarDate;
    const classes = ['cal-cell'];
    if (isToday) classes.push('is-today');
    if (isSelected) classes.push('is-selected');

    cells.push(`
      <button type="button" class="${classes.join(' ')}" data-ymd="${ymd}">
        <span>${day}</span>
        <span class="cal-dots"></span>
      </button>
    `);
  }

  gridEl.innerHTML = cells.join('');
  gridEl.querySelectorAll('.cal-cell[data-ymd]').forEach(btn => {
    btn.addEventListener('click', () => {
      AppState.selectedCalendarDate = btn.dataset.ymd;
      renderCalendarView();
    });
  });

  document.getElementById('selected-date-title').textContent =
    `${AppState.selectedCalendarDate || todayYmd} 行程明細`;
}

function renderStatsView() {
  const monthKey = AppState.dateContext?.current_month_key || '--';
  document.getElementById('stats-month-title').textContent = `${monthKey} 月結點數`;

  const users = AppState.users;
  const overviewEl = document.getElementById('members-overview');

  const cardsHtml = [0, 1].map(idx => {
    const u = users[idx];
    const fallbackColor = idx === 0 ? '#7A90A4' : '#C49678';
    return `
      <div class="member-stat-box">
        <div class="member-stat-head">
          <span class="member-dot" style="background:${u?.theme_color || fallbackColor}"></span>
          <span>${escapeHtml(u ? u.display_name : '待第二位成員加入')}</span>
        </div>
        <div class="member-stat-val">
          0<span class="member-stat-unit">點數</span>
        </div>
      </div>
    `;
  }).join('');

  overviewEl.innerHTML = `
    <div class="member-cards-row">${cardsHtml}</div>
    <div class="ratio-bar">
      <div class="ratio-seg" style="width:50%;background:${users[0]?.theme_color || '#7A90A4'}"></div>
      <div class="ratio-seg" style="width:50%;background:${users[1]?.theme_color || '#C49678'}"></div>
    </div>
    <p class="card-desc">詳細月份點數彙總、明細表與排行榜將於後續統計階段接入。</p>
  `;

  const boundId = String(AppState.config.family_group_id || '').trim();
  const bindBadge = document.getElementById('group-bind-badge');
  bindBadge.textContent = boundId ? '已綁定' : '未綁定';
  bindBadge.className = boundId ? 'tag tag-sage' : 'tag tag-warn';

  const envLabels = {
    group: 'LINE 群組內',
    room: 'LINE 多人聊天室',
    utou: 'LINE 一對一聊天室',
    external: '外部瀏覽器'
  };
  document.getElementById('meta-env-type').textContent =
    AppState.isMockMode ? '本地預覽模式' : (envLabels[AppState.liffEnv.contextType] || '外部瀏覽器');
  document.getElementById('meta-member-count').textContent =
    `${users.length} / ${AppState.config.max_users || 2}`;
  document.getElementById('meta-group-id').textContent = boundId || '尚未綁定';
  document.getElementById('meta-last-sync').textContent = AppState.lastSyncedAt || '快取載入中';
}

/* ============================================================
 * 4 頁籤路由與互動事件綁定
 * ============================================================ */
function showActiveTabView() {
  document.querySelectorAll('.tab-view').forEach(view => {
    view.classList.toggle('hidden', view.dataset.tab !== AppState.activeTab);
  });
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === AppState.activeTab);
  });
}

function switchTab(tabName) {
  const validTabs = ['checkin', 'calendar', 'pricing', 'stats'];
  if (!validTabs.includes(tabName)) return;
  AppState.activeTab = tabName;
  showActiveTabView();

  if (tabName === 'checkin' && window.CheckinModule) {
    window.CheckinModule.loadState(true);
  } else if (tabName === 'pricing' && window.PricingModule) {
    window.PricingModule.loadState(true);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.target));
  });

  document.getElementById('btn-refresh').addEventListener('click', () => syncBootstrap(true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F5') {
      e.preventDefault();
      syncBootstrap(true);
    }
  });
}

/* ============================================================
 * 本地預覽 Mock 資料（僅未設定 LIFF_ID / GAS_API_URL 時觸發）
 * ============================================================ */
function mockGasResponse(action) {
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  if (action === 'bootstrap') {
    return Promise.resolve({
      current_user: { line_user_id: 'U_PREVIEW_001', display_name: '預覽成員 A', theme_color: '#7A90A4' },
      users: [
        { line_user_id: 'U_PREVIEW_001', display_name: '預覽成員 A', theme_color: '#7A90A4' },
        { line_user_id: 'U_PREVIEW_002', display_name: '預覽成員 B', theme_color: '#C49678' }
      ],
      config: {
        family_group_id: '',
        current_phase: 'setup',
        active_version_id: 'v1',
        anchor_chore_id: 'c_anchor_demo',
        anchor_points: '10',
        daily_reset_hour: '4',
        max_users: '2'
      },
      chores: [
        { chore_id: 'c_anchor_demo', title: '洗碗', time_slot: '晚餐', task_mode: 'assigned', reset_type: 'daily', max_per_cycle: 1, is_anchor: true, ai_multiplier: 1.0, final_points: 10, status: 'active' },
        { chore_id: 'c_demo_2', title: '倒垃圾與資源回收', time_slot: '晚上', task_mode: 'assigned', reset_type: 'daily', max_per_cycle: 1, is_anchor: false, ai_multiplier: 0.6, final_points: 6, status: 'active' },
        { chore_id: 'c_demo_3', title: '刷浴室地板與馬桶', time_slot: '每週彈性', task_mode: 'open_pool', reset_type: 'weekly', max_per_cycle: 1, is_anchor: false, ai_multiplier: 1.8, final_points: 18, status: 'active' }
      ],
      date_context: {
        today_ymd: today,
        yesterday_ymd: yesterday,
        current_month_key: today.slice(0, 7),
        daily_reset_hour: 4
      }
    });
  }

  if (action === 'get_batch_detail') {
    return Promise.resolve({
      batch_id: 'bat_demo_01',
      executor_id: 'U_PREVIEW_002',
      executor_name: '預覽成員 B',
      executor_color: '#C49678',
      target_cycle_key: today,
      is_makeup: false,
      confirm_status: 'pending',
      items: [
        { title: '倒垃圾與資源回收', time_slot: '晚上', base_points: 6, bounty_points: 0, total_points: 6 },
        { title: '洗碗', time_slot: '晚餐', base_points: 10, bounty_points: 0, total_points: 10 }
      ],
      total_base_points: 16,
      total_bounty_points: 0,
      tip_points: 0,
      tip_note: '[執行備註] 今天回收紙箱特別多',
      grand_total_points: 16,
      is_executor_self: false,
      can_confirm: true
    });
  }

  return Promise.reject(new Error('本地預覽模式不支援寫入，請於 app.js 填入正式 LIFF_ID 與 GAS_API_URL'));
}

/* ============================================================
 * 應用程式啟動入口
 * ============================================================ */
async function startApp() {
  bindEvents();

  const urlTab = new URLSearchParams(window.location.search).get('tab');
  if (urlTab) AppState.activeTab = urlTab;

  // 先嘗試讀取本地快取加速首次繪製
  try {
    const cachedRaw = localStorage.getItem(APP_CONFIG.CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw);
      if (parsed?.data) applyBootstrapData(parsed.data, true);
    }
  } catch (_) { /* 略過快取讀取失敗 */ }

  try {
    await initLiffAuth();
    if (!AppState.isMockMode && !liff.isLoggedIn()) return;
    await syncBootstrap(false);

    if (window.CheckinModule) {
      await window.CheckinModule.loadState(true);
      await window.CheckinModule.handleDeepLinkIfNeeded();
    }
  } catch (err) {
    console.error('[LIFF Init Error]', err);
    Toast.show(`LIFF 初始化失敗：${err.message}`, 'error', 4500);
    document.getElementById('loading-skeleton').classList.add('hidden');
    showActiveTabView();
  }
}

document.addEventListener('DOMContentLoaded', startApp);
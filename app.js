/**
 * ============================================================
 * app.js
 * 前端核心控制器（移除外部警告框、統計頁 ? 說明彈窗、串接 4 頁籤模組）
 * ============================================================
 */

const APP_CONFIG = {
  LIFF_ID: '2012842361-Lcl8XCf6',       // 填入 LINE Developers 產出的 LIFF ID
  GAS_API_URL: 'https://script.google.com/macros/s/AKfycbybJDE6sB1IVsMGKQHd6us3pH7k4ZW0VqT8e33zxyjothDjWf17sSKoa3lDzzzLMaqy/exec',   // 填入 GAS 部署的 Web App /exec 網址
  CACHE_KEY: 'chore_ledger_bootstrap_v1'
};

const AppState = {
  isMockMode: false,
  auth: null,
  liffEnv: {
    inClient: false,
    contextType: 'external',
    groupId: ''
  },
  currentUser: null,
  users: [],
  config: {},
  chores: [],
  dateContext: null,
  activeTab: 'checkin',
  lastSyncedAt: ''
};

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

  if (!res.ok) throw new Error(`HTTP 錯誤 (${res.status})`);
  const json = await res.json();
  if (!json.success) {
    const err = new Error(json.error?.message || '伺服器回傳錯誤');
    err.code = json.error?.code;
    throw err;
  }
  return json.data;
}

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
    AppState.liffEnv = { inClient: false, contextType: 'external', groupId: '' };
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
    groupId: ctx?.groupId || ctx?.roomId || ''
  };
}

function applyBootstrapData(data, fromCache = false) {
  AppState.currentUser = data.current_user;
  AppState.users = data.users || [];
  AppState.config = data.config || {};
  AppState.chores = data.chores || [];
  AppState.dateContext = data.date_context || {};

  if (!fromCache) {
    AppState.lastSyncedAt = new Date().toLocaleTimeString('zh-TW', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    try {
      localStorage.setItem(APP_CONFIG.CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data }));
    } catch (_) { /* 略過快取寫入錯誤 */ }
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

    if (showSuccessToast) {
      if (AppState.activeTab === 'checkin' && window.CheckinModule) {
        await window.CheckinModule.loadState(true);
      } else if (AppState.activeTab === 'calendar' && window.CalendarModule) {
        await window.CalendarModule.loadHistory(true);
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

function renderAll() {
  renderHeader();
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

  phaseBadge.textContent = isActive ? '運作中' : '建置設定中';
  phaseBadge.classList.toggle('is-active', isActive);

  if (user) {
    document.getElementById('user-name').textContent = user.display_name || '成員';
    document.getElementById('user-dot').style.background = user.theme_color || '#7C8A76';
  }
}

function renderCheckinView() {
  if (window.CheckinModule) window.CheckinModule.renderFromBootstrap();
}

function renderCalendarView() {
  if (window.CalendarModule) window.CalendarModule.renderFromBootstrap();
}

function renderPricingView() {
  if (window.PricingModule) window.PricingModule.renderFromBootstrap();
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

  const { inClient, contextType } = AppState.liffEnv;
  const canDirectSend = inClient && ['group', 'room', 'utou'].includes(contextType);

  const envLabels = {
    group: 'LINE 群組內',
    room: 'LINE 多人聊天室',
    utou: 'LINE 一對一聊天室',
    external: '外部瀏覽器'
  };
  document.getElementById('meta-env-type').textContent =
    AppState.isMockMode ? '本地預覽' : (envLabels[contextType] || '外部瀏覽器');

  const modeBadge = document.getElementById('send-mode-badge');
  modeBadge.textContent = AppState.isMockMode ? '預覽模式' : (canDirectSend ? '直發就緒' : '分享降級');
  modeBadge.className = canDirectSend ? 'tag tag-sage' : 'tag';

  document.getElementById('meta-last-sync').textContent = AppState.lastSyncedAt || '快取載入中';
}

function showActiveTabView() {
  document.querySelectorAll('.tab-view').forEach(view => {
    view.classList.toggle('hidden', view.dataset.tab !== AppState.activeTab);
  });
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === AppState.activeTab);
  });
}

function switchTab(tabName) {
  const validTabs = ['checkin', 'calendar', 'stats', 'pricing'];
  if (!validTabs.includes(tabName)) return;
  AppState.activeTab = tabName;
  showActiveTabView();

  if (tabName === 'checkin' && window.CheckinModule) {
    window.CheckinModule.loadState(true);
  } else if (tabName === 'calendar' && window.CalendarModule) {
    window.CalendarModule.loadHistory(true);
  } else if (tabName === 'pricing' && window.PricingModule) {
    window.PricingModule.loadState(true);
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openSendModeModal() {
  document.getElementById('send-mode-modal-backdrop')?.classList.remove('hidden');
}

function closeSendModeModal() {
  document.getElementById('send-mode-modal-backdrop')?.classList.add('hidden');
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.target));
  });

  document.getElementById('btn-refresh').addEventListener('click', () => syncBootstrap(true));
  document.getElementById('btn-send-mode-help')?.addEventListener('click', openSendModeModal);
  document.getElementById('btn-close-send-mode-modal')?.addEventListener('click', closeSendModeModal);
  document.getElementById('btn-ok-send-mode')?.addEventListener('click', closeSendModeModal);
  document.getElementById('send-mode-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'send-mode-modal-backdrop') closeSendModeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'F5') {
      e.preventDefault();
      syncBootstrap(true);
    } else if (e.key === 'Escape') {
      closeSendModeModal();
    }
  });
}

/* ============================================================
 * 本地預覽 Mock 資料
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
        current_phase: 'setup',
        active_version_id: 'v1',
        anchor_chore_id: 'c_anchor_demo',
        anchor_points: '10',
        daily_reset_hour: '4',
        allow_single_finalize: 'true'
      },
      chores: [
        { chore_id: 'c_anchor_demo', title: '洗碗', time_slot: '晚餐', description: '含洗鍋子與清廚餘濾網', task_mode: 'assigned', schedule_rule: '{"type":"fixed","assignee_id":"U_PREVIEW_001"}', reset_type: 'daily', max_per_cycle: 1, is_anchor: true, ai_multiplier: 1.0, final_points: 10, status: 'active' },
        { chore_id: 'c_demo_2', title: '倒垃圾與資源回收', time_slot: '晚上', description: '客廳與廚房垃圾分類打包', task_mode: 'assigned', schedule_rule: '{"type":"fixed","assignee_id":"U_PREVIEW_002"}', reset_type: 'daily', max_per_cycle: 1, is_anchor: false, ai_multiplier: 0.6, final_points: 6, status: 'active' },
        { chore_id: 'c_demo_3', title: '刷浴室地板與馬桶', time_slot: '三樓廁所', description: '刷地板＋刷馬桶＋洗手台', task_mode: 'open_pool', schedule_rule: '', reset_type: 'weekly', max_per_cycle: 1, is_anchor: false, ai_multiplier: 1.8, final_points: 18, status: 'active' }
      ],
      date_context: {
        today_ymd: today,
        yesterday_ymd: yesterday,
        current_month_key: today.slice(0, 7),
        daily_reset_hour: 4
      }
    });
  }

  return Promise.reject(new Error('本地預覽模式不支援寫入，請於 app.js 填入正式 LIFF_ID 與 GAS_API_URL'));
}

async function startApp() {
  bindEvents();

  const urlTab = new URLSearchParams(window.location.search).get('tab');
  if (urlTab) AppState.activeTab = urlTab;

  try {
    const cachedRaw = localStorage.getItem(APP_CONFIG.CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw);
      if (parsed?.data) applyBootstrapData(parsed.data, true);
    }
  } catch (_) { /* 略過快取讀取 */ }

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

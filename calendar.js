/**
 * ============================================================
 * calendar.js
 * 月曆排班頁：近 5 日打卡狀態矩陣（圖 1 風格）＋ 單項 12 週熱力圖（圖 2 風格）
 * ============================================================
 */

const CalendarModule = (() => {
  const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];

  const state = {
    historyData: null,     // get_checkin_history 回傳資料
    pageOffsetDays: 0,     // 5 日矩陣往回偏移天數（0 = 最近 5 天，5 = 再前 5 天）
    selectedChoreId: '',   // 下方熱力圖目前檢視的 chore_id
    isLoading: false
  };

  function parseYmd(ymd) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    return new Date(y, m - 1, d, 12, 0, 0);
  }

  function formatYmd(dt) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDays(ymd, delta) {
    const dt = parseYmd(ymd);
    dt.setDate(dt.getDate() + delta);
    return formatYmd(dt);
  }

  function getUserById(uid) {
    const users = state.historyData?.users || AppState.users || [];
    return users.find(u => String(u.line_user_id) === String(uid)) || null;
  }

  async function loadHistory(silent = false) {
    if (AppState.isMockMode) {
      state.historyData = buildMockHistory();
      ensureSelectedChore();
      render();
      return;
    }
    if (state.isLoading) return;
    state.isLoading = true;
    try {
      const data = await callGasApi('get_checkin_history', { days: 95 });
      state.historyData = data;
      ensureSelectedChore();
      render();
    } catch (err) {
      if (!silent) Toast.show(`讀取打卡紀錄失敗：${err.message}`, 'error');
    } finally {
      state.isLoading = false;
    }
  }

  function ensureSelectedChore() {
    const chores = state.historyData?.chores || [];
    if (chores.length === 0) {
      state.selectedChoreId = '';
      return;
    }
    const exists = chores.some(c => String(c.chore_id) === String(state.selectedChoreId));
    if (!exists) {
      state.selectedChoreId = String(chores[0].chore_id);
    }
  }

  function renderFromBootstrap() {
    if (state.historyData) {
      render();
    } else if (AppState.activeTab === 'calendar') {
      loadHistory(true);
    }
  }

  function render() {
    const data = state.historyData;
    if (!data) return;
    renderMatrix(data);
    renderHeatmap(data);
  }

  /* ============================================================
   * 圖 1 風格：全項目近 5 日打卡矩陣（左到右：最新 → 較早）
   * ============================================================ */
  function renderMatrix(data) {
    const todayYmd = data.today_ymd;
    const chores = data.chores || [];
    const records = data.daily_records || {};

    // 產生 5 天日期陣列（最左側為最新一天，比照參考圖 1）
    const days = [];
    for (let i = 0; i < 5; i++) {
      const ymd = addDays(todayYmd, -(state.pageOffsetDays + i));
      const dt = parseYmd(ymd);
      days.push({
        ymd,
        wk: WEEKDAYS_ZH[dt.getDay()],
        dayNum: dt.getDate(),
        isToday: ymd === todayYmd
      });
    }

    // 更新翻頁標籤與按鈕狀態
    const oldestLabel = days[4].ymd.slice(5).replace('-', '/');
    const newestLabel = days[0].ymd.slice(5).replace('-', '/');
    document.getElementById('cal-range-label').textContent =
      state.pageOffsetDays === 0 ? '近 5 日' : `${oldestLabel} - ${newestLabel}`;
    document.getElementById('btn-cal-next').disabled = state.pageOffsetDays <= 0;
    document.getElementById('btn-cal-prev').disabled = state.pageOffsetDays >= 85;

    // 渲染表頭（空白名稱欄 ＋ 5 日星期與日期）
    const headEl = document.getElementById('cal-matrix-head');
    headEl.innerHTML = `
      <span class="micro-note">點擊項目檢視下方日曆</span>
      ${days.map(d => `
        <div class="matrix-day-col ${d.isToday ? 'is-today' : ''}">
          <span class="matrix-day-wk">${d.wk}</span>
          <span class="matrix-day-num">${d.dayNum}</span>
        </div>
      `).join('')}
    `;

    const bodyEl = document.getElementById('cal-matrix-body');
    if (chores.length === 0) {
      bodyEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-calendar-check"></i>
          <p>尚無已啟用的家事項目。<br>請先至「設定」完成鎖定啟用。</p>
        </div>
      `;
      return;
    }

    const r = 7;
    const circumference = 2 * Math.PI * r;

    bodyEl.innerHTML = chores.map(c => {
      const cid = String(c.chore_id);
      const choreRecs = records[cid] || {};
      const isSelected = cid === String(state.selectedChoreId);

      // 計算近 30 日打卡次數比例繪製迷你進度圓環
      let doneLast30 = 0;
      for (let i = 0; i < 30; i++) {
        if (choreRecs[addDays(todayYmd, -i)]) doneLast30++;
      }
      const expected30 = c.reset_type === 'weekly' ? 4 : (c.reset_type === 'monthly' ? 1 : 30);
      const ratio = Math.min(1, doneLast30 / Math.max(1, expected30));
      const dashOffset = circumference * (1 - ratio);
      const ringColor = c.task_mode === 'assigned' ? '#7A90A4' : '#C49678';

      const marksHtml = days.map(d => {
        const rec = choreRecs[d.ymd];
        if (rec) {
          const exec = getUserById(rec.executor_id);
          const color = exec?.theme_color || '#7C8A76';
          return `
            <span class="matrix-mark-cell mark-done" style="color:${color};" title="${escapeHtml(exec?.display_name || '成員')} 完成">
              <i class="fa-solid fa-check"></i>
            </span>
          `;
        }
        return '<span class="matrix-mark-cell mark-miss"><i class="fa-solid fa-xmark"></i></span>';
      }).join('');

      return `
        <div class="matrix-row ${isSelected ? 'is-selected' : ''}" data-select-chore="${cid}">
          <div class="matrix-title-cell">
            <svg class="ring-svg" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="${r}" fill="none" stroke="#E6E3DC" stroke-width="2.5"></circle>
              <circle cx="10" cy="10" r="${r}" fill="none" stroke="${ringColor}" stroke-width="2.5"
                stroke-linecap="round"
                stroke-dasharray="${circumference.toFixed(1)}"
                stroke-dashoffset="${dashOffset.toFixed(1)}"></circle>
            </svg>
            <div class="matrix-name-wrap">
              <span class="matrix-name">${escapeHtml(c.title)}</span>
              ${c.time_slot ? `<span class="matrix-slot">${escapeHtml(c.time_slot)}</span>` : ''}
            </div>
          </div>
          ${marksHtml}
        </div>
      `;
    }).join('');

    bodyEl.querySelectorAll('[data-select-chore]').forEach(row => {
      row.addEventListener('click', () => {
        state.selectedChoreId = row.dataset.selectChore;
        render();
      });
    });
  }

  /* ============================================================
   * 圖 2 風格：單項近 12 週橫向日期格子熱力圖（右側標示星期日～六）
   * ============================================================ */
  function renderHeatmap(data) {
    const chores = data.chores || [];
    const selectEl = document.getElementById('cal-heatmap-chore-select');
    const legendEl = document.getElementById('cal-heatmap-legend');
    const gridEl = document.getElementById('cal-heatmap-grid');
    const summaryEl = document.getElementById('cal-heatmap-summary');

    if (chores.length === 0) {
      selectEl.innerHTML = '<option>尚無項目</option>';
      legendEl.innerHTML = '';
      gridEl.innerHTML = '<p class="card-desc">啟用家事並開始打卡後，將在此呈現 12 週日曆紀錄。</p>';
      summaryEl.textContent = '0 次';
      return;
    }

    selectEl.innerHTML = chores.map(c => {
      const label = c.time_slot ? `${c.title}（${c.time_slot}）` : c.title;
      return `<option value="${c.chore_id}" ${String(c.chore_id) === String(state.selectedChoreId) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');

    const users = data.users || [];
    legendEl.innerHTML = users.map(u => `
      <span class="heatmap-legend-item">
        <i class="heatmap-swatch" style="background:${u.theme_color};"></i>${escapeHtml(u.display_name)}
      </span>
    `).join('');

    const todayYmd = data.today_ymd;
    const todayDt = parseYmd(todayYmd);
    const totalWeeks = 12;

    // 計算最後一欄（本週）的週六日期，再往回推 totalWeeks 週的週日起點
    const endSaturday = new Date(todayDt.getTime());
    endSaturday.setDate(endSaturday.getDate() + (6 - endSaturday.getDay()));

    const startSunday = new Date(endSaturday.getTime());
    startSunday.setDate(startSunday.getDate() - (totalWeeks * 7 - 1));

    const choreRecs = (data.daily_records || {})[state.selectedChoreId] || {};
    const monthLabels = [];
    const cellHtmlList = [];
    let totalDoneCount = 0;

    for (let w = 0; w < totalWeeks; w++) {
      let monthText = '';
      for (let dow = 0; dow < 7; dow++) {
        const dt = new Date(startSunday.getTime());
        dt.setDate(startSunday.getDate() + w * 7 + dow);
        const ymd = formatYmd(dt);
        const dayNum = dt.getDate();

        // 在每個月 1 號（或第一欄起點）標示月份
        if ((w === 0 && dow === 0) || dayNum === 1) {
          monthText = `${dt.getMonth() + 1}月`;
        }

        const isFuture = ymd > todayYmd;
        const isToday = ymd === todayYmd;
        const rec = !isFuture ? choreRecs[ymd] : null;
        if (rec) totalDoneCount++;

        const exec = rec ? getUserById(rec.executor_id) : null;
        const bgStyle = rec ? `style="background:${exec?.theme_color || '#7C8A76'};"` : '';
        const classes = ['hm-cell'];
        if (isFuture) classes.push('is-future');
        if (rec) classes.push('is-done');
        if (isToday) classes.push('is-today');

        cellHtmlList.push(
          `<button type="button" class="${classes.join(' ')}" ${bgStyle} data-hm-ymd="${ymd}">${dayNum}</button>`
        );
      }
      monthLabels.push(`<span class="heatmap-month-cell">${monthText}</span>`);
    }

    summaryEl.textContent = `近 12 週共 ${totalDoneCount} 天`;

    gridEl.innerHTML = `
      <div class="heatmap-weeks">
        <div class="heatmap-month-row" style="grid-template-columns:repeat(${totalWeeks}, 24px);">
          ${monthLabels.join('')}
        </div>
        <div class="heatmap-grid-cells">
          ${cellHtmlList.join('')}
        </div>
      </div>
      <div class="heatmap-wk-col">
        ${WEEKDAYS_ZH.map(wk => `<span class="heatmap-wk-label">${wk}</span>`).join('')}
      </div>
    `;

    // 預設自動捲動至最右側（最新一週）
    const scrollBox = document.getElementById('cal-heatmap-scroll');
    if (scrollBox) scrollBox.scrollLeft = scrollBox.scrollWidth;

    gridEl.querySelectorAll('.hm-cell[data-hm-ymd]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ymd = btn.dataset.hmYmd;
        const rec = choreRecs[ymd];
        if (rec) {
          const exec = getUserById(rec.executor_id);
          Toast.show(`${ymd}：${exec?.display_name || '成員'} 完成（+${rec.total_points} 點數）`, 'success', 2400);
        } else {
          Toast.show(`${ymd}：無打卡紀錄`, 'info', 1800);
        }
      });
    });
  }

  /* ---------- 本地預覽 Mock ---------- */
  function buildMockHistory() {
    const today = new Date().toISOString().slice(0, 10);
    const records = { c_anchor_demo: {}, c_demo_2: {}, c_demo_3: {} };
    for (let i = 0; i < 65; i++) {
      const ymd = addDays(today, -i);
      if (i % 2 === 0 || i % 3 === 0) records.c_anchor_demo[ymd] = { executor_id: 'U_PREVIEW_001', count: 1, total_points: 10 };
      if (i % 3 !== 1) records.c_demo_2[ymd] = { executor_id: 'U_PREVIEW_002', count: 1, total_points: 6 };
      if (i % 7 === 0) records.c_demo_3[ymd] = { executor_id: i % 14 === 0 ? 'U_PREVIEW_001' : 'U_PREVIEW_002', count: 1, total_points: 18 };
    }
    return {
      today_ymd: today,
      users: AppState.users,
      chores: AppState.chores,
      daily_records: records
    };
  }

  function init() {
    document.getElementById('btn-cal-prev')?.addEventListener('click', () => {
      state.pageOffsetDays = Math.min(85, state.pageOffsetDays + 5);
      render();
    });
    document.getElementById('btn-cal-next')?.addEventListener('click', () => {
      state.pageOffsetDays = Math.max(0, state.pageOffsetDays - 5);
      render();
    });
    document.getElementById('cal-heatmap-chore-select')?.addEventListener('change', (e) => {
      state.selectedChoreId = e.target.value;
      render();
    });
  }

  document.addEventListener('DOMContentLoaded', init);

  return { loadHistory, renderFromBootstrap };
})();

window.CalendarModule = CalendarModule;

/**
 * ============================================================
 * checkin.js
 * 睡前批次打卡、昨日補簽、Flex 戰報卡片與「辛苦了／加碼」模組（MVP 完整版）
 * ============================================================
 */

const CheckinModule = (() => {
  const state = {
    serverState: null,        // get_checkin_state 回傳值
    activeDay: 'today',       // 'today' | 'yesterday'
    selectedIds: new Set(),   // 目前勾選的 chore_id 集合
    isLoading: false,
    deepLinkHandled: false,
    activeBatchDetail: null,
    selectedTipPoints: 0
  };

  async function loadState(silent = false) {
    if (AppState.isMockMode) {
      state.serverState = buildMockCheckinState();
      render();
      return;
    }
    if (state.isLoading) return;
    state.isLoading = true;
    try {
      const data = await callGasApi('get_checkin_state', {});
      state.serverState = data;
      const availSet = new Set(getCurrentDayItems().filter(i => i.is_available).map(i => i.chore_id));
      state.selectedIds.forEach(id => {
        if (!availSet.has(id)) state.selectedIds.delete(id);
      });
      render();
    } catch (err) {
      if (!silent) Toast.show(`讀取打卡清單失敗：${err.message}`, 'error');
    } finally {
      state.isLoading = false;
    }
  }

  function renderFromBootstrap() {
    const ctx = AppState.dateContext || {};
    const fmt = (ymd) => (ymd ? ymd.slice(5).replace('-', '/') : '--/--');
    document.getElementById('label-today-md').textContent = fmt(ctx.today_ymd);
    document.getElementById('label-yesterday-md').textContent = fmt(ctx.yesterday_ymd);
    document.getElementById('reset-hour-hint').textContent =
      `每日 ${String(ctx.daily_reset_hour ?? 4).padStart(2, '0')}:00 重置`;

    if (state.serverState) {
      render();
    }
  }

  function getCurrentDayItems() {
    if (!state.serverState) return [];
    return state.activeDay === 'yesterday'
      ? (state.serverState.yesterday_items || [])
      : (state.serverState.today_items || []);
  }

  function getUserName(userId) {
    const u = (AppState.users || []).find(x => String(x.line_user_id) === String(userId));
    return u ? u.display_name : '成員';
  }

  function render() {
    const s = state.serverState;
    if (!s) return;

    const fmt = (ymd) => (ymd ? ymd.slice(5).replace('-', '/') : '--/--');
    document.getElementById('label-today-md').textContent = fmt(s.today_ymd);
    document.getElementById('label-yesterday-md').textContent = fmt(s.yesterday_ymd);
    document.getElementById('reset-hour-hint').textContent =
      `每日 ${String(s.daily_reset_hour ?? 4).padStart(2, '0')}:00 重置`;

    renderPendingPartnerBatches(s.pending_partner_batches || []);
    renderYesterdayAlert(s);
    renderCheckinLists();
    renderBatchSubmitBar();
  }

  function renderPendingPartnerBatches(batches) {
    const wrap = document.getElementById('partner-pending-wrap');
    if (!batches.length) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }

    wrap.classList.remove('hidden');
    wrap.innerHTML = batches.map(b => `
      <div class="pending-batch-card">
        <div class="pending-batch-info">
          <span class="pending-batch-title">
            <i class="fa-solid fa-circle" style="font-size:8px;color:${b.executor_color};margin-right:4px;"></i>
            ${escapeHtml(b.executor_name)} 完成了 ${b.item_count} 項家事（+${b.total_points} 點數）
          </span>
          <span class="pending-batch-sub">
            ${b.is_makeup ? '🕒 補簽 · ' : ''}${escapeHtml(b.preview_titles.join('、'))}
          </span>
        </div>
        <button class="btn btn-sm btn-primary" type="button" data-open-batch="${b.batch_id}">
          辛苦了
        </button>
      </div>
    `).join('');

    wrap.querySelectorAll('[data-open-batch]').forEach(btn => {
      btn.addEventListener('click', () => openAppreciateModal(btn.dataset.openBatch, false));
    });
  }

  function renderYesterdayAlert(s) {
    const card = document.getElementById('yesterday-alert-card');
    const shouldShow =
      state.activeDay === 'today' &&
      (s.yesterday_pending_assigned_count || 0) > 0;

    card.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;

    document.getElementById('yesterday-alert-count').textContent =
      `${s.yesterday_pending_assigned_count} 項`;
    const preview = (s.yesterday_pending_assigned_titles || []).slice(0, 3).join('、');
    document.getElementById('yesterday-alert-desc').textContent =
      `昨天尚有「${preview}」未打卡。凌晨 ${String(s.daily_reset_hour ?? 4).padStart(2, '0')}:00 前補簽不扣分。`;
  }

  function renderCheckinLists() {
    const items = getCurrentDayItems();
    const myId = String(AppState.currentUser?.line_user_id || '');

    // 1. 排班必做：僅顯示「負責人為自己」且本週期可執行的項目
    const myAssignedAvailable = items.filter(i => {
      if (i.task_mode !== 'assigned' || !i.is_available) return false;
      if (i.is_assigned_to_me !== undefined) return Boolean(i.is_assigned_to_me);
      return !i.assignee_id || String(i.assignee_id) === myId;
    });

    // 2. 彈性公共：顯示全部可執行項目（懸賞與我認領的優先排前面）
    const openAvailable = items
      .filter(i => i.task_mode === 'open_pool' && i.is_available)
      .sort((a, b) => {
        const score = (x) => (x.bounty_points > 0 ? 20 : 0) + (x.claim_info?.claimed_by === myId ? 10 : 0);
        return score(b) - score(a);
      });

    // 3. 本週期已完成清單
    const completed = items.filter(i => !i.is_available);

    const dayPrefix = state.activeDay === 'yesterday' ? '昨日' : '我的';
    document.getElementById('checkin-assigned-title').innerHTML =
      `<i class="fa-solid fa-calendar-check" style="color:var(--member-a);"></i> ${dayPrefix}排班必做`;
    document.getElementById('checkin-open-title').innerHTML =
      `<i class="fa-solid fa-hand-sparkles" style="color:var(--member-b);"></i> ${state.activeDay === 'yesterday' ? '昨日彈性公共項目' : '彈性公共項目'}`;

    document.getElementById('checkin-assigned-count').textContent = `${myAssignedAvailable.length} 項`;
    document.getElementById('checkin-open-count').textContent = `${openAvailable.length} 項`;

    const buildRowHtml = (item) => {
      const selected = state.selectedIds.has(item.chore_id);
      const claimTag = item.claim_info
        ? `<span class="tag tag-sage">${escapeHtml(getUserName(item.claim_info.claimed_by))} 已認領</span>`
        : '';
      const bountyTag = item.bounty_points > 0
        ? `<span class="tag tag-bounty">逾期 ${item.overdue_days} 天 · 懸賞 +${item.bounty_pct}%</span>`
        : '';
      const cycleProgress = item.max_per_cycle > 1
        ? `<span class="tag">已打 ${item.used_count}/${item.max_per_cycle}</span>`
        : '';
      const descText = String(item.description || '').trim();
      const descHtml = descText ? `<p class="check-desc">${escapeHtml(descText)}</p>` : '';

      return `
        <div class="check-row ${selected ? 'is-selected' : ''}" data-toggle-cid="${item.chore_id}">
          <span class="check-box"><i class="fa-solid fa-check"></i></span>
          <div class="check-body">
            <span class="chore-name">
              ${escapeHtml(item.title)}
              ${item.time_slot ? `<span class="tag" style="margin-left:4px;">${escapeHtml(item.time_slot)}</span>` : ''}
            </span>
            ${descHtml}
            ${(cycleProgress || claimTag || bountyTag) ? `<div class="check-badges">${cycleProgress}${claimTag}${bountyTag}</div>` : ''}
          </div>
          <div class="check-pts-col">
            <span class="chore-pts">+${item.total_points} 點數</span>
            ${item.bounty_points > 0 ? `<span class="check-pts-bounty">含懸賞 +${item.bounty_points}</span>` : ''}
          </div>
        </div>
      `;
    };

    const assignedEl = document.getElementById('checkin-assigned-list');
    if (items.length === 0) {
      assignedEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-clipboard"></i>
          <p>尚無已啟用的家事項目，請先至「設定」完成鎖定與啟用。</p>
        </div>
      `;
    } else if (myAssignedAvailable.length === 0) {
      assignedEl.innerHTML = `
        <div class="empty-state" style="padding:16px 8px;">
          <p>${state.activeDay === 'yesterday' ? '昨天由你負責的必做項目皆已完成！' : '今天由你負責的必做項目皆已完成或無排班！'}</p>
        </div>
      `;
    } else {
      assignedEl.innerHTML = myAssignedAvailable.map(buildRowHtml).join('');
    }

    const openEl = document.getElementById('checkin-open-list');
    if (openAvailable.length === 0) {
      openEl.innerHTML = `
        <div class="empty-state" style="padding:16px 8px;">
          <p>目前沒有待執行的彈性公共項目。</p>
        </div>
      `;
    } else {
      openEl.innerHTML = openAvailable.map(buildRowHtml).join('');
    }

    [assignedEl, openEl].forEach(container => {
      container.querySelectorAll('[data-toggle-cid]').forEach(row => {
        row.addEventListener('click', () => toggleSelect(row.dataset.toggleCid));
      });
    });

    // 本週期已完成清單
    const completedSec = document.getElementById('completed-section');
    const completedList = document.getElementById('completed-list');
    completedSec.classList.toggle('hidden', completed.length === 0);
    document.getElementById('completed-count-tag').textContent = `${completed.length} 項`;

    if (completed.length > 0) {
      completedList.innerHTML = completed.map(item => {
        const lastLog = item.completed_logs[item.completed_logs.length - 1];
        const execName = lastLog ? getUserName(lastLog.executor_id) : '';
        const statusMap = {
          pending: '待確認',
          appreciated: '已收下辛苦了',
          auto_settled: '已自動確認'
        };
        const statusText = lastLog ? (statusMap[lastLog.confirm_status] || '已完成') : '已完成';
        const ptsSum = lastLog
          ? (lastLog.points_snapshot + lastLog.bounty_points + lastLog.tip_points)
          : item.base_points;

        return `
          <div class="done-row">
            <div class="chore-main">
              <span class="chore-name">
                ${escapeHtml(item.title)}
                ${item.time_slot ? `<span class="tag" style="margin-left:4px;">${escapeHtml(item.time_slot)}</span>` : ''}
              </span>
              <span class="chore-meta">
                <span>${escapeHtml(execName)} 完成</span>
                <span>·</span>
                <span>${statusText}</span>
                ${lastLog?.is_makeup ? '<span>· 🕒 補簽</span>' : ''}
              </span>
            </div>
            <span class="tag tag-sage">+${ptsSum} 點數</span>
          </div>
        `;
      }).join('');
    }
  }

  function toggleSelect(choreId) {
    if (state.selectedIds.has(choreId)) {
      state.selectedIds.delete(choreId);
    } else {
      state.selectedIds.add(choreId);
    }
    renderCheckinLists();
    renderBatchSubmitBar();
  }

  function renderBatchSubmitBar() {
    const bar = document.getElementById('batch-submit-bar');
    const noteWrap = document.getElementById('checkin-note-wrap');
    const shell = document.querySelector('.app-shell');

    const count = state.selectedIds.size;
    const isVisible = count > 0 && AppState.activeTab === 'checkin';

    bar.classList.toggle('hidden', !isVisible);
    noteWrap.classList.toggle('hidden', count === 0);
    shell.classList.toggle('has-batch-bar', isVisible);

    if (count === 0) return;

    const items = getCurrentDayItems().filter(i => state.selectedIds.has(i.chore_id));
    const totalPts = items.reduce((sum, i) => sum + i.total_points, 0);

    document.getElementById('batch-selected-summary').textContent =
      `${state.activeDay === 'yesterday' ? '昨日補簽 · ' : ''}已選 ${count} 項`;
    document.getElementById('batch-points-summary').textContent = `+${totalPts} 點數`;

    const submitBtn = document.getElementById('btn-submit-batch');
    submitBtn.innerHTML = state.activeDay === 'yesterday'
      ? '<i class="fa-regular fa-clock"></i> 送出昨日補簽'
      : '<i class="fa-regular fa-paper-plane"></i> 提交戰報';
  }

  async function submitBatchCheckin() {
    if (state.selectedIds.size === 0) return;

    const btn = document.getElementById('btn-submit-batch');
    btn.disabled = true;
    const origHtml = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> 寫入中...';

    const noteInput = document.getElementById('checkin-batch-note');
    const note = noteInput ? noteInput.value.trim() : '';

    try {
      const res = await callGasApi('batch_checkin', {
        target_day: state.activeDay,
        chore_ids: Array.from(state.selectedIds),
        note
      });

      state.selectedIds.clear();
      if (noteInput) noteInput.value = '';
      if (res.checkin_state) state.serverState = res.checkin_state;
      render();

      const summary = res.batch_summary;
      Toast.show(`已成功記錄 ${summary.items.length} 項（+${summary.total_points} 點數）`, 'success');
      await sendFlexReportWithFallback(summary);
    } catch (err) {
      Toast.show(err.message, 'error', 4200);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  /* ============================================================
   * 韓系灰白文青風 Flex Message 戰報卡片與降級發送
   * ============================================================ */
  function buildFlexReportMessage(summary) {
    const liffBase = `https://liff.line.me/${APP_CONFIG.LIFF_ID}`;
    const appreciateUrl = `${liffBase}?action=appreciate&batch_id=${encodeURIComponent(summary.batch_id)}`;
    const tipUrl = `${liffBase}?action=tip&batch_id=${encodeURIComponent(summary.batch_id)}`;

    const dateLabel = summary.is_makeup
      ? `補簽 ${summary.target_ymd}`
      : summary.target_ymd;

    const itemRows = summary.items.map(item => {
      const titleText = item.time_slot ? `${item.title}（${item.time_slot}）` : item.title;
      const ptsText = item.bounty_points > 0
        ? `+${item.total_points}（含懸賞）`
        : `+${item.total_points} 點數`;
      return {
        type: 'box',
        layout: 'baseline',
        spacing: 'sm',
        contents: [
          {
            type: 'text',
            text: `· ${titleText}`,
            size: 'sm',
            color: '#2E2D2A',
            flex: 5,
            wrap: true
          },
          {
            type: 'text',
            text: ptsText,
            size: 'sm',
            color: '#7C8A76',
            weight: 'bold',
            align: 'end',
            flex: 3
          }
        ]
      };
    });

    const bodyContents = [
      {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: itemRows
      }
    ];

    if (summary.note) {
      bodyContents.push({
        type: 'box',
        layout: 'vertical',
        margin: 'md',
        paddingAll: '10px',
        backgroundColor: '#F7F6F2',
        cornerRadius: '8px',
        contents: [
          {
            type: 'text',
            text: `備註：${summary.note}`,
            size: 'xs',
            color: '#848078',
            wrap: true
          }
        ]
      });
    }

    bodyContents.push(
      { type: 'separator', margin: 'lg', color: '#E6E3DC' },
      {
        type: 'box',
        layout: 'baseline',
        margin: 'md',
        contents: [
          {
            type: 'text',
            text: `本次合計（${summary.items.length} 項）`,
            size: 'xs',
            color: '#848078',
            flex: 3
          },
          {
            type: 'text',
            text: `+${summary.total_points} 點數`,
            size: 'lg',
            weight: 'bold',
            color: '#7C8A76',
            align: 'end',
            flex: 3
          }
        ]
      }
    );

    return {
      type: 'flex',
      altText: `${summary.executor_name} 完成了 ${summary.items.length} 項家事（+${summary.total_points} 點數）`,
      contents: {
        type: 'bubble',
        size: 'kilo',
        header: {
          type: 'box',
          layout: 'vertical',
          backgroundColor: '#F7F6F2',
          paddingAll: '16px',
          contents: [
            {
              type: 'box',
              layout: 'horizontal',
              alignItems: 'center',
              contents: [
                {
                  type: 'text',
                  text: 'HOME LEDGER',
                  size: 'xxs',
                  weight: 'bold',
                  color: '#848078',
                  flex: 1
                },
                {
                  type: 'text',
                  text: dateLabel,
                  size: 'xs',
                  weight: 'bold',
                  color: summary.is_makeup ? '#C27066' : '#7C8A76',
                  align: 'end'
                }
              ]
            },
            {
              type: 'text',
              text: `${summary.executor_name} 完成了家事`,
              weight: 'bold',
              size: 'md',
              color: '#2E2D2A',
              margin: 'sm'
            }
          ]
        },
        body: {
          type: 'box',
          layout: 'vertical',
          backgroundColor: '#FFFFFF',
          paddingAll: '16px',
          contents: bodyContents
        },
        footer: {
          type: 'box',
          layout: 'vertical',
          spacing: 'sm',
          backgroundColor: '#FFFFFF',
          paddingAll: '14px',
          contents: [
            {
              type: 'button',
              style: 'primary',
              color: '#7C8A76',
              height: 'sm',
              action: {
                type: 'uri',
                label: '辛苦了！確認收下',
                uri: appreciateUrl
              }
            },
            {
              type: 'button',
              style: 'secondary',
              color: '#EFECE6',
              height: 'sm',
              action: {
                type: 'uri',
                label: '＋ 加碼辛苦點數',
                uri: tipUrl
              }
            }
          ]
        },
        styles: {
          header: { separator: true, separatorColor: '#E6E3DC' },
          footer: { separator: true, separatorColor: '#E6E3DC' }
        }
      }
    };
  }

  async function sendFlexReportWithFallback(summary) {
    if (AppState.isMockMode || typeof liff === 'undefined') {
      Toast.show('預覽模式：點數已入帳（未實際呼叫 LINE 發送）', 'info');
      return;
    }

    const flexMsg = buildFlexReportMessage(summary);
    const { inClient, contextType } = AppState.liffEnv;
    const canDirectSend = inClient && ['group', 'room', 'utou'].includes(contextType);

    try {
      if (canDirectSend) {
        await liff.sendMessages([flexMsg]);
        Toast.show('戰報卡片已發送至當前聊天室', 'success');
      } else if (liff.isApiAvailable('shareTargetPicker')) {
        const res = await liff.shareTargetPicker([flexMsg]);
        if (res) {
          Toast.show('已分享戰報卡片', 'success');
        } else {
          Toast.show('已取消分享卡片，點數仍已安全保存', 'info');
        }
      } else {
        Toast.show('點數已保存！從 LINE 群組內開啟可自動發送戰報卡片', 'warn', 3800);
      }
    } catch (err) {
      console.warn('[Flex Send Warning]', err);
      Toast.show('點數已保存，但戰報卡片發送失敗（請確認已授權 chat_message.write）', 'warn', 4200);
    }
  }

  /* ============================================================
   * 「辛苦了／加碼點數／標記異議」確認彈窗與 URL 深連結處理
   * ============================================================ */
  async function handleDeepLinkIfNeeded() {
    if (state.deepLinkHandled) return;
    const params = new URLSearchParams(window.location.search);
    const action = params.get('action');
    const batchId = params.get('batch_id');

    if ((action === 'appreciate' || action === 'tip') && batchId) {
      state.deepLinkHandled = true;
      await openAppreciateModal(batchId, action === 'tip');

      const cleanUrl = `${window.location.origin}${window.location.pathname}`;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }

  async function openAppreciateModal(batchId, focusTip = false) {
    const backdrop = document.getElementById('appreciate-modal-backdrop');
    const bodyEl = document.getElementById('appreciate-modal-body');

    backdrop.classList.remove('hidden');
    bodyEl.innerHTML = '<p class="card-desc" style="text-align:center;padding:20px 0;">讀取戰報明細中...</p>';

    try {
      const detail = await callGasApi('get_batch_detail', { batch_id: batchId });
      state.activeBatchDetail = detail;
      state.selectedTipPoints = detail.tip_points || (focusTip ? 5 : 0);
      renderAppreciateModalBody(detail, focusTip);
    } catch (err) {
      bodyEl.innerHTML = `<p class="card-desc" style="color:var(--status-warn);">${escapeHtml(err.message)}</p>`;
    }
  }

  function closeAppreciateModal() {
    document.getElementById('appreciate-modal-backdrop').classList.add('hidden');
    state.activeBatchDetail = null;
  }

  function renderAppreciateModalBody(detail, focusTip) {
    const bodyEl = document.getElementById('appreciate-modal-body');
    const statusLabels = {
      pending: '<span class="tag">待確認</span>',
      appreciated: '<span class="tag tag-sage">已收下辛苦了</span>',
      disputed: '<span class="tag tag-warn">已標記異議討論</span>',
      auto_settled: '<span class="tag">已自動確認</span>'
    };

    const itemsHtml = detail.items.map(it => `
      <div class="appreciate-item-line">
        <span>${escapeHtml(it.title)}${it.time_slot ? `（${escapeHtml(it.time_slot)}）` : ''}</span>
        <strong>+${it.total_points} 點數${it.bounty_points > 0 ? ' <small style="color:#9A6B46;">(含懸賞)</small>' : ''}</strong>
      </div>
    `).join('');

    let interactHtml = '';
    if (detail.is_executor_self) {
      interactHtml = `
        <p class="card-desc" style="text-align:center;padding:8px;background:var(--bg-page);border-radius:8px;">
          這是你送出的戰報，等待對方點擊「辛苦了」確認喔！
        </p>
      `;
    } else if (detail.can_confirm) {
      const tipPresets = [0, 2, 5, 10];
      interactHtml = `
        <div class="tip-section">
          <span style="font-size:13px;font-weight:600;">
            <i class="fa-solid fa-sparkles" style="color:var(--accent-sage);margin-right:4px;"></i>
            今天特別辛苦嗎？幫對方加碼點數（選填）
          </span>
          <div class="tip-pills">
            ${tipPresets.map(val => `
              <button type="button" class="tip-pill ${state.selectedTipPoints === val ? 'active' : ''}" data-tip-preset="${val}">
                ${val === 0 ? '不加碼' : `+${val} 點數`}
              </button>
            `).join('')}
          </div>
          <div class="tip-custom-row">
            <input id="tip-custom-input" type="number" min="0" max="50" value="${state.selectedTipPoints}" placeholder="自訂點數" />
            <input id="tip-note-input" type="text" maxlength="80" placeholder="留句小鼓勵或加碼原因（選填）" />
          </div>
        </div>

        <div class="appreciate-actions">
          <button id="btn-dispute-batch" class="btn btn-sm btn-outline-warn" type="button">
            <i class="fa-regular fa-circle-question"></i> 標記異議
          </button>
          <button id="btn-confirm-appreciate" class="btn btn-primary" type="button">
            ${getConfirmBtnText(state.selectedTipPoints)}
          </button>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <div class="appreciate-summary-head">
        <div>
          <strong style="font-size:14px;">
            <i class="fa-solid fa-circle" style="font-size:8px;color:${detail.executor_color};margin-right:5px;"></i>
            ${escapeHtml(detail.executor_name)}
          </strong>
          <div class="micro-note">
            ${detail.is_makeup ? '🕒 昨日補簽 · ' : ''}週期 ${escapeHtml(detail.target_cycle_key)}
          </div>
        </div>
        ${statusLabels[detail.confirm_status] || ''}
      </div>

      <div class="appreciate-items-box">
        ${itemsHtml}
        ${detail.tip_note ? `<p class="micro-note" style="margin-top:4px;">${escapeHtml(detail.tip_note)}</p>` : ''}
        <div class="appreciate-total-line">
          <span>戰報總計${detail.tip_points > 0 ? `（含已加碼 +${detail.tip_points}）` : ''}</span>
          <span>+${detail.grand_total_points} 點數</span>
        </div>
      </div>

      ${interactHtml}
    `;

    if (detail.can_confirm && !detail.is_executor_self) {
      const customInput = document.getElementById('tip-custom-input');
      const confirmBtn = document.getElementById('btn-confirm-appreciate');

      const syncTipUI = (val) => {
        const safeVal = Math.max(0, Math.min(50, Math.round(Number(val) || 0)));
        state.selectedTipPoints = safeVal;
        customInput.value = safeVal;
        bodyEl.querySelectorAll('.tip-pill').forEach(p => {
          p.classList.toggle('active', Number(p.dataset.tipPreset) === safeVal);
        });
        confirmBtn.innerHTML = getConfirmBtnText(safeVal);
      };

      bodyEl.querySelectorAll('.tip-pill').forEach(btn => {
        btn.addEventListener('click', () => syncTipUI(Number(btn.dataset.tipPreset)));
      });
      customInput.addEventListener('input', () => syncTipUI(customInput.value));

      confirmBtn.addEventListener('click', () => submitBatchDecision('appreciated'));
      document.getElementById('btn-dispute-batch').addEventListener('click', () => submitBatchDecision('disputed'));

      if (focusTip) {
        document.getElementById('tip-note-input')?.focus();
      }
    }
  }

  function getConfirmBtnText(tipPts) {
    return tipPts > 0
      ? `<i class="fa-solid fa-thumbs-up"></i> 辛苦了並加碼 +${tipPts} 點數`
      : '<i class="fa-solid fa-check"></i> 辛苦了！確認收下';
  }

  async function submitBatchDecision(decision) {
    const detail = state.activeBatchDetail;
    if (!detail) return;

    const confirmBtn = document.getElementById('btn-confirm-appreciate');
    const disputeBtn = document.getElementById('btn-dispute-batch');
    if (confirmBtn) confirmBtn.disabled = true;
    if (disputeBtn) disputeBtn.disabled = true;

    const tipNote = document.getElementById('tip-note-input')?.value.trim() || '';

    try {
      const res = await callGasApi('appreciate_batch', {
        batch_id: detail.batch_id,
        decision,
        tip_points: decision === 'appreciated' ? state.selectedTipPoints : 0,
        tip_note: tipNote
      });

      if (res.checkin_state) {
        state.serverState = res.checkin_state;
        render();
      }

      if (decision === 'disputed') {
        Toast.show('已標記為異議待討論，該筆點數已暫緩計入', 'warn', 3500);
      } else if (res.already_confirmed) {
        Toast.show('這份戰報先前已經確認過囉！', 'info');
      } else if (state.selectedTipPoints > 0) {
        Toast.show(`已收下戰報並加碼 +${state.selectedTipPoints} 點數！`, 'success');
      } else {
        Toast.show('已送上「辛苦了！」完成確認', 'success');
      }

      closeAppreciateModal();
    } catch (err) {
      Toast.show(err.message, 'error');
      if (confirmBtn) confirmBtn.disabled = false;
      if (disputeBtn) disputeBtn.disabled = false;
    }
  }

  function buildMockCheckinState() {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    return {
      today_ymd: today,
      yesterday_ymd: yesterday,
      daily_reset_hour: 4,
      yesterday_pending_assigned_count: 1,
      yesterday_pending_assigned_titles: ['洗碗（晚餐）'],
      pending_partner_batches: [
        {
          batch_id: 'bat_demo_01',
          executor_id: 'U_PREVIEW_002',
          executor_name: '預覽成員 B',
          executor_color: '#C49678',
          target_cycle_key: today,
          is_makeup: false,
          item_count: 2,
          total_points: 16,
          preview_titles: ['倒垃圾與資源回收（晚上）', '洗碗（晚餐）']
        }
      ],
      today_items: [
        { chore_id: 'c_anchor_demo', title: '洗碗', time_slot: '晚餐', task_mode: 'assigned', reset_type: 'daily', max_per_cycle: 1, base_points: 10, bounty_points: 0, bounty_pct: 0, overdue_days: 0, total_points: 10, used_count: 0, is_available: true, completed_logs: [], is_assigned_to_me: true, description: '' },
        { chore_id: 'c_demo_3', title: '刷浴室地板與馬桶', time_slot: '每週彈性', task_mode: 'open_pool', reset_type: 'weekly', max_per_cycle: 1, base_points: 18, bounty_points: 4, bounty_pct: 20, overdue_days: 2, total_points: 22, used_count: 0, is_available: true, completed_logs: [], is_assigned_to_me: true, description: '' },
        { chore_id: 'c_demo_2', title: '倒垃圾與資源回收', time_slot: '晚上', task_mode: 'assigned', reset_type: 'daily', max_per_cycle: 1, base_points: 6, bounty_points: 0, bounty_pct: 0, overdue_days: 0, total_points: 6, used_count: 1, is_available: false, completed_logs: [{ executor_id: 'U_PREVIEW_002', points_snapshot: 6, bounty_points: 0, tip_points: 0, is_makeup: false, confirm_status: 'pending' }], is_assigned_to_me: true, description: '' }
      ],
      yesterday_items: [
        { chore_id: 'c_anchor_demo', title: '洗碗', time_slot: '晚餐', task_mode: 'assigned', reset_type: 'daily', max_per_cycle: 1, base_points: 10, bounty_points: 0, bounty_pct: 0, overdue_days: 0, total_points: 10, used_count: 0, is_available: true, completed_logs: [] }
      ]
    };
  }

  function setActiveDay(day) {
    state.activeDay = day === 'yesterday' ? 'yesterday' : 'today';
    state.selectedIds.clear();
    document.querySelectorAll('#view-checkin .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.day === state.activeDay);
    });
    render();
  }

  function init() {
    document.querySelectorAll('#view-checkin .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => setActiveDay(btn.dataset.day));
    });

    document.getElementById('btn-jump-yesterday')?.addEventListener('click', () => {
      setActiveDay('yesterday');
      Toast.show('已切換至昨日補簽清單', 'info', 1800);
    });

    document.getElementById('btn-submit-batch')?.addEventListener('click', submitBatchCheckin);

    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.addEventListener('click', () => setTimeout(renderBatchSubmitBar, 0));
    });

    document.getElementById('btn-close-appreciate-modal')?.addEventListener('click', closeAppreciateModal);
    document.getElementById('appreciate-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'appreciate-modal-backdrop') closeAppreciateModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAppreciateModal();
    });
  }

  document.addEventListener('DOMContentLoaded', init);

  return { loadState, renderFromBootstrap, handleDeepLinkIfNeeded };
})();

window.CheckinModule = CheckinModule;

/**
 * ============================================================
 * pricing.js
 * 設定頁：家事項目設定（含必做負責人、分群小到大排序）、點數分配、雙方確認與鎖定啟用
 * ============================================================
 */

const PricingModule = (() => {
  const state = {
    mode: 'manage',      // 'manage' | 'allocate'
    serverState: null,
    draftMultipliers: {},
    aiReasons: {},
    isLoading: false
  };

  function estimateMonthlyFreq(chore) {
    const maxPer = Math.max(1, Number(chore.max_per_cycle) || 1);
    switch (chore.reset_type) {
      case 'daily': return 30 * maxPer;
      case 'weekly': return Math.round(4.3 * maxPer * 10) / 10;
      case 'monthly': return maxPer;
      case 'cooldown': {
        const days = Math.max(1, Number(chore.cooldown_days) || 7);
        return Math.round((30 / days) * maxPer * 10) / 10;
      }
      default: return 30;
    }
  }

  function calcPoints(multiplier, anchorPoints) {
    return Math.max(1, Math.round((Number(multiplier) || 1) * (Number(anchorPoints) || 10)));
  }

  function resetLabel(chore) {
    const map = {
      daily: '每日',
      weekly: '每週',
      monthly: '每月',
      cooldown: `每 ${chore.cooldown_days || 7} 天`
    };
    const base = map[chore.reset_type] || '每日';
    const maxPer = Number(chore.max_per_cycle) || 1;
    return maxPer > 1 ? `${base}上限 ${maxPer} 次` : base;
  }

  function isAnchorChore(chore) {
    const anchorId = state.serverState?.anchor_chore_id || AppState.config.anchor_chore_id;
    return (
      String(chore.chore_id) === String(anchorId) ||
      chore.is_anchor === true ||
      String(chore.is_anchor).toUpperCase() === 'TRUE'
    );
  }

  /** 從 schedule_rule 解析負責人（含 __SLOT_2__ 對應） */
  function parseAssigneeInfo(chore) {
    if (chore.task_mode !== 'assigned') return null;
    const raw = String(chore.schedule_rule || '').trim();
    const users = AppState.users || [];
    let assigneeId = '';

    if (raw) {
      try {
        const rule = JSON.parse(raw);
        if (rule.assignee_id) assigneeId = String(rule.assignee_id);
        else if (Number(rule.assignee_slot) === 2) assigneeId = users[1] ? String(users[1].line_user_id) : '__SLOT_2__';
        else if (Number(rule.assignee_slot) === 1) assigneeId = users[0] ? String(users[0].line_user_id) : '';
      } catch (_) {
        if (raw.startsWith('U')) assigneeId = raw;
      }
    }

    if (!assigneeId) {
      return { id: '', name: '未指定負責人', color: '#C27066', missing: true };
    }
    if (assigneeId === '__SLOT_2__') {
      return { id: '__SLOT_2__', name: '第二位家人(待加入)', color: '#C49678', missing: false };
    }
    const u = users.find(x => String(x.line_user_id) === assigneeId);
    return {
      id: assigneeId,
      name: u ? u.display_name : '已指定成員',
      color: u ? (u.theme_color || '#7A90A4') : '#7A90A4',
      missing: false
    };
  }

  async function loadState(silent = false) {
    if (AppState.isMockMode) {
      applyServerState(buildMockPricingState());
      return;
    }
    if (state.isLoading) return;
    state.isLoading = true;
    try {
      const data = await callGasApi('get_pricing_state', {});
      applyServerState(data);
    } catch (err) {
      if (!silent) Toast.show(`讀取設定狀態失敗：${err.message}`, 'error');
    } finally {
      state.isLoading = false;
    }
  }

  function applyServerState(data) {
    state.serverState = data;
    if (data.ai_reasons) {
      state.aiReasons = { ...state.aiReasons, ...data.ai_reasons };
    }

    AppState.chores = data.chores || [];
    AppState.config.anchor_chore_id = data.anchor_chore_id;
    AppState.config.anchor_points = String(data.anchor_points);
    AppState.config.active_version_id = data.version_id;
    AppState.config.current_phase = data.current_phase;
    AppState.config.next_editable_date = data.next_editable_date;

    (data.chores || []).forEach(c => {
      const cid = String(c.chore_id);
      if (isAnchorChore(c)) {
        state.draftMultipliers[cid] = 1.0;
      } else if (data.my_allocations && data.my_allocations[cid]) {
        state.draftMultipliers[cid] = Number(data.my_allocations[cid].multiplier) || 1.0;
      } else if (state.draftMultipliers[cid] === undefined) {
        state.draftMultipliers[cid] = Number(c.ai_multiplier) || 1.0;
      }
    });

    renderHeader();
    renderCheckinView();
    render();
  }

  function renderFromBootstrap() {
    if (!state.serverState) {
      renderAnchorCard();
      renderManageList(AppState.chores || []);
      if (AppState.activeTab === 'pricing') loadState(true);
    } else {
      render();
    }
  }

  function render() {
    const s = state.serverState;
    if (!s) return;

    document.getElementById('pricing-version-tag').textContent = s.version_id || 'v1';

    const badgeDot = document.getElementById('pricing-badge-dot');
    const needAttention = (s.partner_submitted && !s.my_submitted) || (s.can_finalize && s.current_phase !== 'active');
    badgeDot.classList.toggle('hidden', !needAttention);

    document.getElementById('pricing-panel-manage').classList.toggle('hidden', state.mode !== 'manage');
    document.getElementById('pricing-panel-allocate').classList.toggle('hidden', state.mode !== 'allocate');

    renderStepperCard(s);
    renderAnchorCard();
    renderManageList(s.chores || []);
    renderBlindStatusCard(s);
    renderAllocateList(s);
  }

  /* ---------- 4 階段操作指引進度條（已更名為：家事項目設定 / 點數分配 / 雙方確認 / 鎖定啟用） ---------- */
  function renderStepperCard(s) {
    const card = document.getElementById('pricing-stepper-card');
    if (!card) return;

    const chores = s.chores || [];
    const missingAssigneeList = chores.filter(c => c.task_mode === 'assigned' && parseAssigneeInfo(c)?.missing);
    const hasMissingAssignee = missingAssigneeList.length > 0;

    const step1Done = chores.length >= 2 && Boolean(s.anchor_chore_id) && !hasMissingAssignee;
    const step2Done = step1Done && Boolean(s.my_submitted);
    const step3Done = step2Done && Boolean(s.both_submitted || (s.allow_single_finalize && s.my_submitted));
    const step4Done = s.current_phase === 'active';

    const steps = [
      { label: '家事項目設定', done: step1Done },
      { label: '點數分配', done: step2Done },
      { label: '雙方確認', done: step3Done },
      { label: '鎖定啟用', done: step4Done }
    ];

    let activeIndex = steps.findIndex(st => !st.done);
    if (activeIndex === -1) activeIndex = 4;

    let guideHtml = '';
    let actionBtnHtml = '';

    if (activeIndex === 0) {
      if (chores.length === 0) {
        guideHtml = '<strong>步驟 1（家事項目設定）：</strong>請點擊「新增家事」，建立至少 2 項日常家事並指定必做項負責人。';
        actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="add">新增家事</button>';
      } else if (!s.anchor_chore_id) {
        guideHtml = '<strong>步驟 1（家事項目設定）：</strong>請選定 1 件最有共識的家事作為「單一錨點 (1.0x)」。';
        actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="anchor">設定錨點</button>';
      } else if (hasMissingAssignee) {
        guideHtml = `<strong>步驟 1（家事項目設定）：</strong>尚有 ${missingAssigneeList.length} 項「排班必做」未指定負責人，請點擊編輯補齊。`;
        if (state.mode !== 'manage') {
          actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="goto-manage">回項目清單</button>';
        }
      } else {
        guideHtml = '<strong>步驟 1（家事項目設定）：</strong>請再新增至少 1 項家事，才能與錨點進行倍數對照。';
        actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="add">新增家事</button>';
      }
    } else if (activeIndex === 1) {
      guideHtml = '<strong>步驟 2（點數分配）：</strong>可先點「AI 估算相對倍數」打底，再到「點數分配」調整滑桿並送出。';
      if (state.mode !== 'allocate') {
        actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="goto-allocate">去分配</button>';
      }
    } else if (activeIndex === 2) {
      guideHtml = s.partner_joined
        ? `<strong>步驟 3（雙方確認中）：</strong>您已提交！正等待 ${escapeHtml(s.partner_name)} 完成點數分配後同步揭曉。`
        : '<strong>步驟 3（雙方確認中）：</strong>您已提交！請通知另一位家人開啟連結加入並完成點數分配。';
    } else if (activeIndex === 3) {
      if (s.allow_single_finalize && !s.both_submitted) {
        guideHtml = '<strong>步驟 4（測試模式）：</strong>已略過等待對方，可於「點數分配」頁底直接鎖定啟用！';
      } else if (s.divergence_count > 0) {
        guideHtml = `<strong>步驟 4（鎖定啟用）：</strong>雙方已揭曉！有 ${s.divergence_count} 項差距達 2 倍以上，聊聊微調後即可鎖定啟用。`;
      } else {
        guideHtml = '<strong>步驟 4（鎖定啟用）：</strong>雙方已確認達成共識！請於「點數分配」頁底點擊「鎖定並啟用」。';
      }
      if (state.mode !== 'allocate') {
        actionBtnHtml = '<button class="btn btn-sm btn-primary" type="button" data-stepper-act="goto-allocate">前往啟用</button>';
      }
    } else {
      guideHtml = s.is_locked_by_cooldown
        ? `<strong>已鎖定啟用：</strong>目前可於「今日打卡」累積點數（下次開放微調日：${escapeHtml(s.next_editable_date)}）。`
        : '<strong>已啟用運作中：</strong>可於「今日打卡」累積點數，或視需求微調項目與點數。';
      actionBtnHtml = '<button class="btn btn-sm" type="button" data-stepper-act="goto-checkin">去打卡</button>';
    }

    card.innerHTML = `
      <div class="stepper-track">
        ${steps.map((st, idx) => {
          const cls = st.done ? 'is-done' : (idx === activeIndex ? 'is-current' : '');
          const icon = st.done ? '<i class="fa-solid fa-check"></i>' : String(idx + 1);
          return `
            <div class="stepper-node ${cls}">
              <span class="stepper-dot">${icon}</span>
              <span class="stepper-label">${st.label}</span>
            </div>
          `;
        }).join('')}
      </div>
      <div class="stepper-guide-box">
        <div class="stepper-guide-text">${guideHtml}</div>
        ${actionBtnHtml}
      </div>
    `;

    card.querySelector('[data-stepper-act="add"]')?.addEventListener('click', () => openChoreModal(null));
    card.querySelector('[data-stepper-act="anchor"]')?.addEventListener('click', openAnchorModal);
    card.querySelector('[data-stepper-act="goto-manage"]')?.addEventListener('click', () => switchPricingMode('manage'));
    card.querySelector('[data-stepper-act="goto-allocate"]')?.addEventListener('click', () => switchPricingMode('allocate'));
    card.querySelector('[data-stepper-act="goto-checkin"]')?.addEventListener('click', () => switchTab('checkin'));
  }

  function renderAnchorCard() {
    const chores = state.serverState?.chores || AppState.chores || [];
    const anchorPts = Number(state.serverState?.anchor_points || AppState.config.anchor_points) || 10;
    const anchorChore = chores.find(c => isAnchorChore(c));

    document.getElementById('anchor-points-badge').textContent = `${anchorPts} 點數`;
    const summaryEl = document.getElementById('anchor-summary');

    if (anchorChore) {
      const slot = anchorChore.time_slot ? `（${anchorChore.time_slot}）` : '';
      summaryEl.textContent =
        `已鎖定基準：「${anchorChore.title}${slot}」= ${anchorPts} 點數（1.0x）。其他家事皆相對於此項調整倍數。`;
    } else {
      summaryEl.textContent =
        '尚未指定錨點家事。請先新增家事並將最有共識的一項設為單一錨點（1.0x），即可啟用 AI 估價與點數分配。';
    }
  }

  /* ---------- 家事項目清單：依執行軌道分群，同群內點數由小到大排序 ---------- */
  function renderManageList(chores) {
    const listEl = document.getElementById('pricing-manage-list');
    if (chores.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-note-sticky"></i>
          <p>尚未建立家事項目。<br>點擊右上角「新增家事」，雙方皆可自由加入平常負責的家事。</p>
        </div>
      `;
      return;
    }

    const anchorPts = Number(state.serverState?.anchor_points || AppState.config.anchor_points) || 10;
    const getSortPoints = (c) => Number(c.final_points) || calcPoints(c.ai_multiplier || 1, anchorPts);

    const groups = [
      { key: 'assigned', title: '排班必做', icon: 'fa-solid fa-calendar-check' },
      { key: 'open_pool', title: '彈性公共', icon: 'fa-solid fa-hand-sparkles' }
    ];

    const groupsHtml = groups.map(g => {
      const items = chores
        .filter(c => (c.task_mode === 'open_pool' ? 'open_pool' : 'assigned') === g.key)
        .sort((a, b) => {
          const diff = getSortPoints(a) - getSortPoints(b);
          return diff !== 0 ? diff : String(a.title).localeCompare(String(b.title), 'zh-Hant');
        });

      const rowsHtml = items.length === 0
        ? '<p class="micro-note" style="padding:6px 10px;">此軌道尚無家事項目</p>'
        : items.map(c => {
            const anchor = isAnchorChore(c);
            const pts = getSortPoints(c);
            const ptsLabel = Number(c.final_points) ? `${pts} 點數` : `預估 ${pts} 點數`;
            const owner = parseAssigneeInfo(c);
            const ownerHtml = owner
              ? `<span class="assignee-chip ${owner.missing ? 'missing' : ''}">
                   <i class="fa-solid fa-circle" style="font-size:6px;color:${owner.color};"></i>
                   ${escapeHtml(owner.name)}
                 </span>`
              : '';

            return `
              <div class="chore-row">
                <div class="chore-main">
                  <span class="chore-name">
                    ${anchor ? '<i class="fa-solid fa-anchor" style="color:var(--accent-sage);margin-right:4px;"></i>' : ''}
                    ${escapeHtml(c.title)}
                    ${c.time_slot ? `<span class="tag" style="margin-left:4px;">${escapeHtml(c.time_slot)}</span>` : ''}
                  </span>
                  <span class="chore-meta">
                    ${ownerHtml}
                    <span>${resetLabel(c)}</span>
                    <span>·</span>
                    <span style="color:var(--accent-sage);font-weight:600;">${ptsLabel}</span>
                  </span>
                </div>
                <div class="chore-row-actions">
                  <button class="btn-ghost-icon" type="button" data-action="edit" data-id="${c.chore_id}" title="編輯">
                    <i class="fa-regular fa-pen-to-square"></i>
                  </button>
                  ${anchor ? '' : `
                    <button class="btn-ghost-icon danger" type="button" data-action="archive" data-id="${c.chore_id}" title="封存">
                      <i class="fa-regular fa-trash-can"></i>
                    </button>
                  `}
                </div>
              </div>
            `;
          }).join('');

      return `
        <div class="chore-group-block">
          <div class="chore-group-header ${g.key}">
            <span><i class="${g.icon}" style="margin-right:5px;"></i>${g.title}</span>
            <span>${items.length} 項 · 點數小到大</span>
          </div>
          <div class="item-list">${rowsHtml}</div>
        </div>
      `;
    }).join('');

    listEl.innerHTML = groupsHtml;

    listEl.querySelectorAll('[data-action="edit"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const chore = chores.find(x => String(x.chore_id) === btn.dataset.id);
        if (chore) openChoreModal(chore);
      });
    });
    listEl.querySelectorAll('[data-action="archive"]').forEach(btn => {
      btn.addEventListener('click', () => handleArchiveChore(btn.dataset.id));
    });
  }

  function renderBlindStatusCard(s) {
    const card = document.getElementById('blind-status-card');
    const myName = AppState.currentUser?.display_name || '我';
    const partnerName = s.partner_joined ? s.partner_name : '待第二位成員加入';

    let headline = '點數分配進行中';
    let desc = '在雙方都提交點數分配前，彼此不會看到對方的設定數值。';
    let tagHtml = '<span class="tag">保密中</span>';

    if (s.is_locked_by_cooldown) {
      headline = '定價已鎖定生效中';
      desc = `為避免頻繁更動造成帳務混亂，下次開放修改日為 ${s.next_editable_date}。`;
      tagHtml = '<span class="tag tag-sage">冷卻保護</span>';
    } else if (!s.partner_joined) {
      headline = '等待另一位家人加入系統';
      desc = '你可以先調整並提交自己的倍數；另一位家人從群組開啟連結加入後即可進行雙方確認。';
      tagHtml = '<span class="tag tag-warn">1 / 2 人</span>';
    } else if (s.both_submitted) {
      headline = s.divergence_count > 0 ? `雙方已揭曉（有 ${s.divergence_count} 項建議聊聊）` : '雙方已確認，達成高度共識！';
      desc = s.divergence_count > 0
        ? '標紅項目代表兩人給分差距達 2 倍以上，建議聊聊彼此的體感負擔後再重新提交或採平均值鎖定。'
        : '所有項目差距皆在合理範圍內，確認無誤即可鎖定平均點數並啟用家事。';
      tagHtml = s.divergence_count > 0
        ? `<span class="tag tag-warn">分歧 ${s.divergence_count} 項</span>`
        : '<span class="tag tag-sage">已揭曉</span>';
    }

    card.innerHTML = `
      <div class="card-head">
        <h2 class="card-title"><i class="fa-solid fa-eye-slash"></i> ${escapeHtml(headline)}</h2>
        ${tagHtml}
      </div>
      <p class="card-desc">${escapeHtml(desc)}</p>
      <div class="blind-status-grid">
        <div class="blind-pill ${s.my_submitted ? 'done' : ''}">
          <span><i class="fa-solid fa-circle" style="font-size:8px;color:${AppState.currentUser?.theme_color || '#7A90A4'};margin-right:5px;"></i>${escapeHtml(myName)}</span>
          <strong>${s.my_submitted ? '已提交' : '填寫中'}</strong>
        </div>
        <div class="blind-pill ${s.partner_submitted ? 'done' : ''}">
          <span><i class="fa-solid fa-circle" style="font-size:8px;color:${s.partner_color || '#C49678'};margin-right:5px;"></i>${escapeHtml(partnerName)}</span>
          <strong>${s.partner_joined ? (s.partner_submitted ? '已提交' : '未提交') : '未加入'}</strong>
        </div>
      </div>
    `;
  }

  function renderAllocateList(s) {
    const listEl = document.getElementById('pricing-allocate-list');
    const footerEl = document.getElementById('allocate-footer-actions');
    const nonAnchorChores = (s.chores || []).filter(c => !isAnchorChore(c));
    const anchorPts = Number(s.anchor_points) || 10;

    if (!s.anchor_chore_id) {
      listEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-anchor"></i>
          <p>請先於「項目管理」指定一件單一錨點家事，才能開始點數分配。</p>
        </div>
      `;
      footerEl.innerHTML = '';
      return;
    }

    if (nonAnchorChores.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-sliders"></i>
          <p>除錨點外尚無其他家事項目，請先至「項目管理」新增。</p>
        </div>
      `;
      footerEl.innerHTML = '';
      return;
    }

    const disabledAttr = s.is_locked_by_cooldown ? 'disabled' : '';
    const myColor = AppState.currentUser?.theme_color || '#7A90A4';
    const partnerColor = s.partner_color || '#C49678';

    listEl.innerHTML = nonAnchorChores.map(c => {
      const cid = String(c.chore_id);
      const mult = state.draftMultipliers[cid] ?? (Number(c.ai_multiplier) || 1.0);
      const myPts = calcPoints(mult, anchorPts);
      const monthFreq = estimateMonthlyFreq(c);
      const estMonthPts = Math.round(myPts * monthFreq);
      const comp = s.both_submitted && s.comparison ? s.comparison[cid] : null;
      const aiReason = state.aiReasons[cid] || '';

      let revealHtml = '';
      if (comp) {
        revealHtml = `
          <div class="reveal-box">
            <div class="reveal-row">
              <div class="reveal-members">
                <span class="reveal-chip">
                  <i class="fa-solid fa-circle" style="font-size:7px;color:${myColor};"></i>
                  我：${comp.my_multiplier.toFixed(1)}x
                </span>
                <span class="reveal-chip">
                  <i class="fa-solid fa-circle" style="font-size:7px;color:${partnerColor};"></i>
                  ${escapeHtml(s.partner_name)}：${comp.partner_multiplier.toFixed(1)}x
                </span>
              </div>
              <strong style="color:var(--text-primary);">
                平均 ${comp.avg_multiplier.toFixed(2)}x → ${comp.suggested_points} 點數
              </strong>
            </div>
            ${comp.has_divergence ? `
              <div>
                <span class="tag tag-warn">
                  <i class="fa-solid fa-comments"></i> 差距 ${comp.divergence_ratio} 倍 · 建議聊聊彼此感受
                </span>
              </div>
            ` : ''}
          </div>
        `;
      }

      return `
        <div class="alloc-card ${comp?.has_divergence ? 'has-divergence' : ''}" data-cid="${cid}">
          <div class="alloc-top">
            <div class="chore-main">
              <span class="chore-name">
                ${escapeHtml(c.title)}
                ${c.time_slot ? `<span class="tag" style="margin-left:4px;">${escapeHtml(c.time_slot)}</span>` : ''}
              </span>
              <span class="chore-meta">
                <span>${resetLabel(c)}（約 ${monthFreq} 次/月）</span>
                <span>·</span>
                <span>AI 基準 ${Number(c.ai_multiplier || 1).toFixed(1)}x</span>
              </span>
            </div>
            <div class="alloc-pts-box">
              <div class="alloc-pts-main" data-pts-for="${cid}">${myPts} 點數</div>
              <div class="alloc-pts-monthly" data-month-for="${cid}">預估月產出 ${estMonthPts} 點數</div>
            </div>
          </div>

          ${aiReason ? `<div class="ai-note"><i class="fa-solid fa-wand-magic-sparkles"></i> ${escapeHtml(aiReason)}</div>` : ''}

          <div class="slider-row">
            <button class="step-btn" type="button" data-step="-0.1" data-cid="${cid}" ${disabledAttr}>−</button>
            <input class="mult-slider" type="range" min="0.2" max="4.0" step="0.1" value="${mult}" data-slider-for="${cid}" ${disabledAttr} />
            <button class="step-btn" type="button" data-step="0.1" data-cid="${cid}" ${disabledAttr}>+</button>
            <span class="mult-readout" data-mult-for="${cid}">${mult.toFixed(1)}x</span>
          </div>

          ${revealHtml}
        </div>
      `;
    }).join('');

    const updateCardDisplay = (cid, newVal) => {
      const clamped = Math.max(0.2, Math.min(4.0, Math.round(newVal * 10) / 10));
      state.draftMultipliers[cid] = clamped;
      const chore = nonAnchorChores.find(x => String(x.chore_id) === cid);
      const pts = calcPoints(clamped, anchorPts);
      const monthPts = Math.round(pts * estimateMonthlyFreq(chore));

      const slider = listEl.querySelector(`[data-slider-for="${cid}"]`);
      if (slider) slider.value = clamped;
      listEl.querySelector(`[data-mult-for="${cid}"]`).textContent = `${clamped.toFixed(1)}x`;
      listEl.querySelector(`[data-pts-for="${cid}"]`).textContent = `${pts} 點數`;
      listEl.querySelector(`[data-month-for="${cid}"]`).textContent = `預估月產出 ${monthPts} 點數`;
    };

    listEl.querySelectorAll('.mult-slider').forEach(input => {
      input.addEventListener('input', () => updateCardDisplay(input.dataset.sliderFor, Number(input.value)));
    });
    listEl.querySelectorAll('.step-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.cid;
        updateCardDisplay(cid, (state.draftMultipliers[cid] ?? 1.0) + Number(btn.dataset.step));
      });
    });

    const canFinalize = Boolean(s.can_finalize || s.both_submitted);
    const isSoloTestFinalize = Boolean(s.allow_single_finalize && !s.both_submitted);

    if (s.is_locked_by_cooldown) {
      footerEl.innerHTML = `<span class="micro-note">定價鎖定至 ${escapeHtml(s.next_editable_date)}，歷史打卡點數不受未來修改影響。</span>`;
    } else if (s.current_phase === 'active' && canFinalize && !s.next_editable_date) {
      footerEl.innerHTML = `
        <button id="btn-start-new-round" class="btn" type="button">開啟新定價版本</button>
        <button id="btn-submit-alloc" class="btn" type="button">重新提交我的調整</button>
        <button id="btn-finalize-pricing" class="btn btn-primary" type="button">
          ${isSoloTestFinalize ? '測試模式：套用並啟用' : '套用平均點數並鎖定 30 天'}
        </button>
      `;
    } else {
      footerEl.innerHTML = `
        <button id="btn-save-draft-alloc" class="btn" type="button">暫存草稿</button>
        <button id="btn-submit-alloc" class="btn ${canFinalize ? '' : 'btn-primary'}" type="button">
          ${s.my_submitted ? '更新並重新提交' : '提交我的分配'}
        </button>
        ${canFinalize ? `
          <button id="btn-finalize-pricing" class="btn btn-primary" type="button">
            <i class="fa-solid fa-lock"></i> ${isSoloTestFinalize ? '測試模式：單人鎖定並啟用' : '鎖定平均點數並啟用'}
          </button>
        ` : ''}
      `;
    }

    document.getElementById('btn-save-draft-alloc')?.addEventListener('click', () => submitAllocations(false));
    document.getElementById('btn-submit-alloc')?.addEventListener('click', () => submitAllocations(true));
    document.getElementById('btn-finalize-pricing')?.addEventListener('click', finalizePricing);
    document.getElementById('btn-start-new-round')?.addEventListener('click', startNewRound);
  }

  async function submitAllocations(isSubmit) {
    const chores = state.serverState?.chores || [];
    const allocations = chores.map(c => ({
      chore_id: c.chore_id,
      multiplier: isAnchorChore(c) ? 1.0 : (state.draftMultipliers[c.chore_id] ?? Number(c.ai_multiplier) ?? 1.0)
    }));

    const btn = document.getElementById(isSubmit ? 'btn-submit-alloc' : 'btn-save-draft-alloc');
    if (btn) btn.disabled = true;

    try {
      const data = await callGasApi('submit_allocations', { allocations, is_submitted: isSubmit });
      applyServerState(data);
      Toast.show(
        isSubmit
          ? (data.both_submitted ? '雙方都已提交！已揭曉平均點數' : '已提交點數分配，等待對方完成後同步確認')
          : '已暫存配點草稿',
        'success'
      );
    } catch (err) {
      Toast.show(err.message, 'error');
      if (btn) btn.disabled = false;
    }
  }

  async function finalizePricing() {
    const btn = document.getElementById('btn-finalize-pricing');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '鎖定啟用中...';
    }
    try {
      const res = await callGasApi('finalize_pricing', { cooldown_days: 30 });
      applyServerState(res.pricing_state);
      if (res.bootstrap) applyBootstrapData(res.bootstrap, false);
      if (window.CheckinModule) await window.CheckinModule.loadState(true);
      Toast.show('點數已鎖定並正式啟用！可前往「今日打卡」開始使用', 'success', 3600);
    } catch (err) {
      Toast.show(err.message, 'error', 4200);
      if (btn) {
        btn.disabled = false;
        btn.textContent = '鎖定並啟用';
      }
    }
  }

  async function startNewRound() {
    try {
      const data = await callGasApi('start_new_pricing_round', {});
      state.draftMultipliers = {};
      applyServerState(data);
      Toast.show(`已開啟新一輪分配版本（${data.version_id}）`, 'success');
    } catch (err) {
      Toast.show(err.message, 'error');
    }
  }

  function openAiConfirmModal() {
    const chores = state.serverState?.chores || AppState.chores || [];
    const anchorId = state.serverState?.anchor_chore_id || AppState.config.anchor_chore_id;
    if (!anchorId || chores.length < 2) {
      Toast.show('請先建立至少 2 項家事並指定其中 1 項為單一錨點，再執行 AI 估算', 'warn', 3500);
      return;
    }
    document.getElementById('ai-confirm-modal-backdrop')?.classList.remove('hidden');
  }

  function closeAiConfirmModal() {
    document.getElementById('ai-confirm-modal-backdrop')?.classList.add('hidden');
  }

  async function runAiEstimate() {
    const btn = document.getElementById('btn-ai-estimate');
    btn.disabled = true;
    const origHtml = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gemini 估算中...';

    try {
      const data = await callGasApi('ai_estimate_multipliers', {});
      (data.chores || []).forEach(c => {
        if (!data.my_submitted && !isAnchorChore(c)) {
          state.draftMultipliers[c.chore_id] = Number(c.ai_multiplier) || 1.0;
        }
      });
      applyServerState(data);
      Toast.show(`AI 估算完成（${data.ai_model_used || 'Gemini'}）！已切換至點數分配頁`, 'success');
      switchPricingMode('allocate');
    } catch (err) {
      Toast.show(err.message, 'error', 4200);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  async function handleArchiveChore(choreId) {
    try {
      const data = await callGasApi('archive_chore', { chore_id: choreId });
      applyServerState(data);
      Toast.show('已封存該家事項目', 'info');
    } catch (err) {
      Toast.show(err.message, 'error');
    }
  }

  /* ---------- 新增／編輯家事 Modal（含排班必做指定負責人） ---------- */
  function populateAssigneeSelect(selectedValue = '') {
    const select = document.getElementById('cf-assignee');
    const users = AppState.users || [];
    const options = ['<option value="">請選擇指定負責人</option>'];

    users.forEach(u => {
      options.push(`<option value="${escapeHtml(u.line_user_id)}">${escapeHtml(u.display_name)}</option>`);
    });
    if (users.length < 2) {
      options.push('<option value="__SLOT_2__">第二位家人（加入後自動對應）</option>');
    }

    select.innerHTML = options.join('');
    select.value = selectedValue || '';
  }

  function openChoreModal(chore = null) {
    const backdrop = document.getElementById('chore-modal-backdrop');
    document.getElementById('chore-modal-title').textContent = chore ? '編輯家事項目' : '新增家事項目';
    document.getElementById('cf-chore-id').value = chore?.chore_id || '';
    document.getElementById('cf-title').value = chore?.title || '';
    document.getElementById('cf-time-slot').value = chore?.time_slot || '';
    document.getElementById('cf-desc').value = chore?.description || '';
    document.getElementById('cf-task-mode').value = chore?.task_mode || 'assigned';
    document.getElementById('cf-reset-type').value = chore?.reset_type || 'daily';
    document.getElementById('cf-max-cycle').value = chore?.max_per_cycle || 1;
    document.getElementById('cf-cooldown-days').value = chore?.cooldown_days || 7;
    document.getElementById('cf-penalty-ratio').value = chore?.penalty_ratio ?? 1;
    document.getElementById('cf-bounty-pct').value = chore?.bounty_daily_pct ?? 10;
    document.getElementById('cf-is-anchor').checked = chore ? isAnchorChore(chore) : (AppState.chores.length === 0);

    const existingOwner = chore ? parseAssigneeInfo(chore) : null;
    populateAssigneeSelect(existingOwner ? existingOwner.id : (AppState.currentUser?.line_user_id || ''));

    syncChoreFormVisibility();
    checkLocalDuplicate();
    backdrop.classList.remove('hidden');
    document.getElementById('cf-title').focus();
  }

  function closeChoreModal() {
    document.getElementById('chore-modal-backdrop').classList.add('hidden');
  }

  function syncChoreFormVisibility() {
    const mode = document.getElementById('cf-task-mode').value;
    const reset = document.getElementById('cf-reset-type').value;
    const isAssigned = mode === 'assigned';

    document.getElementById('cf-assignee-group').classList.toggle('hidden', !isAssigned);
    document.getElementById('cf-assignee').required = isAssigned;
    document.getElementById('cf-cooldown-group').classList.toggle('hidden', reset !== 'cooldown');
    document.getElementById('cf-penalty-group').classList.toggle('hidden', !isAssigned);
    document.getElementById('cf-bounty-group').classList.toggle('hidden', isAssigned);
  }

  function checkLocalDuplicate() {
    const editingId = document.getElementById('cf-chore-id').value;
    const title = document.getElementById('cf-title').value.trim().toLowerCase();
    const slot = document.getElementById('cf-time-slot').value.trim().toLowerCase();
    const key = `${title}||${slot}`;
    const chores = state.serverState?.chores || AppState.chores || [];

    const isDup = Boolean(title) && chores.some(c =>
      String(c.chore_id) !== editingId &&
      `${String(c.title || '').trim().toLowerCase()}||${String(c.time_slot || '').trim().toLowerCase()}` === key
    );

    document.getElementById('cf-dup-warning').classList.toggle('hidden', !isDup);
    document.getElementById('btn-submit-chore').disabled = isDup;
  }

  async function onSubmitChoreForm(e) {
    e.preventDefault();
    const taskMode = document.getElementById('cf-task-mode').value;
    const assigneeVal = document.getElementById('cf-assignee').value;

    if (taskMode === 'assigned' && !assigneeVal) {
      Toast.show('排班必做項目請先選擇指定負責人', 'warn');
      return;
    }

    let scheduleRule = '';
    if (taskMode === 'assigned') {
      scheduleRule = assigneeVal === '__SLOT_2__'
        ? JSON.stringify({ type: 'fixed', assignee_slot: 2 })
        : JSON.stringify({ type: 'fixed', assignee_id: assigneeVal });
    }

    const btn = document.getElementById('btn-submit-chore');
    btn.disabled = true;
    btn.textContent = '儲存中...';

    try {
      const payload = {
        chore_id: document.getElementById('cf-chore-id').value,
        title: document.getElementById('cf-title').value.trim(),
        time_slot: document.getElementById('cf-time-slot').value.trim(),
        description: document.getElementById('cf-desc').value.trim(),
        task_mode: taskMode,
        schedule_rule: scheduleRule,
        reset_type: document.getElementById('cf-reset-type').value,
        max_per_cycle: Number(document.getElementById('cf-max-cycle').value) || 1,
        cooldown_days: Number(document.getElementById('cf-cooldown-days').value) || 7,
        penalty_ratio: Number(document.getElementById('cf-penalty-ratio').value),
        bounty_daily_pct: Number(document.getElementById('cf-bounty-pct').value),
        is_anchor: document.getElementById('cf-is-anchor').checked
      };

      const data = await callGasApi('save_chore', payload);
      applyServerState(data);
      closeChoreModal();
      Toast.show(payload.chore_id ? '家事項目已更新' : '已新增家事項目', 'success');
    } catch (err) {
      Toast.show(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '儲存家事';
    }
  }

  function openAnchorModal() {
    const chores = state.serverState?.chores || AppState.chores || [];
    if (chores.length === 0) {
      Toast.show('請先新增至少一項家事，再設定錨點基準', 'warn');
      return;
    }

    const selectEl = document.getElementById('af-chore-select');
    const currAnchorId = state.serverState?.anchor_chore_id || AppState.config.anchor_chore_id;
    selectEl.innerHTML = chores.map(c => {
      const slot = c.time_slot ? `（${c.time_slot}）` : '';
      return `<option value="${c.chore_id}" ${String(c.chore_id) === String(currAnchorId) ? 'selected' : ''}>${escapeHtml(c.title + slot)}</option>`;
    }).join('');

    document.getElementById('af-anchor-points').value =
      Number(state.serverState?.anchor_points || AppState.config.anchor_points) || 10;
    document.getElementById('anchor-modal-backdrop').classList.remove('hidden');
  }

  function closeAnchorModal() {
    document.getElementById('anchor-modal-backdrop').classList.add('hidden');
  }

  async function onSubmitAnchorForm(e) {
    e.preventDefault();
    const btn = document.getElementById('btn-submit-anchor');
    btn.disabled = true;
    try {
      const data = await callGasApi('set_anchor_chore', {
        chore_id: document.getElementById('af-chore-select').value,
        anchor_points: Number(document.getElementById('af-anchor-points').value) || 10
      });
      applyServerState(data);
      closeAnchorModal();
      Toast.show('單一錨點基準已鎖定更新', 'success');
    } catch (err) {
      Toast.show(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function switchPricingMode(mode) {
    state.mode = mode;
    document.querySelectorAll('[data-pricing-mode]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.pricingMode === mode);
    });
    render();
  }

  function buildMockPricingState() {
    return {
      version_id: 'v1',
      current_phase: 'setup',
      anchor_chore_id: 'c_anchor_demo',
      anchor_points: 10,
      next_editable_date: '',
      is_locked_by_cooldown: false,
      allow_single_finalize: true,
      can_finalize: true,
      unassigned_assigned_count: 0,
      partner_joined: true,
      partner_name: '預覽成員 B',
      partner_color: '#C49678',
      my_submitted: true,
      partner_submitted: true,
      both_submitted: true,
      divergence_count: 1,
      chores: AppState.chores,
      my_allocations: { c_demo_2: { multiplier: 0.6 }, c_demo_3: { multiplier: 2.4 } },
      partner_allocations: { c_demo_2: { multiplier: 0.7 }, c_demo_3: { multiplier: 1.0 } },
      comparison: {
        c_anchor_demo: { my_multiplier: 1, partner_multiplier: 1, avg_multiplier: 1, suggested_points: 10, divergence_ratio: 1, has_divergence: false },
        c_demo_2: { my_multiplier: 0.6, partner_multiplier: 0.7, avg_multiplier: 0.65, suggested_points: 7, divergence_ratio: 1.17, has_divergence: false },
        c_demo_3: { my_multiplier: 2.4, partner_multiplier: 1.0, avg_multiplier: 1.7, suggested_points: 17, divergence_ratio: 2.4, has_divergence: true }
      }
    };
  }

  function init() {
    document.querySelectorAll('[data-pricing-mode]').forEach(btn => {
      btn.addEventListener('click', () => switchPricingMode(btn.dataset.pricingMode));
    });

    document.getElementById('btn-add-chore')?.addEventListener('click', () => openChoreModal(null));
    document.getElementById('btn-close-chore-modal')?.addEventListener('click', closeChoreModal);
    document.getElementById('btn-cancel-chore')?.addEventListener('click', closeChoreModal);
    document.getElementById('chore-form')?.addEventListener('submit', onSubmitChoreForm);

    document.getElementById('cf-title')?.addEventListener('input', checkLocalDuplicate);
    document.getElementById('cf-time-slot')?.addEventListener('input', checkLocalDuplicate);
    document.getElementById('cf-task-mode')?.addEventListener('change', syncChoreFormVisibility);
    document.getElementById('cf-reset-type')?.addEventListener('change', syncChoreFormVisibility);

    document.getElementById('btn-edit-anchor')?.addEventListener('click', openAnchorModal);
    document.getElementById('btn-close-anchor-modal')?.addEventListener('click', closeAnchorModal);
    document.getElementById('btn-cancel-anchor')?.addEventListener('click', closeAnchorModal);
    document.getElementById('anchor-form')?.addEventListener('submit', onSubmitAnchorForm);

    document.getElementById('btn-ai-estimate')?.addEventListener('click', openAiConfirmModal);
    document.getElementById('btn-close-ai-modal')?.addEventListener('click', closeAiConfirmModal);
    document.getElementById('btn-cancel-ai-run')?.addEventListener('click', closeAiConfirmModal);
    document.getElementById('btn-confirm-ai-run')?.addEventListener('click', () => {
      closeAiConfirmModal();
      runAiEstimate();
    });

    ['chore-modal-backdrop', 'anchor-modal-backdrop', 'ai-confirm-modal-backdrop'].forEach(id => {
      document.getElementById(id)?.addEventListener('click', (e) => {
        if (e.target.id === id) e.target.classList.add('hidden');
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeChoreModal();
        closeAnchorModal();
        closeAiConfirmModal();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);

  return { loadState, renderFromBootstrap };
})();

window.PricingModule = PricingModule;

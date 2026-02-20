/* ── DayOS — app.js ─────────────────────────────────────── */

(function () {
  'use strict';

  // ── Constants ──────────────────────────────────────────
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const LS = {
    KEY: 'dayos_api_key',
    PROFILE: 'dayos_profile',
    SCHEDULE: 'dayos_weekly_schedule',
    TODAY: 'dayos_today_blocks',
    TODAY_DATE: 'dayos_today_date',
    CURRENT_IDX: 'dayos_current_idx',
    GYM_WEEK: 'dayos_gym_week',
    GYM_COUNT: 'dayos_gym_count',
  };

  // ── State ──────────────────────────────────────────────
  let blocks = [];
  let currentIdx = 0;
  let timerInterval = null;
  let bannerTimeout = null;
  let bannerShown = false;

  // ── DOM refs ───────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  // screens
  const screenSetup = $('#screen-setup');
  const screenBuild = $('#screen-build');
  const screenLoading = $('#screen-loading');
  const screenBlock = $('#screen-block');
  const screenDay = $('#screen-day');
  const screenSettings = $('#screen-settings');

  // ── Helpers ────────────────────────────────────────────
  function show(screen) {
    $$('.screen').forEach((s) => s.classList.remove('active'));
    screen.classList.add('active');
  }

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function getMonday() {
    const d = new Date();
    const day = d.getDay();
    const diff = d.getDate() - day + (day === 0 ? -6 : 1);
    return new Date(d.setDate(diff)).toISOString().slice(0, 10);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function fmtTime(h, m) {
    const ampm = h >= 12 ? 'PM' : 'AM';
    const hh = h % 12 || 12;
    return `${hh}:${pad(m)} ${ampm}`;
  }

  function parseTime(str) {
    const [h, m] = str.split(':').map(Number);
    return { h, m };
  }

  function timeToMinutes(str) {
    const { h, m } = parseTime(str);
    return h * 60 + m;
  }

  function minutesToTime(mins) {
    while (mins < 0) mins += 1440;
    const h = Math.floor(mins / 60) % 24;
    const m = mins % 60;
    return fmtTime(h, m);
  }

  function lsGet(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  }

  function lsSet(key, val) {
    localStorage.setItem(key, JSON.stringify(val));
  }

  // ── Gym Week Tracker ───────────────────────────────────
  function getGymCount() {
    const week = lsGet(LS.GYM_WEEK, '');
    const monday = getMonday();
    if (week !== monday) {
      lsSet(LS.GYM_WEEK, monday);
      lsSet(LS.GYM_COUNT, 0);
      return 0;
    }
    return lsGet(LS.GYM_COUNT, 0);
  }

  function incrementGym() {
    getGymCount(); // ensure week is current
    const c = lsGet(LS.GYM_COUNT, 0);
    lsSet(LS.GYM_COUNT, c + 1);
  }

  // ── Profile / Settings ─────────────────────────────────
  function getProfile() {
    return lsGet(LS.PROFILE, {
      readingMins: 30,
      groomingMins: 20,
    });
  }

  function getApiKey() {
    return lsGet(LS.KEY, '');
  }

  function getWeeklySchedule() {
    return lsGet(LS.SCHEDULE, []);
  }

  function getTodayEvents() {
    const sched = getWeeklySchedule();
    const dayName = DAYS[new Date().getDay()];
    return sched.filter((e) => e.day === dayName);
  }

  // ── Initial Setup Check ────────────────────────────────
  function needsSetup() {
    return !getApiKey();
  }

  // ── Setup Screen ───────────────────────────────────────
  function initSetup() {
    const profile = getProfile();
    $('#setup-key').value = getApiKey();
    $('#setup-reading').value = profile.readingMins || 30;
    $('#setup-grooming').value = profile.groomingMins || 20;

    $('#setup-save').onclick = () => {
      const key = $('#setup-key').value.trim();
      if (!key) {
        showError('setup-error', 'API key is required.');
        return;
      }
      lsSet(LS.KEY, key);
      lsSet(LS.PROFILE, {
        readingMins: parseInt($('#setup-reading').value) || 30,
        groomingMins: parseInt($('#setup-grooming').value) || 20,
      });
      hideError('setup-error');
      initBuild();
    };
  }

  // ── Build Screen ───────────────────────────────────────
  function initBuild() {
    // Check if we already have a schedule for today
    const savedDate = lsGet(LS.TODAY_DATE, '');
    if (savedDate === todayStr()) {
      blocks = lsGet(LS.TODAY, []);
      currentIdx = lsGet(LS.CURRENT_IDX, 0);
      if (blocks.length > 0) {
        showBlockView();
        return;
      }
    }

    show(screenBuild);

    // default wake time
    if (!$('#build-wake').value) $('#build-wake').value = '08:00';
    if (!$('#build-tomorrow-wake').value) $('#build-tomorrow-wake').value = '08:00';

    $('#build-go').onclick = () => {
      const wake = $('#build-wake').value;
      const tmrWake = $('#build-tomorrow-wake').value;
      if (!wake || !tmrWake) {
        showError('build-error', 'Set both wake times.');
        return;
      }
      hideError('build-error');
      generateSchedule(wake, tmrWake);
    };
  }

  // ── API Call ───────────────────────────────────────────
  async function generateSchedule(wakeTime, tomorrowWake) {
    show(screenLoading);

    const profile = getProfile();
    const gymCount = getGymCount();
    const todayEvents = getTodayEvents();
    const dayName = DAYS[new Date().getDay()];

    const wakeMins = timeToMinutes(wakeTime);
    const tmrWakeMins = timeToMinutes(tomorrowWake);

    // Sleep time = tomorrow wake - 8 hours
    let sleepMins = tmrWakeMins - 480;
    // If sleep time is before wake time, it means sleep is today
    // If sleep time ends up being before wake, add 24 hours
    if (sleepMins <= wakeMins) sleepMins += 1440;

    const sleepTimeStr = minutesToTime(sleepMins);

    // Fixed events formatted
    const fixedStr = todayEvents.length > 0
      ? todayEvents.map((e) => `${e.name || 'Shift/Class'}: ${e.start} - ${e.end}`).join('\n')
      : 'None';

    const systemPrompt = `You are a schedule planner. Output ONLY a valid JSON array, no prose, no markdown, no code fences.

Rules:
- Today is ${dayName}. The user woke at ${wakeTime} and must be asleep by ${sleepTimeStr}.
- Fixed events today (cannot be moved):\n${fixedStr}
- Build 30 minutes total buffer across the day for meals/transitions (you can split this into multiple small breaks or a meal block).
- Priority order for filling free time: 1) Job Applications (minimum 5 applications, ~30 min session), 2) Dutch Study (minimum 1 hour), 3) Gym (1.5 hours including commute) — ONLY if gym count this week is under 4 (current count: ${gymCount}), 4) Reading (${profile.readingMins} minutes), 5) Grooming (${profile.groomingMins} minutes).
- If the day is short on time, cut Reading and Grooming first. NEVER cut Job Applications or Dutch Study.
- The LAST block must always be "Wind Down" with emoji "🌙", ending exactly at ${sleepTimeStr}.
- Each block: {"name": "string", "duration_minutes": number, "start_time": "HH:MM (24h)", "emoji": "single emoji"}
- start_time uses 24-hour format.
- Blocks must be contiguous — no gaps. First block starts at ${wakeTime}, last block ends at ${sleepTimeStr}.
- Use sensible emojis for each block type.
- Output ONLY the JSON array.`;

    const userPrompt = `Build my schedule for today. Wake: ${wakeTime}, Sleep by: ${sleepTimeStr}. Fixed events: ${fixedStr}. Gym sessions this week so far: ${gymCount}. Reading: ${profile.readingMins} min. Grooming: ${profile.groomingMins} min.`;

    try {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': getApiKey(),
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20250414',
          max_tokens: 2048,
          system: systemPrompt,
          messages: [{ role: 'user', content: userPrompt }],
        }),
      });

      if (!resp.ok) {
        const err = await resp.text();
        throw new Error(`API ${resp.status}: ${err}`);
      }

      const data = await resp.json();
      let text = data.content[0].text.trim();

      // Strip markdown fences if present
      text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');

      blocks = JSON.parse(text);

      if (!Array.isArray(blocks) || blocks.length === 0) {
        throw new Error('API returned empty schedule.');
      }

      // Validate blocks
      blocks = blocks.map((b) => ({
        name: b.name,
        duration_minutes: parseInt(b.duration_minutes),
        start_time: b.start_time,
        emoji: b.emoji || '',
      }));

      currentIdx = 0;
      lsSet(LS.TODAY, blocks);
      lsSet(LS.TODAY_DATE, todayStr());
      lsSet(LS.CURRENT_IDX, 0);

      showBlockView();
    } catch (err) {
      show(screenBuild);
      showError('build-error', err.message);
    }
  }

  // ── Block View ─────────────────────────────────────────
  function showBlockView() {
    show(screenBlock);
    renderBlock();
    startTimer();
    checkWindDownBanner();
  }

  function renderBlock() {
    if (currentIdx >= blocks.length) {
      // Day done
      $('.block-emoji').textContent = '🎉';
      $('.block-name').textContent = 'Day Complete!';
      $('.block-time-range').textContent = 'Great work today.';
      $('.block-timer').textContent = '';
      $('.block-progress-fill').style.width = '100%';
      $('#btn-done').classList.add('hidden');
      return;
    }

    const blk = blocks[currentIdx];
    $('.block-emoji').textContent = blk.emoji;
    $('.block-name').textContent = blk.name;

    const endMins = timeToMinutes(blk.start_time) + blk.duration_minutes;
    $('.block-time-range').textContent = `${minutesToTime(timeToMinutes(blk.start_time))} — ${minutesToTime(endMins)}  ·  ${blk.duration_minutes} min`;

    $('#btn-done').classList.remove('hidden');
  }

  function startTimer() {
    clearInterval(timerInterval);
    updateTimer();
    timerInterval = setInterval(updateTimer, 1000);
  }

  function updateTimer() {
    if (currentIdx >= blocks.length) {
      clearInterval(timerInterval);
      $('.block-timer').textContent = '';
      return;
    }

    const blk = blocks[currentIdx];
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const nowSecs = now.getSeconds();
    const endMins = timeToMinutes(blk.start_time) + blk.duration_minutes;

    let remainSecs = (endMins - nowMins) * 60 - nowSecs;
    if (remainSecs < 0) remainSecs = 0;

    const rh = Math.floor(remainSecs / 3600);
    const rm = Math.floor((remainSecs % 3600) / 60);
    const rs = remainSecs % 60;

    if (rh > 0) {
      $('.block-timer').textContent = `${rh}:${pad(rm)}:${pad(rs)}`;
    } else {
      $('.block-timer').textContent = `${rm}:${pad(rs)}`;
    }

    // Progress
    const totalSecs = blk.duration_minutes * 60;
    const elapsed = totalSecs - remainSecs;
    const pct = Math.min(100, (elapsed / totalSecs) * 100);
    $('.block-progress-fill').style.width = `${pct}%`;

    // Check wind down banner
    checkWindDownBanner();
  }

  function advanceBlock() {
    if (currentIdx >= blocks.length) return;

    // Track gym
    const blk = blocks[currentIdx];
    if (blk.name.toLowerCase().includes('gym')) {
      incrementGym();
    }

    currentIdx++;
    lsSet(LS.CURRENT_IDX, currentIdx);
    renderBlock();
  }

  // ── Wind Down Banner ───────────────────────────────────
  function checkWindDownBanner() {
    if (bannerShown) return;

    const windDown = blocks.find((b) => b.name.toLowerCase().includes('wind down'));
    if (!windDown) return;

    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const wdMins = timeToMinutes(windDown.start_time);

    // 30 minutes before wind down
    if (nowMins >= wdMins - 30 && nowMins < wdMins) {
      bannerShown = true;
      const banner = $('#banner');
      banner.classList.add('show');

      // Also try browser notification
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('DayOS', { body: 'Wind down in 30 minutes — start your evening routine.' });
      }

      bannerTimeout = setTimeout(() => banner.classList.remove('show'), 10000);
    }
  }

  // ── Full Day View ──────────────────────────────────────
  function showDayView() {
    show(screenDay);
    renderDayList();
  }

  function renderDayList() {
    const list = $('#day-list');
    list.innerHTML = '';

    blocks.forEach((blk, i) => {
      const endMins = timeToMinutes(blk.start_time) + blk.duration_minutes;
      const li = document.createElement('li');
      li.className = 'day-item' + (i === currentIdx ? ' current' : '') + (i < currentIdx ? ' done' : '');
      li.innerHTML = `
        <span class="day-item-emoji">${blk.emoji}</span>
        <div class="day-item-info">
          <div class="day-item-name">${blk.name}</div>
          <div class="day-item-time">${minutesToTime(timeToMinutes(blk.start_time))} — ${minutesToTime(endMins)}</div>
        </div>
        <span class="day-item-dur">${blk.duration_minutes}m</span>
      `;
      list.appendChild(li);
    });
  }

  // ── Settings Screen ────────────────────────────────────
  function initSettings() {
    show(screenSettings);

    const profile = getProfile();
    $('#set-key').value = getApiKey();
    $('#set-reading').value = profile.readingMins || 30;
    $('#set-grooming').value = profile.groomingMins || 20;

    renderScheduleList();

    // Add event handler
    $('#sched-add-btn').onclick = addScheduleEvent;

    $('#set-save').onclick = () => {
      const key = $('#set-key').value.trim();
      if (!key) {
        showError('set-error', 'API key is required.');
        return;
      }
      lsSet(LS.KEY, key);
      lsSet(LS.PROFILE, {
        readingMins: parseInt($('#set-reading').value) || 30,
        groomingMins: parseInt($('#set-grooming').value) || 20,
      });
      hideError('set-error');

      // Go back
      if (blocks.length > 0 && lsGet(LS.TODAY_DATE, '') === todayStr()) {
        showBlockView();
      } else {
        initBuild();
      }
    };

    $('#set-reset').onclick = () => {
      if (confirm('Clear today\'s schedule? You can rebuild it.')) {
        lsSet(LS.TODAY, []);
        lsSet(LS.TODAY_DATE, '');
        blocks = [];
        currentIdx = 0;
        initBuild();
      }
    };
  }

  function renderScheduleList() {
    const sched = getWeeklySchedule();
    const container = $('#sched-list');
    container.innerHTML = '';

    if (sched.length === 0) {
      container.innerHTML = '<div class="text-dim text-sm" style="padding:8px 0">No shifts or classes added yet.</div>';
      return;
    }

    sched.forEach((ev, i) => {
      const div = document.createElement('div');
      div.className = 'schedule-item';
      div.innerHTML = `
        <span>${ev.day} · ${ev.name || 'Event'} · ${ev.start} — ${ev.end}</span>
        <button class="remove-btn" data-idx="${i}">&times;</button>
      `;
      container.appendChild(div);
    });

    container.querySelectorAll('.remove-btn').forEach((btn) => {
      btn.onclick = () => {
        const idx = parseInt(btn.dataset.idx);
        const s = getWeeklySchedule();
        s.splice(idx, 1);
        lsSet(LS.SCHEDULE, s);
        renderScheduleList();
      };
    });
  }

  function addScheduleEvent() {
    const day = $('#sched-day').value;
    const name = $('#sched-name').value.trim() || 'Shift';
    const start = $('#sched-start').value;
    const end = $('#sched-end').value;

    if (!start || !end) return;

    const sched = getWeeklySchedule();
    sched.push({ day, name, start, end });
    lsSet(LS.SCHEDULE, sched);
    renderScheduleList();

    $('#sched-name').value = '';
    $('#sched-start').value = '';
    $('#sched-end').value = '';
  }

  // ── Error helpers ──────────────────────────────────────
  function showError(id, msg) {
    const el = $(`#${id}`);
    el.textContent = msg;
    el.classList.add('show');
  }

  function hideError(id) {
    $(`#${id}`).classList.remove('show');
  }

  // ── Navigation Wiring ──────────────────────────────────
  function wireNav() {
    // Block view buttons
    $('#btn-done').onclick = advanceBlock;
    $('#btn-see-day').onclick = showDayView;
    $('#btn-settings-block').onclick = initSettings;

    // Day view
    $('#btn-back-block').onclick = showBlockView;
    $('#btn-settings-day').onclick = initSettings;

    // Settings back
    $('#btn-settings-back').onclick = () => {
      if (blocks.length > 0 && lsGet(LS.TODAY_DATE, '') === todayStr()) {
        showBlockView();
      } else {
        initBuild();
      }
    };

    // Build screen settings
    $('#btn-settings-build').onclick = initSettings;

    // Banner dismiss
    $('#banner').onclick = () => $('#banner').classList.remove('show');
  }

  // ── Request Notification Permission ────────────────────
  function requestNotifPermission() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  // ── Service Worker ─────────────────────────────────────
  function registerSW() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // ── Init ───────────────────────────────────────────────
  function init() {
    registerSW();
    wireNav();
    requestNotifPermission();

    if (needsSetup()) {
      show(screenSetup);
      initSetup();
    } else {
      initBuild();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

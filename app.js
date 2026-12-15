(function () {
  'use strict';

  const H = window.QuranForMeHabit;
  const STORAGE_KEY = 'quranforme_state_v1';
  const LEGACY_STORAGE_KEY = 'quranly_web_state_v1';
  const SURAH_LIST_CACHE_KEY = 'quranforme_surah_list_v1';
  const OFFLINE_CACHE_NAME = 'quranforme-v5';
  const API_BASE = 'https://api.alquran.cloud/v1';
  const QURAN_COM_API = 'https://api.quran.com/api/v4';
  const RING_CIRCUMFERENCE = 2 * Math.PI * 58; // r=58 in index.html

  const RECITER_LABELS = {
    'ar.alafasy': 'Mishary Alafasy',
    'ar.husary': 'Mahmoud Al-Husary',
    'ar.abdulbasitmurattal': 'Abdul Basit',
    'ar.minshawi': 'Al-Minshawi',
    'ar.mahermuaiqly': 'Maher Al Muaiqly',
  };

  let state = loadState();
  let activeView = 'home';
  let surahList = [];
  let currentSurahData = null;
  const surahCache = new Map();
  const wbwCache = new Map(); // surahNum -> Map(ayahNum -> words[])

  // Audio state
  const audio = new Audio();
  audio.setAttribute('playsinline', '');
  audio.preload = 'none';
  let playingIndex = -1;
  let isAudioPlaying = false;

  // Wake Lock & reading timer
  let wakeLock = null;
  let readingTimerId = null;

  // Offline download cancellation flag
  let offlineDownloading = false;
  let offlineCancelRequested = false;

  // Note modal target
  let noteTarget = null;

  // PWA install prompt
  let deferredInstallPrompt = null;

  const $ = (id) => document.getElementById(id);

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (raw) return H.mergeWithDefaults(JSON.parse(raw));
    } catch {
      // fall through to default state
    }
    const fresh = H.createDefaultState();
    // Respect OS dark mode (iOS, macOS, Windows, Linux) on first launch
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      fresh.settings.theme = 'dark';
    }
    return fresh;
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast('Storage full — export a JSON backup in Settings.');
    }
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function applyAppearance() {
    const isDark = state.settings.theme === 'dark';
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    $('theme-icon').textContent = isDark ? '☀️' : '🌙';
    const metaTheme = $('meta-theme-color');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0D1514' : '#FAF8F3');
    document.documentElement.style.setProperty('--arabic-size', `${state.settings.arabicSize}px`);
    document.documentElement.style.setProperty('--text-size', `${state.settings.textSize}px`);
  }

  // Wake Lock (keeps mobile screen awake while reading)
  async function syncWakeLock() {
    if (!('wakeLock' in navigator)) return;
    if (activeView === 'read' && document.visibilityState === 'visible') {
      if (!wakeLock) {
        try {
          wakeLock = await navigator.wakeLock.request('screen');
          wakeLock.addEventListener('release', () => {
            wakeLock = null;
          });
        } catch {
          // Ignore unsupported / battery-saver rejections
        }
      }
    } else if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  // Active reading timer (ticks every 10s while Read view is visible)
  function startReadingTimer() {
    if (readingTimerId) return;
    readingTimerId = setInterval(() => {
      if (activeView === 'read' && document.visibilityState === 'visible') {
        state = H.recordReadingTime(state, 10, H.getLocalDateKey());
        saveState();
        updateSessionProgressStrip();
      }
    }, 10000);
  }

  function getStreaks(todayKey = H.getLocalDateKey()) {
    return H.computeStreaks(state.dailyLog, state.settings.dailyGoal, todayKey, {
      freezeEnabled: state.settings.streakFreezeEnabled !== false,
    });
  }

  // Navigation
  function switchView(viewName) {
    activeView = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === viewName);
    });
    const target = $(`view-${viewName}`);
    if (target) target.classList.add('active');

    if (viewName === 'home') renderHome();
    if (viewName === 'read') ensureSurahLoaded(state.position.surah);
    if (viewName === 'surahs') {
      renderSurahList($('surah-search').value);
      renderSavedList();
    }
    if (viewName === 'stats') renderStats();
    if (viewName === 'settings') syncSettingsUI();

    syncWakeLock();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // API: Surah list
  async function loadSurahList() {
    try {
      const cached = localStorage.getItem(SURAH_LIST_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length === 114) {
          surahList = parsed;
          renderHome();
          return;
        }
      }
    } catch {
      // ignore corrupted cache
    }

    try {
      const res = await fetch(`${API_BASE}/surah`);
      if (!res.ok) throw new Error('Failed to load surah list');
      const json = await res.json();
      if (Array.isArray(json.data)) {
        surahList = json.data;
        try {
          localStorage.setItem(SURAH_LIST_CACHE_KEY, JSON.stringify(surahList));
        } catch {
          // ignore quota error
        }
        renderHome();
        renderSurahList($('surah-search').value);
      }
    } catch {
      // Non-fatal: app still works for surahs already cached
    }
  }

  function getSurahMeta(surahNum) {
    return (
      surahList.find((s) => s.number === surahNum) || {
        number: surahNum,
        englishName: `Surah ${surahNum}`,
        name: '',
        numberOfAyahs: 7,
      }
    );
  }

  function stripLeadingBismillah(surahNum, ayahNum, text) {
    if (surahNum === 1 || surahNum === 9 || ayahNum !== 1) return text;
    const prefix = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ';
    if (text.startsWith(prefix)) {
      return text.slice(prefix.length).trim();
    }
    return text;
  }

  function buildSurahUrl(surahNum, translation, reciter) {
    const editions = `quran-uthmani,en.transliteration,${encodeURIComponent(translation)},${encodeURIComponent(reciter)}`;
    return `${API_BASE}/surah/${surahNum}/editions/${editions}`;
  }

  async function fetchSurah(surahNum) {
    const { translation, reciter } = state.settings;
    const cacheKey = `${surahNum}|${translation}|${reciter}`;
    if (surahCache.has(cacheKey)) return surahCache.get(cacheKey);

    const res = await fetch(buildSurahUrl(surahNum, translation, reciter));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json.data) || json.data.length < 4) {
      throw new Error('Unexpected API response');
    }

    const [arEd, trLitEd, trEd, audioEd] = json.data;
    const ayahs = arEd.ayahs.map((a, idx) => ({
      numberInSurah: a.numberInSurah,
      arabic: stripLeadingBismillah(surahNum, a.numberInSurah, a.text),
      translit: trLitEd.ayahs[idx]?.text || '',
      translation: trEd.ayahs[idx]?.text || '',
      audio: audioEd.ayahs[idx]?.audio || '',
      page: a.page,
      juz: a.juz,
    }));

    const surahObj = {
      number: arEd.number,
      englishName: arEd.englishName,
      name: arEd.name,
      numberOfAyahs: arEd.numberOfAyahs,
      ayahs,
    };

    surahCache.set(cacheKey, surahObj);
    return surahObj;
  }

  // Word-by-word fetch via Quran.com v4 public API
  async function fetchWordByWord(surahNum) {
    if (wbwCache.has(surahNum)) return wbwCache.get(surahNum);
    const url = `${QURAN_COM_API}/verses/by_chapter/${surahNum}?words=true&word_fields=text_uthmani&per_page=300`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const map = new Map();
    for (const verse of json.verses || []) {
      const ayahNum = Number(String(verse.verse_key || '').split(':')[1]);
      const words = (verse.words || [])
        .filter((w) => w.char_type_name === 'word')
        .map((w) => ({
          arabic: w.text_uthmani || w.text || '',
          translit: w.transliteration?.text || '',
          translation: w.translation?.text || '',
        }));
      if (ayahNum) map.set(ayahNum, words);
    }
    wbwCache.set(surahNum, map);
    return map;
  }

  async function ensureSurahLoaded(surahNum) {
    const banner = $('reader-status');
    const needFetch =
      !currentSurahData ||
      currentSurahData.number !== surahNum ||
      currentSurahData._translation !== state.settings.translation ||
      currentSurahData._reciter !== state.settings.reciter;

    if (!needFetch) {
      renderReader();
      return;
    }

    banner.textContent = `Loading Surah ${surahNum}...`;
    banner.classList.remove('hidden');

    try {
      const data = await fetchSurah(surahNum);
      data._translation = state.settings.translation;
      data._reciter = state.settings.reciter;
      currentSurahData = data;
      if (state.position.ayah < 1 || state.position.ayah > data.ayahs.length) {
        state.position.ayah = 1;
        saveState();
      }
      banner.classList.add('hidden');
      renderReader();
    } catch {
      banner.textContent = 'Could not load surah. Check internet or download offline pack in Settings.';
      banner.classList.remove('hidden');
    }
  }

  // Render: Home
  function renderHome() {
    const todayKey = H.getLocalDateKey();
    const todayEntry = state.dailyLog[todayKey] || { ayahs: 0, hasanat: 0, seconds: 0 };
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 10);
    const streaks = getStreaks(todayKey);

    $('header-streak-count').textContent = streaks.current;
    $('header-freeze-icon').classList.toggle('hidden', streaks.freezesUsed === 0);

    const dateStr = new Date().toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
    });
    $('greeting-date').textContent = `Assalamu Alaikum • ${dateStr}`;
    const name = state.profile.name.trim();
    $('greeting-name').textContent = name ? `Welcome back, ${name}` : "Ready for today's verses?";

    // Smart goal nudge
    const nudge = H.getGoalNudge(state, todayKey);
    const nudgeCard = $('goal-nudge-card');
    if (nudge) {
      nudgeCard.classList.remove('hidden');
      $('nudge-title').textContent = `${nudge.currentStreak}-day streak! Ready to level up?`;
      $('nudge-desc').textContent = `Bump your daily goal from ${nudge.currentGoal} to ${nudge.suggestedGoal} ayahs/day?`;
    } else {
      nudgeCard.classList.add('hidden');
    }

    // Progress ring
    const ratio = Math.min(1, todayEntry.ayahs / goal);
    const offset = RING_CIRCUMFERENCE * (1 - ratio);
    $('goal-ring-fill').style.strokeDashoffset = offset.toFixed(2);
    $('today-count').textContent = todayEntry.ayahs;
    $('today-goal-label').textContent = `of ${goal} ayahs`;

    const remaining = Math.max(0, goal - todayEntry.ayahs);
    if (remaining === 0) {
      $('hero-status').textContent = 'MashaAllah! Daily goal complete';
      $('btn-start-session').textContent = 'Keep Reading';
    } else if (todayEntry.ayahs > 0) {
      $('hero-status').textContent = `${remaining} more ${remaining === 1 ? 'ayah' : 'ayahs'} to hit today's goal`;
      $('btn-start-session').textContent = 'Continue Session';
    } else {
      $('hero-status').textContent = 'Build your daily Quran habit';
      $('btn-start-session').textContent = "Start Today's Session";
    }

    const meta = getSurahMeta(state.position.surah);
    $('hero-resume').textContent = `Surah ${meta.englishName} • Ayah ${state.position.ayah}`;

    $('home-streak').textContent = `${streaks.current} ${streaks.current === 1 ? 'day' : 'days'}`;
    $('home-best-streak').textContent = `${streaks.best} ${streaks.best === 1 ? 'day' : 'days'}`;
    $('home-hasanat').textContent = state.stats.totalHasanat.toLocaleString();
    $('home-today-time').textContent = H.formatDuration(todayEntry.seconds || 0);

    const miniEl = $('home-mini-heatmap');
    const cells = H.getHeatmapData(state.dailyLog, goal, 14, todayKey);
    miniEl.innerHTML = '';
    for (const c of cells) {
      const wrap = document.createElement('div');
      wrap.className = 'mini-day';
      wrap.title = `${c.dateKey}: ${c.ayahs} ayahs`;
      const box = document.createElement('div');
      box.className = `hm-cell level-${c.level}`;
      const lbl = document.createElement('span');
      lbl.textContent = c.dateKey.slice(8);
      wrap.append(box, lbl);
      miniEl.appendChild(wrap);
    }
  }

  function updateSessionProgressStrip() {
    const todayKey = H.getLocalDateKey();
    const todayEntry = state.dailyLog[todayKey] || { ayahs: 0, hasanat: 0, seconds: 0 };
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 10);
    const pct = Math.min(100, (todayEntry.ayahs / goal) * 100);

    $('session-progress-text').textContent = `Today: ${todayEntry.ayahs} / ${goal} ayahs`;
    $('session-hasanat-text').textContent = `+${todayEntry.hasanat.toLocaleString()} hasanat • ${H.formatDuration(todayEntry.seconds || 0)}`;
    $('session-linear-fill').style.width = `${pct}%`;
  }

  // Render: Reader
  function renderReader() {
    if (!currentSurahData) return;

    const todayKey = H.getLocalDateKey();
    const todayEntry = state.dailyLog[todayKey] || { ayahs: 0, hasanat: 0, seconds: 0, keys: [] };

    $('reader-surah-title').textContent = `${currentSurahData.number}. ${currentSurahData.englishName}`;
    updateSessionProgressStrip();

    const s = state.settings;
    syncChip('chip-translit', s.showTranslit);
    syncChip('chip-translation', s.showTranslation);
    syncChip('chip-wbw', s.showWordByWord);
    syncChip('chip-loop', s.loopAyah);
    syncChip('chip-autonext', s.autoNext);

    $('mode-focus-btn').classList.toggle('active', s.readerMode === 'focus');
    $('mode-scroll-btn').classList.toggle('active', s.readerMode === 'scroll');

    const showBismillah = currentSurahData.number !== 1 && currentSurahData.number !== 9;

    if (s.readerMode === 'focus') {
      $('focus-reader-container').classList.remove('hidden');
      $('scroll-reader-container').classList.add('hidden');
      $('focus-bismillah').classList.toggle('hidden', !(showBismillah && state.position.ayah === 1));
      renderFocusCard(todayEntry);
    } else {
      $('focus-reader-container').classList.add('hidden');
      $('scroll-reader-container').classList.remove('hidden');
      $('scroll-bismillah').classList.toggle('hidden', !showBismillah);
      renderScrollList(todayEntry);
    }

    const streaks = getStreaks(todayKey);
    $('header-streak-count').textContent = streaks.current;
    $('header-freeze-icon').classList.toggle('hidden', streaks.freezesUsed === 0);
  }

  function syncChip(id, active) {
    const el = $(id);
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', String(active));
  }

  function renderFocusCard(todayEntry) {
    const idx = Math.max(0, Math.min(currentSurahData.ayahs.length - 1, state.position.ayah - 1));
    const ayah = currentSurahData.ayahs[idx];
    const ayahKey = `${currentSurahData.number}:${ayah.numberInSurah}`;
    const alreadyRead = Array.isArray(todayEntry.keys) && todayEntry.keys.includes(ayahKey);
    const isBookmarked = Boolean(state.bookmarks[ayahKey]);
    const note = state.notes[ayahKey];

    $('focus-ayah-badge').textContent = ayahKey;
    $('focus-ayah-page').textContent = `Juz ${ayah.juz} • Page ${ayah.page}`;
    $('focus-arabic').textContent = ayah.arabic;

    const bmBtn = $('focus-bookmark-btn');
    bmBtn.textContent = isBookmarked ? '★' : '☆';
    bmBtn.classList.toggle('bookmarked', isBookmarked);

    const translitEl = $('focus-translit');
    translitEl.textContent = ayah.translit;
    translitEl.classList.toggle('hidden', !state.settings.showTranslit);

    const transEl = $('focus-translation');
    transEl.textContent = ayah.translation;
    transEl.classList.toggle('hidden', !state.settings.showTranslation);

    const notePreview = $('focus-note-preview');
    if (note && note.text) {
      notePreview.textContent = `📝 ${note.text}`;
      notePreview.classList.remove('hidden');
    } else {
      notePreview.classList.add('hidden');
    }

    renderFocusWordByWord(currentSurahData.number, ayah.numberInSurah);

    $('focus-play-btn').textContent = isAudioPlaying && playingIndex === idx ? '⏸' : '▶';
    $('btn-mark-next').textContent = alreadyRead ? 'Next Ayah →' : 'Mark Read & Next →';
  }

  async function renderFocusWordByWord(surahNum, ayahNum) {
    const container = $('focus-wbw');
    if (!state.settings.showWordByWord) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    container.classList.remove('hidden');
    container.innerHTML = '<span class="muted-note">Loading word-by-word...</span>';

    try {
      const map = await fetchWordByWord(surahNum);
      // Guard against fast navigation while fetch was in flight
      if (!currentSurahData || currentSurahData.number !== surahNum || state.position.ayah !== ayahNum) return;

      const words = map.get(ayahNum) || [];
      container.innerHTML = '';
      if (words.length === 0) {
        container.innerHTML = '<span class="muted-note">Word-by-word unavailable for this ayah.</span>';
        return;
      }

      for (const w of words) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'wbw-tile';
        const arSpan = document.createElement('span');
        arSpan.className = 'wbw-ar';
        arSpan.lang = 'ar';
        arSpan.textContent = w.arabic;

        const tlSpan = document.createElement('span');
        tlSpan.className = 'wbw-tl';
        tlSpan.textContent = w.translit;

        const enSpan = document.createElement('span');
        enSpan.className = 'wbw-en';
        enSpan.textContent = w.translation;

        tile.append(arSpan, tlSpan, enSpan);
        tile.addEventListener('click', () => {
          container.querySelectorAll('.wbw-tile.active').forEach((t) => t.classList.remove('active'));
          tile.classList.add('active');
        });
        container.appendChild(tile);
      }
    } catch {
      container.innerHTML = '<span class="muted-note">Word-by-word requires internet on first load.</span>';
    }
  }

  function renderScrollList(todayEntry) {
    const listEl = $('scroll-ayah-list');
    listEl.innerHTML = '';
    const keys = new Set(todayEntry.keys || []);

    currentSurahData.ayahs.forEach((ayah, idx) => {
      const ayahKey = `${currentSurahData.number}:${ayah.numberInSurah}`;
      const isRead = keys.has(ayahKey);
      const isBookmarked = Boolean(state.bookmarks[ayahKey]);
      const note = state.notes[ayahKey];

      const card = document.createElement('article');
      card.className = 'scroll-ayah-card';
      if (isRead) card.classList.add('is-read');
      if (isAudioPlaying && playingIndex === idx) card.classList.add('is-playing');
      card.dataset.index = idx;

      const metaRow = document.createElement('div');
      metaRow.className = 'ayah-meta-row';
      const badgeSpan = document.createElement('span');
      badgeSpan.className = 'ayah-badge';
      badgeSpan.textContent = ayahKey;

      const pageSpan = document.createElement('span');
      pageSpan.className = 'ayah-page-info';
      pageSpan.textContent = `Juz ${ayah.juz} • Page ${ayah.page}`;

      metaRow.append(badgeSpan, pageSpan);

      const bmBtn = document.createElement('button');
      bmBtn.type = 'button';
      bmBtn.className = `icon-btn small${isBookmarked ? ' bookmarked' : ''}`;
      bmBtn.textContent = isBookmarked ? '★' : '☆';
      bmBtn.setAttribute('aria-label', 'Bookmark ayah');
      bmBtn.addEventListener('click', () => handleToggleBookmark(idx));

      const noteBtn = document.createElement('button');
      noteBtn.type = 'button';
      noteBtn.className = 'icon-btn small';
      noteBtn.textContent = '📝';
      noteBtn.setAttribute('aria-label', 'Add note');
      noteBtn.addEventListener('click', () => openNoteModal(idx));

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'icon-btn small';
      playBtn.textContent = isAudioPlaying && playingIndex === idx ? '⏸' : '▶';
      playBtn.setAttribute('aria-label', `Play ayah ${ayah.numberInSurah}`);
      playBtn.addEventListener('click', () => togglePlayAyah(idx));

      metaRow.append(bmBtn, noteBtn, playBtn);

      const ar = document.createElement('p');
      ar.className = 'arabic-text';
      ar.dir = 'rtl';
      ar.lang = 'ar';
      ar.textContent = ayah.arabic;

      card.append(metaRow, ar);

      if (state.settings.showTranslit) {
        const tl = document.createElement('p');
        tl.className = 'translit-text';
        tl.textContent = ayah.translit;
        card.appendChild(tl);
      }

      if (state.settings.showTranslation) {
        const tr = document.createElement('p');
        tr.className = 'translation-text';
        tr.textContent = ayah.translation;
        card.appendChild(tr);
      }

      if (note && note.text) {
        const np = document.createElement('div');
        np.className = 'note-preview';
        np.textContent = `📝 ${note.text}`;
        np.addEventListener('click', () => openNoteModal(idx));
        card.appendChild(np);
      }

      const actions = document.createElement('div');
      actions.className = 'scroll-ayah-actions';
      const markBtn = document.createElement('button');
      markBtn.type = 'button';
      markBtn.className = isRead ? 'chip active' : 'chip';
      markBtn.textContent = isRead ? '✓ Read Today' : 'Mark Read';
      markBtn.addEventListener('click', () => {
        markAyahRead(idx);
        state.position.ayah = ayah.numberInSurah;
        saveState();
        renderReader();
      });
      actions.appendChild(markBtn);
      card.appendChild(actions);

      listEl.appendChild(card);
    });
  }

  function handleToggleBookmark(idx) {
    if (!currentSurahData || !currentSurahData.ayahs[idx]) return;
    const ayah = currentSurahData.ayahs[idx];
    const res = H.toggleBookmark(state, {
      surah: currentSurahData.number,
      ayah: ayah.numberInSurah,
      surahName: currentSurahData.englishName,
      arabic: ayah.arabic,
      translation: ayah.translation,
    });
    state = res.state;
    saveState();
    showToast(res.saved ? 'Ayah bookmarked ★' : 'Bookmark removed');
    renderReader();
  }

  function openNoteModal(idx) {
    if (!currentSurahData || !currentSurahData.ayahs[idx]) return;
    const ayah = currentSurahData.ayahs[idx];
    const key = `${currentSurahData.number}:${ayah.numberInSurah}`;
    noteTarget = {
      surah: currentSurahData.number,
      ayah: ayah.numberInSurah,
      surahName: currentSurahData.englishName,
    };
    $('note-modal-ref').textContent = `${currentSurahData.englishName} (${key})`;
    $('note-textarea').value = state.notes[key]?.text || '';
    $('note-modal').classList.remove('hidden');
    $('note-textarea').focus();
  }

  function markAyahRead(idx) {
    if (!currentSurahData) return;
    const ayah = currentSurahData.ayahs[idx];
    if (!ayah) return;

    const result = H.recordAyahRead(state, {
      surah: currentSurahData.number,
      ayah: ayah.numberInSurah,
      text: ayah.arabic,
      dateKey: H.getLocalDateKey(),
    });

    state = result.state;
    saveState();

    if (result.goalJustHit) {
      showToast('MashaAllah! Daily goal complete! 🔥');
    }
  }

  async function advanceAyah(delta) {
    if (!currentSurahData) return;
    const nextAyah = state.position.ayah + delta;

    if (nextAyah >= 1 && nextAyah <= currentSurahData.ayahs.length) {
      state.position.ayah = nextAyah;
      saveState();
      renderReader();
      return;
    }

    if (delta > 0 && currentSurahData.number < 114) {
      state.position.surah = currentSurahData.number + 1;
      state.position.ayah = 1;
      saveState();
      stopAudio();
      await ensureSurahLoaded(state.position.surah);
      showToast(`Starting Surah ${currentSurahData.englishName}`);
    } else if (delta < 0 && currentSurahData.number > 1) {
      state.position.surah = currentSurahData.number - 1;
      state.position.ayah = 1;
      saveState();
      stopAudio();
      await ensureSurahLoaded(state.position.surah);
    }
  }

  // Audio playback
  function togglePlayAyah(idx) {
    if (!currentSurahData || !currentSurahData.ayahs[idx]) return;
    const ayah = currentSurahData.ayahs[idx];

    if (playingIndex === idx && isAudioPlaying) {
      audio.pause();
      isAudioPlaying = false;
      updateAudioUI();
      renderReader();
      return;
    }

    if (!ayah.audio) {
      showToast('Audio unavailable for this ayah.');
      return;
    }

    playingIndex = idx;
    audio.src = ayah.audio;
    audio.play().then(() => {
      isAudioPlaying = true;
      updateAudioUI();
      renderReader();
    }).catch(() => {
      isAudioPlaying = false;
      showToast('Could not play audio. Check connection.');
      updateAudioUI();
    });
  }

  function stopAudio() {
    audio.pause();
    audio.removeAttribute('src');
    isAudioPlaying = false;
    playingIndex = -1;
    $('audio-bar').classList.add('hidden');
    renderReader();
  }

  function updateAudioUI() {
    const bar = $('audio-bar');
    if (playingIndex < 0 || !currentSurahData) {
      bar.classList.add('hidden');
      return;
    }
    const ayah = currentSurahData.ayahs[playingIndex];
    bar.classList.remove('hidden');
    $('audio-toggle-btn').textContent = isAudioPlaying ? '⏸' : '▶';
    $('audio-title').textContent = `${currentSurahData.englishName} ${currentSurahData.number}:${ayah.numberInSurah}`;
    $('audio-reciter-name').textContent = RECITER_LABELS[state.settings.reciter] || state.settings.reciter;
  }

  audio.addEventListener('ended', async () => {
    if (!currentSurahData || playingIndex < 0) return;

    if (state.settings.loopAyah) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }

    if (state.settings.readerMode === 'focus') {
      markAyahRead(playingIndex);
    }

    if (state.settings.autoNext) {
      const nextIdx = playingIndex + 1;
      if (nextIdx < currentSurahData.ayahs.length) {
        state.position.ayah = currentSurahData.ayahs[nextIdx].numberInSurah;
        saveState();
        togglePlayAyah(nextIdx);
        return;
      }
    }

    isAudioPlaying = false;
    updateAudioUI();
    renderReader();
  });

  // Render: Surahs & Saved
  function renderSurahList(query = '') {
    const listEl = $('surah-list');
    listEl.innerHTML = '';

    if (surahList.length === 0) {
      listEl.innerHTML = '<p class="muted-note">Loading surahs...</p>';
      return;
    }

    const q = query.trim().toLowerCase();
    const filtered = surahList.filter(
      (s) =>
        !q ||
        String(s.number) === q ||
        s.englishName.toLowerCase().includes(q) ||
        s.englishNameTranslation.toLowerCase().includes(q)
    );

    for (const s of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'surah-item';
      const numSpan = document.createElement('span');
      numSpan.className = 'surah-num';
      numSpan.textContent = s.number;

      const metaDiv = document.createElement('div');
      metaDiv.className = 'surah-meta';
      const enDiv = document.createElement('div');
      enDiv.className = 'surah-en';
      enDiv.textContent = s.englishName;
      const subDiv = document.createElement('div');
      subDiv.className = 'surah-sub';
      subDiv.textContent = `${s.englishNameTranslation} • ${s.numberOfAyahs} ayahs`;
      metaDiv.append(enDiv, subDiv);

      const arSpan = document.createElement('span');
      arSpan.className = 'surah-ar';
      arSpan.dir = 'rtl';
      arSpan.lang = 'ar';
      arSpan.textContent = s.name;

      btn.append(numSpan, metaDiv, arSpan);
      btn.addEventListener('click', () => {
        stopAudio();
        state.position.surah = s.number;
        state.position.ayah = 1;
        saveState();
        switchView('read');
      });
      listEl.appendChild(btn);
    }
  }

  function renderSavedList() {
    const el = $('saved-list');
    el.innerHTML = '';

    const allKeys = new Set([
      ...Object.keys(state.bookmarks || {}),
      ...Object.keys(state.notes || {}),
    ]);

    if (allKeys.size === 0) {
      el.innerHTML = '<p class="muted-note">No bookmarks or reflection notes yet. Tap ☆ or 📝 on any ayah while reading.</p>';
      return;
    }

    for (const key of Array.from(allKeys).reverse()) {
      const bm = state.bookmarks[key];
      const note = state.notes[key];
      const surah = bm?.surah || note?.surah;
      const ayah = bm?.ayah || note?.ayah;
      const surahName = bm?.surahName || note?.surahName || `Surah ${surah}`;

      const card = document.createElement('div');
      card.className = 'saved-card';

      const head = document.createElement('div');
      head.className = 'saved-card-head';
      const savedBadge = document.createElement('span');
      savedBadge.className = 'ayah-badge';
      savedBadge.textContent = `${surahName} ${key}${bm ? ' ★' : ''}`;
      head.appendChild(savedBadge);

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'link-btn';
      openBtn.textContent = 'Open →';
      openBtn.addEventListener('click', () => {
        stopAudio();
        state.position.surah = surah;
        state.position.ayah = ayah;
        saveState();
        switchView('read');
      });
      head.appendChild(openBtn);
      card.appendChild(head);

      if (bm?.arabic) {
        const ar = document.createElement('p');
        ar.className = 'arabic-text';
        ar.dir = 'rtl';
        ar.lang = 'ar';
        ar.style.fontSize = '1.35rem';
        ar.textContent = bm.arabic;
        card.appendChild(ar);
      }

      if (bm?.translation) {
        const tr = document.createElement('p');
        tr.className = 'muted-note';
        tr.textContent = bm.translation;
        card.appendChild(tr);
      }

      if (note?.text) {
        const np = document.createElement('div');
        np.className = 'note-preview';
        np.textContent = `📝 ${note.text}`;
        card.appendChild(np);
      }

      el.appendChild(card);
    }
  }

  // Render: Stats
  function renderStats() {
    const todayKey = H.getLocalDateKey();
    const goal = Math.max(1, Number(state.settings.dailyGoal) || 10);
    const streaks = getStreaks(todayKey);
    const pct = H.getQuranCompletionPct(state.uniqueAyahs);

    $('stats-streak').textContent = `${streaks.current} ${streaks.current === 1 ? 'day' : 'days'}`;
    $('stats-best-streak').textContent = `${streaks.best} ${streaks.best === 1 ? 'day' : 'days'}`;
    $('stats-total-ayahs').textContent = state.stats.totalAyahs.toLocaleString();
    $('stats-hasanat').textContent = state.stats.totalHasanat.toLocaleString();
    $('stats-reading-time').textContent = H.formatDuration(state.stats.totalSeconds || 0);
    $('stats-quran-pct').textContent = `${pct.toFixed(2)}%`;
    $('heatmap-legend-text').textContent = `Daily goal: ${goal}`;

    const freezeText = state.settings.streakFreezeEnabled !== false
      ? streaks.freezesUsed > 0
        ? `❄️ Streak freeze protected ${streaks.freezesUsed} missed ${streaks.freezesUsed === 1 ? 'day' : 'days'} in your current streak.`
        : '❄️ Weekly streak freeze enabled (1 missed day/week protected).'
      : 'Streak freeze is turned off in Settings.';
    $('stats-freeze-status').textContent = freezeText;

    const hmEl = $('stats-heatmap');
    hmEl.innerHTML = '';
    const cells = H.getHeatmapData(state.dailyLog, goal, 84, todayKey);
    for (const c of cells) {
      const div = document.createElement('div');
      div.className = `hm-cell level-${c.level}`;
      div.title = `${c.dateKey}: ${c.ayahs} ayahs`;
      hmEl.appendChild(div);
    }

    const logEl = $('recent-log-list');
    logEl.innerHTML = '';
    const entries = Object.entries(state.dailyLog)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 14);

    if (entries.length === 0) {
      logEl.innerHTML = '<p class="muted-note">No reading sessions logged yet. Read your first ayah today!</p>';
      return;
    }

    for (const [dateKey, entry] of entries) {
      const row = document.createElement('div');
      row.className = 'log-row';
      const hit = entry.ayahs >= goal;
      const timePart = entry.seconds ? ` • ${H.formatDuration(entry.seconds)}` : '';
      const dateSpan = document.createElement('span');
      dateSpan.textContent = dateKey;

      const summarySpan = document.createElement('span');
      if (hit) summarySpan.className = 'log-badge-hit';
      summarySpan.textContent = `${entry.ayahs} ayahs${timePart} • +${(entry.hasanat || 0).toLocaleString()}${hit ? ' ✓' : ''}`;

      row.append(dateSpan, summarySpan);
      logEl.appendChild(row);
    }
  }

  // Offline Download (batches of 4 surahs into CacheStorage)
  async function downloadAllSurahsOffline() {
    if (!('caches' in window)) {
      showToast('Offline cache requires HTTPS or localhost.');
      return;
    }

    if (offlineDownloading) {
      offlineCancelRequested = true;
      return;
    }

    offlineDownloading = true;
    offlineCancelRequested = false;
    const btn = $('btn-download-offline');
    const wrap = $('offline-progress-wrap');
    const fill = $('offline-progress-fill');
    const status = $('offline-status-text');

    btn.textContent = 'Cancel Download';
    wrap.classList.remove('hidden');

    const { translation, reciter } = state.settings;
    let done = 0;
    let failed = 0;

    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const batchSize = 4;

      for (let start = 1; start <= 114; start += batchSize) {
        if (offlineCancelRequested) break;
        const batch = [];
        for (let s = start; s < start + batchSize && s <= 114; s += 1) {
          const url = buildSurahUrl(s, translation, reciter);
          batch.push(
            cache.match(url).then((existing) => {
              if (existing) {
                done += 1;
                return;
              }
              return fetch(url)
                .then((res) => {
                  if (res.ok) return cache.put(url, res).then(() => { done += 1; });
                  failed += 1;
                })
                .catch(() => { failed += 1; });
            })
          );
        }
        await Promise.all(batch);
        const pct = Math.round(((done + failed) / 114) * 100);
        fill.style.width = `${pct}%`;
        status.textContent = `Cached ${done} / 114 surahs${failed ? ` (${failed} failed)` : ''}...`;
      }

      if (offlineCancelRequested) {
        status.textContent = `Paused at ${done} / 114 surahs cached.`;
      } else {
        status.textContent = `Ready offline: ${done} / 114 surahs cached!`;
        showToast(`Offline pack ready (${done}/114 surahs)`);
      }
    } catch {
      status.textContent = 'Offline download failed. Check connection.';
    } finally {
      offlineDownloading = false;
      btn.textContent = 'Download All 114 Surahs';
    }
  }

  // Settings UI sync
  function syncSettingsUI() {
    $('setting-name').value = state.profile.name;
    $('setting-goal').value = state.settings.dailyGoal;
    $('setting-freeze').checked = state.settings.streakFreezeEnabled !== false;
    $('setting-reminder-time').value = state.settings.reminderTime || '07:30';
    $('setting-translation').value = state.settings.translation;
    $('setting-reciter').value = state.settings.reciter;
    $('setting-arabic-size').value = state.settings.arabicSize;
    $('arabic-size-val').textContent = state.settings.arabicSize;
    $('setting-text-size').value = state.settings.textSize;
    $('text-size-val').textContent = state.settings.textSize;
  }

  // Touch swipe on Focus card
  function bindSwipeGestures() {
    const card = $('focus-card');
    let startX = 0;
    let startY = 0;

    card.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });

    card.addEventListener('touchend', (e) => {
      if (e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.2) return;

      if (dx < 0) {
        markAyahRead(Math.max(0, state.position.ayah - 1));
        advanceAyah(1);
      } else {
        advanceAyah(-1);
      }
    }, { passive: true });
  }

  // Desktop keyboard shortcuts in Read view & modal Escape
  function bindKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('note-modal').classList.contains('hidden')) {
        $('note-modal').classList.add('hidden');
        noteTarget = null;
        return;
      }
      if (activeView !== 'read') return;
      if (!$('note-modal').classList.contains('hidden')) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        markAyahRead(Math.max(0, state.position.ayah - 1));
        advanceAyah(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        advanceAyah(-1);
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlayAyah(Math.max(0, state.position.ayah - 1));
      }
    });
  }

  // Event bindings
  function bindEvents() {
    document.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', () => switchView(el.dataset.nav));
    });

    $('theme-toggle').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyAppearance();
    });

    $('btn-start-session').addEventListener('click', () => switchView('read'));

    // Smart goal nudge
    $('btn-accept-nudge').addEventListener('click', () => {
      const nudge = H.getGoalNudge(state, H.getLocalDateKey());
      if (!nudge) return;
      state.settings.dailyGoal = nudge.suggestedGoal;
      state.nudgeDismissedStreak = nudge.currentStreak;
      saveState();
      renderHome();
      showToast(`Daily goal updated to ${nudge.suggestedGoal} ayahs!`);
    });
    $('btn-dismiss-nudge').addEventListener('click', () => {
      const streaks = getStreaks();
      state.nudgeDismissedStreak = streaks.current;
      saveState();
      $('goal-nudge-card').classList.add('hidden');
    });

    // Reader toolbar
    $('reader-surah-btn').addEventListener('click', () => switchView('surahs'));
    $('mode-focus-btn').addEventListener('click', () => {
      state.settings.readerMode = 'focus';
      saveState();
      renderReader();
    });
    $('mode-scroll-btn').addEventListener('click', () => {
      state.settings.readerMode = 'scroll';
      saveState();
      renderReader();
    });

    // Display chips
    $('chip-translit').addEventListener('click', () => {
      state.settings.showTranslit = !state.settings.showTranslit;
      saveState();
      renderReader();
    });
    $('chip-translation').addEventListener('click', () => {
      state.settings.showTranslation = !state.settings.showTranslation;
      saveState();
      renderReader();
    });
    $('chip-wbw').addEventListener('click', () => {
      state.settings.showWordByWord = !state.settings.showWordByWord;
      saveState();
      renderReader();
    });
    $('chip-loop').addEventListener('click', () => {
      state.settings.loopAyah = !state.settings.loopAyah;
      saveState();
      renderReader();
    });
    $('chip-autonext').addEventListener('click', () => {
      state.settings.autoNext = !state.settings.autoNext;
      saveState();
      renderReader();
    });

    // Focus card controls
    $('focus-bookmark-btn').addEventListener('click', () => {
      handleToggleBookmark(Math.max(0, state.position.ayah - 1));
    });
    $('focus-note-btn').addEventListener('click', () => {
      openNoteModal(Math.max(0, state.position.ayah - 1));
    });
    $('focus-note-preview').addEventListener('click', () => {
      openNoteModal(Math.max(0, state.position.ayah - 1));
    });
    $('focus-play-btn').addEventListener('click', () => {
      togglePlayAyah(Math.max(0, state.position.ayah - 1));
    });
    $('btn-prev-ayah').addEventListener('click', () => advanceAyah(-1));
    $('btn-mark-next').addEventListener('click', () => {
      markAyahRead(Math.max(0, state.position.ayah - 1));
      advanceAyah(1);
    });

    // Note modal
    $('btn-note-cancel').addEventListener('click', () => {
      $('note-modal').classList.add('hidden');
      noteTarget = null;
    });
    $('btn-note-save').addEventListener('click', () => {
      if (!noteTarget) return;
      state = H.saveNote(state, {
        ...noteTarget,
        text: $('note-textarea').value,
      });
      saveState();
      $('note-modal').classList.add('hidden');
      noteTarget = null;
      showToast('Reflection note saved');
      renderReader();
    });

    // Audio bar controls
    $('audio-toggle-btn').addEventListener('click', () => {
      if (playingIndex >= 0) togglePlayAyah(playingIndex);
    });
    $('audio-stop-btn').addEventListener('click', stopAudio);

    // Surahs vs Saved toggle
    $('surahs-tab-all').addEventListener('click', () => {
      $('surahs-tab-all').classList.add('active');
      $('surahs-tab-saved').classList.remove('active');
      $('surahs-all-panel').classList.remove('hidden');
      $('surahs-saved-panel').classList.add('hidden');
    });
    $('surahs-tab-saved').addEventListener('click', () => {
      $('surahs-tab-saved').classList.add('active');
      $('surahs-tab-all').classList.remove('active');
      $('surahs-saved-panel').classList.remove('hidden');
      $('surahs-all-panel').classList.add('hidden');
      renderSavedList();
    });

    $('surah-search').addEventListener('input', (e) => renderSurahList(e.target.value));

    // Settings
    $('setting-name').addEventListener('input', (e) => {
      state.profile.name = e.target.value;
      saveState();
    });
    $('setting-goal').addEventListener('change', (e) => {
      const val = Math.max(1, Math.min(500, parseInt(e.target.value, 10) || 10));
      state.settings.dailyGoal = val;
      e.target.value = val;
      saveState();
      showToast(`Daily goal set to ${val} ayahs`);
    });
    document.querySelectorAll('.preset-goal').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.dataset.goal);
        state.settings.dailyGoal = val;
        $('setting-goal').value = val;
        saveState();
        showToast(`Daily goal set to ${val} ayahs`);
      });
    });
    $('setting-freeze').addEventListener('change', (e) => {
      state.settings.streakFreezeEnabled = e.target.checked;
      saveState();
      showToast(e.target.checked ? 'Weekly streak freeze enabled ❄️' : 'Streak freeze disabled');
    });
    $('setting-reminder-time').addEventListener('change', (e) => {
      state.settings.reminderTime = e.target.value || '07:30';
      saveState();
    });
    $('btn-download-ics').addEventListener('click', () => {
      const ics = H.buildReminderICS(state.settings.reminderTime, window.location.href);
      const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'quranforme-daily-reminder.ics';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Reminder .ics downloaded — open it to add to Calendar');
    });

    $('btn-download-offline').addEventListener('click', downloadAllSurahsOffline);
    $('btn-clear-offline').addEventListener('click', async () => {
      if (!('caches' in window)) return;
      await caches.delete(OFFLINE_CACHE_NAME);
      surahCache.clear();
      $('offline-progress-wrap').classList.add('hidden');
      showToast('Offline cache cleared');
    });

    $('setting-translation').addEventListener('change', (e) => {
      state.settings.translation = e.target.value;
      saveState();
      showToast('Translation updated');
    });
    $('setting-reciter').addEventListener('change', (e) => {
      state.settings.reciter = e.target.value;
      stopAudio();
      saveState();
      showToast('Reciter updated');
    });
    $('setting-arabic-size').addEventListener('input', (e) => {
      state.settings.arabicSize = Number(e.target.value);
      $('arabic-size-val').textContent = state.settings.arabicSize;
      applyAppearance();
      saveState();
    });
    $('setting-text-size').addEventListener('input', (e) => {
      state.settings.textSize = Number(e.target.value);
      $('text-size-val').textContent = state.settings.textSize;
      applyAppearance();
      saveState();
    });

    // Export / Import / Reset
    $('btn-export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `quranforme-backup-${H.getLocalDateKey()}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Backup exported');
    });

    $('input-import').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          state = H.validateBackup(String(reader.result));
          saveState();
          applyAppearance();
          syncSettingsUI();
          renderHome();
          showToast('Backup imported successfully');
        } catch (err) {
          showToast(err.message || 'Invalid backup file');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('btn-reset-data').addEventListener('click', () => {
      if (!confirm('Reset all streaks, reading history, bookmarks, and notes?')) return;
      stopAudio();
      state = H.createDefaultState();
      state.onboarded = true;
      saveState();
      applyAppearance();
      syncSettingsUI();
      renderHome();
      showToast('All progress reset');
    });

    // Onboarding modal
    let chosenGoal = 10;
    document.querySelectorAll('.onboard-goal').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.onboard-goal').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        chosenGoal = Number(btn.dataset.goal);
      });
    });
    $('btn-finish-onboard').addEventListener('click', () => {
      state.profile.name = $('onboard-name').value.trim();
      state.settings.dailyGoal = chosenGoal;
      state.onboarded = true;
      saveState();
      $('onboarding-modal').classList.add('hidden');
      renderHome();
    });

    // Install PWA buttons
    async function triggerInstallPrompt() {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      $('install-app-card').classList.add('hidden');
      $('btn-install-settings').classList.add('hidden');
      if (outcome === 'accepted') {
        showToast('Installing QuranForMe...');
      }
    }
    $('btn-install-app').addEventListener('click', triggerInstallPrompt);
    $('btn-install-settings').addEventListener('click', triggerInstallPrompt);
    $('btn-dismiss-install').addEventListener('click', () => {
      $('install-app-card').classList.add('hidden');
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      $('install-app-card').classList.remove('hidden');
      $('btn-install-settings').classList.remove('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      $('install-app-card').classList.add('hidden');
      $('btn-install-settings').classList.add('hidden');
      showToast('QuranForMe installed!');
    });

    // iOS / iPadOS Safari has no beforeinstallprompt — show Add to Home Screen guide when not installed
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (isIOS && !isStandalone) {
      $('install-app-title').textContent = 'Install on iPhone / iPad';
      $('install-app-desc').textContent = 'In Safari, tap Share (↑) → Add to Home Screen for fullscreen offline mode.';
      $('btn-install-app').classList.add('hidden');
      $('install-app-card').classList.remove('hidden');
    }

    document.addEventListener('visibilitychange', syncWakeLock);
    bindSwipeGestures();
    bindKeyboardShortcuts();
  }

  function init() {
    applyAppearance();
    bindEvents();
    startReadingTimer();
    renderHome();
    loadSurahList();

    // Support Android PWA launcher shortcuts (?view=read or ?view=stats)
    const params = new URLSearchParams(window.location.search);
    const initialView = params.get('view');
    if (initialView && ['home', 'read', 'surahs', 'stats', 'settings'].includes(initialView)) {
      switchView(initialView);
    }

    if (!state.onboarded) {
      $('onboarding-modal').classList.remove('hidden');
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.QuranForMeHabit = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TOTAL_QURAN_AYAHS = 6236;
  const HASANAT_PER_LETTER = 10;

  // Arabic base letters (excluding harakat/diacritics, tatweel, and spaces)
  const ARABIC_LETTER_RE = /[\u0621-\u063A\u0641-\u064A\u0671]/g;

  function createDefaultState() {
    return {
      version: 2,
      onboarded: false,
      profile: {
        name: '',
      },
      settings: {
        dailyGoal: 10,
        translation: 'en.sahih',
        reciter: 'ar.alafasy',
        showTranslit: true,
        showTranslation: true,
        showWordByWord: false,
        autoNext: true,
        loopAyah: false,
        streakFreezeEnabled: true,
        reminderTime: '07:30',
        readerMode: 'focus',
        arabicSize: 30,
        textSize: 15,
        theme: 'light',
      },
      position: {
        surah: 1,
        ayah: 1,
      },
      stats: {
        totalAyahs: 0,
        totalHasanat: 0,
        totalSeconds: 0,
      },
      nudgeDismissedStreak: 0,
      // Map of "surah:ayah" -> 1 for overall Quran completion %
      uniqueAyahs: {},
      // Map of "surah:ayah" -> { surah, ayah, surahName, arabic, translation, createdAt }
      bookmarks: {},
      // Map of "surah:ayah" -> { surah, ayah, surahName, text, updatedAt }
      notes: {},
      // Map of "YYYY-MM-DD" -> { ayahs: number, hasanat: number, seconds?: number, keys: string[] }
      dailyLog: {},
    };
  }

  function countArabicLetters(text) {
    if (!text || typeof text !== 'string') return 0;
    const matches = text.match(ARABIC_LETTER_RE);
    return matches ? matches.length : 0;
  }

  function getLocalDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function shiftDateKey(dateKey, deltaDays) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 12, 0, 0);
    dt.setDate(dt.getDate() + deltaDays);
    return getLocalDateKey(dt);
  }

  // Monday-based week identifier ("YYYY-MM-DD" of that week's Monday)
  function getWeekKey(dateKey) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 12, 0, 0);
    const day = dt.getDay(); // 0=Sun..6=Sat
    const diffToMonday = day === 0 ? -6 : 1 - day;
    dt.setDate(dt.getDate() + diffToMonday);
    return getLocalDateKey(dt);
  }

  function computeStreaks(dailyLog, dailyGoal, todayKey, options = {}) {
    const goal = Math.max(1, Number(dailyGoal) || 1);
    const freezeEnabled = options.freezeEnabled !== false;
    const log = dailyLog || {};

    const hitSet = new Set();
    for (const [key, entry] of Object.entries(log)) {
      if (entry && Number(entry.ayahs) >= goal) {
        hitSet.add(key);
      }
    }

    // Current streak: start from today if hit, else yesterday (allows reading later today).
    // With streak freeze enabled, 1 missed day per calendar week can bridge a single-day gap.
    let current = 0;
    let freezesUsed = 0;
    const usedWeeks = new Set();
    let cursor = hitSet.has(todayKey) ? todayKey : shiftDateKey(todayKey, -1);

    // If yesterday was missed too, allow freeze to bridge yesterday when 2 days ago was hit
    if (!hitSet.has(cursor) && freezeEnabled) {
      const twoDaysAgo = shiftDateKey(cursor, -1);
      const wk = getWeekKey(cursor);
      if (hitSet.has(twoDaysAgo) && !usedWeeks.has(wk)) {
        usedWeeks.add(wk);
        freezesUsed += 1;
        cursor = twoDaysAgo;
      }
    }

    while (hitSet.has(cursor)) {
      current += 1;
      const prev = shiftDateKey(cursor, -1);
      if (hitSet.has(prev)) {
        cursor = prev;
      } else if (freezeEnabled) {
        const beforePrev = shiftDateKey(prev, -1);
        const wk = getWeekKey(prev);
        if (hitSet.has(beforePrev) && !usedWeeks.has(wk)) {
          usedWeeks.add(wk);
          freezesUsed += 1;
          cursor = beforePrev;
        } else {
          break;
        }
      } else {
        break;
      }
    }

    // Best streak across all recorded days (with same 1-per-week freeze rule)
    const sortedHits = Array.from(hitSet).sort();
    let best = 0;
    let run = 0;
    let prevDay = null;
    const bestWeeksUsed = new Set();

    for (const day of sortedHits) {
      if (!prevDay) {
        run = 1;
      } else if (shiftDateKey(prevDay, 1) === day) {
        run += 1;
      } else if (freezeEnabled && shiftDateKey(prevDay, 2) === day) {
        const missedDay = shiftDateKey(prevDay, 1);
        const wk = getWeekKey(missedDay);
        if (!bestWeeksUsed.has(wk)) {
          bestWeeksUsed.add(wk);
          run += 1;
        } else {
          run = 1;
        }
      } else {
        run = 1;
      }
      if (run > best) best = run;
      prevDay = day;
    }

    return {
      current,
      best,
      goalDays: hitSet.size,
      freezesUsed,
    };
  }

  function recordAyahRead(state, { surah, ayah, text, dateKey }) {
    const day = dateKey || getLocalDateKey();
    const ayahKey = `${surah}:${ayah}`;
    const goal = Math.max(1, Number(state.settings?.dailyGoal) || 1);

    const existingDay = state.dailyLog[day] || { ayahs: 0, hasanat: 0, seconds: 0, keys: [] };
    const alreadyReadToday = Array.isArray(existingDay.keys) && existingDay.keys.includes(ayahKey);

    if (alreadyReadToday) {
      return {
        state,
        alreadyReadToday: true,
        addedHasanat: 0,
        goalJustHit: false,
      };
    }

    const letters = countArabicLetters(text);
    const addedHasanat = letters * HASANAT_PER_LETTER;
    const prevDayAyahs = Number(existingDay.ayahs) || 0;
    const nextDayAyahs = prevDayAyahs + 1;

    const nextState = {
      ...state,
      stats: {
        ...state.stats,
        totalAyahs: (Number(state.stats?.totalAyahs) || 0) + 1,
        totalHasanat: (Number(state.stats?.totalHasanat) || 0) + addedHasanat,
      },
      uniqueAyahs: {
        ...(state.uniqueAyahs || {}),
        [ayahKey]: 1,
      },
      dailyLog: {
        ...(state.dailyLog || {}),
        [day]: {
          ...existingDay,
          ayahs: nextDayAyahs,
          hasanat: (Number(existingDay.hasanat) || 0) + addedHasanat,
          keys: [...(existingDay.keys || []), ayahKey],
        },
      },
    };

    const goalJustHit = prevDayAyahs < goal && nextDayAyahs >= goal;

    return {
      state: nextState,
      alreadyReadToday: false,
      addedHasanat,
      goalJustHit,
    };
  }

  function recordReadingTime(state, seconds, dateKey) {
    const secs = Math.max(0, Math.round(Number(seconds) || 0));
    if (secs === 0) return state;
    const day = dateKey || getLocalDateKey();
    const existingDay = state.dailyLog[day] || { ayahs: 0, hasanat: 0, seconds: 0, keys: [] };

    return {
      ...state,
      stats: {
        ...state.stats,
        totalSeconds: (Number(state.stats?.totalSeconds) || 0) + secs,
      },
      dailyLog: {
        ...(state.dailyLog || {}),
        [day]: {
          ...existingDay,
          seconds: (Number(existingDay.seconds) || 0) + secs,
        },
      },
    };
  }

  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    if (secs < 60) return secs === 0 ? '0m' : '<1m';
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  }

  function getGoalNudge(state, todayKey) {
    const goal = Math.max(1, Number(state.settings?.dailyGoal) || 10);
    const streaks = computeStreaks(state.dailyLog, goal, todayKey, {
      freezeEnabled: state.settings?.streakFreezeEnabled !== false,
    });
    if (streaks.current < 7) return null;
    if (streaks.current <= (Number(state.nudgeDismissedStreak) || 0)) return null;

    const bump = goal < 10 ? 2 : 5;
    return {
      currentStreak: streaks.current,
      currentGoal: goal,
      suggestedGoal: Math.min(500, goal + bump),
    };
  }

  function toggleBookmark(state, { surah, ayah, surahName, arabic, translation }) {
    const key = `${surah}:${ayah}`;
    const next = { ...(state.bookmarks || {}) };
    let saved = false;
    if (next[key]) {
      delete next[key];
    } else {
      next[key] = {
        surah,
        ayah,
        surahName: surahName || `Surah ${surah}`,
        arabic: arabic || '',
        translation: translation || '',
        createdAt: new Date().toISOString(),
      };
      saved = true;
    }
    return { state: { ...state, bookmarks: next }, saved };
  }

  function saveNote(state, { surah, ayah, surahName, text }) {
    const key = `${surah}:${ayah}`;
    const trimmed = String(text || '').trim();
    const next = { ...(state.notes || {}) };
    if (!trimmed) {
      delete next[key];
    } else {
      next[key] = {
        surah,
        ayah,
        surahName: surahName || `Surah ${surah}`,
        text: trimmed,
        updatedAt: new Date().toISOString(),
      };
    }
    return { ...state, notes: next };
  }

  function buildReminderICS(timeHHMM = '07:30', appUrl = '') {
    const [hhRaw, mmRaw] = String(timeHHMM || '07:30').split(':');
    const hh = String(Math.max(0, Math.min(23, parseInt(hhRaw, 10) || 7))).padStart(2, '0');
    const mm = String(Math.max(0, Math.min(59, parseInt(mmRaw, 10) || 30))).padStart(2, '0');

    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const dtStart = `${y}${m}${d}T${hh}${mm}00`;
    const endDt = new Date(y, now.getMonth(), now.getDate(), Number(hh), Number(mm) + 15, 0);
    const dtEnd = `${endDt.getFullYear()}${String(endDt.getMonth() + 1).padStart(2, '0')}${String(endDt.getDate()).padStart(2, '0')}T${String(endDt.getHours()).padStart(2, '0')}${String(endDt.getMinutes()).padStart(2, '0')}00`;

    const desc = appUrl
      ? `Time for your daily QuranForMe reading habit. Open: ${appUrl}`
      : 'Time for your daily QuranForMe reading habit.';

    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//QuranForMe//Daily Habit Reminder//EN',
      'BEGIN:VEVENT',
      `UID:quranforme-daily-${hh}${mm}@quranforme`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      'RRULE:FREQ=DAILY',
      'SUMMARY:QuranForMe — Daily Quran Reading',
      `DESCRIPTION:${desc}`,
      'BEGIN:VALARM',
      'TRIGGER:PT0M',
      'ACTION:DISPLAY',
      'DESCRIPTION:Time for your daily Quran reading',
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
  }

  function getHeatmapData(dailyLog, dailyGoal, daysCount, todayKey) {
    const goal = Math.max(1, Number(dailyGoal) || 1);
    const log = dailyLog || {};
    const cells = [];

    for (let i = daysCount - 1; i >= 0; i -= 1) {
      const dateKey = shiftDateKey(todayKey, -i);
      const ayahs = Number(log[dateKey]?.ayahs) || 0;
      let level = 0;
      if (ayahs > 0) {
        const ratio = ayahs / goal;
        if (ratio >= 1) level = 4;
        else if (ratio >= 0.7) level = 3;
        else if (ratio >= 0.35) level = 2;
        else level = 1;
      }
      cells.push({ dateKey, ayahs, level });
    }

    return cells;
  }

  function getQuranCompletionPct(uniqueAyahs) {
    const count = uniqueAyahs ? Object.keys(uniqueAyahs).length : 0;
    return Math.min(100, (count / TOTAL_QURAN_AYAHS) * 100);
  }

  const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const AYAH_KEY_RE = /^\d{1,3}:\d{1,3}$/;

  function sanitizeDailyLog(rawLog) {
    const clean = {};
    if (!rawLog || typeof rawLog !== 'object') return clean;
    for (const [k, v] of Object.entries(rawLog)) {
      if (!DATE_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
      const keys = Array.isArray(v.keys)
        ? v.keys.filter((ak) => typeof ak === 'string' && AYAH_KEY_RE.test(ak))
        : [];
      clean[k] = {
        ayahs: Math.max(0, Math.floor(Number(v.ayahs) || 0)),
        hasanat: Math.max(0, Math.floor(Number(v.hasanat) || 0)),
        seconds: Math.max(0, Math.floor(Number(v.seconds) || 0)),
        keys,
      };
    }
    return clean;
  }

  function sanitizeBookmarks(rawBookmarks) {
    const clean = {};
    if (!rawBookmarks || typeof rawBookmarks !== 'object') return clean;
    for (const [k, v] of Object.entries(rawBookmarks)) {
      if (!AYAH_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
      const [s, a] = k.split(':').map(Number);
      clean[k] = {
        surah: Math.max(1, Math.min(114, Math.floor(Number(v.surah) || s))),
        ayah: Math.max(1, Math.floor(Number(v.ayah) || a)),
        surahName: String(v.surahName || `Surah ${s}`).slice(0, 80),
        arabic: String(v.arabic || '').slice(0, 2000),
        translation: String(v.translation || '').slice(0, 2000),
        createdAt: typeof v.createdAt === 'string' ? v.createdAt : '',
      };
    }
    return clean;
  }

  function sanitizeNotes(rawNotes) {
    const clean = {};
    if (!rawNotes || typeof rawNotes !== 'object') return clean;
    for (const [k, v] of Object.entries(rawNotes)) {
      if (!AYAH_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
      const [s, a] = k.split(':').map(Number);
      const text = String(v.text || '').trim().slice(0, 4000);
      if (!text) continue;
      clean[k] = {
        surah: Math.max(1, Math.min(114, Math.floor(Number(v.surah) || s))),
        ayah: Math.max(1, Math.floor(Number(v.ayah) || a)),
        surahName: String(v.surahName || `Surah ${s}`).slice(0, 80),
        text,
        updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '',
      };
    }
    return clean;
  }

  function sanitizeUniqueAyahs(rawUnique) {
    const clean = {};
    if (!rawUnique || typeof rawUnique !== 'object') return clean;
    for (const k of Object.keys(rawUnique)) {
      if (AYAH_KEY_RE.test(k)) clean[k] = 1;
    }
    return clean;
  }

  function mergeWithDefaults(raw) {
    const base = createDefaultState();
    if (!raw || typeof raw !== 'object') return base;
    return {
      ...base,
      onboarded: Boolean(raw.onboarded),
      version: 2,
      profile: {
        name: String(raw.profile?.name || '').slice(0, 40),
      },
      settings: { ...base.settings, ...(raw.settings || {}) },
      position: {
        surah: Math.max(1, Math.min(114, Math.floor(Number(raw.position?.surah) || 1))),
        ayah: Math.max(1, Math.floor(Number(raw.position?.ayah) || 1)),
      },
      stats: {
        totalAyahs: Math.max(0, Math.floor(Number(raw.stats?.totalAyahs) || 0)),
        totalHasanat: Math.max(0, Math.floor(Number(raw.stats?.totalHasanat) || 0)),
        totalSeconds: Math.max(0, Math.floor(Number(raw.stats?.totalSeconds) || 0)),
      },
      nudgeDismissedStreak: Math.max(0, Math.floor(Number(raw.nudgeDismissedStreak) || 0)),
      uniqueAyahs: sanitizeUniqueAyahs(raw.uniqueAyahs),
      bookmarks: sanitizeBookmarks(raw.bookmarks),
      notes: sanitizeNotes(raw.notes),
      dailyLog: sanitizeDailyLog(raw.dailyLog),
    };
  }

  function validateBackup(jsonText) {
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new Error('Invalid JSON file.');
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.dailyLog !== 'object') {
      throw new Error('Backup file is missing required QuranForMe data.');
    }
    return mergeWithDefaults(parsed);
  }

  return {
    TOTAL_QURAN_AYAHS,
    HASANAT_PER_LETTER,
    createDefaultState,
    countArabicLetters,
    getLocalDateKey,
    shiftDateKey,
    getWeekKey,
    computeStreaks,
    recordAyahRead,
    recordReadingTime,
    formatDuration,
    getGoalNudge,
    toggleBookmark,
    saveNote,
    buildReminderICS,
    getHeatmapData,
    getQuranCompletionPct,
    mergeWithDefaults,
    validateBackup,
  };
});

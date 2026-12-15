import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const habit = require('./habit.js');

// 1. Arabic letter counting (ignores diacritics & spaces)
const bismillah = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ';
assert.equal(habit.countArabicLetters(bismillah), 19);

// 2. Recording ayahs updates hasanat, avoids same-day double counting, triggers goalJustHit once
let state = habit.createDefaultState();
state.settings.dailyGoal = 2;

const r1 = habit.recordAyahRead(state, { surah: 1, ayah: 1, text: bismillah, dateKey: '2026-12-15' });
assert.equal(r1.alreadyReadToday, false);
assert.equal(r1.addedHasanat, 190);
assert.equal(r1.goalJustHit, false);
state = r1.state;

const r1Dup = habit.recordAyahRead(state, { surah: 1, ayah: 1, text: bismillah, dateKey: '2026-12-15' });
assert.equal(r1Dup.alreadyReadToday, true);
assert.equal(r1Dup.addedHasanat, 0);

const r2 = habit.recordAyahRead(state, { surah: 1, ayah: 2, text: 'الْحَمْدُ لِلَّهِ', dateKey: '2026-12-15' });
assert.equal(r2.goalJustHit, true);
state = r2.state;
assert.equal(state.stats.totalAyahs, 2);

// 3. Streak computation with and without Weekly Streak Freeze
const logWithGap = {
  '2026-12-12': { ayahs: 10 },
  '2026-12-13': { ayahs: 10 },
  // 2026-12-14 missed (Monday of new week)
  '2026-12-15': { ayahs: 10 },
};
const withFreeze = habit.computeStreaks(logWithGap, 10, '2026-12-15', { freezeEnabled: true });
assert.equal(withFreeze.current, 3);
assert.equal(withFreeze.freezesUsed, 1);

const withoutFreeze = habit.computeStreaks(logWithGap, 10, '2026-12-15', { freezeEnabled: false });
assert.equal(withoutFreeze.current, 1);
assert.equal(withoutFreeze.freezesUsed, 0);

// Two missed days in the same week should NOT both be frozen
const twoGapsSameWeek = {
  '2026-12-14': { ayahs: 10 }, // Mon
  // Tue Dec 15 missed
  '2026-12-16': { ayahs: 10 }, // Wed
  // Thu Dec 17 missed
  '2026-12-18': { ayahs: 10 }, // Fri
};
const cappedFreeze = habit.computeStreaks(twoGapsSameWeek, 10, '2026-12-18', { freezeEnabled: true });
assert.equal(cappedFreeze.current, 2, 'Only 1 freeze allowed per calendar week');

// 4. Reading timer & formatting
state = habit.recordReadingTime(state, 95, '2026-12-15');
assert.equal(state.stats.totalSeconds, 95);
assert.equal(state.dailyLog['2026-12-15'].seconds, 95);
assert.equal(habit.formatDuration(0), '0m');
assert.equal(habit.formatDuration(30), '<1m');
assert.equal(habit.formatDuration(95), '1m');
assert.equal(habit.formatDuration(3900), '1h 5m');

// 5. Smart goal nudge at 7-day streak
const streakState = habit.createDefaultState();
streakState.settings.dailyGoal = 10;
for (let d = 9; d <= 15; d += 1) {
  streakState.dailyLog[`2026-12-${String(d).padStart(2, '0')}`] = { ayahs: 10, hasanat: 100, keys: [] };
}
const nudge = habit.getGoalNudge(streakState, '2026-12-15');
assert.ok(nudge);
assert.equal(nudge.suggestedGoal, 15);
streakState.nudgeDismissedStreak = 7;
assert.equal(habit.getGoalNudge(streakState, '2026-12-15'), null);

// 6. Bookmarks & notes
const bm1 = habit.toggleBookmark(state, { surah: 1, ayah: 1, surahName: 'Al-Fatihah', arabic: bismillah, translation: 'In the name of Allah' });
assert.equal(bm1.saved, true);
state = bm1.state;
assert.ok(state.bookmarks['1:1']);
const bm2 = habit.toggleBookmark(state, { surah: 1, ayah: 1 });
assert.equal(bm2.saved, false);
state = bm2.state;
assert.equal(state.bookmarks['1:1'], undefined);

state = habit.saveNote(state, { surah: 1, ayah: 2, surahName: 'Al-Fatihah', text: 'Gratitude reminder' });
assert.equal(state.notes['1:2'].text, 'Gratitude reminder');
state = habit.saveNote(state, { surah: 1, ayah: 2, surahName: 'Al-Fatihah', text: '   ' });
assert.equal(state.notes['1:2'], undefined);

// 7. ICS reminder generation
const ics = habit.buildReminderICS('07:30', 'https://example.github.io/quranforme/');
assert.ok(ics.includes('BEGIN:VCALENDAR'));
assert.ok(ics.includes('RRULE:FREQ=DAILY'));
assert.ok(ics.includes('T073000'));

// 8. Backup validation & sanitization (drops malformed/XSS keys)
assert.throws(() => habit.validateBackup('not-json'), /Invalid JSON/);
assert.throws(() => habit.validateBackup('{}'), /missing required/);
const restored = habit.validateBackup(JSON.stringify(state));
assert.equal(restored.stats.totalAyahs, 2);

const crafted = habit.validateBackup(JSON.stringify({
  dailyLog: { '<img src=x>': { ayahs: 9 }, '2026-12-15': { ayahs: 5, hasanat: 50, keys: ['1:1', '<bad>'] } },
  bookmarks: { '<svg onload=1>': { surah: 1, ayah: 1, surahName: 'X' }, '1:1': { surah: 1, ayah: 1, surahName: 'Al-Fatihah' } },
  notes: { 'bad-key': { text: 'drop' } },
}));
assert.deepEqual(Object.keys(crafted.dailyLog), ['2026-12-15']);
assert.deepEqual(crafted.dailyLog['2026-12-15'].keys, ['1:1']);
assert.deepEqual(Object.keys(crafted.bookmarks), ['1:1']);
assert.deepEqual(Object.keys(crafted.notes), []);

// 9. Verify every DOM ID referenced by app.js exists in index.html & no dynamic innerHTML interpolations remain
const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const appJs = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const referencedIds = [...new Set([...appJs.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]))];
const missingIds = referencedIds.filter((id) => !html.includes(`id="${id}"`));
assert.deepEqual(missingIds, [], `Missing DOM IDs in index.html: ${missingIds.join(', ')}`);
assert.equal(/\.innerHTML\s*=\s*`/.test(appJs), false, 'app.js must not use template-literal innerHTML');

console.log(`All habit.js tests + ${referencedIds.length} DOM ID checks + XSS regression checks passed!`);

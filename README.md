# QuranForMe

A private, zero-build, installable Quran habit PWA hosted on GitHub Pages: **https://alvi2k.github.io/quranforme/**

## Features

### Habit & Progress Tracking
- **Daily Ayah Goal & Progress Ring:** Set a custom daily target (1–500 ayahs, with quick presets for 5, 10, 20, 50) and track completion in real time.
- **Streaks & Weekly Streak Freeze (❄️):** Tracks current streak, best streak, and total goal days in your local timezone, with an optional weekly freeze that protects 1 missed day per calendar week.
- **Smart Goal Nudge:** Suggests bumping your daily goal slightly once you reach a 7+ day streak.
- **12-Week Activity Heatmap & Daily Log:** 14-day quick strip on Home plus an 84-day heatmap, recent daily breakdown, and overall Quran completion percentage (out of 6,236 ayahs).
- **Hasanat & Reading Timer:** Estimates *hasanat* automatically (10 per Arabic letter, excluding diacritics) and logs active reading time per day and all-time.

### Reading & Learning
- **Two Reading Modes:**
  - **Focus Mode:** Ayah-by-ayah cards with **swipe left/right** on touchscreens, keyboard shortcuts (`←`, `→`, `Space`), and Screen Wake Lock while reading.
  - **Surah Scroll Mode:** Full-surah scrollable view with per-ayah read markers and audio controls.
- **Arabic, Transliteration & Translations:** Uthmani Arabic script, toggleable English phonetic transliteration, and 9 selectable translations (English — Sahih International, Asad, Yusuf Ali, Pickthall; Bengali; Urdu; Indonesian; Turkish; French).
- **Interactive Word-by-Word Breakdown:** Toggleable word tiles showing each Arabic word, its transliteration, and its English meaning.
- **Audio Recitation:** Per-ayah playback with 5 reciters (Alafasy, Al-Husary, Abdul Basit Murattal, Al-Minshawi, Maher Al Muaiqly), **Loop Ayah**, **Auto-Next**, and a floating audio bar.
- **114-Surah Search, Bookmarks & Notes:** Search all 114 surahs by name, meaning, or number; bookmark ayahs (`★`) and attach personal reflection notes (`📝`) accessible under **Surahs → Saved & Notes**.

### Customization, Privacy & PWA
- **Appearance:** Calm emerald/cream light mode and deep slate dark mode, plus independent sliders for Arabic (22–46px) and translation/transliteration (13–22px) font sizes.
- **Offline Mode:** One-tap **Download All 114 Surahs** in Settings caches text, transliteration, and your chosen translation locally (`CacheStorage`), with offline app launch fallback.
- **Daily Calendar Reminder:** Export a recurring daily `.ics` event from Settings for native Android/iOS calendar notifications without any backend.
- **Cross-Platform Installable PWA:** Works on **Android, iOS/iPadOS, Windows, macOS, and Linux** — includes 192px, 512px, and maskable PNG icons, one-tap install prompt (and iOS Safari Add-to-Home guide), automatic OS dark-mode detection, iOS safe-area insets, responsive desktop layout, and launcher shortcuts (**Start Reading**, **Habit Stats**).
- **100% Private & Local:** No accounts or servers — all data stays in your browser with validated **JSON Export/Import** backup and a strict Content Security Policy.

## Install on Any Device
Open **https://alvi2k.github.io/quranforme/** on your device:
- **Android (Chrome):** Tap **Install App** on the Home screen (or **⋮ → Install app**). For a standalone `.apk`, paste the URL into [pwabuilder.com](https://www.pwabuilder.com/) → **Package for Stores → Android**.
- **iOS / iPadOS (Safari):** Tap **Share (↑) → Add to Home Screen → Add**.
- **Windows / macOS / Linux (Chrome, Edge, Brave):** Tap **Install App** on the Home screen (or the install icon in the address bar) to add it to your Start Menu, Dock, or Applications launcher.
- **macOS (Safari 17+):** **File → Add to Dock…**

## Run Tests Locally
```bash
node habit.test.mjs
```

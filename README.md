# QuranForMe

A private, zero-build, installable PWA for building a daily Quran reading habit — hosted free on **GitHub Pages** and installable as an **Android app**.

## Features
- **Habit Engine**: Custom daily ayah goal, progress ring, current & best streak, **weekly Streak Freeze (❄️ 1 missed day/week)**, smart goal bump nudge on 7+ day streaks, active reading timer, 12-week heatmap, and automatic *hasanat* estimation (10 per Arabic letter).
- **Focus & Surah Reading Modes**: Ayah-by-ayah focus cards with **swipe left/right**, keyboard shortcuts (`←` / `→` / `Space`), Screen Wake Lock, plus full Surah scroll view.
- **Arabic + Transliteration + Translation + Word-by-Word**: Uthmani Arabic, English phonetic transliteration, 9 selectable translations, and toggleable interactive **Word-by-Word** meaning tiles.
- **Bookmarks & Reflection Notes**: Save favorite ayahs and personal notes under `Surahs → Saved & Notes`.
- **True Offline Mode**: One-tap **Download All 114 Surahs** in Settings (~2–3 MB cached locally).
- **Daily Reminder**: One-tap `.ics` recurring calendar reminder (works natively with Android/Google Calendar, zero server).
- **Audio Recitation**: Per-ayah audio with 5 reciters, loop ayah, and auto-next.

## 1. Host Free on GitHub Pages
1. Create a GitHub repo named `quranforme`.
2. Push the files in this folder to the `main` branch.
3. On GitHub, go to **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**.
4. Your live HTTPS URL will be `https://<your-username>.github.io/quranforme/`.

## 2. Deploy as an Android App
Because QuranForMe is a full PWA (`manifest.json` + `sw.js`), you have two easy paths:

### Option A: Instant PWA Install (Recommended for private use — 30 seconds)
1. Open your GitHub Pages URL in **Chrome on Android**.
2. Tap the **⋮ menu → Add to Home screen → Install**.
3. It installs as a fullscreen standalone Android app with its own launcher icon and offline support — and updates automatically whenever you push to GitHub.

### Option B: Real `.apk` File (Trusted Web Activity via PWABuilder — 5 minutes)
1. Go to [pwabuilder.com](https://www.pwabuilder.com/) and paste your live GitHub Pages URL.
2. Click **Package for Stores → Android → Generate Package**.
3. Download the zip, copy the `.apk` to your Android phone, and install it (enable *Install unknown apps* if prompted).
4. Optional: To hide the browser URL bar inside the `.apk`, add the `assetlinks.json` file PWABuilder gives you to `.well-known/assetlinks.json` in your GitHub repo.

## Run Tests Locally
```bash
node habit.test.mjs
```

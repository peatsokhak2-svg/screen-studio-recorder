# Screen Studio — កម្មវិធីថតអេក្រង់កុំព្យូទ័រ (Windows Desktop)

កម្មវិធីថតវីដេអូលើអេក្រង់ Windows បង្កើតដោយ **Electron** មានផ្ទាំងប្រើប្រាស់ទំនើប គាំទ្រ **ភាសាខ្មែរ និង អង់គ្លេស**។

## មុខងារសំខាន់ៗ (Features)

- **ថតពេញអេក្រង់ និងជ្រើសរើសបង្អួចកម្មវិធី (Full Screen & Window Capture)** មានរូបភាពមើលជាមុន (Live Preview)
- **ថតសំឡេងម៉ាស៊ីន + មីក្រូហ្វូន (System Audio + Microphone)** តាម WASAPI Loopback របស់ Windows និងមាន Audio Level Meter ផ្ទាល់
- **កាមេរ៉ា Webcam នៅជ្រុងអេក្រង់ (Picture-in-Picture)** អាចប្តូរជ្រុងទាំង ៤, រាងជ្រុងមូល ឬ រង្វង់, និងទំហំតូច/មធ្យម/ធំ
- **ផ្អាក និងបន្តការថត (Pause / Resume)** + រាប់ថយក្រោយមុនថត (Off / 3s / 5s)
- **ពង្រីក / បង្រួមតាម Mouse ដោយរលូន (Smooth Mouse-Follow Zoom In/Out)**៖
  - `Ctrl + Shift + Z` — ពង្រីក/បង្រួមភ្លាមៗទៅកាន់ទីតាំង Mouse (Toggle Zoom)
  - `Ctrl + Shift + ↑ / ↓` — ពង្រីកបន្ថែម ឬ បង្រួមបន្តិចម្តងៗ (1× ដល់ 4×)
  - គាំទ្ររំកិលកង់ Mouse ឬ ចុចពីរដង (Double-Click) លើអេក្រង់មើលជាមុន, ជ្រើសរើសល្បឿនរលូន (`Snappy` / `Smooth` / `Cinematic`), និងរក្សា Webcam PiP ឱ្យនៅនឹងថ្កល់មិនពង្រីកតាម
- **រង្វង់ Highlight ពេលចុច Mouse & Cursor Halo**៖ បង្ហាញរង្វង់រលកពន្លឺពេលចុច Mouse ឆ្វេង/ស្តាំ ទូទាំងប្រព័ន្ធ Windows (អាចជ្រើសពណ៌បាន ៤ ពណ៌ និងរង្វង់ពន្លឺតាម Mouse ជានិច្ច)
- **ផ្លូវកាត់ក្តារចុចទូទាំងប្រព័ន្ធ (Global Hotkeys)**៖
  - `Ctrl + Shift + R` — ចាប់ផ្តើម / បញ្ឈប់ការថត
  - `Ctrl + Shift + P` — ផ្អាក / បន្តការថត
- **កំណត់គុណភាពវីដេអូ**៖ 720p / 1080p / 1440p / Native, 24 / 30 / 60 FPS, MP4 ឬ WebM
- **សន្សំសំចៃ RAM**៖ សរសេរវីដេអូផ្ទាល់ទៅ Disk ជាបន្តបន្ទាប់ (Streaming Write) អាចថតបានយូរដោយមិនគាំងម៉ាស៊ីន
- **បណ្ណាល័យវីដេអូ និងកាត់តវីដេអូខ្លីៗ (Recordings Library & Built-in Trimmer)**៖ ចាក់មើល កាត់តផ្នែកចាប់ផ្តើម-បញ្ចប់វីដេអូផ្ទាល់ក្នុងកម្មវិធី ប្តូរឈ្មោះ បើកក្នុង Windows Explorer ឬ លុបទៅ Recycle Bin
- **System Tray**៖ អាចបង្រួមផ្ទាំងកម្មវិធីពេលកំពុងថត និងគ្រប់គ្រងពី Taskbar Tray

## របៀបដំណើរការលើ Windows (Run Locally)

តម្រូវការ៖ [Node.js 20 ឬថ្មីជាងនេះ](https://nodejs.org/)

```bash
# 1. ដំឡើង Dependencies
npm install

# 2. បង្កើត Icon និងបើកកម្មវិធី
npm run generate:icons
npm start
```

## របៀប Build ជាឯកសារ `.exe` Installer សម្រាប់ Windows

```bash
npm run build:win
```

ឯកសារ `.exe` (ទាំង NSIS Installer និង Portable `.exe`) នឹងត្រូវបង្កើតនៅក្នុងថត `dist/`។

## ការធ្វើតេស្ត (Run Unit Tests)

```bash
npm test
```

# YaMusic Hotkeys (Firefox)

Лёгкое открытое расширение для Mozilla Firefox для управления веб-плеером Яндекс Музыки с любой вкладки и с помощью горячих клавиш — включая **защиту от случайного снятия лайка** и **опциональный Rust-helper для глобальных хоткеев поверх игр (Windows)**.

> Неофициальное расширение. Распространяется под лицензией MIT. Не собирает и не передаёт никаких данных.

## Возможности

- **Пульт в popup** на любой вкладке: обложка, название, перемотка, громкость, лайк, запуск вкладки Яндекс Музыки в фоне.
- **Горячие клавиши по умолчанию:**
  - `Alt+8` — Пауза / Воспроизведение
  - `Alt+0` — Следующий трек
  - `Alt+9` — Предыдущий трек
  - `Alt+=` — Нравится (лайк) в глобальном режиме (`Ctrl+Alt+L` — внутри Firefox без helper)
  - Также доступны: **Без звука**, **Громкость +10%**, **Громкость −10%**.
- **Защита от снятия лайка хоткеем** (тумблер во вкладке «Клавиши», по умолчанию включён): повторное нажатие хоткея «Нравится» не удалит трек, который уже в вашей коллекции.
- **Опциональные глобальные хоткеи поверх игр (Windows):**
  - Разрешение `nativeMessaging` является опциональным и запрашивается только при включении тумблера «Глобально (в играх)».
  - **Зачем нужен helper:** Firefox по соображениям безопасности не разрешает расширениям перехватывать нажатия клавиш, когда окно браузера свёрнуто или открыта игра. Компактный нативный helper на чистом Rust (`helper/src/main.rs`, без зависимостей, статический CRT, ~1,2 МБ RAM, 0% CPU) принимает сочетания через стандартный Win32 `RegisterHotKey` и передаёт их расширению.
  - **Установка в 1 клик:** [скачайте `yamusic-hotkeys-helper.exe`](https://github.com/lilpumpysik/yamusic-hotkeys-firefox/releases/latest/download/yamusic-hotkeys-helper.exe) и запустите двойным кликом — он сам скопирует себя в `%LOCALAPPDATA%\YaMusicHotkeys\` и пропишется в `HKCU`. **Скачанный файл из «Загрузок» после этого можно сразу удалить.** Повторный запуск позволяет обновить или полностью удалить helper из системы.

## Структура проекта

- `extension/` — исходники расширения для Firefox (MV3, чистый HTML/CSS/JS, без сборки и без `MutationObserver`).
- `helper/` — исходники Rust-helper (`Cargo.toml`, `src/main.rs`, `build.ps1`).
- `dist/yamusic-hotkeys-amo.zip` — готовый архив для загрузки на `addons.mozilla.org`.
- `dist/yamusic-hotkeys-helper.exe` — готовый самоустанавливающийся Windows-helper (для GitHub Releases).

## Публикация в публичном каталоге AMO (`addons.mozilla.org`)

1. Откройте https://addons.mozilla.org/ru/developers/addon/submit/distribution
2. Выберите **«На этом сайте»** (публичный каталог AMO).
3. Загрузите `dist/yamusic-hotkeys-amo.zip` (совместимость: только **Firefox**).
4. Исходный код: **«Нет»** (JS не минифицирован).
5. Лицензия: **MIT License**.
6. В заметке для рецензентов можно указать:
   `Open-source (MIT) Yandex Music remote control with keyboard shortcuts, unlike-protection toggle, and an optional local Windows Native Messaging helper (nativeMessaging is an optional permission requested only when the user enables global hotkeys). Zero data collection.`
7. `dist/yamusic-hotkeys-helper.exe` (и исходники из `helper/`) выложите в свой репозиторий на GitHub (в GitHub Releases) и укажите ссылку на него в описании расширения на AMO.

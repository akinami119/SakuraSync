# Заметки по API и форматам

## Senkuro

Используются GraphQL-операции из предоставленного рабочего прототипа:

- `mangaTachiyomiSearch(query, offset)` — поиск по каждому основному и альтернативному названию;
- `mangaTachiyomiChapters(mangaId)` — получение глав и branch ID.

Для переноса выбирается ветка с наибольшим числом глав, затем список сортируется по номеру и дате. Кандидат проходит exact/prefix/fuzzy-проверку; fuzzy-порог равен 0.88. При равном качестве учитываются близость количества глав, дата последней главы и их число.

Формат URL, подтверждённый реальным TMB-шаблоном:

```text
Manga:   {mangaId},,{mangaSlug}
Chapter: {mangaId},,{mangaSlug},,{chapterId},,{numericChapterSlug}
```

`real_url` главы имеет вид `https://senkuro.me/manga/{mangaSlug}/chapters/{numericChapterSlug}`. Если сайт отвечает DDoS-Guard, запрос завершается с инструкцией использовать импорт/скриншоты; защита не обходится.

## Профили

### Shikimori

Поддерживаются числовой ID и nickname. Ник сначала разрешается через публичный users API, после чего запрашиваются `manga_rates?limit=5000&censored=false`. Статусы закладок преобразуются в категории; оценки, заметки и лайки не переносятся.

### Остальные сайты

Для MangaLib/HentaiLib, MangaBuff и профиля Senkuro не используются неподтверждённые адреса или схемы. До появления проверенного адаптера предлагаются файлы, текст и скриншоты.

## Tachimanga TMB

Внешний ZIP содержит `contents.zip` и `meta.json`. Во внутреннем ZIP находятся `tachimanga.db`, настройки и дополнительные файлы шаблона. SakuraSync сохраняет эти дополнительные файлы и изменяет только пользовательские записи в копии базы.

Перед записью и после сборки выполняются:

- `PRAGMA integrity_check` — ожидается `ok`;
- `PRAGMA foreign_key_check` — ожидается пустой результат;
- пересчёт `meta.json.size` и SHA-1 от нового `contents.zip`;
- повторное открытие готового TMB и повторная проверка контрольной суммы.

Режим `new` удаляет пользовательские тайтлы, связанные главы/историю/категории, но сохраняет служебные Local source записи. Очистка необязательных таблиц выполняется только после проверки реальных столбцов через `PRAGMA table_info`.

Режим `append` сохраняет существующую библиотеку. Повторный тайтл не дублируется, его категории не заменяются, а прогресс только увеличивается.

## Mihon / Tachiyomi protobuf

Схема и семантика сверены с официальными файлами Mihon v0.21.3:

- [BackupManga.kt](https://github.com/mihonapp/mihon/blob/v0.21.3/app/src/main/java/eu/kanade/tachiyomi/data/backup/models/BackupManga.kt)
- [BackupChapter.kt](https://github.com/mihonapp/mihon/blob/v0.21.3/app/src/main/java/eu/kanade/tachiyomi/data/backup/models/BackupChapter.kt)
- [BackupCategory.kt](https://github.com/mihonapp/mihon/blob/v0.21.3/app/src/main/java/eu/kanade/tachiyomi/data/backup/models/BackupCategory.kt)
- [BackupHistory.kt](https://github.com/mihonapp/mihon/blob/v0.21.3/app/src/main/java/eu/kanade/tachiyomi/data/backup/models/BackupHistory.kt)
- [MangaRestorer.kt](https://github.com/mihonapp/mihon/blob/v0.21.3/app/src/main/java/eu/kanade/tachiyomi/data/backup/restore/restorers/MangaRestorer.kt)

Файл сжимается gzip. `dateAdded`, `lastRead` и даты глав передаются в миллисекундах. `BackupManga.categories` содержит значения `BackupCategory.order`, а не позицию элемента в JSON/массиве. При восстановлении Mihon сопоставляет категории по имени с категориями на устройстве.

История записывается для последней прочитанной главы либо для `history.lastChapter`, если такой номер известен. Исходные оценки, заметки, лайки и загруженный контент не переносятся.

## Локальный OCR

Tesseract.js запускается с `rus+eng`, LSTM-only. Worker, WASM core и обе traineddata лежат в `public/tesseract`; внешние CDN не используются. Результат OCR обязательно проходит через редактируемый этап проверки. PWA кэширует эти файлы только после первого обращения.

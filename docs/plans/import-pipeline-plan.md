# План поэтапной реализации пайплайна импорта документов (`knosis`)

Основа: [import-pipeline.md](../architecture/import-pipeline.md)

---

## Этап 1. Базовая инфраструктура БД, индексы и хранение результатов импорта

**Цель:** подготовить схему PostgreSQL для гибридного поиска по узлам графа и хранения прогресса/diff-патча импорта, а также реализовать чтение/запись графа в Apache AGE.

1. **Миграция `005_init_trgm_and_search_index.sql`:**
   - Активация расширения `pg_trgm`.
   - Создание таблицы `public.knowledge_node_index` (sidecar-индекс поверх Apache AGE):
     - `knowledge_id`, `node_id`, `element_label`, `name`, `normalized_name`, `summary`, `value`, `source_refs JSONB`;
     - `search_keywords TEXT[]`, `semantic_tags TEXT[]`, `fts_vector tsvector` (генерируемый или обновляемый при upsert);
     - `embedding JSONB` (задел под переход на `vector(1024)` с `pgvector`);
     - индексы: `GIN` на `search_keywords`, `GIN` на `semantic_tags`, `GIN` на `fts_vector`, `GIN (... gin_trgm_ops)` на `normalized_name`.
2. **Миграция `006_extend_knowledge_import.sql` + обновление `KnowledgeImportEntity`:**
   - Статусы импорта: `pending`, `processing`, `review`, `done`, `failed` (с обратной совместимостью для `'0'`/`'1'` на фронтенде).
   - Поля в `public.knowledge_import`: `progress JSONB`, `diff_patch JSONB`, `result_summary JSONB`, `error_message TEXT`, `started_at TIMESTAMPTZ`, `finished_at TIMESTAMPTZ`.
   - Создание импорта переводится в начальный статус `pending`, чтобы пользователь запускал его кнопкой «Начать импорт».
3. **Сервис работы с Apache AGE (`AgeGraphService` / `KnowledgeService`):**
   - Реализация `GET /knowledge/:id/graph` и `PUT /knowledge/:id/graph` (сейчас заглушки в `KnowledgeController`).
   - Выполнение параметризованных Cypher-запросов (`ag_catalog.cypher`) и синхронизация `public.knowledge_node_index`.

**Критерий готовности этапа 1:** миграции валидны, `KnowledgeController` читает/сохраняет граф в AGE, `knowledge_node_index` обновляется транзакционно.

---

## Этап 2. Чанкинг документов и In-Memory `Staging Graph`

**Цель:** детерминированная нарезка документов (~100k токенов) и изолированная сборка временного графа с накоплением фактов (`append`).

1. **`DocumentChunkerService`:**
   - Оценка токенов (адаптивный подсчёт под кириллицу/латиницу, ~3.5–4 символа на токен или токен-эстиматор по словам/символам).
   - Целевой размер чанка: **1200–1500 токенов** (по умолчанию `1300`), перекрытие **250–300 токенов** (по умолчанию `250`).
   - Смысловое разбиение: заголовки Markdown (`# ...`) → двойные переносы абзацев → границы предложений → жёсткий перенос по словам.
   - Возвращает `DocumentChunk[]` (`index`, `text`, `tokenCount`, `headingPath`, `charStart`, `charEnd`).
2. **`StagingGraph` (модель + `StagingGraphBuilder`):**
   - Валидация извлечённых элементов и связей по `OntologyDocument` (`elements`, `relations`, `contexts`, `associations`).
   - Дедупликация вершин внутри документа по `(elementLabel, normalizedName)` + индекс `aliases` и `search_keywords`.
   - `appendVertexFact(...)`: добавляет `raw_facts[]` с ссылкой на чанк, объединяет `search_keywords` (нормализованные/нижний регистр) и `semantic_tags` без потери ранних фактов.
   - `appendEdgeFact(...)`: накапливает факты направленных связей между staging-вершинами по `(sourceKey, targetKey, relationLabel)`.
   - `appendContext(...)`: фиксирует контексты из онтологии и привязку вершин к ним.

**Критерий готовности этапа 2:** юнит-тесты на чанкинг (overlap, границы заголовков/абзацев, 100k-масштаб) и дедупликацию/append в `StagingGraph` проходят.

---

## Этап 3. Локальный LLM-клиент (Qwen 2.5 под ROCm / RX 6900 XT) и промпты

**Цель:** надёжный адаптер для локальной LLM (OpenAI-compatible API: `vLLM`, `llama.cpp`, `Ollama`) с извлечением структурированного JSON и этапом суммаризации.

1. **`LlmClientService`:**
   - Конфигурация через env (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_TIMEOUT_MS`, `LLM_TEMPERATURE`, `LLM_MAX_TOKENS`, `LLM_CONCURRENCY`).
   - Поддержка `response_format: { type: 'json_object' }`, извлечение JSON из markdown-блоков, автоматический retry с repair-промптом при синтаксических ошибках модели.
   - Ограничение параллелизма (`LLM_CONCURRENCY=1` по умолчанию для 16 GB VRAM RX 6900 XT, чтобы не перегружать KV-кэш).
2. **`ChunkExtractionService`:**
   - Промпт на русском/английском, передающий компактное описание онтологии (`elements`, `relations`, `contexts`) и текст чанка.
   - Парсинг и валидация ответа в `ExtractedChunkData` (`vertices`, `edges`, `contexts`).
3. **`StagingSummarizerService`:**
   - Один проход по вершинам (и связям с несколькими фактами) `StagingGraph`.
   - Сворачивает `raw_facts[]` в единое чистовое `summary`, нормализует итоговые `search_keywords` (леммы/ключевые слова в нижнем регистре) и `semantic_tags`.
   - Fallback-склейка при одиночном факте (без лишнего вызова LLM для экономии времени на 100k документе).

**Критерий готовности этапа 3:** юнит-тесты парсера JSON, retry-логики и промпт-билдеров с mock LLM клиентом проходят; реальный LLM-вызов конфигурируется через `.env`.

---

## Этап 4. Гибридный поиск кандидатов, LLM-резолвинг и Diff-патч

**Цель:** сопоставить финализированный `Staging Graph` с основной БЗ и сформировать проверяемый `GraphDiffPatch`.

1. **`CandidateSearchService`:**
   - Поиск top-K кандидатов в `public.knowledge_node_index` по комбинации сигналов:
     - точное/триграммное совпадение `normalized_name` (`pg_trgm`);
     - пересечение `search_keywords` (`GIN &&`);
     - пересечение `semantic_tags` (`GIN &&`);
     - полнотекстовый поиск по `fts_vector` (`russian` + `simple`).
   - Расчёт итогового скора корреляции и классификация:
     - `NO_MATCH` → операция `CREATE_NODE`;
     - `EXACT_MATCH` (идентичное имя + высокое совпадение текста) → `TOUCH_NODE` (обновить `source_refs` без изменения текста);
     - `GRAY_ZONE` → передача в LLM-резолвер.
2. **`EntityResolverService` (LLM):**
   - Сравнение `summary` staging-вершины с лучшим(и) кандидатом(ами) из БЗ.
   - Решения LLM:
     - `MERGE` (дополнить/объединить `summary`, ключевые слова и теги);
     - `REPLACE` (заменить устаревшее описание новым, зафиксировав причину);
     - `SPLIT` / `CREATE` (разные сущности несмотря на похожесть).
   - Фиксация флага противоречия (`hasConflict`, `conflictReason`), если обнаружен конфликт фактов.
3. **`DiffPatchBuilder`:**
   - Формирование `GraphDiffPatch` (`nodes: Create/Update/Touch`, `edges: Upsert`, `contexts: Upsert`, `conflicts[]`, `stats`).

**Критерий готовности этапа 4:** юнит-тесты классификации корреляции, резолвинга (`MERGE`/`REPLACE`/`CREATE`) и генерации `GraphDiffPatch` проходят.

---

## Этап 5. Идемпотентный коммит в Apache AGE, API и Frontend

**Цель:** замкнуть сквозной цикл от кнопки «Начать импорт» до идемпотентного применения Diff-патча в Apache AGE и отображения результата в UI.

1. **`DiffPatchApplierService`:**
   - Выполнение Cypher `MERGE` (`ON CREATE SET` / `ON MATCH SET`) для узлов, направленных рёбер и контекстов в транзакции.
   - Атомарное обновление `public.knowledge_node_index`.
   - Поддержка auto-approve (коммит сразу при `conflicts.length === 0` и включённом режиме `autoApprove`) и staging/review режима (`status = 'review'` с ручным подтверждением).
2. **`ImportPipelineService` + `ImportController`:**
   - Фоновый запуск пайплайна с поэтапным сохранением `progress` (`chunking` → `extracting` → `summarizing` → `resolving` → `applying` / `review` → `done`).
   - Эндпоинты:
     - `POST /knowledge/:knowledgeId/import/:id/start`
     - `POST /knowledge/:knowledgeId/import/:id/approve`
   - Расширение DTO (`progress`, `diffPatch`, `resultSummary`, `errorMessage`).
3. **Frontend (`ImportPage`):**
   - Подключение `importService.start` и `importService.approve`.
   - Отображение прогресса, статуса (`review`, `failed`, `processing`, `done`, `pending`), списка операций Diff-патча и конфликтов в `ImportResult.tsx`.
   - Polling статуса импорта во время `processing`.

**Критерий готовности этапа 5:** `npm run build` на `backend` и `frontend` проходит без ошибок; все юнит-тесты пайплайна проходят; UI корректно запускает импорт и показывает статус/результат.

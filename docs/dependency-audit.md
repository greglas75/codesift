# Audyt zależności CodeSift MCP 0.26.16

> **[Wynik wdrożenia po akceptacji planu](#wdrozenie)** — 27 bezpośrednich zależności npm, 373 wpisy w głównym lockfile, 146 w grafie produkcyjnym i 87 zewnętrznych pakietów Cargo. Sekcje 1–12 zachowują punkt odniesienia z `origin/develop`.

**Prognoza sprzed wdrożenia (`b677c733`).** Z głównego `package.json` można usunąć `ignore`, `voyageai`, `@types/pg` i bezpośrednią deklarację `@modelcontextprotocol/core`. Zostałoby **26 z 30** zależności bezpośrednich. Przeniesienie `@modelcontextprotocol/sdk` do `devDependencies` razem z tymi czterema zmianami zmniejszyłoby graf produkcyjny z **247 do 154 wpisów** (−93, ok. 38%). W całym `package-lock.json` pozostałyby **372 z 379**. Różnica bierze się z zachowania testów zgodności z klientami v1. Obliczenia dotyczą grafu z badanego commita, przed aktualizacjami bezpieczeństwa. W samym etapie analizy kod, manifesty i pliki blokad pozostały bez zmian. [Sekcja 13](#wdrozenie) pokazuje wynik późniejszych zmian.

**Ryzyko w wydaniu 0.26.16.** Instalacja `codesift-mcp@0.26.16` w pustym projekcie rozwiązuje inne wersje niż `npm ci` w repozytorium. W tej symulacji npm i OSV zgodnie wskazują **38 ostrzeżeń w trzech paczkach**, w tym 25 wysokich. Cztery proponowane usunięcia i przeniesienie SDK **nie rozwiązują** tych ostrzeżeń. W Rust znaleziono 6 wpisów RustSec dotyczących 4 pakietów. Rozdzielam te trzy zestawy wyników.

Baza po `git fetch origin refs/heads/develop:refs/remotes/origin/develop` z 30 grudnia 2026 UTC to `origin/develop`, commit [a8bd4a1b1ae77af660aa0adb13856707677953cd](https://github.com/greglas75/codesift/commit/a8bd4a1b1ae77af660aa0adb13856707677953cd). `git rev-parse HEAD origin/develop` zwróciło dwukrotnie to samo SHA w odrębnym worktree `dependency-audit-develop-20261230`. [Metadane wydania npm](https://registry.npmjs.org/codesift-mcp/0.26.16) podały ten sam `gitHead`. Odwołania do plików w repozytorium w sekcjach 1–12 odnoszą się do tego SHA. Stan rejestrów i baz ostrzeżeń sprawdzono 30.12.2026.

[Bilans](#bilans) · [Decyzje npm](#decyzje) · [Bezpieczeństwo](#bezpieczenstwo) · [Małe PR-y](#plan) · [Reguły i wersje](#reguly) · [Dane testowe](#fixture) · [Punkty użycia](#uzycia) · [Wszystkie pośrednie npm](#posrednie) · [WASM, Lens i CI](#poza) · [Rust](#rust) · [Metoda i ograniczenia](#metoda) · [Kontrola kompletności i kontrargumenty](#kontrola)

<a id="bilans"></a>

## 1. Bilans i zakres

| Miara | Baza `a8bd4a1b` | Po proponowanym ograniczeniu | Różnica |
|---|---:|---:|---:|
| Zewnętrzne deklaracje głównego `package.json` | 30 = 15 zwykłych + 6 opcjonalnych + 9 dev | **26 = 12 + 5 + 9** | −4 |
| Bezpośrednie npm poza dev | 21 | **17** | −4 |
| Pełny `package-lock.json`, wpisy z wersją poza korzeniem | 379, w tym 349 wyłącznie pośrednich | **372**, w tym 346 wyłącznie pośrednich | −7 |
| Unikatowe nazwy w tym lockfile | 376 | **369** | −7 |
| Graf npm bez dev, z opcjonalnymi, wszystkie platformy | 247 wpisów / 244 nazwy | **154 / 153** | −93 wpisy |
| Graf wymagany po odcięciu również krawędzi opcjonalnych | 135 wpisów / 133 nazwy | **44 / 44** | −91 wpisów |
| Zewnętrzne deklaracje we wszystkich 21 `package.json`, z danymi testowymi | 50 deklaracji / 38 nazw | **46 / 34** | −4 |
| Wszystkie deklaracje npm, także 4 lokalne `workspace:*` | 54 | **50** | −4 |
| Reguły `overrides` / `resolutions` | 7 / 0 | 7 / 0 | 0 |
| Rust, oba pakiety, bez lokalnych | 23 bezpośrednie / 99 wpisów w `Cargo.lock` | **23 / 99** | 0 |
| Razem główny npm + Cargo, bez przykładowych aplikacji | 53 bezpośrednie / 478 wpisów | **49 / 471** | −4 / −7 |

**Zakres pomiaru.** `git ls-files -- package.json '*/package.json'` dało 21 plików. Obok głównego są szablony pięciu własnych binariów i 15 manifestów danych testowych. W głównym manifeście brak `workspaces` (`package.json:1–98`). Plik `tests/fixtures/turbo-pnpm-monorepo/pnpm-lock.yaml:1–6` zawiera tylko importer `.` z pustym `dependencies`, bez konkretnych paczek. Nie sumuję wersji hipotetycznych z faktycznym lockfile produktu. W `package-lock.json` są 380 kluczy `packages` wraz z korzeniem, 379 różnych par nazwa–wersja. Szczegóły i polecenia są w [sekcji 11](#metoda).

**Skąd bierze się 7 wpisów mniej.** Znikną `voyageai` wraz z `node-fetch`, `whatwg-url`, `webidl-conversions` i `tr46`, a także `ignore` i `@types/pg`. Po usunięciu bezpośredniej deklaracji `@modelcontextprotocol/core` ten sam pakiet nadal jest wymagany przez `@modelcontextprotocol/server` (`package-lock.json:1576`). Przeniesienie `@modelcontextprotocol/sdk` do dev zachowuje całość jego grafu na potrzeby testów. W produkcji samo przeniesienie daje **247 → 160**, a pozostałe zmiany kolejne **160 → 154**. Pozycje platformowe np. dla macOS i Windows nie muszą się zainstalować jednocześnie. W podziale deklaracji trzy zwykłe ubywają przez `ignore`, `core` i przeniesienie SDK. Ubywa jedna opcjonalna (`voyageai`). Bilans dev to `9 − 1 (@types/pg) + 1 (sdk) = 9`.

**Dwa dodatkowe warianty.** Wydanie npm zawiera po dwie kopie każdej z 13 gramatyk WASM. Scalenie kopii oszczędziłoby **12 653 579 B po rozpakowaniu**. Wariant Cargo bez nieużywanego w macierzy wydania celu SQLite/WASM może dać **99 → 87** wpisów, bez oszczędności w natywnym pliku na tych platformach. Oba warianty wymagają sprawdzenia konsumentów spoza repozytorium. Dowody są w [aneksie o publikacji](#poza) i [aneksie Rust](#rust).

<a id="decyzje"></a>

## 2. Wszystkie 30 deklaracji głównych npm

Pakietem deklarującym w tej tabeli jest `codesift-mcp` (`package.json:2`). **P** to `dependencies`, **O** oznacza `optionalDependencies`, **D** oznacza `devDependencies`. „Zakres” opisuje faktyczną rolę. Serwer MCP i CLI działają w Node. Żadnego z 30 pakietów nie zidentyfikowano w kodzie pobieranym przez przeglądarkę. Kompilacja uruchamia `tsc` (`package.json:8–23`, `tsconfig.json:2–11,36–37`). Dwa skrypty [Lens](#poza) pochodzą z CDN.

**Użycia** to punkty powiązania z paczką, łącznie z importami typów, mockami, bezpośrednimi komendami i konfiguracją. Dla pakietów `@types` wskazuję osobno dowody użycia w typach. Przykład z funkcją jest w wierszu, pełny wykaz miejsc w [indeksie](#uzycia). **Δ pośr.** to liczba wyłącznie pośrednich wpisów znikających z pełnego grafu po odjęciu jednej deklaracji. Nie zawiera samej paczki. ***** oznacza, że sama paczka też zostaje inną ścieżką. Kolumna jest symulacją usunięcia, niezależną od rekomendacji. Ryzyko ocenia zmianę, a przy pozostawieniu ryzyko ewentualnego usunięcia. Nakład to szacunek pracy nad decyzją, bez kolejki CI. `0 h` oznacza brak prac redukcyjnych. Poprawki wersji są wycenione osobno.

| Nazwa | Pakiet i linia | Użycia | Zakres | Decyzja | API, dowód i uzasadnienie | Δ pośr. | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@manypkg/get-packages` | P · `package.json:37` | 1 | backend | ZOSTAW | `getPackages(root)` rozpoznaje narzędzie i pakiety workspace. `fs` nie realizuje tych reguł, a lokalny parser jest awaryjny (`src/storage/workspace-resolver.ts:42–80`, `tests/storage/workspace-resolver.test.ts:28–43`). | 5 | wysokie | 0 h |
| `@modelcontextprotocol/core` | P · `package.json:38` | 0 | backend pośrednio | **USUŃ** | Tylko deklarację. Brak bezpośredniego importu również w wydaniu. `server` wymaga dokładnie `2.3.1` (`package-lock.json:1576`). `core` nadal będzie instalowane. | 0∗ | niskie | 0,5 h |
| `@modelcontextprotocol/node` | P · `package.json:39` | 1 | backend HTTP | ZOSTAW | `toNodeHandler` i `toWebRequest` łączą protokół z żądaniem i odpowiedzią Node. Samo `node:http` nie daje tego adaptera (`src/server.ts:269–271,333–350,434–443`). | 0 | wysokie | 0 h |
| `@modelcontextprotocol/sdk` | P · `package.json:40` | 19 | testy i benchmark, dziś w P | ZOSTAW | **Przenieść do `devDependencies`.** Klient v1 i testowy `McpServer` w 11 plikach. `Client.connect` sprawdza współpracę z serwerem v2 (`tests/server/worktree-progress.test.ts:5–6,28–29`, `src/server.ts:349`). Zmiana klienta osłabiłaby dowód zgodności. | 81 | niskie | 1–2 h |
| `@modelcontextprotocol/server` | P · `package.json:41` | 10 | backend, testy | ZOSTAW | `McpServer`, `registerTool`, `serveStdio` i `createMcpHandler` są głównym serwerem v2 (`src/server.ts:2–3,115,270,333,599`, `src/register-tools/runtime.ts:356`). Wymagany peer adaptera Node (`package-lock.json:1526–1527`). | 0∗ | wysokie | 0 h |
| `@mrleebo/prisma-ast` | P · `package.json:42` | 1 + 4 konfig. | backend, testy | ZOSTAW | `getSchema` i typy modeli dają AST schematu. Prostszy ekstraktor indeksu nie wystarcza do relacji (`src/tools/prisma-schema-tools.ts:4–25,400`). Vitest wskazuje odmianę ESM (`vitest.config.ts:5–10,35,66,158`). | 8 | wysokie | 0 h |
| `@parcel/watcher` | P · `package.json:43` | 1 | backend | ZOSTAW | `subscribe`, `AsyncSubscription`, `unsubscribe`. Przy `fs.watch` udokumentowano wyczerpanie deskryptorów na macOS (`src/storage/watcher.ts:4–21,30,91,137`). Wymaga testu dużych drzew na trzech systemach przed zamianą. | 15 | wysokie | 0 h |
| `@sanity-labs/secret-scan` | P · `package.json:44` | 1 + 2 mocki | backend, testy | ZOSTAW | `scan(content)` jest źródłem detekcji. Klasyfikacja i maskowanie uzupełniają skaner (`src/tools/secret-detectors.ts:2,13–26,97`). Własne reguły wymagałyby utrzymania i pomiarów jakości. | 0 | wysokie | 0 h |
| `get-tsconfig` | P · `package.json:45` | 2 | backend | ZOSTAW | `getTsconfig` oraz `createPathsMatcher` obsługują dziedziczenie i aliasy (`src/storage/workspace-resolver.ts:147`, `src/utils/tsconfig-paths.ts:131–136`). Kompilator TypeScript jest narzędziem dev, a Node nie interpretuje `tsconfig.json` przy uruchamianiu TS. | 1 | wysokie | 0 h |
| `graphology` | P · `package.json:46` | 1 | backend | ZOSTAW | `DirectedGraph` wraz z `hasNode/addNode` i `hasEdge/addEdge` dostarcza graf dla PageRank. Własna lista sąsiedztwa ma odrębny kontrakt (`src/utils/import-graph/metrics.ts:2,16–35`). | 1 | wysokie | 0 h |
| `graphology-metrics` | P · `package.json:47` | 2 | backend, test | ZOSTAW | `createRequire` ładuje `centrality/pagerank`. Wynik wpływa na wybór ważnych plików wiki (`src/utils/import-graph/metrics.ts:5–25`, `src/tools/wiki-hub-ranker.ts:42–71`). Nie odtwarzać algorytmu. | 7 | wysokie | 0 h |
| `ignore` | P · `package.json:48` | 0 | dziś w P, bez użycia | **USUŃ** | Ignorowane ścieżki wyznacza już `git ls-files` oraz dwa zbiory `Set` (`src/utils/walk/gitignore.ts:38–71`). `"ignore"` w `stdio` jest wartością opcji (`src/cli.ts:95`). | 0 | niskie | 0,5 h |
| `picomatch` | P · `package.json:49` | 8 | backend, skrypt | ZOSTAW | Kompilacja matcherów, `isMatch`, `scan`, `dot` i `matchBase` (`src/utils/glob.ts:10–16,48–55`, `src/utils/walk/filters.ts:59,75`, `src/utils/nextjs.ts:204`). `path.matchesGlob` dało [inne wyniki](#proby) i nie obejmuje całego zakresu Node. | 0∗ | wysokie | 0 h |
| `web-tree-sitter` | P · `package.json:50` | 80 | backend, typy i testy | ZOSTAW | `Parser.init`, `Language.load`, `new Parser`, `Query.matches` i typy węzłów. Parser WASM obsługuje zapytania także poza ścieżką natywną (`src/parser/parser-manager.ts:80,93–101`, `src/tools/ast-query-tools.ts:49–60,93`). | 0 | wysokie | 0 h |
| `zod` | P · `package.json:51` | 9 | backend, testy | ZOSTAW | `object`, `enum`, `literal`, `union`, `discriminatedUnion`, typy proste i ograniczenia argumentów MCP (`src/retrieval/retrieval-schemas.ts:3–30`, `src/register-tools.ts:152–169`). Testowy Ajv sprawdza gotowy JSON Schema. | 0∗ | wysokie | 0 h |
| `@anthropic-ai/sdk` | O · `package.json:54` | 1 + 1 mock | backend na żądanie | ZOSTAW | `messages.create`, bloki `content` i liczniki wejścia/wyjścia zasilają koszt dziennika (`src/tools/journal-llm-client.ts:121–149,192–199`). `fetch` nie zachowuje samodzielnie kontraktu i obsługi zmian API. | 7 | średnie | 0 h |
| `@huggingface/transformers` | O · `package.json:55` | 2 + 3 mocki | backend lokalny, instalacja | ZOSTAW | `pipeline` dla ekstrakcji cech i klasyfikacji par (`src/search/semantic.ts:593–618`, `src/search/reranker.ts:22–35`). Usunięcie odebrałoby tryb lokalny. Wywołanie usługi sieciowej zmienia warunki prywatności. | 68 | wysokie | 0 h |
| `openai` | O · `package.json:56` | 1 + 1 mock | backend na żądanie | ZOSTAW | `chat.completions.create`, `choices` i `usage` w dzienniku (`src/tools/journal-llm-client.ts:153–179`). Istniejący `fetchEmbeddings` zwraca wektory (`src/search/semantic.ts:235–256`), nie realizuje tego kontraktu. | 0 | średnie | 0 h |
| `pg` | O · `package.json:57` | 1 + 1 mock | backend na żądanie | ZOSTAW | Dynamiczny `Client`, `connect`, parametryzowane `query`, `end` do introspekcji PostgreSQL (`src/tools/pg-driver.ts:26,48–55`, `src/tools/pg-introspection.ts:310–312,328–329,349`). SQLite obsługuje inną bazę. | 5 | wysokie | 0 h |
| `voyageai` | O · `package.json:58` | 0 | dziś w O, bez użycia | **USUŃ** | Pozostawić dostawcę Voyage. `VoyageProvider.embed` korzysta już z `fetchEmbeddings` i wbudowanego `fetch` (`src/search/semantic.ts:235–243,263–279`). Pakiet nie jest potrzebny. | 4 | niskie | 0,5–1 h |
| `yaml` | O · `package.json:59` | 2 | backend na żądanie, benchmark | ZOSTAW | `parse` czyta frontmatter i dokumenty YAML (`src/tools/astro-content-collections/schema.ts:57–64,86–103`, `scripts/journal-retrieval-benchmark.ts:35`). Zamiana na obecne pośrednio `js-yaml` zmienia wyniki dla dat i kluczy scalających. [Porównanie](#proby). | 0 | wysokie | 0 h |
| `@biomejs/biome` | D · `package.json:62` | 2 CLI | lint | ZOSTAW | `biome lint` i `lint --write` (`package.json:30,34`), reguły m.in. nieużywanych importów w testach (`biome.json:4–15,20–27`). `tsc` wyklucza testy i skrypty (`tsconfig.json:36–37`). | 10 | średnie | 0 h |
| `@types/node` | D · `package.json:63` | 643 odwołania do Node | typy, również pośrednio przez protobufjs | ZOSTAW | `node:fs`, `node:crypto`, `node:module` i typy globalne, np. `NodeJS.Timeout` (`src/server.ts:21–23,247`). Kompilator wczytał 83 pliki deklaracji. Pośrednia dostępność zależy od pakietów opcjonalnych. | 0∗ | wysokie | 0 h |
| `@types/pg` | D · `package.json:64` | 0 | dev, bez użycia | **USUŃ** | `PgClientLike` i `PgModuleShape` są lokalne, `PG_SPECIFIER` ma typ `string` (`src/tools/pg-driver.ts:8–17,24–36,49`). Zwykły type-check i wariant z jawnym `--types` wczytały 0 plików tej paczki. | 0 | niskie | 0,5 h |
| `@types/picomatch` | D · `package.json:65` | 2 linie typów | budowanie, typy | ZOSTAW | `picomatch.Matcher` oraz `PicomatchOptions` są jawnie użyte (`src/utils/glob.ts:10,12`). `tsc` wczytał 5 plików deklaracji. Sam matcher JS nie zastępuje tych typów. | 0 | średnie | 0 h |
| `@vitest/coverage-v8` | D · `package.json:66` | 2 punkty | testy | ZOSTAW | `vitest run --coverage` wybiera provider `v8` z progami (`package.json:29`, `vitest.config.ts:69–75`). Dane z V8 wymagają integracji z Vitest. Identyczna wersja `vitest` jest wymaganym peerem. | 11 | średnie | 0 h |
| `ajv` | D · `package.json:67` | 1 | testy, dziś też przez SDK | ZOSTAW | `new Ajv` i 5 kompilacji eksportowanego JSON Schema (`tests/tools/wiki-manifest.test.ts:18,317–318,331–332,504–505,515–516,525–526`). Walidacja schematu przez niezależnego konsumenta chroni format eksportu. | 0∗ | średnie | 0 h |
| `tsx` | D · `package.json:68` | 20 | dev, skrypty, testy | ZOSTAW | Uruchamia TS w skryptach oraz jako loader procesu potomnego przy pracy ze źródeł (`package.json:25,31`, `src/tools/index-tools/out-of-process.ts:99–108`). Node 20 nie oferuje tego trybu, a ścieżki JS w TS wymagają rozwiązania. | 27 | wysokie | 0 h |
| `typescript` | D · `package.json:69` | 3 CLI + 1 próba | budowanie, opcjonalny LSP | ZOSTAW | `tsc`, `--noEmit`, emit JS i deklaracji (`package.json:23,30,34`, `tsconfig.json:4–14`). Node nie sprawdza typów. Wyszukiwanie `tsserver.js` nie gwarantuje jego dostępności (`src/lsp/lsp-servers.ts:103–115,130–135`). | 20 | wysokie | 0 h |
| `vitest` | D · `package.json:70` | 535 + 5 CLI | testy i konfiguracja | ZOSTAW | `describe`, `it`, `expect`, `expectTypeOf`, `vi`, hooki, `defineConfig` i `configDefaults`. Projekty, izolacja i konfiguracja mocków są częścią testów (`vitest.config.ts:1,38–45,77–109,151–159`). `node:test` nie jest zgodnym zamiennikiem API. | 0∗ | wysokie | 0 h |

W głównym manifeście decyzje obejmują **4 × USUŃ** oraz **26 × ZOSTAW**, w tym jeden pakiet do przeniesienia. Nie zaliczam do kategorii NATYWNE bibliotek, które już dziś nie są wywoływane. `fetch` i Git działają w obecnym kodzie. Szczegółowe przesłanki dla czterech usunięć i rezygnacji z WŁASNEGO KODU są [na końcu raportu](#kontrola).

<a id="bezpieczenstwo"></a>

## 3. Co otrzymuje odbiorca npm

### Repozytorium i wydanie mają różne grafy

[Reguły npm dotyczące overrides](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#overrides) są stosowane z projektu, który wykonuje instalację. [Zwykły package-lock](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/) nie narzuca wersji odbiorcy opublikowanej biblioteki. Potwierdza to porównanie `loadVirtual()` dla repozytorium i `buildIdealTree({add:['codesift-mcp@0.26.16']})` w pustym katalogu. Użyłem `@npmcli/arborist@9.9.1` dostarczonego z npm 11.19.1, bez `reify`, zapisu manifestu, instalacji i uruchamiania skryptów. To stan rejestru z dnia audytu, przed selekcją binariów dla hosta.

| Zapytanie o wersje | Liczba wpisów | Pakiety z ostrzeżeniami | Identyfikatory GHSA | Wysokie / umiarkowane / niskie |
|---|---:|---:|---:|---:|
| `npm audit --package-lock-only --ignore-scripts --json` oraz OSV na wszystkich wpisach | 379 | 3 | 4 | 0 / 2 / 2 |
| To samo drzewo z pominięciem dev | 247 | 3 | 4 | 0 / 2 / 2 |
| Idealne drzewo odbiorcy, npm Bulk i OSV | 260, w tym 1 CodeSift i 5 własnych platform | 3 | 38 | 25 / 9 / 4 |

W obu wynikach liczba krytycznych GHSA wyniosła 0. `npm audit` zakończył się kodem 1 w obu wariantach repozytorium. Jego `metadata.vulnerabilities` grupuje po pakiecie i najwyższym poziomie, stąd `low=1, moderate=2, high=0, critical=0, total=3`. W tabeli liczę identyfikatory. Dla odbiorcy porównałem identyfikatory z `POST /-/npm/v1/security/advisories/bulk` i `POST /v1/querybatch`, zgodność 38/38. Wyników tych drzew nie należy dodawać. Dopasowanie numeru wersji nie rozstrzyga osiągalności podatnej operacji.

### F1. Trzy ścieżki ostrzeżeń w opublikowanym produkcie

<!-- Verified-against: a8bd4a1b1ae77af660aa0adb13856707677953cd -->

| Ścieżka i wersja u odbiorcy | Wynik kontroli | Dowód i zalecenie |
|---|---|---|
| `@huggingface/transformers@3.8.1` → `onnxruntime-node@1.21.0` → `tar@7.5.24` | 33 GHSA, w tym 21 wysokich | Manifest Transformers wskazuje dokładnie 1.21.0 (`package-lock.json:881`). [Manifest ONNX 1.21.0](https://registry.npmjs.org/onnxruntime-node/1.21.0) wymaga `tar ^7.0.1`. W jego archiwum `script/install.js:24,123` ładuje `tar` i wywołuje `tar.t`. To ścieżka instalacji. Nie potwierdzono wywołania każdego opisanego wariantu ani wejścia kontrolowanego przez użytkownika. Usunąć tę gałąź w dystrybucji bez utraty wspieranych binariów. |
| Ten sam Transformers → `sharp@0.34.5` | 3 wysokie GHSA | Wymóg `^0.34.1` w `package-lock.json:883`. W archiwum Transformers `@huggingface/transformers/src/utils/image.js:17,183,820` przetwarza obrazy. Własne potoki operują na tekście (`src/search/semantic.ts:614–619`, `src/search/reranker.ts:26–33`). Nie potwierdzono przetwarzania niezaufanego obrazu. Wymagać wersji co najmniej 0.35.5 dla tych trzech alertów i sprawdzić zgodność API. |
| `@mrleebo/prisma-ast@0.15.0` → `chevrotain@11.2.0`, `@chevrotain/gast` i `@chevrotain/cst-dts-gen` → `lodash-es@4.17.23` | 1 wysoki, 1 umiarkowany GHSA | Trzy dokładne wymagania (`package-lock.json:368,378,2980`). Przykłady z archiwów to `@chevrotain/gast/lib/src/model.js:1` oraz `@chevrotain/cst-dts-gen/lib/src/generate.js:1`. Brak potwierdzenia przepływu danych z `getSchema` (`src/tools/prisma-schema-tools.ts:400`) do operacji z alertów. Docelowo co najmniej 4.18.1 albo wydanie konsumenta bez tej gałęzi. |

**Jak uniknąć regresji.** W repozytorium `onnxruntime-node@1.23.2` używa `adm-zip` (`package-lock.json:4469–4484`, archiwum `script/install-utils.js:11,156`). Weryfikacja `dist.integrity` i lista plików w trzech archiwach ONNX wykazały binaria `darwin/x64` i `darwin/arm64` dla 1.21.0 i 1.23.2. W 1.31.1 obecny był z tej pary tylko `darwin/arm64`. [Transformers 4.4.0](https://registry.npmjs.org/@huggingface%2ftransformers/4.4.0) wymaga 1.31.1 i `sharp ^0.35.6`. To powód do weryfikacji macOS Intel przed zmianą głównej wersji, zgodny z `git show -s bb60b4ec` i macierzą `.github/workflows/release.yml:44–51`.

Sprawdzić najpierw poprawione wydania bibliotek nadrzędnych. Gdy nie zapewniają zgodnych wersji, dla dystrybuowanego CLI porównać w izolacji [publikowalny npm-shrinkwrap.json](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) z aktualnym modelem publikacji. Zmierzyć ponownie instalację do pustego prefiksu i globalną, również po dopisaniu binariów w `scripts/publish-native-packages.mjs:104–112`. Weryfikować też ścieżkę naprawczą `npm install --no-save` (`src/install-check.ts:71–81,96–102,162–171`). Nie rekomenduję wydania takiego pliku bez testu odświeżania wersji i dystrybucji natywnej.

### F2. Cztery ostrzeżenia w repozytorium

<!-- Verified-against: a8bd4a1b1ae77af660aa0adb13856707677953cd -->

| Wpis z lockfile | Wymaga | Wynik npm i OSV | Co sprawdzić w PR |
|---|---|---|---|
| `hono@4.13.23`, `package-lock.json:3715` | Adapter Node, SDK v1 i peer serwera Hono (`package-lock.json:860,1521,1546`) | [CVE-2026-154431](https://github.com/advisories/GHSA-fchq-xxfc-3c5m), niskie. Poprawka 4.13.26 | Dotyczy adaptera AWS Lambda. W CodeSift działa `node:http` (`src/server.ts:269–271,354`). Podnieść w linii 4 i sprawdzić HTTP, `roots` i klientów v1. Przeniesienie SDK v1 nie usuwa Hono. |
| `protobufjs@7.6.5`, `package-lock.json:4793` | `onnxruntime-web` (`package-lock.json:882,4499`) | [CVE-2026-137194](https://github.com/advisories/GHSA-vr58-973w-rrxh), umiarkowane i [CVE-2026-137193](https://github.com/advisories/GHSA-85hq-9rm8-3w8q), niskie. Poprawki 7.6.6 | `onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js:4` ładuje `protobufjs/minimal`. Transformers rozróżnia silnik Node i web (`@huggingface/transformers/src/backends/onnx.js:23–24,64,89` w paczce). Nie potwierdzono ścieżki do wadliwego dekodowania lub `Any.fromObject`. Odświeżyć 7.x, sprawdzić modele i zamykanie procesu. |
| `semver@7.8.5`, `package-lock.json:4968` | `global-agent` i `sharp` (`package-lock.json:3563,5064`) | [CVE-2026-137201](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), umiarkowane. Poprawka 7.8.6 | Alert dotyczy parsowania zakresów. Importy w archiwach `sharp/dist/libvips.mjs:8` i `global-agent/dist/factories/createGlobalProxyAgent.js:14`. Brak dowodu wejścia z repozytorium użytkownika do tej funkcji. Podnieść w linii 7 i zweryfikować instalację. |

Wynik `npm audit` ma `fixAvailable=true` dla wszystkich trzech nazw. W symulacji odbiorcy już rozwiązano `hono@4.13.28`, `protobufjs@7.6.6` i `semver@7.8.6`. Z kolei RustSec wskazuje cztery podatności oraz dwa ostrzeżenia o niepoprawnych założeniach bezpieczeństwa pamięci w czterech paczkach. Działania dla SQLite, Serde, Tokio i testowego Rustix opisano [osobno](#rust).

### F3. Skrypty, pochodzenie i wsparcie środowisk

<!-- Verified-against: a8bd4a1b1ae77af660aa0adb13856707677953cd -->

Zestawienie `packages[*].hasInstallScript` z `scripts.preinstall/install/postinstall` dla tych samych 379 wersji w publicznym rejestrze dało pięć zgodnych wpisów poza projektem. Treść pochodzi z metadanych, bez uruchamiania skryptów podczas pobierania archiwów.

| Wersja | Hook | Skąd trafia |
|---|---|---|
| `@parcel/watcher@2.6.0` | `install → node scripts/build-from-source.js` | backend, `package-lock.json:1617` |
| `esbuild@0.28.1` | `postinstall → node install.js` | `tsx`, `package-lock.json:3205,5335` |
| `fsevents@2.3.3` | `install → node-gyp rebuild` | opcjonalny dla systemu, `tsx` i Vite, `package-lock.json:3479,5344,5475` |
| `onnxruntime-node@1.23.2` | `postinstall → node ./script/install` | lokalny model, `package-lock.json:881,4469–4475` |
| `protobufjs@7.6.5` | `postinstall → node scripts/postinstall` | ONNX web, `package-lock.json:4499,4793` |

- W projekcie `postinstall.mjs:5–8` sprawdza obecność `dist`. W opublikowanej paczce `src/postinstall.ts:22–33` uruchamia konfigurację klientów i kontrolę instalacji. `.npmrc:10–14` opisuje ograniczenie opcji CUDA. W drzewie odbiorcy dochodzi `sharp@0.34.5` z `install → node install/check.js || npm run build` ([manifest](https://registry.npmjs.org/sharp/0.34.5)). Obecny smoke test używa `--ignore-scripts --no-audit` (`scripts/release-smoke.sh:20–21`), więc sam nie weryfikuje tych dwóch obszarów.
- W `package-lock.json` wszystkie 379 wersji pochodzi z `registry.npmjs.org` i ma `integrity` zgodne z `dist.integrity`. Dla 379/379 zweryfikowano [podpis rejestru npm](https://docs.npmjs.com/about-registry-signatures/) przez `crypto.verify` i [publiczne klucze](https://registry.npmjs.org/-/npm/v1/keys). Przy 143/379 jest pole `dist.attestations`. Nie weryfikowano łańcucha poświadczeń wydawcy. Pole `deprecated` dotyczy jednej pozycji, `boolean@3.2.0` z `global-agent` i `roarr` (`package-lock.json:2913,3559,4899`).
- Licencje z lockfile i rejestru były zgodne dla 379/379 wpisów. W 14 identyfikatorach występuje `LGPL-3.0-or-later` w wariantach `@img/sharp-*` (np. `package-lock.json:959`), w 12 występuje `MPL-2.0`. Przed redystrybucją binariów sprawdzić wymagane informacje licencyjne dla faktycznie pakowanych komponentów. Sam projekt ma również rozbieżność nazw. `package.json:5` i `npm/darwin-arm64/package.json:15` podają `BSL-1.1`, natomiast `LICENSE:1–18` oraz `Cargo.toml:11` wskazują Business Source License. Zweryfikować właściwy identyfikator z właścicielem przed zmianą. Na [liście SPDX](https://spdx.org/licenses/) identyfikatorem Business Source License 1.1 jest [BUSL-1.1](https://spdx.org/licenses/BUSL-1.1.html). Brak tam `BSL-1.1`. [BSL-1.0](https://spdx.org/licenses/BSL-1.0.html) oznacza Boost Software License.
- `package.json:83–85` deklaruje Node od 20.0.0. Zależność `@mrleebo/prisma-ast` wymaga co najmniej 20.19.0, opcjonalny `openai` co najmniej 22, a Vitest ma odrębne zakresy od 22.12 (`package-lock.json:1593,4516,5556`). CI testuje 24 (`.github/workflows/test.yml:25–31`). Zanim projekt zmieni dolną granicę, ustalić rzeczywiście wspierane środowiska i sprawdzić najniższe z nich. [Natywna obsługa TypeScript](https://nodejs.org/api/typescript.html#type-stripping) i [path.matchesGlob](https://nodejs.org/api/path.html#pathmatchesglobpath-pattern) nie zapewniają zgodności obecnych funkcji na całym deklarowanym zakresie.

<details>
<summary>Identyfikatory 38 ostrzeżeń z symulacji instalacji odbiorcy</summary>

Dla każdej pozycji podaję link do właściwego rekordu. Klasyfikacja pochodzi z odpowiedzi npm Bulk i pola `database_specific.severity` OSV. Nie stwierdzono wpisów z `withdrawn`.

| Pakiet | Poziom | Liczba | Rekordy |
| --- | --- | --- | --- |
| `lodash-es@4.17.23` | wysokie | 1 | [GHSA-r5fr-rjxr-66jc](https://github.com/advisories/GHSA-r5fr-rjxr-66jc) |
| `lodash-es@4.17.23` | umiarkowane | 1 | [GHSA-f23m-r3pf-42rh](https://github.com/advisories/GHSA-f23m-r3pf-42rh) |
| `sharp@0.34.5` | wysokie | 3 | [GHSA-f88m-g3jw-g9cj](https://github.com/advisories/GHSA-f88m-g3jw-g9cj), [GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c), [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w) |
| `tar@7.5.24` | wysokie | 21 | [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm), [GHSA-343g-5v7x-x325](https://github.com/advisories/GHSA-343g-5v7x-x325), [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339), [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6), [GHSA-5qxq-cgm8-6j7r](https://github.com/advisories/GHSA-5qxq-cgm8-6j7r), [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r), [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945), [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [GHSA-9239-v992-p74f](https://github.com/advisories/GHSA-9239-v992-p74f), [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83), [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x), [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv), [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5), [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg), [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73), [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4), [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m), [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27), [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x), [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh), [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9) |
| `tar@7.5.24` | umiarkowane | 8 | [GHSA-5mp5-f8vr-fwgg](https://github.com/advisories/GHSA-5mp5-f8vr-fwgg), [GHSA-5vw7-xqq4-x9hg](https://github.com/advisories/GHSA-5vw7-xqq4-x9hg), [GHSA-8282-h5g3-523j](https://github.com/advisories/GHSA-8282-h5g3-523j), [GHSA-844h-fxvq-x544](https://github.com/advisories/GHSA-844h-fxvq-x544), [GHSA-fv35-hr65-fh5c](https://github.com/advisories/GHSA-fv35-hr65-fh5c), [GHSA-p4w4-63wp-74wq](https://github.com/advisories/GHSA-p4w4-63wp-74wq), [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p), [GHSA-qm2x-gh7j-rqqf](https://github.com/advisories/GHSA-qm2x-gh7j-rqqf) |
| `tar@7.5.24` | niskie | 4 | [GHSA-2h56-6pjq-xv8m](https://github.com/advisories/GHSA-2h56-6pjq-xv8m), [GHSA-9pfw-68pj-348w](https://github.com/advisories/GHSA-9pfw-68pj-348w), [GHSA-hjrx-998g-jwmr](https://github.com/advisories/GHSA-hjrx-998g-jwmr), [GHSA-q375-c72j-q2hj](https://github.com/advisories/GHSA-q375-c72j-q2hj) |

</details>

<a id="plan"></a>

## 4. Kolejność małych PR-ów

Wszystkie pozycje są propozycjami. Nakład jest szacunkiem dla jednego autora. W każdym PR porównać listę nazw i wersji przed zmianą i po niej. Odświeżanie innych wersji prowadzić oddzielnie, żeby można było niezależnie wycofać każdą zmianę.

| Kolejność | Zmiana po akceptacji | Oczekiwany efekt | Warunek przyjęcia | Ryzyko i praca |
|---|---|---|---|---|
| 1 | Sprawdzić paczkę z perspektywy odbiorcy przed wydaniem. Dodać do procesu próbę rozwiązania tarballa w pustym katalogu i porównanie ostrzeżeń z repozytorium. | Wykrycie rozbieżności 4 i 38 GHSA, także po zmianie upstream. Bez zmian runtime. | Badanie obejmuje wariant z opcjonalnymi i zwykły tryb pracy CLI. Jeżeli instalator naprawia model, trzeba też sprawdzić lockfile naprawy i wczytać zainstalowany model. Porównanie z `scripts/release-smoke.sh:16–40` i etapem publikacji `.github/workflows/release.yml:149–170`. | niskie, 2–4 h |
| 2 | Przenieść `@modelcontextprotocol/sdk` z `dependencies` do `devDependencies` bez zmiany wersji (`package.json:40`). | Największa redukcja w symulacji dla produkcji. **−87** w obecnym grafie, pełny lock bez zmiany liczby. | Z paczki bez dev uruchomić stdio i HTTP, listę narzędzi, `roots` i pracę po restarcie. Klient v1 działa z osobnego projektu testowego. Uruchomić 10 plików testów z [indeksu](#uzycia), pozostawić benchmark. | niskie, 1–2 h |
| 3 | Wycofać nieużywaną deklarację `voyageai` (`package.json:58`). | **−5** w pełnym i produkcyjnym grafie. | Potwierdzić żądania `query` i `document`, obsługę błędów, limit czasu i dostępność lokalnych modeli. Zweryfikować, że opcjonalne peery `@huggingface/transformers` i `onnxruntime-node` z `package-lock.json:5627–5635` pozostają osiągalne inną drogą. | niskie, 0,5–1 h |
| 4 | Skreślić `ignore`, `@types/pg` i deklarację `@modelcontextprotocol/core` (`package.json:48,64,38`). | **−2** w pełnym grafie, **−1** poza dev, trzy deklaracje mniej. | `tsc --noEmit`, testy ignorowania Git, ładowanie `pg` przy obecności i braku sterownika, import serwera w świeżej instalacji. `core` ma zostać pod `server`. | niskie, 1–2 h |
| 5 | Odświeżyć wersje `hono`, `protobufjs` i `semver` w dopuszczalnych zakresach. | Usunięcie czterech wskazanych ostrzeżeń w lockfile. | Powtórzyć npm i OSV, testy HTTP i dostępność obu backendów ONNX. Kontrola rzeczywistych wersji i braku nowych ostrzeżeń. | średnie, 2–4 h |
| 6a | Osobno zabezpieczyć rozwiązywanie `lodash-es` w dystrybucji. | Usunięcie dwóch wskazanych GHSA z drzewa odbiorcy. | Ponowić symulację z PR 1, uruchomić parser i testy relacji Prisma. [Prisma AST 0.16.0](https://registry.npmjs.org/@mrleebo%2fprisma-ast/0.16.0) wymaga Node ≥22. Nie wprowadzać tej zmiany po cichu. | średnie, 0,5–1 dnia |
| 6b | Naprawić rozwiązywanie ONNX i `sharp` w dystrybucji, niezależnie od 6a. | Usunięcie 33 + 3 wskazanych GHSA. Nie zakładać przy tym konkretnej liczby paczek. | Pusta instalacja, uruchomienie z kontrolowanymi skryptami w izolacji, Apple Silicon i Intel, Linux z wyłączonym pobieraniem CUDA, Windows, sprawdzenie działania lokalnego modelu i trybu bez niego. Wymagany ponowny pomiar instalacji u odbiorcy. | wysokie, 1–3 dni |
| 7 | Ograniczyć publikację WASM do jednego katalogu po sprawdzeniu odczytów spoza repozytorium. | **−12 653 579 B** po rozpakowaniu, 0 paczek. | Porównać `npm pack`, załadować wszystkie gramatyki z archiwum przy wyłączonym module natywnym. Uwzględnić `README.md:910–916`. | średnie, 0,5–1 dnia |
| 8 | Przypiąć 7 pobrań WASM, które nie mają wersji, i weryfikować sumy, także w cache. | Powtarzalność buildów i zgodność z Rust. | Sprawdzić 13 sum i zgodność ekstrakcji z Rust według `crates/codesift-core/Cargo.toml:26–42`. | średnie, 0,5 dnia |

**Priorytet bezpieczeństwa.** Prace 5, 6a, 6b i niezależne poprawki Rust R1–R3 można prowadzić równolegle z małymi redukcjami po ustaleniu pomiaru w PR 1. Przed wydaniem liczy się wynik na artefakcie, a nie kolejność numerów PR. Scenariuszy z innymi wersjami bibliotek nie sumuję z prognozą `372/154`. Po R1 ponownie ocenić wariant SQLite dla WebAssembly.

<a id="reguly"></a>

## 5. Reguły wymuszania wersji i duplikaty

W `package.json:72–82` występuje sześć kluczy najwyższego poziomu, siedem wartości końcowych. `"."` wymusza sam `onnxruntime-node`. `adm-zip` jest regulowane wyłącznie pod nim. Reguła nie dodaje nowego korzenia. **Δ reguły = 0** oznacza, że samo skreślenie polityki nie usuwa krawędzi wymagania. Ponowne rozwiązanie zakresów może za to dodać pakiety, np. `tar`. Hipotetyczne Δ dla samego pakietu podaję w [aneksie pośrednich](#posrednie). Liczę bezpośrednie wymagania pasujące do reguły i podaję ich linie w `package-lock.json`, osobno od opcjonalnych peerów. Nakład pozostawienia każdej reguły to 0 h.

| Reguła w `codesift-mcp` | Deklaracja | Użycia | Decyzja | Uzasadnienie i aktywna wersja | Δ reguły | Ryzyko | Praca |
|---|---|---:|---|---|---:|---|---|
| `lodash-es` ≥4.18.1 | `package.json:73` | 3 | ZOSTAW | 4.18.1 zamiast żądanego 4.17.23 na liniach 368, 378 i 2980. Porównanie powyżej wykazuje różnicę dwóch GHSA u odbiorcy. | 0 | wysokie | 0 h |
| `esbuild` 0.28.1 | `package.json:74` | 1 + peer opcj. | ZOSTAW | `tsx` wymaga `~0.28.0` (5335), Vite dopuszcza opcjonalnie (5481). Zbadać powód blokady przed dopuszczeniem poprawki 0.28.2. Samo zdjęcie blokady nie usuwa kompilatora. | 0 | średnie | 0 h |
| `brace-expansion@2` ^2.1.2 | `package.json:75` | 0 | ZOSTAW | Brak tej nazwy w 379 wpisach. `git show -s f29ad571` dokumentuje ochronę przed wersją 2.0.3. Usunięcie nie przynosi oszczędności. Wrócić do reguły, gdy automatyczna kontrola zablokuje powrót podatnej wersji. | 0 | niskie | 0 h |
| `sharp` ^0.35.0 | `package.json:76` | 1 | ZOSTAW | 0.35.5 wobec `^0.34.1` (883). Dolna granica 0.35.0 nie gwarantuje obecnego poziomu poprawek, patrz [GHSA-wq5f-xc86-pv6w](https://github.com/advisories/GHSA-wq5f-xc86-pv6w). Sprawdzić też drzewo użytkownika. | 0 | wysokie | 0 h |
| `@hono/node-server` ^2.0.5 | `package.json:77` | 2 | ZOSTAW | 2.1.11 wobec wymagań 1520 i 1536. Adapter `@modelcontextprotocol/node@2.1.1` podaje tylko 1.x. Najpierw sprawdzić [2.1.3](https://registry.npmjs.org/@modelcontextprotocol%2fnode/2.1.3) z obsługą 2.x i utrzymać zgodność HTTP. | 0 | wysokie | 0 h |
| `onnxruntime-node` → `.` 1.23.2 | `package.json:78–79` | 1 + peer opcj. | ZOSTAW | Transformers wymaga 1.21.0 (881), a Voyage ma opcjonalny peer (5628). Linia 1.23.2 zachowuje Intel Mac i omija gałąź `tar`, zob. `git show -s bb60b4ec` oraz pomiar trzech paczek powyżej. | 0 | wysokie | 0 h |
| `onnxruntime-node` → `adm-zip` 0.6.1 | `package.json:80` | 1 | ZOSTAW | 0.6.1 zastępuje `^0.5.16` (4482) w instalatorze. `git show -s bb60b4ec` wyjaśnia ochronę czytnika archiwum. Sprawdzić pobieranie i rozpakowanie przed zmianą. | 0 | wysokie | 0 h |

**Dwie nazwy mają wiele wersji.** Dla `content-type` zakresy `^1.0.5` (1539, 3334) oraz `^2.1.0` i `^2.0.0` (2883, 5366) dają odpowiednio 1.0.5, 2.1.0 i 2.0.0 (`package-lock.json:2996,2900,5378`). Dwie wersje 2.x mają wspólny zakres, ale są zagnieżdżone u innych rodziców, a na górze jest 1.x. Cała trójka opuszcza produkcję w PR 2. W dev pozostawić do czasu wykazania netto mniejszego drzewa po rozłożeniu zależności przez npm. Narzucanie jednego głównego numeru zmieniłoby kontrakt.

Dwa `onnxruntime-common` mają dokładne wymagania `1.23.2` i `1.22.0-dev.20250409-89f8206ba4` (`package-lock.json:4484,4497,4462,4502`). Ujednolicanie wymaga zgodnych wydań obu silników. Nie wymuszać wspólnego API niezależnie od nich. W obu przypadkach decyzję ZOSTAW widać w wierszach konkretnych wersji. Wersje React, Next, Zod, TypeScript i Vitest z próbek testowych nie są równoległymi instalacjami w tym lockfile.

Dla nieaktywnej reguły `brace-expansion@2` nie istnieje wersja z lockfile, dla której można ocenić skrypty i ostrzeżenia. Odczyt [metadanych npm](https://registry.npmjs.org/brace-expansion) pokazał tag `latest` 5.1.6 z 17.12.2026, licencję MIT i brak skryptów instalacyjnych, OSV zwróciło 0 dla 5.1.6. Nie jest to wersja 2.x wskazana w selektorze.

### Wersje, licencje, skrypty i wymagane peery bezpośrednich npm

Odczyt `GET https://registry.npmjs.org/<nazwa>`, z ukośnikiem w nazwie zakresowej zakodowanym jako `%2f`. Link prowadzi do metadanych. Kolejne kolumny zawierają zakres, wiersz w `package-lock.json`, konkretną wersję z datą publikacji oraz tag `latest` z datą UTC. Gdy najpóźniej opublikowano inny numer (także beta lub poprawkę starszej linii), dopisuję go po ↳. Licencja i skrypt dotyczą wersji z lockfile. **—** w kolumnie skryptu oznacza brak `preinstall`, `install` i `postinstall`. GHSA liczę dla samej paczki oraz osobno dla osiągalnych następców. Ta sama podatność pośrednia może pojawić się przy więcej niż jednym rodzicu. Peery wymagane pochodzą z `peerDependencies` bez `peerDependenciesMeta.optional`.

| Pakiet | Zakres | Lock · wersja · data | npm latest · data | Licencja | Skrypt | GHSA własne / niżej | Wymagany peer |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `@manypkg/get-packages` | `^3.1.0` | `L1475` · 3.1.0 · 2025-07-25 | [3.1.0](https://registry.npmjs.org/@manypkg%2fget-packages) · 2025-07-25 | MIT | — | 0 / 0 | — |
| `@modelcontextprotocol/core` | `^2.3.1` | `L1502` · 2.3.1 · 2026-10-05 | [2.6.0](https://registry.npmjs.org/@modelcontextprotocol%2fcore) · 2026-12-17 | Apache-2.0 | — | 0 / 0 | — |
| `@modelcontextprotocol/node` | `^2.1.1` | `L1514` · 2.1.1 · 2026-10-02 | [2.1.3](https://registry.npmjs.org/@modelcontextprotocol%2fnode) · 2026-12-17 | Apache-2.0 | — | 0 / 1 | `@modelcontextprotocol/server ^2.3.0` |
| `@modelcontextprotocol/sdk` | `^1.0.0` | `L1530` · 1.32.1 · 2026-10-05 | [1.32.3](https://registry.npmjs.org/@modelcontextprotocol%2fsdk) · 2026-12-17 | MIT | — | 0 / 1 | — |
| `@modelcontextprotocol/server` | `^2.3.1` | `L1570` · 2.3.1 · 2026-10-05 | [2.6.0](https://registry.npmjs.org/@modelcontextprotocol%2fserver) · 2026-12-17 | Apache-2.0 | — | 0 / 0 | — |
| `@mrleebo/prisma-ast` | `^0.15.0` | `L1583` · 0.15.0 · 2026-03-16 | [0.16.0](https://registry.npmjs.org/@mrleebo%2fprisma-ast) · 2026-05-11 | MIT | — | 0 / 0 | — |
| `@parcel/watcher` | `^2.6.0` | `L1617` · 2.6.0 · 2026-07-20 | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher) · 2026-07-20 | MIT | install | 0 / 0 | — |
| `@sanity-labs/secret-scan` | `^1.1.0` | `L2289` · 1.1.0 · 2026-02-16 | [1.1.0](https://registry.npmjs.org/@sanity-labs%2fsecret-scan) · 2026-02-16 | MIT | — | 0 / 0 | — |
| `get-tsconfig` | `^4.14.0` | `L3540` · 4.14.3 · 2026-08-17 | [4.14.8](https://registry.npmjs.org/get-tsconfig) · 2026-12-18 | MIT | — | 0 / 0 | — |
| `graphology` | `^0.26.0` | `L3599` · 0.26.0 · 2025-01-26 | [0.26.0](https://registry.npmjs.org/graphology) · 2025-01-26 | MIT | — | 0 / 0 | `graphology-types >=0.24.0` |
| `graphology-metrics` | `^2.4.2` | `L3624` · 2.4.2 · 2026-09-02 | [2.4.2](https://registry.npmjs.org/graphology-metrics) · 2026-09-02 | MIT | — | 0 / 0 | `graphology-types >=0.20.0` |
| `ignore` | `^7.0.6` | `L3760` · 7.0.6 · 2026-07-10 | [7.0.18](https://registry.npmjs.org/ignore) · 2026-12-15 | MIT | — | 0 / 0 | — |
| `picomatch` | `^4.0.4` | `L4692` · 4.0.7 · 2026-08-24 | [4.0.7](https://registry.npmjs.org/picomatch) · 2026-08-24 | MIT | — | 0 / 0 | — |
| `web-tree-sitter` | `^0.26.11` | `L5639` · 0.26.11 · 2026-07-12 | [0.27.3](https://registry.npmjs.org/web-tree-sitter) · 2026-12-14 | MIT | — | 0 / 0 | — |
| `zod` | `^4.3.6` | `L5723` · 4.6.7 · 2026-10-12 | [4.6.7](https://registry.npmjs.org/zod) · 2026-10-12 | MIT | — | 0 / 0 | — |
| `@anthropic-ai/sdk` | `^1.14.0` | `L56` · 1.14.0 · 2026-11-24 | [1.25.0](https://registry.npmjs.org/@anthropic-ai%2fsdk) · 2026-12-22 | Apache-2.0 | — | 0 / 0 | — |
| `@huggingface/transformers` | `^3.0.0` | `L873` · 3.8.1 · 2025-12-02 | [4.4.0](https://registry.npmjs.org/@huggingface%2ftransformers) · 2026-12-28 | Apache-2.0 | — | 0 / 3 | — |
| `openai` | `^7.65.0` | `L4509` · 7.65.0 · 2026-11-26 | [7.82.1](https://registry.npmjs.org/openai) · 2026-12-23 | Apache-2.0 | — | 0 / 0 | — |
| `pg` | `^8.12.0` | `L4588` · 8.22.0 · 2026-06-19 | [8.23.1](https://registry.npmjs.org/pg) · 2026-09-30 | MIT | — | 0 / 0 | — |
| `voyageai` | `^0.4.0` | `L5614` · 0.4.0 · 2026-06-15 | [0.6.1](https://registry.npmjs.org/voyageai) · 2026-12-06 | MIT | — | 0 / 0 | — |
| `yaml` | `^2.9.0` | `L5707` · 2.9.0 · 2026-05-11 | [2.9.1](https://registry.npmjs.org/yaml) · 2026-09-11<br>↳ `3.0.0-2` · 2026-09-11 | ISC | — | 0 / 0 | — |
| `@biomejs/biome` | `^2.5.7` | `L149` · 2.6.9 · 2026-11-24 | [2.6.12](https://registry.npmjs.org/@biomejs%2fbiome) · 2026-12-22 | MIT OR Apache-2.0 | — | 0 / 0 | — |
| `@types/node` | `^26.6.5` | `L2327` · 26.6.5 · 2026-10-09 | [26.6.12](https://registry.npmjs.org/@types%2fnode) · 2026-12-10 | MIT | — | 0 / 0 | — |
| `@types/pg` | `^8.11.0` | `L2337` · 8.20.0 · 2026-03-20 | [8.23.1](https://registry.npmjs.org/@types%2fpg) · 2026-08-17 | MIT | — | 0 / 0 | — |
| `@types/picomatch` | `^4.0.2` | `L2349` · 4.0.3 · 2026-04-03 | [4.0.3](https://registry.npmjs.org/@types%2fpicomatch) · 2026-04-03 | MIT | — | 0 / 0 | — |
| `@vitest/coverage-v8` | `^5.0.3` | `L2696` · 5.1.2 · 2026-11-25 | [5.1.2](https://registry.npmjs.org/@vitest%2fcoverage-v8) · 2026-11-25<br>↳ `5.2.0-beta.3` · 2026-12-16 | MIT | — | 0 / 0 | `vitest 5.1.2` |
| `ajv` | `^8.20.0` | `L2815` · 8.20.0 · 2026-04-24 | [8.21.0](https://registry.npmjs.org/ajv) · 2026-12-26 | MIT | — | 0 / 0 | — |
| `tsx` | `^4.23.15` | `L5328` · 4.23.15 · 2026-09-20 | [4.23.18](https://registry.npmjs.org/tsx) · 2026-12-29 | MIT | — | 0 / 0 | — |
| `typescript` | `^7.0.2` | `L5391` · 7.0.2 · 2026-07-08 | [7.1.2](https://registry.npmjs.org/typescript) · 2026-12-17 | Apache-2.0 | — | 0 / 0 | — |
| `vitest` | `^5.0.3` | `L5531` · 5.1.2 · 2026-11-25 | [5.1.2](https://registry.npmjs.org/vitest) · 2026-11-25<br>↳ `5.2.0-beta.3` · 2026-12-16 | MIT | — | 0 / 0 | `vite ^6.4.0 \|\| ^7.0.0 \|\| ^8.0.0` |

Niezainstalowane opcjonalne peery nie oznaczają brakujących zależności. Przykłady to `pg-native` oraz `@vitest/browser`. Dodatkowo Vitest potrafi użyć opcjonalnego `@vitest/coverage-v8` (`package-lock.json:5569`), ale to bezpośredni skrypt pokrycia uzasadnia jego instalację. Kontrakt `@vitest/coverage-v8 → vitest` jest w przeciwnym kierunku obowiązkowy (`package-lock.json:2717`). `@modelcontextprotocol/node → @modelcontextprotocol/server` też jest wymagany (`package-lock.json:1526–1527`). Zależności wymagane bezpośrednio przez kod powinny pozostać zadeklarowane, nawet jeśli npm dziś umieszcza tę samą paczkę na górze przez innego rodzica.

<a id="fixture"></a>

## 6. Pozostałych 20 manifestów npm

### Szablony publikacji i pakiety bez zależności

Ta kontrola obejmuje również pliki z zerem deklaracji. `scripts/publish-native-packages.mjs:60–86,104–112` przygotowuje wersje binariów i przy publikacji dopisuje tylko dostępne platformy. [Odpowiedź npm dla 0.26.16](https://registry.npmjs.org/codesift-mcp/0.26.16) obejmuje pięć dodatkowych pakietów `@codesift/core-*`, po jednym odwołaniu w `optionalDependencies`. Wszystkie pięć ma numer 0.26.16, odczytane `license=BSL-1.1`, brak instalacyjnych hooków i 0 trafień OSV dla każdej z tych wersji. Są wewnętrzne i nie zwiększają 30 deklaracji zewnętrznych w źródle. Dla każdej pozycji platformowej decyzja to ZOSTAW, wysokie ryzyko utraty platformy, 0 h i Δ 0. Ładowanie `require(pkg)` podąża za `platformTag` (`src/native/index.ts:297–317,340–348`).

| Manifest | Pakiet | Deklaracje | Rola lub stan publikacji |
| --- | --- | --- | --- |
| `npm/darwin-arm64/package.json:2–15` | `@codesift/core-darwin-arm64` | 0 | `.node` dla darwin-arm64, [0.26.16](https://registry.npmjs.org/@codesift%2fcore-darwin-arm64) · 2026-12-30 |
| `npm/darwin-x64/package.json:2–15` | `@codesift/core-darwin-x64` | 0 | `.node` dla darwin-x64, [0.26.16](https://registry.npmjs.org/@codesift%2fcore-darwin-x64) · 2026-12-30 |
| `npm/linux-arm64-gnu/package.json:2–15` | `@codesift/core-linux-arm64-gnu` | 0 | `.node` dla linux-arm64-gnu, [0.26.16](https://registry.npmjs.org/@codesift%2fcore-linux-arm64-gnu) · 2026-12-30 |
| `npm/linux-x64-gnu/package.json:2–15` | `@codesift/core-linux-x64-gnu` | 0 | `.node` dla linux-x64-gnu, [0.26.16](https://registry.npmjs.org/@codesift%2fcore-linux-x64-gnu) · 2026-12-30 |
| `npm/win32-x64-msvc/package.json:2–15` | `@codesift/core-win32-x64-msvc` | 0 | `.node` dla win32-x64-msvc, [0.26.16](https://registry.npmjs.org/@codesift%2fcore-win32-x64-msvc) · 2026-12-30 |
| `tests/fixtures/turbo-pnpm-monorepo/package.json:2` | `@org/monorepo` | 0 | Menedżer `pnpm@9.0.0` w wierszu 5, przykładowa definicja workspace. |
| `tests/fixtures/turbo-pnpm-monorepo/packages/internal/package.json:2` | `@org/internal` | 0 | Przykład pomijany w wyszukiwaniu pakietów (`tests/storage/workspace-resolver.test.ts:25`). |
| `tests/fixtures/turbo-pnpm-monorepo/packages/shared/package.json:2` | `@org/shared` | 0 | Pakiet lokalny udostępnia `src/index.ts` (`exports`, wiersze 5–7). |

### Każda z 24 deklaracji danych testowych

Dla tych wierszy ścieżki `src/`, `apps/` i nazwy samych plików są względem katalogu danego manifestu. `tests/…` liczę od głównego katalogu. **Zakres to wyłącznie testy analizatora** (`package.json:13–21`, `tsconfig.json:36–37`). Nie ma transferu do przeglądarki CodeSift. Kolumna Δ dotyczy głównego lockfile. W lokalnych próbkach bez rozwiązanego grafu nie da się policzyć rzeczywistej redukcji przechodniej. Zero przy użyciu oznacza brak jawnego importu, mimo istnienia danych wejściowych lub kontraktu peer.

| Nazwa i zakres | Pakiet i manifest | Użycia | Decyzja | Użycie, kontrakt i powód | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `astro` `^5.0.0` | `astro-fixture` · P<br>`tests/fixtures/astro-project/package.json:5` | 2 | ZOSTAW | `defineConfig` oraz `astro:content` z `defineCollection` i `z`. `astro.config.mjs:1,5`, `src/content.config.ts:1,3–7`. Próbka stron, komponentów interaktywnych i tras (`tests/integration/astro-pipeline.test.ts:49–62`). | 0 | średnie | 0 h |
| `@astrojs/react` `^4.0.0` | `astro-fixture` · P<br>`tests/fixtures/astro-project/package.json:6` | 1 | ZOSTAW | Import i `react()` w `astro.config.mjs:2,8`. Wykryta integracja jest asercją w `tests/integration/astro-pipeline.test.ts:138`. | 0 | średnie | 0 h |
| `@astrojs/tailwind` `^6.0.0` | `astro-fixture` · P<br>`tests/fixtures/astro-project/package.json:7` | 1 | ZOSTAW | Import i `tailwind()` w `astro.config.mjs:3,8`. Nazwa jest asercją w `tests/integration/astro-pipeline.test.ts:139`. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `basepath-hono-app` · P<br>`tests/fixtures/hono/basepath-app/package.json:7` | 1 | ZOSTAW | `Hono`, `basePath`, `all`, `on` i `mount` w `src/index.ts:1,3,6,14,17,26`. Analizator korzysta z próbki w `tests/parser/hono-extractor.test.ts:245–246`. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `basic-hono-app` · P<br>`tests/fixtures/hono/basic-app/package.json:7` | 4 | ZOSTAW | `Hono`, `logger`, `cors`, `some` i `use` w `src/index.ts:1–4,11–21`. `tests/parser/hono-extractor.test.ts:299–300`. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `double-mount-hono-app` · P<br>`tests/fixtures/hono/double-mount-app/package.json:7` | 3 | ZOSTAW | `Hono` w `src/index.ts:1`, `src/nested.ts:1` i `src/users.ts:1`. Dwukrotne `route` w `src/index.ts:5–6`, `tests/parser/hono-extractor.test.ts:126`. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `factory-hono-app` · P<br>`tests/fixtures/hono/factory-app/package.json:7` | 1 | ZOSTAW | `createFactory` i `createApp` w `src/index.ts:1,11–12`, `tests/parser/hono-extractor.test.ts:207–208`. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `openapi-hono-app` · P<br>`tests/fixtures/hono/openapi-app/package.json:7` | 0 + peer | ZOSTAW | `OpenAPIHono` przychodzi z `@hono/zod-openapi` (`src/index.ts:1`). Wymagany peer `hono >=4.3.6` w metadanych 0.16.4. | 0 | średnie | 0 h |
| `@hono/zod-openapi` `^0.16.0` | `openapi-hono-app` · P<br>`tests/fixtures/hono/openapi-app/package.json:8` | 1 | ZOSTAW | `OpenAPIHono`, `createRoute` i `z` w `src/index.ts:1,3,8,27`. Próbka kontraktów odpowiedzi (`tests/parser/hono-extractor.test.ts:166–167`). | 0 | średnie | 0 h |
| `zod` `^3.23.0` | `openapi-hono-app` · P<br>`tests/fixtures/hono/openapi-app/package.json:9` | 0 + peer | ZOSTAW | `z.object`, `z.string` i `z.array` przez re-eksport w `src/index.ts:1,3–5,34`. Wymagany peer `zod 3.*`. Zod 4 z korzenia nie spełnia tego zakresu. | 0 | średnie | 0 h |
| `hono` `^4.7.0` | `subapp-hono-app` · P<br>`tests/fixtures/hono/subapp-app/package.json:7` | 5 | ZOSTAW | `Hono` i `logger` w `src/index.ts:1–2`, `MiddlewareHandler` tylko jako typ w `src/middleware/auth.ts:1`, `Hono` w `src/routes/admin.ts:1` i `src/routes/users.ts:1`. `tests/parser/hono-extractor.test.ts:37–38`. | 0 | średnie | 0 h |
| `hono` `^4.0.0` | `@org/api` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/api/package.json:6` | 1 | ZOSTAW | `Hono`, `get` i `json` w `src/index.ts:1,4,6–7`. Test sprawdza oznaczenie Hono (`tests/storage/workspace-resolver.test.ts:37–43`). | 0 | średnie | 0 h |
| `@org/shared` `workspace:*` | `@org/api` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/api/package.json:7` | 2 typy | ZOSTAW | Wewnętrzny `User` w `src/index.ts:2` oraz `src/routes/users.ts:5`. Wpływ zmian wspólnego pakietu sprawdza `tests/tools/workspace-tools.test.ts:103–112`. | 0 | średnie | 0 h |
| `next` `^15.0.0` | `@org/web` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/web/package.json:6` | 0 + dane | ZOSTAW | Konwencja `src/pages/index.tsx:3–4`, bez importu z Next. Dokładna lista zależności i wykrycie frameworka w `tests/storage/workspace-resolver.test.ts:28–43`. | 0 | średnie | 0 h |
| `react` `^19.0.0` | `@org/web` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/web/package.json:7` | 0 + dane | ZOSTAW | JSX w `src/pages/index.tsx:4` i `src/components/Header.tsx:4`, `jsx: preserve` w `tsconfig.json:4`. Wymagany przez próbkę `tests/storage/workspace-resolver.test.ts:34,42` oraz jako peer Next. | 0 | średnie | 0 h |
| `react-dom` `^19.0.0` | `@org/web` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/web/package.json:8` | 0 + dane | ZOSTAW | Test wymaga nazwy dosłownie (`tests/storage/workspace-resolver.test.ts:34`), Next 15.5.31 wymaga jako peer. Bez bezpośredniego wywołania DOM. | 0 | średnie | 0 h |
| `@org/shared` `workspace:*` | `@org/web` · P<br>`tests/fixtures/turbo-pnpm-monorepo/apps/web/package.json:9` | 2 | ZOSTAW | Wewnętrzny `Button` w `src/components/Header.tsx:1,4` i `src/pages/index.tsx:1,4`. Krawędź z `tests/storage/workspace-resolver.test.ts:33`. | 0 | średnie | 0 h |
| `@org/cycle-b` `workspace:*` | `@org/cycle-a` · P<br>`tests/fixtures/turbo-pnpm-monorepo/packages/cycle-a/package.json:6` | 1 | ZOSTAW | Wewnętrzna funkcja `fromB`, `src/index.ts:1`. Celowy cykl w `tests/tools/workspace-tools.test.ts:78–84`. | 0 | średnie | 0 h |
| `@org/cycle-a` `workspace:*` | `@org/cycle-b` · P<br>`tests/fixtures/turbo-pnpm-monorepo/packages/cycle-b/package.json:6` | 1 | ZOSTAW | Wewnętrzna funkcja `fromA`, `src/index.ts:1`. Druga krawędź tego samego testu cyklu. | 0 | średnie | 0 h |
| `hono` `^4.0.0` | `ts-monorepo-fixture` · P<br>`tests/fixtures/wiki-v2/ts-monorepo/package.json:11` | 2 | ZOSTAW | `Hono`, `get` w `apps/api/src/index.ts:1,4–5` i typ `Context` w `apps/api/src/routes/users.ts:1,3`. Indeksacja próbki w `tests/integration/wiki-v2-fixture.test.ts:16–28`. | 0 | średnie | 0 h |
| `next` `^14.0.0` | `ts-monorepo-fixture` · P<br>`tests/fixtures/wiki-v2/ts-monorepo/package.json:12` | 0 + dane | ZOSTAW | Tylko metadane. `apps/web/src/page.ts:2–4` zwraca tekst. Przed uproszczeniem sprawdzić wykrywanie stosu przy generowaniu wiki (`tests/integration/wiki-v2-fixture.test.ts:25–38`). | 0 | średnie | 0 h |
| `react` `^18.0.0` | `ts-monorepo-fixture` · P<br>`tests/fixtures/wiki-v2/ts-monorepo/package.json:13` | 0 + dane | ZOSTAW | Brak importu w `apps/web/src/index.ts:1–7` i reszcie próbki. Peer Next 14.2.35. Sprawdzić docelowe metadane wiki przed skreśleniem. | 0 | średnie | 0 h |
| `typescript` `^5.4.0` | `ts-monorepo-fixture` · D<br>`tests/fixtures/wiki-v2/ts-monorepo/package.json:16` | 1 CLI | ZOSTAW | `tsc -b` w `package.json:7` tej próbki. Deklaracja narzędzia jest częścią wejścia dla generatora wiki. Nie potwierdzono wykonywania tego skryptu. | 0 | średnie | 0 h |
| `vitest` `^1.0.0` | `ts-monorepo-fixture` · D<br>`tests/fixtures/wiki-v2/ts-monorepo/package.json:17` | 1 CLI | ZOSTAW | `vitest run` w `package.json:8` tej próbki. Chronić sygnał stosu testowego (`src/tools/project-profile-stack.ts:131–132`). Nie potwierdzono wykonywania. | 0 | średnie | 0 h |

`@org/shared`, `@org/cycle-a` i `@org/cycle-b` oznaczają cztery wewnętrzne krawędzie, w tym dwie do `shared`. Celowe odwołanie do `@org/web` bez deklaracji jest częścią testu naruszenia granicy (`tests/fixtures/turbo-pnpm-monorepo/apps/api/src/routes/users.ts:1–5`, `tests/tools/workspace-tools.test.ts:170–180`). W Astro `tests/fixtures/astro-project/src/components/Counter.tsx:1,3` używa także `useState` z React. [Integracja React](https://registry.npmjs.org/@astrojs%2freact/4.4.2) przyjmuje React i React DOM jako peery. [Integracja Tailwind](https://registry.npmjs.org/@astrojs%2ftailwind/6.0.2) oczekuje również `tailwindcss`. Nie dodawać brakujących pakietów do produktu w celu uruchomienia przykładowej aplikacji.

### Stan 20 zewnętrznych wymagań próbek

Dla 11 nazw i 14 par nazwa–zakres wybrałem przez `semver.maxSatisfying` najwyższą stabilną wersję zgodną z każdą deklaracją, co dało 13 różnych par nazwa–wersja. Hono występuje w dwóch zakresach z tym samym wynikiem. To jawnie opisane próbki referencyjne, nie dowód zainstalowania. OSV policzono dla tych 13 wersji. Nie wynika z tego bezpieczeństwo innych dopuszczonych wersji ani ekspozycja produktu. Do danych testowych nie wprowadzać automatycznych aktualizacji zmieniających charakter przykładu.

| Wymaganie | Wpisy | Wersja referencyjna · data | latest · data | Licencja | Skrypt | OSV |
| --- | --- | --- | --- | --- | --- | --- |
| `@astrojs/react` `^4.0.0` | 1 | 4.4.2 · 2025-11-06 | [7.1.11](https://registry.npmjs.org/@astrojs%2freact) · 2026-12-21 | MIT | — | 0 |
| `@astrojs/tailwind` `^6.0.0` | 1 | 6.0.2 · 2025-03-26 | [6.0.2](https://registry.npmjs.org/@astrojs%2ftailwind) · 2025-03-26 | MIT | — | 0 |
| `@hono/zod-openapi` `^0.16.0` | 1 | 0.16.4 · 2024-10-06 | [1.7.3](https://registry.npmjs.org/@hono%2fzod-openapi) · 2026-12-29 | MIT | — | 0 |
| `astro` `^5.0.0` | 1 | 5.18.2 · 2026-05-26 | [7.5.5](https://registry.npmjs.org/astro) · 2026-12-29 | MIT | — | 13 |
| `hono` `^4.0.0` | 2 | 4.13.28 · 2026-12-22 | [5.0.6](https://registry.npmjs.org/hono) · 2026-12-26 | MIT | — | 0 |
| `hono` `^4.7.0` | 6 | 4.13.28 · 2026-12-22 | [5.0.6](https://registry.npmjs.org/hono) · 2026-12-26 | MIT | — | 0 |
| `next` `^14.0.0` | 1 | 14.2.35 · 2025-12-11 | [16.5.3](https://registry.npmjs.org/next) · 2026-12-17<br>↳ `16.6.0-canary.40` · 2026-12-29 | MIT | — | 26 |
| `next` `^15.0.0` | 1 | 15.5.31 · 2026-12-15 | [16.5.3](https://registry.npmjs.org/next) · 2026-12-17<br>↳ `16.6.0-canary.40` · 2026-12-29 | MIT | — | 0 |
| `react` `^18.0.0` | 1 | 18.3.1 · 2024-04-26 | [19.3.1](https://registry.npmjs.org/react) · 2026-10-14<br>↳ `0.0.0-experimental-0572957b-20261221` · 2026-12-22 | MIT | — | 0 |
| `react` `^19.0.0` | 1 | 19.3.1 · 2026-10-14 | [19.3.1](https://registry.npmjs.org/react) · 2026-10-14<br>↳ `0.0.0-experimental-0572957b-20261221` · 2026-12-22 | MIT | — | 0 |
| `react-dom` `^19.0.0` | 1 | 19.3.1 · 2026-10-14 | [19.3.1](https://registry.npmjs.org/react-dom) · 2026-10-14<br>↳ `0.0.0-experimental-0572957b-20261221` · 2026-12-22 | MIT | — | 0 |
| `typescript` `^5.4.0` | 1 | 5.9.3 · 2025-09-30 | [7.1.2](https://registry.npmjs.org/typescript) · 2026-12-17 | Apache-2.0 | — | 0 |
| `vitest` `^1.0.0` | 1 | 1.6.1 · 2025-02-03 | [5.1.2](https://registry.npmjs.org/vitest) · 2026-11-25<br>↳ `5.2.0-beta.3` · 2026-12-16 | MIT | — | 1 |
| `zod` `^3.23.0` | 1 | 3.25.76 · 2025-07-08 | [4.6.7](https://registry.npmjs.org/zod) · 2026-10-12 | MIT | — | 1 |

<details>
<summary>Identyfikatory OSV dla wersji referencyjnych z przykładów</summary>

- `next@14.2.35` — [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw), [GHSA-2xp9-vwfh-vxw4](https://github.com/advisories/GHSA-2xp9-vwfh-vxw4), [GHSA-36qx-fr4f-26g5](https://github.com/advisories/GHSA-36qx-fr4f-26g5), [GHSA-3g8h-86w9-wvmq](https://github.com/advisories/GHSA-3g8h-86w9-wvmq), [GHSA-3x4c-7xq6-9pq8](https://github.com/advisories/GHSA-3x4c-7xq6-9pq8), [GHSA-4633-3j49-mh5q](https://github.com/advisories/GHSA-4633-3j49-mh5q), [GHSA-4c39-4ccg-62r3](https://github.com/advisories/GHSA-4c39-4ccg-62r3), [GHSA-68g3-v927-f742](https://github.com/advisories/GHSA-68g3-v927-f742), [GHSA-89xv-2m56-2m9x](https://github.com/advisories/GHSA-89xv-2m56-2m9x), [GHSA-8h8q-6873-q5fj](https://github.com/advisories/GHSA-8h8q-6873-q5fj), [GHSA-955p-x3mx-jcvp](https://github.com/advisories/GHSA-955p-x3mx-jcvp), [GHSA-9g9p-9gw9-jx7f](https://github.com/advisories/GHSA-9g9p-9gw9-jx7f), [GHSA-c4j6-fc7j-m34r](https://github.com/advisories/GHSA-c4j6-fc7j-m34r), [GHSA-ffhc-5mcf-pf4q](https://github.com/advisories/GHSA-ffhc-5mcf-pf4q), [GHSA-ggv3-7p47-pfv8](https://github.com/advisories/GHSA-ggv3-7p47-pfv8), [GHSA-gx5p-jg67-6x7h](https://github.com/advisories/GHSA-gx5p-jg67-6x7h), [GHSA-h25m-26qc-wcjf](https://github.com/advisories/GHSA-h25m-26qc-wcjf), [GHSA-h64f-5h5j-jqjh](https://github.com/advisories/GHSA-h64f-5h5j-jqjh), [GHSA-m99w-x7hq-7vfj](https://github.com/advisories/GHSA-m99w-x7hq-7vfj), [GHSA-p293-qw3h-jr36](https://github.com/advisories/GHSA-p293-qw3h-jr36), [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r), [GHSA-p9j2-gv94-2wf4](https://github.com/advisories/GHSA-p9j2-gv94-2wf4), [GHSA-pc58-hwjq-p385](https://github.com/advisories/GHSA-pc58-hwjq-p385), [GHSA-q4gf-8mx6-v5v3](https://github.com/advisories/GHSA-q4gf-8mx6-v5v3), [GHSA-vfv6-92ff-j949](https://github.com/advisories/GHSA-vfv6-92ff-j949), [GHSA-wfc6-r584-vfw7](https://github.com/advisories/GHSA-wfc6-r584-vfw7)

- `vitest@1.6.1` — [GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp)

- `zod@3.25.76` — [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

- `astro@5.18.2` — [GHSA-26w7-cxv4-gfx2](https://github.com/advisories/GHSA-26w7-cxv4-gfx2), [GHSA-2pvr-wf23-7pc7](https://github.com/advisories/GHSA-2pvr-wf23-7pc7), [GHSA-376h-93r7-7g6f](https://github.com/advisories/GHSA-376h-93r7-7g6f), [GHSA-4g3v-8h47-v7g6](https://github.com/advisories/GHSA-4g3v-8h47-v7g6), [GHSA-7pw4-f3q4-r2p2](https://github.com/advisories/GHSA-7pw4-f3q4-r2p2), [GHSA-8hv8-536x-4wqp](https://github.com/advisories/GHSA-8hv8-536x-4wqp), [GHSA-98hj-9722-w3j8](https://github.com/advisories/GHSA-98hj-9722-w3j8), [GHSA-f48w-9m4c-m7f5](https://github.com/advisories/GHSA-f48w-9m4c-m7f5), [GHSA-j687-52p2-xcff](https://github.com/advisories/GHSA-j687-52p2-xcff), [GHSA-jrpj-wcv7-9fh9](https://github.com/advisories/GHSA-jrpj-wcv7-9fh9), [GHSA-mh32-jxcr-mh9f](https://github.com/advisories/GHSA-mh32-jxcr-mh9f), [GHSA-r3h5-4585-7x3w](https://github.com/advisories/GHSA-r3h5-4585-7x3w), [GHSA-xr5h-phrj-8vxv](https://github.com/advisories/GHSA-xr5h-phrj-8vxv)

</details>

<a id="uzycia"></a>

## 7. Indeks miejsc użycia głównych zależności

Jednostką liczenia jest miejsce wiążące kod z biblioteką, a nie liczba wywołań po imporcie. Import wielowierszowy oznaczam pierwszym wierszem. Zliczam `import`, `export … from`, `import()`, `require`, `resolve` i jawne mocki modułu. Dodatkowe komendy, opcje i typy opisuję osobno. Użycie tej samej funkcji w pętli nie zwiększa wyniku. Lokalizacje po przecinku to kolejne wiersze w tym samym pliku. Dalsze trzy rozwijane listy zawierają wszystkie długie zestawienia.

| Zależność | Sposób użycia | Miejsca |
| --- | --- | --- |
| `@manypkg/get-packages` | 1 | `src/storage/workspace-resolver.ts:49` |
| `@modelcontextprotocol/core` | 0 | Brak. Sprawdzenie negatywne na końcu. |
| `@modelcontextprotocol/node` | 1 | `src/server.ts:271` |
| `@modelcontextprotocol/sdk` | 19 · 17 wykonywalnych + 2 tylko typy, 10 plików testów i 1 skrypt | `scripts/bench-worktree-progress.ts:10,11`<br>`tests/integration/tool-wrappers-smoke.test.ts:26`<br>`tests/server/http-session-cwd.test.ts:2,3,4`<br>`tests/server/per-client-tool-list.test.ts:2,3`<br>`tests/server/unusable-cwd-roots.test.ts:2,3,4`<br>`tests/server/worktree-progress.test.ts:5,6`<br>`tests/tools/astro-tool-registration.test.ts:2`<br>`tests/tools/framework-auto-enable.test.ts:5`<br>`tests/tools/register-tools-language-gate.test.ts:5`<br>`tests/tools/register/tool-annotations.test.ts:2,3`<br>`tests/tools/register/wrapper-wiring.test.ts:6` |
| `@modelcontextprotocol/server` | 10 · 4 wykonywalne + 6 tylko typy, w tym podmoduł `/stdio` | `src/register-tools.ts:1`<br>`src/register-tools/annotations.ts:1`<br>`src/register-tools/runtime.ts:1`<br>`src/server-helpers/client-directory.ts:20`<br>`src/server-helpers/stdio-envelope.ts:15`<br>`src/server.ts:2,3,270`<br>`tests/server-helpers/stdio-envelope.test.ts:7`<br>`tests/tools/register/analysis-deadline.test.ts:5` |
| `@mrleebo/prisma-ast` | 5 · 1 import, 2 punkty aliasu i 2 reguły inline | `src/tools/prisma-schema-tools.ts:13`<br>`vitest.config.ts:9,35,66,158` |
| `@parcel/watcher` | 1 | `src/storage/watcher.ts:21` |
| `@sanity-labs/secret-scan` | 3 · 1 import i 2 mocki | `src/tools/secret-detectors.ts:2`<br>`tests/tools/secret-scan-shared.test.ts:13`<br>`tests/tools/secret-tools.test.ts:17` |
| `get-tsconfig` | 2 | `src/storage/workspace-resolver.ts:3`<br>`src/utils/tsconfig-paths.ts:27` |
| `graphology` | 1 | `src/utils/import-graph/metrics.ts:2` |
| `graphology-metrics` | 2 | `src/utils/import-graph/metrics.ts:8`<br>`tests/utils/deps.test.ts:5` |
| `ignore` | 0 | Brak. Sprawdzenie negatywne na końcu. |
| `picomatch` | 8 | `scripts/validate-nextjs-route-count.ts:17`<br>`src/tools/astro-content-collections/diagnostics.ts:3`<br>`src/tools/review-diff/orchestrator.ts:1`<br>`src/tools/secret-file-scanner.ts:3`<br>`src/tools/secret-tools.ts:14`<br>`src/utils/glob.ts:7`<br>`src/utils/nextjs.ts:3`<br>`src/utils/walk/filters.ts:2` |
| `zod` | 9 | `src/register-tool-groups/shared.ts:1`<br>`src/register-tools.ts:2`<br>`src/register-tools/discovery.ts:1`<br>`src/retrieval/retrieval-schemas.ts:1`<br>`src/tools/workspace-tools.ts:3`<br>`tests/search/tool-ranker.test.ts:2`<br>`tests/tools/kotlin-tools.test.ts:6`<br>`tests/tools/register-tools-journal.test.ts:2`<br>`tests/tools/register-tools.test.ts:2` |
| `@anthropic-ai/sdk` | 2 · 1 import i 1 mock | `src/tools/journal-llm-client.ts:124`<br>`tests/tools/journal/llm-client.test.ts:10` |
| `@huggingface/transformers` | 5 · 1 import, 1 sonda w nowym procesie, 3 mocki | `src/install-check.ts:155`<br>`src/search/optional-transformers.ts:45`<br>`tests/search/reranker.test.ts:17,141,158` |
| `openai` | 2 · 1 import i 1 mock | `src/tools/journal-llm-client.ts:156`<br>`tests/tools/journal/llm-client.test.ts:16` |
| `pg` | 2 · 1 import ze zmiennej i 1 mock | `src/tools/pg-driver.ts:49`<br>`tests/tools/pg-introspect-tools.test.ts:22` |
| `voyageai` | 0 | Brak. Sprawdzenie negatywne na końcu. |
| `yaml` | 2 | `scripts/journal-retrieval-benchmark.ts:35`<br>`src/tools/astro-content-collections/schema.ts:60` |
| `@biomejs/biome` | 2 | `package.json:30,34` |
| `@types/pg` | 0 · 0 deklaracji wczytanych przez tsc | Brak. Sprawdzenie negatywne na końcu. |
| `@types/picomatch` | 2 · jawne referencje do typów | `src/utils/glob.ts:10,12` |
| `@vitest/coverage-v8` | 2 | `package.json:29`<br>`vitest.config.ts:70` |
| `ajv` | 1 | `tests/tools/wiki-manifest.test.ts:18` |
| `tsx` | 20 · 1 resolve, 2 npm, 5 shebangów, 1 powłoka, 11 w testach | `benchmarks/run-agent-benchmark.ts:1`<br>`package.json:25,31`<br>`scripts/benchmark-monorepo.ts:1`<br>`scripts/benchmark-nextjs-tools.ts:1`<br>`scripts/smoke-react-tier3.sh:103`<br>`scripts/validate-nextjs-accuracy.ts:1`<br>`scripts/validate-nextjs-route-count.ts:1`<br>`src/tools/index-tools/out-of-process.ts:107`<br>`tests/cli/serve-shutdown.test.ts:37,54`<br>`tests/parser/nextjs-scripts.test.ts:11,25,38`<br>`tests/scripts/journal-citation-check.test.ts:43,74`<br>`tests/scripts/journal-retrieval-benchmark.test.ts:13,40`<br>`tests/server-helpers/stdio-envelope.test.ts:128`<br>`tests/storage/registry.test.ts:200` |
| `typescript` | 4 · 3 tsc i 1 próba rozwiązania własnego tsserver | `package.json:23,30,34`<br>`src/lsp/lsp-servers.ts:132` |

`@huggingface/transformers` przechodzi przez `SPECIFIER → spec → import(spec)` (`src/search/optional-transformers.ts:26,33,44–45`). Wywołania wrappera to `src/search/semantic.ts:593`, `src/search/reranker.ts:22`, `src/install-check.ts:54` i `tests/search/optional-transformers.test.ts:64`. Nazwa zasila też sondę i naprawę instalacji (`src/install-check.ts:80,125,155–156`). Dla `pg` nazwa jest w `src/tools/pg-driver.ts:26`. W `tests/utils/exit-now.test.ts:10,28–30,36` test bada dostępność pośredniego `onnxruntime-node` i używa `InferenceSession.create/run` oraz `Tensor` w kodzie podprocesu. To uzasadnienie zachowania tej ścieżki, bez dodawania bezpośredniej zależności produkcyjnej.

Pozostałe argumenty inne niż literał sprawdzono ręcznie. `postinstall.mjs:7–8` i `scripts/bench-index-event-loop.mjs:133` wskazują własne pliki. `src/native/index.ts:342–348` wybiera lokalne binarium lub własny pakiet platformowy. `src/tools/astro-audit.ts:186–187` i `src/tools/wiki-lint.ts:75–78` odwołują się do kodu lokalnego. Cztery wywołania mocków z argumentem `import(...)` dotyczą `node:fs/promises` i lokalnych modułów (`tests/tools/cross-repo-contract-resolver.test.ts:18`, `tests/tools/register/analysis-deadline.test.ts:19,38,49`). To razem z PG i Transformers daje 13 nieliteralnych argumentów z analizy składni.

<details>
<summary>web-tree-sitter — 80 odwołań w 78 plikach</summary>

75 importów wyłącznie typów, zwłaszcza `Node`, `Tree` i `TreeCursor`. Pozostałe 5 miejsc to `src/parser/parser-manager.ts:4`, `src/tools/ast-query-tools.ts:5`, `tests/parser/_shared.test.ts:2`, `tests/parser/typescript-extractor-gaps.test.ts:2`, `tests/utils/ts-imports.test.ts:2`. Klasyfikacja opisuje składnię, przed ewentualnym usunięciem importów przez kompilator.

- `src/parser/parse-cache.ts:15`, `src/parser/parser-manager.ts:4,5`, `src/parser/symbol-extractor.ts:1`

- `src/parser/extractors/_shared.ts:1`, `src/parser/extractors/go.ts:1`, `src/parser/extractors/gradle-kts.ts:1`, `src/parser/extractors/hono-app-discovery.ts:1`, `src/parser/extractors/hono-ast-utils.ts:2`, `src/parser/extractors/hono-context-extractor.ts:2`, `src/parser/extractors/hono-inline-analyzer.ts:22`, `src/parser/extractors/hono-middleware-extractor.ts:1`, `src/parser/extractors/hono-openapi-extractor.ts:1`, `src/parser/extractors/hono-route-extractor.ts:1`

- `src/parser/extractors/hono-route-utils.ts:1`, `src/parser/extractors/hono-runtime-extractor.ts:4`, `src/parser/extractors/hono.ts:15`, `src/parser/extractors/javascript.ts:1`, `src/parser/extractors/kotlin-ast-helpers.ts:1`, `src/parser/extractors/kotlin-test-symbols.ts:1`, `src/parser/extractors/kotlin.ts:1`, `src/parser/extractors/php-class-metadata.ts:1`, `src/parser/extractors/php-doc.ts:1`, `src/parser/extractors/php-node-metadata.ts:1`

- `src/parser/extractors/php-symbol-builders.ts:1`, `src/parser/extractors/php-walker.ts:1`, `src/parser/extractors/python.ts:1`, `src/parser/extractors/rust.ts:1`, `src/parser/extractors/typescript-cjs-nodes.ts:1`, `src/parser/extractors/typescript-class-nodes.ts:1`, `src/parser/extractors/typescript-declaration-nodes.ts:1`, `src/parser/extractors/typescript-module-nodes.ts:1`, `src/parser/extractors/typescript-react.ts:1`, `src/parser/extractors/typescript-shared.ts:1`

- `src/parser/extractors/typescript-test-nodes.ts:1`, `src/parser/extractors/typescript-type-nodes.ts:1`, `src/parser/extractors/typescript.ts:1`

- `src/tools/ast-query-tools.ts:5,6`, `src/tools/astro-config.ts:14`, `src/tools/astro-db-audit.ts:11`, `src/tools/astro-db-parser.ts:6`, `src/tools/astro-env-validator.ts:13`, `src/tools/astro-helpers.ts:2`, `src/tools/astro-middleware.ts:14`, `src/tools/nextjs-api-contract-readers.ts:9`, `src/tools/nextjs-boundary-tools.ts:12`, `src/tools/nextjs-component-readers.ts:13`

- `src/tools/nextjs-route-readers.ts:13`, `src/tools/nextjs-security-readers.ts:9`, `src/tools/symbol-lookup-tools.ts:4`, `src/tools/taint-tools.ts:1`

- `src/tools/astro-actions/ast.ts:1`, `src/tools/astro-actions/parser.ts:3`, `src/tools/astro-actions/zod-ast.ts:1`

- `src/tools/astro-content-collections/discovery.ts:3`, `src/tools/astro-content-collections/schema.ts:2`

- `src/tools/python-constants/model.ts:1`, `src/tools/python-constants/syntax.ts:1`, `src/tools/python-constants/value-resolver.ts:1`

- `src/tools/route-tools/laravel-declarations.ts:2`

- `src/tools/taint/python-context.ts:3`, `src/tools/taint/taint-expression.ts:1`, `src/tools/taint/taint-flow.ts:1`, `src/tools/taint/taint-model.ts:1`

- `src/tools/typescript-constants/file-context.ts:3`, `src/tools/typescript-constants/symbol-resolver.ts:1`, `src/tools/typescript-constants/types.ts:1`, `src/tools/typescript-constants/value-evaluator.ts:1`

- `src/utils/nextjs-ast-readers.ts:1`, `src/utils/nextjs-audit-cache.ts:14`, `src/utils/nextjs-metadata-readers.ts:1`, `src/utils/python-imports.ts:11`, `src/utils/ts-imports.ts:41`

- `tests/parser/_shared.test.ts:2`, `tests/parser/hono-extractor.test.ts:6`, `tests/parser/hono-inline-analyzer.test.ts:2`, `tests/parser/php-extractor-internals.test.ts:2`, `tests/parser/typescript-extractor-gaps.test.ts:2`

- `tests/utils/ts-imports.test.ts:2`

</details>

<details>
<summary>vitest — 535 odwołań w 532 plikach</summary>

533 importy z wartościami i 2 wyłącznie typów. Do 535 miejsc dochodzą 3 komendy npm (`package.json:27–29`), komenda farmy (`.tf.json:5`) i bezpośrednia komenda w CI (`.github/workflows/test.yml:166`). Wywołania `npm test` z `package.json:32` i `.github/workflows/test.yml:98` nie dublują odwołań do CLI. Importowane API obejmuje `describe`, `it`, `expect`, `expectTypeOf`, `beforeEach`, `afterEach`, `beforeAll`, `afterAll`, `vi`, `Mock`, `MockInstance`, `configDefaults` oraz `defineConfig`.

- `vitest.config.ts:1`

- `tests/instructions.test.ts:1`, `tests/rules-content.test.ts:1`

- `tests/cli/args.test.ts:2`, `tests/cli/auto-prune.test.ts:8`, `tests/cli/cleanup-processes.test.ts:1`, `tests/cli/codex-project-auto.test.ts:1`, `tests/cli/commands-index.test.ts:1`, `tests/cli/commands.test.ts:1`, `tests/cli/conversation-commands.test.ts:1`, `tests/cli/daemon-boot-trace.test.ts:9`, `tests/cli/daemon-token-transport.test.ts:1`, `tests/cli/doctor.test.ts:4`

- `tests/cli/dup-check.test.ts:5`, `tests/cli/embed-child-orphan.test.ts:1`, `tests/cli/git-hooks-installer.test.ts:1`, `tests/cli/hooks-wiki-overview.test.ts:1`, `tests/cli/hooks.test.ts:1`, `tests/cli/journal-commands.test.ts:7`, `tests/cli/journal-kill-switch.test.ts:6`, `tests/cli/platform.test.ts:1`, `tests/cli/prune-rescue-collision.test.ts:15`, `tests/cli/prune.test.ts:1`

- `tests/cli/root-guard.test.ts:1`, `tests/cli/safe-rel-path.test.ts:1`, `tests/cli/search-first.test.ts:1`, `tests/cli/serve-shutdown.test.ts:7`, `tests/cli/serve.test.ts:1`, `tests/cli/service.test.ts:1`, `tests/cli/session-start-dead-server.test.ts:5`, `tests/cli/setup-codex-project-scope.test.ts:4`, `tests/cli/setup-win32-entry.test.ts:1`, `tests/cli/setup.test.ts:1`

- `tests/cli/wiki-commands.test.ts:5`

- `tests/formatters/cap-arrays-budget.test.ts:1`, `tests/formatters/format-table.test.ts:1`, `tests/formatters/formatter-dispatch.test.ts:1`, `tests/formatters/formatters-characterization.test.ts:1`, `tests/formatters/nextjs-formatter.test.ts:1`, `tests/formatters/nextjs-metadata-formatter.test.ts:1`, `tests/formatters/route-formatter.test.ts:1`, `tests/formatters/shortening.test.ts:1`

- `tests/integration/adversarial-gate.test.ts:1`, `tests/integration/astro-audit-13gates.test.ts:8`, `tests/integration/astro-fixture.smoke.test.ts:2`, `tests/integration/astro-pipeline.test.ts:8`, `tests/integration/astro-smoke.test.ts:6`, `tests/integration/docs-consistency.test.ts:1`, `tests/integration/flat-repo-baseline.test.ts:1`, `tests/integration/index-file-short-circuit.test.ts:1`, `tests/integration/index-folder-reuse.test.ts:2`, `tests/integration/journal-e2e.test.ts:25`

- `tests/integration/kotlin-wave-2.test.ts:13`, `tests/integration/python-foundation.test.ts:1`, `tests/integration/react-tier5-baseline.test.ts:3`, `tests/integration/review-diff.test.ts:11`, `tests/integration/smoke-four-features.test.ts:9`, `tests/integration/smoke-shared-server.test.ts:1`, `tests/integration/stdio-eras.test.ts:7`, `tests/integration/stdio-lifecycle.test.ts:1`, `tests/integration/tool-wrappers-smoke.test.ts:22`, `tests/integration/turbo-pnpm-monorepo-fixture.test.ts:1`

- `tests/integration/type-only-cycle.test.ts:1`, `tests/integration/wall-clock-caps.test.ts:1`, `tests/integration/wiki-cleanup-journal-guard.test.ts:10`, `tests/integration/wiki-v1-journal-coexist.test.ts:21`, `tests/integration/wiki-v2-fixture.test.ts:6`

- `tests/lsp/lsp-client.test.ts:1`, `tests/lsp/lsp-manager.test.ts:1`, `tests/lsp/resolve-tsserver.test.ts:2`, `tests/lsp/symbol-position.test.ts:6`

- `tests/native/bm25-parity.test.ts:7`, `tests/native/extract-parity.test.ts:7`, `tests/native/graph-parity.test.ts:4`, `tests/native/imports-parity.test.ts:9`, `tests/native/loader.test.ts:1`, `tests/native/sqlite-compat-parity.test.ts:5`, `tests/native/store-parity.test.ts:8`, `tests/native/write-parity.test.ts:4`

- `tests/parser/_shared.test.ts:1`, `tests/parser/astro-extractor.test.ts:1`, `tests/parser/astro-template.test.ts:1`, `tests/parser/hono-extractor.test.ts:1`, `tests/parser/hono-inline-analyzer.test.ts:1`, `tests/parser/hono-model.test.ts:1`, `tests/parser/nextjs-api-contract-tools.test.ts:1`, `tests/parser/nextjs-boundary-tools.test.ts:1`, `tests/parser/nextjs-component-tools.test.ts:1`, `tests/parser/nextjs-data-flow-tools.test.ts:1`

- `tests/parser/nextjs-framework-audit-tools.test.ts:1`, `tests/parser/nextjs-helpers.test.ts:1`, `tests/parser/nextjs-link-tools.test.ts:1`, `tests/parser/nextjs-metadata-tools.test.ts:1`, `tests/parser/nextjs-middleware-coverage-tools.test.ts:1`, `tests/parser/nextjs-route-tools.test.ts:1`, `tests/parser/nextjs-scripts.test.ts:1`, `tests/parser/nextjs-security-tools.test.ts:1`, `tests/parser/nextjs.test.ts:1`, `tests/parser/parse-cache-frees-wasm.test.ts:12`

- `tests/parser/parse-cache.test.ts:1`, `tests/parser/parser-concurrent-init.test.ts:1`, `tests/parser/parser-manager.test.ts:1`, `tests/parser/php-extractor-internals.test.ts:1`, `tests/parser/php-phpdoc-tags.test.ts:1`, `tests/parser/prisma-extractor.test.ts:1`, `tests/parser/python-extractor.test.ts:1`, `tests/parser/tsconfig-paths.test.ts:1`, `tests/parser/types.test.ts:1`, `tests/parser/typescript-extractor-gaps.test.ts:1`

- `tests/parser/extractors/sql-boundaries.test.ts:1`, `tests/parser/extractors/sql-edge-cases.test.ts:1`, `tests/parser/extractors/sql-end-scanner.test.ts:1`, `tests/parser/extractors/sql-reference.test.ts:1`, `tests/parser/extractors/sql.test.ts:1`

- `tests/retrieval/codebase-retrieval.test.ts:1`, `tests/retrieval/retrieval-utils.test.ts:1`, `tests/retrieval/semantic-chunk-coverage.test.ts:5`

- `tests/scripts/check-agent-codesift.test.ts:5`, `tests/scripts/journal-cadence-report.test.ts:1`, `tests/scripts/journal-citation-check.test.ts:1`, `tests/scripts/journal-retrieval-benchmark.test.ts:1`, `tests/scripts/package-lifecycle.test.ts:5`, `tests/scripts/repair-registry.test.ts:6`, `tests/scripts/verify-prototype-fixture.test.ts:1`

- `tests/search/bm25-cache-budget.test.ts:3`, `tests/search/bm25-incremental.test.ts:1`, `tests/search/bm25-native-store.test.ts:7`, `tests/search/bm25-store-interned-ids.test.ts:14`, `tests/search/bm25-store.test.ts:8`, `tests/search/chunker-nonjournal-skip.test.ts:1`, `tests/search/chunker.test.ts:1`, `tests/search/embed-gate.test.ts:1`, `tests/search/embedding-timeout.test.ts:9`, `tests/search/hybrid.test.ts:1`

- `tests/search/install-check.test.ts:10`, `tests/search/native-vectors.test.ts:6`, `tests/search/openai-compatible-provider.test.ts:5`, `tests/search/optional-transformers.test.ts:13`, `tests/search/reranker.test.ts:1`, `tests/search/search-auto-rank.test.ts:1`, `tests/search/search-bm25-shortlist.test.ts:1`, `tests/search/search-ranked.test.ts:1`, `tests/search/semantic.test.ts:1`, `tests/search/static-embedding-provider.test.ts:1`

- `tests/search/tool-ranker.test.ts:1`, `tests/search/zero-hit-fallback.test.ts:1`

- `tests/server/cwd-fallback-worktree.test.ts:10`, `tests/server/health-cache-report.test.ts:10`, `tests/server/health-stale-build.test.ts:1`, `tests/server/health-vitals.test.ts:10`, `tests/server/http-security.test.ts:1`, `tests/server/http-session-cwd.test.ts:1`, `tests/server/http-transport.test.ts:3`, `tests/server/per-client-tool-list.test.ts:1`, `tests/server/shared-cache.test.ts:1`, `tests/server/unusable-cwd-roots.test.ts:1`

- `tests/server/worktree-progress.test.ts:7`

- `tests/server-helpers/format-response.test.ts:1`, `tests/server-helpers/resolve-repo.test.ts:1`, `tests/server-helpers/shown-source.test.ts:1`, `tests/server-helpers/stdio-envelope.test.ts:1`, `tests/server-helpers/timeout-cancels-work.test.ts:1`

- `tests/storage/artifact-suffixes.test.ts:1`, `tests/storage/chunk-embedding-resume.test.ts:6`, `tests/storage/chunk-store-stream-errors.test.ts:5`, `tests/storage/code-symbol-schema.test.ts:1`, `tests/storage/embedding-checkpoint.test.ts:6`, `tests/storage/embedding-hash-persistence.test.ts:1`, `tests/storage/embedding-health.test.ts:3`, `tests/storage/embedding-large-corpus.test.ts:11`, `tests/storage/embedding-resume.test.ts:6`, `tests/storage/embedding-stall-retry.test.ts:6`

- `tests/storage/embedding-store.test.ts:4`, `tests/storage/external-writers.test.ts:6`, `tests/storage/hash-snapshot.test.ts:11`, `tests/storage/hono-cache-benchmark.test.ts:6`, `tests/storage/hono-cache.test.ts:1`, `tests/storage/idle-cache-release.test.ts:8`, `tests/storage/index-backend-migration.test.ts:1`, `tests/storage/index-cache-memory-budget.test.ts:1`, `tests/storage/index-migration-no-double-load.test.ts:1`, `tests/storage/index-storage-errors.test.ts:1`

- `tests/storage/index-store-module-state.test.ts:1`, `tests/storage/index-summary.test.ts:1`, `tests/storage/indexer-monorepo.test.ts:1`, `tests/storage/machine-id.test.ts:9`, `tests/storage/narrow-queries.test.ts:5`, `tests/storage/orphan-generation-cleanup.test.ts:8`, `tests/storage/orphan-temp-cleanup.test.ts:1`, `tests/storage/orphan-temp-of-live-repo.test.ts:16`, `tests/storage/page-sizing-slow-disk.test.ts:13`, `tests/storage/registry-load-errors.test.ts:9`

- `tests/storage/registry.test.ts:16`, `tests/storage/repo-name-worktrees.test.ts:1`, `tests/storage/save-chunks-errors.test.ts:5`, `tests/storage/save-chunks.test.ts:8`, `tests/storage/session-state.test.ts:1`, `tests/storage/shared-cache-budget.test.ts:10`, `tests/storage/shared-cache-compaction.test.ts:15`, `tests/storage/shared-cache-v2.test.ts:1`, `tests/storage/shared-embedding-cache.test.ts:1`, `tests/storage/single-sqlite-owner.test.ts:8`

- `tests/storage/sqlite-fault-classification.test.ts:1`, `tests/storage/sqlite-index-store.test.ts:1`, `tests/storage/sqlite-module-state.test.ts:1`, `tests/storage/sqlite-overlay.test.ts:4`, `tests/storage/sqlite-v1-migration-honesty.test.ts:1`, `tests/storage/sqlite-wal-checkpoint.test.ts:1`, `tests/storage/sqlite-write-yield.test.ts:1`, `tests/storage/stable-host-id.test.ts:1`, `tests/storage/symbol-index-coverage.test.ts:8`, `tests/storage/symbol-queries-backend-parity.test.ts:7`

- `tests/storage/symbol-queries.test.ts:6`, `tests/storage/telemetry-retros.test.ts:1`, `tests/storage/types-monorepo.test.ts:1`, `tests/storage/usage-args-find-references.test.ts:1`, `tests/storage/usage-stats-multihost.test.ts:1`, `tests/storage/vector-file.test.ts:6`, `tests/storage/workspace-resolver.test.ts:1`

- `tests/storage/telemetry/aggregator.test.ts:1`, `tests/storage/telemetry/collector-ratelimit.test.ts:1`, `tests/storage/telemetry/collector-url.test.ts:10`, `tests/storage/telemetry/config-anon.test.ts:1`, `tests/storage/telemetry/error-class-in-payload.test.ts:8`, `tests/storage/telemetry/retro-cursor-reset-visibility.test.ts:1`, `tests/storage/telemetry/retro-flush-independence.test.ts:1`, `tests/storage/telemetry/sanitizer.test.ts:1`

- `tests/tools/_helpers.test.ts:1`, `tests/tools/agent-config-tools.test.ts:1`, `tests/tools/ambiguous-symbol-id.test.ts:1`, `tests/tools/architecture-tools.test.ts:1`, `tests/tools/ast-query.test.ts:1,8`, `tests/tools/astro-actions.test.ts:1`, `tests/tools/astro-audit.test.ts:7`, `tests/tools/astro-auto-load.test.ts:1`, `tests/tools/astro-config.test.ts:1`, `tests/tools/astro-content-collections.test.ts:1`

- `tests/tools/astro-db-audit.test.ts:1`, `tests/tools/astro-db-parser.test.ts:1`, `tests/tools/astro-env-validator.test.ts:1`, `tests/tools/astro-helpers.test.ts:1`, `tests/tools/astro-image-audit.test.ts:1`, `tests/tools/astro-islands.test.ts:1`, `tests/tools/astro-middleware.test.ts:1`, `tests/tools/astro-migration.test.ts:8`, `tests/tools/astro-narrow-reads.test.ts:10`, `tests/tools/astro-reindex.test.ts:1`

- `tests/tools/astro-routes.test.ts:1`, `tests/tools/astro-sessions.test.ts:1`, `tests/tools/astro-svg-components.test.ts:1`, `tests/tools/astro-tool-registration.test.ts:1`, `tests/tools/async-correctness.test.ts:1`, `tests/tools/auto-index-worktree.test.ts:1`, `tests/tools/auto-refresh.test.ts:7`, `tests/tools/bm25-cache-budget.test.ts:11`, `tests/tools/bm25-store-backed.test.ts:7`, `tests/tools/boundary-tools.test.ts:1`

- `tests/tools/celery-tools.test.ts:1`, `tests/tools/changed-symbols-cap.test.ts:1`, `tests/tools/changed-symbols-diff.test.ts:3`, `tests/tools/chunk-cache-invalidation.test.ts:10`, `tests/tools/classify-roles.test.ts:1`, `tests/tools/clone-tools.test.ts:1`, `tests/tools/code-index-cache-budget.test.ts:4`, `tests/tools/community-tools.test.ts:1`, `tests/tools/compose-tools.test.ts:1`, `tests/tools/constant-resolution-tools.test.ts:1`

- `tests/tools/context-levels.test.ts:1`, `tests/tools/conversation-cache-bounds.test.ts:20`, `tests/tools/conversation-change-safety.test.ts:4`, `tests/tools/conversation-cross-search.test.ts:12`, `tests/tools/conversation-embeddings-cache.test.ts:1`, `tests/tools/conversation-incremental.test.ts:14`, `tests/tools/conversation-resolution.test.ts:1`, `tests/tools/conversation-search-concurrency.test.ts:3`, `tests/tools/conversation-tools.test.ts:1`, `tests/tools/coordinator-tools.test.ts:1`

- `tests/tools/coupling-tools.test.ts:1`, `tests/tools/cross-repo-contract-resolver.test.ts:1`, `tests/tools/cross-repo-contract-tools.test.ts:1`, `tests/tools/cross-repo-outbound-lexer.test.ts:1`, `tests/tools/dead-code-coverage.test.ts:1`, `tests/tools/dependency-audit-tools.test.ts:1`, `tests/tools/describe-tools.test.ts:1`, `tests/tools/detect-stack-php.test.ts:1`, `tests/tools/discover-tools.test.ts:1`, `tests/tools/django-settings.test.ts:1`

- `tests/tools/django-view-security-tools.test.ts:1`, `tests/tools/dup-check-git.test.ts:5`, `tests/tools/dup-check-tools.test.ts:1`, `tests/tools/embed-symbols-reuse-budget.test.ts:5`, `tests/tools/embedding-cache-mem.test.ts:1`, `tests/tools/event-loop-yields.test.ts:1`, `tests/tools/explore-tools-ambiguous.test.ts:1`, `tests/tools/explore-tools-graph-failure.test.ts:1`, `tests/tools/explore-tools.test.ts:1`, `tests/tools/fastapi-depends.test.ts:1`

- `tests/tools/file-tree-autocompact.test.ts:1`, `tests/tools/find-references-comments.test.ts:1`, `tests/tools/fixtures.test.ts:1`, `tests/tools/folder-merge-exclusion-heal.test.ts:1`, `tests/tools/framework-auto-enable.test.ts:1`, `tests/tools/framework-detect-repo.test.ts:8`, `tests/tools/framework-workspace-scope.test.ts:1`, `tests/tools/frequency-tools.test.ts:1`, `tests/tools/git-exec.test.ts:1`, `tests/tools/git-tree-guard.test.ts:10`

- `tests/tools/graph-native-budget.test.ts:3`, `tests/tools/graph-tools-package-cycles.test.ts:1`, `tests/tools/graph-tools.test.ts:1`, `tests/tools/h11-hint.test.ts:1`, `tests/tools/h19-worktree-hint.test.ts:13`, `tests/tools/hilt-tools.test.ts:1`, `tests/tools/hono-analyze-app.test.ts:1`, `tests/tools/hono-api-contract.test.ts:1`, `tests/tools/hono-dead-routes.test.ts:1`, `tests/tools/hono-hidden-tools.test.ts:1`

- `tests/tools/hono-inline-analyze.test.ts:1`, `tests/tools/hono-middleware-chain.test.ts:1`, `tests/tools/hono-modules.test.ts:1`, `tests/tools/hono-response-types.test.ts:1`, `tests/tools/hono-security.test.ts:1`, `tests/tools/hook-index-gate.test.ts:11`, `tests/tools/hotspot-empty-vs-failed.test.ts:7`, `tests/tools/hotspot-git-timeout.test.ts:7`, `tests/tools/hotspot-tools.test.ts:1`, `tests/tools/impact-tools-monorepo.test.ts:1`

- `tests/tools/index-child-late-watch.test.ts:1`, `tests/tools/index-embeddings-switch.test.ts:4`, `tests/tools/index-file-deletion.test.ts:9`, `tests/tools/index-file-outside-repo.test.ts:12`, `tests/tools/index-file-relative-path.test.ts:1`, `tests/tools/index-file-walker-agreement.test.ts:9`, `tests/tools/index-folder-redundant.test.ts:1`, `tests/tools/index-folder-sanity.test.ts:1`, `tests/tools/index-freshness.test.ts:1`, `tests/tools/index-gitignore.test.ts:7`

- `tests/tools/index-load-gate.test.ts:8`, `tests/tools/index-out-of-process.test.ts:10`, `tests/tools/index-shared.test.ts:1`, `tests/tools/index-status-commit.test.ts:12`, `tests/tools/insights-tools.test.ts:4`, `tests/tools/introspect-pg-drift-check.test.ts:10`, `tests/tools/kotlin-tools.test.ts:1`, `tests/tools/lens-tools.test.ts:1`, `tests/tools/louvain-scale.test.ts:10`, `tests/tools/migration-lint-tools.test.ts:11`

- `tests/tools/model-tools.test.ts:1`, `tests/tools/narrow-hot-tools-parity.test.ts:13`, `tests/tools/nest-ext-graphql.test.ts:1`, `tests/tools/nest-ext-microservice.test.ts:1`, `tests/tools/nest-ext-openapi.test.ts:1`, `tests/tools/nest-ext-queue.test.ts:1`, `tests/tools/nest-ext-real-forms.test.ts:1`, `tests/tools/nest-ext-schedule.test.ts:1`, `tests/tools/nest-ext-scope.test.ts:1`, `tests/tools/nest-ext-typeorm.test.ts:1`

- `tests/tools/nest-ext-websocket.test.ts:1`, `tests/tools/nest-tools.test.ts:1`, `tests/tools/no-full-index-load.test.ts:8`, `tests/tools/noise-path-win32.test.ts:1`, `tests/tools/outline-nested-locals.test.ts:1`, `tests/tools/overlay-delta.test.ts:2`, `tests/tools/overload-guard.test.ts:9`, `tests/tools/parse-failures-visible.test.ts:9`, `tests/tools/pattern-execution-regressions.test.ts:1`, `tests/tools/pattern-refactor-characterization.test.ts:1`

- `tests/tools/pattern-tools-python.test.ts:1`, `tests/tools/pattern-tools.test.ts:1`, `tests/tools/perf-tools.test.ts:1`, `tests/tools/pg-introspect-tools.test.ts:8`, `tests/tools/php-god-model.test.ts:1`, `tests/tools/php-namespace-resolver.test.ts:1`, `tests/tools/php-nplus1.test.ts:1`, `tests/tools/php-project-audit.test.ts:10`, `tests/tools/php-relations.test.ts:5`, `tests/tools/php-security-scan.test.ts:8`

- `tests/tools/php-service-resolver.test.ts:7`, `tests/tools/php-tools.test.ts:7`, `tests/tools/php-tracing.test.ts:6`, `tests/tools/php8-compat-check.test.ts:9`, `tests/tools/php8-migration-candidates.test.ts:12`, `tests/tools/phpstan-baseline.test.ts:10`, `tests/tools/plan-turn-monorepo-boost.test.ts:1`, `tests/tools/plan-turn-stale-index.test.ts:9`, `tests/tools/plan-turn.test.ts:1`, `tests/tools/prisma-schema-tools.test.ts:1`

- `tests/tools/project-profile-boundaries.test.ts:6`, `tests/tools/project-profile-conventions.test.ts:4`, `tests/tools/project-profile-react.test.ts:1`, `tests/tools/project-tools.test.ts:1`, `tests/tools/pydantic-models.test.ts:1`, `tests/tools/pyproject-tools.test.ts:1`, `tests/tools/pytest-tools.test.ts:1`, `tests/tools/python-audit.test.ts:1`, `tests/tools/python-callers.test.ts:1`, `tests/tools/python-circular-imports.test.ts:1`

- `tests/tools/python-constants-file-context.test.ts:5`, `tests/tools/python-constants-tools.test.ts:4`, `tests/tools/python-deps-analyzer.test.ts:1`, `tests/tools/python-deps-repo.test.ts:11`, `tests/tools/query-tools.test.ts:1`, `tests/tools/react-conventions.test.ts:1`, `tests/tools/react-narrow-reads.test.ts:10`, `tests/tools/react-tools-analyze-renders-extractor.test.ts:1`, `tests/tools/react-tools-perf.test.ts:1`, `tests/tools/react-tools.test.ts:1`

- `tests/tools/register-tools-journal.test.ts:1`, `tests/tools/register-tools-language-gate.test.ts:1`, `tests/tools/register-tools-lazy-loading.test.ts:1`, `tests/tools/register-tools.test.ts:1`, `tests/tools/report-react.test.ts:1`, `tests/tools/request-directory.test.ts:4`, `tests/tools/response-hints.test.ts:12`, `tests/tools/review-diff-breaking-git.test.ts:7`, `tests/tools/review-diff-prepare-timeout.test.ts:1`, `tests/tools/review-diff-tools.test.ts:1`

- `tests/tools/room-tools.test.ts:1`, `tests/tools/route-and-service-fixes.test.ts:4`, `tests/tools/route-discovery-fixes.test.ts:4`, `tests/tools/route-tools-python.test.ts:1`, `tests/tools/route-tools-real-forms.test.ts:1`, `tests/tools/route-tools.test.ts:1`, `tests/tools/ruff-tools.test.ts:1`, `tests/tools/scan-secrets-budget.test.ts:1`, `tests/tools/scan-tools-narrow-reads.test.ts:9`, `tests/tools/search-scoped-glob-cwd.test.ts:1`

- `tests/tools/search-tools-characterization.test.ts:1`, `tests/tools/secret-scan-shared.test.ts:1`, `tests/tools/secret-scan-truncation.test.ts:7`, `tests/tools/secret-tools.test.ts:1`, `tests/tools/serialization-tools.test.ts:1`, `tests/tools/sql-audit.test.ts:1`, `tests/tools/sql-dml-safety.test.ts:1`, `tests/tools/sql-drift.test.ts:1`, `tests/tools/sql-lint-schema.test.ts:1`, `tests/tools/sql-migration-diff.test.ts:1`

- `tests/tools/sql-orphan-tables.test.ts:1`, `tests/tools/sql-schema-complexity.test.ts:1`, `tests/tools/sql-search-columns.test.ts:1`, `tests/tools/sql-tools.test.ts:1`, `tests/tools/status-tools.test.ts:1`, `tests/tools/symbol-source-dedup.test.ts:1`, `tests/tools/symbol-tools-facade.test.ts:1`, `tests/tools/taint-tools.test.ts:4`, `tests/tools/test-impact-cap.test.ts:1`, `tests/tools/test-impact-tools.test.ts:1`

- `tests/tools/typecheck-tools.test.ts:1`, `tests/tools/typescript-constant-file-context.test.ts:3`, `tests/tools/typescript-constant-resolution-edge-cases.test.ts:1`, `tests/tools/watcher-token.test.ts:7`, `tests/tools/wiki-escape.test.ts:1`, `tests/tools/wiki-gitignore.test.ts:1`, `tests/tools/wiki-hub-ranker.test.ts:1`, `tests/tools/wiki-links.test.ts:1`, `tests/tools/wiki-lint-orphan-nonjournal.test.ts:1`, `tests/tools/wiki-lint.test.ts:1`

- `tests/tools/wiki-manifest.test.ts:1`, `tests/tools/wiki-module-builder.test.ts:1`, `tests/tools/wiki-page-generators.test.ts:1`, `tests/tools/wiki-surprise.test.ts:1`, `tests/tools/wiki-tools.test.ts:1`, `tests/tools/wiring-tools.test.ts:1`, `tests/tools/workspace-tools.test.ts:1`, `tests/tools/worktree-catchup-ceiling.test.ts:16`, `tests/tools/worktree-overlay-rewalk.test.ts:4`, `tests/tools/worktree-overlay-sweep.test.ts:3`

- `tests/tools/worktree-seed-donor.test.ts:12`, `tests/tools/worktree-seed-embeddings.test.ts:7`, `tests/tools/worktree-seed.test.ts:11`, `tests/tools/yii-console.test.ts:9`, `tests/tools/yii-migrations.test.ts:8`, `tests/tools/yii-modules.test.ts:12`, `tests/tools/yii-rbac.test.ts:15`, `tests/tools/yii3-attribute-candidates.test.ts:8`, `tests/tools/yii3-migration-audit.test.ts:11`

- `tests/tools/journal/generator-helpers.test.ts:1`, `tests/tools/journal/generator.test.ts:1`, `tests/tools/journal/git-client.test.ts:1,2`, `tests/tools/journal/llm-client.test.ts:1`, `tests/tools/journal/manifest-wiring.test.ts:1`, `tests/tools/journal/migrate.test.ts:1,2`, `tests/tools/journal/phase-detector.test.ts:1`, `tests/tools/journal/sentinel.test.ts:1`, `tests/tools/journal/templates.test.ts:1`

- `tests/tools/register/analysis-deadline.test.ts:6`, `tests/tools/register/compact-text-results.test.ts:2`, `tests/tools/register/core-token-diet.test.ts:1`, `tests/tools/register/describe-tools-dedupe.test.ts:1`, `tests/tools/register/handler-wrappers.test.ts:1`, `tests/tools/register/hint-reachability.test.ts:1`, `tests/tools/register/list-repos-namespaces.test.ts:1`, `tests/tools/register/meta-usage-stats.test.ts:1`, `tests/tools/register/reveal-survives-rebuild.test.ts:1`, `tests/tools/register/tool-annotations.test.ts:1`

- `tests/tools/register/tool-surface-knobs.test.ts:1`, `tests/tools/register/wrapper-wiring.test.ts:1`

- `tests/utils/config-lowram.test.ts:1`, `tests/utils/deps.test.ts:1`, `tests/utils/edge-provenance.test.ts:1`, `tests/utils/exit-now.test.ts:5`, `tests/utils/framework-detect.test.ts:1`, `tests/utils/git-validation.test.ts:1`, `tests/utils/heritage-edges.test.ts:1`, `tests/utils/hf-hub-download.test.ts:1`, `tests/utils/import-edge-cache.test.ts:6`, `tests/utils/import-graph-astro.test.ts:1`

- `tests/utils/import-graph-internals.test.ts:1`, `tests/utils/import-graph-kotlin.test.ts:1`, `tests/utils/import-graph-php.test.ts:1`, `tests/utils/import-graph-workspace-entry.test.ts:4`, `tests/utils/import-graph-workspace.test.ts:1`, `tests/utils/import-graph.test.ts:4`, `tests/utils/language-detect-cache.test.ts:6`, `tests/utils/language-detect.test.ts:1`, `tests/utils/nextjs-audit-cache.test.ts:1`, `tests/utils/nextjs.test.ts:1`

- `tests/utils/overlay-cache.test.ts:1`, `tests/utils/path-within.test.ts:2`, `tests/utils/python-import-resolver.test.ts:1`, `tests/utils/python-imports-regex-fallback.test.ts:8`, `tests/utils/python-imports.test.ts:1`, `tests/utils/react-alias.test.ts:1`, `tests/utils/safetensors-loader.test.ts:1`, `tests/utils/source-stripper.test.ts:1`, `tests/utils/ts-imports.test.ts:1`, `tests/utils/vendor-ignored.test.ts:1`

- `tests/utils/walk-backup-exclusion.test.ts:1`, `tests/utils/walk-gitignore.test.ts:7`, `tests/utils/walk.test.ts:1`, `tests/utils/wall-clock.test.ts:1`, `tests/utils/worktree.test.ts:1`

</details>

<details>
<summary>@types/node — 643 odwołań w 262 plikach</summary>

Miara pomocnicza to 643 odwołania do modułów `node:` w `src/` na 641 różnych liniach w 262 plikach. W dwóch liniach są po dwa odwołania. Są to miejsca, w których kompilator potrzebuje deklaracji wbudowanych API. Nie wliczam odwołań globalnych takich jak `process` i `Buffer` ani wbudowanych modułów testów. Bezpośrednich importów z nazwy `@types/node` jest 0. Potwierdzeniem użycia jest wynik `tsc --listFiles` w sekcji 11.

- `src/cli.ts:3,4,5,6,7`, `src/config.ts:1,2,3`, `src/install-check.ts:113,114,115,135`, `src/postinstall.ts:14,15,16`, `src/server-helpers.ts:3,4,5`, `src/server.ts:21,22,23,27,269,495,496,691,691,692,692`

- `src/cache/hono-cache.ts:15`

- `src/cli/auto-prune.ts:1,2,3,4`, `src/cli/client-entries.ts:1,2,3`, `src/cli/commands-daemon.ts:1,2,10,104`, `src/cli/commands-maintenance.ts:1`, `src/cli/git-hooks-installer.ts:16,17,18,19,20,21,22`, `src/cli/journal-commands.ts:7,8,91`, `src/cli/orphan-guard.ts:1`, `src/cli/owner-only-file.ts:1,2,3`, `src/cli/service.ts:1,2,3,6,7`, `src/cli/setup.ts:5,6`

- `src/cli/shell-templates.ts:9,10,11,12`

- `src/cli/hooks/input.ts:1`, `src/cli/hooks/post-tool-use.ts:1,2,3,4,5`, `src/cli/hooks/pre-compact.ts:1,2,3`, `src/cli/hooks/pre-tool-use.ts:1,2`, `src/cli/hooks/search-first.ts:1,2,3,4`, `src/cli/hooks/session.ts:1,2,3,4,5`, `src/cli/hooks/shared.ts:1,2,3,4`, `src/cli/hooks/wiki.ts:1,2,3`

- `src/cli/prune/databases.ts:1,2`, `src/cli/prune/reclaim.ts:1,2,3`, `src/cli/prune/registry-liveness.ts:1,2,3`, `src/cli/prune/shared.ts:1,2`

- `src/cli/setup/claude.ts:1,2,3`, `src/cli/setup/codex-project-auto.ts:1,2,3,4`, `src/cli/setup/codex.ts:1,2,3,4`, `src/cli/setup/fs.ts:1,2,3,4,5`, `src/cli/setup/gemini.ts:1,2,3`, `src/cli/setup/hooks.ts:1`, `src/cli/setup/mcp.ts:2,3,4,5`, `src/cli/setup/rules.ts:1,2,3`

- `src/lsp/lsp-client.ts:1`, `src/lsp/lsp-manager.ts:1,2`, `src/lsp/lsp-servers.ts:1,2,3,4`, `src/lsp/lsp-tools.ts:1,2,3`

- `src/native/index.ts:16,17,18,19`

- `src/parser/grammar-warnings.ts:1`, `src/parser/parse-worker.ts:22`, `src/parser/parser-manager.ts:6,7`, `src/parser/parser-pool.ts:13,14,15,16`

- `src/parser/extractors/hono-ast-utils.ts:1`, `src/parser/extractors/hono-context-extractor.ts:1`, `src/parser/extractors/hono-runtime-extractor.ts:1,2,3`, `src/parser/extractors/hono.ts:12,13,14`

- `src/register-tool-groups/meta.ts:1,272`

- `src/register-tool-groups/core/index-jobs.ts:1`, `src/register-tool-groups/core/index.ts:1`

- `src/register-tools/autoload.ts:1,300,301,458,504`, `src/register-tools/repo-version.ts:1,2`

- `src/retrieval/semantic-handlers.ts:214`

- `src/search/bm25-native-store.ts:1,2`, `src/search/bm25-store.ts:1,2,3`, `src/search/bm25.ts:1`, `src/search/embed-gate.ts:49`, `src/search/native-vectors.ts:18`, `src/search/semantic.ts:1`, `src/search/static-embedding-provider.ts:12,13,14`, `src/search/tool-embedding-storage.ts:1,2,3`, `src/search/tool-ranker-bm25.ts:1`

- `src/server-helpers/client-directory.ts:13,14,15,16,17,18,19`, `src/server-helpers/formatted-data.ts:1`, `src/server-helpers/graceful-stop.ts:1`, `src/server-helpers/health-vitals.ts:1,2`, `src/server-helpers/repo-resolution.ts:1,2,3`, `src/server-helpers/request-context.ts:1,2`, `src/server-helpers/shown-source.ts:33,34,35,36`, `src/server-helpers/stdio-diagnostics.ts:1,2`

- `src/storage/_shared.ts:1,2,3`, `src/storage/chunk-store.ts:1,2,3,4,5,6,108,150,235,259,264,460,476,481,504`, `src/storage/embedding-checkpoint.ts:22,23`, `src/storage/embedding-store.ts:1,2,144,145,210,295,323,327`, `src/storage/file-lock.ts:6`, `src/storage/graph-store.ts:1`, `src/storage/group-registry.ts:1,2`, `src/storage/hash-snapshot.ts:1`, `src/storage/index-store.ts:1,2,3,4`, `src/storage/registry.ts:1,2,3,4`

- `src/storage/session-state.ts:2,3,4`, `src/storage/shared-embedding-cache.ts:1,2,3,4,5,6`, `src/storage/usage-stats.ts:1,2`, `src/storage/usage-tracker.ts:1,2,3,4,5,6`, `src/storage/vector-file.ts:22,23,24`, `src/storage/watcher.ts:22`, `src/storage/workspace-resolver.ts:1,2`

- `src/storage/sqlite/accessors.ts:1`, `src/storage/sqlite/connection.ts:1,2,3,4`, `src/storage/sqlite/index-io.ts:1`, `src/storage/sqlite/native-sqlite.ts:1`, `src/storage/sqlite/overlay.ts:1`, `src/storage/sqlite/runtime.ts:1,30`

- `src/storage/telemetry/aggregator.ts:4`, `src/storage/telemetry/anon-id.ts:4,5,6,7`, `src/storage/telemetry/config.ts:4,5,6`, `src/storage/telemetry/env-profile.ts:4,5,6`, `src/storage/telemetry/retro-aggregator.ts:1,2,3`, `src/storage/telemetry/uploader.ts:7,18,19,20,21`

- `src/tools/agent-config-tools.ts:1,2`, `src/tools/analysis-deadline.ts:1`, `src/tools/ast-query-tools.ts:3,4`, `src/tools/astro-audit.ts:184`, `src/tools/astro-config.ts:12,13`, `src/tools/astro-db-audit.ts:8,9,10`, `src/tools/astro-env-validator.ts:10,11,12`, `src/tools/astro-image-audit.ts:9,10`, `src/tools/astro-islands.ts:4,5`, `src/tools/astro-middleware.ts:12,13`

- `src/tools/astro-migration.ts:8,9,10`, `src/tools/astro-sessions.ts:8,9,10`, `src/tools/astro-svg-components.ts:4,5,6`, `src/tools/complexity-tools.ts:2`, `src/tools/conversation-cache.ts:1`, `src/tools/conversation-file-stamps.ts:1,2`, `src/tools/conversation-incremental.ts:1,2`, `src/tools/conversation-index-tools.ts:1,2`, `src/tools/conversation-paths.ts:1,2`, `src/tools/coordinator-tools.ts:1,2,3,4`

- `src/tools/cross-repo-contract-resolver.ts:1,2`, `src/tools/dependency-audit-freshness-tools.ts:1,2`, `src/tools/dependency-audit-license-tools.ts:1,2`, `src/tools/dependency-audit-lockfile-tools.ts:1,2`, `src/tools/dependency-audit-tools.ts:7,8`, `src/tools/dependency-audit-vulnerability-tools.ts:1,2`, `src/tools/django-settings.ts:8,9`, `src/tools/django-view-security-tools.ts:1,2`, `src/tools/dup-check-git.ts:6,7`, `src/tools/dup-check-tools.ts:10,11`

- `src/tools/framework-detect-repo.ts:1`, `src/tools/git-exec.ts:1,2`, `src/tools/git-tree-guard.ts:1`, `src/tools/hono-dead-routes.ts:17,18,19`, `src/tools/hono-security.ts:22,23,24`, `src/tools/hotspot-tools.ts:1,2`, `src/tools/index-tools.ts:1,2,3`, `src/tools/insights-tools.ts:1,2,3,4`, `src/tools/journal-generator-helpers.ts:1,2,3,4`, `src/tools/journal-generator.ts:1,2`

- `src/tools/journal-git-client.ts:1`, `src/tools/journal-migrator.ts:1,2,3`, `src/tools/journal-sentinel.ts:1`, `src/tools/kotlin-sealed-tools.ts:1,2`, `src/tools/lens-tools.ts:1,2`, `src/tools/memory-tools.ts:1,2`, `src/tools/migration-lint-tools.ts:11,12`, `src/tools/nest-di-tools.ts:5,6`, `src/tools/nest-guard-tools.ts:5,6`, `src/tools/nest-module-tools.ts:5,6`

- `src/tools/nest-route-tools.ts:5,6`, `src/tools/nextjs-api-contract-tools.ts:13,14`, `src/tools/nextjs-boundary-tools.ts:10,11`, `src/tools/nextjs-component-readers.ts:11,12`, `src/tools/nextjs-component-tools.ts:18,19`, `src/tools/nextjs-data-flow-tools.ts:10,11`, `src/tools/nextjs-link-tools.ts:10,11`, `src/tools/nextjs-metadata-tools.ts:10,11`, `src/tools/nextjs-route-readers.ts:11,12`, `src/tools/nextjs-route-tools.ts:11`

- `src/tools/nextjs-security-tools.ts:14,15`, `src/tools/php-event-tools.ts:6,7`, `src/tools/php-namespace-tools.ts:6,7`, `src/tools/php-nplus1-tools.ts:6,7`, `src/tools/php-security-tools.ts:6,7`, `src/tools/php-service-tools.ts:6,7`, `src/tools/php-view-tools.ts:6,7`, `src/tools/php8-compat-tools.ts:19,20`, `src/tools/php8-migration-candidates-tools.ts:40,41`, `src/tools/phpstan-baseline-tools.ts:29,30`

- `src/tools/prisma-schema-tools.ts:11,12`, `src/tools/project-output.ts:1,2,3`, `src/tools/project-profile-extractors.ts:1,2,3,4`, `src/tools/project-profile-fs.ts:1`, `src/tools/project-profile-hono.ts:1,29,30`, `src/tools/project-profile-imports.ts:1,2`, `src/tools/project-profile-next.ts:1,2`, `src/tools/project-profile-persistence.ts:1,2,3`, `src/tools/project-profile-stack.ts:1,2`, `src/tools/project-tools.ts:9,10`

- `src/tools/pyproject-tools.ts:8,9`, `src/tools/python-circular-imports.ts:11,12`, `src/tools/python-deps-analyzer.ts:11,12`, `src/tools/report-tools.ts:1,2`, `src/tools/ruff-tools.ts:5`, `src/tools/secret-detectors.ts:1`, `src/tools/secret-file-scanner.ts:1,2`, `src/tools/secret-tools.ts:11,12`, `src/tools/sql-migration-diff-tools.ts:86,87`, `src/tools/symbol-analysis-tools.ts:1,2,4`

- `src/tools/symbol-context-tools.ts:1,2`, `src/tools/symbol-lookup-tools.ts:1,2`, `src/tools/symbol-reference-tools.ts:1,2,3,4`, `src/tools/test-impact-tools.ts:1,2`, `src/tools/typecheck-tools.ts:7`, `src/tools/wiki-lint.ts:1,2`, `src/tools/wiki-module-builder.ts:6,7`, `src/tools/wiki-overview-sources.ts:8`, `src/tools/wiki-tools.ts:1,2,3`, `src/tools/workspace-tools.ts:1,2`

- `src/tools/yii-migrations-tools.ts:30,31`, `src/tools/yii-modules-tools.ts:23,24`, `src/tools/yii-rbac-tools.ts:38,39`, `src/tools/yii3-attribute-candidates-tools.ts:46,47`, `src/tools/yii3-migration-report.ts:1,2`, `src/tools/yii3-migration-scanner.ts:1,2,3`

- `src/tools/astro-actions/callers.ts:1,2`, `src/tools/astro-actions/parser.ts:1,2`

- `src/tools/astro-content-collections/diagnostics.ts:1,2`, `src/tools/astro-content-collections/discovery.ts:1,2`, `src/tools/astro-content-collections/schema.ts:1`

- `src/tools/index-tools/file-indexer.ts:1,3,4`, `src/tools/index-tools/folder-indexer.ts:1,2,3`, `src/tools/index-tools/folder-merge.ts:1,2`, `src/tools/index-tools/out-of-process.ts:29,30,31,32,33`, `src/tools/index-tools/parse.ts:1,2,4,5`, `src/tools/index-tools/registry.ts:1,2,3`, `src/tools/index-tools/snapshot-reuse.ts:4,5`, `src/tools/index-tools/snapshots.ts:1,2,3,4,103`, `src/tools/index-tools/watcher.ts:1`, `src/tools/index-tools/worktree-overlay.ts:18,19,20,21,22`

- `src/tools/index-tools/worktree-seed-embeddings.ts:25,26,27,28,29,30`, `src/tools/index-tools/worktree-seed.ts:34,35,36`

- `src/tools/nest-ext-tools/shared.ts:1,2`

- `src/tools/patterns/execution.ts:3,4,5`

- `src/tools/plan-turn/framework-context.ts:1`

- `src/tools/python-constants/file-context.ts:1,2`

- `src/tools/review-diff/checks/breaking.ts:1`, `src/tools/review-diff/checks/test-gaps.ts:1`

- `src/tools/route-tools/file-sources.ts:1,2`, `src/tools/route-tools/hono.ts:1`, `src/tools/route-tools/laravel-declarations.ts:1`, `src/tools/route-tools/next-trace.ts:1`

- `src/tools/search-tools/ripgrep.ts:1,2`, `src/tools/search-tools/text-search.ts:1,2,3`, `src/tools/search-tools/zero-hit.ts:88`

- `src/tools/taint/python-context.ts:1,2`

- `src/tools/typescript-constants/file-context.ts:1,2`

- `src/utils/git-head.ts:6`, `src/utils/hf-download-integrity.ts:1,2`, `src/utils/hf-download-stream.ts:4`, `src/utils/hf-hub-download.ts:6,7,8,9`, `src/utils/language-detect.ts:11,12,13,87,207`, `src/utils/loopback.ts:14`, `src/utils/nextjs.ts:1,2`, `src/utils/path-within.ts:1`, `src/utils/tsconfig-paths.ts:25,26`, `src/utils/walk.ts:1`

- `src/utils/worktree.ts:1,2`

- `src/utils/import-graph/collect.ts:1,3`, `src/utils/import-graph/edge-cache.ts:1,2,3,4`, `src/utils/import-graph/metrics.ts:1`, `src/utils/import-graph/typescript-edge-collector.ts:1`, `src/utils/import-graph/workspace-entry.ts:1,2`

- `src/utils/walk/errors.ts:1,2`, `src/utils/walk/filters.ts:1`, `src/utils/walk/gitignore.ts:1,2`, `src/utils/walk/traversal.ts:1,2`, `src/utils/walk/types.ts:1`

</details>

<a id="posrednie"></a>

## 8. Wszystkie 349 wpisów pośrednich npm

Poniższy rejestr uzupełnia 30 wierszy bezpośrednich do 379. Każdy wpis podaje wersję i wiersz `L` w `package-lock.json`. W kolumnie „Kto wymaga” liczba oznacza liczbę rozwiązanych krawędzi przychodzących. Po nazwie odbiorcy znajduje się wiersz wymagania w tym samym lockfile. `o` oznacza krawędź opcjonalną, `p` wymagany peer, `p?` peer opcjonalny. Zakres **P** to graf poza dev i bez krawędzi opcjonalnych, **O** produkcja osiągalna tylko przez opcjonalne gałęzie, **D** wyłącznie narzędzia. Strzałka wskazuje rolę po redukcjach z PR 2–4. `P → O` oznacza, że po przeniesieniu SDK została tylko opcjonalna ścieżka, `P → D` oznacza wyłącznie dev, a `→ −` oznacza usunięcie. Żaden wiersz nie jest samodzielnym pakietem przeglądarkowym CodeSift.

**Decyzje i ryzyko.** Dla ZOSTAW powodem jest wskazane wymaganie konkretnego konsumenta, a nakład redukcji wynosi 0 h. Ryzyko samodzielnego odcięcia wymaganej paczki P jest wysokie. Dla pozostawionych gałęzi O i D oceniam je jako średnie z uwagi na ograniczenie do określonej funkcji lub narzędzia. Wbudowane funkcje Node nie mogą podmienić importu wewnątrz wydanej zależności. Zmiana wymaga aktualizacji rodzica lub rezygnacji z jego funkcji. Wiersze z przejściem oceniam według roli wyjściowej. Cztery wiersze USUŃ dotyczą wyłącznie skutku PR 3, stąd niskie ryzyko. Nakład na poprawki wersji liczę przy odpowiednim PR w sekcji 4. Nie edytować ręcznie ich rekordów. Δ w tym aneksie to liczba innych węzłów, które straciłyby wszystkie drogi po hipotetycznym odcięciu **danego węzła** od wszystkich rodziców. Takiej operacji nie wykonuje się pod działającym konsumentem. Nie sumować wierszy.

**API i stan.** Dla przykładu podaję plik i wiersz w archiwum wskazanego rodzica, nie w repozytorium. Przeskanowano 8 365 plików JS/TS i deklaracji w 125 archiwach z co najmniej jedną rozwiązaną zależnością. Każde z nich miało zgodny skrót `integrity`. Pokazuję symbol, lokalne wiązanie lub ścieżkę modułu, nie wszystkie wywołania biblioteki zewnętrznej. Dla binariów i brakujących literałów podaję mechanizm lub ograniczenie. Data przy `latest` pochodzi z tej samej kwerendy rejestru co dla deklaracji głównych. W kolumnie „Skrypt / GHSA” kreska oznacza brak instalacyjnych hooków, a 0 brak dopasowań w npm i OSV. Szczegóły pięciu skryptów i czterech GHSA znajdują się w [sekcji 3](#bezpieczenstwo).

<details>
<summary>Gałąź opuszczająca lockfile razem z voyageai (4)</summary>

| Nazwa i lock | Kto wymaga | Rola | API lub mechanizm | Najnowsze i data | Licencja | Skrypt / GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `node-fetch@2.7.0`<br>L4369 | 1 · `voyageai:5621` | O → − | `voyageai/dist/cjs/core/fetcher/getFetchFn.js:58` · `node-fetch`. Jedyny korzeń to `voyageai`. | [3.3.2](https://registry.npmjs.org/node-fetch) · 2023-07-25<br>↳ `2.7.0` · 2023-08-23 | MIT | — / 0 | USUŃ | 3 | niskie | w PR 3 |
| `tr46@0.0.3`<br>L5307 | 1 · `whatwg-url:5659` | O → − | `whatwg-url/lib/url-state-machine.js:3` · `tr46`. Jedyny korzeń to `voyageai`. | [7.0.0](https://registry.npmjs.org/tr46) · 2026-10-04 | MIT | — / 0 | USUŃ | 0 | niskie | w PR 3 |
| `webidl-conversions@3.0.1`<br>L5645 | 1 · `whatwg-url:5660` | O → − | `whatwg-url/lib/URL.js:3` · `conversions`. Jedyny korzeń to `voyageai`. | [8.0.1](https://registry.npmjs.org/webidl-conversions) · 2026-01-02 | BSD-2-Clause | — / 0 | USUŃ | 0 | niskie | w PR 3 |
| `whatwg-url@5.0.0`<br>L5652 | 1 · `node-fetch:4376` | O → − | `node-fetch/lib/index.mjs:4` · `whatwgUrl`. Jedyny korzeń to `voyageai`. | [17.3.2](https://registry.npmjs.org/whatwg-url) · 2026-12-13 | MIT | — / 0 | USUŃ | 2 | niskie | w PR 3 |

</details>

<details>
<summary>Pakiety przechodzące poza produkcję z SDK v1 (85)</summary>

| Nazwa i lock | Kto wymaga | Rola | API lub mechanizm | Najnowsze i data | Licencja | Skrypt / GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `accepts@2.0.0`<br>L2792 | 1 · `express:3331` | P → D | `express/lib/request.js:16` · `accepts` | [1.3.9](https://registry.npmjs.org/accepts) · 2026-12-07<br>`next` = 2.0.0 z 2024-08-31 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `ajv-formats@3.0.1`<br>L2831 | 1 · `@modelcontextprotocol/sdk:1538` | P → D | `@modelcontextprotocol/sdk/dist/cjs/validation/ajv-provider.js:50` · `addFormats` | [3.0.1](https://registry.npmjs.org/ajv-formats) · 2024-03-30 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `body-parser@2.4.0`<br>L2876 | 1 · `express:3332` | P → D | `express/lib/express.js:15` · `bodyParser` | [2.4.0](https://registry.npmjs.org/body-parser) · 2026-10-22 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `bytes@3.1.2`<br>L2921 | 2 · `body-parser:2882`<br>`raw-body:4865` | P → D | `raw-body/index.js:16` · `bytes` | [3.1.2](https://registry.npmjs.org/bytes) · 2022-01-28 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `call-bind-apply-helpers@1.0.2`<br>L2930 | 3 · `call-bound:2949`<br>`dunder-proto:3138`<br>`get-intrinsic:3509` | P → D | `dunder-proto/get.js:3` · `callBind` | [1.0.2](https://registry.npmjs.org/call-bind-apply-helpers) · 2025-02-12 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `call-bound@1.0.4`<br>L2943 | 2 · `side-channel-map:5167`<br>`side-channel-weakmap:5185` | P → D | `side-channel-map/index.js:4` · `callBound` | [1.0.4](https://registry.npmjs.org/call-bound) · 2025-03-03 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `content-disposition@1.0.1`<br>L2983 | 1 · `express:3333` | P → D | `express/lib/response.js:15` · `contentDisposition` | [3.1.0](https://registry.npmjs.org/content-disposition) · 2026-11-18 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `content-type@1.0.5`<br>L2996 | 2 · `@modelcontextprotocol/sdk:1539`<br>`express:3334` | P → D | `express/lib/utils.js:16` · `contentType` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `content-type@2.0.0`<br>L5378 | 1 · `type-is:5366` | P → D | `type-is/index.js:15` · `contentType` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `content-type@2.1.0`<br>L2900 | 1 · `body-parser:2883` | P → D | `body-parser/lib/read.js:20` · `contentType` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `cookie@0.7.2`<br>L3005 | 1 · `express:3335` | P → D | `express/lib/response.js:30` · `cookie` | [2.0.2](https://registry.npmjs.org/cookie) · 2026-11-05 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `cookie-signature@1.2.2`<br>L3014 | 1 · `express:3336` | P → D | `express/lib/response.js:26` · `.sign` | [1.2.2](https://registry.npmjs.org/cookie-signature) · 2024-10-29 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `cors@2.8.6`<br>L3023 | 1 · `@modelcontextprotocol/sdk:1540` | P → D | `@modelcontextprotocol/sdk/dist/esm/server/auth/handlers/token.js:3` · `cors` | [2.8.6](https://registry.npmjs.org/cors) · 2026-01-22 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `cross-spawn@7.1.2`<br>L3040 | 1 · `@modelcontextprotocol/sdk:1541` | P → D | `@modelcontextprotocol/sdk/dist/esm/client/stdio.js:1` · `spawn` | [8.0.0](https://registry.npmjs.org/cross-spawn) · 2026-11-29 | MIT | — / 0 | ZOSTAW | 5 | wysokie | 0 h |
| `debug@4.4.3`<br>L3054 | 6 · `body-parser:2884`<br>`express:3337`<br>`express-rate-limit:3374`<br>`finalhandler:3439`<br>`router:4952`<br>`send:4994` | P → D | `finalhandler/index.js:14` · `debug` | [4.4.3](https://registry.npmjs.org/debug) · 2025-09-13 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `depd@2.0.0`<br>L3107 | 3 · `express:3338`<br>`http-errors:3730`<br>`router:4953` | P → D | `http-errors/index.js:15` · `deprecate` | [2.0.0](https://registry.npmjs.org/depd) · 2018-10-26 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `dunder-proto@1.0.1`<br>L3132 | 1 · `get-proto:3533` | P → D | `get-proto/index.js:6` · `getDunderProto dunder-proto/get` | [1.0.1](https://registry.npmjs.org/dunder-proto) · 2024-12-17 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `ee-first@1.1.1`<br>L3146 | 1 · `on-finished:4447` | P → D | `on-finished/index.js:24` · `first` | [1.1.1](https://registry.npmjs.org/ee-first) · 2015-05-25 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `encodeurl@2.0.0`<br>L3152 | 4 · `express:3339`<br>`finalhandler:3440`<br>`send:4995`<br>`serve-static:5036` | P → D | `finalhandler/index.js:15` · `encodeUrl` | [3.0.1](https://registry.npmjs.org/encodeurl) · 2026-11-12<br>↳ `2.0.3` · 2026-11-12 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `es-object-atoms@1.1.2`<br>L3186 | 2 · `get-intrinsic:3512`<br>`get-proto:3534` | P → D | `get-intrinsic/index.js:5` · `$Object` | [1.1.2](https://registry.npmjs.org/es-object-atoms) · 2026-05-22 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `escape-html@1.0.3`<br>L3247 | 4 · `express:3340`<br>`finalhandler:3441`<br>`send:4996`<br>`serve-static:5037` | P → D | `finalhandler/index.js:16` · `escapeHtml` | [1.0.3](https://registry.npmjs.org/escape-html) · 2015-09-01 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `etag@1.8.1`<br>L3276 | 2 · `express:3341`<br>`send:4997` | P → D | `send/index.js:19` · `etag` | [2.0.0](https://registry.npmjs.org/etag) · 2026-11-21 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `eventsource@3.0.7`<br>L3294 | 1 · `@modelcontextprotocol/sdk:1542` | P → D | `@modelcontextprotocol/sdk/dist/cjs/client/sse.js:4` · `eventsource_1` | [5.1.9](https://registry.npmjs.org/eventsource) · 2026-12-27 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `eventsource-parser@3.0.6`<br>L3306 | 2 · `@modelcontextprotocol/sdk:1543`<br>`eventsource:3300` | P → D | `eventsource/dist/index.js:1` · `{ createParser }` | [4.1.4](https://registry.npmjs.org/eventsource-parser) · 2026-12-26 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `express@5.2.1`<br>L3325 | 2 · `@modelcontextprotocol/sdk:1544`<br>`express-rate-limit:3384` p | P → D | `@modelcontextprotocol/sdk/dist/esm/server/express.js:1` · `express` | [5.3.0](https://registry.npmjs.org/express) · 2026-10-09 | MIT | — / 0 | ZOSTAW | 48 | wysokie | 0 h |
| `express-rate-limit@8.6.0`<br>L3368 | 1 · `@modelcontextprotocol/sdk:1545` | P → D | `@modelcontextprotocol/sdk/dist/esm/server/auth/handlers/token.js:6` · `{ rateLimit }` | [8.7.6](https://registry.npmjs.org/express-rate-limit) · 2026-12-10 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `fast-deep-equal@3.1.3`<br>L3387 | 1 · `ajv:2821` | P → D | `ajv/dist/runtime/equal.js:4` · `equal` | [3.1.5](https://registry.npmjs.org/fast-deep-equal) · 2026-12-26 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `fast-uri@3.1.9`<br>L3400 | 1 · `ajv:2822` | P → D | `ajv/dist/runtime/uri.js:3` · `uri` | [4.2.4](https://registry.npmjs.org/fast-uri) · 2026-11-24 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `finalhandler@2.1.1`<br>L3433 | 1 · `express:3342` | P → D | `express/lib/application.js:16` · `finalhandler` | [2.1.1](https://registry.npmjs.org/finalhandler) · 2025-12-01 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `forwarded@0.2.0`<br>L3461 | 1 · `proxy-addr:4823` | P → D | `proxy-addr/index.js:23` · `forwarded` | [0.2.0](https://registry.npmjs.org/forwarded) · 2021-05-31 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `fresh@2.0.0`<br>L3470 | 2 · `express:3343`<br>`send:4998` | P → D | `send/index.js:20` · `fresh` | [3.0.0](https://registry.npmjs.org/fresh) · 2026-12-02 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `function-bind@1.1.2`<br>L3494 | 3 · `call-bind-apply-helpers:2937`<br>`get-intrinsic:3513`<br>`hasown:3709` | P → D | `call-bind-apply-helpers/index.js:3` · `bind` | [1.1.2](https://registry.npmjs.org/function-bind) · 2023-10-12 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `get-intrinsic@1.3.0`<br>L3503 | 3 · `call-bound:2950`<br>`side-channel-map:5169`<br>`side-channel-weakmap:5187` | P → D | `call-bound/index.js:3` · `GetIntrinsic` | [1.3.2](https://registry.npmjs.org/get-intrinsic) · 2026-12-28 | MIT | — / 0 | ZOSTAW | 6 | wysokie | 0 h |
| `get-proto@1.0.1`<br>L3527 | 1 · `get-intrinsic:3514` | P → D | `get-intrinsic/index.js:57` · `getProto` | [1.0.1](https://registry.npmjs.org/get-proto) · 2025-01-02 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `has-symbols@1.1.0`<br>L3691 | 1 · `get-intrinsic:3516` | P → D | `get-intrinsic/index.js:55` · `hasSymbols` | [1.1.0](https://registry.npmjs.org/has-symbols) · 2024-12-02 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `hasown@2.0.4`<br>L3703 | 1 · `get-intrinsic:3517` | P → D | `get-intrinsic/index.js:244` · `hasOwn` | [2.0.4](https://registry.npmjs.org/hasown) · 2026-05-28 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `http-errors@2.0.1`<br>L3724 | 4 · `body-parser:2885`<br>`express:3344`<br>`raw-body:4866`<br>`send:4999` | P → D | `raw-body/index.js:17` · `createError` | [2.0.1](https://registry.npmjs.org/http-errors) · 2025-11-20 | MIT | — / 0 | ZOSTAW | 3 | wysokie | 0 h |
| `iconv-lite@0.7.3`<br>L3744 | 2 · `body-parser:2886`<br>`raw-body:4867` | P → D | `raw-body/index.js:18` · `iconv` | [1.1.0](https://registry.npmjs.org/iconv-lite) · 2026-12-28 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `inherits@2.0.4`<br>L3769 | 1 · `http-errors:3731` | P → D | `http-errors/index.js:18` · `inherits` | [2.0.4](https://registry.npmjs.org/inherits) · 2019-06-19 | ISC | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `ip-address@10.7.4`<br>L3775 | 1 · `express-rate-limit:3375` | P → D | `express-rate-limit/dist/index.mjs:3` · `{ Address6 }` | [10.7.8](https://registry.npmjs.org/ip-address) · 2026-12-21 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `ipaddr.js@1.9.1`<br>L3784 | 1 · `proxy-addr:4824` | P → D | `proxy-addr/index.js:24` · `ipaddr` | [2.5.0](https://registry.npmjs.org/ipaddr.js) · 2026-08-04 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `is-promise@4.0.0`<br>L3814 | 1 · `router:4954` | P → D | `router/index.js:15` · `isPromise` | [4.0.0](https://registry.npmjs.org/is-promise) · 2020-04-27 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `isexe@2.0.0`<br>L3820 | 1 · `which:5669` | P → D | `which/which.js:7` · `isexe` | [4.0.0](https://registry.npmjs.org/isexe) · 2026-02-09 | ISC | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `jose@6.2.1`<br>L3832 | 1 · `@modelcontextprotocol/sdk:1547` | P → D | `@modelcontextprotocol/sdk/dist/cjs/client/auth-extensions.js:47` · `jose` | [6.3.1](https://registry.npmjs.org/jose) · 2026-12-08 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `json-schema-traverse@1.0.0`<br>L3884 | 1 · `ajv:2823` | P → D | `ajv/dist/compile/resolve.js:6` · `traverse` | [1.1.0](https://registry.npmjs.org/json-schema-traverse) · 2026-12-29 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `json-schema-typed@8.0.2`<br>L3890 | 1 · `@modelcontextprotocol/sdk:1548` | P → D | `@modelcontextprotocol/sdk/dist/cjs/validation/types.d.ts:1` · `{ JSONSchema }` | [9.0.0](https://registry.npmjs.org/json-schema-typed) · 2026-10-15 | BSD-2-Clause | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `math-intrinsics@1.1.0`<br>L4245 | 1 · `get-intrinsic:3518` | P → D | `get-intrinsic/index.js:15` · `abs math-intrinsics/abs` | [1.1.0](https://registry.npmjs.org/math-intrinsics) · 2024-12-19 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `media-typer@1.1.0`<br>L4254 | 1 · `type-is:5367` | P → D | `type-is/index.js:17` · `typer` | [2.0.0](https://registry.npmjs.org/media-typer) · 2026-05-27<br>↳ `1.1.1` · 2026-07-23 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `merge-descriptors@2.0.0`<br>L4263 | 1 · `express:3345` | P → D | `express/lib/express.js:17` · `mixin` | [2.0.0](https://registry.npmjs.org/merge-descriptors) · 2023-11-16 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `mime-db@1.54.0`<br>L4275 | 1 · `mime-types:4290` | P → D | `mime-types/index.js:15` · `db` | [1.54.0](https://registry.npmjs.org/mime-db) · 2025-03-18 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `mime-types@3.0.2`<br>L4284 | 4 · `accepts:2798`<br>`express:3346`<br>`send:5000`<br>`type-is:5368` | P → D | `accepts/index.js:16` · `mime` | [3.0.2](https://registry.npmjs.org/mime-types) · 2025-11-20 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `ms@2.1.3`<br>L4309 | 2 · `debug:3060`<br>`send:5001` | P → D | `send/index.js:23` · `ms` | [2.1.3](https://registry.npmjs.org/ms) · 2020-12-08<br>↳ `4.0.0-nightly.202508271359` · 2025-08-27 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `negotiator@1.0.0`<br>L4354 | 1 · `accepts:2799` | P → D | `accepts/index.js:15` · `Negotiator` | [1.1.0](https://registry.npmjs.org/negotiator) · 2026-08-20<br>↳ `0.6.5` · 2026-12-07 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `object-assign@4.1.1`<br>L4390 | 1 · `cors:3029` | P → D | `cors/lib/index.js:5` · `assign` | [4.1.1](https://registry.npmjs.org/object-assign) · 2017-01-16 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `object-inspect@1.13.4`<br>L4399 | 4 · `side-channel:5133`<br>`side-channel-list:5152`<br>`side-channel-map:5170`<br>`side-channel-weakmap:5188` | P → D | `side-channel-list/index.js:3` · `inspect` | [1.14.0](https://registry.npmjs.org/object-inspect) · 2026-11-18 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `on-finished@2.4.1`<br>L4441 | 4 · `body-parser:2887`<br>`express:3347`<br>`finalhandler:3442`<br>`send:5002` | P → D | `finalhandler/index.js:17` · `onFinished` | [2.4.2](https://registry.npmjs.org/on-finished) · 2026-10-22 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `once@1.4.0`<br>L4453 | 1 · `express:3348` | P → D | `express/lib/application.js:25` · `once` | [1.4.0](https://registry.npmjs.org/once) · 2016-09-06 | ISC | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `parseurl@1.3.3`<br>L4560 | 4 · `express:3349`<br>`finalhandler:3443`<br>`router:4955`<br>`serve-static:5038` | P → D | `finalhandler/index.js:18` · `parseUrl` | [1.3.3](https://registry.npmjs.org/parseurl) · 2019-04-16 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `path-key@3.1.1`<br>L4569 | 1 · `cross-spawn:3046` | P → D | `cross-spawn/lib/util/resolveCommand.js:5` · `getPathKey` | [4.0.0](https://registry.npmjs.org/path-key) · 2021-04-09 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `path-to-regexp@8.4.2`<br>L4578 | 1 · `router:4956` | P → D | `router/lib/layer.js:16` · `pathRegexp` | [9.0.1](https://registry.npmjs.org/path-to-regexp) · 2026-12-04 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `pkce-challenge@5.0.1`<br>L4704 | 1 · `@modelcontextprotocol/sdk:1549` | P → D | `@modelcontextprotocol/sdk/dist/esm/client/auth.js:1` · `pkceChallenge` | [6.0.2](https://registry.npmjs.org/pkce-challenge) · 2026-12-19 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `proxy-addr@2.0.8`<br>L4817 | 1 · `express:3350` | P → D | `express/lib/utils.js:19` · `proxyaddr` | [2.0.8](https://registry.npmjs.org/proxy-addr) · 2026-09-15 | MIT | — / 0 | ZOSTAW | 2 | wysokie | 0 h |
| `qs@6.17.1`<br>L4834 | 2 · `body-parser:2888`<br>`express:3351` | P → D | `express/lib/utils.js:20` · `qs` | [6.17.2](https://registry.npmjs.org/qs) · 2026-12-10 | BSD-3-Clause | — / 0 | ZOSTAW | 15 | wysokie | 0 h |
| `range-parser@1.2.1`<br>L4850 | 2 · `express:3352`<br>`send:5003` | P → D | `send/index.js:25` · `parseRange` | [2.0.0](https://registry.npmjs.org/range-parser) · 2026-11-18 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `raw-body@3.0.2`<br>L4859 | 2 · `@modelcontextprotocol/sdk:1550`<br>`body-parser:2889` | P → D | `body-parser/lib/read.js:15` · `getBody` | [4.0.0](https://registry.npmjs.org/raw-body) · 2026-07-12 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `require-from-string@2.0.2`<br>L4874 | 1 · `ajv:2824` | P → D | `ajv/dist/standalone/instance.js:5` · `requireFromString` | [2.0.2](https://registry.npmjs.org/require-from-string) · 2018-04-09 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `router@2.2.0`<br>L4946 | 1 · `express:3353` | P → D | `express/lib/express.js:19` · `Router` | [2.3.0](https://registry.npmjs.org/router) · 2026-11-17 | MIT | — / 0 | ZOSTAW | 2 | wysokie | 0 h |
| `safer-buffer@2.1.2`<br>L4962 | 1 · `iconv-lite:3750` | P → D | `iconv-lite/lib/index.js:3` · `.Buffer` | [2.1.2](https://registry.npmjs.org/safer-buffer) · 2018-04-08 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `send@1.2.1`<br>L4988 | 2 · `express:3354`<br>`serve-static:5039` | P → D | `serve-static/index.js:20` · `send` | [1.2.1](https://registry.npmjs.org/send) · 2025-12-15 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `serve-static@2.2.1`<br>L5030 | 1 · `express:3355` | P → D | `express/lib/express.js:79` · `serve-static` | [2.2.1](https://registry.npmjs.org/serve-static) · 2025-12-15 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `setprototypeof@1.2.0`<br>L5049 | 1 · `http-errors:3732` | P → D | `http-errors/index.js:16` · `setPrototypeOf` | [1.2.0](https://registry.npmjs.org/setprototypeof) · 2019-07-18 | ISC | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `shebang-command@2.0.0`<br>L5105 | 1 · `cross-spawn:3047` | P → D | `cross-spawn/lib/util/readShebang.js:4` · `shebangCommand` | [2.0.0](https://registry.npmjs.org/shebang-command) · 2019-09-06 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `shebang-regex@3.0.0`<br>L5117 | 1 · `shebang-command:5111` | P → D | `shebang-command/index.js:2` · `shebangRegex` | [4.0.0](https://registry.npmjs.org/shebang-regex) · 2021-08-13 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `side-channel@1.1.1`<br>L5126 | 1 · `qs:4841` | P → D | `qs/lib/parse.js:3` · `getSideChannel` | [1.1.1](https://registry.npmjs.org/side-channel) · 2026-06-08 | MIT | — / 0 | ZOSTAW | 14 | wysokie | 0 h |
| `side-channel-list@1.0.1`<br>L5145 | 1 · `side-channel:5134` | P → D | `side-channel/index.js:5` · `getSideChannelList` | [1.0.1](https://registry.npmjs.org/side-channel-list) · 2026-04-08 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `side-channel-map@1.0.1`<br>L5161 | 2 · `side-channel:5135`<br>`side-channel-weakmap:5189` | P → D | `side-channel-weakmap/index.js:6` · `getSideChannelMap` | [1.0.1](https://registry.npmjs.org/side-channel-map) · 2024-12-11 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `side-channel-weakmap@1.0.2`<br>L5179 | 1 · `side-channel:5136` | P → D | `side-channel/index.js:7` · `getSideChannelWeakMap` | [1.0.2](https://registry.npmjs.org/side-channel-weakmap) · 2024-12-11 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `statuses@2.0.2`<br>L5236 | 4 · `express:3356`<br>`finalhandler:3444`<br>`http-errors:3733`<br>`send:5004` | P → D | `finalhandler/index.js:19` · `statuses` | [3.0.0](https://registry.npmjs.org/statuses) · 2026-11-30 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `toidentifier@1.0.1`<br>L5298 | 1 · `http-errors:3734` | P → D | `http-errors/index.js:19` · `toIdentifier` | [1.0.1](https://registry.npmjs.org/toidentifier) · 2021-11-14 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `type-is@2.1.0`<br>L5360 | 2 · `body-parser:2890`<br>`express:3357` | P → D | `body-parser/lib/utils.js:8` · `typeis` | [3.0.0](https://registry.npmjs.org/type-is) · 2026-09-21 | MIT | — / 0 | ZOSTAW | 2 | wysokie | 0 h |
| `unpipe@1.0.0`<br>L5433 | 1 · `raw-body:4868` | P → D | `raw-body/index.js:19` · `unpipe` | [1.0.0](https://registry.npmjs.org/unpipe) · 2015-06-14 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `vary@1.1.2`<br>L5442 | 2 · `cors:3030`<br>`express:3358` | P → D | `cors/lib/index.js:6` · `vary` | [2.0.0](https://registry.npmjs.org/vary) · 2026-11-24 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `which@2.0.2`<br>L5663 | 1 · `cross-spawn:3048` | P → D | `cross-spawn/lib/util/resolveCommand.js:4` · `which` | [7.0.0](https://registry.npmjs.org/which) · 2026-05-08 | ISC | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `wrappy@1.0.2`<br>L5691 | 1 · `once:4459` | P → D | `once/once.js:1` · `wrappy` | [1.0.2](https://registry.npmjs.org/wrappy) · 2016-05-17<br>↳ `0.0.0` · 2021-04-22 | ISC | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `zod-to-json-schema@3.25.1`<br>L5732 | 1 · `@modelcontextprotocol/sdk:1552` | P → D | `@modelcontextprotocol/sdk/dist/esm/server/zod-json-schema-compat.js:8` · `{ zodToJsonSchema }` | [3.25.2](https://registry.npmjs.org/zod-to-json-schema) · 2026-03-27 | ISC | — / 0 | ZOSTAW | 0 | wysokie | 0 h |

</details>

<details>
<summary>Pozostałe w opcjonalnych gałęziach produkcyjnych (101)</summary>

| Nazwa i lock | Kto wymaga | Rola | API lub mechanizm | Najnowsze i data | Licencja | Skrypt / GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@babel/runtime@7.29.2`<br>L115 | 1 · `json-schema-to-ts:3877` | O | Wymóg `json-schema-to-ts`. Nie ustalono konkretnego aktywnego helpera. | [8.1.8](https://registry.npmjs.org/@babel%2fruntime) · 2026-12-15<br>↳ `7.29.20` · 2026-12-15 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@emnapi/runtime@1.11.3`<br>L399 | 1 · `@img/sharp-wasm32:1350` | O | `@img/sharp-wasm32/lib/sharp-wasm32-0.35.5.node.js:1` · `.getDefaultContext` | [1.11.3](https://registry.npmjs.org/@emnapi%2fruntime) · 2026-07-25<br>↳ `2.0.0-rc.2` · 2026-12-27 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `@huggingface/jinja@0.5.6`<br>L863 | 1 · `@huggingface/transformers:880` | O | `@huggingface/transformers/src/tokenizers.js:49` · `{ Template }` | [0.5.13](https://registry.npmjs.org/@huggingface%2fjinja) · 2026-11-12 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/colour@1.1.0`<br>L886 | 1 · `sharp:5062` | O | `sharp/dist/colour.cjs:6` · `color` | [1.1.0](https://registry.npmjs.org/@img%2fcolour) · 2026-03-01 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-darwin-arm64@0.35.5`<br>L896 | 1 · `sharp:5073` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-darwin-arm64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-darwin-x64@0.35.5`<br>L918 | 1 · `sharp:5074` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-darwin-x64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-freebsd-wasm32@0.35.5`<br>L940 | 1 · `sharp:5075` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-freebsd-wasm32) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-darwin-arm64@1.3.4`<br>L959 | 2 · `@img/sharp-darwin-arm64:915` o<br>`sharp:5076` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-darwin-arm64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-darwin-x64@1.3.4`<br>L975 | 2 · `@img/sharp-darwin-x64:937` o<br>`sharp:5077` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-darwin-x64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-arm@1.3.4`<br>L991 | 2 · `@img/sharp-linux-arm:1165` o<br>`sharp:5078` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-arm) · 2026-11-28 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-arm64@1.3.4`<br>L1010 | 2 · `@img/sharp-linux-arm64:1190` o<br>`sharp:5079` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-arm64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-ppc64@1.3.4`<br>L1029 | 2 · `@img/sharp-linux-ppc64:1215` o<br>`sharp:5080` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-ppc64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-riscv64@1.3.4`<br>L1048 | 2 · `@img/sharp-linux-riscv64:1240` o<br>`sharp:5081` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-riscv64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-s390x@1.3.4`<br>L1067 | 2 · `@img/sharp-linux-s390x:1265` o<br>`sharp:5082` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-s390x) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-x64@1.3.4`<br>L1086 | 2 · `@img/sharp-linux-x64:1290` o<br>`sharp:5083` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-x64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linuxmusl-arm64@1.3.4`<br>L1105 | 2 · `@img/sharp-linuxmusl-arm64:1315` o<br>`sharp:5084` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linuxmusl-arm64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-libvips-linuxmusl-x64@1.3.4`<br>L1124 | 2 · `@img/sharp-linuxmusl-x64:1340` o<br>`sharp:5085` o | O | libvips dla wariantu sharp danego systemu i CPU. | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linuxmusl-x64) · 2026-11-28<br>↳ `1.4.0-rc.1` · 2026-12-05 | LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-arm@0.35.5`<br>L1143 | 1 · `sharp:5086` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-arm) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-arm64@0.35.5`<br>L1168 | 1 · `sharp:5087` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-arm64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-ppc64@0.35.5`<br>L1193 | 1 · `sharp:5088` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-ppc64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-riscv64@0.35.5`<br>L1218 | 1 · `sharp:5089` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-riscv64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-s390x@0.35.5`<br>L1243 | 1 · `sharp:5090` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-s390x) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linux-x64@0.35.5`<br>L1268 | 1 · `sharp:5091` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-x64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linuxmusl-arm64@0.35.5`<br>L1293 | 1 · `sharp:5092` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linuxmusl-arm64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-linuxmusl-x64@0.35.5`<br>L1318 | 1 · `sharp:5093` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linuxmusl-x64) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-wasm32@0.35.5`<br>L1343 | 2 · `@img/sharp-freebsd-wasm32:950`<br>`@img/sharp-webcontainers-wasm32:1369` | O | `@img/sharp-freebsd-wasm32/export/package.mjs:1` · `{ default } @img/sharp-wasm32/package.json` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-wasm32) · 2026-11-28 | Apache-2.0 AND LGPL-3.0-or-later AND MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `@img/sharp-webcontainers-wasm32@0.35.5`<br>L1359 | 1 · `sharp:5094` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-webcontainers-wasm32) · 2026-11-28 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-win32-arm64@0.35.5`<br>L1378 | 1 · `sharp:5095` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-arm64) · 2026-11-28 | Apache-2.0 AND LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-win32-ia32@0.35.5`<br>L1397 | 1 · `sharp:5096` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-ia32) · 2026-11-28 | Apache-2.0 AND LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@img/sharp-win32-x64@0.35.5`<br>L1416 | 1 · `sharp:5097` o | O | Wariant przetwarzania obrazów dla danego celu w sharp. | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-x64) · 2026-11-28 | Apache-2.0 AND LGPL-3.0-or-later | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@opentelemetry/api@1.10.0`<br>L1596 | 2 · `@anthropic-ai/sdk:63`<br>`vitest:5563` p? | O | `@anthropic-ai/sdk/client.js:15` · `api_1` | [1.10.0](https://registry.npmjs.org/@opentelemetry%2fapi) · 2026-10-20 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-android-arm64@2.6.0`<br>L1651 | 1 · `@parcel/watcher:1637` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-android-arm64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-darwin-arm64@2.6.0`<br>L1671 | 1 · `@parcel/watcher:1638` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-darwin-arm64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-darwin-x64@2.6.0`<br>L1691 | 1 · `@parcel/watcher:1639` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-darwin-x64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-freebsd-x64@2.6.0`<br>L1711 | 1 · `@parcel/watcher:1640` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-freebsd-x64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-arm-glibc@2.6.0`<br>L1731 | 1 · `@parcel/watcher:1641` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-arm-glibc) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-arm-musl@2.6.0`<br>L1754 | 1 · `@parcel/watcher:1642` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-arm-musl) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-arm64-glibc@2.6.0`<br>L1777 | 1 · `@parcel/watcher:1643` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-arm64-glibc) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-arm64-musl@2.6.0`<br>L1800 | 1 · `@parcel/watcher:1644` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-arm64-musl) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-x64-glibc@2.6.0`<br>L1823 | 1 · `@parcel/watcher:1645` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-x64-glibc) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-linux-x64-musl@2.6.0`<br>L1846 | 1 · `@parcel/watcher:1646` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-linux-x64-musl) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-win32-arm64@2.6.0`<br>L1869 | 1 · `@parcel/watcher:1647` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-win32-arm64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@parcel/watcher-win32-x64@2.6.0`<br>L1889 | 1 · `@parcel/watcher:1648` o | O | Binarium wg systemu i CPU. `@parcel/watcher/index.js:3–16`. | [2.6.0](https://registry.npmjs.org/@parcel%2fwatcher-win32-x64) · 2026-07-20 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/aspromise@1.1.2`<br>L1909 | 2 · `@protobufjs/fetch:1944`<br>`protobufjs:4801` | O | `@protobufjs/fetch/index.js:4` · `asPromise` | [1.1.2](https://registry.npmjs.org/@protobufjs%2faspromise) · 2017-04-24 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/base64@1.1.2`<br>L1916 | 1 · `protobufjs:4802` | O | `protobufjs/src/util/minimal.js:8` · `@protobufjs/base64` | [1.1.2](https://registry.npmjs.org/@protobufjs%2fbase64) · 2017-06-09 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/codegen@2.0.5`<br>L1923 | 1 · `protobufjs:4803` | O | `protobufjs/src/util.js:14` · `@protobufjs/codegen` | [2.0.5](https://registry.npmjs.org/@protobufjs%2fcodegen) · 2026-04-27 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/eventemitter@1.1.1`<br>L1930 | 1 · `protobufjs:4804` | O | `protobufjs/src/util/minimal.js:11` · `@protobufjs/eventemitter` | [1.1.1](https://registry.npmjs.org/@protobufjs%2feventemitter) · 2026-05-22 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/fetch@1.1.1`<br>L1937 | 1 · `protobufjs:4805` | O | `protobufjs/src/util.js:15` · `@protobufjs/fetch` | [1.1.1](https://registry.npmjs.org/@protobufjs%2ffetch) · 2026-05-17 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/float@1.0.2`<br>L1947 | 1 · `protobufjs:4806` | O | `protobufjs/src/util/minimal.js:14` · `@protobufjs/float` | [1.0.2](https://registry.npmjs.org/@protobufjs%2ffloat) · 2017-04-02 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/path@1.1.2`<br>L1954 | 1 · `protobufjs:4807` | O | `protobufjs/src/util.js:16` · `@protobufjs/path` | [1.1.2](https://registry.npmjs.org/@protobufjs%2fpath) · 2017-02-23 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/pool@1.1.0`<br>L1961 | 1 · `protobufjs:4808` | O | `protobufjs/src/util/minimal.js:20` · `@protobufjs/pool` | [1.1.0](https://registry.npmjs.org/@protobufjs%2fpool) · 2017-01-25 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@protobufjs/utf8@1.1.2`<br>L1968 | 1 · `protobufjs:4809` | O | `protobufjs/src/util/minimal.js:17` · `@protobufjs/utf8` | [1.1.2](https://registry.npmjs.org/@protobufjs%2futf8) · 2026-07-05 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@stablelib/base64@1.0.1`<br>L2295 | 1 · `standardwebhooks:5232` | O | `standardwebhooks/dist/index.js:4` · `base64` | [2.0.3](https://registry.npmjs.org/@stablelib%2fbase64) · 2026-12-06 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `adm-zip@0.6.1`<br>L2805 | 1 · `onnxruntime-node:4482` | O | `onnxruntime-node/script/install-utils.js:11,156`, `new AdmZip`. | [0.7.2](https://registry.npmjs.org/adm-zip) · 2026-12-28 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `boolean@3.2.0`<br>L2913 | 2 · `global-agent:3559`<br>`roarr:4899` | O | `deprecated` w rejestrze. Sprawdzić aktualizacje `global-agent` i `roarr`. | [3.2.0](https://registry.npmjs.org/boolean) · 2022-02-16 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `define-data-property@1.1.4`<br>L3071 | 1 · `define-properties:3096` | O | `define-properties/index.js:8` · `defineDataProperty` | [1.1.4](https://registry.npmjs.org/define-data-property) · 2024-02-13 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `define-properties@1.2.1`<br>L3089 | 1 · `globalthis:3577` | O | `globalthis/shim.js:3` · `define` | [1.2.1](https://registry.npmjs.org/define-properties) · 2023-09-13 | MIT | — / 0 | ZOSTAW | 3 | średnie | 0 h |
| `detect-node@2.1.0`<br>L3125 | 1 · `roarr:4900` | O | `roarr/dist/log.js.flow:6` · `environmentIsNode` | [2.1.0](https://registry.npmjs.org/detect-node) · 2021-05-16 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `es6-error@4.1.1`<br>L3198 | 1 · `global-agent:3560` | O | `global-agent/src/errors.js:5` · `ExtendableError` | [4.1.1](https://registry.npmjs.org/es6-error) · 2018-01-03 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `escape-string-regexp@4.0.0`<br>L3253 | 1 · `matcher:4239` | O | `matcher/index.js:2` · `escapeStringRegexp` | [5.0.0](https://registry.npmjs.org/escape-string-regexp) · 2021-04-17 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `fast-sha256@1.3.0`<br>L3393 | 1 · `standardwebhooks:5233` | O | `standardwebhooks/dist/index.js:5` · `sha256` | [1.3.0](https://registry.npmjs.org/fast-sha256) · 2020-01-16 | Unlicense | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `flatbuffers@25.9.23`<br>L3454 | 1 · `onnxruntime-web:4494` | O | `onnxruntime-web/lib/onnxjs/model.js:46` · `flatbuffers` | [25.9.23](https://registry.npmjs.org/flatbuffers) · 2025-09-24 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `global-agent@3.0.0`<br>L3552 | 1 · `onnxruntime-node:4483` | O | `onnxruntime-node/script/install.js:21` · `{ bootstrap: globalAgentBootstrap }` | [4.1.11](https://registry.npmjs.org/global-agent) · 2026-12-18 | BSD-3-Clause | — / 0 | ZOSTAW | 16 | średnie | 0 h |
| `globalthis@1.0.4`<br>L3570 | 1 · `roarr:4901` | O | `roarr/dist/log.js.flow:7` · `createGlobalThis` | [1.0.4](https://registry.npmjs.org/globalthis) · 2024-04-30 | MIT | — / 0 | ZOSTAW | 4 | średnie | 0 h |
| `guid-typescript@1.0.9`<br>L3671 | 1 · `onnxruntime-web:4495` | O | `onnxruntime-web/lib/onnxjs/tensor.ts:4` · `{ Guid }` | [1.0.9](https://registry.npmjs.org/guid-typescript) · 2018-10-28 | ISC | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `has-property-descriptors@1.0.2`<br>L3678 | 1 · `define-properties:3097` | O | `define-properties/index.js:14` · `supportsDescriptors` | [1.0.2](https://registry.npmjs.org/has-property-descriptors) · 2024-02-13 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `json-schema-to-ts@3.1.1`<br>L3870 | 1 · `@anthropic-ai/sdk:64` | O | `@anthropic-ai/sdk/src/helpers/json-schema.ts:1` · `{ FromSchema, JSONSchema }` | [3.1.1](https://registry.npmjs.org/json-schema-to-ts) · 2024-08-29 | MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `json-stringify-safe@5.0.1`<br>L3896 | 1 · `roarr:4902` | O | `roarr/dist/factories/createLogger.js.flow:5` · `stringify` | [5.0.1](https://registry.npmjs.org/json-stringify-safe) · 2015-05-19 | ISC | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `long@5.3.2`<br>L4203 | 2 · `onnxruntime-web:4496`<br>`protobufjs:4811` | O | `protobufjs/dist/protobuf.js:8709` · `Long` | [5.3.2](https://registry.npmjs.org/long) · 2025-04-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `matcher@3.0.0`<br>L4232 | 1 · `global-agent:3561` | O | `global-agent/src/utilities/isUrlMatchingNoProxy.js:6` · `matcher` | [7.0.0](https://registry.npmjs.org/matcher) · 2026-09-26 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `object-keys@1.1.1`<br>L4411 | 1 · `define-properties:3098` | O | `define-properties/index.js:3` · `keys` | [1.1.1](https://registry.npmjs.org/object-keys) · 2019-04-07 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `onnxruntime-common@1.22.0-dev.20250409-89f8206ba4`<br>L4502 | 1 · `onnxruntime-web:4497` | O | `onnxruntime-web/lib/index.ts:10` · `*` | [1.31.1](https://registry.npmjs.org/onnxruntime-common) · 2026-10-26<br>↳ `1.33.0-dev.20261112-74f861c52` · 2026-11-12 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `onnxruntime-common@1.23.2`<br>L4462 | 1 · `onnxruntime-node:4484` | O | `onnxruntime-node/lib/index.ts:4` · `*` | [1.31.1](https://registry.npmjs.org/onnxruntime-common) · 2026-10-26<br>↳ `1.33.0-dev.20261112-74f861c52` · 2026-11-12 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `onnxruntime-node@1.23.2`<br>L4469 | 2 · `@huggingface/transformers:881`<br>`voyageai:5628` p? | O | `@huggingface/transformers/src/backends/onnx.js:23,64`. `InferenceSession` i `Tensor` w teście. | [1.31.1](https://registry.npmjs.org/onnxruntime-node) · 2026-10-26<br>↳ `1.33.0-dev.20261112-74f861c52` · 2026-11-12 | MIT | postinstall / 0 | ZOSTAW | 19 | średnie | 0 h |
| `onnxruntime-web@1.22.0-dev.20250409-89f8206ba4`<br>L4487 | 1 · `@huggingface/transformers:882` | O | `@huggingface/transformers/src/backends/onnx.js:24` · `* as ONNX_WEB` | [1.31.1](https://registry.npmjs.org/onnxruntime-web) · 2026-10-26<br>↳ `1.33.0-dev.20261112-74f861c52` · 2026-11-12 | MIT | — / 0 | ZOSTAW | 15 | średnie | 0 h |
| `pg-cloudflare@1.4.0`<br>L4616 | 1 · `pg:4605` o | O | `pg/lib/stream.js:41` · `{ CloudflareSocket }` | [1.4.1](https://registry.npmjs.org/pg-cloudflare) · 2026-09-30 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `pg-connection-string@2.14.0`<br>L4623 | 1 · `pg:4595` | O | `pg/lib/connection-parameters.js:7` · `.parse` | [2.14.1](https://registry.npmjs.org/pg-connection-string) · 2026-09-30 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `pg-int8@1.0.1`<br>L4630 | 1 · `pg-types:4664` | O | `pg-types/lib/binaryParsers.js:1` · `parseInt64` | [1.0.1](https://registry.npmjs.org/pg-int8) · 2017-11-14 | ISC | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `pg-pool@3.14.0`<br>L4640 | 1 · `pg:4596` | O | `pg/lib/index.js:8` · `Pool` | [3.14.0](https://registry.npmjs.org/pg-pool) · 2026-05-18 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `pg-protocol@1.15.0`<br>L4650 | 2 · `@types/pg:2345`<br>`pg:4597` | O | `pg/lib/index.js:10` · `{ DatabaseError }` | [1.16.1](https://registry.npmjs.org/pg-protocol) · 2026-09-30 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `pg-types@2.2.0`<br>L4657 | 2 · `@types/pg:2346`<br>`pg:4598` | O | `pg/lib/result.js:3` · `types` | [4.1.1](https://registry.npmjs.org/pg-types) · 2026-12-25 | MIT | — / 0 | ZOSTAW | 6 | średnie | 0 h |
| `pgpass@1.0.5`<br>L4674 | 1 · `pg:4599` | O | `pg/lib/client.js:294` · `pgPass` | [1.0.6](https://registry.npmjs.org/pgpass) · 2026-06-20 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `platform@1.3.6`<br>L4713 | 1 · `onnxruntime-web:4498` | O | Deklarowane przez `onnxruntime-web`. Nie wyodrębniono wywołania z dystrybucji. | [1.3.6](https://registry.npmjs.org/platform) · 2020-07-04 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `postgres-array@2.0.0`<br>L4750 | 1 · `pg-types:4665` | O | `pg-types/lib/arrayParser.js:1` · `array` | [4.0.1](https://registry.npmjs.org/postgres-array) · 2026-12-24 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `postgres-bytea@1.0.1`<br>L4760 | 1 · `pg-types:4666` | O | `pg-types/lib/textParsers.js:5` · `parseByteA` | [3.0.1](https://registry.npmjs.org/postgres-bytea) · 2026-12-18 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `postgres-date@1.0.7`<br>L4770 | 1 · `pg-types:4667` | O | `pg-types/lib/textParsers.js:3` · `parseDate` | [2.1.2](https://registry.npmjs.org/postgres-date) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `postgres-interval@1.2.0`<br>L4780 | 1 · `pg-types:4668` | O | `pg-types/lib/textParsers.js:4` · `parseInterval` | [4.2.0](https://registry.npmjs.org/postgres-interval) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `protobufjs@7.6.5`<br>L4793 | 1 · `onnxruntime-web:4499` | O | `onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js:4`, `protobufjs/minimal`. | [8.8.1](https://registry.npmjs.org/protobufjs) · 2026-10-11 | BSD-3-Clause | postinstall / 2 | ZOSTAW | 9 | średnie | 0 h |
| `roarr@2.15.4`<br>L4892 | 1 · `global-agent:3562` | O | `global-agent/src/Logger.js:3` · `Roarr` | [7.21.7](https://registry.npmjs.org/roarr) · 2026-07-26 | BSD-3-Clause | — / 0 | ZOSTAW | 9 | średnie | 0 h |
| `semver@7.8.5`<br>L4968 | 2 · `global-agent:3563`<br>`sharp:5064` | O | `sharp/dist/libvips.mjs:8` i `global-agent/dist/factories/createGlobalProxyAgent.js:14`. | [7.8.6](https://registry.npmjs.org/semver) · 2026-11-02<br>↳ `5.7.3` · 2026-11-02 | ISC | — / 1 | ZOSTAW | 0 | średnie | aktualizacja w PR 5 |
| `semver-compare@1.0.0`<br>L4981 | 1 · `roarr:4903` | O | `roarr/dist/factories/createRoarrInititialGlobalState.js.flow:4` · `cmp` | [1.0.0](https://registry.npmjs.org/semver-compare) · 2014-11-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `serialize-error@7.0.1`<br>L5014 | 1 · `global-agent:3564` | O | `global-agent/dist/classes/Agent.js:8` · `_serializeError` | [13.1.0](https://registry.npmjs.org/serialize-error) · 2026-11-02 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `sharp@0.35.5`<br>L5055 | 1 · `@huggingface/transformers:883` | O | `@huggingface/transformers/src/utils/image.js:17,183`, `sharp(buffer)`. | [0.35.6](https://registry.npmjs.org/sharp) · 2026-11-28 | Apache-2.0 | [—](https://registry.npmjs.org/sharp/0.35.5) / 0 | ZOSTAW | 29 | średnie | 0 h |
| `split2@4.2.0`<br>L5208 | 1 · `pgpass:4681` | O | `pgpass/lib/helper.js:5` · `split2` | [4.2.0](https://registry.npmjs.org/split2) · 2023-03-26 | ISC | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `sprintf-js@1.1.3`<br>L5218 | 1 · `roarr:4904` | O | `roarr/dist/factories/createLogger.js:14` · `_sprintfJs` | [1.1.3](https://registry.npmjs.org/sprintf-js) · 2023-09-11 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `standardwebhooks@1.3.0`<br>L5225 | 1 · `@anthropic-ai/sdk:65` | O | `@anthropic-ai/sdk/resources/beta/webhooks.mjs:2` · `{ Webhook }` | [1.4.2](https://registry.npmjs.org/standardwebhooks) · 2026-12-04 | MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `ts-algebra@2.0.0`<br>L5314 | 1 · `json-schema-to-ts:3878` | O | `json-schema-to-ts/lib/types/index.d.ts:1` · `{ M }` | [2.0.0](https://registry.npmjs.org/ts-algebra) · 2024-05-04 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `tslib@2.8.1`<br>L5321 | 1 · `@emnapi/runtime:406` | O | `@emnapi/runtime/dist/emnapi.esm-bundler.js:1` · `{ __extends }` | [2.9.1](https://registry.npmjs.org/tslib) · 2026-10-30 | 0BSD | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `type-fest@0.13.1`<br>L5347 | 1 · `serialize-error:5021` | O | `serialize-error/index.d.ts:1` · `{Primitive, JsonObject}` | [6.0.3](https://registry.npmjs.org/type-fest) · 2026-11-19 | (MIT OR CC0-1.0) | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `undici-types@8.9.0`<br>L5426 | 1 · `@types/node:2334` | O | `@types/node/http.d.ts:2206` · `.WebSocket` | [8.14.1](https://registry.npmjs.org/undici-types) · 2026-12-04<br>↳ `7.30.5` · 2026-12-04 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `xtend@4.0.2`<br>L5697 | 1 · `postgres-interval:4787` | O | `postgres-interval/index.js:3` · `extend xtend/mutable` | [4.0.2](https://registry.npmjs.org/xtend) · 2019-07-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |

</details>

<details>
<summary>Wymagane w produkcji w bazie (34), w tym 3 przechodzące na opcjonalne</summary>

| Nazwa i lock | Kto wymaga | Rola | API lub mechanizm | Najnowsze i data | Licencja | Skrypt / GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@chevrotain/cst-dts-gen@11.2.0`<br>L360 | 1 · `chevrotain:2975` | P | `chevrotain/src/api.ts:67` · `{ generateCstDts }` | [13.7.0](https://registry.npmjs.org/@chevrotain%2fcst-dts-gen) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@chevrotain/gast@11.2.0`<br>L371 | 2 · `@chevrotain/cst-dts-gen:366`<br>`chevrotain:2976` | P | `chevrotain/src/parse/parser/parser.ts:36` · `{ Rule }` | [13.7.0](https://registry.npmjs.org/@chevrotain%2fgast) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@chevrotain/regexp-to-ast@11.2.0`<br>L381 | 1 · `chevrotain:2977` | P | `chevrotain/src/scan/lexer.ts:1` · `{ BaseRegExpVisitor }` | [13.7.0](https://registry.npmjs.org/@chevrotain%2fregexp-to-ast) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@chevrotain/types@11.2.0`<br>L387 | 3 · `@chevrotain/cst-dts-gen:367`<br>`@chevrotain/gast:377`<br>`chevrotain:2978` | P | `@chevrotain/gast/src/visitor.ts:13` · `{ IProduction }` | [13.7.0](https://registry.npmjs.org/@chevrotain%2ftypes) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@chevrotain/utils@11.2.0`<br>L393 | 1 · `chevrotain:2979` | P | `chevrotain/src/scan/lexer.ts:31` · `{ PRINT_ERROR }` | [13.7.0](https://registry.npmjs.org/@chevrotain%2futils) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@hono/node-server@2.1.11`<br>L851 | 2 · `@modelcontextprotocol/node:1520`<br>`@modelcontextprotocol/sdk:1536` | P | `@modelcontextprotocol/node/dist/index.mjs:2`, `getRequestListener`. | [2.2.0](https://registry.npmjs.org/@hono%2fnode-server) · 2026-12-24 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@manypkg/find-root@3.1.0`<br>L1463 | 1 · `@manypkg/get-packages:1481` | P | `@manypkg/get-packages/src/index.ts:7` · `@manypkg/find-root` | [3.1.0](https://registry.npmjs.org/@manypkg%2ffind-root) · 2025-07-25 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `@manypkg/tools@2.1.1`<br>L1488 | 2 · `@manypkg/find-root:1469`<br>`@manypkg/get-packages:1482` | P | `@manypkg/get-packages/src/index.ts:8` · `{ Packages, MonorepoRoot }` | [2.1.2](https://registry.npmjs.org/@manypkg%2ftools) · 2026-06-10 | MIT | — / 0 | ZOSTAW | 3 | wysokie | 0 h |
| `@yomguithereal/helpers@1.1.1`<br>L2786 | 1 · `graphology-shortest-path:3646` | P | `graphology-shortest-path/unweighted.js:10` · `extend @yomguithereal/helpers/extend` | [1.1.1](https://registry.npmjs.org/@yomguithereal%2fhelpers) · 2020-10-12 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `argparse@2.0.1`<br>L2848 | 1 · `js-yaml:3864` | P | `js-yaml/bin/js-yaml.js:6` · `argparse` | [3.0.5](https://registry.npmjs.org/argparse) · 2026-12-18 | Python-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `chevrotain@11.2.0`<br>L2969 | 1 · `@mrleebo/prisma-ast:1589` | P | `@mrleebo/prisma-ast/src/parser.ts:1` · `{ CstParser }` | [13.7.0](https://registry.npmjs.org/chevrotain) · 2026-12-25 | Apache-2.0 | — / 0 | ZOSTAW | 6 | wysokie | 0 h |
| `detect-libc@2.1.2`<br>L3116 | 3 · `@parcel/watcher:1624`<br>`lightningcss:3911`<br>`sharp:5063` | P | `@parcel/watcher/index.js:5` · `{MUSL, familySync}` | [2.1.2](https://registry.npmjs.org/detect-libc) · 2025-10-05 | Apache-2.0 | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `es-define-property@1.0.1`<br>L3161 | 4 · `define-data-property:3078`<br>`get-intrinsic:3510`<br>`has-property-descriptors:3685`<br>`qs:4840` | P → O | `define-data-property/index.js:3` · `$defineProperty` | [1.0.1](https://registry.npmjs.org/es-define-property) · 2024-12-06 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `es-errors@1.3.0`<br>L3170 | 9 · `call-bind-apply-helpers:2936`<br>`define-data-property:3079`<br>`dunder-proto:3139`<br>`es-object-atoms:3192`<br>`get-intrinsic:3511`<br>`side-channel:5132`<br>`side-channel-list:5151`<br>`side-channel-map:5168`<br>`side-channel-weakmap:5186` | P → O | `get-intrinsic/index.js:7` · `$Error` | [1.3.0](https://registry.npmjs.org/es-errors) · 2024-02-05 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `events@3.3.0`<br>L3285 | 1 · `graphology:3605` | P | `graphology/dist/graphology.cjs.js:3` · `events` | [3.3.0](https://registry.npmjs.org/events) · 2021-02-27 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `fdir@6.5.0`<br>L3416 | 1 · `tinyglobby:5278` | P | `tinyglobby/dist/index.cjs:27` · `fdir` | [6.5.0](https://registry.npmjs.org/fdir) · 2025-08-14 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `gopd@1.2.0`<br>L3587 | 4 · `define-data-property:3080`<br>`dunder-proto:3140`<br>`get-intrinsic:3515`<br>`globalthis:3578` | P → O | `dunder-proto/get.js:4` · `gOPD` | [1.2.0](https://registry.npmjs.org/gopd) · 2024-12-04 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `graphology-indices@0.17.0`<br>L3611 | 2 · `graphology-metrics:3630`<br>`graphology-shortest-path:3647` | P | `graphology-shortest-path/indexed-brandes.js:12` · `neighborhoodIndices graphology-indices/neighborhood` | [0.17.1](https://registry.npmjs.org/graphology-indices) · 2026-11-05 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `graphology-shortest-path@2.1.0`<br>L3640 | 1 · `graphology-metrics:3631` | P | `graphology-metrics/centrality/betweenness.js:8` · `lib graphology-shortest-path/indexed-brandes` | [2.1.0](https://registry.npmjs.org/graphology-shortest-path) · 2024-03-27 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `graphology-types@0.24.8`<br>L3655 | 5 · `graphology:3608` p<br>`graphology-indices:3621` p<br>`graphology-metrics:3637` p<br>`graphology-shortest-path:3652` p<br>`graphology-utils:3668` p | P | `graphology/dist/graphology.d.ts:1`, `AbstractGraph` i `Attributes`. | [0.24.8](https://registry.npmjs.org/graphology-types) · 2024-11-22 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `graphology-utils@2.5.2`<br>L3662 | 3 · `graphology-indices:3617`<br>`graphology-metrics:3632`<br>`graphology-shortest-path:3648` | P | `graphology-shortest-path/astar.js:7` · `isGraph graphology-utils/is-graph` | [2.5.2](https://registry.npmjs.org/graphology-utils) · 2022-04-07 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `hono@4.13.23`<br>L3715 | 3 · `@hono/node-server:860` p<br>`@modelcontextprotocol/node:1521`<br>`@modelcontextprotocol/sdk:1546` | P | `@hono/node-server/dist/index.cjs:6`, podmoduł `hono/ws`. | [5.0.6](https://registry.npmjs.org/hono) · 2026-12-26 | MIT | — / 1 | ZOSTAW | 0 | wysokie | 0 h |
| `is-extglob@2.1.1`<br>L3793 | 1 · `is-glob:3808` | P | `is-glob/index.js:8` · `isExtglob` | [2.1.1](https://registry.npmjs.org/is-extglob) · 2016-12-11 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `is-glob@4.0.3`<br>L3802 | 1 · `@parcel/watcher:1625` | P | `@parcel/watcher/wrapper.js:3` · `isGlob` | [4.0.3](https://registry.npmjs.org/is-glob) · 2021-09-29 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `jju@1.4.0`<br>L3826 | 1 · `@manypkg/tools:1494` | P | `@manypkg/tools/src/RushTool.ts:1` · `jju` | [1.4.0](https://registry.npmjs.org/jju) · 2018-07-30 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `js-yaml@4.3.2`<br>L3848 | 1 · `@manypkg/tools:1495` | P | `@manypkg/tools/src/PnpmTool.ts:2` · `yaml` | [5.6.2](https://registry.npmjs.org/js-yaml) · 2026-12-28 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `lilconfig@2.1.0`<br>L4188 | 1 · `@mrleebo/prisma-ast:1590` | P | `@mrleebo/prisma-ast/dist/prisma-ast.esm.js:2` · `{ lilconfigSync }` | [3.1.5](https://registry.npmjs.org/lilconfig) · 2026-11-09 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `lodash-es@4.18.1`<br>L4197 | 3 · `@chevrotain/cst-dts-gen:368`<br>`@chevrotain/gast:378`<br>`chevrotain:2980` | P | `@chevrotain/gast/src/helpers.ts:1` · `{ every, includes, some }` | [4.18.1](https://registry.npmjs.org/lodash-es) · 2026-04-01 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `mnemonist@0.39.8`<br>L4300 | 4 · `graphology-indices:3618`<br>`graphology-metrics:3633`<br>`graphology-shortest-path:3649`<br>`pandemonium:4557` | P | `graphology-shortest-path/astar.js:10` · `Heap mnemonist/heap` | [0.40.8](https://registry.npmjs.org/mnemonist) · 2026-11-08 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |
| `node-addon-api@7.1.1`<br>L4363 | 1 · `@parcel/watcher:1626` | P | Nagłówki dla `@parcel/watcher/binding.gyp:7`, `include_dir`. | [8.9.2](https://registry.npmjs.org/node-addon-api) · 2026-08-12 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `obliterator@2.0.5`<br>L4421 | 1 · `mnemonist:4306` | P | `mnemonist/heap.js:7` · `forEach obliterator/foreach` | [2.0.5](https://registry.npmjs.org/obliterator) · 2025-01-06 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `pandemonium@2.4.1`<br>L4551 | 1 · `graphology-metrics:3634` | P | `graphology-metrics/node/clustering-ambiguity.js:12` · `randomOrderedPair pandemonium/random-ordered-pair` | [2.4.1](https://registry.npmjs.org/pandemonium) · 2022-09-20 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `resolve-pkg-maps@1.0.0`<br>L4883 | 1 · `get-tsconfig:3546` | P | `get-tsconfig/dist/index.cjs:1` · `resolve-pkg-maps` | [1.0.0](https://registry.npmjs.org/resolve-pkg-maps) · 2022-12-14 | MIT | — / 0 | ZOSTAW | 0 | wysokie | 0 h |
| `tinyglobby@0.2.17`<br>L5272 | 3 · `@manypkg/tools:1496`<br>`vite:5463`<br>`vitest:5549` | P | `@manypkg/tools/dist/manypkg-tools.js:8` · `{ glob, globSync }` | [0.2.17](https://registry.npmjs.org/tinyglobby) · 2026-05-30 | MIT | — / 0 | ZOSTAW | 1 | wysokie | 0 h |

</details>

<details>
<summary>Wyłącznie deweloperskie i testowe (125)</summary>

| Nazwa i lock | Kto wymaga | Rola | API lub mechanizm | Najnowsze i data | Licencja | Skrypt / GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@babel/helper-string-parser@7.29.15`<br>L79 | 1 · `@babel/types:132` | D | `@babel/types/lib/definitions/core.js:10` · `_helperStringParser` | [8.1.8](https://registry.npmjs.org/@babel%2fhelper-string-parser) · 2026-12-15<br>↳ `7.29.20` · 2026-12-15 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@babel/helper-validator-identifier@7.29.7`<br>L89 | 1 · `@babel/types:133` | D | `@babel/types/lib/definitions/core.js:9` · `_helperValidatorIdentifier` | [8.1.8](https://registry.npmjs.org/@babel%2fhelper-validator-identifier) · 2026-12-15<br>↳ `7.29.20` · 2026-12-15 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@babel/parser@7.29.15`<br>L99 | 1 · `magicast:4227` | D | `magicast/dist/builders-CDdrUKLb.js:1` · `* as babelParser` | [8.1.9](https://registry.npmjs.org/@babel%2fparser) · 2026-12-18 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@babel/types@7.29.15`<br>L125 | 2 · `@babel/parser:106`<br>`magicast:4228` | D | `magicast/dist/helpers.d.ts:2` · `{ VariableDeclarator }` | [8.1.8](https://registry.npmjs.org/@babel%2ftypes) · 2026-12-15<br>↳ `7.29.20` · 2026-12-15 | MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `@bcoe/v8-coverage@1.0.2`<br>L139 | 1 · `@vitest/coverage-v8:2703` | D | `@vitest/coverage-v8/dist/provider.js:3` · `{ mergeScriptCovs }` | [1.0.2](https://registry.npmjs.org/@bcoe%2fv8-coverage) · 2025-01-15 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-android-arm64@2.6.9`<br>L178 | 1 · `@biomejs/biome:166` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-android-arm64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-android-x64@2.6.9`<br>L195 | 1 · `@biomejs/biome:167` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-android-x64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-darwin-arm64@2.6.9`<br>L212 | 1 · `@biomejs/biome:168` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-darwin-arm64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-darwin-x64@2.6.9`<br>L229 | 1 · `@biomejs/biome:169` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-darwin-x64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-linux-arm64@2.6.9`<br>L246 | 1 · `@biomejs/biome:170` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-linux-arm64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-linux-arm64-musl@2.6.9`<br>L266 | 1 · `@biomejs/biome:171` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-linux-arm64-musl) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-linux-x64@2.6.9`<br>L286 | 1 · `@biomejs/biome:172` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-linux-x64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-linux-x64-musl@2.6.9`<br>L306 | 1 · `@biomejs/biome:173` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-linux-x64-musl) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-win32-arm64@2.6.9`<br>L326 | 1 · `@biomejs/biome:174` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-win32-arm64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@biomejs/cli-win32-x64@2.6.9`<br>L343 | 1 · `@biomejs/biome:175` o | D | Wariant CLI Biome dla systemu i architektury, `optionalDependencies`. | [2.6.12](https://registry.npmjs.org/@biomejs%2fcli-win32-x64) · 2026-12-22 | MIT OR Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/aix-ppc64@0.28.1`<br>L409 | 1 · `esbuild:3219` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2faix-ppc64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/android-arm@0.28.1`<br>L426 | 1 · `esbuild:3220` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fandroid-arm) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/android-arm64@0.28.1`<br>L443 | 1 · `esbuild:3221` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fandroid-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/android-x64@0.28.1`<br>L460 | 1 · `esbuild:3222` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fandroid-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/darwin-arm64@0.28.1`<br>L477 | 1 · `esbuild:3223` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fdarwin-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/darwin-x64@0.28.1`<br>L494 | 1 · `esbuild:3224` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fdarwin-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/freebsd-arm64@0.28.1`<br>L511 | 1 · `esbuild:3225` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2ffreebsd-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/freebsd-x64@0.28.1`<br>L528 | 1 · `esbuild:3226` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2ffreebsd-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-arm@0.28.1`<br>L545 | 1 · `esbuild:3227` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-arm) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-arm64@0.28.1`<br>L562 | 1 · `esbuild:3228` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-ia32@0.28.1`<br>L579 | 1 · `esbuild:3229` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-ia32) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-loong64@0.28.1`<br>L596 | 1 · `esbuild:3230` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-loong64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-mips64el@0.28.1`<br>L613 | 1 · `esbuild:3231` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-mips64el) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-ppc64@0.28.1`<br>L630 | 1 · `esbuild:3232` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-ppc64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-riscv64@0.28.1`<br>L647 | 1 · `esbuild:3233` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-riscv64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-s390x@0.28.1`<br>L664 | 1 · `esbuild:3234` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-s390x) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/linux-x64@0.28.1`<br>L681 | 1 · `esbuild:3235` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2flinux-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/netbsd-arm64@0.28.1`<br>L698 | 1 · `esbuild:3236` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fnetbsd-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/netbsd-x64@0.28.1`<br>L715 | 1 · `esbuild:3237` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fnetbsd-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/openbsd-arm64@0.28.1`<br>L732 | 1 · `esbuild:3238` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fopenbsd-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/openbsd-x64@0.28.1`<br>L749 | 1 · `esbuild:3239` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fopenbsd-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/openharmony-arm64@0.28.1`<br>L766 | 1 · `esbuild:3240` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fopenharmony-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/sunos-x64@0.28.1`<br>L783 | 1 · `esbuild:3241` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fsunos-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/win32-arm64@0.28.1`<br>L800 | 1 · `esbuild:3242` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fwin32-arm64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/win32-ia32@0.28.1`<br>L817 | 1 · `esbuild:3243` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fwin32-ia32) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@esbuild/win32-x64@0.28.1`<br>L834 | 1 · `esbuild:3244` o | D | Program esbuild wg platformy. `esbuild/install.js:39,50` i mapa obok. | [0.28.2](https://registry.npmjs.org/@esbuild%2fwin32-x64) · 2026-08-08 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@jridgewell/resolve-uri@3.1.3`<br>L1435 | 1 · `@jridgewell/trace-mapping:1459` | D | `@jridgewell/trace-mapping/src/resolve.ts:1` · `resolveUri` | [3.1.3](https://registry.npmjs.org/@jridgewell%2fresolve-uri) · 2026-11-13 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@jridgewell/sourcemap-codec@1.6.0`<br>L1445 | 2 · `@jridgewell/trace-mapping:1460`<br>`magic-string:4217` | D | `@jridgewell/trace-mapping/src/trace-mapping.ts:1` · `{ encode, decode }` | [1.6.0](https://registry.npmjs.org/@jridgewell%2fsourcemap-codec) · 2026-08-28 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@jridgewell/trace-mapping@0.3.31`<br>L1452 | 2 · `@vitest/mocker:2755`<br>`ast-v8-to-istanbul:2871` | D | `@vitest/mocker/dist/chunk-hoistMocks.js:1` · `{ TraceMap, originalPositionFor }` | [0.3.31](https://registry.npmjs.org/@jridgewell%2ftrace-mapping) · 2025-09-10 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `@oxc-project/types@0.160.0`<br>L1606 | 2 · `@rolldown/binding-wasm32-wasi:2239`<br>`rolldown:4918` | D | `rolldown/dist/utils-index.d.mts:3` · `* as ESTree` | [0.165.1](https://registry.npmjs.org/@oxc-project%2ftypes) · 2026-12-28 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-android-arm-eabi@1.3.4`<br>L1975 | 1 · `rolldown:4928` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-android-arm-eabi) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-android-arm64@1.3.4`<br>L1993 | 1 · `rolldown:4929` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-android-arm64) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-darwin-arm64@1.3.4`<br>L2011 | 1 · `rolldown:4930` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-darwin-arm64) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-darwin-x64@1.3.4`<br>L2029 | 1 · `rolldown:4931` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-darwin-x64) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-freebsd-x64@1.3.4`<br>L2047 | 1 · `rolldown:4932` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-freebsd-x64) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-arm-gnueabihf@1.3.4`<br>L2065 | 1 · `rolldown:4933` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-arm-gnueabihf) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-arm64-gnu@1.3.4`<br>L2083 | 1 · `rolldown:4934` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-arm64-gnu) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-arm64-musl@1.3.4`<br>L2104 | 1 · `rolldown:4935` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-arm64-musl) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-ppc64-gnu@1.3.4`<br>L2125 | 1 · `rolldown:4936` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-ppc64-gnu) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-s390x-gnu@1.3.4`<br>L2146 | 1 · `rolldown:4937` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-s390x-gnu) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-x64-gnu@1.3.4`<br>L2167 | 1 · `rolldown:4938` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-x64-gnu) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-linux-x64-musl@1.3.4`<br>L2188 | 1 · `rolldown:4939` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-linux-x64-musl) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-openharmony-arm64@1.3.4`<br>L2209 | 1 · `rolldown:4940` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-openharmony-arm64) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-wasm32-wasi@1.3.4`<br>L2227 | 1 · `rolldown:4941` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-wasm32-wasi) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-win32-arm64-msvc@1.3.4`<br>L2245 | 1 · `rolldown:4942` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-win32-arm64-msvc) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/binding-win32-x64-msvc@1.3.4`<br>L2263 | 1 · `rolldown:4943` o | D | Wiązanie bundlera dla danego celu, `optionalDependencies`. | [1.6.0](https://registry.npmjs.org/@rolldown%2fbinding-win32-x64-msvc) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@rolldown/pluginutils@1.1.1`<br>L2281 | 1 · `rolldown:4919` | D | `rolldown/dist/filter-index.mjs:312` · `{ wordRegex }` | [1.1.2](https://registry.npmjs.org/@rolldown%2fpluginutils) · 2026-12-09 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@types/chai@5.2.3`<br>L2302 | 1 · `vitest:5538` | D | `vitest/dist/index.d.ts:1`, dyrektywa `reference types="chai"`. | [5.2.3](https://registry.npmjs.org/@types%2fchai) · 2025-10-20 | MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `@types/deep-eql@4.0.2`<br>L2313 | 1 · `@types/chai:2309` | D | Typy dla `@types/chai`. Deklaracja zależności, bez dowodu wywołań JS. | [4.0.2](https://registry.npmjs.org/@types%2fdeep-eql) · 2023-11-07 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@types/estree@1.0.11`<br>L2320 | 1 · `estree-walker:3273` | D | Typy w AST dla `estree-walker`. Brak bezpośredniego wywołania JS. | [1.0.11](https://registry.npmjs.org/@types%2festree) · 2026-11-25 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-aix-ppc64@7.0.2`<br>L2356 | 1 · `typescript:5404` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-aix-ppc64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-darwin-arm64@7.0.2`<br>L2373 | 1 · `typescript:5405` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-darwin-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-darwin-x64@7.0.2`<br>L2390 | 1 · `typescript:5406` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-darwin-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-freebsd-arm64@7.0.2`<br>L2407 | 1 · `typescript:5407` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-freebsd-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-freebsd-x64@7.0.2`<br>L2424 | 1 · `typescript:5408` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-freebsd-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-arm@7.0.2`<br>L2441 | 1 · `typescript:5409` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-arm) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-arm64@7.0.2`<br>L2458 | 1 · `typescript:5410` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-loong64@7.0.2`<br>L2475 | 1 · `typescript:5411` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-loong64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-mips64el@7.0.2`<br>L2492 | 1 · `typescript:5412` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-mips64el) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-ppc64@7.0.2`<br>L2509 | 1 · `typescript:5413` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-ppc64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-riscv64@7.0.2`<br>L2526 | 1 · `typescript:5414` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-riscv64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-s390x@7.0.2`<br>L2543 | 1 · `typescript:5415` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-s390x) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-linux-x64@7.0.2`<br>L2560 | 1 · `typescript:5416` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-linux-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-netbsd-arm64@7.0.2`<br>L2577 | 1 · `typescript:5417` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-netbsd-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-netbsd-x64@7.0.2`<br>L2594 | 1 · `typescript:5418` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-netbsd-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-openbsd-arm64@7.0.2`<br>L2611 | 1 · `typescript:5419` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-openbsd-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-openbsd-x64@7.0.2`<br>L2628 | 1 · `typescript:5420` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-openbsd-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-sunos-x64@7.0.2`<br>L2645 | 1 · `typescript:5421` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-sunos-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-win32-arm64@7.0.2`<br>L2662 | 1 · `typescript:5422` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-win32-arm64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@typescript/typescript-win32-x64@7.0.2`<br>L2679 | 1 · `typescript:5423` o | D | Program tsc wg systemu i CPU. `typescript/lib/getExePath.js:22,37`. | [7.1.2](https://registry.npmjs.org/@typescript%2ftypescript-win32-x64) · 2026-12-17 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@vitest/istanbul-lib-coverage@2.1.1`<br>L2725 | 2 · `@vitest/coverage-v8:2704`<br>`@vitest/istanbul-lib-report:2742` | D | `@vitest/coverage-v8/dist/provider.js:4` · `* as libCoverage` | [2.2.0](https://registry.npmjs.org/@vitest%2fistanbul-lib-coverage) · 2026-12-16 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@vitest/istanbul-lib-report@2.1.1`<br>L2735 | 1 · `@vitest/coverage-v8:2705` | D | `@vitest/coverage-v8/dist/provider.js:5` · `* as libReport` | [2.2.0](https://registry.npmjs.org/@vitest%2fistanbul-lib-report) · 2026-12-16 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `@vitest/mocker@5.1.2`<br>L2748 | 1 · `vitest:5539` | D | `vitest/dist/chunks/index.C7Nn66Gy.js:13` · `{ findMockRedirect } @vitest/mocker/redirect` | [5.1.2](https://registry.npmjs.org/@vitest%2fmocker) · 2026-11-25<br>↳ `5.2.0-beta.3` · 2026-12-16 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `@vitest/spy@5.1.2`<br>L2776 | 1 · `@vitest/mocker:2756` | D | `@vitest/mocker/dist/register.js:1` · `{ createMockInstance }` | [5.1.2](https://registry.npmjs.org/@vitest%2fspy) · 2026-11-25<br>↳ `5.2.0-beta.3` · 2026-12-16 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `assertion-error@2.0.1`<br>L2854 | 1 · `@types/chai:2310` | D | `@types/chai/index.d.ts:2` · `assertion-error` | [2.0.1](https://registry.npmjs.org/assertion-error) · 2023-10-18 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `ast-v8-to-istanbul@1.0.8`<br>L2864 | 1 · `@vitest/coverage-v8:2706` | D | `@vitest/coverage-v8/dist/provider.js:6` · `astV8ToIstanbul` | [1.1.1](https://registry.npmjs.org/ast-v8-to-istanbul) · 2026-12-11 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `chai@6.3.0`<br>L2959 | 1 · `vitest:5540` | D | `vitest/dist/index.js:5` · `* as chai` | [6.3.0](https://registry.npmjs.org/chai) · 2026-09-30 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `es-module-lexer@2.3.2`<br>L3179 | 1 · `vitest:5541` | D | `vitest/dist/chunks/vm.DNr3Eju_.js:11` · `{ initSync, parse }` | [3.0.6](https://registry.npmjs.org/es-module-lexer) · 2026-12-14 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `esbuild@0.28.1`<br>L3205 | 2 · `tsx:5335`<br>`vite:5481` p? | D | `tsx/dist/cli.mjs:55` · `esbuild` | [0.28.2](https://registry.npmjs.org/esbuild) · 2026-08-08 | MIT | postinstall / 0 | ZOSTAW | 26 | średnie | 0 h |
| `estree-walker@3.0.3`<br>L3266 | 2 · `@vitest/mocker:2757`<br>`ast-v8-to-istanbul:2872` | D | `ast-v8-to-istanbul/dist/index.mjs:1` · `{ walk as e }` | [3.0.3](https://registry.npmjs.org/estree-walker) · 2023-01-20 | MIT | — / 0 | ZOSTAW | 1 | średnie | 0 h |
| `expect-type@1.4.0`<br>L3315 | 1 · `vitest:5542` | D | `vitest/dist/index.js:4` · `{ expectTypeOf }` | [1.4.0](https://registry.npmjs.org/expect-type) · 2026-06-25 | Apache-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `fsevents@2.3.3`<br>L3479 | 2 · `tsx:5344` o<br>`vite:5475` o | D | `vite/dist/node/chunks/node.js:11572` · `fsevents` | [2.3.3](https://registry.npmjs.org/fsevents) · 2023-08-21 | MIT | install / 0 | ZOSTAW | 0 | średnie | 0 h |
| `js-tokens@10.0.2`<br>L3841 | 1 · `ast-v8-to-istanbul:2873` | D | `ast-v8-to-istanbul/dist/index.mjs:7` · `d` | [10.0.3](https://registry.npmjs.org/js-tokens) · 2026-12-14 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss@1.33.0`<br>L3903 | 1 · `vite:5459` | D | `vite/dist/node/chunks/node.js:32677` · `lightningcss` | [1.33.0](https://registry.npmjs.org/lightningcss) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 11 | średnie | 0 h |
| `lightningcss-android-arm64@1.33.0`<br>L3934 | 1 · `lightningcss:3921` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-android-arm64) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-darwin-arm64@1.33.0`<br>L3956 | 1 · `lightningcss:3922` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-darwin-arm64) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-darwin-x64@1.33.0`<br>L3978 | 1 · `lightningcss:3923` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-darwin-x64) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-freebsd-x64@1.33.0`<br>L4000 | 1 · `lightningcss:3924` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-freebsd-x64) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-linux-arm-gnueabihf@1.33.0`<br>L4022 | 1 · `lightningcss:3925` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-linux-arm-gnueabihf) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-linux-arm64-gnu@1.33.0`<br>L4044 | 1 · `lightningcss:3926` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-linux-arm64-gnu) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-linux-arm64-musl@1.33.0`<br>L4069 | 1 · `lightningcss:3927` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-linux-arm64-musl) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-linux-x64-gnu@1.33.0`<br>L4094 | 1 · `lightningcss:3928` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-linux-x64-gnu) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-linux-x64-musl@1.33.0`<br>L4119 | 1 · `lightningcss:3929` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-linux-x64-musl) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-win32-arm64-msvc@1.33.0`<br>L4144 | 1 · `lightningcss:3930` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-win32-arm64-msvc) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `lightningcss-win32-x64-msvc@1.33.0`<br>L4166 | 1 · `lightningcss:3931` o | D | Wariant natywny Lightning CSS wskazany przez `optionalDependencies`. | [1.33.0](https://registry.npmjs.org/lightningcss-win32-x64-msvc) · 2026-07-20 | MPL-2.0 | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `magic-string@1.4.5`<br>L4210 | 2 · `@vitest/mocker:2758`<br>`vitest:5543` | D | `@vitest/mocker/dist/node.js:3` · `MagicString` | [1.5.4](https://registry.npmjs.org/magic-string) · 2026-12-29 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `magicast@0.5.5`<br>L4220 | 1 · `@vitest/coverage-v8:2707` | D | `@vitest/coverage-v8/dist/provider.js:7` · `{ parseModule }` | [0.6.1](https://registry.npmjs.org/magicast) · 2026-12-29 | MIT | — / 0 | ZOSTAW | 4 | średnie | 0 h |
| `nanoid@3.3.20`<br>L4315 | 1 · `postcss:4742` | D | `postcss/lib/input.js:3` · `{ nanoid } nanoid/non-secure` | [6.0.2](https://registry.npmjs.org/nanoid) · 2026-10-05 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `napi-windows-process-start-time@0.1.0`<br>L4335 | 1 · `vite:5476` o | D | `vite/dist/node/cli.js:645` · `napi-windows-process-start-time` | [0.1.0](https://registry.npmjs.org/napi-windows-process-start-time) · 2026-11-13 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `obug@3.0.0`<br>L4427 | 2 · `@vitest/coverage-v8:2708`<br>`vitest:5544` | D | `@vitest/coverage-v8/dist/provider.js:8` · `{ createDebug }` | [3.0.0](https://registry.npmjs.org/obug) · 2026-09-09 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `picocolors@1.1.1`<br>L4684 | 1 · `postcss:4743` | D | `postcss/lib/css-syntax-error.js:3` · `pico` | [1.1.1](https://registry.npmjs.org/picocolors) · 2024-10-16 | ISC | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `postcss@8.5.34`<br>L4720 | 1 · `vite:5461` | D | `vite/dist/node/chunks/node.js:31967` · `postcss` | [8.5.35](https://registry.npmjs.org/postcss) · 2026-12-11 | MIT | — / 0 | ZOSTAW | 2 | średnie | 0 h |
| `rolldown@1.3.4`<br>L4910 | 1 · `vite:5462` | D | `vite/dist/node/chunks/node.js:15` · `{ VERSION as rolldownVersion, rolldown }` | [1.6.0](https://registry.npmjs.org/rolldown) · 2026-12-23 | MIT | — / 0 | ZOSTAW | 18 | średnie | 0 h |
| `source-map-js@1.2.4`<br>L5198 | 2 · `magicast:4229`<br>`postcss:4744` | D | `postcss/lib/input.js:5` · `source-map-js` | [1.3.0](https://registry.npmjs.org/source-map-js) · 2026-11-29 | BSD-3-Clause | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `std-env@4.3.0`<br>L5245 | 2 · `@vitest/coverage-v8:2709`<br>`vitest:5546` | D | `vitest/dist/config.cjs:4` · `stdEnv` | [4.3.0](https://registry.npmjs.org/std-env) · 2026-09-29 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `tinybench@6.2.5`<br>L5252 | 1 · `vitest:5547` | D | `vitest/dist/chunks/index.D5jWOaqm.js:15` · `{ Bench }` | [6.2.6](https://registry.npmjs.org/tinybench) · 2026-12-22 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `tinyexec@1.3.1`<br>L5262 | 1 · `vitest:5548` | D | `vitest/dist/chunks/dist.BoyTG_B7.js:5` · `{ x }` | [1.6.0](https://registry.npmjs.org/tinyexec) · 2026-12-19 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `tinyrainbow@3.2.0`<br>L5288 | 1 · `@vitest/coverage-v8:2710` | D | `@vitest/coverage-v8/dist/provider.js:10` · `c` | [3.2.1](https://registry.npmjs.org/tinyrainbow) · 2026-12-05 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |
| `vite@8.4.0`<br>L5451 | 2 · `@vitest/mocker:2765` p?<br>`vitest:5573` p | D | `vitest/dist/config.cjs:5` · `vite` | [8.4.6](https://registry.npmjs.org/vite) · 2026-12-24<br>↳ `8.5.0-beta.0` · 2026-12-24 | MIT | — / 0 | ZOSTAW | 35 | średnie | 0 h |
| `why-is-node-running@3.2.1`<br>L5678 | 1 · `vitest:5550` | D | `vitest/dist/chunks/cli-api.9v9AxcPO.js:8136` · `.then` | [3.2.3](https://registry.npmjs.org/why-is-node-running) · 2026-10-09 | MIT | — / 0 | ZOSTAW | 0 | średnie | 0 h |

</details>

<details>
<summary>Dodatkowa kontrola dystrybucji. Inne wersje lub ścieżki w symulacji odbiorcy</summary>

To porównanie z `buildIdealTree` z sekcji 3, niezależne od głównego bilansu. Z 260 wpisów po pominięciu `codesift-mcp` i pięciu własnych binariów otrzymałem 254 zewnętrzne pozycje (248 nazw). W 86 z nich ścieżka lub wersja różni się od źródłowego lockfile. Te same cięcia grafu jak w PR 2–4 zostawiłyby 156 zewnętrznych pozycji (154 nazwy), w tym nadal `tar`, `sharp` i `lodash-es`. To projekcja na już rozwiązanych wersjach, a nie pomiar po przyszłej publikacji. Zmiany bezpieczeństwa mogą zmienić ten wynik. Kolejne wyniki `walk` z sekcji 11 dla węzła `codesift-mcp` z `buildIdealTree`, bez `@codesift/core-*`, to 254 → 162 (SDK i 91 pośrednich) → 157 (`voyageai` i cztery pośrednie) → 156 (`ignore`).

Użycia to przychodzące wymagania w modelu instalacji odbiorcy. Δ symuluje usunięcie węzła ze wszystkimi jego wejściami. Dla `core` samo skreślenie deklaracji nadal nie odcina wersji pośredniej. Dla każdego wiersza wyświetlam stan z odpowiedzi rejestru dla konkretnej wersji, nazwę hooka, jeżeli istnieje, oraz liczbę ostrzeżeń. `—` w kolumnie lock oznacza inną lokalizację lub brak paczki. Tu nie ma osobnych deklaracji do skreślenia w repozytorium. Decyzja dotyczy tego samego pakietu albo, dla dodatkowych wpisów, pozostawienia kontroli po stronie rodzica. Litera `o` w roli oznacza gałąź opcjonalną. Pomiary są dla backendu lub instalacji, bez bundla frontendu. Decyzje w kolumnie wskazują stan docelowy. Odbiorcy 0.26.16 dostają SDK v1 w produkcji. ZOSTAW dotyczy samej biblioteki, a numer PR w kolumnie pracy może oznaczać zmianę wersji lub zakresu użycia.

Domyślna ścieżka to `node_modules/<nazwa>` dla 82 z 86 pozycji. Cztery wyjątki z `p.location` w poleceniu z sekcji 11 to `node_modules/@modelcontextprotocol/server/node_modules/@opentelemetry/api` oraz `node_modules/<rodzic>/node_modules/content-type`, gdzie rodzicem jest odpowiednio `express`, `negotiator` lub `type-is`.

| Wersja i data | Lock w tej ścieżce | Kto wymaga | latest | Licencja · hook · GHSA | Decyzja | Δ | Ryzyko | Praca |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `@anthropic-ai/sdk@1.25.0` · 2026-12-22 o | `1.14.0` | 1 · `codesift-mcp@0.26.16` | [1.25.0](https://registry.npmjs.org/@anthropic-ai%2fsdk) · 2026-12-22 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 7 | średnie | 0 h |
| `@babel/runtime@7.29.20` · 2026-12-15 o | `7.29.2` | 1 · `json-schema-to-ts@3.1.1` | [8.1.8](https://registry.npmjs.org/@babel%2fruntime) · 2026-12-15 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@hono/node-server@2.2.0` · 2026-12-24 | `2.1.11` | 2 · `@modelcontextprotocol/node@2.1.3`<br>`@modelcontextprotocol/sdk@1.32.3` | [2.2.0](https://registry.npmjs.org/@hono%2fnode-server) · 2026-12-24 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `@huggingface/jinja@0.5.13` · 2026-11-12 o | `0.5.6` | 1 · `@huggingface/transformers@3.8.1` | [0.5.13](https://registry.npmjs.org/@huggingface%2fjinja) · 2026-11-12 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-darwin-arm64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-darwin-arm64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-darwin-x64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-darwin-x64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-darwin-arm64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-darwin-arm64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-darwin-arm64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-darwin-x64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-darwin-x64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-darwin-x64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-arm@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-arm@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-arm) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-arm64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-arm64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-arm64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-ppc64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-ppc64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-ppc64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-riscv64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-riscv64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-riscv64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-s390x@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-s390x@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-s390x) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linux-x64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linux-x64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linux-x64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linuxmusl-arm64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linuxmusl-arm64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linuxmusl-arm64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-libvips-linuxmusl-x64@1.2.4` · 2025-11-01 o | `1.3.4` | 2 · `sharp@0.34.5`<br>`@img/sharp-linuxmusl-x64@0.34.5` | [1.3.5](https://registry.npmjs.org/@img%2fsharp-libvips-linuxmusl-x64) · 2026-11-28 | `LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-arm@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-arm) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-arm64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-arm64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-ppc64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-ppc64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-riscv64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-riscv64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-s390x@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-s390x) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linux-x64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linux-x64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linuxmusl-arm64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linuxmusl-arm64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-linuxmusl-x64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-linuxmusl-x64) · 2026-11-28 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-wasm32@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-wasm32) · 2026-11-28 | `Apache-2.0 AND LGPL-3.0-or-later AND MIT` · — · 0 | ZOSTAW · wymóg rodzica | 2 | średnie | 0 h |
| `@img/sharp-win32-arm64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-arm64) · 2026-11-28 | `Apache-2.0 AND LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-win32-ia32@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-ia32) · 2026-11-28 | `Apache-2.0 AND LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@img/sharp-win32-x64@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `sharp@0.34.5` | [0.35.6](https://registry.npmjs.org/@img%2fsharp-win32-x64) · 2026-11-28 | `Apache-2.0 AND LGPL-3.0-or-later` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `@isaacs/fs-minipass@4.0.1` · 2024-04-18 o | — | 1 · `tar@7.5.24` | [4.0.1](https://registry.npmjs.org/@isaacs%2ffs-minipass) · 2024-04-18 | `ISC` · — · 0 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 0 | średnie | PR 6b |
| `@manypkg/tools@2.1.2` · 2026-06-10 | `2.1.1` | 2 · `@manypkg/get-packages@3.1.0`<br>`@manypkg/find-root@3.1.0` | [2.1.2](https://registry.npmjs.org/@manypkg%2ftools) · 2026-06-10 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 3 | wysokie | 0 h |
| `@modelcontextprotocol/core@2.6.0` · 2026-12-17 | `2.3.1` | 2 · `codesift-mcp@0.26.16`<br>`@modelcontextprotocol/server@2.6.0` | [2.6.0](https://registry.npmjs.org/@modelcontextprotocol%2fcore) · 2026-12-17 | `Apache-2.0` · — · 0 | USUŃ · tylko wpis bezpośredni, pozostaje pod server | 0 | niskie | PR 4 |
| `@modelcontextprotocol/node@2.1.3` · 2026-12-17 | `2.1.1` | 1 · `codesift-mcp@0.26.16` | [2.1.3](https://registry.npmjs.org/@modelcontextprotocol%2fnode) · 2026-12-17 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `@modelcontextprotocol/sdk@1.32.3` · 2026-12-17 | `1.32.1` | 1 · `codesift-mcp@0.26.16` | [1.32.3](https://registry.npmjs.org/@modelcontextprotocol%2fsdk) · 2026-12-17 | `MIT` · — · 0 | ZOSTAW · przenieść do dev | 91 | niskie | PR 2 |
| `@modelcontextprotocol/server@2.6.0` · 2026-12-17 | `2.3.1` | 2 · `codesift-mcp@0.26.16`<br>`@modelcontextprotocol/node@2.1.3` p | [2.6.0](https://registry.npmjs.org/@modelcontextprotocol%2fserver) · 2026-12-17 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 1 | wysokie | 0 h |
| `@opentelemetry/api@1.9.1` · 2026-03-25 | — | 1 · `@modelcontextprotocol/server@2.6.0` | [1.10.0](https://registry.npmjs.org/@opentelemetry%2fapi) · 2026-10-20 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `@types/node@26.6.12` · 2026-12-10 o | `26.6.5` | 1 · `protobufjs@7.6.6` | [26.6.12](https://registry.npmjs.org/@types%2fnode) · 2026-12-10 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 1 | średnie | 0 h |
| `ajv@8.21.0` · 2026-12-26 | `8.20.0` | 2 · `@modelcontextprotocol/sdk@1.32.3`<br>`ajv-formats@3.0.1` | [8.21.0](https://registry.npmjs.org/ajv) · 2026-12-26 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 4 | wysokie | 0 h |
| `async-function@1.0.0` · 2025-01-23 | — | 1 · `get-intrinsic@1.3.2` | [1.0.0](https://registry.npmjs.org/async-function) · 2025-01-23 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `async-generator-function@1.0.0` · 2025-02-14 | — | 1 · `get-intrinsic@1.3.2` | [1.0.0](https://registry.npmjs.org/async-generator-function) · 2025-02-14 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `chownr@3.0.0` · 2024-04-06 o | — | 1 · `tar@7.5.24` | [3.0.0](https://registry.npmjs.org/chownr) · 2024-04-06 | `BlueOak-1.0.0` · — · 0 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 0 | średnie | PR 6b |
| `content-disposition@2.0.1` · 2026-05-28 | `1.0.1` | 1 · `express@5.3.0` | [3.1.0](https://registry.npmjs.org/content-disposition) · 2026-11-18 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `encodeurl@2.0.3` · 2026-11-12 | `2.0.0` | 4 · `express@5.3.0`<br>`finalhandler@2.1.1`<br>`send@1.2.1`<br>`serve-static@2.2.1` | [3.0.1](https://registry.npmjs.org/encodeurl) · 2026-11-12 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `eventsource-parser@3.1.2` · 2026-12-26 | `3.0.6` | 2 · `@modelcontextprotocol/sdk@1.32.3`<br>`eventsource@3.0.7` | [4.1.4](https://registry.npmjs.org/eventsource-parser) · 2026-12-26 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `express@5.3.0` · 2026-10-09 | `5.2.1` | 2 · `@modelcontextprotocol/sdk@1.32.3`<br>`express-rate-limit@8.7.6` p | [5.3.0](https://registry.npmjs.org/express) · 2026-10-09 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 53 | wysokie | 0 h |
| `express-rate-limit@8.7.6` · 2026-12-10 | `8.6.0` | 1 · `@modelcontextprotocol/sdk@1.32.3` | [8.7.6](https://registry.npmjs.org/express-rate-limit) · 2026-12-10 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 1 | wysokie | 0 h |
| `content-type@2.1.0` · 2026-08-13 | — | 1 · `express@5.3.0` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `fast-deep-equal@3.1.5` · 2026-12-26 | `3.1.3` | 1 · `ajv@8.21.0` | [3.1.5](https://registry.npmjs.org/fast-deep-equal) · 2026-12-26 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `generator-function@2.0.1` · 2025-09-30 | — | 1 · `get-intrinsic@1.3.2` | [2.0.1](https://registry.npmjs.org/generator-function) · 2025-09-30 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `get-intrinsic@1.3.2` · 2026-12-28 | `1.3.0` | 3 · `side-channel-map@1.0.1`<br>`side-channel-weakmap@1.0.2`<br>`call-bound@1.0.4` | [1.3.2](https://registry.npmjs.org/get-intrinsic) · 2026-12-28 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 9 | wysokie | 0 h |
| `get-tsconfig@4.14.8` · 2026-12-18 | `4.14.3` | 1 · `codesift-mcp@0.26.16` | [4.14.8](https://registry.npmjs.org/get-tsconfig) · 2026-12-18 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 1 | wysokie | 0 h |
| `graphology-indices@0.17.1` · 2026-11-05 | `0.17.0` | 2 · `graphology-metrics@2.4.2`<br>`graphology-shortest-path@2.1.0` | [0.17.1](https://registry.npmjs.org/graphology-indices) · 2026-11-05 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `hono@4.13.28` · 2026-12-22 | `4.13.23` | 3 · `@modelcontextprotocol/node@2.1.3`<br>`@modelcontextprotocol/sdk@1.32.3`<br>`@hono/node-server@2.2.0` p | [5.0.6](https://registry.npmjs.org/hono) · 2026-12-26 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `iconv-lite@0.7.4` · 2026-12-28 | `0.7.3` | 2 · `raw-body@3.0.2`<br>`body-parser@2.4.0` | [1.1.0](https://registry.npmjs.org/iconv-lite) · 2026-12-28 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 1 | wysokie | 0 h |
| `ignore@7.0.18` · 2026-12-15 | `7.0.6` | 1 · `codesift-mcp@0.26.16` | [7.0.18](https://registry.npmjs.org/ignore) · 2026-12-15 | `MIT` · — · 0 | USUŃ · jak w PR 4 | 0 | niskie | w PR |
| `ip-address@10.7.8` · 2026-12-21 | `10.7.4` | 1 · `express-rate-limit@8.7.6` | [10.7.8](https://registry.npmjs.org/ip-address) · 2026-12-21 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `jose@6.3.1` · 2026-12-08 | `6.2.1` | 1 · `@modelcontextprotocol/sdk@1.32.3` | [6.3.1](https://registry.npmjs.org/jose) · 2026-12-08 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `json-schema-traverse@1.1.0` · 2026-12-29 | `1.0.0` | 1 · `ajv@8.21.0` | [1.1.0](https://registry.npmjs.org/json-schema-traverse) · 2026-12-29 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `lodash-es@4.17.23` · 2026-01-21 | `4.18.1` | 3 · `chevrotain@11.2.0`<br>`@chevrotain/cst-dts-gen@11.2.0`<br>`@chevrotain/gast@11.2.0` | [4.18.1](https://registry.npmjs.org/lodash-es) · 2026-04-01 | `MIT` · — · 2 | ZOSTAW · zmienić wersję z rodzicem | 0 | wysokie | PR 6a |
| `media-typer@1.1.1` · 2026-07-23 | `1.1.0` | 1 · `type-is@2.1.0` | [2.0.0](https://registry.npmjs.org/media-typer) · 2026-05-27 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `minipass@7.1.3` · 2026-02-19 o | — | 3 · `tar@7.5.24`<br>`@isaacs/fs-minipass@4.0.1`<br>`minizlib@3.1.0` | [7.1.3](https://registry.npmjs.org/minipass) · 2026-02-19 | `BlueOak-1.0.0` · — · 0 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 0 | średnie | PR 6b |
| `minizlib@3.1.0` · 2025-09-21 o | — | 1 · `tar@7.5.24` | [3.1.0](https://registry.npmjs.org/minizlib) · 2025-09-21 | `MIT` · — · 0 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 0 | średnie | PR 6b |
| `negotiator@1.1.0` · 2026-08-20 | `1.0.0` | 1 · `accepts@2.0.0` | [1.1.0](https://registry.npmjs.org/negotiator) · 2026-08-20 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 1 | wysokie | 0 h |
| `content-type@2.1.0` · 2026-08-13 | — | 1 · `negotiator@1.1.0` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `object-inspect@1.14.0` · 2026-11-18 | `1.13.4` | 4 · `side-channel@1.1.1`<br>`side-channel-list@1.0.1`<br>`side-channel-map@1.0.1`<br>`side-channel-weakmap@1.0.2` | [1.14.0](https://registry.npmjs.org/object-inspect) · 2026-11-18 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `on-finished@2.4.2` · 2026-10-22 | `2.4.1` | 4 · `express@5.3.0`<br>`body-parser@2.4.0`<br>`finalhandler@2.1.1`<br>`send@1.2.1` | [2.4.2](https://registry.npmjs.org/on-finished) · 2026-10-22 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 1 | wysokie | 0 h |
| `onnxruntime-common@1.21.0` · 2025-03-08 o | `1.23.2` | 1 · `onnxruntime-node@1.21.0` | [1.31.1](https://registry.npmjs.org/onnxruntime-common) · 2026-10-26 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `onnxruntime-node@1.21.0` · 2025-03-08 o | `1.23.2` | 2 · `@huggingface/transformers@3.8.1`<br>`voyageai@0.4.0` p? | [1.31.1](https://registry.npmjs.org/onnxruntime-node) · 2026-10-26 | `MIT` · postinstall · 0 | ZOSTAW · zmienić wersję z Transformers | 24 | średnie | PR 6b |
| `openai@7.82.1` · 2026-12-23 o | `7.65.0` | 1 · `codesift-mcp@0.26.16` | [7.82.1](https://registry.npmjs.org/openai) · 2026-12-23 | `Apache-2.0` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `pg@8.23.1` · 2026-09-30 o | `8.22.0` | 2 · `codesift-mcp@0.26.16`<br>`pg-pool@3.14.0` p | [8.23.1](https://registry.npmjs.org/pg) · 2026-09-30 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 13 | średnie | 0 h |
| `pg-cloudflare@1.4.1` · 2026-09-30 o | `1.4.0` | 1 · `pg@8.23.1` | [1.4.1](https://registry.npmjs.org/pg-cloudflare) · 2026-09-30 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `pg-connection-string@2.14.1` · 2026-09-30 o | `2.14.0` | 1 · `pg@8.23.1` | [2.14.1](https://registry.npmjs.org/pg-connection-string) · 2026-09-30 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `pg-protocol@1.16.1` · 2026-09-30 o | `1.15.0` | 1 · `pg@8.23.1` | [1.16.1](https://registry.npmjs.org/pg-protocol) · 2026-09-30 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `pkce-challenge@5.0.2` · 2026-11-21 | `5.0.1` | 1 · `@modelcontextprotocol/sdk@1.32.3` | [6.0.2](https://registry.npmjs.org/pkce-challenge) · 2026-12-19 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `protobufjs@7.6.6` · 2026-08-27 o | `7.6.5` | 1 · `onnxruntime-web@1.22.0-dev.20250409-89f8206ba4` | [8.8.1](https://registry.npmjs.org/protobufjs) · 2026-10-11 | `BSD-3-Clause` · postinstall · 0 | ZOSTAW · wymóg rodzica | 11 | średnie | 0 h |
| `qs@6.17.2` · 2026-12-10 | `6.17.1` | 2 · `express@5.3.0`<br>`body-parser@2.4.0` | [6.17.2](https://registry.npmjs.org/qs) · 2026-12-10 | `BSD-3-Clause` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 18 | wysokie | 0 h |
| `range-parser@1.3.0` · 2026-06-25 | `1.2.1` | 2 · `express@5.3.0`<br>`send@1.2.1` | [2.0.0](https://registry.npmjs.org/range-parser) · 2026-11-18 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `router@2.3.0` · 2026-11-17 | `2.2.0` | 1 · `express@5.3.0` | [2.3.0](https://registry.npmjs.org/router) · 2026-11-17 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 2 | wysokie | 0 h |
| `semver@7.8.6` · 2026-11-02 o | `7.8.5` | 2 · `sharp@0.34.5`<br>`global-agent@3.0.0` | [7.8.6](https://registry.npmjs.org/semver) · 2026-11-02 | `ISC` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `sharp@0.34.5` · 2025-11-06 o | `0.35.5` | 1 · `@huggingface/transformers@3.8.1` | [0.35.6](https://registry.npmjs.org/sharp) · 2026-11-28 | `Apache-2.0` · install · 3 | ZOSTAW · zmienić wersję z rodzicem | 27 | wysokie | PR 6b |
| `tar@7.5.24` · 2026-11-26 o | — | 1 · `onnxruntime-node@1.21.0` | [8.2.3](https://registry.npmjs.org/tar) · 2026-12-28 | `BlueOak-1.0.0` · — · 33 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 5 | wysokie | PR 6b |
| `tslib@2.9.1` · 2026-10-30 o | `2.8.1` | 1 · `@emnapi/runtime@1.11.3` | [2.9.1](https://registry.npmjs.org/tslib) · 2026-10-30 | `0BSD` · — · 0 | ZOSTAW · wymóg rodzica | 0 | średnie | 0 h |
| `content-type@2.1.0` · 2026-08-13 | `2.0.0` | 1 · `type-is@2.1.0` | [3.1.1](https://registry.npmjs.org/content-type) · 2026-09-17 | `MIT` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |
| `web-tree-sitter@0.26.13` · 2026-08-23 | `0.26.11` | 1 · `codesift-mcp@0.26.16` | [0.27.3](https://registry.npmjs.org/web-tree-sitter) · 2026-12-14 | `MIT` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `yallist@5.0.0` · 2024-04-09 o | — | 1 · `tar@7.5.24` | [5.0.0](https://registry.npmjs.org/yallist) · 2024-04-09 | `BlueOak-1.0.0` · — · 0 | ZOSTAW · do czasu bezpiecznej zmiany ONNX w 6b | 0 | średnie | PR 6b |
| `yaml@2.9.1` · 2026-09-11 | `2.9.0` | 2 · `codesift-mcp@0.26.16`<br>`@manypkg/tools@2.1.2` | [2.9.1](https://registry.npmjs.org/yaml) · 2026-09-11 | `ISC` · — · 0 | ZOSTAW · wymóg rodzica | 0 | wysokie | 0 h |
| `zod-to-json-schema@3.25.2` · 2026-03-27 | `3.25.1` | 1 · `@modelcontextprotocol/sdk@1.32.3` | [3.25.2](https://registry.npmjs.org/zod-to-json-schema) · 2026-03-27 | `ISC` · — · 0 | ZOSTAW · tylko przez gałąź SDK v1 w dev | 0 | wysokie | 0 h |

</details>

<a id="poza"></a>

## 9. Zależności spoza manifestów npm i Cargo

Poniższe pozycje nie dodają wpisów do głównego `package-lock.json`. Każda z nich odpowiada za **0** wyłącznych wpisów pośrednich w tym pliku. Oddzielnie liczę pliki dostarczane z aplikacją, żądania przeglądarki, kroki CI i narzędzia zewnętrzne. Ryzyko dotyczy zmiany lub utraty funkcji. Przy pozostawieniu bez modyfikacji nakład wynosi 0. Dane z rejestrów sprawdzono 30 grudnia 2026 r. Numery po przecinku przy pliku oznaczają kolejne wiersze tego samego pliku.

### F4. Dwie identyczne kopie gramatyk WASM w paczce npm

<!-- Verified-against: a8bd4a1b1ae77af660aa0adb13856707677953cd -->

**SCAL dwie kopie gramatyk w publikacji.** Pozostawić `dist/parser/languages/` w paczce użytkownika. Nadal pobierać gramatyki do `src/parser/languages/` w drzewach roboczych na potrzeby kompilacji i testów. Potencjalny zysk to **12 653 579 B po rozpakowaniu**, bez zmiany liczby pakietów. Ryzyko średnie, szacowany nakład 0,5–1 dnia. Decyzja o kopiach plików jest niezależna od decyzji o bibliotekach w następnej tabeli.

- **Dowód z artefaktu.** Zapytanie `GET https://registry.npmjs.org/codesift-mcp/0.26.16` zwróciło `gitHead=a8bd4a1b1ae77af660aa0adb13856707677953cd`. Pobrany `dist.tarball` miał 4 920 187 B i zgodny `dist.integrity`. Odczyt bez instalacji przez `tarfile` i `hashlib.sha256` dał 26 plików WASM, razem 25 307 158 B. Każda z 13 par `package/{src,dist}/parser/languages/<nazwa>.wasm` była identyczna bajt po bajcie. W archiwum `src/` zawierało tylko te 13 plików. Symulacja na oryginalnym strumieniu tar po odjęciu 13 rekordów z `src/` i ponownej kompresji obu wariantów przez `gzip.compress(..., compresslevel=6, mtime=0)` dała 4 924 666 → 3 676 827 B, czyli szacunkowo **1 247 839 B** mniejszy transfer. Docelowy wynik trzeba zmierzyć na nowej paczce.
- **Osiągalność.** `package.json:9–10,14,18,23` publikuje oba drzewa i uruchamia kod z `dist`. Komenda `index` prowadzi przez `src/cli/commands.ts:62`, `src/cli/commands-index.ts:46,52`, `src/tools/index-tools/folder-indexer.ts:316` oraz `src/tools/index-tools/parse.ts:179,121`. W rejestrze wydanie zawiera pięć opcjonalnych pakietów `@codesift/core-*` w wersji 0.26.16. Ładowanie dodatku zależy od platformy (`src/native/index.ts:342–348,412`). Bez natywnego parsera `src/parser/parser-pool.ts:242–246,90–91,280` przekazuje plik do `src/parser/parse-worker.ts:49`. Dalej `src/parser/parser-manager.ts:10,192,93–100` ładuje WASM względem katalogu bieżącego modułu. W 722 opublikowanych plikach JS w `dist/` wyszukanie `tree-sitter-${language}.wasm` wskazało wiersz 86 w `dist/parser/parser-manager.js` z archiwum npm. Poza komentarzami w JS, MJS i SH liczba dosłownych odwołań do `src/parser/languages` w paczce wyniosła 0.
- **Kontrargument i warunek PR.** `README.md:910–916` wymienia ścieżkę `src/` wśród publikowanych zasobów. Przed pominięciem jej w `files` sprawdzić konsumentów czytających pliki po ścieżce, opisać zmianę i potwierdzić ładowanie wszystkich 13 gramatyk z rozpakowanego archiwum bez kodu źródłowego. Przetestować też zwykłą indeksację i `ast_query` z wyłączonym dodatkiem natywnym. Aktualny test po wydaniu wymusza właśnie wariant natywny (`scripts/release-smoke.sh:45–51`). Dla uruchomień ze źródeł zachować `src/` (`src/parser/parser-pool.ts:190–199`).

### Jedenaście pakietów z gramatykami

`scripts/download-wasm.ts:167,173–179,198,219–237,259` pobiera paczki do tymczasowego prefiksu przez `npm install --ignore-scripts`, kopiuje WASM i usuwa katalog. Skrypt jest w ścieżce CI i publikacji (`.github/workflows/test.yml:59–65,140`, `.github/workflows/release.yml:115`). To zależności budowania, z których pliki trafiają do backendu. Każdy pakiet ma jedną pozycję w `GRAMMARS`. Poniżej rozmiar **jednego** zestawu w bajtach i odpowiadające mu wersje. Numer z gwiazdką oznacza brak wersji w skrypcie. Identyczność plików potwierdziło porównanie SHA-256 z zawartością paczek npm po sprawdzeniu `dist.integrity`. Wiersze mapy rozszerzeń odsyłają do `src/parser/parser-manager.ts:20–52`.

| Pakiet npm | Wpis w skrypcie | Wersja artefaktu → `latest` i data | Pliki / B | Decyzja | Użycie i powód | Ryzyko |
|---|---|---|---:|---|---|---|
| `tree-sitter-typescript` | `scripts/download-wasm.ts:54` | 0.23.2 → 0.23.2 · 2024-11-11 | 2 / 2 859 487 | ZOSTAW | TS i TSX, mapa 21–22, osobne zapytania JSX (`src/tools/ast-query-tools.ts:135–136`) | wysokie |
| `tree-sitter-javascript` | `scripts/download-wasm.ts:63` | 0.23.1 → 0.25.0 · 2025-09-01 | 1 / 358 909 | ZOSTAW | JS, JSX, mapa 23–24 oraz analiza Astro (`src/tools/astro-config.ts:229`) | wysokie |
| `tree-sitter-python` | `scripts/download-wasm.ts:69` | 0.23.6 → 0.25.0 · 2025-09-11 | 1 / 457 796 | ZOSTAW | Mapa 25 i graf importów (`src/utils/import-graph/python-php-edge-collectors.ts:65`) | wysokie |
| `tree-sitter-go` | `scripts/download-wasm.ts:73` | 0.25.0* → 0.25.0 · 2025-08-29 | 1 / 217 182 | ZOSTAW | Go, mapa 26 oraz `src/tools/ast-query-tools.ts:139` | wysokie |
| `tree-sitter-rust` | `scripts/download-wasm.ts:77` | 0.24.0* → 0.24.0 · 2025-04-01 | 1 / 1 102 547 | ZOSTAW | Rust, mapa 27 oraz `src/tools/ast-query-tools.ts:140` | wysokie |
| `tree-sitter-java` | `scripts/download-wasm.ts:81` | 0.23.5* → 0.23.5 · 2024-12-21 | 1 / 414 641 | ZOSTAW | Java, mapa 28 oraz `src/tools/ast-query-tools.ts:141` | wysokie |
| `tree-sitter-ruby` | `scripts/download-wasm.ts:85` | 0.23.1* → 0.23.1 · 2024-11-11 | 1 / 2 106 352 | ZOSTAW | Ruby, mapa 29 oraz `src/tools/ast-query-tools.ts:142` | wysokie |
| `tree-sitter-php` | `scripts/download-wasm.ts:91` | 0.23.12 → 0.24.2 · 2025-08-18 | 2 / 1 561 359 | ZOSTAW | PHP, mapa 30 i Laravel (`src/tools/route-tools/laravel.ts:69`). Wariant `php_only` omówiono poniżej | wysokie |
| `tree-sitter-css` | `scripts/download-wasm.ts:101` | 0.25.0* → 0.25.0 · 2025-09-28 | 1 / 128 668 | ZOSTAW | CSS, mapa 34 oraz `src/tools/ast-query-tools.ts:144` | wysokie |
| `tree-sitter-json` | `scripts/download-wasm.ts:105` | 0.24.8* → 0.24.8 · 2024-11-11 | 1 / 5 596 | ZOSTAW | Brak zwykłej ekstrakcji, mapa 35. Istnieje dynamiczny wybór w `ast_query` | średnie |
| `@tree-sitter-grammars/tree-sitter-kotlin` | `scripts/download-wasm.ts:109` | 1.1.0* → 1.1.0 · 2025-01-09 | 1 / 3 441 042 | ZOSTAW | Kotlin, mapa 51–52 i obsługa `.gradle.kts` (`src/parser/parser-manager.ts:187–189`) | wysokie |

Dla tych 11 wersji `GET https://registry.npmjs.org/<nazwa>` dał 11 licencji MIT i 11 skryptów `install: node-gyp-build`, wyłączonych przez downloader. Siedem wersji bez przypięcia warto w osobnym PR powiązać z zatwierdzonymi sumami WASM. Samo istnienie pliku wystarcza do ominięcia pobrania (`scripts/download-wasm.ts:174–186`). Odpowiadające im wersje w Rust są przypięte dla zgodności drzew (`crates/codesift-core/Cargo.toml:26–42`). Aktualizacje gramatyk powinny przejść porównanie parserów, także po odtworzeniu cache (`.github/dependabot.yml:49–54`, `.github/workflows/test.yml:59–65`).

**Próba obalenia tezy o martwych plikach.** `.json` to `config` bez ekstrakcji (`src/tools/index-tools/parse.ts:110–114`), a `php_only` nie pojawia się w mapie rozszerzeń. Jednak `src/register-tool-groups/core/search.ts:99,104–107` przyjmuje nazwę gramatyki jako tekst. `src/tools/ast-query-tools.ts:49–51,60,71–76,133–147` ładuje ją i kompiluje zapytanie przed wyborem plików. Usunięcie którejś gramatyki może zamienić pusty wynik poprawnego zapytania w błąd. Najpierw ustalić kontrakt dla `json` oraz `php_only` i sprawdzić zewnętrznych użytkowników `getParser`. Nie doliczam oszczędności.

### F5. Frontend Lens i obciążenie przeglądarki

<!-- Verified-against: a8bd4a1b1ae77af660aa0adb13856707677953cd -->

`README.md:203–206,355` opisuje generowanie dashboardu. W audytowanej wersji polecenie `wiki-generate` prowadzi przez `src/cli/commands.ts:108–110` do `src/cli/wiki-commands.ts:33–40`, gdzie pozostawiono sam import modułu. `git grep -n 'generateLens(' -- src tests` wykazał definicję (`src/tools/lens-tools.ts:13`) i dwa wywołania w testach (`tests/tools/lens-tools.test.ts:135,141`). Dodatkowe `git grep -n -F generateLens a8bd4a1b -- src` zwróciło tylko definicję. W zwykłym przebiegu CLI nie przypisuję więc transferu przeglądarki. **Po otwarciu HTML** utworzonego przez `generateLens` (`src/tools/lens-tools.ts:20–21`) przeglądarka dostaje dwa bezwarunkowe odwołania do CDN. To skrypty zewnętrzne, których `tsc` nie włącza do bundla.

| Biblioteka w Lens | Użycia | Wersja → `latest` i data | B min. / gzip-9 | Licencja | Decyzja i powód | Ryzyko |
|---|---|---|---:|---|---|---|
| [D3](https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js) | 1 tag `src/tools/lens-template.ts:399`, 6 odwołań do API w `src/tools/lens-template.ts:276–282` | 7.9.0 → 7.9.2 · 2026-11-03 | 279 706 / 92 459 | ISC | ZOSTAW. `scaleOrdinal`, `schemeTableau10`, `select`, `chord`, `arc`, `ribbon` tworzą diagram. Ograniczyć ładowanie do ≥2 społeczności, gdy działa ten fragment (`src/tools/lens-template.ts:255,272`) | średnie |
| [Marked](https://cdn.jsdelivr.net/npm/marked@9.1.6/marked.min.js) | 1 tag `src/tools/lens-template.ts:400`, 1 `marked.parse` w `src/tools/lens-template.ts:223` | 9.1.6 → 18.4.5 · 2026-12-29 | 36 054 / 10 928 | MIT | ZOSTAW. Konwersja Markdown do HTML. Bez biblioteki pojawia się tekst (`src/tools/lens-template.ts:218–220`). Ograniczyć ładowanie do stron z treścią wiki (`src/tools/lens-template.ts:166–170,249–250`) i zweryfikować bezpieczne renderowanie przed włączeniem CLI | wysokie |

Pomiar `curl -fsSL -H 'Accept-Encoding: identity'` dla obu URL, `len(bytes)` i `len(gzip.compress(bytes, compresslevel=9, mtime=0))` dał **315 760 B / 103 387 B**. To rozmiary zasobów bez nagłówków i cache, gzip jest obliczeniem lokalnym. Oba SHA-384 zgadzają się z atrybutami `integrity`. Dla tych dwóch wersji rejestr npm nie wykazał skryptów `preinstall`, `install` ani `postinstall`. `POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk` i `POST https://api.osv.dev/v1/querybatch` dla 11 powyższych gramatyk oraz 2 skryptów Lens zwróciły **0 dopasowań dla 13 nazw i wersji**. Nie obejmuje to kodu składowego skompilowanego do WASM ani wnętrza gotowego pliku D3.

[Dokumentacja Marked](https://marked.js.org/#usage) ostrzega, że parser nie oczyszcza HTML. W `src/tools/lens-template.ts:223–239` projekt sam filtruje wynik. Przed udostępnieniem HTML z niezaufanego repozytorium zweryfikować ten kontrakt z utrzymywanym sanitizatorem lub ograniczyć się do `textContent` dla takich danych. Nie zakładam, że zgodność SRI lub pusty wynik OSV potwierdza bezpieczeństwo wyrenderowanych danych.

### Publikacja, CI i kontener

Dla `uses:` liczę wpisy w YAML przed rozwinięciem macierzy. `T` oznacza `.github/workflows/test.yml`, a `R` oznacza `.github/workflows/release.yml`. `GET https://api.github.com/repos/<owner>/<repo>/releases/latest` oraz `commits/<tag>` pokazały 6 na 6 zgodnych SHA dla tagu głównego i ostatniego wydania. OSV `querybatch` dla wersji akcji i oddzielnie dla pełnych SHA dało w obu przypadkach 0 dopasowań na 6. Stan na dzień sprawdzenia nie ustala wersji z historycznych uruchomień.

| Narzędzie | Gdzie i ile | Ostatnie wydanie · data · licencja | Decyzja i powód | Ryzyko |
|---|---|---|---|---|
| [actions/checkout@v7](https://github.com/actions/checkout/releases/tag/v7.0.1) | 5 · T 33,124 · R 57,89,196 | 7.0.1 · 2026-07-20 · MIT | ZOSTAW. Kod i historia do testów cytowań (`.github/workflows/test.yml:35–41`) | wysokie |
| [actions/setup-node@v7](https://github.com/actions/setup-node/releases/tag/v7.2.0) | 5 · T 43,130 · R 58,99,197 | 7.2.0 · 2026-12-02 · MIT | ZOSTAW. Node 24 i cache npm (`.github/workflows/test.yml:43–46`) | wysokie |
| [actions/cache@v6](https://github.com/actions/cache/releases/tag/v6.1.0) | 1 · T 59 | 6.1.0 · 2026-06-26 · MIT | ZOSTAW. Przechowuje osobny katalog gramatyk, klucz zależy od downloadera (`.github/workflows/test.yml:59–62`) | niskie |
| [Swatinem/rust-cache@v2](https://github.com/Swatinem/rust-cache/releases/tag/v2.9.3) | 2 · T 144 · R 65 | 2.9.3 · 2026-10-20 · LGPL-3.0 wg GitHub | ZOSTAW. Cache zadań Rust, nie jest składnikiem biblioteki npm (`.github/workflows/release.yml:65–69`) | niskie |
| [actions/upload-artifact@v7](https://github.com/actions/upload-artifact/releases/tag/v7.0.2) | 1 · R 69 | 7.0.2 · 2026-10-07 · MIT | ZOSTAW. Przekazuje binaria z macierzy platform (`.github/workflows/release.yml:69–73`) | wysokie |
| [actions/download-artifact@v8](https://github.com/actions/download-artifact/releases/tag/v8.0.2) | 1 · R 132 | 8.0.2 · 2026-10-07 · MIT | ZOSTAW. Zbiera binaria przed sprawdzeniem i publikacją (`.github/workflows/release.yml:132–150`) | wysokie |
| [Node.js](https://nodejs.org/dist/index.json) | 1 zakres `package.json:84`, CI 24 `.github/workflows/test.yml:31` | linia 24 · 24.24.0 · 2026-12-07 · [licencje Node.js](https://github.com/nodejs/node/blob/main/LICENSE) | ZOSTAW. Środowisko CLI i MCP. [Node 20 jest po EOL](https://nodejs.org/en/about/previous-releases). Osobno ustalić wsparcie klientów, zanim zastąpi się biblioteki funkcjami dostępnymi dopiero w 24 | wysokie |
| [npm](https://registry.npmjs.org/npm/latest) | 1 `npm@latest` R 105, 3 `npm ci` T 53,136 i R 107, 1 publikacja główna R 170 | 12.2.3 · 2026-11-18 · Artistic-2.0 | ZOSTAW. Obsługa instalacji i publikacji. Sprawdzić flagę CUDA z `.npmrc:10–14` przy zmianie głównej wersji npm. Dla 12.2.3 OSV 0 dopasowań | wysokie |
| [Rust i Cargo](https://static.rust-lang.org/dist/channel-rust-stable.toml) | 1 wersja 1.99.0 `rust-toolchain.toml:5–6`, kompilacja `scripts/build-native.mjs:76–77` | stable 1.101.0 · 2026-12-24 · [MIT/Apache-2.0](https://rust-lang.org/policies/licenses/) | ZOSTAW. Kompilacja dodatku, `fmt`, `clippy` i testy (`.github/workflows/test.yml:146–156`) | wysokie |
| [node:22-alpine](https://hub.docker.com/v2/repositories/library/node/tags/22-alpine) | 1 `FROM`, `services/telemetry-collector/Dockerfile:3–11` | tag zaktualizowany 2026-12-16, digest zaczyna się od `sha256:83d923b3c744` | ZOSTAW. Oddzielny backend telemetrii. Kopiuje dwa moduły, serwer korzysta z Node i lokalnego limitera (`services/telemetry-collector/server.mjs:6–11`). W Dockerfile brak instalacji npm | wysokie |

[GitHub zaleca pełne SHA akcji](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions). Do oddzielnego PR z przypięciem SHA, wersji npm i digestu obrazu dołączyć procedurę aktualizacji. Dla akcji istnieje konfiguracja Dependabota (`.github/dependabot.yml:3–12`). Nie analizowano obrazu warstwa po warstwie, licencji systemowych, skryptów przygotowania runnerów ani wewnętrznych zależności akcji.

### Programy, modele i usługi poza instalacją projektu

Wersje w tej tabeli to punkty odniesienia z rejestrów. Wersji na komputerach użytkowników nie ustalono. `GET` dla podanych źródeł odczytał wydanie, datę i licencję, w GitHub również pliki licencji. Nie ma wspólnego lockfile dla tych programów. Bez identyfikacji faktycznie użytych binariów nie ustalono ich skryptów instalacji, pełnych grafów zależności ani podatności. Nie uruchamiano programów klientów. Ryzyko dotyczy usunięcia obsługi danego narzędzia.

| Narzędzie i rola | Miejsca w kodzie | Wydanie źródłowe · data · licencja | Decyzja i powód | Ryzyko |
|---|---|---|---|---|
| [Git](https://git-scm.com/install/) · backend | 27 bezpośrednich wywołań w 14 plikach `src`, spis poniżej | 2.98.0 · [commit 2026-12-21](https://github.com/git/git/commits/v2.98.0/) · [GPL-2.0](https://github.com/git/git/blob/master/COPYING) | ZOSTAW. Klonowanie, historia, wykrywanie zmian i worktree | wysokie |
| [ripgrep](https://github.com/BurntSushi/ripgrep) · opcjonalne wyszukiwanie oraz benchmark | 2 kontrole i 2 użycia `src/tools/search-tools/ripgrep.ts:21,84` oraz `src/tools/symbol-reference-tools.ts:176,219`. Adapter `benchmark/config.yaml:86–90` | 16.0.0 · 2026-11-22 · MIT/Unlicense | ZOSTAW. Alternatywa Node już istnieje (`src/tools/search-tools/text-search.ts:245`). Bez pomiaru czasu i zgodności globów brak podstaw do wycięcia szybkiej ścieżki | średnie |
| [PyYAML](https://pypi.org/pypi/PyYAML/json) · benchmark | 3 importy, 5 `safe_load`. `benchmark/scripts/generate_gold.py:30,40,45`, `benchmark/scripts/run_benchmark.py:27,38,43` i `benchmark/scripts/score.py:45,47` | 6.0.5 · 2026-12-15 · MIT · OSV 0 dla 6.0.5 | ZOSTAW. Konfiguracja i zadania YAML w procesie Pythona. Wymóg bez wersji w `benchmark/README.md:153` | średnie |
| [Claude CLI](https://registry.npmjs.org/@anthropic-ai%2fclaude-code/latest) · benchmark | 1 `spawn` w `benchmarks/run-agent-benchmark.ts:444` | wydanie npm 2.1.358 · 2026-12-24 · warunki README, `postinstall` uruchamia `install.cjs` | ZOSTAW. Osobny proces agenta jest przedmiotem pomiaru (`benchmarks/run-agent-benchmark.ts:6–18`) | średnie |
| [Ruff](https://pypi.org/pypi/ruff/json) · opcjonalne | 1 kontrola i 1 analiza `src/tools/ruff-tools.ts:41,80–81` | 0.17.8 · 2026-12-17 · MIT | ZOSTAW. `ruff check` z wynikiem JSON | średnie |
| [mypy](https://pypi.org/pypi/mypy/json) i [Pyright](https://registry.npmjs.org/pyright/latest) · opcjonalne | po 1 analizie `src/tools/typecheck-tools.ts:115,125`, wspólna kontrola `src/tools/typecheck-tools.ts:45` | 2.5.0 · 2026-12-16 · MIT oraz 1.1.414 · 2026-09-09 · MIT | ZOSTAW oba. Dwa narzędzia MCP, odmienne flagi i formaty wyników (`src/tools/typecheck-tools.ts:56–79,111–128,141–143`) | średnie |
| [Squawk](https://github.com/sbdchd/squawk/releases/latest) · opcjonalne | 1 kontrola i 1 analiza `src/tools/migration-lint-tools.ts:126,170` | 2.77.0 · 2026-12-24 · Apache-2.0 | ZOSTAW. Odrębny analizator migracji SQL, obsługa braku programu (`src/tools/migration-lint-tools.ts:4–9,134`) | średnie |

**Licznik wywołań Git** obejmuje literały `git` na początku argumentu `execFile`, `execFileSync`, `execFileAsync`, `execSync`, `spawn` lub `spawnSync`, także w kolejnej linii, bez komentarzy. Wyniki przeglądu `git ls-files 'src/*.ts'` to `src/cli/git-hooks-installer.ts:104,178,200`, `src/lsp/lsp-servers.ts:121`, `src/tools/dup-check-git.ts:13`, `src/tools/git-exec.ts:39,103`, `src/tools/hotspot-tools.ts:75`, `src/tools/index-tools.ts:95,100,105,117`, `src/tools/index-tools/folder-indexer.ts:519`, `src/tools/journal-generator-helpers.ts:81`, `src/tools/journal-git-client.ts:42`, `src/tools/project-profile-extractors.ts:61,328,334,339,346`, `src/tools/review-diff/checks/breaking.ts:87,127`, `src/tools/wiki-overview-sources.ts:95`, `src/tools/workspace-tools.ts:202,215`, `src/utils/git-head.ts:28,42`. Nie doliczam wywołań pośrednich ani hooków (`hooks/post-commit:4`).

**Integracje z PATH.** Każdy serwer LSP ma jedną rejestrację w `src/lsp/lsp-servers.ts:13–49`. Detekcja i start są wspólne (`src/lsp/lsp-servers.ts:148–157`, `src/lsp/lsp-manager.ts:39`). Dla każdego **ZOSTAW**, ryzyko średnie. Obsługują różne języki, typy, definicje i zmianę nazw. Brak programu uruchamia ścieżkę zapasową (`README.md:789`). W kolejności rejestracji występują [typescript-language-server](https://registry.npmjs.org/typescript-language-server/latest) 6.1.0 (2026-11-12, Apache-2.0, w. 15), [pylsp](https://pypi.org/pypi/python-lsp-server/json) 1.15.0 (2026-07-27, MIT, w. 20), [gopls](https://proxy.golang.org/golang.org/x/tools/gopls/@latest) 0.25.0 (2026-12-04, BSD-3-Clause, w. 25), [rust-analyzer](https://github.com/rust-lang/rust-analyzer) 2026-12-28 (MIT/Apache-2.0, w. 30), [solargraph](https://rubygems.org/api/v1/gems/solargraph.json) 0.63.0 (2026-12-09, MIT, w. 35), [intelephense](https://registry.npmjs.org/intelephense/latest) 1.18.5 (2026-06-21, warunki LICENSE.txt, w. 40) i [kotlin-language-server](https://github.com/fwcd/kotlin-language-server/releases/latest) 1.3.13 (2025-01-18, MIT, w. 45). Dla podanych wersji serwerów TS i PHP oraz Pyright i Claude CLI OSV zwróciło 0 dopasowań. Tylko Claude CLI spośród tej czwórki deklaruje pre/install/postinstall.

**Weryfikacja TypeScript i LSP.** Próba wskazania własnego `typescript/lib/tsserver.js` w `src/lsp/lsp-servers.ts:72,103–115,130–135` nie oznacza, że dostarcza go devDependency. W archiwum [typescript@7.0.2](https://registry.npmjs.org/typescript/7.0.2) `tarfile.getnames()` zwróciło 0 ścieżek zakończonych `/lib/tsserver.js`. Testy w `tests/lsp/resolve-tsserver.test.ts:41–51` podstawiają ścieżki. Zweryfikować LSP w świeżym worktree bez własnego serwera TS przed poleganiem na tym wariancie.

**Pozostałe integracje z programami.** Dla poniższych pozycji **ZOSTAW** jako opcje. Ryzyko utraty konkretnej integracji średnie. Nie są powodem do dodawania nowych paczek do produktu.

- `npm`, `pnpm`, `yarn`, `bun` korzystają z dwóch wspólnych wywołań przy analizie wskazanego repozytorium, `audit` i `outdated` (`src/tools/dependency-audit-tools.ts:89–95`, `src/tools/dependency-audit-vulnerability-tools.ts:104`, `src/tools/dependency-audit-freshness-tools.ts:56`). Rejestr npm `GET /<pakiet>/latest` pokazał [pnpm](https://registry.npmjs.org/pnpm/latest) 12.31.0 (2026-12-25, MIT, pre/postinstall), [yarn](https://registry.npmjs.org/yarn/latest) 1.22.22 (2024-03-09, BSD-2-Clause, preinstall), [@yarnpkg/cli](https://registry.npmjs.org/@yarnpkg%2fcli/latest) 4.19.0 (2026-11-21, BSD-2-Clause, bez tych skryptów) i [bun](https://registry.npmjs.org/bun/latest) 1.5.0 (2026-12-18, MIT, postinstall).
- Skrypty obsługi używają `rsync` w czterech miejscach (`scripts/sync-usage-remote.sh:79,107,135` i `scripts/telemetry-pull.sh:15`), `ssh` w siedmiu (`scripts/sync-usage-remote.sh:80,84,100,108,112,121,127`), `curl` w jednym sprawdzeniu połączenia (`scripts/check-agent-codesift.mjs:149`) oraz lokalnego `adversarial-review` do dwóch przeglądów (`scripts/run-adversarial-gate.sh:17–33,48–49`). `git grep` dla nazw tych czterech skryptów w `package.json` i `.github` dał 0 dopasowań. Wersji na hostach nie określono.

**Usługi i modele.** Dla każdego połączenia **ZOSTAW**, ryzyko wysokie dla funkcji zależnej od danego dostawcy. Nie ma dowodu równoważności wyników między modelami. `src/config.ts:246–260` wybiera dostawcę. Po jednym punkcie wywołania mają Voyage (`src/search/semantic.ts:273–277`), API zgodne z OpenAI (`src/search/semantic.ts:296,306`) i [Ollama](https://github.com/ollama/ollama/releases/latest) (`src/search/semantic.ts:345,370`, ostatnie wydanie 0.40.26 z 2026-12-24, MIT). Dziennik ma odrębne operacje Anthropic i OpenAI (`src/tools/journal-llm-client.ts:140,170`). Analizator Pythona opcjonalnie odpyta PyPI i OSV (`src/tools/python-deps-analyzer.ts:195,218`). Weryfikowano kod, bez przesyłania danych projektu do tych usług.

Dla wag modeli `GET https://huggingface.co/api/models/<id>` zwróciło datę ostatniej zmiany i pole licencji. Domyślne osadzanie korzysta z [nomic-ai/nomic-embed-text-v1.5](https://huggingface.co/nomic-ai/nomic-embed-text-v1.5) (2026-04-07, Apache-2.0, `src/search/semantic.ts:408,614`). Ponowne sortowanie używa [Xenova/ms-marco-MiniLM-L-6-v2](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2) (2025-06-30, brak pola licencji, sprawdzić przed redystrybucją, `src/search/reranker.ts:5,14,26`). Model statyczny jest konfigurowalny, np. [minishlab/potion-code-16M](https://huggingface.co/minishlab/potion-code-16M) (2026-07-13, MIT, `src/search/static-embedding-provider.ts:37,90,101–102`). Nie pobierano wag. Daty metadanych nie identyfikują wersji w lokalnym cache.

### Pozostałe manifesty i dane wejściowe testów

`git ls-files '*/composer.json' '*/go.mod' '*/pyproject.toml' '*/build.gradle.kts'` dało **12 + 1 + 1 + 1 plików** pod `tests/fixtures/`. `git ls-files '*/composer.lock' '*/go.sum' '*/poetry.lock' '*/gradle.lockfile'` dało 0. Wszystkie poniższe pozycje mają decyzję **ZOSTAW** jako dane do analizy, ryzyko usunięcia średnie, praca 0. Bez instalowania tych projektów nie da się ustalić ich własnych drzew przechodnich ani zbioru skryptów instalacji. Paczka produkcyjna nie obejmuje katalogu testów (`package.json:13–21`). Zgłoszenia OSV dotyczą tu **przykładowych wersji**, nie incydentów w CodeSift.

| Zależność | Wpisy i funkcja w danych testowych | Stan referencyjny |
|---|---|---|
| PHP ≥7.2.0 i [yiisoft/yii2](https://repo.packagist.org/p2/yiisoft/yii2.json) | 9 wymagań platformy PHP, w tym 7 z Yii. Dwa razy Yii 2.0.17 w `tests/fixtures/php-8-compat/composer.json:4–5` i `tests/fixtures/php-yii3-migration/composer.json:4–5`. Pięć razy 2.0.49 w `tests/fixtures/php-m2-attributes/composer.json:3`, `tests/fixtures/php-yii-console/composer.json:3`, `tests/fixtures/php-yii-migrations/composer.json:3`, `tests/fixtures/php-yii-modules/composer.json:3` i `tests/fixtures/php-yii-rbac/composer.json:3`. Sam PHP w `tests/fixtures/php-m1-candidates/composer.json:3` oraz `tests/fixtures/php-phpstan-baseline/composer.json:3` | Yii 2.0.56 · 2026-12-18 · BSD-3-Clause. `POST /v1/querybatch` w OSV dla 2.0.17 i 2.0.49 zwrócił po 4 dopasowania. Wspólne [5vpg](https://osv.dev/vulnerability/GHSA-5vpg-rj7q-qpw2), [cjcc](https://osv.dev/vulnerability/GHSA-cjcc-p67m-7qxm), [ggwg](https://osv.dev/vulnerability/GHSA-ggwg-cmwp-46r5). Dodatkowo [699q](https://osv.dev/vulnerability/GHSA-699q-wcff-g9mj) w 2.0.17 i [qg5r](https://osv.dev/vulnerability/GHSA-qg5r-95m4-mjgj) w 2.0.49 |
| [testify](https://github.com/stretchr/testify/releases/latest) 1.9.0 | 1 wpis `tests/fixtures/wiki-v2/go-module/go.mod:6`. `git grep -l testify -- 'tests/fixtures/wiki-v2/go-module/*.go'` nie znalazł importów. Sprawdzić potrzebę próbki zależności Go przed jej usunięciem | 1.12.1 · 2026-08-19 · MIT. OSV dla 1.9.0 dało 0 |
| [FastAPI](https://pypi.org/pypi/fastapi/json) ≥0.100, [Pydantic](https://pypi.org/pypi/pydantic/json) ≥2 i [SQLAlchemy](https://pypi.org/pypi/sqlalchemy/json) ≥2 | Po 1 wpisie w `tests/fixtures/wiki-v2/python-fastapi/pyproject.toml:4–8`. `FastAPI` i `APIRouter` w `tests/fixtures/wiki-v2/python-fastapi/app/main.py:1,4–5` i `tests/fixtures/wiki-v2/python-fastapi/app/routes.py:1,3,6`. Dwa pozostałe wpisy reprezentują metadane, bez potwierdzonego importu w próbce | Odpowiednio 0.170.4 · 2026-12-29, 2.14.4 · 2026-11-19 i 2.1.10 · 2026-12-04. Wszystkie MIT. Dla samych zakresów stan podatności nieustalony |
| Wtyczki Kotlin Multiplatform 1.9.0 i `com.android.application` | Po 1 deklaracji w `tests/fixtures/kotlin-sample/build.gradle.kts:2–3`. Test sprawdza oba pluginy i zależności (`tests/integration/kotlin-wave-2.test.ts:93–104`) | [Kotlin](https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-gradle-plugin/maven-metadata.xml) 2.5.0, [AGP](https://dl.google.com/dl/android/maven2/com/android/tools/build/gradle/maven-metadata.xml) 9.5.3. Apache-2.0. OSV dla `org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.0` zwróciło [GHSA-r937-wjx7-w2jp](https://osv.dev/vulnerability/GHSA-r937-wjx7-w2jp). AGP bez wersji |
| `hilt-android` 2.48, `androidx.compose.ui:ui` 1.5.0, `kotest-runner-junit5` 5.8.0, `kotlin-test` bez wersji | Po 1 wpisie `tests/fixtures/kotlin-sample/build.gradle.kts:12–15`. Przykłady Hilt `tests/fixtures/kotlin-sample/app/src/main/java/com/x/ui/UserViewModel.kt:3,7` i Kotest `tests/fixtures/kotlin-sample/app/src/test/java/com/x/UserSpec.kt:3–6` | Ostatnie stabilne numery z `maven-metadata.xml` w Maven Central i Google Maven to 2.61, 1.13.1, 6.3.0 i 2.5.0. Licencje z POM to Apache-2.0. OSV dało 0 dla trzech wpisów z wersją |

Pozostałe trzy pliki Composer to dwie konfiguracje autoload (`tests/fixtures/php-psr4/composer.json:3–8`, `tests/fixtures/php-services/composer.json:3–7`) oraz celowo niepoprawny JSON (`tests/fixtures/php-malformed-composer/composer.json:1`, `tests/utils/import-graph-php.test.ts:92–97`). Inne przykłady spoza manifestów aplikacji to `pytest.fixture` (`tests/fixtures/python-sample/myapp/tests/conftest.py:3,6`), `drizzle-orm` z `sql` i `sql.join` (`tests/fixtures/outbound-corpus/ops-alert-tick.ts:22,111,145–147,172`, odczyt korpusu w `tests/tools/cross-repo-contract-tools.test.ts:932–949`) i obraz `paketobuildpacks/builder:base` w `tests/fixtures/hono/fly-app/fly.toml:5`. Nazwa `server-only` w `tests/fixtures/outbound-corpus/ops-alert-tick.ts:28–35` jest w komentarzu. Zestawienie nie próbuje instalować każdego przykładowego importu czy polecenia występującego jako tekst analizowany przez narzędzia.

<a id="rust"></a>

## 10. Zależności natywnego modułu Rust

**23 bezpośrednie, 99 zewnętrznych wpisów w Cargo.lock, 98 różnych nazw.** W wariancie podstawowym wszystkie 23 zostają. Wariant z ograniczeniem obsługiwanych celów kompilacji może zmniejszyć liczbę wpisów do **87** w dzisiejszym grafie. Nie zmniejszy zestawu zależności kompilowanych dla pięciu wydawanych platform.

Dwa lokalne pakiety z `Cargo.toml:5–12` dają razem 101 rekordów w Cargo.lock. `codesift-core` ma 18 zależności zwykłych i jedną testową, `codesift-napi` ma trzy zwykłe zewnętrzne, jedną do budowania i jedną lokalną (`crates/codesift-napi/Cargo.toml:13`). Źródłem liczb są `Cargo.lock:43–76` oraz wynik `cargo metadata --locked --offline --format-version 1` — 101 węzłów, 190 krawędzi, bez różnic względem locka. Wśród 99 zewnętrznych wpisów 76 jest wyłącznie pośrednich.

Moduł `.node` trafia do procesu Node, jeśli da się załadować zgodny plik binarny. Kod Rust i TypeScript deklaruje ABI 28 (`crates/codesift-core/src/lib.rs:24`, `src/native/index.ts:22`). Pozostaje też implementacja TypeScript (`src/native/index.ts:2–14,273–293`, `scripts/build-native.mjs:38–43,76–86`). **Rozmiar w bundlu przeglądarkowym nie dotyczy całego aneksu.** Litera W poniżej oznacza gałąź Cargo dla innego celu, niezależną od gramatyk pobieranych w `scripts/download-wasm.ts:48–112`.

### Poprawki przed kolejnym wydaniem

Odpowiedź [OSV QueryBatch](https://google.github.io/osv.dev/post-v1-querybatch/) z 30.12.2026 po 99 zapytaniach o nazwę i wersję w ekosystemie `crates.io` oraz jednym o rewizję Git PHP zawierała **6 identyfikatorów w 4 pakietach**. Cztery wpisy dotyczą podatności, dwa to ostrzeżenia RustSec typu *unsound*. Dopasowanie wersji samo nie potwierdza ekspozycji procesu. Oznaczenia R1–R3 to odrębne propozycje PR-ów. Podany nakład jest szacunkiem łącznym na PR, bez czasu w kolejce CI.

1. **R1 · SQLite · 1–2 dni.** `rusqlite` 0.40.2 włącza `bundled` (`crates/codesift-core/Cargo.toml:12`, `Cargo.lock:537–548`). W archiwum `libsqlite3-sys` 0.38.2 plik `sqlite3/sqlite3.h:149` podaje SQLite 3.53.2. [RUSTSEC-2026-0459 / CVE-2026-119375](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) dotyczy otwierania bazy i WAL, do których miała dostęp mniej zaufana strona. Otwarcie jest w `crates/codesift-core/src/store.rs:121–122`. Nie potwierdzono, kto może dostarczyć takie pliki na poszczególnych instalacjach. Podnieść linię rusqlite do co najmniej 0.41 z `libsqlite3-sys ≥0.39.0` i sprawdzić wybraną wersję w locku. Zachować flagi z `.cargo/config.toml:1–7` i jedną kopię SQLite. Porównać wyniki SQL, błędy, WAL i zapis według `tests/native/sqlite-compat-parity.test.ts:1–12` i `tests/native/write-parity.test.ts:1`.
2. **R2 · JSON i Serde · 0,5–1 dnia.** `serde_json` 1.0.151 (`Cargo.lock:613–624`) podnieść do co najmniej 1.0.157. [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html) dotyczy konwersji z mapy do RawValue, [0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html) parsowania Value z niezaufanego JSON, a [0659](https://rustsec.org/advisories/RUSTSEC-2026-0659.html) kluczy bool. W `crates/codesift-core/src/store.rs:656–668` deserializacja do Value następuje w gałęzi zaczynającej się od `n`, zaś RawValue i mapa z kluczami String powstają bezpośrednio z tekstu. `crates/codesift-core/src/vectors.rs:140,208–209` wczytuje struktury typowane. Te miejsca nie dowodzą osiągalności opisanych przypadków. Razem odświeżyć wycofane `serde`, `serde_core` i `serde_derive` 1.0.229 (`Cargo.lock:583–610`). Porównać zapis pól extras, zgodność liczb i ranking wektorów (`tests/search/native-vectors.test.ts:1–9,28`).
3. **R3 · Tokio i zależności testów · 2–4 godz.** [RUSTSEC-2026-0386](https://rustsec.org/advisories/RUSTSEC-2026-0386.html) dotyczy AsyncFd. Wykryta wersja `tokio` 1.53.2 (`Cargo.lock:707`) ma cechy `default,rt,rt-multi-thread,sync` w grafie wydania, a w kodzie są dwa wywołania spawn_blocking. Podnieść do ≥1.53.3 oraz odświeżyć wycofane `pin-project-lite` 0.2.17 (`Cargo.lock:442`). [RUSTSEC-2026-0486](https://rustsec.org/advisories/RUSTSEC-2026-0486.html) dotyczy xattr w `rustix` 1.1.5. Jest tu tylko przez testowe tempfile (`Cargo.lock:558,674–683`), poza grafem wydań. Podnieść do ≥1.1.6. Zweryfikować równoległe parsowanie i zamykanie procesu oraz testy katalogów tymczasowych.

Przy każdym z tych PR-ów ponowić kontrolę OSV i uruchomić `rt rust` oraz testy zgodności natywnej z wymuszonym modułem. Sposób uruchamiania pokazują `.tf.json:6–10` i `.github/workflows/test.yml:146–166`. Dla tego aneksu sprawdzono graf i metadane. Nie uruchamiano odrębnego zestawu `cargo test`. Wyniki testów Vitest są w sekcji 11.

### Jak czytać tabele Rust

- **R** obejmuje zależności zwykłe backendu, **B** wyłącznie proces budowania, w tym makra proceduralne, **T** testy lub ich zależności platformowe, **W** gałąź SQLite dla WebAssembly. `cargo tree --locked --offline -p codesift-napi --target <cel> --prefix depth --no-dedupe --format '{p} {f}'` z `--edges normal,build` daje po **77** różnych zewnętrznych wersji, z `--edges normal,no-proc-macro` po **58**. Suma zbiorów z pięciu celów to odpowiednio 78 i 59. Cele odpowiadają macierzy `.github/workflows/release.yml:44–51` — aarch64 i x86_64 dla apple-darwin i unknown-linux-gnu oraz x86_64-pc-windows-msvc. To zbiory pakietów w [grafie Cargo](https://doc.rust-lang.org/cargo/commands/cargo-tree.html), bez pomiaru kodu po linkowaniu.
- **Użycia** to linie jawnie odwołujące się do nazwy pakietu w jego odbiorcy, łącznie z importem, re-eksportem i typami. Z 19 śledzonych plików `.rs` wybrano wiersze z `nazwa_crate::`, pomijając komentarze wierszowe. Dla serde uwzględniono też `#[derive(Deserialize)]` i `#[serde(...)]`, dla napi-derive atrybuty `#[napi...]`. Wynik to 354 pary pakiet–wiersz. Ponowne użycia krótkiej nazwy po imporcie nie zwiększają licznika. Konkretne lokalizacje podano dalej.
- **Δ** liczy inne wpisy, które tracą wszystkie ścieżki z dwóch korzeni po odcięciu jednej deklaracji. Liczę na niezmienionym grafie ze wszystkimi platformami, także z zależnościami dev i build. Gwiazdka oznacza, że sam pakiet ma inną ścieżkę w locku. Przykładowo drzewo tree-sitter używa regex i podczas budowy serde_json (`Cargo.lock:722,724`). Krawędź serde_json → serde (`Cargo.lock:621`) pochodzi z warunku `cfg(any())` w archiwum `serde_json-1.0.151/Cargo.toml:160`. Obecność w locku nie zapewnia importu w kodzie.
- Ryzyko opisuje skutki usunięcia. Nakład `0 h` oznacza pozostawienie bez pracy, inne wartości odsyłają do wspólnych PR-ów R1–R3. Ocena zależy od wskazanych miejsc użycia. Rola B przy napi-derive oznacza, że do binarki trafia kod wygenerowany przez makro.

### Wszystkie 23 deklaracje zewnętrzne Rust

| Pakiet i wersja | Odbiorca i linia deklaracji | Użycia | Rola | Decyzja | API i powód | Δ | Ryzyko | Nakład |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `rusqlite@0.40.2` | `crates/codesift-core/Cargo.toml:12` | 21 | R | ZOSTAW | `Connection, prepare_cached, Statement, params!, ValueRef, ffi`. Wspólna kopia SQLite dla zapytań i warstwy N-API chroni blokady plików. Łączenie z drugą kopią w Node grozi utratą zapisu (`crates/codesift-napi/src/sqlite_compat.rs:3–8,24`). Aktualizacja R1. | 19 | wysokie | R1 |
| `serde_json@1.0.151` | `crates/codesift-core/Cargo.toml:15` | 20 | R | ZOSTAW | `from_str, from_slice, to_string, to_writer, RawValue, Value`. Surowe pola extras i zaokrąglanie f64 podlegają umowie z JS (`crates/codesift-core/src/store.rs:637–645`, `crates/codesift-core/Cargo.toml:13–17`). Serde dostarcza interfejsy, tutaj potrzebny jest też format JSON. | 0∗ | wysokie | R2 |
| `serde@1.0.229` † | `crates/codesift-core/Cargo.toml:18` | 4 | R | ZOSTAW | `Deserialize, derive, serde(default)`. Typy VecHeader i Line wyznaczają schemat wejścia. Samo serde_json nie dostarcza tych makr w przestrzeni nazw core (`crates/codesift-core/src/vectors.rs:33–37,86–94`). | 0∗ | wysokie | R2 |
| `crc32fast@1.5.2` | `crates/codesift-core/Cargo.toml:20` | 3 | R | ZOSTAW | `Hasher::new, update, finalize, hash`. Rust sprawdza zgodność z CRC-32 zlib na danych wektorowych. Odesłanie bufora do Node zmieniłoby ścieżkę odczytu (`crates/codesift-core/src/vectors.rs:59,277`). | 0 | wysokie | 0 h |
| `regex@1.13.1` | `crates/codesift-core/Cargo.toml:23` | 6 | R | ZOSTAW | `Regex::new, replace_all, captures_iter, is_match`. Komentarze, wywołania i identyfikatory mają reguły zgodne z JS (`crates/codesift-core/src/bm25.rs:179–194`, `crates/codesift-core/src/callgraph.rs:172–180,225,256`). memchr obsługuje dopasowania dosłowne. | 0∗ | wysokie | 0 h |
| `memchr@2.8.3` | `crates/codesift-core/Cargo.toml:24` | 2 | R | ZOSTAW | `memmem::Finder::new, find, memrchr`. Ponownie wykorzystuje wzorzec przy szukaniu importów i szuka końca wiersza w bajtach. Przed przejściem na iteratory std trzeba zmierzyć BM25 i duży NDJSON. Nadal potrzebny w regex (`crates/codesift-core/src/bm25.rs:449–456`). | 0∗ | średnie | 0 h |
| `tree-sitter@0.26.11` | `crates/codesift-core/Cargo.toml:29` | 17 | R | ZOSTAW | `Language, Node, Parser, Tree, ParseOptions, parse_utf16_le_with_options`. Natywne drzewo, limit czasu i pozycje UTF-16 (`crates/codesift-core/src/extract/mod.rs:156–188`). web-tree-sitter działa w drugiej implementacji porównywanej w `tests/native/extract-parity.test.ts:1–9`. | 1 | wysokie | 0 h |
| `tree-sitter-typescript@0.23.2` | `crates/codesift-core/Cargo.toml:30` | 4 | R | ZOSTAW | `LANGUAGE_TYPESCRIPT, LANGUAGE_TSX`. Gramatyka TypeScript i TSX, także dla analizy importów. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-javascript@0.23.1` | `crates/codesift-core/Cargo.toml:31` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka JavaScript. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-python@0.23.6` | `crates/codesift-core/Cargo.toml:32` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Pythona. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-go@0.25.0` | `crates/codesift-core/Cargo.toml:33` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Go. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-rust@0.24.0` | `crates/codesift-core/Cargo.toml:34` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Rusta. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-kotlin-ng@1.1.0` | `crates/codesift-core/Cargo.toml:35` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Kotlina i skryptów Gradle Kotlin. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-java@0.23.5` | `crates/codesift-core/Cargo.toml:36` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Javy. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-ruby@0.23.1` | `crates/codesift-core/Cargo.toml:37` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka Ruby. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-css@0.25.0` | `crates/codesift-core/Cargo.toml:38` | 1 | R | ZOSTAW | `LANGUAGE`. Gramatyka CSS. Wybór języka w `crates/codesift-core/src/extract/mod.rs:525–535` wymaga tej gramatyki natywnej. | 0 | wysokie | 0 h |
| `tree-sitter-php@0.23.12` | `crates/codesift-core/Cargo.toml:42` | 1 | R | ZOSTAW | `LANGUAGE_PHP`. Gramatyka PHP. Kod Git odpowiada wydaniu WASM 0.23.12 (`crates/codesift-core/Cargo.toml:39–42`). | 0 | wysokie | 0 h |
| `rayon@1.12.0` | `crates/codesift-core/Cargo.toml:43` | 7 | R | ZOSTAW | `ThreadPoolBuilder, install, par_iter, into_par_iter`. Pula ekstrakcji rezerwuje stos 64 MiB dla rekurencji. Iteratory równoległe obsługują m.in. BM25 i graf (`crates/codesift-core/src/extract/mod.rs:488–500,523`, `crates/codesift-core/src/bm25.rs:254`, `crates/codesift-core/src/callgraph.rs:420`). Tokio obsługuje inne zadanie. | 5 | wysokie | 0 h |
| `tempfile@3.27.0` | `crates/codesift-core/Cargo.toml:46` | 8 | T | ZOSTAW | `tempdir, TempDir, NamedTempFile::new`. Izoluje bazy i pliki wektorów w modułach testowych (`crates/codesift-core/src/overlay.rs:223`, `crates/codesift-core/src/store.rs:969`, `crates/codesift-core/src/vectors.rs:623`). Ścieżka z std::env::temp_dir wymagałaby własnej obsługi kolizji i sprzątania. | 7 | średnie | R3 |
| `napi@3.14.2` | `crates/codesift-napi/Cargo.toml:17` | 149 | R | ZOSTAW | `Env, Task, AsyncTask, sys, Error, Result, Uint32Array, Float32Array, ToNapiValue`. Udostępnia obiekty, wywołania asynchroniczne i typy Node-API, m.in. `crates/codesift-napi/src/lib.rs:78–97,406–411`. Makra napi-derive nie zapewniają środowiska wykonawczego. | 14 | wysokie | 0 h |
| `tokio@1.53.2` | `crates/codesift-napi/Cargo.toml:18` | 2 | R | ZOSTAW | `task::spawn_blocking`. Oddziela parsowanie od puli libuv (`crates/codesift-napi/Cargo.toml:14–18`). Odpowiednik napi odczytuje globalny uchwyt środowiska, więc zmiana wymaga testu zamykania procesu. Kopia tokio i tak zostaje. | 0∗ | średnie | R3 |
| `napi-derive@3.6.12` | `crates/codesift-napi/Cargo.toml:19` | 101 | B | ZOSTAW | `#[napi], object, getter, constructor, js_name`. Makra ustalają eksport i nazwy pól dla Node (`crates/codesift-napi/src/lib.rs:34,152,344,406,630–639`). Samo napi nie zastępuje tych deklaracji. | 4 | wysokie | 0 h |
| `napi-build@2.6.0` | `crates/codesift-napi/Cargo.toml:22` | 1 | B | ZOSTAW | `setup`. Konfiguruje linkowanie biblioteki cdylib na danej platformie (`crates/codesift-napi/build.rs:1–5`). Zależność kompilatora napi nie udostępnia nazwy w lokalnym build.rs. | 0∗ | wysokie | 0 h |

Dwie pozorne duplikacje wymagają uwagi. `napi::bindgen_prelude::spawn_blocking` czyta globalny uchwyt środowiska i wywołuje `expect` ([archiwum napi 3.14.2](https://static.crates.io/crates/napi/napi-3.14.2.crate), `napi-3.14.2/src/lib.rs:228–232`, `napi-3.14.2/src/tokio_runtime.rs:1660–1679`). Zastąpienie nim dwóch wywołań nie usuwa Tokio z locka (`Cargo.lock:384`). Natywne gramatyki muszą z kolei dawać wyniki zgodne z ekstraktorami TypeScript (`crates/codesift-core/Cargo.toml:26–42`, `tests/native/extract-parity.test.ts:1–9`). Nie zakładam, że wersje pobrane przez skrypt z nieprzypiętymi nazwami są identyczne z tymi z Cargo (`scripts/download-wasm.ts:73–86,101–110`).

### Miejsca użycia i stan deklaracji Rust

Dane w obu tabelach stanu pochodzą z 98 różnych plików [indeksu crates.io](https://doc.rust-lang.org/cargo/reference/registry-index.html) pobranych 30.12.2026. Link wersji otwiera odpowiedni rekord zbiorczy. Wybrano najpóźniejsze `pubtime` wydania stabilnego bez znacznika wycofania. Znak † oznacza `yanked` przy wersji w locku, co [nie blokuje istniejącego locka](https://doc.rust-lang.org/cargo/commands/cargo-yank.html). Dane licencji i skryptu dotyczą **wersji z locka**. Porównanie SHA-256 archiwów `https://static.crates.io/crates/{nazwa}/{nazwa}-{wersja}.crate` z indeksem i lockiem dało 98/98 zgodnych sum. Jeden pakiet PHP pochodzi z [rewizji Git z 27.02.2025](https://github.com/tree-sitter/tree-sitter-php/commit/f7cf7348737d8cff1b13407a0bfedce02ee7b046) zgodnej z `Cargo.lock:788`. Jego najnowsze wydanie w tabeli dotyczy rejestru, używany kod pochodzi z Git.

W polu „Budowa” podano własny [skrypt kompilacji](https://doc.rust-lang.org/cargo/reference/build-scripts.html) i ewentualne makro proceduralne. Wynik `cargo metadata` po wyłączeniu pakietów lokalnych to 34 pakiety z własnym skryptem i 6 z makrami. Jedna pozycja ma oba. Kreska oznacza brak obu mechanizmów. Skrypty są uruchamiane przy budowaniu właściwego celu. Użytkownik pobierający gotową bibliotekę `.node` nie buduje tych pakietów (`.github/workflows/release.yml:68–72,128–150`). Kolumna OSV podaje końcówki identyfikatorów RustSec z 2026 r. lub 0 dla braku dopasowania w tym odczycie. Sprawdzenie metadanych nie zastępuje przeglądu treści wszystkich skryptów ani osobnego audytu kodu C.

| Nazwa i lock | Linie odwołań w repozytorium | Najnowsze wydanie i data UTC | Licencja | Budowa | OSV |
| --- | --- | --- | --- | --- | --- |
| `rusqlite@0.40.2`<br>`Cargo.lock:537` | `crates/codesift-core/examples/time_find.rs:9, 49`<br>`crates/codesift-core/src/callgraph.rs:351`<br>`crates/codesift-core/src/lib.rs:15`<br>`crates/codesift-core/src/overlay.rs:9, 129, 130, 140, 286, 321`<br>`crates/codesift-core/src/store.rs:25, 26, 94, 95, 97, 422, 486, 522, 574, 858, 890` | [0.44.0](https://index.crates.io/ru/sq/rusqlite) · 2026-12-10 | MIT | – | 0 |
| `serde_json@1.0.151`<br>`Cargo.lock:613` | `crates/codesift-core/src/extract/imports.rs:319, 332, 471, 476`<br>`crates/codesift-core/src/extract/mod.rs:324, 325`<br>`crates/codesift-core/src/overlay.rs:297`<br>`crates/codesift-core/src/store.rs:27, 28, 603, 627, 630, 659, 663, 668, 1112, 1119, 1238`<br>`crates/codesift-core/src/vectors.rs:140, 209` | [1.0.157](https://index.crates.io/se/rd/serde_json) · 2026-12-07 | MIT OR Apache-2.0 | `build.rs` | [0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html), [0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html), [0659](https://rustsec.org/advisories/RUSTSEC-2026-0659.html) |
| `serde@1.0.229` †<br>`Cargo.lock:583` | `crates/codesift-core/src/vectors.rs:20, 33, 86, 92` | [1.0.230](https://index.crates.io/se/rd/serde) · 2026-12-08 | MIT OR Apache-2.0 | `build.rs` | 0 |
| `crc32fast@1.5.2`<br>`Cargo.lock:88` | `crates/codesift-core/src/vectors.rs:46, 197, 794` | [1.5.6](https://index.crates.io/cr/c3/crc32fast) · 2026-11-24 | MIT OR Apache-2.0 | `build.rs` | 0 |
| `regex@1.13.1`<br>`Cargo.lock:498` | `crates/codesift-core/src/bm25.rs:28, 190, 194`<br>`crates/codesift-core/src/callgraph.rs:21`<br>`crates/codesift-core/src/extract/php.rs:11`<br>`crates/codesift-core/src/extract/python.rs:12` | [1.13.2](https://index.crates.io/re/ge/regex) · 2026-11-18 | MIT OR Apache-2.0 | – | 0 |
| `memchr@2.8.3`<br>`Cargo.lock:365` | `crates/codesift-core/src/bm25.rs:26`<br>`crates/codesift-core/src/vectors.rs:307` | [2.8.4](https://index.crates.io/me/mc/memchr) · 2026-12-06 | Unlicense OR MIT | – | 0 |
| `tree-sitter@0.26.11`<br>`Cargo.lock:716` | `crates/codesift-core/src/extract/generic.rs:10, 30`<br>`crates/codesift-core/src/extract/go.rs:9, 21`<br>`crates/codesift-core/src/extract/imports.rs:16`<br>`crates/codesift-core/src/extract/kotlin.rs:12, 26, 27`<br>`crates/codesift-core/src/extract/mod.rs:24`<br>`crates/codesift-core/src/extract/php.rs:12, 32`<br>`crates/codesift-core/src/extract/python.rs:13, 31`<br>`crates/codesift-core/src/extract/rust.rs:10, 22`<br>`crates/codesift-core/src/extract/ts.rs:13, 38` | [0.27.3](https://index.crates.io/tr/ee/tree-sitter) · 2026-12-14 | MIT | `binding_rust/build.rs` | 0 |
| `tree-sitter-typescript@0.23.2`<br>`Cargo.lock:825` | `crates/codesift-core/src/extract/imports.rs:305, 307`<br>`crates/codesift-core/src/extract/ts.rs:39, 40` | [0.23.2](https://index.crates.io/tr/ee/tree-sitter-typescript) · 2024-11-11 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-javascript@0.23.1`<br>`Cargo.lock:760` | `crates/codesift-core/src/extract/ts.rs:41` | [0.25.0](https://index.crates.io/tr/ee/tree-sitter-javascript) · 2025-09-01 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-python@0.23.6`<br>`Cargo.lock:795` | `crates/codesift-core/src/extract/python.rs:31` | [0.25.0](https://index.crates.io/tr/ee/tree-sitter-python) · 2025-09-11 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-go@0.25.0`<br>`Cargo.lock:740` | `crates/codesift-core/src/extract/go.rs:21` | [0.25.0](https://index.crates.io/tr/ee/tree-sitter-go) · 2025-08-29 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-rust@0.24.0`<br>`Cargo.lock:815` | `crates/codesift-core/src/extract/rust.rs:22` | [0.24.2](https://index.crates.io/tr/ee/tree-sitter-rust) · 2026-03-27 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-kotlin-ng@1.1.0`<br>`Cargo.lock:770` | `crates/codesift-core/src/extract/kotlin.rs:27` | [1.2.0](https://index.crates.io/tr/ee/tree-sitter-kotlin-ng) · 2026-12-29 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-java@0.23.5`<br>`Cargo.lock:750` | `crates/codesift-core/src/extract/generic.rs:31` | [0.23.5](https://index.crates.io/tr/ee/tree-sitter-java) · 2024-12-21 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-ruby@0.23.1`<br>`Cargo.lock:805` | `crates/codesift-core/src/extract/generic.rs:32` | [0.23.1](https://index.crates.io/tr/ee/tree-sitter-ruby) · 2024-11-11 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-css@0.25.0`<br>`Cargo.lock:730` | `crates/codesift-core/src/extract/generic.rs:33` | [0.25.0](https://index.crates.io/tr/ee/tree-sitter-css) · 2025-09-28 | MIT | `bindings/rust/build.rs` | 0 |
| `tree-sitter-php@0.23.12`<br>`Cargo.lock:786` | `crates/codesift-core/src/extract/php.rs:32` | [0.26.0](https://index.crates.io/tr/ee/tree-sitter-php) · 2026-12-23 | MIT | `bindings/rust/build.rs` | 0 |
| `rayon@1.12.0`<br>`Cargo.lock:478` | `crates/codesift-core/src/bm25.rs:27`<br>`crates/codesift-core/src/callgraph.rs:20`<br>`crates/codesift-core/src/extract/imports.rs:15`<br>`crates/codesift-core/src/extract/mod.rs:493, 494, 496`<br>`crates/codesift-core/src/vectors.rs:19` | [1.12.0](https://index.crates.io/ra/yo/rayon) · 2026-04-14 | MIT OR Apache-2.0 | – | 0 |
| `tempfile@3.27.0`<br>`Cargo.lock:674` | `crates/codesift-core/src/overlay.rs:243, 244`<br>`crates/codesift-core/src/store.rs:982, 983`<br>`crates/codesift-core/src/vectors.rs:628, 629, 800, 801` | [3.27.0](https://index.crates.io/te/mp/tempfile) · 2026-03-11 | MIT OR Apache-2.0 | – | 0 |
| `napi@3.14.2`<br>`Cargo.lock:371` | `crates/codesift-napi/src/lib.rs:11, 12, 29, 30, 82, 86, 118, 122, 192, 196, 232, 236, 238, 252, 310, 311`, `314, 318, 331, 337, 354, 371, 383, 385, 399, 407, 415, 420, 425, 451, 467, 471`, `488, 496, 509, 511, 513, 520, 569, 581, 583, 603, 605, 622, 684, 687, 690, 709`, `713, 736, 739, 752, 755, 769, 773, 776, 782, 795, 797, 884, 887, 889, 896, 901`, `907, 914, 918, 923, 927, 948, 949, 957, 958, 970, 982, 983, 993, 995, 1033, 1042`, `1067, 1073, 1088, 1097, 1124, 1125, 1152, 1160, 1163, 1177, 1182, 1188, 1194, 1219, 1238, 1244`, `1246, 1263, 1279, 1289, 1301, 1319, 1328, 1331, 1351, 1353, 1356`<br>`crates/codesift-napi/src/sqlite_compat.rs:25, 26, 38, 39, 45, 58, 67, 74, 75, 78, 84, 95, 118, 175, 207, 264`, `274, 280, 291, 303, 339, 389, 395, 407, 432, 438, 444, 451, 515, 527, 543, 569`, `620, 665, 723, 731, 747, 811, 834, 865, 887, 925` | [3.18.0](https://index.crates.io/na/pi/napi) · 2026-12-22 | MIT | `build.rs` | 0 |
| `tokio@1.53.2`<br>`Cargo.lock:707` | `crates/codesift-napi/src/lib.rs:571, 614` | [1.55.1](https://index.crates.io/to/ki/tokio) · 2026-12-27 | MIT | – | [0386](https://rustsec.org/advisories/RUSTSEC-2026-0386.html) |
| `napi-derive@3.6.12`<br>`Cargo.lock:394` | `crates/codesift-napi/src/lib.rs:13, 16, 22, 34, 93, 101, 134, 143, 149, 152, 158, 176, 206, 213, 267, 290`, `303, 342, 344, 353, 361, 370, 377, 398, 406, 414, 419, 424, 433, 443, 450, 530`, `547, 562, 598, 632, 638, 640, 642, 644, 646, 648, 654, 656, 660, 664, 666, 668`, `673, 696, 721, 787, 790, 831, 851, 861, 875, 893, 895, 900, 906, 913, 922, 931`, `937, 945, 954, 963, 981, 990, 1004, 1015, 1105, 1129, 1134, 1174, 1176, 1181, 1187, 1193`, `1205, 1216, 1235, 1262, 1365`<br>`crates/codesift-napi/src/sqlite_compat.rs:27, 153, 162, 172, 174, 263, 268, 273, 279, 290, 302, 347, 856, 858, 880, 919` | [3.9.0](https://index.crates.io/na/pi/napi-derive) · 2026-12-22 | MIT | makro | 0 |
| `napi-build@2.6.0`<br>`Cargo.lock:388` | `crates/codesift-napi/build.rs:4` | [2.8.0](https://index.crates.io/na/pi/napi-build) · 2026-12-22 | MIT | – | 0 |

### Wariant dodatkowy po R1. Graf SQLite dla WebAssembly

Na wydawanych platformach nie pojawia się żaden z 12 wpisów oznaczonych wyłącznie W. Z analizy plików śledzonych przez Git (`git grep -l -F wasm32-unknown-unknown a8bd4a1b --`) wynika 0 dopasowań. W [archiwum rusqlite 0.40.2](https://static.crates.io/crates/rusqlite/rusqlite-0.40.2.crate) w `rusqlite-0.40.2/Cargo.toml:106–112,329–332` domyślna cecha `ffi-sqlite-wasm-rs` włącza bibliotekę dla rodziny wasm i systemu unknown. Wyłączenie całego zestawu domyślnego bez przywrócenia `cache` naruszyłoby pięć użyć `prepare_cached` w `crates/codesift-core/src/store.rs:137,745,856,888,911`.

Po ustaleniu, czy istnieje taki konsument poza repozytorium, osobny PR może pozostawić `rusqlite` z `bundled` oraz `cache`, bez `ffi-sqlite-wasm-rs`. Obecnie odcięcie krawędzi z `Cargo.lock:548` odejmuje **12 wpisów, 11 nazw** i pozostawia **87 wpisów, 87 nazw, 23 deklaracje**. Znika m.in. hashbrown 0.16.1 przez rsqlite-vfs, zostaje 0.17.1 używane przez hashlink i indexmap (`Cargo.lock:279,288,532`). Nie wymuszać jednej wersji na niezgodnych wymaganiach — w archiwach `rsqlite-vfs-0.1.1/Cargo.toml:53–54` występuje 0.16.1, a w `hashlink-0.12.2/Cargo.toml:56–57` 0.17. Wspólne `once_cell` zostaje przez tempfile (`Cargo.lock:681`). Po R1 trzeba ponownie policzyć graf i sprawdzić identyczny zestaw pakietów dla każdego celu wydania przed i po zmianie cech. Szacuję 2–4 godziny i średnie ryzyko utraty obsługi niewydawanego celu. Bez tego sprawdzenia wariant pozostaje poza podstawowym wynikiem.

### Pozostałe 76 wersji z Cargo.lock

<details>
<summary>Rodzice, przykładowe API i stan każdej wersji pośredniej Rust</summary>

Każdy wiersz oznacza zewnętrzną wersję pośrednią. Kolumna „Wymagają” podaje liczbę odbiorców oraz ich nazwy i numery wierszy w `Cargo.lock`. Kolumna „API” wskazuje przykładowe odwołanie w archiwum odbiorcy w wersji określonej w locku. Część tych odwołań zależy od platformy lub flag kompilacji. Licznik odbiorców mierzy krawędzie grafu, bez próby ustalenia liczby wywołań podczas pracy. Δ jest tutaj hipotetycznym wynikiem usunięcia **wszystkich** krawędzi do wpisu, z wyłączeniem jego samego. Nie należy sumować wierszy.

Wspólny powód pozostawienia to przytoczony wymóg po stronie odbiorcy. Biblioteka standardowa innego języka nie spełni wymogu Cargo wydanej paczki. Nie ma tu bezpośredniej deklaracji do skreślenia w CodeSift. Dla wpisów oznaczonych W warunkiem redukcji jest opisane wyżej ograniczenie cech rusqlite. Ryzyko bezpośredniego usunięcia oceniam jako wysokie dla R i B z powodu przerwania budowy wydania, średnie dla T i W z powodu utraty testów lub wsparcia celu. Nakład odnosi się do decyzji o pozostawieniu albo do całego PR-u R1–R3.

| Pakiet i lock | Wymagają · linie locka | API w źródle odbiorcy | Rola | Najnowsze i data UTC | Licencja | Budowa | OSV | Decyzja | Δ | Ryzyko | Nakład |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `aho-corasick@1.1.5`<br>`Cargo.lock:6` | 2 · `regex:503`, `regex-automata:515` | `aho_corasick::automaton::Automaton` · `regex-automata/src/util/prefilter/teddy.rs:110` | R | [1.1.5](https://index.crates.io/ah/o-/aho-corasick) · 2026-08-03 | Unlicense OR MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `bitflags@2.13.2`<br>`Cargo.lock:15` | 3 · `napi:376`, `rusqlite:542`, `rustix:563` | `bitflags::bitflags` · `napi/src/js_values/object_property.rs:6` | R | [2.13.3](https://index.crates.io/bi/tf/bitflags) · 2026-12-29 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `bumpalo@3.20.3`<br>`Cargo.lock:21` | 1 · `wasm-bindgen-macro-support:881` | `bumpalo::Bump::new` · `wasm-bindgen-macro-support/src/encode.rs:62` | W | [3.20.4](https://index.crates.io/bu/mp/bumpalo) · 2026-11-13 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `cc@1.6.0`<br>`Cargo.lock:27` | 13 · `libsqlite3-sys:353`, `sqlite-wasm-rs:650`, `tree-sitter:721`, `tree-sitter-css:735`, `tree-sitter-go:745`, `tree-sitter-java:755`, `tree-sitter-javascript:765`, `tree-sitter-kotlin-ng:775`, `tree-sitter-php:790`, `tree-sitter-python:800`, `tree-sitter-ruby:810`, `tree-sitter-rust:820`, `tree-sitter-typescript:830` | `cc::Build::new` · `libsqlite3-sys/build.rs:150` | B | [1.16.0](https://index.crates.io/2/cc) · 2026-12-25 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 2 | wysokie | 0 h |
| `cfg-if@1.0.5`<br>`Cargo.lock:37` | 5 · `crc32fast:93`, `getrandom:273`, `js-sys:327`, `libloading:343`, `wasm-bindgen:858` | `cfg_if!` · `crc32fast/src/specialized/mod.rs:1` | R | [1.0.5](https://index.crates.io/cf/g-/cfg-if) · 2026-09-16 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `convert_case@0.12.0`<br>`Cargo.lock:79` | 2 · `napi-derive:399`, `napi-derive-backend:413` | `convert_case::Case` · `napi-derive/src/parser/mod.rs:10` | B | [0.12.0](https://index.crates.io/co/nv/convert_case) · 2026-08-27 | MIT | – | 0 | ZOSTAW | 1 | wysokie | 0 h |
| `crossbeam-deque@0.8.8`<br>`Cargo.lock:97` | 1 · `rayon-core:493` | `crossbeam_deque::Injector` · `rayon-core/src/job.rs:3` | R | [0.8.8](https://index.crates.io/cr/os/crossbeam-deque) · 2026-09-05 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 1 | wysokie | 0 h |
| `crossbeam-epoch@0.9.21`<br>`Cargo.lock:107` | 1 · `crossbeam-deque:102` | `Atomic, Owned` · `crossbeam-deque/src/deque.rs:12` | R | [0.9.21](https://index.crates.io/cr/os/crossbeam-epoch) · 2026-09-05 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `crossbeam-utils@0.8.23`<br>`Cargo.lock:116` | 3 · `crossbeam-deque:103`, `crossbeam-epoch:112`, `rayon-core:494` | `Backoff, CachePadded` · `crossbeam-deque/src/deque.rs:13` | R | [0.8.23](https://index.crates.io/cr/os/crossbeam-utils) · 2026-09-05 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `ctor@1.0.13`<br>`Cargo.lock:122` | 2 · `napi:377`, `napi-derive:400` | `pub extern crate ctor` · `napi/src/lib.rs:309` | R | [1.0.15](https://index.crates.io/ct/or/ctor) · 2026-12-16 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `either@1.19.0`<br>`Cargo.lock:128` | 1 · `rayon:483` | `either::Either` · `rayon/src/iter/extend.rs:5` | R | [1.19.0](https://index.crates.io/ei/th/either) · 2026-10-06 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `equivalent@1.0.2`<br>`Cargo.lock:134` | 1 · `indexmap:311` | `equivalent::Equivalent` · `indexmap/src/lib.rs:130` | B | [1.0.3](https://index.crates.io/eq/ui/equivalent) · 2026-10-13 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `errno@0.3.14`<br>`Cargo.lock:140` | 1 · `rustix:564` | `libc_errno::errno` · `rustix/src/backend/libc/io/errno.rs:7` | T | [0.3.15](https://index.crates.io/er/rn/errno) · 2026-11-12 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `fallible-iterator@0.3.0`<br>`Cargo.lock:150` | 1 · `rusqlite:543` | `FallibleIterator` · `rusqlite/src/row.rs:1` | R | [0.3.0](https://index.crates.io/fa/ll/fallible-iterator) · 2023-05-22 | MIT/Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `fallible-streaming-iterator@0.1.9`<br>`Cargo.lock:156` | 1 · `rusqlite:544` | `FallibleStreamingIterator` · `rusqlite/src/row.rs:2` | R | [0.1.9](https://index.crates.io/fa/ll/fallible-streaming-iterator) · 2018-05-02 | MIT/Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `fastrand@2.5.0`<br>`Cargo.lock:162` | 1 · `tempfile:679` | `fastrand::Rng` · `tempfile/src/util.rs:7` | T | [2.5.0](https://index.crates.io/fa/st/fastrand) · 2026-07-19 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `find-msvc-tools@0.1.14`<br>`Cargo.lock:168` | 1 · `cc:32` | `find_msvc_tools::find` · `cc/src/lib.rs:301` | B | [0.1.18](https://index.crates.io/fi/nd/find-msvc-tools) · 2026-12-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `foldhash@0.2.0`<br>`Cargo.lock:174` | 2 · `hashbrown 0.16.1:284`, `hashbrown 0.17.1:293` | `fast::RandomState` · `hashbrown 0.17.1/src/hasher.rs:4` | R | [0.2.0](https://index.crates.io/fo/ld/foldhash) · 2025-08-23 | Zlib | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures@0.3.34`<br>`Cargo.lock:180` | 1 · `napi:378` | `futures::channel::oneshot` · `napi/src/bindgen_runtime/js_values/promise.rs:10` | R | [0.3.34](https://index.crates.io/fu/tu/futures) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 9 | wysokie | 0 h |
| `futures-channel@0.3.34`<br>`Cargo.lock:195` | 2 · `futures:185`, `futures-util:256` | `futures_channel::oneshot` · `futures-util/src/future/future/remote_handle.rs:3` | R | [0.3.34](https://index.crates.io/fu/tu/futures-channel) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-core@0.3.34`<br>`Cargo.lock:205` | 4 · `futures:186`, `futures-channel:200`, `futures-executor:216`, `futures-util:257` | `futures_core::future` · `futures/src/lib.rs:99` | R | [0.3.34](https://index.crates.io/fu/tu/futures-core) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-executor@0.3.34`<br>`Cargo.lock:211` | 1 · `futures:187` | `block_on, LocalPool` · `futures/src/lib.rs:191` | R | [0.3.34](https://index.crates.io/fu/tu/futures-executor) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-io@0.3.34`<br>`Cargo.lock:222` | 2 · `futures:188`, `futures-util:258` | `AsyncBufRead, AsyncRead` · `futures/src/lib.rs:115` | R | [0.3.34](https://index.crates.io/fu/tu/futures-io) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-macro@0.3.34`<br>`Cargo.lock:228` | 1 · `futures-util:259` | `futures_macro::join_internal` · `futures-util/src/async_await/join_mod.rs:84` | B | [0.3.34](https://index.crates.io/fu/tu/futures-macro) · 2026-08-11 | MIT OR Apache-2.0 | makro | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-sink@0.3.34`<br>`Cargo.lock:239` | 3 · `futures:189`, `futures-channel:201`, `futures-util:260` | `futures_sink::Sink` · `futures/src/lib.rs:109` | R | [0.3.34](https://index.crates.io/fu/tu/futures-sink) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-task@0.3.34`<br>`Cargo.lock:245` | 3 · `futures:190`, `futures-executor:217`, `futures-util:261` | `futures_task::ArcWake` · `futures-util/src/task/mod.rs:27` | R | [0.3.34](https://index.crates.io/fu/tu/futures-task) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `futures-util@0.3.34`<br>`Cargo.lock:251` | 2 · `futures:191`, `futures-executor:218` | `futures_util::sink::SinkExt` · `futures/src/lib.rs:111` | R | [0.3.34](https://index.crates.io/fu/tu/futures-util) · 2026-08-11 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 2 | wysokie | 0 h |
| `getrandom@0.4.3`<br>`Cargo.lock:268` | 1 · `tempfile:680` | `getrandom::u64` · `tempfile/src/util.rs:61` | T | [0.4.4](https://index.crates.io/ge/tr/getrandom) · 2026-12-07 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 1 | średnie | 0 h |
| `hashbrown@0.16.1`<br>`Cargo.lock:279` | 1 · `rsqlite-vfs:532` | `hashbrown::HashMap` · `rsqlite-vfs/src/memvfs.rs:40` | W | [0.17.2](https://index.crates.io/ha/sh/hashbrown) · 2026-11-22 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `hashbrown@0.17.1`<br>`Cargo.lock:288` | 2 · `hashlink:302`, `indexmap:312` | `hashbrown::DefaultHashBuilder` · `hashlink/src/lib.rs:20` | R | [0.17.2](https://index.crates.io/ha/sh/hashbrown) · 2026-11-22 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `hashlink@0.12.2`<br>`Cargo.lock:297` | 1 · `rusqlite:545` | `hashlink::LruCache` · `rusqlite/src/cache.rs:5` | R | [0.12.3](https://index.crates.io/ha/sh/hashlink) · 2026-12-09 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `indexmap@2.14.2`<br>`Cargo.lock:306` | 1 · `serde_json:618` | `indexmap::IndexMap` · `serde_json/src/map.rs:26`. `cargo tree --locked -p codesift-napi -i indexmap --edges normal,build` wskazuje `serde_json` jako zależność budowania `tree-sitter`. Przy `--edges normal,no-proc-macro` wynik jest pusty (Linux x64). | B | [2.15.0](https://index.crates.io/in/de/indexmap) · 2026-12-12 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 1 | wysokie | 0 h |
| `itoa@1.0.18`<br>`Cargo.lock:316` | 1 · `serde_json:619` | `itoa::Buffer::new` · `serde_json/src/de.rs:692` | R | [1.0.19](https://index.crates.io/it/oa/itoa) · 2026-11-09 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `js-sys@0.3.106`<br>`Cargo.lock:322` | 1 · `sqlite-wasm-rs:651` | `js_sys::Date` · `sqlite-wasm-rs/src/shim.rs:7` | W | [0.3.108](https://index.crates.io/js/-s/js-sys) · 2026-12-24 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `libc@0.2.190`<br>`Cargo.lock:332` | 4 · `errno:145`, `getrandom:274`, `napi:379`, `rustix:565` | `libc::dladdr` · `napi/src/bindgen_runtime/module_register.rs:1431` | R Unix | [0.2.192](https://index.crates.io/li/bc/libc) · 2026-12-20 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `libloading@0.9.0`<br>`Cargo.lock:338` | 1 · `napi-sys:426` | `libloading::Error` · `napi-sys/src/lib.rs:68` | R | [0.9.1](https://index.crates.io/li/bl/libloading) · 2026-11-13 | ISC | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `libsqlite3-sys@0.38.2`<br>`Cargo.lock:348` | 1 · `rusqlite:546` | `libsqlite3_sys as ffi` · `rusqlite/src/lib.rs:65` | R | [0.41.0](https://index.crates.io/li/bs/libsqlite3-sys) · 2026-12-10 | MIT | `build.rs` | [0459](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) | ZOSTAW | 2 | wysokie | R1 |
| `linux-raw-sys@0.12.1`<br>`Cargo.lock:359` | 1 · `rustix:566` | `linux_raw_sys::general::O_LARGEFILE` · `rustix/src/backend/linux_raw/conv.rs:313` | T | [0.12.1](https://index.crates.io/li/nu/linux-raw-sys) · 2025-12-23 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `napi-derive-backend@6.1.5`<br>`Cargo.lock:408` | 1 · `napi-derive:401` | `BindgenResult, TryToTokens` · `napi-derive/src/expand/napi.rs:3` | B | [9.0.0](https://index.crates.io/na/pi/napi-derive-backend) · 2026-12-07 | MIT | – | 0 | ZOSTAW | 1 | wysokie | 0 h |
| `napi-sys@3.4.0`<br>`Cargo.lock:421` | 1 · `napi:381` | `Status::napi_no_external_buffers_allowed` · `napi/src/bindgen_runtime/js_values/arraybuffer.rs:184` | R | [3.4.1](https://index.crates.io/na/pi/napi-sys) · 2026-10-22 | MIT | `build.rs` | 0 | ZOSTAW | 1 | wysokie | 0 h |
| `nohash-hasher@0.2.0`<br>`Cargo.lock:430` | 1 · `napi:382` | `nohash_hasher::NoHashHasher` · `napi/src/bindgen_runtime/js_values/value_ref.rs:8` | R | [0.2.0](https://index.crates.io/no/ha/nohash-hasher) · 2020-02-17 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `once_cell@1.21.4`<br>`Cargo.lock:436` | 2 · `tempfile:681`, `wasm-bindgen:859` | `once_cell::sync::OnceCell` · `tempfile/src/env.rs:8` | T/W | [1.21.4](https://index.crates.io/on/ce/once_cell) · 2026-03-12 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `pin-project-lite@0.2.17` †<br>`Cargo.lock:442` | 2 · `futures-util:263`, `tokio:712` | `pin_project_lite::pin_project` · `futures-util/src/abortable.rs:9` | R | [0.2.19](https://index.crates.io/pi/n-/pin-project-lite) · 2026-12-02 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | wysokie | R3 |
| `pkg-config@0.3.34`<br>`Cargo.lock:448` | 1 · `libsqlite3-sys:354` | `pkg_config::Config::new` · `libsqlite3-sys/build.rs:473` | B | [0.3.34](https://index.crates.io/pk/g-/pkg-config) · 2026-08-14 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `proc-macro2@1.0.107`<br>`Cargo.lock:454` | 8 · `futures-macro:233`, `napi-derive:402`, `napi-derive-backend:414`, `quote:468`, `serde_derive:607`, `syn:668`, `thiserror-impl:701`, `wasm-bindgen-macro-support:882` | `proc_macro2::TokenStream` · `napi-derive-backend/src/lib.rs:7` | B | [1.0.113](https://index.crates.io/pr/oc/proc-macro2) · 2026-12-27 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `quote@1.0.47`<br>`Cargo.lock:463` | 8 · `futures-macro:234`, `napi-derive:403`, `napi-derive-backend:415`, `serde_derive:608`, `syn:669`, `thiserror-impl:702`, `wasm-bindgen-macro:871`, `wasm-bindgen-macro-support:883` | `quote::quote` · `serde_derive/src/de/enum_.rs:12` | B | [1.0.47](https://index.crates.io/qu/ot/quote) · 2026-07-19 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `r-efi@6.0.0`<br>`Cargo.lock:472` | 1 · `getrandom:275` | `r_efi::efi::BY_PROTOCOL` · `getrandom/src/backends/efi_rng.rs:34` | T | [7.2.0](https://index.crates.io/r-/ef/r-efi) · 2026-11-13 | MIT OR Apache-2.0 OR LGPL-2.1-or-later | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `rayon-core@1.13.0`<br>`Cargo.lock:488` | 1 · `rayon:484` | `rayon_core::FnContext` · `rayon/src/lib.rs:112` | R | [1.13.0](https://index.crates.io/ra/yo/rayon-core) · 2025-08-12 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 3 | wysokie | 0 h |
| `regex-automata@0.4.18`<br>`Cargo.lock:510` | 1 · `regex:505` | `regex_automata::meta` · `regex/src/error.rs:3` | R | [0.4.19](https://index.crates.io/re/ge/regex-automata) · 2026-11-18 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `regex-syntax@0.8.11`<br>`Cargo.lock:521` | 3 · `regex:506`, `regex-automata:517`, `tree-sitter:723` | `regex_syntax::hir::Hir` · `regex-automata/src/meta/literal.rs:3` | R | [0.8.12](https://index.crates.io/re/ge/regex-syntax) · 2026-11-18 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `rsqlite-vfs@0.1.1`<br>`Cargo.lock:527` | 1 · `sqlite-wasm-rs:652` | `rsqlite_vfs::ffi` · `sqlite-wasm-rs/src/lib.rs:26` | W | [0.2.0](https://index.crates.io/rs/ql/rsqlite-vfs) · 2026-09-20 | MIT | – | 0 | ZOSTAW | 3 | średnie | 0 h |
| `rustc-hash@2.1.3`<br>`Cargo.lock:552` | 1 · `napi:383` | `rustc_hash::FxBuildHasher` · `napi/src/bindgen_runtime/module_register.rs:19` | R | [2.1.5](https://index.crates.io/ru/st/rustc-hash) · 2026-12-15 | Apache-2.0 OR MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `rustix@1.1.5`<br>`Cargo.lock:558` | 1 · `tempfile:682` | `fs::fstat` · `tempfile/src/file/imp/unix.rs:83` | T | [1.1.7](https://index.crates.io/ru/st/rustix) · 2026-12-22 | Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | `build.rs` | [0486](https://rustsec.org/advisories/RUSTSEC-2026-0486.html) | ZOSTAW | 2 | średnie | R3 |
| `rustversion@1.0.23`<br>`Cargo.lock:571` | 1 · `wasm-bindgen:860` | `rustversion::cfg!` · `wasm-bindgen/build.rs:24` | W | [1.0.23](https://index.crates.io/ru/st/rustversion) · 2026-07-07 | MIT OR Apache-2.0 | `build/build.rs` + makro | 0 | ZOSTAW | 0 | średnie | 0 h |
| `semver@1.0.28`<br>`Cargo.lock:577` | 1 · `napi-derive-backend:416` | `pub use semver` · `napi-derive-backend/src/lib.rs:21` | B | [1.0.28](https://index.crates.io/se/mv/semver) · 2026-04-04 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `serde_core@1.0.229` †<br>`Cargo.lock:593` | 2 · `serde:588`, `serde_json:622` | `serde_core::forward_to_deserialize_any!` · `serde/src/private/de.rs:52` | R | [1.0.230](https://index.crates.io/se/rd/serde_core) · 2026-12-08 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | wysokie | R2 |
| `serde_derive@1.0.229` †<br>`Cargo.lock:602` | 2 · `serde:589`, `serde_core:598` | `Deserialize, Serialize` · `serde/src/lib.rs:279` | B | [1.0.230](https://index.crates.io/se/rd/serde_derive) · 2026-12-08 | MIT OR Apache-2.0 | makro | 0 | ZOSTAW | 0 | wysokie | R2 |
| `shlex@2.0.1`<br>`Cargo.lock:627` | 1 · `cc:33` | `shlex::Shlex` · `cc/src/lib.rs:261` | B | [2.0.1](https://index.crates.io/sh/le/shlex) · 2026-05-17 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `slab@0.4.12`<br>`Cargo.lock:633` | 1 · `futures-util:264` | `slab::Slab` · `futures-util/src/future/future/shared.rs:12` | R | [0.4.12](https://index.crates.io/sl/ab/slab) · 2026-01-31 | MIT | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `smallvec@1.16.2`<br>`Cargo.lock:639` | 1 · `rusqlite:547` | `smallvec, SmallVec` · `rusqlite/src/util/small_cstr.rs:1` | R | [2.0.0](https://index.crates.io/sm/al/smallvec) · 2026-12-25 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `sqlite-wasm-rs@0.5.5`<br>`Cargo.lock:645` | 1 · `rusqlite:548` | `sqlite_wasm_rs as ffi` · `rusqlite/src/lib.rs:71` | W | [0.7.1](https://index.crates.io/sq/li/sqlite-wasm-rs) · 2026-12-17 | MIT | `build.rs` | 0 | ZOSTAW | 11 | średnie | 0 h |
| `streaming-iterator@0.1.9`<br>`Cargo.lock:657` | 1 · `tree-sitter:725` | `StreamingIterator, StreamingIteratorMut` · `tree-sitter/binding_rust/lib.rs:30` | R | [0.1.9](https://index.crates.io/st/re/streaming-iterator) · 2023-01-06 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `syn@3.0.6`<br>`Cargo.lock:663` | 6 · `futures-macro:235`, `napi-derive:404`, `napi-derive-backend:417`, `serde_derive:609`, `thiserror-impl:703`, `wasm-bindgen-macro-support:884` | `syn::fold::Fold` · `napi-derive/src/lib.rs:17` | B | [3.0.12](https://index.crates.io/3/s/syn) · 2026-12-28 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `thiserror@2.0.21`<br>`Cargo.lock:687` | 1 · `rsqlite-vfs:533` | `thiserror::Error` · `rsqlite-vfs/src/lib.rs:307` | W | [2.0.27](https://index.crates.io/th/is/thiserror) · 2026-12-28 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 1 | średnie | 0 h |
| `thiserror-impl@2.0.21`<br>`Cargo.lock:696` | 1 · `thiserror:692` | `pub use thiserror_impl::*` · `thiserror/src/lib.rs:287` | W | [2.0.27](https://index.crates.io/th/is/thiserror-impl) · 2026-12-28 | MIT OR Apache-2.0 | makro | 0 | ZOSTAW | 0 | średnie | 0 h |
| `tree-sitter-language@0.1.9`<br>`Cargo.lock:780` | 11 · `tree-sitter:726`, `tree-sitter-css:736`, `tree-sitter-go:746`, `tree-sitter-java:756`, `tree-sitter-javascript:766`, `tree-sitter-kotlin-ng:776`, `tree-sitter-php:791`, `tree-sitter-python:801`, `tree-sitter-ruby:811`, `tree-sitter-rust:821`, `tree-sitter-typescript:831` | `tree_sitter_language::LanguageFn` · `tree-sitter/binding_rust/lib.rs:31` | R | [0.1.9](https://index.crates.io/tr/ee/tree-sitter-language) · 2026-10-08 | MIT | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `unicode-ident@1.0.26`<br>`Cargo.lock:835` | 3 · `proc-macro2:459`, `syn:670`, `wasm-bindgen-shared:894` | `unicode_ident::is_xid_start` · `proc-macro2/src/fallback.rs:842` | B | [1.0.27](https://index.crates.io/un/ic/unicode-ident) · 2026-10-12 | (MIT OR Apache-2.0) AND Unicode-3.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `unicode-segmentation@1.13.3`<br>`Cargo.lock:841` | 1 · `convert_case:84` | `unicode_segmentation::UnicodeSegmentation` · `convert_case/src/boundary.rs:1` | B | [1.14.0](https://index.crates.io/un/ic/unicode-segmentation) · 2026-12-08 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `vcpkg@0.2.15`<br>`Cargo.lock:847` | 1 · `libsqlite3-sys:355` | `vcpkg::Config::new` · `libsqlite3-sys/build.rs:514` | B | [0.2.15](https://index.crates.io/vc/pk/vcpkg) · 2021-06-19 | MIT/Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `wasm-bindgen@0.2.129`<br>`Cargo.lock:853` | 2 · `js-sys:328`, `sqlite-wasm-rs:653` | `wasm_bindgen::JsError` · `js-sys/src/lib.rs:56` | W | [0.2.131](https://index.crates.io/wa/sm/wasm-bindgen) · 2026-12-24 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 5 | średnie | 0 h |
| `wasm-bindgen-macro@0.2.129`<br>`Cargo.lock:866` | 1 · `wasm-bindgen:861` | `wasm_bindgen_macro::wasm_bindgen` · `wasm-bindgen/src/lib.rs:136` | W | [0.2.131](https://index.crates.io/wa/sm/wasm-bindgen-macro) · 2026-12-24 | MIT OR Apache-2.0 | makro | 0 | ZOSTAW | 2 | średnie | 0 h |
| `wasm-bindgen-macro-support@0.2.129`<br>`Cargo.lock:876` | 1 · `wasm-bindgen-macro:872` | `wasm_bindgen_macro_support::expand` · `wasm-bindgen-macro/src/lib.rs:11` | W | [0.2.131](https://index.crates.io/wa/sm/wasm-bindgen-macro-support) · 2026-12-24 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 1 | średnie | 0 h |
| `wasm-bindgen-shared@0.2.129`<br>`Cargo.lock:889` | 2 · `wasm-bindgen:862`, `wasm-bindgen-macro-support:885` | `wasm_bindgen_shared::tys::FUNCTION` · `wasm-bindgen/src/rt/mod.rs:20` | W | [0.2.131](https://index.crates.io/wa/sm/wasm-bindgen-shared) · 2026-12-24 | MIT OR Apache-2.0 | `build.rs` | 0 | ZOSTAW | 0 | średnie | 0 h |
| `windows-link@0.2.1`<br>`Cargo.lock:898` | 2 · `libloading:344`, `windows-sys:909` | `windows_link::link!` · `libloading/src/os/windows/mod.rs:8` | R Win | [0.101.0](https://index.crates.io/wi/nd/windows-link) · 2026-11-30 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | wysokie | 0 h |
| `windows-sys@0.61.2`<br>`Cargo.lock:904` | 3 · `errno:146`, `rustix:567`, `tempfile:683` | `windows_sys::Win32::Foundation` · `errno/src/windows.rs:18` | T | [0.101.0](https://index.crates.io/wi/nd/windows-sys) · 2026-11-30 | MIT OR Apache-2.0 | – | 0 | ZOSTAW | 0 | średnie | 0 h |
| `zmij@1.0.23`<br>`Cargo.lock:913` | 1 · `serde_json:623` | `zmij::Buffer::new` · `serde_json/src/error.rs:474` | R | [1.0.23](https://index.crates.io/zm/ij/zmij) · 2026-07-13 | MIT | `build.rs` | 0 | ZOSTAW | 0 | wysokie | 0 h |

</details>

**Kontrola pokrycia Rust.** Połączenie dwóch manifestów z `cargo metadata --locked --offline --format-version 1` po parze odbiorca–nazwa dało 23/23 zewnętrznych deklaracji. Porównanie z `Cargo.lock` po nazwie, wersji i źródle dało 99/99 wpisów zewnętrznych, 0 brakujących i 0 nieosiągalnych. Licznik obejmuje dwie wersje hashbrown i jedną rewizję Git. Oba pakiety lokalne zostały wyłączone.

<a id="metoda"></a>

## 11. Metoda, weryfikacja i ograniczenia

### Jak przeliczyć graf

1. `git ls-files -z` zwróciło 2 254 ścieżki bazowego commita. Z `package.json` i plików kończących się `/package.json` odczytałem wszystkie cztery sekcje zależności i obie sekcje polityk. Wartości `overrides` rozwinąłem do liści. Porównanie czterech sekcji głównego manifestu z `packages[""]` dało 0 różnic. `npm ls --package-lock-only --all --ignore-scripts --json` zwrócił 30 pozycji pierwszego poziomu i kod 0.
2. `@npmcli/arborist@9.9.1` z npm 11.19.1, `loadVirtual()` na `package-lock.json` v3, dał 380 węzłów z korzeniem, **527 rozwiązanych krawędzi** (353 zwykłe, 140 opcjonalnych, 9 dev, 12 obowiązkowych peerów i 13 opcjonalnych peerów), 0 nieprawidłowych. Pozostałe 27 odwołań bez celu to wyłącznie opcjonalne peery. [npm ich sam nie instaluje](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#peerdependenciesmeta), więc nie są samodzielnym powodem utrzymania węzła. `os`, `cpu` lub `libc` ograniczają 123 wpisy. Wynik wieloplatformowy nie jest pomiarem zawartości lokalnego `node_modules`.
3. Przeszedłem od korzenia po 514 krawędziach podtrzymujących instalację, pomijając tylko `peerOptional`. Przy produkcji pomijam też `dev`. Graf wymagany dodatkowo pomija `optional`. Po odcięciu jednej deklaracji ponawiam przejście. Z różnicy zbiorów lokalizacji usuwam sam rozpatrywany pakiet. Dzięki temu np. `picomatch` i `detect-libc` nie wchodzą do 15 pośrednich przy `@parcel/watcher`. Wariant łączny to jedno przejście po wszystkich cięciach, bez dodawania kolumn.
4. Niezależny odczyt w Pythonie rozwiązał każde żądanie po nazwie w najbliższym `node_modules` i kolejno u przodków, aż do korzenia. Porównanie obu metod dało **30/30 zgodnych różnic** (pełny graf i produkcja), 379/379 pozycji i 527/527 odwołań z poprawną linią. Pomiar wrażliwości polegający na uznaniu nawet opcjonalnych peerów za wystarczające do zatrzymania pakietu zmienia wyłączne Δ pośrednie przy `@anthropic-ai/sdk` z 7 na 6, `@huggingface/transformers` z 68 na 0, `tsx` z 27 na 0 oraz `@vitest/coverage-v8` z 11 na 0. Przy `yaml` sam pakiet mógłby pozostać, Δ pośrednie nadal wynosi 0. **Nie zmienia to rekomendowanych redukcji.**
5. Dla `@modelcontextprotocol/sdk` pełne usunięcie odcięłoby pakiet i 81 kolejnych wpisów. **Nie rekomenduję pełnego usunięcia**. W samym grafie poza dev odcięcie dotyczy SDK, 85 pozycji z aneksu oraz `ajv`. Ten ostatni pozostaje bezpośrednią zależnością testów (`package-lock.json:39,1537`). Stąd 87 poza dev i 0 w pełnym lockfile dla PR 2. Podobnie `@types/node` jest narzędziem typowania, ale pozostaje obecne przez `protobufjs` w gałęzi opcjonalnej (`package-lock.json:4810`).

<details>
<summary>Odtworzenie liczb npm bez zapisu plików projektu</summary>

Uruchomić z katalogu wersji bazowej, z npm 11.19.1. Pierwsza część czyta tylko dane lokalne. Drugie polecenie pobiera publiczne metadane i oblicza drzewo dla wersji wydanej, więc przy innym stanie rejestru wynik może być inny. Zakładam, że `command -v npm` wskazuje na `npm-cli.js` albo dowiązanie do niego. Przy menedżerze wersji z własnym programem uruchamiającym należy podać w `NPM_BIN` bezpośrednią ścieżkę do `npm-cli.js`.

```sh
NPM_BIN="${NPM_BIN:-$(command -v npm)}" node --input-type=commonjs <<'JS'
const fromNpm = require('node:module').createRequire(require('node:fs').realpathSync(process.env.NPM_BIN))
const Arb = fromNpm('@npmcli/arborist')
const tree = new Arb({ path: process.cwd(), ignoreScripts: true })
function walk(root, excluded = [], prod = false, required = false) {
  const seen = new Set([root])
  for (const parent of seen) {
    for (const edge of parent.edgesOut.values()) {
      if (!edge.to || edge.type === 'peerOptional') continue
      if (prod && edge.type === 'dev') continue
      if (required && edge.type === 'optional') continue
      if (parent === root && excluded.includes(edge.name)) continue
      seen.add(edge.to)
    }
  }
  seen.delete(root)
  return seen
}
tree.loadVirtual().then(root => {
  const full = walk(root)
  for (const [name, edge] of root.edgesOut) {
    const after = walk(root, [name])
    console.log(name, 'pośrednie', full.size - after.size - Number(!after.has(edge.to)),
                'pozostaje', after.has(edge.to))
  }
  const cut = ['voyageai', 'ignore', '@types/pg', '@modelcontextprotocol/core']
  const runtime = [...cut, '@modelcontextprotocol/sdk']
  for (const [kind, prod, req] of [['pełny', false, false], ['prod', true, false],
                                   ['wymagany', true, true]]) {
    for (const remove of [[], prod ? runtime : cut]) {
      const nodes = walk(root, remove, prod, req)
      console.log(kind, nodes.size, new Set([...nodes].map(x => x.name)).size)
    }
  }
})
JS
```

Wynik dwóch ostatnich kolumn w kolejności „teraz, po redukcji” to `pełny 379 376 → 372 369`, `prod 247 244 → 154 153` i `wymagany 135 133 → 44 44`.

```sh
NPM_BIN="${NPM_BIN:-$(command -v npm)}"
export NPM_BIN
(
  tmp="$(mktemp -d)" || exit 1
  trap 'rmdir "$tmp"' EXIT
  cd "$tmp" || exit 1
  node --input-type=commonjs <<'JS'
const fromNpm = require('node:module').createRequire(require('node:fs').realpathSync(process.env.NPM_BIN))
const Arb = fromNpm('@npmcli/arborist')
const arb = new Arb({path: process.cwd(), save: false, packageLock: false,
  ignoreScripts: true, audit: false, registry: 'https://registry.npmjs.org/'})
arb.buildIdealTree({add: ['codesift-mcp@0.26.16']}).then(tree => {
  const kept = [...tree.inventory.values()].filter(x =>
    !x.isRoot && x.location.startsWith('node_modules/'))
  console.log(kept.length)
  for (const p of kept) console.log(p.location, p.version)
})
JS
)
```

</details>

### Weryfikacja użycia

- `git ls-files` i `createSourceFile` z TypeScript 5.9.3 jako zewnętrzny czytnik składni dały 1 493 pliki (1 407 TS, 63 TSX, 15 MJS, 8 JS), 0 diagnostyk składniowych. Sprawdziłem ścieżki względne, importy z podmodułów, rozdzielenie typów, zmienne, `createRequire`, `vi.mock/doMock`, aliasy i stringi. Osobna kontrola objęła skrypty npm i powłoki, konfiguracje, cztery pliki Astro w danych, hooki, `.tf.json`, oba workflow i Dockerfile. Wynik `git ls-files '*.html' '*.tsx' '*.astro' '*.jsx' '*.vue' '*.css'` poza `tests/fixtures` to 0. Kontrola generatorów HTML i CDN wykryła [Lens](#poza).
- Z 722 plików TS pod `src/` statycznie osiągalne było 694 po odjęciu jawnych importów samych typów. Punktami wejścia były `server.ts`, `cli.ts`, `postinstall.ts`, `install-check.ts`, `parser/parse-worker.ts` oraz `cli/index-child.ts` i `cli/embed-child.ts` względem `src/`. W zbiorze znajdowały się wszystkie moduły z rozpoznanymi zewnętrznymi importami innymi niż jawne importy typów i loader Transformers. To górne przybliżenie, obejmuje też gałęzie warunkowe. Sprawdzono 266 lokalnych deklaracji reeksportu i 0 zewnętrznych reeksportów w `src/`. Poza danymi testowymi jedyną znalezioną nazwą npm spoza listy 30 była opcjonalna zależność pośrednia `onnxruntime-node` sprawdzana w teście z sekcji 7.
- Niezależnie sprawdzono opublikowany tarball po potwierdzeniu SHA-512. Wyszukiwanie form `from`, `import`, `require`, `req`, `resolve` i referencji typów z dosłowną nazwą w 722 plikach JS, 722 plikach deklaracji i pliku MJS dało 0 dla `ignore`, `voyageai`, `@types/pg`, `@modelcontextprotocol/core` i `@modelcontextprotocol/sdk`. Kontrole dodatnie to m.in. `@modelcontextprotocol/server` w 4 liniach JS i 5 liniach deklaracji oraz `@modelcontextprotocol/node` w 1 linii JS. Wyszukiwanie literałów samo pomija `pg` i Transformers, dlatego jest dodatkowym sprawdzeniem po analizie zmiennych.
- Dla każdego wpisu lockfile npm pobrano `time`, `dist-tags` i metadane wersji z rejestru. Wersje z lockfile sprawdzono przez [npm audit](https://docs.npmjs.com/cli/v11/commands/npm-audit/) i [OSV QueryBatch](https://google.github.io/osv.dev/post-v1-querybatch/) w partiach do 100 par `npm/nazwa/wersja`, z odczytem powiązanych identyfikatorów. Wynik `npm outdated --package-lock-only` w drzewie bez `node_modules` pomijał wersję `current`. Źródłem wersji bieżących jest lockfile. Dla 125 archiwów rodziców przeglądano statyczne odniesienia w plikach źródłowych oraz dystrybucyjnych, bez uruchamiania pobranego kodu. Bezpośrednie nazwy w poleceniach i komponenty dostarczane osobno sprawdzano dodatkowo.
- `git log --no-merges --since=2026-06-30 --name-only -- package.json package-lock.json` zawierał 96 commitów, z czego 64 zmieniały oba pliki, 14 tylko manifest i 18 tylko lockfile. To argument za sprawdzaniem obu plików oraz opublikowanej paczki. Nie oceniam poprawności historycznych wydań na podstawie liczby commitów.

### Testy kontrolne na audytowanym SHA

Na farmie `rt --light --full bash -c …` uruchomiono `npx --no-install tsc --noEmit --listFiles`, następnie wariant `--types node,picomatch` oraz `npx --no-install vitest run` dla 22 plików. Filtr `awk` policzył odczytane deklaracje `@types`. Kod wyjścia obu kompilacji i procesu na farmie wyniósł 0. Poniżej wynik polecenia.

```text
Version 7.0.2
TYPESDEFAULT node=83 pg=0 picomatch=5
TSC_NO_EMIT_OK
TYPESEXPLICIT node=83 pg=0 picomatch=5
TSC_EXPLICIT_PASS
 Test Files  22 passed (22)
      Tests  372 passed | 1 skipped (373)
   Duration  14.27s (tests 82%, transform 9%, import 8%, setup 1%)
```

Pominięcie dotyczy `tests/tools/worktree-seed.test.ts`. W tym pliku jest pojedynczy wariant dla SQLite bez zapisu przez overlay (`tests/tools/worktree-seed.test.ts:647–649`). Pozostałe warunki pominięcia dotyczą grup liczących 14 i 2 testy (`tests/tools/worktree-seed.test.ts:26,753,757,797`). Wynik dotyczy stanu **przed zmianami**. Nie jest dowodem wykonania testów na uszczuplonej instalacji.

<details>
<summary>Lista 22 uruchomionych plików Vitest</summary>

```sh
rt --light npx --no-install vitest run \
  tests/utils/walk-gitignore.test.ts \
  tests/tools/index-gitignore.test.ts \
  tests/search/openai-compatible-provider.test.ts \
  tests/search/optional-transformers.test.ts \
  tests/tools/pg-introspect-tools.test.ts \
  tests/tools/journal/llm-client.test.ts \
  tests/server/http-session-cwd.test.ts \
  tests/server/per-client-tool-list.test.ts \
  tests/server/unusable-cwd-roots.test.ts \
  tests/server/worktree-progress.test.ts \
  tests/tools/register/tool-annotations.test.ts \
  tests/tools/register/wrapper-wiring.test.ts \
  tests/tools/wiki-manifest.test.ts \
  tests/storage/workspace-resolver.test.ts \
  tests/integration/astro-fixture.smoke.test.ts \
  tests/parser/hono-extractor.test.ts \
  tests/tools/lens-tools.test.ts \
  tests/integration/tool-wrappers-smoke.test.ts \
  tests/tools/astro-tool-registration.test.ts \
  tests/tools/framework-auto-enable.test.ts \
  tests/tools/register-tools-language-gate.test.ts \
  tests/tools/worktree-seed.test.ts
```

</details>

<a id="proby"></a>

### Próby zastąpienia istniejącym rozwiązaniem

Wynik `rt --light --full node -e …` na Node v24.24.0 z wersjami `yaml 2.9.0`, `js-yaml 4.3.2` i `picomatch 4.0.7`, exit 0. Dla globów porównanie miało postać `picomatch(pattern, opts)(file)` i `path.matchesGlob(file, pattern)`. Przy YAML porównałem wartości po `JSON.stringify` dla `yaml.parse(text)`, `jsYaml.load(text)` i `jsYaml.load(text, {schema: jsYaml.CORE_SCHEMA})`.

| Próba | Obecne API | Alternatywa | Konsekwencja |
|---|---|---|---|
| `src/lib/test.ts`, `*.ts`, `matchBase:true` | true | false | Pominięcie głębiej położonego pliku, `src/utils/glob.ts:48–52`. |
| `.work/demo.ts`, `**/*.ts`, `dot:true` | true | false | Pominięcie katalogu zaczynającego się kropką, `src/utils/walk/filters.ts:59`. |
| `src/.x.ts`, `src/**/*.ts`, `dot:true` | true | false | Pominięcie pliku ukrytego. |
| `src/test.js`, `src/*.{ts,js}` | true | true | Dodatnia kontrola dopasowania klamrowego. |
| `date: 2026-12-30` | `"2026-12-30"` | Domyślnie `"2026-12-30T00:00:00.000Z"`, CORE zachowuje tekst | Zmiana typu lub formatu danych z frontmatter. |
| `base: &base {x: 1}` i w następnej linii `row: {<<: *base, y: 2}` | pole `<<` w `row` | Domyślnie `row.x = 1`, CORE zachowuje pole `<<` | Inny kształt obiektu. |
| Pusty dokument | `null` | `undefined` w obu odmianach | Wymaga sprawdzenia obsługi braku danych w obu miejscach. |

`js-yaml` jest już wymagane przez `@manypkg/tools` (`package-lock.json:1495,3848`). Przejście na nie wymagałoby jawnej deklaracji w projekcie zamiast polegania na fizycznym położeniu zależności pośredniej. W pozostałych 5 z 8 prób YAML wyniki zgadzały się dla powtórzonego klucza (błąd), `yes`, tablicy, `0o755` i tekstu Unicode. Przed zmianą trzeba porównać również błędy, duże pliki, aliasy i schematy danych w `src/tools/astro-content-collections/schema.ts:86–100,127` oraz `scripts/journal-retrieval-benchmark.ts:32–39`. To co najwyżej jedna wersja mniej w aktualnym lockfile, bez spadku liczby deklaracji. Przy globach pozostają inni konsumenci `picomatch`, m.in. `@parcel/watcher` i `tinyglobby` (wiersz `picomatch` w głównym manifeście oraz wynik `loadVirtual().inventory`). Obie zamiany pozostają poza planem.

### Czego nie udało się potwierdzić

- Nie modyfikowałem manifestów, lockfile ani kodu. Dla scenariusza po redukcji nie było fizycznej instalacji, uruchomienia procesu ani testów. Przeliczenie nie przewiduje nowych publikacji, innego ułożenia paczek przez npm ani pominięcia opcjonalnych binariów na konkretnym hoście.
- Nie weryfikowałem wszystkich kombinacji systemu, CPU, GPU i wersji Node, instalacji globalnej ani całego przebiegu `postinstall` na komputerze odbiorcy. Nie wysyłano żądań do płatnych dostawców modeli ani do bazy użytkownika. Testy z atrapami nie potwierdzają pełnego zachowania SDK w sieci.
- Zweryfikowano znane wpisy npm, OSV i RustSec dla wskazanych wersji. Nie potwierdzono wykorzystywalności każdego zgłoszenia, bezpieczeństwa niezgłoszonych ścieżek, zgodności prawnej wszystkich licencji ani pełnego łańcucha pochodzenia binariów i modeli. Próbki bez lockfile i narzędzia z PATH mają ograniczenia opisane w ich tabelach.
- Konkretne użycie funkcji w kodzie obcych paczek udało się ustalić tylko częściowo. W przypadku `@babel/runtime` pod `json-schema-to-ts` i `platform` pod `onnxruntime-web` potwierdzono deklarację. Nie zidentyfikowano aktywnego wywołania w paczce. Dla wariantów platformowych potwierdzono mechanizm wyboru, bez wykonywania każdego binarium.
- Wyszukiwanie statyczne nie dowodzi braku zewnętrznych czytelników ścieżek takich jak `src/parser/languages` ani konsumentów zależnych od przypadkowej dostępności cudzych pakietów. Otwarty pozostaje również kontrakt dla pliku cytowań. `src/tools/wiki-lint.ts:73–78` wskazuje dynamicznie na `scripts/journal-citation-check.js` poza `rootDir` i listą `files` (`tsconfig.json:7–8,36–37`, `package.json:13–21`). Lista plików w archiwum npm 0.26.16 dała 0 ścieżek kończących się na `journal-citation-check.js`. Zweryfikować gałąź `options.strict` (`src/tools/wiki-lint.ts:149–153`) z rozpakowanej paczki. To odwołanie lokalne.

<details>
<summary>Zakres narzędzi pomocniczych i wyniki CodeSift</summary>

`index_status` dla wydzielonego drzewa zwrócił `a8bd4a1b1ae7 — matches HEAD`, 2 166 plików i 41 521 symboli. Część wywołań MCP przekroczyła 120 s. Dla tych kontroli uruchomiłem te same funkcje z zainstalowanego `codesift-mcp@0.26.16` na indeksie worktree, sprawdzając `index.root`. Nie traktowałem samego braku wyników wyszukiwania jako dowodu zbędności biblioteki.

| Kontrola | Wynik i ograniczenie |
|---|---|
| `findUnusedImports` i `findDeadCode` dla filtra `src/` | 0 wskazań przy 762 przejrzanych plikach importów, 100 kandydatów przy 20 241 symbolach i 2 166 plikach, limit wyników osiągnięty (`src/tools/symbol-analysis-tools.ts:199–246,396–427`). Drugi wynik nie jest listą nieużywanych paczek. |
| `findCircularDeps`, `fanInFanOut` | Algorytm raportuje 151 cykli przy 1 323 plikach i 3 498 krawędziach po filtrze typów. Maksymalne stopnie wejścia/wyjścia 356/89 w odrębnym pomiarze 1 325 plików i 4 281 krawędzi (`src/tools/graph-tools.ts:621–669`, `src/tools/coupling-tools.ts:68–81,106–152`). Nie ustalono, czy którykolwiek cykl powoduje błąd inicjalizacji. |
| `check_boundaries` | Dwie strony po 512 i 274 pliki dla filtra zawierającego `src/`. Reguła importów do testów, benchmarków i skryptów zwróciła 19 trafień, 0 z początkiem ścieżki `src/`. Filtr dopasowuje także `tests/fixtures/…/src/`. Dlatego odwołania tworzone ze zmiennych sprawdzono oddzielnie. |
| `auditScan` | 3 kontrole, 50 wskazań (CQ8 0, CQ11 20, CQ14 30). To sygnały dotyczące kodu, poza liczbami GHSA. Nie były podstawą usunięcia żadnej zależności (`src/tools/audit-tools.ts:70–106`). |
| `analyze_python_deps` i `sql_audit` | Automatyczna detekcja zgłosiła 0 pakietów w korzeniu i 0 tabel przy sprawdzaniu modułu introspekcji. Nie traktuję tego jako kontroli czystości. Zbadano osobno narzędzia, manifesty testowe i sterownik. |
| Knip, depcheck, dependency-cruiser i license-checker | Bez dodawania ich do projektu. Kontrola przez AST, npm, metadane wydań, analizę archiwów i dwa niezależne przejścia po grafie. |

</details>

<a id="kontrola"></a>

## 12. Kontrola kompletności i krytyczny przegląd decyzji

Porównałem wiersze raportu z manifestami na badanym SHA. `P` to dependencies, `O` optionalDependencies, `D` devDependencies. Ostatnie dwie kolumny liczą liście reguł. Na wejściu `git ls-tree -r --name-only a8bd4a1b` wybrano każdy plik o nazwie `package.json`. Zestawiłem trójki **ścieżka, sekcja, nazwa** i osobno pełne ścieżki reguł z tymi w tabelach, nie tylko sumy.

| Manifest | P | O | D | peer | overrides | resolutions |
| --- | --- | --- | --- | --- | --- | --- |
| `package.json` | 15 | 6 | 9 | 0 | 7 | 0 |
| `npm/darwin-arm64/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `npm/darwin-x64/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `npm/linux-arm64-gnu/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `npm/linux-x64-gnu/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `npm/win32-x64-msvc/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/astro-project/package.json` | 3 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/basepath-app/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/basic-app/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/double-mount-app/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/factory-app/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/openapi-app/package.json` | 3 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/hono/subapp-app/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/apps/api/package.json` | 2 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/apps/web/package.json` | 4 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/packages/cycle-a/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/packages/cycle-b/package.json` | 1 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/packages/internal/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/turbo-pnpm-monorepo/packages/shared/package.json` | 0 | 0 | 0 | 0 | 0 | 0 |
| `tests/fixtures/wiki-v2/ts-monorepo/package.json` | 3 | 0 | 2 | 0 | 0 | 0 |
| **Razem** | 37 | 6 | 11 | 0 | 7 | 0 |

**Wynik.** 21/21 plików, 54/54 deklaracje (50 zewnętrznych i 4 lokalne), 7/7 wartości `overrides`, 0 `resolutions`. Łącznie 61/61 pozycji do rozliczenia, bez braków, nadmiarowych decyzji i duplikatów w rejestrze manifestów. Wśród 37 wpisów `dependencies` są 4 lokalne. Po pominięciu lokalnych zostaje 33 zwykłych, 11 dev i 6 opcjonalnych. Żaden `package.json` nie zawiera bezpośredniej sekcji peerów. W tabelach lockfile pokryto **379/379** zewnętrznych węzłów npm i **99/99** zewnętrznych węzłów Cargo, w tym 23/23 bezpośrednie Rust. Reguły wersji, wiersze z porównania publikacji i narzędzia zewnętrzne nie są dodatkowymi korzeniami głównego grafu.

### Druga próba podważenia wszystkich decyzji USUŃ

Założenie do obalenia było następujące — brak importu może skrywać ładowanie dynamiczne, skrypt, typ globalny, kontrakt peer, re-eksport lub zależność od zawartości wydania. Sprawdziłem wykaz wywołań z sekcji 7, wszystkie wejścia z lockfile, oba workflow, `.tf.json`, `biome.json`, `tsconfig.json`, `vitest.config.ts`, hooki, skrypty, `services/telemetry-collector/Dockerfile:3–11`, archiwa i typy. Żaden z czterech kandydatów nie jest wymaganym peerem innej paczki (filtr na 12 obowiązkowych krawędziach typu peer). Oto najmocniejsze kontrargumenty i wyniki.

| Kandydat | Co mogłoby podważyć usunięcie | Wynik drugiego odczytu i warunek weryfikacji |
|---|---|---|
| `@modelcontextprotocol/core` | SDK v2 może potrzebować tej paczki podczas pracy lub w deklaracjach typów. | **Potrzebuje.** W archiwum `@modelcontextprotocol/server@2.3.1` 4 z 26 plików JS odwołują się do `core`. Serwer ma jednak własne dokładne wymaganie (`package-lock.json:1576`). Skan źródeł projektu i opublikowanych plików dał 0 odwołań bezpośrednich. Wystarczy skreślić deklarację z `package.json:38`, bez blokowania instalacji pośredniej. Sprawdzić start HTTP i stdio po czystej instalacji. |
| `ignore` | Nazwa jest częsta w kodzie. Obsługa `.gitignore` może zależeć od pakietu przy braku Git albo przez wtyczkę. | `git ls-files` i `Set` działają w `src/utils/walk/gitignore.ts:38–68`. Przy braku Git funkcja zwraca `null` (`src/utils/walk/gitignore.ts:69–71`), a watcher korzysta z tego samego mechanizmu (`src/storage/watcher.ts:24`). Wartości `stdio` nie są importem (`src/cli.ts:95`). W grafie poza deklaracją główną brak rodziców. W PR sprawdzić pliki śledzone, ignorowane katalogi i brak repozytorium. |
| `voyageai` | Dostawca jest realną funkcją, nazwa widnieje w testach, a paczka wiąże się z lokalnym modelem. | Kod wysyła żądanie HTTP przez `fetch` (`src/search/semantic.ts:235–243,272–279`). `voyageai/voyage-4-lite` jest identyfikatorem modelu (`tests/search/openai-compatible-provider.test.ts:25,33,36`). Dwa peery są opcjonalne i wychodzą z Voyage (`package-lock.json:5626–5636`). Transformers i ONNX zachowują własne ścieżki (`package.json:55`, `package-lock.json:881`). Sprawdzić obie wartości `input_type` i reakcję na nieudane żądanie. |
| `@types/pg` | Typy mogły być wczytywane automatycznie bez importu albo rozszerzać globalną przestrzeń nazw. | `tsc --noEmit --listFiles` i wariant z jawną listą typów wykazały po 0 plików tej paczki. W archiwum 8.20.0 sprawdzono 3 pliki `.d.ts` i 1 plik `.d.mts` i nie znaleziono `declare global` ani `declare module`. Test importuje lokalny `PgClientLike` (`tests/tools/pg-introspect-tools.test.ts:9–18`). Zachować prawdziwy sterownik i powtórzyć kompilację z nim oraz bez niego. |
| `node-fetch`, `whatwg-url`, `tr46`, `webidl-conversions` | Pośrednia biblioteka może być używana także poza SDK albo bez deklaracji dzięki podniesieniu do głównego katalogu. | Wymagania prowadzą wyłącznie przez `voyageai → node-fetch → whatwg-url → {tr46, webidl-conversions}` (`package-lock.json:5621,4376,5659–5660`). Po jednym rodzicu każdego węzła, 0 wiązań w kodzie produktu i opublikowanych deklaracjach dla wszystkich czterech nazw. Znikają tylko w konsekwencji usunięcia Voyage. Nie usuwać ich niezależnie. |

**Kontrola negatywna dla SDK v1.** W dystrybucji brak dosłownych importów SDK v1. Repozytorium ma 17 importów wartości i 2 importy wyłącznie typów. `tests/server/worktree-progress.test.ts:28–29` wywołuje klienta, `tests/tools/astro-tool-registration.test.ts:7` tworzy serwer, `scripts/bench-worktree-progress.ts:10–11` importuje transport. Dlatego pozostawiam SDK jako narzędzie deweloperskie.

### WŁASNY KOD i rozwiązania natywne

**WŁASNY KOD — brak kandydatów.** Żaden zamiennik nie spełnił jednocześnie wymagań co do wielkości, testowalności, znanych przypadków brzegowych i kosztu utrzymania. Nie ma zatem API zamiennika, testów ani plików do wdrożenia. Przy drugiej ocenie odrzuciłem trzy pozornie małe zamienniki.

- `graphology-metrics` jest używane przez jeden punkt wejścia, ale dokładność wyniku PageRank wpływa na filtrowanie i kolejność symboli (`src/tools/wiki-hub-ranker.ts:42–71`). Nie proponuję odtwarzania obliczeń.
- Pojedyncze wywołania SDK w `src/tools/journal-llm-client.ts:140,170` wymagają zachowania kształtu odpowiedzi, kosztu, limitów i obsługi błędów (`src/tools/journal-llm-client.ts:78–118`). Ewolucja API dostawców oznacza stałe utrzymanie.
- Jedno wywołanie `getSchema` albo `getPackages` nie oznacza prostego problemu. Trzeba zachować relacje i atrybuty schematu lub różne formaty workspace oraz klasyfikację zależności (`src/tools/prisma-schema-tools.ts:4–25,400–408`, `src/storage/workspace-resolver.ts:42–123`). Brak podstaw do potwierdzenia limitu około 100 linii i kompletności przypadków brzegowych.

**NATYWNE — brak nowych zamian.** Usługę Voyage i ignorowanie ścieżek realizuje już istniejący kod. Pozostałe pozornie proste zamiany mają zmierzoną różnicę zachowania, ograniczenie wersji Node albo wymagają trwałego utrzymania. Scalenie kopii WASM jest zmianą sposobu pakowania, niezależną od liczby zależności.

**Granica analizy.** Na etapie raportu `b677c733` nie zmieniono kodu, manifestów ani plików blokad. Następna sekcja opisuje osobno zaakceptowane później prace.

<a id="wdrozenie"></a>

## 13. Wynik wdrożenia po akceptacji planu

**30 grudnia 2026 r.** Porównanie obejmuje zmiany od `a8bd4a1b` do `78a724a3`. Sekcje 1–12 opisują pierwotną analizę zapisaną w `b677c733`. Poniższe numery linii odnoszą się do `78a724a3`. Polecenia `git ls-remote origin refs/heads/develop` i `git rev-parse origin/develop` wciąż zwróciły `a8bd4a1b1ae77af660aa0adb13856707677953cd`. Nie opublikowano nowej wersji.

### Stan po wszystkich etapach

| Miara | Baza | Po samych redukcjach (`3d962656`) | Po wdrożeniu | Zmiana względem bazy |
|---|---:|---:|---:|---:|
| Deklaracje w głównym manifeście npm | 30 | 26 | **27** | −3 |
| Zwykłe + opcjonalne + dev | 15 + 6 + 9 | 12 + 5 + 9 | 11 + 5 + 11 | −4, −1, +2 |
| Bezpośrednie poza dev | 21 | 17 | **16** | −5 |
| Pełny lock npm poza korzeniem, wpisy / nazwy | 379 / 376 | 372 / 369 | **373 / 370** | −6 / −6 |
| Produkcja z opcjonalnymi, wpisy / nazwy | 247 / 244 | 154 / 153 | **146 / 145** | −101 / −99 |
| Wymagane również bez opcjonalnych, wpisy / nazwy | 135 / 133 | 44 / 44 | **35 / 35** | −100 / −98 |
| Wszystkie zewnętrzne deklaracje w 21 manifestach npm / nazwy | 50 / 38 | 46 / 34 | **47 / 35** | −3 / −3 |
| Reguły końcowe `overrides` / `resolutions` | 7 / 0 | 7 / 0 | 6 / 0 | −1 / 0 |
| Cargo, bezpośrednie / wpisy zewnętrzne | 23 / 99 | 23 / 99 | **23 / 87** | 0 / −12 |
| Razem główny npm i Cargo, bezpośrednie / wpisy | 53 / 478 | 49 / 471 | **50 / 460** | −3 / −18 |

**Jak sprawdzono liczby.** Odczyt `git ls-files -- package.json '*/package.json'` i `git show <SHA>:<ścieżka>` dla każdego pola z sekcji 1 potwierdził zgodność głównego manifestu z `packages[""]` w lockfile. Wszystkie 20 pozostałych manifestów pozostało identyczne. Po włączeniu czterech lokalnych deklaracji jest 51 wpisów. Dla npm policzono niepuste ścieżki `packages`, następnie wykluczono `dev`, a w ostatnim wariancie również `optional` i `devOptional`. `Arborist.loadVirtual()` wskazał `invalid=0` i `extraneous=0`. W `Cargo.lock` odczyt TOML wykazał 89 pozycji, z czego dwie lokalne, 86 z rejestru i jedną z Git. Wpisy w lockfile obejmują też binaria dla innych systemów.

**Co zmieniło prognozę.** Różnica kluczy lockfile to siedem usuniętych wpisów z sekcji 1 i jeden nowy (`379 − 7 + 1 = 373`). Dotyczy to samych ścieżek w głównym lockfile. Zmiany wersji pod tym samym kluczem i dodatkowy graf naprawczy w `dist` są liczone osobno. [`@huggingface/tokenizers`](https://registry.npmjs.org/@huggingface%2ftokenizers) w wersji 0.3.0 to zależność Transformers 4.4.0. Rejestr npm wskazał tę wersję jako najnowszą stabilną, wydaną 22.12.2026 na licencji Apache-2.0. Nie ma własnych zależności wykonawczych ani skryptów instalacji. Wydanie Node Transformers zawiera jego kod w `dist/transformers.node.mjs:486`. **ZOSTAW** dla tokenizacji lokalnej, jeden rodzic w `package-lock.json:875–894`. Druga zmiana to jawna deklaracja dev `esbuild` 0.28.1 (`package.json:64,71`), już obecnego w grafie. **ZOSTAW** do kompilacji parsera, jedno wywołanie `build` w `scripts/bundle-prisma.mjs:8`. Nie przybyła druga kopia pakietu.

### Zmiany i sprawdzenie odbiorcy

| Etap i lokalny commit | Co zweryfikowano |
|---|---|
| 1 · `de0665b5` | `npm run check:package` instaluje lokalne archiwum w pustym projekcie. Przed poprawkami wykrył `checkout=4 consumer=38`. Porównuje identyfikatory, odrzuca nowe oraz poważne ostrzeżenia, niepełne odpowiedzi i błędne archiwa (`scripts/check-package.mjs:13–57,80–88,107–139`). |
| 2 · `f7019ca2`, `3f9c6838` | Klient SDK 1.32.1 służy teraz do testów i benchmarku. Bez SDK v1 w instalacji serwera klient z osobnego katalogu widział po 60 narzędzi przez stdio i HTTP, po restarcie tę samą listę i 0 żądań `roots`. Z `--omit=optional` zarówno baza, jak i pierwszy wariant nie startowały z powodu braku binariów Parcel. `src/storage/watcher.ts:92` ładuje moduł przy subskrypcji. Po zmianie serwer uruchomił się w obu trybach. Test z aktywną subskrypcją odebrał zdarzenie dodania pliku. |
| 3–4 · `a60da7ee`, `3d962656` | Usunięto cztery deklaracje z sekcji 1. Próba z podstawionym `fetch` potwierdziła `query`, `document`, błąd 429, odrzucenie złego formatu i przerwanie po 150 ms. Serwer ładuje `core` przez `server`, obsługa `pg` działa z pakietem i bez niego. Testy Git obejmowały też śledzony plik pasujący do reguły ignorowania. |
| 5 · `4cc8baee` | Zmieniły się tylko wersje `hono` 4.13.28, `protobufjs` 7.6.6 i `semver` 7.8.6. Oba backendy ONNX zwróciły `Identity(17)=17`. Liczba identyfikatorów w głównym lockfile spadła z 4 do 0. |
| 6a · `bf046529` | `@mrleebo/prisma-ast` 0.15.0 pozostaje w dev. Do paczki trafia parser z `lodash-es` 4.18.1. Dziewięć wpisów przeszło do dev. Kompilator odczytuje kod z ośmiu z tych pakietów. Wersje i teksty licencji są w `dist/tools/prisma-dependencies.json`. Kontrola uwzględnia te pakiety w pełnym audycie repozytorium (`scripts/bundle-prisma.mjs:6–41`, `scripts/check-package.mjs:48–57,115–119`). Odbiorcy pozostało 36 ostrzeżeń. |
| 6b · `7ce884d5` | [Transformers 4.4.0](https://registry.npmjs.org/@huggingface%2ftransformers/4.4.0) w zwykłej instalacji rozwiązał oba silniki ONNX do 1.31.1, `sharp` do 0.35.6 i `adm-zip` do 0.6.3. `tar` zniknął z tej instalacji. W `git diff 7ce884d5^ 7ce884d5 -- package.json` usunięto `overrides.sharp`, bo Transformers wymaga już `^0.35.6` (`package-lock.json:893`). Była to jedna z siedmiu reguł bazowych (`package.json:76`), więc pozostało ich sześć. Kontrola końcowa zwróciła `checkout=0 consumer=0`. Szczegóły drugiej ścieżki instalacji poniżej. |
| 7–8 · `8a9bbee0`, `8675f8e3`, `51753e74` | `npm pack --json` dla równoważnych danych z drugą kopią i bez niej wykazał 26 → 13 plików WASM. Różnica samych gramatyk wyniosła **12 653 579 B**, całej paczki po rozpakowaniu 12 653 607 B razem z manifestem, a po kompresji 1 271 323 B. `scripts/download-wasm.ts:35–104,110–162` przypina 11 archiwów i sprawdza SHA-256 także przy odczycie cache oraz przed zapisem do `dist`. Próba z uszkodzonym plikiem i kontrola z powielonymi ścieżkami zakończyły się oczekiwanym błędem. |
| R1–R3 · `1b600453`, `3e5a9def`, `2e655a12`, `f0397efd` | SQLite i Serde zaktualizowano wraz z `tokio`, `pin-project-lite` i `rustix`. `rusqlite` 0.41.1 ma `bundled` i `cache` (`crates/codesift-core/Cargo.toml:10–13`). Odcięto 12 wpisów dla SQLite WASM. Porównanie `cargo tree --locked` przed i po odcięciu dla pięciu platform w dwóch trybach nie wykazało różnic pakietów i aktywnych funkcji poza selektorami domyślnymi i WASM. Liczba wycofanych wersji spadła z 4 do 0. |

**Dlaczego osobny lock dla CPU.** [npm 12 ignoruje `npm-shrinkwrap.json` zależności](https://docs.npmjs.com/cli/v12/configuring-npm/package-lock-json/#npm-shrinkwrapjson). W próbie z npm 11 instalacja z pliku również pominęła taki lock. Dlatego w dystrybucji jest prywatny projekt w `dist/`. `scripts/prepare-cpu-runtime.mjs:4–36` przenosi do niego 76 wpisów z głównego lockfile z sumami integralności. To podzbiór już policzonych wersji. Dodatkowe pliki na dysku pojawiają się przy naprawie.

Na Linuksie x64 i Macu Intel w razie niedostępności biblioteki do modeli lokalnych `src/install-check.ts:17–29,42–93` uruchamia `npm ci --prefix <dist> --global=false --include=optional --ignore-scripts`. Używa ONNX 1.23.2 i `adm-zip` 0.6.1. Ponowny import w świeżym procesie potwierdził naprawę, druga próba nie instalowała ponownie, jawne `--omit=optional` zatrzymało instalację. Próba z wymuszonym trybem globalnym na Linuksie zachowała bez zmian nadrzędny lockfile i globalny prefiks. W głównym lockfile `onnxruntime-node` oraz `onnxruntime-common` mają wersję 1.23.2 dzięki regule z `package.json:74–76`. Wersja web ma własny `common` 1.31.1 (`package-lock.json:4495–4537`). Naprawa wymaga zapisu w `dist`. Próba w zapisywalnym prefiksie nie potwierdza działania przy braku uprawnień. **Na Macu Intel wyłączenie skryptów wymaga jawnego uruchomienia naprawy**, jeżeli mają działać lokalne modele. Polecenie jest w `README.md` w sekcji `Semantic search`.

### Dowody po integracji

- `npm audit --package-lock-only --ignore-scripts --json` i wariant `--omit=dev` zwróciły `total=0`. npm Bulk i OSV dla całego lockfile dały 0 identyfikatorów przy 373 wpisach. Dla symulacji konsumenckiej sprawdzono także wszystkie 142 wpisy poza samym CLI, z pięcioma pakietami platform. Dla Cargo OSV zwróciło 0 wyników w 88 zapytaniach, wliczając sprawdzenie rewizji Git.
- Na farmie w odizolowanym katalogu dopisano pięć nazw `@codesift/core-*` z numerem istniejącego wydania 0.26.16, tak jak robi to krok przygotowania manifestu. W npm 11.21.3 i 12.2.3 `npm install --ignore-scripts --include=optional <archiwum>` dało **143 wpisy z CLI** wobec 260 z sekcji 3. W obu wersjach `npm install --global --prefix <pusty-katalog>` załadowało moduł Linuksa. Osobno spakowano nową kompilację `--release` dla Linux x64, sprawdzono identyczność bajtów po instalacji i wykonano indeksowanie i wyszukanie `needle.ts` z `CODESIFT_NATIVE=1`, `CODESIFT_NATIVE_STORE=1` i SQLite.
- `npm run check:package` przeszło również w czystej symulacji `npm ci` i `npm run build` z npm 12. Bez modułu Rust 13 z 13 gramatyk przeanalizowało próbki w obu instalacjach. Test sprawdził zapytanie AST i indeks relacji w schemacie Prisma (`scripts/check-installed.mjs:15–73`, `scripts/check-grammars.mjs:21–41`). Instalacje na Node 20.20.2, 22.24.0 i 24 przeszły sprawdzenie parsera i lokalnego modelu.
- Wykonano osobny pomiar na [Nomic](https://huggingface.co/nomic-ai/nomic-embed-text-v1.5/tree/e9b6763023c676ca8431644204f50c2b100d9aab) i [MS MARCO](https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2/tree/a09144355adeed5f58c8ed011d209bf8ee5a1fec). Po sprawdzeniu sum wag i plików konfiguracji zablokowano pobieranie przez model. Dla 49 opisów i 5 zapytań z `tests/search/tool-ranker.test.ts:556–640` porównano wektory przez iloczyn skalarny. Oczekiwany wynik był pierwszy w 5/5 zapytań dla v3, obu wariantów v4 i nowych zapytań na starych wektorach. Osobny reranker odwróconego katalogu umieścił 4/5 celów w pierwszej piątce w obu wariantach v4, wobec 0/5 w próbie v3. Wektory mają 768 wymiarów. Dla dodatkowego zapytania i dwóch dokumentów podobieństwo starych i nowych wektorów wyniosło 0,9871–0,9893 w zwykłej instalacji. To mała próbka, a wyniki numeryczne mogą się zmienić.

**Wyniki uruchomień na Linuksie x64** z `rt --full`, `rt --full rust` i `rt --full --light` dla wskazanych poleceń. Zestawy częściowo się pokrywają.

```text
npm run lint
Checked 1329 files in 90ms. No fixes applied.
TSC_OK

npx vitest run
Test Files  569 passed (569)
Tests  7503 passed | 7 skipped (7510)

cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
test result: ok. 69 passed; 0 failed; 0 ignored

npm run build:native
CODESIFT_NATIVE=1 npx --no-install vitest run tests/native tests/storage
Test Files  78 passed (78)
Tests  913 passed | 1 skipped (914)

CODESIFT_NATIVE=1 npx --no-install tsx scripts/native-extract-parity.ts tests/fixtures
{"root":"tests/fixtures","files":204,"symbols":511,"diffs":0,"ts_ms":172,"native_ms":233}

npm run check:package
Production advisories: checkout=0 consumer=0
Packed server passed with and without optional dependencies
```

Z siedmiu pominiętych przypadków cztery wykonano w dodatkowych trybach. `CODESIFT_E2E_LOCAL=true npx --no-install vitest run --pool=forks tests/search/semantic.test.ts` dało 30/30, w tym dwa przypadki warunkowe (`tests/search/semantic.test.ts:292,297,311`), `CODESIFT_NATIVE=0 npx --no-install vitest run tests/storage/sqlite-fault-classification.test.ts` dało 7/7, a próba z `CODESIFT_NATIVE=1` objęła warunek z `tests/native/loader.test.ts:155`. Pozostałe trzy wymagają macOS (`tests/cli/daemon-token-transport.test.ts:200`), SQLite bez obsługi zapisu przez overlay (`tests/tools/worktree-seed.test.ts:649`) lub celowego nadpisania wzorca React (`tests/integration/react-tier5-baseline.test.ts:145–148`).

**Granice weryfikacji.** W kontrolowanych instalacjach `npm install --os=<system> --cpu=<architektura> --ignore-scripts --include=optional` i `npm ci --prefix <dist>` sprawdzono nagłówki binariów dla macOS arm64 i x64, Linuksa glibc arm64 i x64 oraz Windows x64. Wszystkie pięć wariantów otrzymało właściwy moduł CodeSift, Parcel, `sharp` i zapasowy ONNX. W ONNX 1.31.1 zabrakło jedynie binariów Intel Mac. Testy wykonawcze odbyły się tylko na Linuksie x64. W `.github/workflows/test.yml:117–125,159–162` dodano kontrolę archiwum na Linuksie, macOS Apple Silicon, [macOS Intel](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) i Windows. `actionlint .github/workflows/test.yml` zakończył się kodem 0. Nie uruchamiano GitHub Actions, instalacji CUDA, konfiguracji klientów użytkownika ani publikacji. Brakuje danych o zewnętrznych skryptach czytających dawną ścieżkę `src/parser/languages`. Wynik 0 dotyczy znanych zgłoszeń w dniu pomiaru.

### Kontrola po przeglądzie

Poniższe odwołania dotyczą `aeed7260`. Liczby zależności z tabeli nie zmieniły się. Polecenie `git diff 78a724a3..aeed7260 -- package.json package-lock.json Cargo.lock` dało pusty wynik.

- W `69149502` poprawiono dwa przypadki, w których samodzielna kontrola mogła uznać dane za poprawne. Nowy test starego parsera względem nowszego lockfile oraz test cyklu bez źródłowego ostrzeżenia w jednej z gałęzi raportu npm początkowo zawiodły. Po zmianie `scripts/check-package.mjs:13–80` wszystkie 25 testów pliku `tests/scripts/check-package.test.ts` przeszło. Testy rozróżniają też cykl prowadzący do rzeczywistego ostrzeżenia i błędny cykl bez takiej ścieżki.
- W `1dea916f` dodano przypadki przekierowania odczytu i zapisu gramatyk przez dowiązania oraz symulację braku npm podczas naprawy. Próba z brakiem npm potwierdza ostrzeżenie i kod wyjścia 0, bez fałszywego potwierdzenia sukcesu (`scripts/check-installed.mjs:70–90`). Osobne wywołania Vitest dla `tests/scripts/download-wasm.test.ts` i `tests/search/install-check.test.ts` dały odpowiednio 10/10 i 16/16.
- W `aeed7260` opisano ograniczenie trybu `--omit=optional`. W tej instalacji nie ma binariów obserwatora. Klient SDK v1 z osobnego projektu wykonał `index_folder` z `watch: false`, a następnie znalazł symbol przez `search_symbols`. Sprawdzono ponownie 60 narzędzi przez oba transporty i tę samą listę po restarcie HTTP. Domyślną wartość parametru i nową wskazówkę podaje `src/register-tool-groups/core/index.ts:38,51`.

Końcowe wyniki `rt --full` po rozszerzeniu testów oraz `npm run check:package` w odrębnej instalacji z npm 12 były następujące.

```text
Test Files  569 passed (569)
Tests       7517 passed | 7 skipped (7524)
Production advisories: checkout=0 consumer=0
Packed server passed with and without optional dependencies
```

### Weryfikacja przed scaleniem do `develop`

Wersja `38f8835f` zachowuje bilans wdrożenia. Polecenie `git diff 78a724a3..38f8835f -- package.json package-lock.json Cargo.lock` nie zwróciło zmian. W sekcji 8 poprawiono opis trzech przejść z P do O. Po odjęciu SDK w grafie z `a8bd4a1b` nadal istnieje opcjonalna ścieżka przez Transformers, ONNX, `global-agent`, `roarr` i `globalthis` do `gopd` oraz przez `define-properties` i `define-data-property` do `es-errors` i `es-define-property`. Ponowne przejście po `Arborist.loadVirtual()` dało 44 wymagane wpisy po samych redukcjach oraz 35 po całym wdrożeniu.

- `7a76847b` — kontrola zainstalowanej paczki odtworzyła błąd `No prebuild or local build of @parcel/watcher found` przy domyślnym indeksowaniu po `--omit=optional`. Teraz zwracany jest indeks z ostrzeżeniem na stderr. Jawne `codesift index --watch` bez aktywnego obserwatora kończy się błędem (`src/tools/index-tools/watcher.ts:125–132`, `src/cli/commands-index.ts:59–65`). Próba obejmuje oba warianty i wyszukiwanie w indeksie (`scripts/check-installed.mjs:57–76`).
- `1001cdb6` — trzy przypadki regresji w `tests/scripts/check-package.test.ts` i `tests/scripts/download-wasm.test.ts` najpierw zawiodły. Po poprawce uruchomienie przez dowiązanie do katalogu wykonuje obie kontrole. Katalog pod nazwą gramatyki jest odrzucany bez próby usunięcia (`scripts/check-package.mjs:178–179`, `scripts/download-wasm.ts:116,192–193`). Osobne przebiegi dały 26/26 i 11/11.
- `38f8835f` — próba `npm install --omit=dev --omit=optional --include=optional --foreground-scripts` z lokalnym skryptem `postinstall` wykazała `optional` na obu listach. `include` ma pierwszeństwo. Instalator sprawdza import w oddzielnym procesie z limitem 30 s przed naprawą i po niej (`src/install-check.ts:17–20,35–40,76–90`). Kontrola modelu uruchamia opublikowany punkt wejścia `postinstall.mjs` z tymczasowym katalogiem domowym i osobną konfiguracją Git (`scripts/check-package.mjs:115–131,157–171`).

Wyniki na Linuksie x64 dla `38f8835f`, kolejno z `rt --full`, `rt --full rust` i `npm run check:package` na farmie.

```text
Test Files  569 passed (569)
Tests       7520 passed | 7 skipped (7527)
test result: ok. 69 passed; 0 failed; 0 ignored
Production advisories: checkout=0 consumer=0
Packed server passed with and without optional dependencies
```

Dodatkowy build na Node 20.20.2 zakończył się `TS2307` dla opcjonalnego `openai`, który deklaruje Node ≥22. Izolowana kompilacja `tests/scripts/package-lifecycle.test.ts:12–25` odtworzyła ten sam problem również bez `@anthropic-ai/sdk`. Od `4155c80f` obie biblioteki są rozwiązywane dopiero po wybraniu dostawcy, a typy Node są jawnie włączone (`src/tools/journal-llm-client.ts:12–15,129,161`, `tsconfig.json:7`). Na farmie `rt --node 20 --light` z `npm run build` i `npm run check:package` przeszło, w tym lokalny model przed naprawą i po niej. Testy cyklu instalacji dały 6/6, a testy klienta i generowania dziennika 27/27 na Node 24. Nie oznacza to obsługi OpenAI SDK na Node 20.

Ponowne porównanie wierszy z `git ls-tree -r --name-only` oraz odczytami `git show <SHA>:<manifest>` potwierdziło 21 manifestów w obu wersjach, 54 → 51 deklaracji, w tym 50 → 47 zewnętrznych. Dla każdego z 349 wpisów pośrednich porównałem nazwę, wersję i rolę z grafem bazowym i prognozą z sekcji 11. Po korekcie trzech wierszy rozbieżności było 0.

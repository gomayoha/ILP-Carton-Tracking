# Idea L Pack · Carton QR Tracking — notes for Codex

Read this before changing anything.

## Who / rules
- Owner: **Yohan** (Assistant Production Manager, IDEA L PACK VN). Always "Yohan" — never write "Goma" anywhere (code, UI, docs, commits). GitHub handle `gomayoha` is only an account name.
- He is not a developer: do setup for him, explain in plain language, one question at a time, ask before destructive actions. Spelling in UI/docs must be perfect.
- Boss's mandate (Oct 2026): QR automation for **all cartons across the warehouses of all group entities**; weekly meetings with warehouse teams; practical, standardized, efficient.
- **Backend is Firebase/Firestore, not Supabase.** Yohan's Supabase account hosts his important "Idea L Pack Portal" — never create Supabase projects/tables for this.
- **Confidential data:** stock reports contain customer refs/POs of luxury brands. `reference/` and all `.xlsx/.csv` are git-ignored. Never commit them, never put item data in source files. The repo is public (GitHub Pages).

## Real-world flow (verified in the stock workbooks, Sep 2026)
1. Production → **Print WH**: paper slip "Phiếu Giao Nhận Thành Phẩm" (Số 0001955 on 7 Sep 2026). Logged in `STOCK REPORT Print` → sheet `PRINT` as `In · "Nhận thành phẩm" · remark WO…`. Notation `34T(100) + 1T(40)` = 34 cartons × 100 + 1 × 40.
2. Print WH → **Pack/Trading WH**: `PRINT` out "transfer to pack" ↔ `STOCK REPORT Trading` → `In-out detail` in "transfer from print" (POVN-…, pnk…). Logged as full-carton qty row + partial row.
3. Trading WH → customer: packing list / invoice (e.g. IDE0004000), pxk… delivery note. Pack re-packs into shipping cartons.
"PUR WH" in the boss's first message is most likely a typo for "our WH" (not yet confirmed by Yohan).

## Architecture
- Static PWA, **no build step**. Preact + htm (`vendor/preact-htm.js`), all libraries vendored in `vendor/` (works offline, no CDN risk). Hosted on GitHub Pages.
- Data: `src/db/firebase.js` (cloud) or `src/db/local.js` (DEMO, IndexedDB) — chosen by `FIREBASE_CONFIG` in `src/config.js`. Same interface.
- Firestore quota design (Spark: 50k reads/20k writes per day): persistent offline cache; on start read cache free, then listen only to docs with `updatedAt >` newest cached. Item master stored as JSON chunk docs (`itemChunks`) + per-item overrides (`items`). Records are never deleted (void + restore).
- **Saving needs a connection** (Yohan, 8 Dec 2026): Wi-Fi or mobile data, and the server must have answered (`connected()` in store.js = online + listener not from cache). Without it every save / edit / void / delete / receipt is refused with "No connection: NOTHING was saved" and the work stays on the phone (form draft, receipt scans). **No connection = the app can't be used** (Yohan, 8 Dec 2026): after 5 s without a connection a full-screen "No connection" lock (EN + VN, says why: one shared live stock list) covers the app (`lockCheck` / `state.locked` in store.js, `NoConnection` in main.js); the page underneath stays mounted (`inert`), so a half-filled form is still there when it lifts by itself; camera scans are ignored while locked. Short blips (< 5 s) never lock. Backup for outages: paper slip / Excel, entered afterwards. Practice / demo mode need no connection. A write already sent can still be queued by Firestore if the network drops mid-way; UI must not `await` writes (they only resolve when the server acks).
- **Server posting** (ChatGPT round 5, Yohan 8 Dec 2026: "build it now"): every stock change (new record, edit, void, restore, delete) is written in ONE Firestore transaction together with a counter per warehouse it touches (`heads/{warehouse}`: `seq`, `last`). The record carries `post: { warehouse: seq }` + `postKey`. A save is refused when another phone posted in that warehouse since this phone last heard; `postWrite` in store.js then waits for that record, runs `saveChecks` again on the fresh stock and retries (same `postKey`, so a lost answer is never saved twice); `post()` in db/firebase.js. `firestore.rules` refuse a stock change that does not move the counter with it (receipt / print updates need no posting). Cloud saves return a Promise: the UI waits ("Saving… waiting for the server"). Practice / demo mode save directly as before. Rules + app must be published together (docs/SETUP.md). Emulator: `start-test-database.sh` copies the MAIN folder's rules — for a branch, copy the branch's `firestore.rules` to `~/ilp-test-tools/emu/` and start `firebase emulators:start --only firestore --project demo-ilp-test` there.
- **Round 6 hardening** (ChatGPT round 6, 9 Dec 2026, v1.12.0): **sign-in always on**, one account per person; `staff/{email}` = role (operator / supervisor / admin) + warehouses + active (first admin made by hand in the console, then Settings → Staff accounts; `NoAccessPage` for anyone not on the list). Rules: posting v2: each counter moves by exactly one, naming this record, and the record keeps every number it got (`seqs: {wh: [..]}`), so a phone knows it has seen every record of a warehouse (`knownUpTo`, `catchUp` fetches gaps with `fetchPosted`); `ops/{key}` written in the same transaction (= durable operation ID: `opResult(key)` is asked before any retry, on resume of a saved draft and when the answer was lost; `sig` refuses a different content under the same key); **no deletes** (button removed, `deleteRecord` throws, rules refuse delete and `deleted`); receipt and print updates only touch their own field lists; item list = supervisor, settings / staff = admin; `postBy` = the signed-in account. Rules stay under Firestore's 1,000 expressions / 20 document reads per request (`let` in canWh / stepped / postedEdit / linked; a two-warehouse edit hit the limit before). Known limit: rules can't add quantities, so a hand-made, correctly numbered request from a valid account is accepted (the app flags it red; full fix = Cloud Functions on Blaze). Exports / screens use **accepted** quantities on the full history (`movementExceptions`, `acceptedRecord`, `movementBlocks(rec, settings, exc)`; "Not counted" sheet in the stock-report Excel, red banner on the record, "NOT counted" on the carton history). A carton or scan used by a later active record can't have its qty / item / unit / warehouse / GR changed, removed or the record voided (`lockedChanges`, store `saveChecks`). Receipts wait for the server (`patch(..., {wait: true})`, 20 s, draft kept until confirmed). Raising a saved pick list = supervisor; history logs who (`by`) and amount changes (`amounts`). Emulator with sign-in: `~/ilp-test-tools/emu-r6` (firestore 8085 + auth 9099, branch rules) `firebase emulators:start --only firestore,auth --project demo-ilp-test`; rules unit checks `tests/rules-test.mjs` (Firestore emulator on 18186, project demo-ilp-review6).
- QR payload modes (per device): `link` (default, `APP_URL#/c/<id>`), `id` (`ILP:<id>`), `data` (TAB-separated for scanner gun → Excel). `parseScan` accepts all three.
- Carton ID = `<recordId 8 chars Crockford>-<line ln>-<seq>`. Line numbers (`ln`) are never reused so edits don't shift other labels.

## Files
- `src/config.js` — Firebase config, REQUIRE_LOGIN, APP_URL. The only file Yohan normally edits.
- `src/model.js` — business rules (split, notation, packing rows, totals, Excel movement rows, validation). Pure; covered by `tests/run.html`.
- `src/store.js` — state, actions, item search, doc numbering, carton location/history, learning carton size/weights from saved records.
- `src/print.js` — label presets + label HTML, slip (bilingual like the paper form), packing list (same columns as the paper one).
- `src/excel.js` — item import from stock report workbooks (header-synonym matching, picks the column that really holds ILP codes), xlsx/csv exports, stock rows in the exact `PRINT` / `In-out detail` column order.
- `src/views/*` — screens. `src/i18n.js` — every UI string is `tr('English', 'Tiếng Việt')`; printouts use both languages.
- `sw.js` — offline cache. **Bump `VERSION` on every release** and add new files to `CORE`.
- `firestore.rules`, `docs/SETUP.md` (go-live steps for Yohan).

## Working on it
- Local server (macOS blocks Python's cwd on Desktop from the preview tool, so run it from Bash): `python3 -m http.server 8765 --bind 127.0.0.1` in the project folder, or a no-cache variant. Service worker only registers on https, so localhost always loads fresh files (clear the browser cache if a module looks stale).
- Tests: open `http://127.0.0.1:8765/tests/run.html` — all must be green. Add a test for any rule change in `model.js`.
- Demo data: Home → "Load sample" (slip 0001955 + packing list IDE0004000 — the acceptance test; customer name anonymised because the repo is public).
- Theme follows https://gomayoha.github.io/ILP-Production-monthly-report/ (sage/stone/sand/black, Montserrat; Source Serif 4 for titles because Libre Baskerville has no Vietnamese glyphs). Lead dashboards with a positive number.

## Open questions for Yohan (ask one at a time, when relevant)
1. Confirm "PUR WH" = "our WH" and which warehouse pilots first.
2. Label printer and stock actually available (thermal model/size or A4 sticker sheets).
3. Phones vs scanner guns per warehouse; Wi-Fi quality on the floor.
4. Open access vs login (recommended: login, one account per warehouse).
5. Company IT rules on external cloud services (Firebase = Google Cloud).
6. Was the v1 Google Sheet backend ever used? (Only matters if old data needs importing.)

## Later (designed for, not built)
In/Out/Rejected stock balances, warehouse locations (vị trí), QC hold/release (GR numbers), confirmation stages, per-person accounts, archiving records older than N months from the in-memory list.

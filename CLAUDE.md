# Idea L Pack · Carton QR Tracking — notes for Claude Code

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
4. Supplier → any group warehouse (**Supplier receipt**, type `inbound`, Nov 2026): Ms Ly sent a real supplier packing list (Turkey → France WH, billed to Pack BV, 781 cartons on 19 pallets). Same columns as our own packing list (Customer PO, Customer Style, Internal Code, Order Qty, Number of UOM, Qty/UOM, weights and L/W/H per carton, boxes/Pallet, Pallet No). The warehouse uploads it as Excel (`packingListLines` in `model.js`); one IDEA-L-INBOUND sticker per carton (PO on it; no pallet number — Ms Ly, 30 Nov 2026: not needed; the pallet stays in the record), cartons numbered 1…N across the list, then scan to confirm receipt. PDFs can't be read. **Suppliers stay on PDF** (Ms Ly, 25 Nov 2026: the boss asked Purchasing — "Pur" — to send the warehouse PDFs only), so the warehouse retypes each packing list into Ms Ly's Excel stock-in template ("QR project detail data.xlsx", sheet "QR in": Entities, Customer Item No, Idea Item No, Product Name, Unit Code, Location, Pcs/carton, Lenght/Width/Height (cm), net/gross weight, CBM, stock in date, PO number/ WO number, Suplier code, Suplier name, Quantity receive, sticker — her spelling) and uploads it. The reader accepts that template, the supplier packing-list layout and customer delivery packing lists (Your Ref. / Our Ref. / Total quantity / Quantity/UOM / Number of UOM). Location (e.g. A01) and Entities (group company owning the stock) are kept per line. Her second sheet "Stock data" adds Barcode number, shipped date, invoice No, Customer — the stock-out side.

## Confirmed by the warehouse manager (Ms Ly, 18 Oct 2026)
- Labels: the floor already uses two hand-filled forms — **IDEA-L-PRINT** (production carton: FSC boxes, Reference/Mã, Date, W/O, Quantity `4×25=100`, Gross.W, Net.W, Dimension in mm, Total `20T=2000`, Odd quantity `1T=72`) and **IDEA-L-PACK** (shipping carton: Reference No., Quantity(pc), Gross Weight(kg), Dimension cm, Shipping date, PO No., FSC boxes, blue QC stamp). Our labels copy both and add the QR (`print.js` `labelHTML`). Exception (Ms Ly, Nov 2026): TOTAL / ODD QUANTITY are left off the sticker — each sticker shows only its own carton (qty, n/of); the carton breakdown `24T(500) + 1T(180)` is on the slip. Sticker (Ms Ly, Nov 2026): Production and warehouse both use barcode-printer rolls 55 × 100 mm (100 m roll) → default preset `thermal-100x55`.
- When Pack ships, it **usually ships the same production cartons** (no repack). So a shipment *scans* cartons (they keep their label; no new labels) and only repacked goods are entered as lines with new labels. Scans carry weights/dims/PO for the packing list.
- Handoff slip is written by **both production and the warehouse** (production also keeps its own notebook). Warehouse confirms receipt on the saved slip by scanning/counting cartons (`receipt` on the record; missing cartons are reported).

## Architecture
- Static PWA, **no build step**. Preact + htm (`vendor/preact-htm.js`), all libraries vendored in `vendor/` (works offline, no CDN risk). Hosted on GitHub Pages.
- Data: `src/db/firebase.js` (cloud) or `src/db/local.js` (DEMO, IndexedDB) — chosen by `FIREBASE_CONFIG` in `src/config.js`. Same interface.
- Firestore quota design (Spark: 50k reads/20k writes per day): persistent offline cache; on start read cache free, then listen only to docs with `updatedAt >` newest cached. Item master stored as JSON chunk docs (`itemChunks`) + per-item overrides (`items`). Records are never deleted (void + restore).
- Offline writes are queued by Firestore. UI must not `await` writes (they only resolve when the server acks).
- QR payload modes (per device): `link` (default, `APP_URL#/c/<id>`), `id` (`ILP:<id>`), `data` (TAB-separated for scanner gun → Excel). `parseScan` accepts all three.
- Carton ID = `<recordId 8 chars Crockford>-<line ln>-<seq>`. Line numbers (`ln`) are never reused so edits don't shift other labels.

## Files
- `src/config.js` — Firebase config, REQUIRE_LOGIN, APP_URL. The only file Yohan normally edits.
- `src/model.js` — business rules (split, notation, packing rows, totals, Excel movement rows, validation). Pure; covered by `tests/run.html`.
- `src/store.js` — state, actions, item search, doc numbering, carton location/history, learning carton size/weights from saved records.
- `src/print.js` — label presets + label HTML, slip (bilingual like the paper form), packing list (same columns as the paper one).
- `src/excel.js` — item import from stock report workbooks (header-synonym matching, picks the column that really holds ILP codes), xlsx/csv exports, stock rows in the exact `PRINT` / `In-out detail` column order.
- `src/views/*` — screens (`stock.js` = stock by location + shelf labels). `src/i18n.js` — every UI string is `tr('English', 'Tiếng Việt')`; printouts use both languages.
- `sw.js` — offline cache. **Bump `VERSION` on every release** and add new files to `CORE`.
- `firestore.rules`, `docs/SETUP.md` (go-live steps for Yohan).

## Working on it
- Local server (macOS blocks Python's cwd on Desktop from the preview tool, so run it from Bash): `python3 -m http.server 8765 --bind 127.0.0.1` in the project folder, or a no-cache variant. Service worker only registers on https, so localhost always loads fresh files (clear the browser cache if a module looks stale).
- Tests: open `http://127.0.0.1:8765/tests/run.html` — all must be green. Add a test for any rule change in `model.js`.
- Demo data: Home → "Load sample" (slip 0001955 + packing list IDE0004000 — the acceptance test; customer name anonymised because the repo is public).
- Theme follows https://gomayoha.github.io/ILP-Production-monthly-report/ (sage/stone/sand/black, Montserrat; Source Serif 4 for titles because Libre Baskerville has no Vietnamese glyphs). Lead dashboards with a positive number.

## Warehouse terms (check before saying "they don't have X")
The warehouse writes in Vietnamese shorthand, so an English search misses things. Search these too, then check the app (`grep` in `src/`) before saying something is missing.
| Term | Meaning | Where we saw it | In the app |
|---|---|---|---|
| **PNK** (Phiếu nhập kho) | Goods received note (GRN), numbered (PNK0004933) | Every "In" row of the stock reports | `noteNo` on handoff / supplier receipt / transfer (receiving side) |
| **PXK** (Phiếu xuất kho) | Goods issue / delivery note, numbered (PXK0001717) | Every "Out" row | `noteNo` on shipment, `outNoteNo` on transfer |
| **GR nn.yyyy** | Request number on stock going **out** (column "Shipping Docs"; mostly raw material issued to Production "for cutting", also QC sorting "Request No"). **Not** a GRN, not only QC hold. Exact meaning not yet confirmed by Ms Ly | Raw Material WH PRINT (≈2,300 rows), PRINT sheet, QC sorting | Not stored |
| **Phiếu Giao Nhận Thành Phẩm** | Production → warehouse handoff slip (Số 0001955) | Paper form | Handoff record |
| **T** | Cartons: `34T(100)` = 34 cartons × 100 | Slips, stock reports | `model.js` notation |
| **Mer / Pur** | Merchandising team / Purchasing team | Ms Ly's sheets | — |
| **POVN- / IDE…** | Our PO to Print / customer order-invoice no. | Trading report, Mer Excel | `extRef` / pick list |

**Stock reports:** Ms Ly writes them and emails the warehouse team ("Print stock dd/mm/yyyy": STOCK REPORT Print + Trading = finished product; Raw Material WH PRINT = materials, sheet "Database": SKU, Name, Supplier, Quantity, UOM, Status In/Out, Date, Shipping Docs, Remark, expiry, Delivery note Number). Until 5 Dec 2026 they reached Yohan only by forwarding; from then on she is asked to copy Yohan. Latest copies (4 Dec 2026) are in `~/Desktop/Download/`; the Sep copies in `reference/`.

**Lesson (5 Dec 2026):** Claude said "she has no GRN" (missed PNK), guessed "GR = QC hold" (wrong: mostly stock-out requests) and said "the app has no PNK field" (it has, since the start). Before any "missing / not done" claim: search the Vietnamese term and the code first, and say how sure you are.

## Ms Ly's answers (7 Dec 2026, "Answers QR Tracking - Warehouse process questions.xlsx")
One column per warehouse (VN / FR / CN-EX-HK / UAE). Contact names: private memory only. Blue "please confirm" text (FR, CN, UAE contacts; FR sources; FR stickers) was left unchanged = not corrected.
- **Stored:** VN finished goods + raw materials; FR, CN, UAE finished goods only → raw materials are a Vietnam-only topic.
- **Comes from:** VN suppliers + Pack CN; FR Halama, Pack CN, Print; CN suppliers; UAE Pack CN → **Pack CN feeds VN, FR and UAE**.
- **Document:** PDF before arrival everywhere (CN also Excel); VN also paper with the goods.
- **Receiving today:** count cartons, enter in Excel (VN, FR, CN; UAE blank).
- **Locations:** VN and CN `A0303`; FR `A. 1. 1` (so naming is NOT the same everywhere; the app stores what is typed/scanned, but the shelf-label range only expands A.1.1-A.9.6 style).
- **Stock count:** VN finished goods random monthly, raw materials monthly; FR after each shipment; CN yearly.
- **Shipment request:** Merchandising, Excel (all). **Picking:** VN print packing list with inventory stock; CN print packing list with locations; FR / UAE blank. **Same cartons out**, packing list + invoice (all).
- **Raw materials to Production (VN):** paper request, issued by a Production member, approved by the Production Manager, recorded in the materials report. Full or partial units depending on the plan; leftovers come back with a paper request (item code + qty) and the goods. Likely = the "GR nn.yyyy" numbers on Out rows (to confirm).
- **Stickers:** VN roll 55 × 100 mm; FR A4 8 per sheet 105 × 74 mm; CN roll (size not given). **Wi-Fi on the floor: VN none** — only for now (Yohan, 7 Dec 2026: the factory is relocating; Wi-Fi will be installed). The app's offline queue covers the gap, so it is not a blocker; others blank.
- **Not answered:** Q13 volume, Q16 suppliers (whole rows empty), France picking, most UAE cells, "Material types" sheet. From the reports (Jan–Nov 2026, item lines, not cartons; the Trading CARTONS column is empty): raw materials ≈17 in / 18 out lines a week, 995 item codes, 67 suppliers (top 8 ≈ 74 % of receipts), units sheet / kg / piece / roll / box / litre; Print ≈12 in / 37 out; Trading ≈24 in / 29 out (in = mostly "transfer from print").
- The "2 Raw Material WH PRINT 04-12-2026.xlsx" she sent is identical to the 4 Dec copy.

## Ms Ly's answers to the 8 last questions (8 Dec 2026, "Copy of QR Tracking - last questions 7 Dec 2026.xlsx")
- Volume / suppliers: "can not confirm" (depends on production planning / Purchasing) → use the report figures as estimates.
- Q1 GR number: **yes** = Production's material request number; record it on each raw-material issue.
- Q2 raw material stickers: "everything that arrives must have a label showing what it is" → every unit gets a sticker (roll, bag, drum, carton); exact unit still to agree when building.
- Q3 Pack CN: no yes/no; she named Pack CN's Purchasing Manager as the contact (name in private memory) → Yohan to ask that person directly.
- Q4 PNK / PXK: VN numbers are pre-printed in the receive / delivery notebooks → keep typing them; FR and CN don't use them.
- Q5 shelf names: **"A0303" = Rack A, POSITION 03, LEVEL 03** (position before level — the opposite of France's A.1.1 Rack.Level.Position). Same in VN and CN.
- Q6 China sticker size: not answered (cell shows #VALUE!).
- Q7 France picks with the same printed pick list: yes.
- Q8 label existing stock: **30 Dec 2026 in Vietnam, France and China**.
- MD (Mr Sam) emailed 8 Dec 2026 08:5x that no meeting had been scheduled; Yohan set it for 8 Dec 2026, 3:30 PM.

## Open questions for Yohan (ask one at a time, when relevant)
1. "Pur" = Purchasing (Ms Ly, 25 Nov 2026), so "PUR WH" likely means the warehouse receiving purchased goods — confirm. Ms Ly asked for a live demo meeting (stock in → stickers → stock out).
2. Label printer and stock actually available (thermal model/size or A4 sticker sheets).
3. Phones vs scanner guns per warehouse; Wi-Fi quality on the floor.
4. Open access vs login (recommended: login, one account per warehouse).
5. Company IT rules on external cloud services (Firebase = Google Cloud).
6. Was the v1 Google Sheet backend ever used? (Only matters if old data needs importing.)

## Ms Ly's process sheet (26 Nov 2026, "QR project detail data (1).xlsx")
- **Inbound:** every location has its own QR. Goods arrive with a packing list / delivery note. **Overseas suppliers: PDF before the goods arrive. Local suppliers: paper delivery note with the goods (no PDF) → both PDF and photo are needed.** The system defines item code, description, packing spec, receiving date, supplier name, PO / invoice no., number of stickers. Paste a sticker on each carton; put away = scan the location QR, then the carton QRs. Export the list just received in the "QR in" layout (Record → "Received list (QR in) .xlsx").
- Her questions, all yes: count cartons per location (Stock page); scanning twice records once; a damaged sticker is reprinted with the same QR.
- **Outbound:** the shipping request comes from Merchandising ("Mer", the merchandiser team) as Excel: PO REF. (IDE… order/invoice no.), COMPONENT CODE (customer code), INTERNAL REF. (ILP code), Balance (qty), ETD, Place ship (customer). Upload it as the shipment's pick list → shows qty to pick, **stock on hand** and **locations, oldest stock first (FIFO)** (`pickSuggest`). After picking, scan all cartons → packing list.
- **Warehouses:** Idea L Pack B.V (France: phones, stickers 105 × 74 mm; goods come from a supplier, Pack CN and Print), Idea L Pack CN / EX / HK (one responsible person), IDEA L PACK MENA FZ LLC (UAE, run by an outside logistics company). Contact names are kept in Claude's private memory, not in this public repo. **Working language everywhere: English** (no Chinese / French screens needed).

## Boss's scope (MD email, 23 Nov 2026)
All warehouses of the group: China, Vietnam, France, UAE. Every operator scans the carton QR for each transaction: inbound, storage, pick up, outbound. Ms Ly (warehouse manager) defines the process; Yohan builds the tool. Review on Tue 1 Dec 2026. Built: inbound (production handoff + supplier receipt), transfer, outbound (shipment). Not built yet: storage locations, pick up. Ms Ly (25 Nov 2026): go live in **France, Vietnam and China**; UAE uses the same system later — today an outside logistics company runs the UAE warehouse. Risks: Google/Firebase blocked in mainland China, Spark quota, Chinese/French UI.

## Tracker (keep this up to date every session — Yohan relies on it)
Priority from 4 Dec 2026 (Yohan, after talking to the boss: "focus on what we lack, not what we have"): (1) **QR stickers go out with OUR PURCHASE ORDER** — when we buy, the order + the stickers go to the supplier together (who sends them is NOT decided: wait for the full process before giving any team new work); the supplier only sticks one on each carton when sending the goods. Never expect a supplier format or supplier data entry; never make anyone at Idea L Pack retype or copy-paste data (stickers come from the PO data we already have); (2) everything in every warehouse has a QR (existing stock labelled once); (3) every warehouse, China included (paid options OK). Packing list and pick list are done; don't add to them unless asked. Visual board: private artifact "QR Project Roadmap" (source `reference/roadmap/QR Project Roadmap.html`, git-ignored) — update it with this tracker every session.
Done
- [x] Supplier receipt: upload Excel (supplier packing list, Ms Ly's stock-in template, delivery packing list) → 1 sticker per carton → scan to confirm (25 Nov 2026)
- [x] 100 × 55 mm sticker default; TOTAL / ODD on the slip only
- [x] Storage: "Put away" record (type `putaway`: warehouse + location + scanned cartons; "Save & next shelf"); shelf QR labels `ILP-LOC:A.1.2` printed from the Stock page (ranges like A.1.1-A.9.6); Stock page = current stock by location (`currentStock`, `stockByLocation`), Excel export in the France report layout (one sheet per rack, French headers + internal code / description / total). Locations are stored without spaces (A.1.2) and shown "A. 1. 2" in the Excel (25 Nov 2026)
- [x] One standard for all warehouses (Ms Ly, 25 Nov 2026: "make 1 for all, not each warehouse 1 system; input the same file, export the same file, same format"): input = her "QR in" stock-in sheet (blank template downloadable from the Supplier receipt form and the Stock page); export = her "Stock data" sheet, one row per carton, Barcode number = carton ID (`cartonLedger`, `stockDataRows`, `STOCK_DATA_HEADER`, her spelling kept). Sticker content is the same everywhere; only the size differs per device: VN 100 × 55 mm barcode roll, France A4 sheet 8 per page 105 × 74 mm (preset `a4-8`, France's current stickers are IDEA L PACK layout: Reference No., Quantity (Pcs), Gross Weight, Dimension, Shipping Date, PO No.)
- [x] Read the supplier's PDF directly (Ms Ly, 26 Nov 2026: no retyping into Excel). `src/pdf.js` + vendored pdf.js 4.10.38 (`vendor/pdf.min.mjs`, `pdf.worker.min.mjs`, Apache-2.0) → `textToLines` / `linesToTable` (columns from the widest item row, header = best 1–6 lines above it) → `packingListLines`. Understands Vietnamese delivery notes (Phiếu xuất kho: code in the name column, "Thực xuất", "1.000" = 1000, Quy cách 600*400*360 mm → cm, ĐVT Hộp/Cái/Lọ/Cuộn; Biên bản giao hàng: Mã vật tư / Số lượng) and the supplier packing-list layout; PO from the document text (`docPO`). Pcs per carton / weights / size filled from the item list when the document lacks them, with a "please check" note. Tested: the real France PDF (12 lines, 781 cartons, all totals match) and a sample Phiếu xuất kho. Scanned PDFs and phone photos are not read yet (message says so).
- [x] Ms Ly's process sheet, 26 Nov 2026: supplier name + document no. read from the PDF (`docSupplier`, `docNumber`); merchandiser's shipping Excel accepted as pick list (PO REF / COMPONENT CODE / INTERNAL REF / Balance / Place ship → customer filled in); pick list shows stock on hand + FIFO locations; "Received list (QR in) .xlsx" export per receipt (`qrInRows`)
- [x] Ms Ly's answers (26 Nov 2026) built: **photos and scanned PDFs read inside the browser** (Tesseract.js 5.1.1 in `vendor/ocr/`, eng + vie, Apache-2.0; `src/ocr.js`; page mode 11 "sparse text" — the default mode skips bordered tables; then every item row is cropped into its own image and re-read as one line (mode 7) — this catches lone digits like "2" that mode 11 drops; the row reading only fills gaps (missing qty / unit / code) because on real photos it can grab the row number instead; the library's `rectangle` option reads table borders as text, so crop instead; straighten by median line slope; if the columns can't be lined up, `looseLines` reads code by code with the quantity after the unit word; unknown codes snap to the closest item code (`closestCode`, ≤2 characters); **no online AI** — Ms Ly said no). Tested on her two real photos: every code, quantity, unit, PO and supplier right, ~2 s each. **Opening a carton**: on a shipment, "Show cartons" → enter pieces taken; the carton keeps its QR and stays in stock with the rest (`currentStock`, `cartonLedger`, `cartonLocation` treat a scan with qty < full as partial); carton page shows "Opened · was N" and reprints with the quantity left. **1 sticker for the whole line** (raw materials, `line.oneLabel`, ppc = qty, not learned into the item list) + one-click button after reading a document. Location naming the same everywhere (Rack.Level.Position). FIFO by receiving date; production date for chemicals later (**don't raise it in the boss meeting** — Ms Ly). One item code per carton.
- [x] Practice mode + practice files (27 Nov 2026): `?practice=1` runs the app on a copy saved only in that browser (black PRACTICE MODE bar, Settings → Clear practice data, practice drafts kept apart); `reference/practice/` (git-ignored) holds 6 fake documents (sample item codes only) + "0 Practice script" with the exact numbers to expect. Found while testing: photos with uneven light / numbers against cell borders → second "cleaned" reading fills only missing or guessed quantities; "Customer PO" header no longer read as the PO; item pcs/carton and weights no longer learned from an odd-box row; opened-carton weights pro rata on the packing list
- [x] Ms Ly's meeting, 30 Nov 2026: **all group warehouses** in every warehouse list (`GROUP_WAREHOUSES` in `store.js`: PRO / PRINT / PACK Vietnam, FR France B.V., CN China, AE UAE MENA; grouped by country in the dropdowns; saved settings always get any missing group warehouse; never change a code once used). Settings → "This device works in" (`device.homeWh`): new records and the Stock page start from that warehouse. **Pick list for the floor**: "Print pick list" (A4, one row per shelf + item, shelf order, oldest stock first, cartons + qty, opened-carton pcs, tick box, not-enough-stock table, signatures) and "Pick list .xlsx" on the shipment form and page (`pickPlan`); a shipment can be saved with only a pick list (office prepares, floor picks and scans later). v1.8.0. Question sheet for Ms Ly (18 practical questions, PDF in `reference/review-1-dec/`)
- [x] Checked against Ms Ly's "QR project detail data (2).xlsx" (30 Nov 2026), every line of Inbound / Outbound / QR in / Stock data is covered. Her "Sheet3" lists CN, EX and HK as separate warehouses (one responsible person) → EX and HK added. Mer request ETD read (`etd`, fills the ship date) and shown on the pick list; pick list shows stock on hand ("physical inventory") per item. v1.8.1
- [x] Ms Ly's "test delivery 26.11.2026.xlsx" (30 Nov 2026) = Mer's delivery schedule (PO DATE, SO number, PO REF., COMPONENT CODE, INTERNAL REF., Balance, ETD confirm before, Confirm ETD buyer, Place ship, Deliveried, Customer confirm), one row per order, several places. Reader: lines marked Completed are left out (with a note), buyer ETD wins over "ETD confirm before", the same item on two POs = one pick row with both POs. Tested on her file: 9 rows → 2 Completed left out → 6 items, 43,462 pcs. v1.8.2
- [x] FIFO written on the pick list (Ms Ly, 2 Dec 2026): printed pick list titled "PICK LIST · FIFO", FIFO box (EN + VN), column "Stock-in date (FIFO)"; rows grouped by item, oldest stock-in date first, then shelf (was shelf order); same in the Excel pick list and on screen. Scanning a newer carton is still allowed (no warning yet). v1.8.4
- [x] Vietnamese quick guide + Vietnamese presentation (phone screens in Vietnamese) in `reference/review-1-dec/` (2 Dec 2026)
- [x] **Stock count** (workflow 5, 7 Dec 2026, v1.9.1): Stock page / Home / New menu → "Stock count" (`#/new/count`). A count is a `putaway` record with `count: true` (no Firestore rules change): scan the shelf, then every carton on it; live panel = expected / found / missing / extra, each extra says where the system had it (other shelf, no shelf, other warehouse, not in stock). Saving puts the scanned cartons on the shelf (wrong shelf fixed by the same scan); missing cartons are only reported, they stay in stock until found. Result kept on the record (`countResult`, snapshot) and shown on its page; "Save & count next shelf"; Records filter "Stock count". `shelfCount` in model.js, 6 tests (110 green). Not yet: count report Excel, counting a whole rack in one go
- [x] **Supplier stickers from the supplier's packing list** (4 Dec 2026, v1.9.0 — misread Yohan's idea: the stickers must start from OUR PO, see To build; this stays as a fallback when a supplier's list comes first): Purchasing sends the stickers (Yohan: "hypothetically Purchasing, for now" — not confirmed). Supplier receipt page → "Stickers for the supplier": carton table, "Save stickers as PDF" (page 1 = 4 picture steps + which carton numbers belong to which item; then A4 sheets 8 per page 105 × 74 mm, whatever the device's label size; PDF file named "Carton stickers - PO - supplier") and a ready-made English email (subject + message, copy buttons) — `supplierStickerRows`, `supplierEmail` (model.js, tested), `supplierPackHTML` (print.js). Inbound stickers show the receipt PO when the line has none. A receipt saved before arrival is the "expected" receipt (status "Awaiting warehouse receipt")
- [x] Pick up: on a shipment, upload the delivery packing list as a pick list (`rec.pick`, `pickProgress`); scanning warns on items not on the list / too many; the shipment page shows short / complete (25 Nov 2026)

- [x] **Shelf labels for A0303 names** (8 Dec 2026, v1.9.2): Stock page range `A0101-A0905` = rack A, positions 01–09 × levels 01–05 (position before level, Ms Ly); France `A.1.1-A.9.6` unchanged; every shelf label prints a small line saying what the name means ("Rack A · Position 03 · Level 02"). `expandLocs`, `locParts` in model.js, 6 tests (119 green)

- [x] **Label existing stock (opening stock, for 30 Dec 2026)** (8 Dec 2026, v1.9.3): Stock page / New menu → "Label existing stock" (`#/new/opening`). A supplier receipt with `opening: true` (no rules change; `recKind`): no supplier / PO / PNK fields; upload the "QR in" sheet (Location + original stock-in date per line); lines sorted shelf by shelf (`openingSort`) so stickers print in walking order; panel shows shelves / lines / stickers and warns on no shelf, no stock-in date (FIFO), no pcs/carton, more than 3,000 cartons (split per rack) (`openingChecks`); sticker DATE = original stock-in date, footer "OPENING STOCK"; not a stock-report movement (`movementBlocks` skips it); record page → "Check a shelf (stock count)". Stock-in date box added on inbound lines. Walked through in practice mode: upload → stickers in shelf order → count A0101 found / missing / extra right. 127 tests green

Waiting on Yohan
- [x] Sent Ms Ly the email (7 Dec 2026, team on copy; plain text, written in chat 7 Dec: short overview of the 6 workflows for the people on copy, no deadline, "as soon as possible") + `reference/process-7-dec/Warehouse process - 7 workflows.pdf` (one page per workflow; PNGs and source `workflows.html` alongside) + `QR Tracking - last questions (7 Dec 2026).xlsx` (8 questions, yellow cells, drop-downs: GR number, raw material sticker unit, Pack CN labelling at source, PNK/PXK numbering, A0303 meaning, CN sticker size, FR picking, date to label existing stock; plus confirm the volume / supplier figures)
- [x] Pushed v1.7.0 (live 27 Nov 2026)
- [x] Published the new `firestore.rules` in the Firebase console (27 Nov 2026, 12:52; the live rules only allowed handoff/transfer/shipment, so supplier receipts and put-aways could not save to the shared database; the live DB had only 3 handoff records)
- [x] In-app camera fixed (27 Nov 2026): `vendor/qr-scanner-worker.min.js` was cut off since the first commit, so the live camera never decoded on iPhone/Safari (Android Chrome used its built-in reader). Replaced with the complete qr-scanner 1.4.2 files; added "Scan with photo" backup (phone's own camera → read QR from the photo)
- [x] Pushed v1.7.2; in-app camera works on the iPhone (Yohan, 30 Nov 2026)
- [x] Pushed v1.9.2 (live 8 Dec 2026: sw.js v1.9.2 — FIFO pick list, supplier stickers, stock count, A0303 shelf labels)
- [ ] Push v1.9.3 (label existing stock) — in `main` since 8 Dec 2026, 127 tests green, no Firestore rules / config change; Yohan only presses Push in GitHub Desktop
- [ ] Send the Vietnamese quick guide + presentation to the team
- [x] Pushed v1.8.1 (checked live 30 Nov 2026: sw.js v1.8.1, all 8 warehouses, pick list buttons, no console errors)
- [ ] Ask Ms Ly the 18 questions (`reference/review-1-dec/Questions for Ms Ly - warehouse process.pdf`), above all: where are CN / EX / HK, is PUR WH separate, pick list on paper or phone
- [x] Meeting with Ms Ly done (30 Nov 2026): showed the full system; she asked for the pick list print / Excel and all warehouses in the system (both built same day)
- [ ] Send Ms Ly the update message + "Quick guide - Carton QR Tracking.pdf" (1 page per step, 0–7 + tips; in `reference/review-1-dec/`) + the question sheet
- [ ] The live database has a test supplier receipt "PS-PRACTICE-02" (30 Nov 2026, 5 cartons → PRINT). Void it before real data goes in (ask Yohan first)
- [ ] Do the practice script (`reference/practice/0 Practice script`) until smooth
- [ ] Phone + barcode-printer test with Yohan before the Teams demo (Fri 27 Nov 2026, 11:00, proposed to Ms Ly) — Round 6 of the practice script
- [ ] Teams demo with Ms Ly before the end of the week of 23 Nov 2026 (promised): Excel upload → stickers → scan receipt → shipment scan → packing list
- [ ] Send the email asking Ms Ly to collect info from China / France / UAE (reply-all on the MD's thread, due Fri 27 Nov)
- [ ] Switch on login mode before real POs go in

Waiting on Ms Ly
- [x] Raw materials (VN): how they are issued to Production — answered 7 Dec 2026 (see "Ms Ly's answers")
- [ ] Still blank after 7 Dec answers: Q13 volume, Q16 suppliers (can be filled from the reports — ask her only to confirm), France picking, UAE, Wi-Fi in FR / CN, CN sticker size, confirm FR / CN / UAE contacts
- [ ] Info per warehouse (China, France, UAE): contact, inbound docs, locations, pick up, outbound, volume, equipment, stock report, language
- [ ] What does "GR nn.yyyy" mean (column "Shipping Docs" on stock-out rows, mostly raw material issued to Production)? Should the app store it when stock goes out? (found 5 Dec 2026)
- [ ] PNK / PXK numbers: the app already has the fields (typed in). Does the warehouse want to keep typing the number from their own system, or should the app number them? (5 Dec 2026)
- [ ] Copy Yohan directly on the stock reports (product + raw materials) — Yohan's father asked her by email, 5 Dec 2026

To build (in order)
- [ ] Raw materials issue to Production + leftover returns (workflow 6, Vietnam only; reuse opened-carton logic). Waits on Q1 (GR number) and Q2 (sticker unit)
- [ ] **Stickers from our purchase order (redesign, 4 Dec 2026)**: PO line → unique stickers (expected cartons from the item's pcs/carton + spares; unused spares thrown away) sent with the PO; supplier sticks one per carton of that item; scan on arrival = item + PO known, qty per carton = standard, only odd cartons corrected; received total checked against the PO / delivery note. Don't build the final version until the answers are in (Yohan, 4 Dec): how POs are made today (system / Excel / PDF / paper), who sends POs to suppliers, typical carton info per item. Meanwhile: pre-test with practice data and keep a ready solution per possible answer (board section "If they answer… we do…")
- [ ] (superseded idea, keep as fallback only) Supplier stickers phase 2: supplier link for local suppliers with no packing list in advance (they enter cartons per item and print). Also: mark which receipts had stickers sent (now only counted in `printed.supplierPack`)
- [ ] China: (1) free test of the live link by the China team (office Wi-Fi + 4G, company VPN?); (2) if blocked: Hong Kong relay server (~US$10–30/month, no licence); (3) last resort: mainland cloud + ICP licence via Idea L Pack CN
- [ ] Optional (offered to Yohan 2 Dec 2026): warn when a newer carton is scanned while older stock of the item exists
- [ ] FIFO by production date for chemicals (after the review; Ms Ly asked not to mention it to the boss)
- [ ] Warn before saving a record with ~3,000+ scanned cartons (Firestore 1 MB per document ≈ 4,000 scans); suggest splitting
- [ ] Set a Firebase budget alert (~$5) if the project ever moves to the pay-as-you-go plan. Storage answer for the review (25 Nov 2026): free Spark plan is enough (1 save per record, not per carton; ~100–300 MB/year)
- [ ] Review pack for Tue 1 Dec 2026 — deck made 29 Nov (private artifact, 13 slides, go-live dates left as [date] for Ms Ly to agree) + Yohan's private study guide (artifact): what is built, gaps, risks (China network, quota, IT approval, languages), go-live date per country
- [ ] Later: pallet QR (scan one pallet = all its cartons). (Chinese / French screens not needed — Ms Ly: English everywhere.)

## Later (designed for, not built)
In/Out/Rejected stock balances, warehouse locations (vị trí), QC hold/release (QC sorting sheet, "Request No" = GR number), confirmation stages, per-person accounts, archiving records older than N months from the in-memory list.

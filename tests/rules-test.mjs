// Firestore rules test (ChatGPT round 6, N19). Runs against a FRESH local Firestore emulator only:
//   java -jar <cloud-firestore-emulator.jar> --host 127.0.0.1 --port 18186 --project_id demo-ilp-review6 --rules firestore.rules
//   node tests/rules-test.mjs
// Sends synthetic writes to 127.0.0.1:18186 (never the live database). Signed-in people are simulated with the
// emulator's unsigned test tokens; "owner" (emulator admin) only seeds the staff list, as an admin would in the console.
const PROJECT = 'demo-ilp-review6';
const DB = `projects/${PROJECT}/databases/(default)/documents`;
const URL_ = `http://127.0.0.1:18186/v1/${DB}`;
if (!/^http:\/\/127\.0\.0\.1:/.test(URL_)) throw new Error('local emulator only');

const val = (x) => x === null ? { nullValue: null } : typeof x === 'boolean' ? { booleanValue: x } : typeof x === 'string' ? { stringValue: x }
  : typeof x === 'number' ? (Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x })
  : Array.isArray(x) ? { arrayValue: { values: x.map(val) } } : { mapValue: { fields: fields(x) } };
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, val(v)]));
// Each write keeps its plain content (not sent), so the test knows what the server last accepted.
const set = (path, obj) => Object.defineProperty({ update: { name: `${DB}/${path}`, fields: fields(obj) } }, '_plain', { value: { path, obj } });
const last = new Map(); // record id → the record as the server last accepted it
const del = (path) => ({ delete: `${DB}/${path}` });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (email) => {
  if (!email) return null;
  if (email === 'owner') return 'owner';
  const now = Math.floor(Date.now() / 1000), uid = email.replace(/\W/g, '');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, auth_time: now, user_id: uid, sub: uid, iat: now, exp: now + 3600, email, email_verified: true, firebase: { identities: { email: [email] }, sign_in_provider: 'password' } })}.`;
};
async function commit(who, ...writes) {
  const t = token(who);
  const r = await fetch(`${URL_}:commit`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify({ writes }) });
  if (r.status === 200) for (const w of writes) if (w._plain && w._plain.path.startsWith('records/')) last.set(w._plain.path.slice(8), w._plain.obj);
  return r.status;
}
async function read(path) {
  const r = await fetch(`${URL_}/${path}`, { headers: { Authorization: 'Bearer owner' } });
  return r.ok ? r.json() : null;
}
let failed = 0, passed = 0;
async function expect(name, got, want) {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? '✓' : '✗'} ${name}: ${got}${ok ? '' : ` (expected ${want})`}`);
}

const OP = 'op@test.example', OTHER = 'print@test.example', SUP = 'sup@test.example', ADMIN = 'admin@test.example';
const rec = (id, extra) => ({ id, status: 'active', lines: [], scans: [], history: [], rev: 1, ...extra });
// What the app sends with every posting (round 8, N27): a new record has one history line by the person; a change
// keeps the receipt, print counts and creation time, moves the revision by one and adds one history line.
const audit = (id, by) => {
  const p = last.get(id);
  if (!p) return { history: [{ at: 1, action: 'created', by }], rev: 1 };
  const keep = Object.fromEntries(['receipt', 'receivedBy', 'printed', 'lastPrintedAt', 'createdAt'].filter((k) => k in p).map((k) => [k, p[k]]));
  return { ...keep, history: [...(p.history || []), { at: (p.history || []).length + 1, action: 'edited', by }], rev: (p.rev || 1) + 1 };
};
const posted = (id, whMap, key, by = OP, extra = {}) => ({ post: whMap, seqs: Object.fromEntries(Object.entries(whMap).map(([w, n]) => [w, [n]])), postKey: key, postBy: by, ...audit(id, by), ...extra });
const head = (wh, seq, last) => set(`heads/${wh}`, { seq, last, at: 1 });
const op = (key, id, post, by = OP) => set(`ops/${key}`, { id, post, sig: '1', by, at: 1 });
const ship70 = (id, n, key, by = OP) => set(`records/${id}`, rec(id, { type: 'shipment', fromWh: 'PACK', toWh: '', scans: [{ cid: 'ABCD1234-1-1', code: 'X', qty: 70 }], ...posted(id, { PACK: n }, key, by) }));

// Staff list (an admin's job; the first admin is entered by hand in the console)
await expect('seed staff (emulator admin)', await commit('owner',
  set(`staff/${OP}`, { role: 'operator', whs: ['PACK'], name: 'Operator', active: true }),
  set(`staff/${OTHER}`, { role: 'operator', whs: ['PRINT'], name: 'Print', active: true }),
  set(`staff/${SUP}`, { role: 'supervisor', whs: ['PACK'], name: 'Sup', active: true }),
  set(`staff/${ADMIN}`, { role: 'admin', whs: [], name: 'Admin', active: true })), 200);

// Old records sealed by an admin (round 7, N20): nothing is posted before.
const receipt0 = set('records/SEAL0001', rec('SEAL0001', { type: 'inbound', fromWh: '', toWh: 'PACK', ...posted('SEAL0001', { PACK: 1 }, 'key-seal-0001') }));
await expect('R7 N20: posting before the old records are sealed → refused', await commit(OP, receipt0, head('PACK', 1, 'SEAL0001'), op('key-seal-0001', 'SEAL0001', { PACK: 1 })), 403);
await expect('R7 N20: an operator cannot seal', await commit(OP, set('meta/legacy', { ids: [], count: 0, at: 1, by: OP })), 403);
await expect('R7 N20: the admin seals the old records', await commit(ADMIN, set('meta/legacy', { ids: [], count: 0, at: 1, by: ADMIN })), 200);

const receipt = set('records/ABCD1234', rec('ABCD1234', { type: 'inbound', fromWh: '', toWh: 'PACK', lines: [{ ln: 1, code: 'X', qty: 100, ppc: 100 }], ...posted('ABCD1234', { PACK: 1 }, 'key-receipt-01') }));
await expect('N19 anonymous: correct receipt + counter + op → refused', await commit(null, receipt, head('PACK', 1, 'ABCD1234'), op('key-receipt-01', 'ABCD1234', { PACK: 1 })), 403);
await expect('signed-in operator, PACK: receipt + counter + op → accepted', await commit(OP, receipt, head('PACK', 1, 'ABCD1234'), op('key-receipt-01', 'ABCD1234', { PACK: 1 })), 200);
await expect('N19 kit "wrong seq" (claims PACK 99, no counter)', await commit(OP, ship70('BAD00001', 99, 'key-bad-0001')), 403);
await expect('N19 kit "ship A no counter" (reuses PACK 1, no counter write)', await commit(OP, ship70('SHIP0001', 1, 'key-ship-0001')), 403);
await expect('N19 kit "ship B no counter", anonymous', await commit(null, ship70('SHIP0002', 1, 'key-ship-0002')), 403);
await expect('N19 kit "two records one step" (both claim PACK 2, one counter move)', await commit(OP, ship70('SHIP0003', 2, 'key-ship-0003'), ship70('SHIP0004', 2, 'key-ship-0004'), head('PACK', 2, 'SHIP0003'), op('key-ship-0003', 'SHIP0003', { PACK: 2 }), op('key-ship-0004', 'SHIP0004', { PACK: 2 })), 403);
await expect('N19 kit "no warehouses" (shipment with a scan, no fromWh)', await commit(OP, set('records/SHIP0005', rec('SHIP0005', { type: 'shipment', scans: [{ cid: 'ABCD1234-1-1', qty: 70 }], postKey: 'key-ship-0005', postBy: OP }))), 403);
await expect('counter jump PACK 1 → 3', await commit(OP, ship70('SHIP0006', 3, 'key-ship-0006'), head('PACK', 3, 'SHIP0006'), op('key-ship-0006', 'SHIP0006', { PACK: 3 })), 403);
await expect('counter moved alone (no record)', await commit(OP, head('PACK', 2, 'ABCD1234')), 403);
await expect('record written under someone else\'s name (postBy)', await commit(OP, ship70('SHIP0007', 2, 'key-ship-0007', SUP), head('PACK', 2, 'SHIP0007'), op('key-ship-0007', 'SHIP0007', { PACK: 2 }, SUP)), 403);
await expect('operator of PRINT ships from PACK (no permission there)', await commit(OTHER, ship70('SHIP0008', 2, 'key-ship-0008', OTHER), head('PACK', 2, 'SHIP0008'), op('key-ship-0008', 'SHIP0008', { PACK: 2 }, OTHER)), 403);
await expect('operation result without its record', await commit(OP, op('key-lonely-01', 'ABCD1234', { PACK: 1 })), 403);

// The ordinary race through the app: first 70 posted at 2, the second phone (still at 1) is refused
await expect('first 70 of 100, posted at PACK 2 → accepted', await commit(OP, ship70('SHIP0010', 2, 'key-ship-0010'), head('PACK', 2, 'SHIP0010'), op('key-ship-0010', 'SHIP0010', { PACK: 2 })), 200);
await expect('second 70 still claiming PACK 2 (stale phone) → refused', await commit(SUP, ship70('SHIP0011', 2, 'key-ship-0011', SUP), head('PACK', 2, 'SHIP0011'), op('key-ship-0011', 'SHIP0011', { PACK: 2 }, SUP)), 403);
await expect('the same operation ID used again → refused', await commit(OP, ship70('SHIP0012', 3, 'key-ship-0010'), head('PACK', 3, 'SHIP0012'), op('key-ship-0010', 'SHIP0012', { PACK: 3 })), 403);
const h = await read('heads/PACK');
await expect('PACK counter after the race', h && h.fields.seq.integerValue, '2');

// Deletes and small updates
await expect('N21 delete a record', await commit(OP, del('records/SHIP0010')), 403);
await expect('N21 overwrite as a "deleted" marker (posted)', await commit(OP, set('records/SHIP0010', rec('SHIP0010', { type: 'shipment', fromWh: 'PACK', toWh: '', deleted: true, ...posted('SHIP0010', { PACK: 3 }, 'key-del-0001'), seqs: { PACK: [2, 3] } })), head('PACK', 3, 'SHIP0010'), op('key-del-0001', 'SHIP0010', { PACK: 3 })), 403);
const base = last.get('ABCD1234');
const h1 = [...base.history, { action: 'received' }];
await expect('receipt confirmed (receipt + receivedBy + one history line, rev +1)', await commit(OP, set('records/ABCD1234', { ...base, rev: 2, receipt: { by: 'A', ids: ['ABCD1234-1-1'] }, receivedBy: 'A', history: h1 })), 200);
await expect('receipt update that also changes the lines (stock) → refused', await commit(OP, set('records/ABCD1234', { ...base, rev: 3, receipt: { by: 'A', ids: [] }, receivedBy: 'A', history: [...h1, { action: 'x' }], lines: [{ ln: 1, code: 'X', qty: 300, ppc: 150 }] })), 403);
await expect('receipt by an operator of another warehouse → refused', await commit(OTHER, set('records/ABCD1234', { ...base, rev: 3, receipt: null, receivedBy: 'A', history: [...h1, { action: 'receipt-cleared' }] })), 403);
await expect('print count (+1, rev +1)', await commit(OP, set('records/ABCD1234', { ...base, rev: 3, receipt: { by: 'A', ids: ['ABCD1234-1-1'] }, receivedBy: 'A', history: h1, printed: { labels: 1 }, lastPrintedAt: 5 })), 200);

// N22: a stock edit must move the counter of EVERY warehouse it touches (old and new)
const rcPosted = { ...base, rev: 4, receipt: { by: 'A', ids: ['ABCD1234-1-1'] }, receivedBy: 'A', history: h1, printed: { labels: 1 }, lastPrintedAt: 5 };
await expect('receipt moved PACK → PRINT, only PACK counter moved', await commit(SUP, set('records/ABCD1234', { ...rcPosted, toWh: 'PRINT', post: { PACK: 3 }, seqs: { PACK: [1, 3] }, postKey: 'key-edit-0001', postBy: SUP }), head('PACK', 3, 'ABCD1234'), op('key-edit-0001', 'ABCD1234', { PACK: 3 }, SUP)), 403);

// Master data and settings
await expect('operator changes shared settings', await commit(OP, set('meta/settings', { origin: 'X' })), 403);
await expect('admin changes shared settings', await commit(ADMIN, set('meta/settings', { origin: 'VIETNAM' })), 200);
await expect('operator imports the item list', await commit(OP, set('itemChunks/v1_0', { version: 'v1', i: 0, data: '[]' })), 403);
await expect('supervisor imports the item list', await commit(SUP, set('itemChunks/v1_0', { version: 'v1', i: 0, data: '[]' })), 200);
await expect('operator gives itself admin rights', await commit(OP, set(`staff/${OP}`, { role: 'admin', whs: [], name: 'Me', active: true })), 403);
await expect('admin adds a person', await commit(ADMIN, set('staff/new@test.example', { role: 'operator', whs: ['FR'], name: 'New', active: true })), 200);
await expect('signed in but not on the staff list → cannot read records', (await fetch(`${URL_}/records/ABCD1234`, { headers: { Authorization: `Bearer ${token('stranger@test.example')}` } })).status, 403);

// ── Round 7 (N26, N27, N16) ──
const seqOf = async (w) => Number(((await read(`heads/${w}`)) || { fields: { seq: { integerValue: '0' } } }).fields.seq.integerValue);
let n7 = (await seqOf('PACK')) + 1;
const inb = (id, post, key, by = OP) => set(`records/${id}`, rec(id, { type: 'inbound', toWh: 'PACK', ...posted(id, post, key, by) }));
await expect('R7 N26: posted record + counter WITHOUT an operation result → refused', await commit(OP, inb('R7NOOP01', { PACK: n7 }, 'r7-key-noops-1'), head('PACK', n7, 'R7NOOP01')), 403);
await expect('R7 N26: reused operation key, its result not written again → refused', await commit(OP, inb('R7REUS01', { PACK: n7 }, 'key-receipt-01'), head('PACK', n7, 'R7REUS01')), 403);
await expect('R7 N26: operation result naming another posting → refused', await commit(OP, inb('OPPST001', { PACK: n7 }, 'key-oppst-01'), head('PACK', n7, 'OPPST001'), op('key-oppst-01', 'OPPST001', { PACK: n7 + 5 })), 403);
await expect('R7 N26: operation result under another person → refused', await commit(OP, inb('OPBY0001', { PACK: n7 }, 'key-opby-001'), head('PACK', n7, 'OPBY0001'), op('key-opby-001', 'OPBY0001', { PACK: n7 }, SUP)), 403);
await expect('R7 N27: PACK receipt also advancing PRINT → refused', await commit(OP, inb('R7EXTR01', { PACK: n7, PRINT: 1 }, 'r7-key-extra-001'), head('PACK', n7, 'R7EXTR01'), head('PRINT', 1, 'R7EXTR01'), op('r7-key-extra-001', 'R7EXTR01', { PACK: n7, PRINT: 1 })), 403);
await expect('R7 control: the same receipt, PACK only, with its operation result → accepted', await commit(OP, inb('R7EXTR01', { PACK: n7 }, 'r7-key-extra-002'), head('PACK', n7, 'R7EXTR01'), op('r7-key-extra-002', 'R7EXTR01', { PACK: n7 })), 200);
await expect('R7 N27: operator overrides an item reference → refused', await commit(OP, set('items/X', { code: 'X', ref: 'edited', ppc: 500 })), 403);
await expect('R7 N27 control: operator saves learned carton size / weights → accepted', await commit(OP, set('items/X', { code: 'X', ppc: 500, gw: 12.5, l: 40, w: 30, h: 20 })), 200);
await expect('R7 N27: operator changes the description of an existing item → refused', await commit(OP, set('items/X', { code: 'X', ppc: 500, gw: 12.5, l: 40, w: 30, h: 20, desc: 'changed' })), 403);
await expect('R7 N27 control: supervisor sets the reference → accepted', await commit(SUP, set('items/X', { code: 'X', ppc: 500, ref: 'REF-1' })), 200);
const cur = await read('records/ABCD1234');
const revNow = Number(cur.fields.rev.integerValue);
const printedNow = Number(((cur.fields.printed || {}).mapValue || { fields: { labels: { integerValue: '0' } } }).fields.labels.integerValue);
await expect('R7 N27: PRINT operator sets a PACK print count to 900 → refused', await commit(OTHER, set('records/ABCD1234', { ...rcPosted, rev: revNow + 1, printed: { labels: 900 }, lastPrintedAt: 8 })), 403);
await expect('R7 N27: PACK operator jumps the print count by 2 → refused', await commit(OP, set('records/ABCD1234', { ...rcPosted, rev: revNow + 1, printed: { labels: printedNow + 2 }, lastPrintedAt: 8 })), 403);
await expect('R7 N27 control: PACK operator, print count +1 → accepted', await commit(OP, set('records/ABCD1234', { ...rcPosted, rev: revNow + 1, printed: { labels: printedNow + 1 }, lastPrintedAt: 8 })), 200);
n7 = (await seqOf('PACK')) + 1;
const pickShip = (qty, num, seqs, key, by = OP, extra = {}) => set('records/R7PICK01', rec('R7PICK01', { type: 'shipment', fromWh: 'PACK', pick: qty === null ? [] : [{ code: 'X', qty }], ...posted('R7PICK01', { PACK: num }, key, by), seqs: { PACK: seqs }, ...extra }));
await expect('R7 N16 setup: operator saves a shipment with pick 20', await commit(OP, pickShip(20, n7, [n7], 'r7-key-pick-001'), head('PACK', n7, 'R7PICK01'), op('r7-key-pick-001', 'R7PICK01', { PACK: n7 })), 200);
await expect('R7 N16: operator raises the saved pick 20 → 80 → refused', await commit(OP, pickShip(80, n7 + 1, [n7, n7 + 1], 'r7-key-pick-002'), head('PACK', n7 + 1, 'R7PICK01'), op('r7-key-pick-002', 'R7PICK01', { PACK: n7 + 1 })), 403);
await expect('R7 N16: operator removes the saved pick → refused', await commit(OP, pickShip(null, n7 + 1, [n7, n7 + 1], 'r7-key-pick-003'), head('PACK', n7 + 1, 'R7PICK01'), op('r7-key-pick-003', 'R7PICK01', { PACK: n7 + 1 })), 403);
await expect('R7 N16 control: operator note edit, pick unchanged → accepted', await commit(OP, pickShip(20, n7 + 1, [n7, n7 + 1], 'r7-key-pick-004', OP, { remark: 'ok' }), head('PACK', n7 + 1, 'R7PICK01'), op('r7-key-pick-004', 'R7PICK01', { PACK: n7 + 1 })), 200);
await expect('R7 N16 control: supervisor raises it → accepted', await commit(SUP, pickShip(80, n7 + 2, [n7, n7 + 1, n7 + 2], 'r7-key-pick-005', SUP), head('PACK', n7 + 2, 'R7PICK01'), op('r7-key-pick-005', 'R7PICK01', { PACK: n7 + 2 }, SUP)), 200);

// ── Round 8 (N27): a full posted change cannot rewrite the audit fields, each one tested on its own ──
{
  const full = async (name, change, who = OP) => {
    const n = (await seqOf('PACK')) + 1, key = 'r8-key-' + Math.random().toString(36).slice(2, 10);
    const good = { ...last.get('R7EXTR01'), ...posted('R7EXTR01', { PACK: n }, key, who), seqs: { PACK: [...((last.get('R7EXTR01').seqs || {}).PACK || []), n] }, note: 'r8' };
    return expect(name, await commit(who, set('records/R7EXTR01', change(good)), head('PACK', n, 'R7EXTR01'), op(key, 'R7EXTR01', { PACK: n }, who)), name.includes('control') ? 200 : 403);
  };
  const before = last.get('R7EXTR01');
  await expect('R8 setup: print count +1 on R7EXTR01', await commit(OP, set('records/R7EXTR01', { ...before, rev: before.rev + 1, printed: { labels: 1 }, lastPrintedAt: 9 })), 200);
  await full('R8 N27: posted change that resets the print count → refused', (g) => ({ ...g, printed: {} }));
  await full('R8 N27: posted change that raises the print count → refused', (g) => ({ ...g, printed: { labels: 900 } }));
  await full('R8 N27: posted change that sets lastPrintedAt → refused', (g) => ({ ...g, lastPrintedAt: 1 }));
  await full('R8 N27: posted change that adds a receipt → refused', (g) => ({ ...g, receipt: { by: 'X', ids: [] } }));
  await full('R8 N27: posted change that empties the history → refused', (g) => ({ ...g, history: [] }));
  await full('R8 N27: posted change that adds no history line → refused', (g) => ({ ...g, history: last.get('R7EXTR01').history }));
  await full('R8 N27: posted change that rewrites an old history line → refused', (g) => ({ ...g, history: [{ at: 1, action: 'created', by: SUP }, ...g.history.slice(1)] }));
  await full('R9: posted change that keeps every old history line but swaps their order → refused', (g) => ({ ...g, history: [g.history[1], g.history[0], ...g.history.slice(2)] }));
  await full('R8 N27: posted change whose new history line names someone else → refused', (g) => ({ ...g, history: [...g.history.slice(0, -1), { ...g.history.slice(-1)[0], by: SUP }] }));
  await full('R8 N27: posted change that adds two history lines → refused', (g) => ({ ...g, history: [...g.history, { at: 99, action: 'x', by: OP }] }));
  await full('R8 N27: posted change with the revision not +1 → refused', (g) => ({ ...g, rev: g.rev + 5 }));
  await full('R8 N27: posted change that changes the creation time → refused', (g) => ({ ...g, createdAt: 12345 }));
  await full('R8 N27: all of them together → refused', (g) => ({ ...g, printed: { labels: 900 }, history: [], rev: 1, receipt: null, createdAt: 1 }));
  await full('R8 N27 control: a valid note edit (receipt / prints / history kept, one line added) → accepted', (g) => g);
  const nc = (await seqOf('PACK')) + 1;
  const mk = (id, extra) => set(`records/${id}`, rec(id, { type: 'inbound', toWh: 'PACK', ...posted(id, { PACK: nc }, 'r8-key-new-' + id), ...extra }));
  await expect('R8 N27: new record that starts with a print count → refused', await commit(OP, mk('R8NEWP01', { printed: { labels: 5 } }), head('PACK', nc, 'R8NEWP01'), op('r8-key-new-R8NEWP01', 'R8NEWP01', { PACK: nc })), 403);
  await expect('R8 N27: new record that starts with a receipt → refused', await commit(OP, mk('R8NEWR01', { receipt: { by: 'X', ids: [] } }), head('PACK', nc, 'R8NEWR01'), op('r8-key-new-R8NEWR01', 'R8NEWR01', { PACK: nc })), 403);
  await expect('R8 N27: new record with a made-up history → refused', await commit(OP, mk('R8NEWH01', { history: [{ at: 1, action: 'created', by: SUP }, { at: 2, action: 'edited', by: OP }] }), head('PACK', nc, 'R8NEWH01'), op('r8-key-new-R8NEWH01', 'R8NEWH01', { PACK: nc })), 403);
  await expect('R8 N27 control: a new record as the app sends it → accepted', await commit(OP, mk('R8NEWOK1', {}), head('PACK', nc, 'R8NEWOK1'), op('r8-key-new-R8NEWOK1', 'R8NEWOK1', { PACK: nc })), 200);
}

// Known limit (documented): rules cannot add up quantities. A hand-made request from a VALID account that
// moves the counter correctly is accepted even if the carton is already empty. The app never sends it (it
// checks the complete history first); stopping it on the server needs Cloud Functions (paid plan).
const nl = (await seqOf('PACK')) + 1;
await expect('KNOWN LIMIT (N19, open): correctly sequenced hand-made 70 from an emptied carton (valid account) is still accepted', await commit(OP, ship70('SHIP0020', nl, 'key-ship-0020'), head('PACK', nl, 'SHIP0020'), op('key-ship-0020', 'SHIP0020', { PACK: nl })), 200);

console.log(failed ? `${failed} failed, ${passed} passed` : `All ${passed} rules checks passed`);
process.exitCode = failed ? 1 : 0;

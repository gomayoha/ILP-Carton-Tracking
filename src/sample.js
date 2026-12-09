// Demo data (DEMO / practice mode) and the historical format examples used by the tests.
//  • sampleRecords(): a fresh, fictional, connected demo, dated today, that passes the normal save checks
//    (ChatGPT round 8, N28): one production handoff into PRINT, put away on A.1.1, four cartons moved to PACK,
//    a shipment of 360 (three cartons as they are + 60 taken from a fourth carton and repacked into two new
//    cartons of 30). Every total shown agrees: stock, stock rows, carton lookup.
//  • historicalExamples(): the two real paper documents (slip Số 0001955 of 7 Sep 2026 and packing list
//    IDE0004000 of 11 Sep 2026), kept ONLY as format examples for the tests (notation, packing list layout).
//    They are not a connected story (the handoff has lines without pcs per carton, the shipment's repacked
//    lines have no source cartons) and are never loaded as the demo. Customer name replaced (public repo).

import { itemToRow } from './store.js';
import { today } from './util.js';

export const SAMPLE_ITEMS = [
  { code: 'ILPLOV02150003', ref: '9010780009', desc: 'Printed box', uom: 'piece', ppc: 100 },
  { code: 'ILPPTX02019018', ref: '9140260041', desc: 'Printed paper card', uom: 'piece' },
  { code: 'ILPPTX02021060', ref: '9140290150', desc: 'Printed paper card', uom: 'piece' },
  { code: 'ILPLOV02031208', ref: '9141300217', desc: 'Printed box', uom: 'piece' },
  { code: 'ILPLOV02394002', ref: '9142690002', desc: 'Printed box', uom: 'piece' },
  { code: 'ILPDIM13033191', ref: '9090070468', desc: 'Printed hanger collar', uom: 'piece', ppc: 900, l: 35, w: 25, h: 27, nw: 8.95, gw: 9.45, cust: 'Sample Customer' },
  { code: 'ILPDIM13033192', ref: '9090070469', desc: 'Printed hanger collar', uom: 'piece', ppc: 900, l: 35, w: 25, h: 27, nw: 8.95, gw: 9.45, cust: 'Sample Customer' },
].map(itemToRow);

// Items of the demo (fictional codes, so they can never be mistaken for real stock).
export const DEMO_ITEMS = [
  { code: 'DEMO-BOX-01', ref: 'DEMO-REF-01', desc: 'Demo printed box', uom: 'piece', ppc: 100, l: 40, w: 30, h: 25, nw: 5.2, gw: 5.6, cust: 'Demo Customer' },
  { code: 'DEMO-CARD-02', ref: 'DEMO-REF-02', desc: 'Demo paper card', uom: 'piece', ppc: 200, l: 30, w: 20, h: 15, nw: 3.1, gw: 3.4 },
].map(itemToRow);

export const DEMO_FIRST = 'DEMXH001';

// The demo story, dated today (so the dashboard shows it), one record after the other.
// Times are minutes BEFORE loading (not fixed clock hours): anything recorded after loading the demo comes after it
// in the history, whatever the time of day.
export function sampleRecords(day = today(), now = Date.now()) {
  const at = (h) => now - (4 - h) * 10 * 6e4;
  const hist = (t) => [{ at: t, action: 'created', device: 'demo' }];
  const box = { code: 'DEMO-BOX-01', ref: 'DEMO-REF-01', desc: 'Demo printed box', unit: 'piece' };
  const card = { code: 'DEMO-CARD-02', ref: 'DEMO-REF-02', desc: 'Demo paper card', unit: 'piece' };
  const dims = { nw: 5.2, gw: 5.6, l: 40, w: 30, h: 25 };
  const h = 'DEMXH001';
  const boxIds = Array.from({ length: 10 }, (_, i) => `${h}-1-${i + 1}`);
  const cardIds = [1, 2, 3].map((i) => `${h}-2-${i}`);
  const scan = (cid, it, qty, full, extra = {}) => ({ cid, ...it, qty, full, from: h, wo: '90001', fsc: '', ...(it === box ? dims : {}), ...extra });
  return [
    { id: h, type: 'handoff', docNo: 'DEMO-001', date: day, status: 'active', fromWh: 'PRO', toWh: 'PRINT', deliveredBy: 'Production (demo)', receivedBy: 'Print warehouse (demo)',
      noteNo: 'PNK-DEMO-1', note: 'Demo: fictional production handoff', nextLn: 3, scans: [], createdAt: at(0), updatedAtClient: at(0), rev: 1, history: hist(at(0)),
      receipt: { ids: [...boxIds, ...cardIds], by: 'Print warehouse (demo)', at: at(0.5) },
      lines: [
        { ln: 1, ...box, reqQty: '', qty: 1000, ppc: 100, wo: '90001', ...dims },
        { ln: 2, ...card, reqQty: '', qty: 450, ppc: 200, wo: '90002', nw: 3.1, gw: 3.4, pnw: 0.8, pgw: 1, l: 30, w: 20, h: 15 },
      ] },
    { id: 'DEMXP002', type: 'putaway', docNo: 'DEMO-MV-1', date: day, status: 'active', toWh: 'PRINT', loc: 'A.1.1', note: 'Demo: everything on shelf A.1.1',
      lines: [], nextLn: 1, createdAt: at(1), updatedAtClient: at(1), rev: 1, history: hist(at(1)),
      scans: [...boxIds.map((c) => scan(c, box, 100, 100)), scan(cardIds[0], card, 200, 200), scan(cardIds[1], card, 200, 200), scan(cardIds[2], card, 50, 50)] },
    { id: 'DEMXT003', type: 'transfer', docNo: 'DEMO-TR-1', date: day, status: 'active', fromWh: 'PRINT', toWh: 'PACK', extRef: 'POVN-DEMO', outNoteNo: 'PXK-DEMO-1', noteNo: 'PNK-DEMO-2',
      note: 'Demo: four cartons to the Pack warehouse', lines: [], nextLn: 1, createdAt: at(2), updatedAtClient: at(2), rev: 1, history: hist(at(2)),
      scans: boxIds.slice(0, 4).map((c) => scan(c, box, 100, 100)), receipt: { ids: boxIds.slice(0, 4), by: 'Pack warehouse (demo)', at: at(2.5) } },
    { id: 'DEMXS004', type: 'shipment', docNo: 'DEMO-INV-1', date: day, status: 'active', fromWh: 'PACK', toWh: '', customer: 'Demo Customer Ltd.', shipTo: 'Demo city',
      contact: '', salesperson: '', shippingMark: 'IDEA L PACK', origin: 'VIETNAM', noteNo: 'PXK-DEMO-2', note: 'Demo: approved pick 360 = 3 cartons as they are + 60 repacked into 2 new cartons of 30',
      pick: [{ code: 'DEMO-BOX-01', ref: 'DEMO-REF-01', desc: 'Demo printed box', po: 'DEMO-PO-1', etd: '', qty: 360, cartons: 4, ppc: 100 }],
      scanPo: { 'DEMO-BOX-01': 'DEMO-PO-1' }, createdAt: at(3), updatedAtClient: at(3), rev: 1, history: hist(at(3)), nextLn: 2,
      scans: [...boxIds.slice(0, 3).map((c) => scan(c, box, 100, 100)), scan(boxIds[3], box, 60, 100, { repack: true })],
      lines: [{ ln: 1, po: 'DEMO-PO-1', ...box, qty: 60, ppc: 30, nw: 1.6, gw: 1.9, pnw: '', pgw: '', l: 30, w: 20, h: 20, printDate: '', packDate: '' }] },
  ];
}

// Historical paper documents: format examples for the tests only (see the top of this file).
export function historicalExamples() {
  const t = Date.parse('2026-09-07T09:00:00');
  return [
    {
      id: 'S1955A0B', type: 'handoff', docNo: '0001955', date: '2026-09-07', status: 'active',
      fromWh: 'PRO', toWh: 'PRINT', deliveredBy: '', receivedBy: 'Kho Print', note: 'Sample — recreated from the paper slip',
      nextLn: 6, scans: [], createdAt: t, updatedAtClient: t, rev: 1, history: [{ at: t, action: 'created', device: 'sample' }],
      lines: [
        { ln: 1, code: 'ILPLOV02150003', ref: '9010780009', desc: 'Printed box', unit: 'piece', reqQty: '', qty: 3440, ppc: 100, wo: '10131' },
        { ln: 2, code: 'ILPPTX02019018', ref: '9140260041', desc: 'Printed paper card', unit: 'piece', reqQty: '', qty: 3120, ppc: '', wo: '10104' },
        { ln: 3, code: 'ILPPTX02021060', ref: '9140290150', desc: 'Printed paper card', unit: 'piece', reqQty: '', qty: 6100, ppc: '', wo: '10105' },
        { ln: 4, code: 'ILPLOV02031208', ref: '9141300217', desc: 'Printed box', unit: 'piece', reqQty: '', qty: 2800, ppc: '', wo: '10151' },
        { ln: 5, code: 'ILPLOV02394002', ref: '9142690002', desc: 'Printed box', unit: 'piece', reqQty: '', qty: 4330, ppc: '', wo: '101744' },
      ],
    },
    {
      id: 'S4000PKG', type: 'shipment', docNo: 'IDE0004000', date: '2026-09-11', status: 'active',
      fromWh: 'PACK', toWh: '', customer: 'Sample Customer Co., Ltd.', shipTo: 'Bien Hoa factory', contact: '', salesperson: '',
      shippingMark: 'IDEA L PACK', origin: 'VIETNAM', noteNo: '', note: 'Sample — recreated from the paper packing list',
      nextLn: 3, scans: [], createdAt: t + 4 * 864e5, updatedAtClient: t + 4 * 864e5, rev: 1, history: [{ at: t + 4 * 864e5, action: 'created', device: 'sample' }],
      lines: [
        { ln: 1, po: '', code: 'ILPDIM13033191', ref: '9090070468', desc: 'Printed hanger collar', unit: 'piece', qty: 8963, ppc: 900, nw: 8.95, gw: 9.45, pnw: 2.6, pgw: 3.1, l: 35, w: 25, h: 27, printDate: '', packDate: '' },
        { ln: 2, po: '', code: 'ILPDIM13033192', ref: '9090070469', desc: 'Printed hanger collar', unit: 'piece', qty: 4046, ppc: 900, nw: 8.95, gw: 9.45, pnw: 2.6, pgw: 3.1, l: 35, w: 25, h: 27, printDate: '', packDate: '' },
      ],
    },
  ];
}

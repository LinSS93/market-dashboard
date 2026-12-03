#!/usr/bin/env node
// C1/C6: 杠杆 ETF 折溢价解析、多产品 XLSX 提取与校准契约校验（不修改生产数据库）。
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import { parseHkexLiNavWorkbook } from '../src/hkex_li_nav.mjs';
import { providerDate, providerIsoDate } from '../src/tracker_signal.mjs';

const failures = [];
function check(cond, msg) {
  if (cond) console.log('[PASS] ' + msg);
  else { failures.push(msg); console.error('[FAIL] ' + msg); }
}

function buildMinimalZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, compBuf);

    const cdfh = Buffer.alloc(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(8, 10);
    cdfh.writeUInt32LE(compBuf.length, 20);
    cdfh.writeUInt32LE(rawBuf.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt32LE(offset, 42);
    centralParts.push(cdfh, nameBuf);

    offset += lfh.length + nameBuf.length + compBuf.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Stock Code</t></si>
  <si><t>7709</t></si>
  <si><t>7747</t></si>
  <si><t>Date (ddmmmyyyy)</t></si>
  <si><t>N.A.V. per Unit in Trading Currency (Note 1, 6)</t></si>
  <si><t>Premium / Discount (%) (Note 5)</t></si>
</sst>`;

// 46352 = 2026-11-26 in Excel 1900 serial date
const sheet1 = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
  <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>46352</v></c><c r="C2"><v>46352</v></c></row>
  <row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3"><v>11.3469</v></c><c r="C3"><v>27.5822</v></c></row>
  <row r="4"><c r="A4" t="s"><v>5</v></c><c r="B4"><v>0.38</v></c><c r="C4"><v>-0.3</v></c></row>
</sheetData></worksheet>`;

const xlsxBuf = buildMinimalZip([
  ['xl/sharedStrings.xml', sharedStrings],
  ['xl/worksheets/sheet1.xml', sheet1],
]);

const p7709 = parseHkexLiNavWorkbook(xlsxBuf, '07709');
const p7747 = parseHkexLiNavWorkbook(xlsxBuf, '07747');
check(p7709?.date === '2026-11-26' && p7709?.nav === 11.3469 && p7709?.premium === 0.38,
  'C1/C6: parseHkexLiNavWorkbook extracts 07709 official NAV and premium');
check(p7747?.date === '2026-11-26' && p7747?.nav === 27.5822 && p7747?.premium === -0.3,
  'C1/C6: parseHkexLiNavWorkbook extracts 07747 official NAV and premium from shared HKEX workbook');

check(providerIsoDate('2026-11-26T09:16:09+08:00', 'US') === '2026-11-25'
  && providerDate('2026-11-26T09:16:09+08:00', 'US') === '20261125',
  'C1/C6: Beijing morning US close timestamp maps to previous NY trading date');
check(providerIsoDate('2026-11-27T13:29:33+09:00', 'KR') === '2026-11-27',
  'C1/C6: KST timestamp preserves Korea trading date');

const trackerHtml = readFileSync(new URL('../app/tracker.html', import.meta.url), 'utf8');
const trackerCss = readFileSync(new URL('../app/tracker.css', import.meta.url), 'utf8');
check(trackerHtml.includes('id="d_calibration_card"') && trackerHtml.includes('id="btnCalibrateSync"'),
  'C6: tracker detail panel includes the calibration card and sync action');
check(!/border-left:\s*[3-9]px\s+solid/i.test(trackerCss),
  'C6: tracker.css follows board design convention without left accent bars');

if (failures.length) process.exit(1);
console.log('[OK] Tracker calibration checks passed.');

// 암검진 기관 찾기 데이터 생성기.
// 국민건강보험공단 「검진기관별 검진유형내역」 CSV(공공데이터포털 파일데이터, CP949)를
// 시·도별 JSON으로 나눠 data/hmc/ 에 씁니다. cancer-screening.html 이 이 파일들을 읽습니다.
//
//   node tools/build-hmc-data.mjs data/raw/hmc-checkup-types-20251031.csv
//
// 새 파일이 나오면 data/raw/ 에 넣고 경로만 바꿔 다시 돌리면 됩니다.
// 원본 열: 순번,검진기관명,병원구분,시도명,시군구명,일반,영유아,구강,위암,대장암,간암,유방암,자궁경부암,폐암
// 값은 "내원" / "내원+출장" / 빈칸. 6대암 중 하나라도 하는 기관만 남깁니다.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = process.argv[2];
if (!src) throw new Error('사용법: node tools/build-hmc-data.mjs <CSV 경로>');

const text = new TextDecoder('euc-kr').decode(readFileSync(src));
// 따옴표로 묶인 칸(기관명에 쉼표가 들어간 경우)을 처리하는 작은 CSV 파서
function parseCsv(t) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some((v) => v !== '')) rows.push(row); }
  return rows;
}
const rows = parseCsv(text);
const head = rows[0].map((h) => h.trim());
const CANCERS = ['위암', '대장암', '간암', '유방암', '자궁경부암', '폐암']; // 비트 0~5
const KEYS = ['stomach', 'colon', 'liver', 'breast', 'cervix', 'lung'];     // 페이지의 RULES key와 같은 순서
const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error('열 없음: ' + n); return i; };
const iName = col('검진기관명'), iType = col('병원구분'), iSido = col('시도명'), iGu = col('시군구명');
const iC = CANCERS.map(col);

const TYPES = ['종합병원', '병원', '의원', '보건기관', '한방기관', '치과병원', '치과의원', '조산소', '약국'];
const bySido = new Map();
let kept = 0;
for (const c of rows.slice(1)) {
  if (c.length < head.length) continue;
  let mask = 0;
  iC.forEach((ci, b) => { if ((c[ci] || '').includes('내원') || (c[ci] || '').includes('출장')) mask |= 1 << b; });
  if (!mask) continue;
  let t = TYPES.indexOf(c[iType]);
  if (t < 0) { TYPES.push(c[iType]); t = TYPES.length - 1; }
  const sido = c[iSido].trim(), gu = c[iGu].trim();
  if (!bySido.has(sido)) bySido.set(sido, new Map());
  const g = bySido.get(sido);
  if (!g.has(gu)) g.set(gu, []);
  g.get(gu).push([c[iName].trim(), t, mask]);
  kept++;
}

const outDir = join(root, 'data/hmc');
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith('.json')) unlinkSync(join(outDir, f));

const sidos = [...bySido.keys()].sort((a, b) => a.localeCompare(b, 'ko'));
const index = { source: '국민건강보험공단 검진기관별 검진유형내역 (공공데이터포털)', file: basename(src),
  cancers: KEYS, types: TYPES, total: kept, sido: [] };
sidos.forEach((sido, i) => {
  const file = 's' + String(i + 1).padStart(2, '0') + '.json';
  const g = bySido.get(sido);
  const gus = [...g.keys()].sort((a, b) => a.localeCompare(b, 'ko'));
  const data = {};
  let n = 0;
  for (const gu of gus) {
    // 큰 병원부터, 같은 종류 안에서는 가나다순
    data[gu] = g.get(gu).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'ko'));
    n += data[gu].length;
  }
  writeFileSync(join(outDir, file), JSON.stringify(data));
  index.sido.push({ name: sido, file, count: n, gu: gus });
});
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index));
console.log(`암검진 기관 ${kept}곳, 시·도 ${sidos.length}개 → data/hmc/`);

// Cào giá 6 chuỗi bằng Node.js (GitHub Actions), dùng chung logic với gia6.js của bộ ssg-kit.
// Ghi docs/data2.js. Chuỗi nào lỗi hoặc hụt quá 40% so với lần trước thì giữ cột cũ và ghi giờ cũ vào DATA_STAT.
// Chỉ ghi file khi bảng giá đổi (để không tốn lượt build của Cloudflare Pages).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG = [];
const _log = console.log; console.log = (...a) => { LOG.push(a.join(' ')); _log(...a); };
const saveLog = () => fs.writeFileSync(path.join(ROOT, 'scraper', 'last-run.txt'), LOG.join('\n') + '\n');
process.on('exit', saveLog);
const OUT = path.join(ROOT, 'docs', 'data2.js');
const ST = ['cps', 'fpt', 'tgdd', 'vts', 'sd', 'mt'];
const ORIGIN = { cps: 'https://cellphones.com.vn', fpt: 'https://fptshop.com.vn', tgdd: 'https://www.thegioididong.com', vts: 'https://viettelstore.vn', sd: 'https://shopdunk.com', mt: 'https://minhtuanmobile.com' };
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

// ---- nạp gia6.js trong một sandbox có window/localStorage giả
const realFetch = globalThis.fetch;
let curOrigin = '';
const fetchB = (url, opt = {}) => realFetch(url, { ...opt, headers: { 'User-Agent': UA, 'Accept-Language': 'vi-VN,vi;q=0.9', Origin: curOrigin, Referer: curOrigin + '/', ...(opt.headers || {}) } });
const sb = { console, setTimeout, clearTimeout, URL, encodeURIComponent, TextEncoder, fetch: fetchB, localStorage: {} };
sb.window = sb; sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'scraper', 'gia6.js'), 'utf8'), sb);

const text = async (u, body) => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetchB(u, body ? { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' } } : {});
      if (!r.ok) throw new Error(r.status + ' ' + u);
      return await r.text();
    } catch (e) { if (i > 1) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }
};
const json = async (u, body, h) => {
  for (let i = 0; ; i++) {
    try {
      const r = await fetchB(u, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(h || {}) } });
      if (!r.ok) throw new Error(r.status + ' ' + u);
      return await r.json();
    } catch (e) { if (i > 1) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }
};

const vnTime = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return `${p.hour}:${p.minute} ${p.day}/${p.month}/${p.year}`;
};

// ---- dữ liệu cũ
let old = { time: '', stat: {}, rows: [], single: {}, promo: null };
if (fs.existsSync(OUT)) {
  const c = { window: {} }; vm.createContext(c);
  try {
    vm.runInContext(fs.readFileSync(OUT, 'utf8'), c);
    old = { time: c.window.DATA_TIME || '', stat: c.window.DATA_STAT || {}, single: c.window.LAPTOP_SINGLE || {}, promo: c.window.PROMO || null,
      rows: (c.window.DATA_TXT || '').split('\n').filter(l => l.split('|').length === 10).map(l => l.split('|')) };
  } catch (e) { console.log('Không đọc được data2.js cũ:', e.message); }
}
const filled = (rows, i) => rows.filter(r => r[4 + i] && r[4 + i] !== 'na').length;

// ---- cào từng chuỗi (lần lượt, vì Origin/Referer đổi theo chuỗi)
const now = vnTime();
const raw = {}, ok = {}, km = {};
for (const k of ST) {
  curOrigin = ORIGIN[k];
  const t0 = Date.now();
  try {
    const list = await sb.makeCrawlers(text, json, { pause: 150 })[k]();
    const m = new Map();
    list.forEach(t => { const a = t.n + '|' + t.o + '|' + (t.k || ''); (!m.has(a) || m.get(a).c > t.c) && m.set(a, t); });
    raw[k] = [...m.values()].map(t => ({ n: t.n, c: t.c, o: t.o, k: t.k || '' }));
    ok[k] = raw[k].length > 0;
    console.log(`${k}: ${raw[k].length} mục, ${Math.round((Date.now() - t0) / 1000)}s`);
    try { const t1 = Date.now(); km[k] = await sb.makePromo(text, json)[k](list); console.log(`${k}: khuyến mãi ${Object.keys(km[k].c || {}).length} nhóm, flash ${(km[k].f || []).length}, ${Math.round((Date.now() - t1) / 1000)}s`); } catch (e) { console.log(`${k}: khuyến mãi LỖI ${String(e && e.message || e).slice(0, 150)}`); }
  } catch (e) {
    raw[k] = []; ok[k] = false;
    console.log(`${k}: LỖI ${String(e && e.message || e).slice(0, 200)} (${Math.round((Date.now() - t0) / 1000)}s)`);
  }
}

const b = sb.makeBuild().build(raw);
let rows = b.rows.map(t => [...t.slice(0, 4), ...t[4]]);

// ---- chuỗi hụt: giữ cột cũ
const stat = {};
const key = r => r.slice(0, 4).join('|');
const oldMap = new Map(old.rows.map(r => [key(r), r]));
ST.forEach((k, i) => {
  const nNew = filled(rows, i), nOld = filled(old.rows, i);
  const bad = !ok[k] || (nOld > 20 && nNew < nOld * 0.6);
  if (bad && old.rows.length) {
    console.log(`${k}: giữ cột cũ (mới ${nNew} ô, cũ ${nOld} ô)`);
    rows.forEach(r => { const o = oldMap.get(key(r)); r[4 + i] = o ? o[4 + i] : (r[4 + i] === 'na' ? 'na' : ''); });
    // dòng chỉ có ở dữ liệu cũ mà chuỗi này có giá: thêm lại
    stat[k] = old.stat[k] || old.time;
  } else stat[k] = bad ? '' : now;
});
let single = b.single;
if (ST.some(k => stat[k] !== now) && old.rows.length) {
  console.log('Có chuỗi chưa cập nhật: giữ nguyên phần Laptop cũ.');
  rows = rows.filter(r => r[0] !== 'Laptop').concat(old.rows.filter(r => r[0] === 'Laptop'));
  single = old.single;
}
const have = new Set(rows.map(key));
const lost = ST.map((k, i) => stat[k] !== now ? i : -1).filter(i => i >= 0);
if (lost.length) old.rows.forEach(o => { if (o[0] !== 'Laptop' && !have.has(key(o)) && lost.some(i => o[4 + i] && o[4 + i] !== 'na')) { const r = o.slice(0, 4).concat(ST.map((k, i) => lost.includes(i) ? o[4 + i] : (o[4 + i] === 'na' ? 'na' : ''))); if (r.slice(4).filter(x => x && x !== 'na').length) rows.push(r); } });

const CAT = ['Điện thoại', 'Máy tính bảng', 'Mac', 'Apple Watch', 'AirPods', 'Laptop'];
rows = rows.map((r, i) => [r, i]).sort((x, y) => (CAT.indexOf(x[0][0]) - CAT.indexOf(y[0][0])) || (x[1] - y[1])).map(x => x[0]);
if (rows.length < 300) { console.log('Quá ít dòng (' + rows.length + '), không ghi.'); process.exit(0); }
if (old.rows.length && rows.length < old.rows.length * 0.7) { console.log(`Số dòng giảm mạnh (${rows.length} so với ${old.rows.length}), không ghi.`); process.exit(0); }

const txt = rows.map(r => r.join('|')).join('\n').replace(/[`\\]/g, '');
// khuyến mãi: chuỗi lấy được thì thay, không thì giữ bản cũ
const ps = { ...((old.promo && old.promo.s) || {}) };
const fixed = sb.fixPromo({ t: now, s: Object.fromEntries(Object.entries(km).map(([k, v]) => [k, { c: (v && v.c) || {}, f: (v && v.f) || [] }])) }).s;
for (const k of ST) { const v = fixed[k], o = ps[k] || {}; if (!v) continue; const hasC = Object.keys(v.c || {}).length, hasF = (v.f || []).length; if (!hasC && !hasF) continue; ps[k] = { c: hasC ? v.c : (o.c || {}), f: hasF ? v.f : (k === 'sd' || k === 'mt' ? [] : (o.f || [])), t: now }; }
const promo = Object.keys(ps).length ? { t: now, s: ps } : null;
const strip = p => JSON.stringify(Object.fromEntries(Object.entries((p && p.s) || {}).map(([k, v]) => [k, { c: v.c, f: v.f }])));
const promoChanged = strip(promo) !== strip(old.promo);
const oldTxt = old.rows.map(r => r.join('|')).join('\n');
if (txt === oldTxt && !promoChanged) { console.log('Bảng giá và khuyến mãi không đổi, không ghi.'); process.exit(0); }
Object.keys(stat).forEach(k => { if (!stat[k]) delete stat[k]; });
const js = `window.DATA_TIME=${JSON.stringify(txt === oldTxt ? old.time : now)};\nwindow.DATA_STAT=${JSON.stringify(stat)};\nwindow.DATA_TXT=\`${txt}\`;\nwindow.LAPTOP_SINGLE=${JSON.stringify(single)};\n` + (promo ? `window.PROMO=${JSON.stringify(promo)};\n` : '');
fs.writeFileSync(OUT, js);
console.log(`Đã ghi ${rows.length} dòng lúc ${now}; ` + ST.map((k, i) => `${k}:${filled(rows, i)}`).join(' '));

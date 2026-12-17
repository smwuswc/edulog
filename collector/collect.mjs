// ============================================================
//  edulog 조회수 자동 수집기
//
//  소통관(edutalk)에 등록된 강좌의 채널 주소(SMMOOC / YouTube / SWUNIV)를 열어
//  강좌 전체(동영상 합계) 누적 조회수를 읽고, edulog가 쓰는 월별 조회수
//  (courses/{강좌ID}/monthlyViews)에 이번 달 증가분을 기록합니다.
//
//  실행:  node collect.mjs [--dry-run] [--only=YouTube,SMMOOC] [--course=강좌ID]
//  환경변수:
//    FIREBASE_SERVICE_ACCOUNT        서비스 계정 키 JSON 내용 (GitHub Secrets)
//    GOOGLE_APPLICATION_CREDENTIALS  또는 서비스 계정 키 파일 경로 (내 PC에서 실행할 때)
//    YOUTUBE_API_KEY                 YouTube Data API v3 키
// ============================================================
import { readFileSync, appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CHANNELS, kstToday, prevMonth, viewDocId, courseTargets,
  parseYouTubeUrl, toInt, findViewCountInText, monthUpdate,
} from './lib.mjs';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run') || process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const ONLY = (args.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const ONLY_COURSE = (args.find((a) => a.startsWith('--course=')) || '').slice(9);
const channelsToRun = ONLY.length ? CHANNELS.filter((c) => ONLY.map((o) => o.toLowerCase()).includes(c.toLowerCase())) : CHANNELS;

// ---------- Firestore ----------
export async function initFirestore() {
  const { initializeApp, cert, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw) {
    const sa = JSON.parse(raw.trim().startsWith('{') ? raw : readFileSync(raw, 'utf8'));
    initializeApp({ credential: cert(sa), projectId: sa.project_id });
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    initializeApp({ credential: applicationDefault() });
  } else {
    throw new Error('FIREBASE_SERVICE_ACCOUNT(또는 GOOGLE_APPLICATION_CREDENTIALS)가 설정되지 않았습니다.');
  }
  return getFirestore();
}

// ---------- YouTube ----------
const YT = 'https://www.googleapis.com/youtube/v3';
export async function ytGet(path, params) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error('YOUTUBE_API_KEY가 설정되지 않았습니다.');
  const qs = new URLSearchParams({ ...params, key });
  const res = await fetch(`${YT}/${path}?${qs}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${body?.error?.message || res.statusText}`);
  return body;
}
export async function youtubeTotal(url) {
  const parsed = parseYouTubeUrl(url);
  if (!parsed) throw new Error('YouTube 주소에서 재생목록/동영상 ID를 찾지 못했습니다.');
  let ids = [];
  if (parsed.playlistId) {
    let pageToken = '';
    do {
      const r = await ytGet('playlistItems', { part: 'contentDetails', playlistId: parsed.playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}) });
      ids.push(...(r.items || []).map((it) => it.contentDetails?.videoId).filter(Boolean));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    if (!ids.length) throw new Error(`재생목록(${parsed.playlistId})에 공개 동영상이 없거나 찾을 수 없습니다.`);
  } else {
    ids = [parsed.videoId];
  }
  ids = [...new Set(ids)];
  let total = 0, found = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ytGet('videos', { part: 'statistics', id: ids.slice(i, i + 50).join(',') });
    for (const v of r.items || []) { total += Number(v.statistics?.viewCount || 0); found++; }
  }
  return { total, detail: `동영상 ${found}개` };
}

// ---------- SMMOOC / SWUNIV (화면을 열어 읽기) ----------
let browserPromise = null;
async function getBrowser() {
  if (!browserPromise) {
    browserPromise = import('playwright').then(({ chromium }) => chromium.launch({
      ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    }));
  }
  return browserPromise;
}
async function withPage(fn) {
  const browser = await getBrowser();
  const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  const page = await ctx.newPage();
  try { return await fn(page); } finally { await ctx.close(); }
}

// SMMOOC 강좌 페이지 상단의 "조회수: N회" (강좌 전체 조회수)
export async function smmoocTotal(url) {
  return withPage(async (page) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const dt = page.locator('dt', { hasText: '조회수' }).first();
    await dt.waitFor({ timeout: 30000 });
    const text = await dt.evaluate((el) => (el.nextElementSibling ? el.nextElementSibling.textContent : ''));
    const n = toInt(text);
    if (n == null) throw new Error('SMMOOC 페이지에서 조회수 숫자를 찾지 못했습니다.');
    return { total: n, detail: '강좌 페이지 조회수' };
  });
}

// SWUNIV(AI·SW 중심대학협의회) 강좌 게시글의 조회수
// 해외 IP(GitHub Actions 서버 등)에서는 "접근이 제한되었어요" 화면이 나올 수 있습니다.
export async function swunivTotal(url) {
  return withPage(async (page) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    const body = await page.locator('body').innerText();
    if (/접근이 제한|Access is restricted|접속할 수 없어요/.test(body)) {
      throw new Error('SWUNIV가 이 서버의 접속을 막았습니다(해외 IP 차단). 한국 PC에서 --only=SWUNIV 로 실행하거나 수동 입력해주세요.');
    }
    // 게시글 본문 영역을 먼저 보고, 없으면 페이지 전체에서 찾습니다.
    const scopes = ['.board_view', '.board-view', '[class*="board_view"]', '[class*="view_tit"]', 'article'];
    for (const sel of scopes) {
      const loc = page.locator(sel).first();
      if (await loc.count()) {
        const n = findViewCountInText(await loc.innerText());
        if (n != null) return { total: n, detail: `게시글 조회수(${sel})` };
      }
    }
    const n = findViewCountInText(body);
    if (n == null) throw new Error('SWUNIV 게시글에서 조회수를 찾지 못했습니다.');
    return { total: n, detail: '게시글 조회수' };
  });
}

const FETCHERS = { YouTube: youtubeTotal, SMMOOC: smmoocTotal, SWUNIV: swunivTotal };

// ---------- 기록 ----------
async function record(db, courseId, channel, total, today) {
  const col = db.collection(`courses/${courseId}/monthlyViews`);
  const curRef = col.doc(viewDocId(courseId, channel, today.year, today.month));
  const pm = prevMonth(today.year, today.month);
  const prevRef = col.doc(viewDocId(courseId, channel, pm.year, pm.month));
  const [curSnap, prevSnap] = await Promise.all([curRef.get(), prevRef.get()]);
  const { fields, count, manual } = monthUpdate(
    curSnap.exists ? curSnap.data() : null,
    prevSnap.exists ? prevSnap.data() : null,
    total, today.date,
  );
  const doc = { channel, year: today.year, month: today.month, ...fields };
  if (!DRY_RUN) await curRef.set(doc, { merge: true });
  return { count, manual };
}

// ---------- 실행 ----------
async function main() {
  const today = kstToday();
  console.log(`[edulog 조회수 수집] ${today.date} (KST)${DRY_RUN ? ' · 시험 실행(기록 안 함)' : ''} · 채널: ${channelsToRun.join(', ')}`);
  const db = await initFirestore();
  const snap = await db.collection('courses').orderBy('order', 'asc').get();
  let courses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (ONLY_COURSE) courses = courses.filter((c) => c.id === ONLY_COURSE);

  const rows = [];
  for (const c of courses) {
    for (const t of courseTargets(c)) {
      if (!channelsToRun.includes(t.platform)) continue;
      const row = { course: c.title, channel: t.platform, url: t.url };
      try {
        const r = await FETCHERS[t.platform](t.url);
        const w = await record(db, c.id, t.platform, r.total, today);
        Object.assign(row, { ok: true, total: r.total, month: w.count, manual: w.manual, detail: r.detail });
        console.log(`  ✓ ${c.title} · ${t.platform}: 누적 ${r.total.toLocaleString()} → ${today.month}월 ${w.count.toLocaleString()}${w.manual ? ' (수동 입력 유지)' : ''} [${r.detail}]`);
      } catch (e) {
        Object.assign(row, { ok: false, error: e.message });
        console.log(`  ✗ ${c.title} · ${t.platform}: ${e.message}`);
      }
      rows.push(row);
    }
  }
  await closeBrowser();

  const ok = rows.filter((r) => r.ok).length;
  console.log(`완료: ${ok}/${rows.length}개 성공`);
  writeSummary(today, rows);
  // 모두 실패했으면(설정 문제 등) 실패로 표시해 알림이 가도록 합니다.
  if (rows.length && ok === 0) process.exitCode = 1;
}

function writeSummary(today, rows) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');
  let md = `## 조회수 수집 ${today.date}${DRY_RUN ? ' (시험 실행)' : ''}\n\n| 강좌 | 채널 | 누적 | ${today.month}월 | 비고 |\n|---|---|--:|--:|---|\n`;
  for (const r of rows) {
    md += r.ok
      ? `| ${esc(r.course)} | ${r.channel} | ${r.total.toLocaleString()} | ${r.month.toLocaleString()} | ${r.manual ? '수동 입력 유지' : ''} |\n`
      : `| ${esc(r.course)} | ${r.channel} | - | - | ⚠️ ${esc(r.error)} |\n`;
  }
  appendFileSync(file, md + '\n');
}

export async function closeBrowser() { if (browserPromise) { await (await browserPromise).close(); browserPromise = null; } }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

// ============================================================
//  YouTube 과거 월별 조회수 가져오기 (한 번 실행용)
//
//  YouTube Analytics API에서 각 강좌 재생목록 동영상들의 "실제" 월별 조회수를 받아
//  edulog 월별 조회수(courses/{강좌ID}/monthlyViews, 채널 YouTube)에 넣습니다.
//  - 동영상이 처음 올라온 달부터 지난달까지 기록합니다. 이번 달은 매일 자동 수집이 채웁니다.
//  - 관리자가 직접 입력한 달은 count를 덮어쓰지 않습니다(결과에 차이만 보여줌).
//  - 각 달 말 누적값(cumEnd)도 기록해, 이번 달 자동 수집이 이어서 계산하도록 합니다.
//
//  실행:  node youtube-history.mjs [--dry-run] [--course=강좌ID]
//  환경변수:
//    FIREBASE_SERVICE_ACCOUNT / GOOGLE_APPLICATION_CREDENTIALS  (collect.mjs와 동일)
//    YOUTUBE_API_KEY             재생목록의 동영상 목록을 읽을 때
//    YT_OAUTH_CLIENT_ID, YT_OAUTH_CLIENT_SECRET, YT_OAUTH_REFRESH_TOKEN
//                                채널 주인 계정으로 허락받은 YouTube Analytics 읽기 권한
// ============================================================
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { kstToday, prevMonth, viewDocId, courseTargets, parseYouTubeUrl } from './lib.mjs';
import { initFirestore, ytGet } from './collect.mjs';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run') || process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const ONLY_COURSE = (args.find((a) => a.startsWith('--course=')) || '').slice(9);

async function accessToken() {
  const { YT_OAUTH_CLIENT_ID: id, YT_OAUTH_CLIENT_SECRET: secret, YT_OAUTH_REFRESH_TOKEN: refresh } = process.env;
  if (!id || !secret || !refresh) throw new Error('YT_OAUTH_CLIENT_ID / YT_OAUTH_CLIENT_SECRET / YT_OAUTH_REFRESH_TOKEN이 모두 필요합니다.');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google 로그인 토큰 발급 실패: ${body.error_description || body.error || res.status}`);
  return body.access_token;
}

// 재생목록(또는 동영상 하나)의 동영상 ID와 가장 이른 게시일
async function playlistVideos(url) {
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
  } else {
    ids = [parsed.videoId];
  }
  ids = [...new Set(ids)];
  let earliest = null;
  for (let i = 0; i < ids.length; i += 50) {
    const r = await ytGet('videos', { part: 'snippet', id: ids.slice(i, i + 50).join(',') });
    for (const v of r.items || []) {
      const p = v.snippet?.publishedAt?.slice(0, 10);
      if (p && (!earliest || p < earliest)) earliest = p;
    }
  }
  if (!ids.length || !earliest) throw new Error('재생목록에서 공개 동영상을 찾지 못했습니다.');
  return { ids, earliest };
}

// 동영상들의 월별 조회수 합계 {'YYYY-MM': views}
async function monthlyViews(token, ids, startDate, endDate) {
  const out = {};
  for (let i = 0; i < ids.length; i += 200) {
    const qs = new URLSearchParams({
      ids: 'channel==MINE', metrics: 'views', dimensions: 'month', sort: 'month',
      filters: `video==${ids.slice(i, i + 200).join(',')}`, startDate, endDate,
    });
    const res = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${qs}`, { headers: { authorization: `Bearer ${token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`YouTube Analytics ${res.status}: ${body?.error?.message || res.statusText}`);
    for (const [month, views] of body.rows || []) out[month] = (out[month] || 0) + Number(views || 0);
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

async function main() {
  const today = kstToday();
  const lm = prevMonth(today.year, today.month);   // 지난달까지
  const endDate = `${lm.year}-${pad(lm.month)}-${pad(lastDay(lm.year, lm.month))}`;
  console.log(`[YouTube 과거 월별 조회수] ~ ${endDate}${DRY_RUN ? ' · 시험 실행(기록 안 함)' : ''}`);
  const db = await initFirestore();
  const token = await accessToken();
  let courses = (await db.collection('courses').orderBy('order', 'asc').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  if (ONLY_COURSE) courses = courses.filter((c) => c.id === ONLY_COURSE);

  const rows = [];
  for (const c of courses) {
    const t = courseTargets(c).find((s) => s.platform === 'YouTube');
    if (!t) continue;
    try {
      const { ids, earliest } = await playlistVideos(t.url);
      const startDate = earliest.slice(0, 7) + '-01';
      if (startDate > endDate) { rows.push({ course: c.title, ok: true, months: 0, total: 0, note: '이번 달에 올라온 영상뿐이라 가져올 과거가 없음' }); continue; }
      const byMonth = await monthlyViews(token, ids, startDate, endDate);
      const col = db.collection(`courses/${c.id}/monthlyViews`);
      const existing = {};
      (await col.where('channel', '==', 'YouTube').get()).docs.forEach((d) => { const x = d.data(); existing[`${x.year}-${pad(x.month)}`] = x; });
      let cum = 0, written = 0, kept = [];
      const batch = db.batch();
      for (const key of Object.keys(byMonth).sort()) {
        const [y, m] = key.split('-').map(Number);
        const views = byMonth[key];
        cum += views;
        const ex = existing[key];
        const ref = col.doc(viewDocId(c.id, 'YouTube', y, m));
        const isManual = ex && typeof ex.count === 'number' && ex.source !== 'auto' && ex.source !== 'youtube-analytics';
        if (isManual) {
          if (ex.count !== views) kept.push(`${key} 입력 ${ex.count} / 분석 ${views}`);
          batch.set(ref, { cumEnd: cum, cumEndDate: `${y}-${pad(m)}-${pad(lastDay(y, m))}` }, { merge: true });
        } else {
          batch.set(ref, {
            channel: 'YouTube', year: y, month: m, count: views, source: 'youtube-analytics',
            cumEnd: cum, cumEndDate: `${y}-${pad(m)}-${pad(lastDay(y, m))}`, updatedAt: Date.now(),
          }, { merge: true });
          written++;
        }
      }
      if (!DRY_RUN) await batch.commit();
      rows.push({ course: c.title, ok: true, months: written, total: cum, from: startDate.slice(0, 7), kept });
      console.log(`  ✓ ${c.title}: ${startDate.slice(0, 7)}~ ${written}개월, 합계 ${cum.toLocaleString()}회${kept.length ? ` · 직접 입력 유지: ${kept.join(', ')}` : ''}`);
      for (const key of Object.keys(byMonth).sort()) console.log(`      ${key}: ${byMonth[key].toLocaleString()}`);
    } catch (e) {
      rows.push({ course: c.title, ok: false, error: e.message });
      console.log(`  ✗ ${c.title}: ${e.message}`);
    }
  }
  const ok = rows.filter((r) => r.ok).length;
  console.log(`완료: ${ok}/${rows.length}개 강좌`);
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) {
    let md = `## YouTube 과거 월별 조회수 (~${endDate})${DRY_RUN ? ' · 시험 실행' : ''}\n\n| 강좌 | 시작 | 기록한 달 | 합계 | 비고 |\n|---|---|--:|--:|---|\n`;
    for (const r of rows) md += r.ok
      ? `| ${r.course} | ${r.from || '-'} | ${r.months} | ${r.total.toLocaleString()} | ${r.note || (r.kept?.length ? '직접 입력 유지: ' + r.kept.join(', ') : '')} |\n`
      : `| ${r.course} | - | - | - | ⚠️ ${r.error} |\n`;
    appendFileSync(file, md + '\n');
  }
  if (rows.length && ok === 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

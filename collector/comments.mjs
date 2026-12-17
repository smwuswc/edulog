// ============================================================
//  YouTube 댓글 → 소통관 질의·평가·개선사항 가져오기
//
//  소통관(edutalk)에 등록된 강좌의 YouTube 재생목록(또는 동영상)에 달린 공개 댓글을 읽어
//  courses/{강좌ID}/posts 에 글로 기록합니다.
//   · 댓글 내용으로 질의(qna)·평가(review)·개선사항(improve)·기타(other)를 자동 분류
//   · 영상 채널이나 답변 계정(소통관 관리자)이 YouTube에서 단 답글은 그 글의 "답변"으로 기록
//   · 원래 댓글 작성자·주소를 함께 저장해 출처를 남김
//   · 같은 댓글은 한 번만 들어가고, 관리자가 바꾼 분류·직접 쓴 답변은 덮어쓰지 않음
//
//  실행:  node comments.mjs [--dry-run] [--course=강좌ID]
//  환경변수: FIREBASE_SERVICE_ACCOUNT(또는 GOOGLE_APPLICATION_CREDENTIALS), YOUTUBE_API_KEY
// ============================================================
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { initFirestore, ytGet } from './collect.mjs';
import { kstToday, courseTargets, parseYouTubeUrl } from './lib.mjs';
import { threadToPost, mergePost, postDocId } from './comments-lib.mjs';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run') || process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const ONLY_COURSE = (args.find((a) => a.startsWith('--course=')) || '').slice(9);

const TYPE_LABEL = { qna: '질의', review: '평가', improve: '개선', other: '기타' };

// 재생목록(또는 동영상 1개)의 동영상 목록 [{videoId, videoTitle, ownerChannelId}]
export async function listVideos(url) {
  const parsed = parseYouTubeUrl(url);
  if (!parsed) throw new Error('YouTube 주소에서 재생목록/동영상 ID를 찾지 못했습니다.');
  const out = [];
  if (parsed.playlistId) {
    let pageToken = '';
    do {
      const r = await ytGet('playlistItems', { part: 'snippet', playlistId: parsed.playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}) });
      for (const it of r.items || []) {
        const s = it.snippet || {};
        const videoId = s.resourceId?.videoId;
        if (videoId) out.push({ videoId, videoTitle: s.title || '', ownerChannelId: s.videoOwnerChannelId || '' });
      }
      pageToken = r.nextPageToken || '';
    } while (pageToken);
  } else {
    const r = await ytGet('videos', { part: 'snippet', id: parsed.videoId });
    for (const v of r.items || []) out.push({ videoId: v.id, videoTitle: v.snippet?.title || '', ownerChannelId: v.snippet?.channelId || '' });
  }
  const seen = new Set();
  return out.filter((v) => !seen.has(v.videoId) && seen.add(v.videoId));
}

// 동영상 하나의 댓글 스레드 전체 (댓글 사용 중지면 빈 목록)
export async function listThreads(videoId) {
  const out = [];
  let pageToken = '';
  try {
    do {
      const r = await ytGet('commentThreads', { part: 'snippet,replies', videoId, maxResults: '100', textFormat: 'plainText', ...(pageToken ? { pageToken } : {}) });
      out.push(...(r.items || []));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
  } catch (e) {
    if (/disabled|403/i.test(e.message)) return { threads: [], disabled: true };
    // 재생목록에 남아 있지만 삭제·비공개된 영상
    if (/404|could not be found/i.test(e.message)) return { threads: [], missing: true };
    throw e;
  }
  return { threads: out, disabled: false };
}

// 답글이 5개를 넘으면 commentThreads 결과에 다 오지 않으므로 따로 읽습니다.
async function listReplies(parentId) {
  const out = [];
  let pageToken = '';
  do {
    const r = await ytGet('comments', { part: 'snippet', parentId, maxResults: '100', textFormat: 'plainText', ...(pageToken ? { pageToken } : {}) });
    out.push(...(r.items || []));
    pageToken = r.nextPageToken || '';
  } while (pageToken);
  return out;
}

async function main() {
  const today = kstToday();
  console.log(`[YouTube 댓글 가져오기] ${today.date} (KST)${DRY_RUN ? ' · 시험 실행(기록 안 함)' : ''}`);
  const db = await initFirestore();
  const snap = await db.collection('courses').orderBy('order', 'asc').get();
  let courses = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (ONLY_COURSE) courses = courses.filter((c) => c.id === ONLY_COURSE);
  const settings = (await db.doc('settings/youtube').get()).data() || {};
  const answerChannelIds = [settings.answerChannelId, ...(process.env.YT_ANSWER_CHANNEL_IDS || '').split(',')].map((s) => (s || '').trim()).filter(Boolean);

  const rows = [];
  for (const c of courses) {
    const targets = courseTargets(c).filter((t) => t.platform === 'YouTube');
    if (!targets.length) continue;
    const row = { course: c.title, videos: 0, comments: 0, created: 0, updated: 0, answered: 0, byType: { qna: 0, review: 0, improve: 0, other: 0 }, disabled: 0, missing: 0, staff: 0 };
    try {
      const col = db.collection(`courses/${c.id}/posts`);
      for (const t of targets) {
        const videos = await listVideos(t.url);
        row.videos += videos.length;
        for (const v of videos) {
          const { threads, disabled, missing } = await listThreads(v.videoId);
          if (disabled) { row.disabled++; continue; }
          if (missing) { row.missing++; continue; }
          for (const th of threads) {
            const total = Number(th.snippet?.totalReplyCount || 0);
            const shown = th.replies?.comments?.length || 0;
            const replies = total > shown ? await listReplies(th.snippet.topLevelComment.id) : undefined;
            const post = threadToPost(th, v, replies, answerChannelIds);
            if (!post) { row.staff++; continue; }
            row.comments++;
            const ref = col.doc(postDocId(post.youtube.commentId));
            const cur = await ref.get();
            const { action, data } = mergePost(cur.exists ? cur.data() : null, post);
            if (action === 'create') {
              row.created++; row.byType[data.type]++;
              if (data.answer) row.answered++;
              console.log(`  + [${TYPE_LABEL[data.type]}] ${c.title} · ${data.author}: ${data.content.slice(0, 60).replace(/\s+/g, ' ')}`);
            } else if (action === 'update') {
              row.updated++;
              if (data.answer) row.answered++;
            }
            if (!DRY_RUN && action !== 'skip') await ref.set(data, { merge: true });
          }
        }
      }
      row.ok = true;
      const notes = [row.staff && `채널·답변 계정 댓글 ${row.staff}개 제외`, row.missing && `삭제·비공개 영상 ${row.missing}개`, row.disabled && `댓글 사용 중지 영상 ${row.disabled}개`].filter(Boolean);
      row.note = notes.join(', ');
      console.log(`  ✓ ${c.title}: 동영상 ${row.videos}개 · 댓글 ${row.comments}개 · 새 글 ${row.created}개 · 갱신 ${row.updated}개${notes.length ? ' · ' + row.note : ''}`);
    } catch (e) {
      row.ok = false; row.error = e.message;
      console.log(`  ✗ ${c.title}: ${e.message}`);
    }
    rows.push(row);
  }

  const ok = rows.filter((r) => r.ok).length;
  console.log(`완료: ${ok}/${rows.length}개 강좌`);
  writeSummary(today, rows);
  if (rows.length && ok === 0) process.exitCode = 1;
}

function writeSummary(today, rows) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');
  let md = `## YouTube 댓글 가져오기 ${today.date}${DRY_RUN ? ' (시험 실행)' : ''}\n\n| 강좌 | 동영상 | 댓글 | 새 글 (질의/평가/개선/기타) | 채널 답글→답변 | 비고 |\n|---|--:|--:|---|--:|---|\n`;
  for (const r of rows) {
    const b = r.byType;
    md += r.ok
      ? `| ${esc(r.course)} | ${r.videos} | ${r.comments} | ${r.created} (${b.qna}/${b.review}/${b.improve}/${b.other}) | ${r.answered} | ${esc(r.note)} |\n`
      : `| ${esc(r.course)} | - | - | - | - | ⚠️ ${esc(r.error)} |\n`;
  }
  appendFileSync(file, md + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

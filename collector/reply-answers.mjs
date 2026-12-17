// ============================================================
//  소통관 답변 → YouTube 답글 게시
//
//  YouTube 댓글에서 옮겨온 소통관 글에 관리자가 소통관에서 답변을 쓰면,
//  소통관 관리자 구글 계정(smwu.swc@gmail.com)의 YouTube 채널 이름으로
//  원래 YouTube 댓글에 같은 내용의 답글을 답니다. (일반 시청자가 답글을 다는 것과 같음)
//  게시한 뒤에는 글에 youtube.replyCommentId·replyPostedAt을 남겨 두 번 올리지 않습니다.
//
//  실행:  node reply-answers.mjs [--dry-run] [--max=30]
//  환경변수:
//    FIREBASE_SERVICE_ACCOUNT (또는 GOOGLE_APPLICATION_CREDENTIALS)
//    YT_OAUTH_CLIENT_ID, YT_OAUTH_CLIENT_SECRET
//    YT_REPLY_REFRESH_TOKEN   답변 계정이 youtube.force-ssl 권한을 허용해 받은 토큰
// ============================================================
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { initFirestore } from './collect.mjs';
import { kstToday } from './lib.mjs';
import { pendingReplies, replyText } from './comments-lib.mjs';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run') || process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
const MAX = Number((args.find((a) => a.startsWith('--max=')) || '--max=30').slice(6)) || 30;

async function accessToken() {
  const { YT_OAUTH_CLIENT_ID: id, YT_OAUTH_CLIENT_SECRET: secret, YT_REPLY_REFRESH_TOKEN: refresh } = process.env;
  if (!id || !secret || !refresh) return null;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`구글 로그인 토큰 갱신 실패 (${body.error || res.status}): YT_REPLY_REFRESH_TOKEN을 다시 발급해 주세요.`);
  return body.access_token;
}

async function yt(token, method, path, params, body) {
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${json?.error?.message || res.statusText}`);
  return json;
}

async function main() {
  const today = kstToday();
  const token = await accessToken();
  if (!token) {
    console.log('YT_REPLY_REFRESH_TOKEN 등이 설정되지 않아 YouTube 답글 게시를 건너뜁니다. (collector/README.md 참고)');
    return;
  }
  const me = await yt(token, 'GET', 'channels', { part: 'snippet', mine: 'true' });
  const channel = me.items?.[0];
  if (!channel) throw new Error('허용한 구글 계정에 YouTube 채널(핸들)이 없습니다. 그 계정으로 YouTube에 들어가 채널을 만든 뒤 다시 허용해 주세요.');
  console.log(`[소통관 답변 → YouTube 답글] ${today.date} · 게시 계정: ${channel.snippet?.title} (${channel.id})${DRY_RUN ? ' · 시험 실행' : ''}`);

  const db = await initFirestore();
  // 댓글 가져오기(comments.mjs)가 이 계정의 답글을 "답변"으로 알아보도록 채널 ID를 남깁니다.
  if (!DRY_RUN) await db.doc('settings/youtube').set({ answerChannelId: channel.id, answerChannelTitle: channel.snippet?.title || '', updatedAt: Date.now() }, { merge: true });
  const courses = await db.collection('courses').get();
  const all = [];
  for (const c of courses.docs) {
    const snap = await db.collection(`courses/${c.id}/posts`).where('source', '==', 'youtube').get();
    for (const d of snap.docs) all.push({ id: d.id, courseId: c.id, courseTitle: c.data().title, ref: d.ref, data: d.data() });
  }
  const todo = pendingReplies(all).slice(0, MAX);

  const rows = [];
  for (const p of todo) {
    const y = p.data.youtube;
    const row = { course: p.courseTitle, author: p.data.author, url: y.url };
    try {
      if (!DRY_RUN) {
        // 관리자가 소통관에서 "YouTube에 다시 올리기"를 누른 글: 예전 답글을 지우고 새로 올립니다.
        if (y.deleteCommentId) {
          await yt(token, 'DELETE', 'comments', { id: y.deleteCommentId }).catch((e) => {
            if (!/404|not found/i.test(e.message)) throw e;
          });
          await p.ref.set({ youtube: { deleteCommentId: null } }, { merge: true });
          row.deleted = true;
        }
        const r = await yt(token, 'POST', 'comments', { part: 'snippet' }, { snippet: { parentId: y.commentId, textOriginal: replyText(p.data.answer) } });
        await p.ref.set({ youtube: { replyCommentId: r.id, replyPostedAt: Date.now(), ownerReplied: true } }, { merge: true });
      }
      row.ok = true;
      console.log(`  ✓ ${p.courseTitle} · ${p.data.author}: ${row.deleted ? '예전 답글 삭제 후 ' : ''}답글 ${DRY_RUN ? '게시 예정' : '게시'}`);
    } catch (e) {
      row.ok = false; row.error = e.message;
      console.log(`  ✗ ${p.courseTitle} · ${p.data.author}: ${e.message}`);
      if (!DRY_RUN) await p.ref.set({ youtube: { replyError: e.message.slice(0, 300), replyTriedAt: Date.now() } }, { merge: true });
    }
    rows.push(row);
  }
  console.log(`완료: ${rows.filter((r) => r.ok).length}/${rows.length}건`);
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file && rows.length) {
    const esc = (s) => String(s ?? '').replace(/\|/g, '\\|');
    let md = `## 소통관 답변 → YouTube 답글 ${today.date}${DRY_RUN ? ' (시험 실행)' : ''}\n\n| 강좌 | 댓글 작성자 | 결과 |\n|---|---|---|\n`;
    for (const r of rows) md += `| ${esc(r.course)} | [${esc(r.author)}](${r.url}) | ${r.ok ? '✓' : '⚠️ ' + esc(r.error)} |\n`;
    appendFileSync(file, md + '\n');
  }
  if (rows.length && rows.every((r) => !r.ok)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

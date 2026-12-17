// YouTube 댓글을 소통관 글(질의·평가·개선사항)로 옮길 때 쓰는 순수 함수 모음
// (네트워크·Firestore 없이 테스트 가능)

// 소통관 글 종류: qna(질의) · review(평가) · improve(개선사항) · other(인사·광고 등, 공개 목록에서 숨김)
export const POST_TYPES = ['qna', 'review', 'improve', 'other'];

// 고정 댓글에서 안내하는 말머리. "질문: ...", "[평가] ...", "개선) ..." 처럼 쓰면 그대로 분류합니다.
const PREFIXES = [
  { type: 'qna', re: /^\s*[\[(【<]?\s*(질문|질의|문의|궁금|Q)\s*[\])】>:：.\-]/i },
  { type: 'review', re: /^\s*[\[(【<]?\s*(평가|후기|리뷰|소감)\s*[\])】>:：.\-]/ },
  { type: 'improve', re: /^\s*[\[(【<]?\s*(개선|건의|제안|요청|오류|오타|버그)\s*[\])】>:：.\-]/ },
];

// 개선 요청이 분명한 말 (물음표가 있어도 개선사항으로 봅니다)
const IMPROVE_STRONG = /(개선|건의|제안|했으면|하면 좋겠|면 좋겠|면 좋을|해\s?주시면 좋|추가해\s?주|올려\s?주시면|바랍니다|부탁드립니다)/;
// 강의 품질 문제를 말하는 표현
const IMPROVE_WEAK = /(오타|오류|틀렸|틀린|잘못|안\s?들려|안\s?들리|소리가 작|소리가 너무|음질|음량|화질|자막|끊겨|끊김|끊기|너무 빨|너무 느|빨라요|느려요|아쉽|아쉬운|불편|안 보여|안보여|흐려|에러)/;
// 질문 표현
const QUESTION = /([?？]|궁금|질문|어떻게|어떤|왜\s|무엇|뭔가요|뭐예요|뭐에요|인가요|나요|까요|을까|는지|ㄴ지|알려\s?주|방법이|있을까|되나요|되는지|가능한가|가능할까)/;
// 강좌에 대한 평가·소감
const REVIEW = /(감사|고맙|좋아요|좋네요|좋습니다|좋은 강의|좋은강의|유익|도움|최고|잘\s?봤|잘\s?보고|잘\s?들었|이해가 잘|이해가 쏙|명쾌|쉽게|쉬워|추천|재밌|재미있|훌륭|알찬|최고예요|굿|👍|❤|짱|만족|어려워|어렵네|어려웠|힘들)/;

/**
 * 댓글 하나를 질의·평가·개선사항 중 하나로 분류합니다.
 * @returns {{type:string, reason:string}}
 */
export function classifyComment(text) {
  const t = String(text || '').trim();
  if (!t) return { type: 'other', reason: '빈 댓글' };
  for (const p of PREFIXES) if (p.re.test(t)) return { type: p.type, reason: '말머리' };
  if (/https?:\/\/|www\.|t\.me\/|open\.kakao/i.test(t) && !QUESTION.test(t)) return { type: 'other', reason: '링크 포함(광고 의심)' };
  const letters = t.replace(/[\s\p{P}\p{S}\p{Emoji_Presentation}]/gu, '');
  if (letters.length < 2) return { type: 'other', reason: '내용 없음(이모지·기호만)' };
  if (IMPROVE_STRONG.test(t)) return { type: 'improve', reason: '개선 요청 표현' };
  if (QUESTION.test(t)) return { type: 'qna', reason: '질문 표현' };
  if (IMPROVE_WEAK.test(t)) return { type: 'improve', reason: '강의 품질 지적' };
  if (REVIEW.test(t)) return { type: 'review', reason: '평가·소감 표현' };
  // 나머지 일반 의견은 강좌에 대한 평가 의견으로 받습니다. (관리자가 소통관에서 바꿀 수 있음)
  return { type: 'review', reason: '일반 의견' };
}

// YouTube 댓글로 바로 가는 주소
export function commentUrl(videoId, commentId) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&lc=${encodeURIComponent(commentId)}`;
}

// 소통관 글 문서 ID (같은 댓글을 두 번 넣지 않도록 고정)
export function postDocId(commentId) {
  return 'yt_' + String(commentId).replace(/[^A-Za-z0-9_-]/g, '_');
}

function stableJson(o) {
  return JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
}

function clip(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/**
 * commentThreads API 결과 1건을 소통관 글 데이터로 바꿉니다.
 * @param {object} thread  commentThread 리소스 (part=snippet,replies)
 * @param {{videoId:string, videoTitle:string, ownerChannelId:string}} video
 * @param {object[]} [allReplies]  답글 전체(없으면 thread.replies.comments 사용)
 * @param {string[]} [answerChannelIds]  답변 계정(소통관 관리자 계정)의 YouTube 채널 ID
 * @returns {object|null} 영상 채널이나 답변 계정이 직접 단 댓글이면 null
 */
export function threadToPost(thread, video, allReplies, answerChannelIds = []) {
  const top = thread?.snippet?.topLevelComment;
  const s = top?.snippet;
  if (!top || !s) return null;
  const authorChannelId = s.authorChannelId?.value || '';
  const staff = new Set([video.ownerChannelId, ...answerChannelIds].filter(Boolean));
  if (staff.has(authorChannelId)) return null;
  const content = clip(s.textOriginal ?? s.textDisplay ?? '', 2000);
  const { type, reason } = classifyComment(content);
  const replies = allReplies || thread.replies?.comments || [];
  const ownerReplies = replies
    .filter((r) => staff.has(r.snippet?.authorChannelId?.value))
    .sort((a, b) => Date.parse(a.snippet.publishedAt) - Date.parse(b.snippet.publishedAt));
  const ownerReply = ownerReplies[0] || null;
  return {
    type,
    autoType: type,
    classifyReason: reason,
    author: clip(s.authorDisplayName || 'YouTube 시청자', 40),
    content,
    createdAt: Date.parse(s.publishedAt) || Date.now(),
    source: 'youtube',
    youtube: {
      commentId: top.id,
      videoId: video.videoId,
      channelId: video.ownerChannelId || '',
      videoTitle: clip(video.videoTitle, 200),
      url: commentUrl(video.videoId, top.id),
      authorChannelUrl: s.authorChannelUrl || '',
      publishedAt: s.publishedAt || '',
      updatedAt: s.updatedAt || '',
      likeCount: Number(s.likeCount || 0),
      replyCount: Number(thread.snippet?.totalReplyCount || 0),
      ownerReplied: !!ownerReply,
    },
    ownerReply: ownerReply
      ? { text: clip(ownerReply.snippet.textOriginal ?? ownerReply.snippet.textDisplay ?? '', 2000), at: Date.parse(ownerReply.snippet.publishedAt) || Date.now() }
      : null,
  };
}

/**
 * 이미 소통관에 있는 글(existing)과 새로 읽은 댓글(post)로 저장할 값을 정합니다.
 *  · 처음 보는 댓글: 새 글로 만들고, 채널 답글이 있으면 답변으로 기록
 *  · 이미 있는 글: 관리자가 바꾼 분류·직접 쓴 답변은 그대로 두고, 댓글 내용·좋아요 수만 갱신
 * @returns {{action:'create'|'update'|'skip', data:object}}
 */
export function mergePost(existing, post) {
  const { ownerReply, ...base } = post;
  if (!existing) {
    const data = { ...base, answer: null, answeredAt: null, importedAt: Date.now() };
    if (ownerReply) Object.assign(data, { answer: ownerReply.text, answeredAt: ownerReply.at, answerSource: 'youtube' });
    return { action: 'create', data };
  }
  const data = {
    content: base.content,
    youtube: { ...(existing.youtube || {}), ...base.youtube },
  };
  if (!existing.answer && ownerReply) Object.assign(data, { answer: ownerReply.text, answeredAt: ownerReply.at, answerSource: 'youtube' });
  const changed = data.content !== existing.content
    || stableJson(data.youtube) !== stableJson(existing.youtube || {})
    || 'answer' in data;
  return { action: changed ? 'update' : 'skip', data };
}

/**
 * 소통관에서 관리자가 쓴 답변 중 아직 YouTube에 답글로 올라가지 않은 글을 고릅니다.
 * @param {{id:string, courseId:string, data:object}[]} posts
 */
export function pendingReplies(posts, now = Date.now()) {
  return posts.filter(({ data: d }) => d
    && d.source === 'youtube'
    && typeof d.answer === 'string' && d.answer.trim()
    && d.answerSource !== 'youtube'
    && d.youtube && d.youtube.commentId
    && !d.youtube.ownerReplied
    && !d.youtube.replyCommentId
    && !d.youtube.replyError
    // 소통관 화면에서 바로 올리는 중이면(10분 이내) 건너뜀
    && !(typeof d.youtube.postingAt === 'number' && now - d.youtube.postingAt < 10 * 60 * 1000));
}

// YouTube 답글 본문 (댓글 최대 10,000자)
// 링크가 들어간 답글은 YouTube가 스팸 의심으로 "검토 보류"해 다른 사람에게 보이지 않으므로 답변만 올립니다.
export const EDUTALK_URL = 'https://smwuswc.github.io/edutalk/';
export function replyText(answer) {
  return clip(String(answer).trim(), 9000);
}

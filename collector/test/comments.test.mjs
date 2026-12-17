import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyComment, threadToPost, mergePost, postDocId, commentUrl, pendingReplies, replyText } from '../comments-lib.mjs';

const t = (s) => classifyComment(s).type;

test('말머리가 있으면 그대로 분류', () => {
  assert.equal(t('질문: 3강 코드가 실행이 안 돼요'), 'qna');
  assert.equal(t('[평가] 설명이 깔끔합니다'), 'review');
  assert.equal(t('개선) 자막이 있었으면'), 'improve');
  assert.equal(t('Q. 과제 제출은 어디에?'), 'qna');
});

test('질문 표현은 질의로', () => {
  assert.equal(t('파이썬 버전은 몇으로 설치해야 하나요?'), 'qna');
  assert.equal(t('이 부분 왜 결과가 다르게 나오는지 궁금합니다'), 'qna');
});

test('개선 요청은 물음표가 있어도 개선사항으로', () => {
  assert.equal(t('자막 추가해 주시면 좋겠어요'), 'improve');
  assert.equal(t('예제 파일도 올려주시면 안 될까요?'), 'improve');
  assert.equal(t('소리가 너무 작아요'), 'improve');
});

test('소감·일반 의견은 평가로, 광고·이모지는 기타로', () => {
  assert.equal(t('강의 정말 유익하네요 감사합니다'), 'review');
  assert.equal(t('오늘 3강까지 들었습니다'), 'review');
  assert.equal(t('👍👍'), 'other');
  assert.equal(t('부업 문의 https://t.me/xxx'), 'other');
  assert.equal(t(''), 'other');
});

const video = { videoId: 'V1', videoTitle: '1강 소개', ownerChannelId: 'OWNER' };
const thread = (text, replies = [], author = 'U1') => ({
  snippet: {
    totalReplyCount: replies.length,
    topLevelComment: {
      id: 'C1',
      snippet: { authorDisplayName: '@viewer', authorChannelUrl: 'http://youtube.com/@viewer', authorChannelId: { value: author }, textOriginal: text, publishedAt: '2026-11-03T01:00:00Z', updatedAt: '2026-11-03T01:00:00Z', likeCount: 2 },
    },
  },
  replies: { comments: replies },
});
const reply = (author, text, at) => ({ snippet: { authorChannelId: { value: author }, textOriginal: text, publishedAt: at } });

test('threadToPost: 출처(작성자·주소)를 남기고 채널 답글을 답변으로', () => {
  const p = threadToPost(thread('설치는 어떻게 하나요?', [reply('U2', '저도 궁금', '2026-11-03T02:00:00Z'), reply('OWNER', '2강을 보세요', '2026-11-04T00:00:00Z')]), video);
  assert.equal(p.type, 'qna');
  assert.equal(p.author, '@viewer');
  assert.equal(p.source, 'youtube');
  assert.equal(p.createdAt, Date.parse('2026-11-03T01:00:00Z'));
  assert.equal(p.youtube.url, 'https://www.youtube.com/watch?v=V1&lc=C1');
  assert.equal(p.youtube.ownerReplied, true);
  assert.deepEqual(p.ownerReply, { text: '2강을 보세요', at: Date.parse('2026-11-04T00:00:00Z') });
});

test('threadToPost: 채널이나 답변 계정이 직접 단 댓글은 가져오지 않음', () => {
  assert.equal(threadToPost(thread('공지입니다', [], 'OWNER'), video), null);
  assert.equal(threadToPost(thread('안내', [], 'ADMIN'), video, undefined, ['ADMIN']), null);
});

test('threadToPost: 답변 계정(소통관 관리자)이 단 답글도 답변으로', () => {
  const p = threadToPost(thread('질문: 과제?', [reply('ADMIN', '답변드립니다', '2026-11-04T00:00:00Z')]), video, undefined, ['ADMIN']);
  assert.equal(p.ownerReply.text, '답변드립니다');
});

test('mergePost: 새 글은 만들고, 관리자가 바꾼 분류와 답변은 유지', () => {
  const p = threadToPost(thread('설치는 어떻게 하나요?', [reply('OWNER', '2강을 보세요', '2026-11-04T00:00:00Z')]), video);
  const c = mergePost(null, p);
  assert.equal(c.action, 'create');
  assert.equal(c.data.answer, '2강을 보세요');
  assert.equal(c.data.answerSource, 'youtube');
  assert.equal('ownerReply' in c.data, false);

  const existing = { ...c.data, type: 'improve', answer: '소통관에서 쓴 답변' };
  const u = mergePost(existing, p);
  assert.equal(u.action, 'skip');
  assert.equal('type' in u.data, false);
  assert.equal('answer' in u.data, false);

  const edited = threadToPost(thread('설치는 어떻게 하나요? (윈도우)'), video);
  const u2 = mergePost(existing, edited);
  assert.equal(u2.action, 'update');
  assert.equal(u2.data.content, '설치는 어떻게 하나요? (윈도우)');
});

test('mergePost: 답변 없던 글에 나중에 채널 답글이 달리면 답변으로 기록', () => {
  const first = mergePost(null, threadToPost(thread('질문: 과제 기한?'), video)).data;
  const later = threadToPost(thread('질문: 과제 기한?', [reply('OWNER', '12월 말입니다', '2026-11-05T00:00:00Z')]), video);
  const u = mergePost(first, later);
  assert.equal(u.action, 'update');
  assert.equal(u.data.answer, '12월 말입니다');
});

test('postDocId / commentUrl', () => {
  assert.equal(postDocId('Ugx.ab-C'), 'yt_Ugx_ab-C');
  assert.equal(commentUrl('V', 'C'), 'https://www.youtube.com/watch?v=V&lc=C');
});

test('pendingReplies: 소통관에서 쓴 답변 중 아직 YouTube에 안 올라간 것만', () => {
  const yt = (extra = {}) => ({ commentId: 'C', channelId: 'OWNER', ...extra });
  const posts = [
    { id: 'a', data: { source: 'youtube', answer: '답', youtube: yt() } },
    { id: 'b', data: { source: 'youtube', answer: '답', answerSource: 'youtube', youtube: yt({ ownerReplied: true }) } },
    { id: 'c', data: { source: 'youtube', answer: '답', youtube: yt({ replyCommentId: 'R' }) } },
    { id: 'd', data: { source: 'youtube', answer: null, youtube: yt() } },
    { id: 'e', data: { answer: '소통관 직접 글', type: 'qna' } },
    { id: 'f', data: { source: 'youtube', answer: '답', youtube: yt({ channelId: 'OTHER' }) } },
    { id: 'g', data: { source: 'youtube', answer: '답', youtube: yt({ replyError: '403' }) } },
    { id: 'h', data: { source: 'youtube', answer: '답', youtube: yt({ postingAt: 1000 }) } },
  ];
  assert.deepEqual(pendingReplies(posts, 1000 + 60000).map((p) => p.id), ['a', 'f']);
  assert.deepEqual(pendingReplies(posts, 1000 + 11 * 60000).map((p) => p.id), ['a', 'f', 'h']);
});

test('replyText: 링크 없이 답변만 (링크가 있으면 YouTube가 보류함)', () => {
  assert.equal(replyText(' 감사합니다 '), '감사합니다');
});

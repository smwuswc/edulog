import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kstToday, prevMonth, viewDocId, courseTargets, parseYouTubeUrl, findViewCountInText, monthUpdate } from '../lib.mjs';

test('kstToday: UTC 15시 이후는 한국 날짜로 다음 날', () => {
  assert.deepEqual(kstToday(new Date('2026-12-31T15:30:00Z')), { date: '2027-01-01', year: 2027, month: 1 });
  assert.deepEqual(kstToday(new Date('2026-12-16T04:00:00Z')), { date: '2026-12-16', year: 2026, month: 12 });
});

test('prevMonth / viewDocId', () => {
  assert.deepEqual(prevMonth(2027, 1), { year: 2026, month: 12 });
  assert.equal(viewDocId('abc', 'YouTube', 2026, 3), 'abc__YouTube__2026-03');
});

test('courseTargets: 3개 채널만, 주소 있는 것만', () => {
  const c = { sites: [{ platform: 'SMMOOC', url: 'https://a' }, { platform: 'KOCW', url: 'https://k' }, { platform: 'YouTube', url: '' }, { platform: 'SWUNIV', url: ' https://s ' }] };
  assert.deepEqual(courseTargets(c), [{ platform: 'SMMOOC', url: 'https://a' }, { platform: 'SWUNIV', url: 'https://s' }]);
});

test('parseYouTubeUrl', () => {
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/playlist?list=PLVRhsx1MB5wA'), { playlistId: 'PLVRhsx1MB5wA' });
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=BSf69R6lWes&list=PLb4u8DSDYHWU4ddjGifKh8PqJaZNtclpR'), { playlistId: 'PLb4u8DSDYHWU4ddjGifKh8PqJaZNtclpR' });
  assert.deepEqual(parseYouTubeUrl('https://youtu.be/abc123'), { videoId: 'abc123' });
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=xyz'), { videoId: 'xyz' });
  assert.equal(parseYouTubeUrl('not a url'), null);
});

test('findViewCountInText', () => {
  assert.equal(findViewCountInText('작성자 관리자 2025-11-21 조회수 1,234 추천 0'), 1234);
  assert.equal(findViewCountInText('조회 87'), 87);
  assert.equal(findViewCountInText('내용 없음'), null);
});

test('monthUpdate: 처음 수집한 달은 그 달 첫 누적값 기준', () => {
  const r1 = monthUpdate(null, null, 1000, '2026-12-16');
  assert.equal(r1.count, 0); assert.equal(r1.manual, false);
  assert.equal(r1.fields.cumStart, 1000); assert.equal(r1.fields.source, 'auto');
  const r2 = monthUpdate({ ...r1.fields, count: 0 }, null, 1040, '2026-12-17');
  assert.equal(r2.count, 40); assert.equal(r2.fields.cumStart, 1000); assert.equal(r2.fields.cumStartDate, '2026-12-16');
});

test('monthUpdate: 지난달 마지막 누적값이 있으면 그 기준', () => {
  const prev = { cumStart: 900, cumEnd: 1100, source: 'auto', count: 200 };
  const r = monthUpdate(null, prev, 1130, '2027-01-01');
  assert.equal(r.count, 30); assert.equal(r.fields.cumStart, 1130);
});

test('monthUpdate: 수동 입력한 달(또는 source 없는 예전 값)은 count를 덮지 않음', () => {
  const r = monthUpdate({ count: 55, source: 'manual' }, null, 2000, '2026-12-16');
  assert.equal(r.manual, true); assert.equal('count' in r.fields, false); assert.equal(r.fields.cumEnd, 2000);
  const legacy = monthUpdate({ count: 10 }, null, 2000, '2026-12-16');
  assert.equal(legacy.manual, true);
});

test('monthUpdate: 누적값이 줄어도 음수가 되지 않음', () => {
  assert.equal(monthUpdate(null, { cumEnd: 500 }, 480, '2026-12-16').count, 0);
});

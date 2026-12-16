// SMMOOC / SWUNIV 화면 읽기를 로컬 HTML로 확인합니다 (실제 사이트 구조를 흉내낸 예시).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { smmoocTotal, swunivTotal, closeBrowser } from '../collect.mjs';

const pages = {
  '/smmooc': `<main></main><script>setTimeout(function(){document.querySelector('main').innerHTML='<dl><dt>강의수:</dt><dd><span>5</span>강</dd><dt>조회수:</dt><dd><i></i><span>1,445</span>회</dd></dl><ul><li>1.인공지능 개요 <span>228</span></li></ul>';},300)</script>`,
  '/swuniv': `<div class="board_view"><h3 class="view_tit">인공지능의 이해</h3><div class="info">관리자 2025-07-18 조회수 321</div></div>`,
  '/blocked': `<h1>접속할 수 없어요</h1><p>접근이 제한되었어요</p>`,
};
const server = createServer((req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(pages[req.url] || ''); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { await closeBrowser(); server.close(); });

test('SMMOOC: 강좌 전체 조회수(dt 조회수 옆 dd)를 읽음', async () => {
  assert.deepEqual(await smmoocTotal(base + '/smmooc'), { total: 1445, detail: '강좌 페이지 조회수' });
});
test('SWUNIV: 게시글 조회수를 읽음', async () => {
  assert.equal((await swunivTotal(base + '/swuniv')).total, 321);
});
test('SWUNIV: 해외 IP 차단 화면이면 알기 쉬운 오류', async () => {
  await assert.rejects(swunivTotal(base + '/blocked'), /해외 IP 차단/);
});

// 조회수 수집기에서 쓰는 순수 함수 모음 (네트워크·Firestore 없이 테스트 가능)

export const CHANNELS = ['SMMOOC', 'YouTube', 'SWUNIV'];

// 한국 시간 기준 오늘 {date:'YYYY-MM-DD', year, month}
export function kstToday(now = new Date()) {
  const k = new Date(now.getTime() + 9 * 3600 * 1000);
  const year = k.getUTCFullYear();
  const month = k.getUTCMonth() + 1;
  const day = k.getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return { date: `${year}-${pad(month)}-${pad(day)}`, year, month };
}

export function prevMonth(year, month) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

// edulog와 같은 문서 ID 규칙: {강좌ID}__{채널}__{YYYY-MM}
export function viewDocId(courseId, channel, year, month) {
  return `${courseId}__${channel}__${year}-${String(month).padStart(2, '0')}`;
}

// 강좌 문서에서 수집 대상 사이트 목록 [{platform, url}]
export function courseTargets(course) {
  const sites = Array.isArray(course.sites) ? course.sites : [];
  const list = sites
    .filter((s) => s && s.url && CHANNELS.includes(s.platform))
    .map((s) => ({ platform: s.platform, url: String(s.url).trim() }));
  if (!list.length && course.url && CHANNELS.includes(course.platform)) {
    list.push({ platform: course.platform, url: String(course.url).trim() });
  }
  return list;
}

// YouTube 주소에서 재생목록 ID 또는 동영상 ID를 꺼냅니다.
export function parseYouTubeUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const list = u.searchParams.get('list');
  if (list) return { playlistId: list };
  const v = u.searchParams.get('v');
  if (v) return { videoId: v };
  if (/(^|\.)youtu\.be$/.test(u.hostname)) {
    const id = u.pathname.replace(/^\//, '').split('/')[0];
    if (id) return { videoId: id };
  }
  const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/);
  if (m) return { videoId: m[1] };
  return null;
}

// "1,234" 같은 글자에서 숫자만
export function toInt(text) {
  const n = parseInt(String(text).replace(/[^0-9]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

// SWUNIV(아임웹 게시판) 글 화면 텍스트에서 조회수를 찾습니다. 예: "조회수 123", "조회 1,234"
export function findViewCountInText(text) {
  const m = String(text).match(/조회(?:수)?\s*[:：]?\s*([0-9][0-9,]*)/);
  return m ? toInt(m[1]) : null;
}

/**
 * 이번 달 문서에 쓸 값을 계산합니다.
 * 채널들은 "누적 조회수"만 보여주므로, 달마다 누적값의 처음·마지막을 기록하고
 * 이번 달 조회수 = 이번 달 마지막 누적값 − (지난달 마지막 누적값, 없으면 이번 달 처음 누적값)
 *
 * @param {object|null} current  이번 달 문서 데이터 (없으면 null)
 * @param {object|null} previous 지난달 문서 데이터 (없으면 null)
 * @param {number} total         오늘 수집한 누적 조회수
 * @param {string} date          오늘 날짜 YYYY-MM-DD
 * @returns {{fields:object, count:number, manual:boolean}}
 */
export function monthUpdate(current, previous, total, date) {
  const cur = current || {};
  const hasStart = typeof cur.cumStart === 'number';
  const cumStart = hasStart ? cur.cumStart : total;
  const cumStartDate = hasStart ? cur.cumStartDate : date;
  const prevEnd = previous && typeof previous.cumEnd === 'number' ? previous.cumEnd : null;
  const base = prevEnd != null ? prevEnd : cumStart;
  const count = Math.max(0, total - base);
  // 관리자가 직접 입력(또는 엑셀 등록)한 달은 count를 덮어쓰지 않습니다.
  // source가 없는 예전 문서도 수동 입력으로 봅니다.
  const manual = !!current && typeof cur.count === 'number' && cur.source !== 'auto';
  const fields = {
    cumStart, cumStartDate,
    cumEnd: total, cumEndDate: date,
    autoUpdatedAt: Date.now(),
  };
  if (!manual) Object.assign(fields, { count, source: 'auto', updatedAt: Date.now() });
  return { fields, count, manual };
}

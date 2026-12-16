# 조회수 자동 수집기

소통관(edutalk)에 등록된 강좌의 채널 주소를 매일 열어 **강좌 전체(동영상 합계) 누적 조회수**를 읽고,
edulog의 월별 조회수(`courses/{강좌ID}/monthlyViews`)에 이번 달 증가분을 기록합니다.
edulog 화면은 이 월별 값을 3개월씩 더해 **분기별**로 보여줍니다.

| 채널 | 읽는 방법 | 비고 |
|---|---|---|
| YouTube | YouTube Data API v3 — 재생목록의 모든 동영상 조회수 합계 | API 키 필요 (무료, 하루 1만 단위 중 수십 단위 사용) |
| SMMOOC | 강좌 페이지 상단 "조회수: N회" | |
| SWUNIV | 강좌 게시글의 조회수 | 해외 IP 차단 → GitHub에서는 실패할 수 있음. 한국 PC에서 실행하거나 수동 입력 |

## 월별 값 계산

채널들은 누적 조회수만 보여주므로, 매달 누적값의 처음(`cumStart`)과 마지막(`cumEnd`)을 저장합니다.

- 이번 달 조회수 = 이번 달 마지막 누적값 − 지난달 마지막 누적값
- 지난달 기록이 없으면(처음 수집한 달) 이번 달 처음 누적값과의 차이
- 그래서 **수집을 시작하기 전 기간의 조회수는 나눌 수 없습니다.** 지난 분기 값은 지금처럼 엑셀/수동 입력으로 넣어주세요.
- 관리자가 직접 입력한 달(`source`가 `auto`가 아닌 값)은 덮어쓰지 않습니다. 칸을 비우면 다음 수집부터 자동 값으로 돌아갑니다.

## 처음 설정 (한 번만)

1. **YouTube API 키**: Google Cloud 콘솔(Firebase와 같은 프로젝트 `swcu-ebf98` 사용 가능) → API 및 서비스 → 라이브러리에서
   "YouTube Data API v3" 사용 설정 → 사용자 인증 정보 → API 키 만들기 → 키 제한에서 "YouTube Data API v3"만 허용.
2. **Firebase 서비스 계정 키**: Firebase 콘솔 → 프로젝트 설정 → 서비스 계정 → "새 비공개 키 생성" → JSON 파일 다운로드.
3. GitHub 저장소 `smwuswc/edulog` → Settings → Secrets and variables → Actions → New repository secret
   - `YOUTUBE_API_KEY`: 1번 키
   - `FIREBASE_SERVICE_ACCOUNT`: 2번 JSON 파일 내용 전체
4. Actions 탭 → "조회수 자동 수집" → Run workflow (처음엔 "시험 실행" 체크) → 결과 표 확인.

이후 매일 한국 시간 새벽 3시에 자동 실행됩니다.

## 내 PC에서 실행 (SWUNIV 등)

```bash
cd collector
npm install
npx playwright install chromium
# Windows PowerShell은 $env:GOOGLE_APPLICATION_CREDENTIALS="C:\경로\키.json"
export GOOGLE_APPLICATION_CREDENTIALS=/경로/서비스계정키.json
node collect.mjs --only=SWUNIV --dry-run   # 결과만 보기
node collect.mjs --only=SWUNIV             # 기록
```

## 테스트

```bash
npm test
```

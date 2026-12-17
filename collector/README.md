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

## YouTube 과거 월별 조회수 가져오기 (한 번만)

YouTube Analytics에서 각 강좌 재생목록 동영상의 **실제 월별 조회수**를 받아, 동영상이 처음 올라온 달부터 지난달까지 채웁니다.
직접 입력한 달은 덮어쓰지 않고, 결과 표에 입력값과 분석값의 차이만 보여줍니다.

채널 주인 계정의 허락이 필요해서, 아래 준비를 한 번 해야 합니다.

1. [Google Cloud API 라이브러리](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=swcu-ebf98)에서 **YouTube Analytics API** "사용".
2. [OAuth 동의 화면](https://console.cloud.google.com/auth/overview?project=swcu-ebf98): 대상 "외부", 앱 이름 아무거나 → **테스트 사용자**에 YouTube 채널(숙명여자대학교 SW중심대학사업단)을 관리하는 구글 계정 추가.
3. [클라이언트 만들기](https://console.cloud.google.com/auth/clients/create?project=swcu-ebf98): 유형 **웹 애플리케이션**, 승인된 리디렉션 URI에 `https://developers.google.com/oauthplayground` 추가 → 클라이언트 ID와 보안 비밀 복사.
4. [OAuth Playground](https://developers.google.com/oauthplayground) → 오른쪽 위 톱니바퀴 → "Use your own OAuth credentials" 체크 → 3번의 ID·비밀 입력
   → 왼쪽 아래 입력칸에 `https://www.googleapis.com/auth/yt-analytics.readonly` 입력 → Authorize APIs
   → 채널 계정으로 로그인(채널 선택 화면이 나오면 사업단 채널 선택) → "Exchange authorization code for tokens" → **Refresh token** 복사.
5. 저장소 Secrets에 `YT_OAUTH_CLIENT_ID`, `YT_OAUTH_CLIENT_SECRET`, `YT_OAUTH_REFRESH_TOKEN` 등록.
6. Actions → "조회수 자동 수집" → Run workflow → 무엇을 실행할까요: **YouTube 과거 월별 조회수 가져오기**, "시험 실행" 체크 → 결과 표 확인 후 체크 해제하고 다시 실행.

테스트 모드 앱의 Refresh token은 7일 뒤 만료되므로, 한 번 가져온 뒤에는 Secrets에서 지워도 됩니다.

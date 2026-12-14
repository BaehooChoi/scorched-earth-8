# Scorched Earth 8

8인 온라인 턴제 포격 탱크 게임입니다. 링크를 공유하면 최대 8명이 함께 플레이하고, 빈자리는 AI가 채웁니다.

## 온라인 게임 접속 링크
https://scorched-earth-8.onrender.com/

## 공용 서버에 올리기 (Render 무료 플랜)

1. GitHub에 새 저장소를 만들고, 이 폴더의 파일을 모두 업로드합니다. `node_modules` 폴더는 올리지 않습니다.
2. https://render.com 에서 GitHub 계정으로 로그인합니다.
3. **New → Blueprint**를 고르고 1번 저장소를 선택합니다. `render.yaml` 설정으로 무료 웹 서비스가 만들어집니다.
4. 배포가 끝나면 `https://<서비스이름>.onrender.com` 주소가 생깁니다. 이 주소를 공유하면 됩니다.

무료 플랜은 15분 동안 접속이 없으면 잠들고, 다음 접속 때 깨어나는 데 1분쯤 걸립니다. 잠들거나 다시 배포하면 진행 중이던 방은 사라집니다.

## 내 컴퓨터에서 실행

```
npm install
npm start
```

브라우저에서 http://localhost:3000 을 엽니다.

## 조작

| 키 | 기능 |
|---|---|
| ← → | 포신 각도 (Shift: 0.1° 미세 조절) |
| ↑ ↓ | 발사 파워 (Shift: 1 단위) |
| Space / Enter | 발사 |
| Q / E, Tab | 무기 선택 / 무기 목록 |
| A / D | 이동 (연료 필요) |
| B | 배터리 사용 (최대 파워 복구) |
| M | 음소거 |

## 파일

| 파일 | 역할 |
|---|---|
| `server.js` | 방, 턴, 상점, 라운드 관리 |
| `sim.js` | 지형, 탄도, 폭발, 추락, AI (서버 권위 계산) |
| `public/shared.js` | 무기·아이템 표 (서버와 브라우저 공용) |
| `public/client.js` | 화면, 조작, 연출, 소리 |
| `render.yaml` | Render 배포 설정 |

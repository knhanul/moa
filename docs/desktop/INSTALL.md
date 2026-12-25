# 누니 모아 포스트잇 (Windows) 설치와 실행

로그인과 인터넷 없이 쓰는 Windows 10/11(64비트)용 포스트잇입니다. 메모는 이 PC에만 저장되며 웹서비스와 자료를 주고받지 않습니다.

## 1. 설치 파일로 실행하기 (권장)

1. GitHub의 [Desktop (Windows) 실행 목록](https://github.com/knhanul/moa/actions/workflows/desktop-windows.yml)에서 초록색으로 끝난 가장 최근 실행을 엽니다. GitHub 로그인이 필요합니다.
2. 아래쪽 **Artifacts**에서 `nuni-moa-desktop-windows`를 내려받아 압축을 풉니다. 30일이 지나면 지워지므로, 그때는 2번 방법으로 직접 빌드합니다.
3. `…-setup.exe`를 실행합니다. 관리자 권한은 필요 없습니다.
4. 코드 서명이 없어 "Windows의 PC 보호" 화면이 나올 수 있습니다. 파일의 체크섬을 `SHA256SUMS.txt`와 비교한 뒤 **추가 정보 → 실행**을 누릅니다.

   ```powershell
   Get-FileHash .\*-setup.exe -Algorithm SHA256
   ```

5. 시작 메뉴에서 **누니 모아**를 실행합니다. 빈 포스트잇이 하나 열리고 작업 표시줄 오른쪽 트레이에 아이콘이 생깁니다. 아이콘이 안 보이면 `^`를 눌러 봅니다.

> **인터넷이 전혀 없는 PC:** 기본 설치 파일은 화면 표시용 WebView2가 없을 때만 인터넷에서 받습니다. Windows 11과 최신 Windows 10에는 대개 이미 있습니다. WebView2도 인터넷도 없는 PC에는 WebView2를 포함한 `…-offline.exe`가 필요하며, `npm run desktop:build:offline`으로 만듭니다. 이 구성은 아직 실제로 빌드해 확인하지 않았습니다.

## 2. 소스에서 실행하기

필요한 것:

- Node.js 22
- [Rust](https://rustup.rs) (stable, MSVC)
- Visual Studio Build Tools의 **C++를 사용한 데스크톱 개발**

PostgreSQL, Docker, `.env`는 필요 없습니다.

```powershell
git clone https://github.com/knhanul/moa.git
cd moa
git switch claude/project-thread-mwifuk
npm ci
npm run desktop:dev      # 개발 실행 (첫 실행은 Rust 빌드로 몇 분 걸림)
npm run desktop:build    # 설치 파일 만들기
```

설치 파일은 `apps/desktop/src-tauri/target/release/bundle/nsis/`에 생깁니다.

개발 실행도 설치본과 같은 메모를 씁니다. 따로 시험하려면 먼저 빈 폴더를 지정합니다.

```powershell
$env:MOA_DATA_DIR = "$env:TEMP\moa-test"
npm run desktop:dev
```

## 3. 사용법

| 하고 싶은 일 | 방법 |
|---|---|
| 새 메모 | `Ctrl+Alt+N`, 포스트잇의 `+`, 트레이 메뉴 |
| 메모 목록과 검색 | `Ctrl+Alt+M`, 트레이 메뉴 |
| 전체 숨기기/보이기 | `Ctrl+Alt+H`, 트레이 메뉴 |
| 이미지 넣기 | `Win+Shift+S`로 캡처한 뒤 `Ctrl+V` |
| 태그 | 본문에 `#업무/회의` 입력 |
| 링크 열기 | `Ctrl`을 누른 채 클릭 |
| 포스트잇 닫기 | `X`. 메모는 목록에 남음 |
| 프로그램 끝내기 | 트레이 메뉴의 종료 |

저장 버튼은 없습니다. 입력을 멈추면 바로 저장되고 오른쪽 아래에 상태가 표시됩니다. 단축키와 Windows 시작 시 자동 실행은 설정에서 바꿉니다.

## 4. 직접 확인할 항목

자동으로 확인할 수 없거나 실제 PC마다 다른 부분입니다.

- [ ] 한글을 빠르게 입력해도 글자가 빠지거나 겹치지 않는다
- [ ] `Win+Shift+S` 캡처를 `Ctrl+V`로 붙여 넣으면 보인다
- [ ] 포스트잇 세 개를 옮기고 색을 바꾼 뒤 종료하고 다시 실행하면 그대로 열린다
- [ ] 트레이 아이콘 왼쪽 클릭과 오른쪽 클릭 메뉴가 동작한다
- [ ] 자동 실행을 켜고 PC를 다시 시작하면 포스트잇이 돌아온다
- [ ] 모니터를 빼거나 배율을 바꿔도 포스트잇이 화면 안에 있다
- [ ] 다른 프로그램을 쓰는 중에도 단축키가 동작한다
- [ ] 인터넷을 끊고도 위 항목이 똑같이 동작한다

## 5. 자료 위치와 복구

기본 위치는 `%LOCALAPPDATA%\kr.co.nuni.moa.desktop\data`입니다.

| 이름 | 내용 |
|---|---|
| `moa.db` (`-wal`, `-shm`) | 메모 |
| `attachments`, `thumbnails` | 이미지와 첨부파일 |
| `drafts` | 저장에 실패했을 때 남기는 초안 |

- **위치 바꾸기:** 설정에서 바꿉니다. 복사하고 검증한 뒤 새 위치를 쓰며, 원래 폴더는 지우지 않습니다. 네트워크 드라이브는 쓸 수 없습니다.
- **백업:** 백업 화면은 아직 없습니다. 트레이에서 종료한 뒤 `data` 폴더 전체를 복사해 두세요. `moa.db`만 복사하면 안 됩니다.
- **복원:** 종료한 상태에서 복사해 둔 폴더로 `data`를 바꿉니다. 기존 폴더는 이름을 바꿔 남겨 두세요.
- **프로그램 제거:** Windows 설정의 앱 목록에서 지웁니다. 메모 폴더는 남습니다.

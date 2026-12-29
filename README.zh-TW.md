# gLoop

[![test](https://github.com/romanticamaj/gloop/actions/workflows/test.yml/badge.svg)](https://github.com/romanticamaj/gloop/actions/workflows/test.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[English](README.md)

**三個 skill，讓 coding agent 從零開一個產品，並且連續做好幾個星期：手機 App、後端、網站，附一套 agent
自己就能跑的測試、session 中斷也接得回來的功能開發循環，以及一定要你說「可以」才會執行的部署。**

gLoop 不是你的 App 要依賴的框架。這些 skill 會把一般的腳本裝進你的 repo（`tools/gloop/`），之後 repo
自己檢查自己：一個指令決定這次改動要跑哪些測試；通過之後留下一個「這個版本的檔案確實通過」的記錄；
做到哪裡是從 git 讀出來的，不是靠某個忘了更新的狀態檔。

它整理自三個實際上線的專案：一組有實機測試流程的原生 App、一個用命令列工具部署的網站與後端，以及
一個靠功能清單驅動、跨很多 session 的長期開發。

## 安裝

每一種 coding agent 各裝一次，裝進去的 skill 檔案都一樣。

**Claude Code**

```text
/plugin marketplace add romanticamaj/gloop
/plugin install gloop@gloop
```

**Codex**

```bash
codex plugin marketplace add romanticamaj/gloop
codex plugin add gloop@gloop
```

裝完開一個新的 session。`/skills` 會列出三個 skill，也可以直接講你要做什麼。

**Gemini CLI**

```bash
gemini extensions install https://github.com/romanticamaj/gloop
```

**Cursor、OpenCode、GitHub Copilot，以及其他讀得懂 Agent Skills 的 agent**

```bash
npx skills add romanticamaj/gloop
```

這會把三個 skill 資料夾複製到該 agent 的 skills 目錄。

然後直接說你要什麼：「開新專案，要有 App、後端和網站」、「做下一個功能」、「可以上線了嗎」。

需求：Node 20 以上（`backend` 零件的函式測試需要 22.18 以上）、git、bash。iOS、上架和夜間檢查這幾個零件需要 macOS。

## 各 agent 拿到什麼

只要 agent 讀得懂 Agent Skills，三個 skill 都能用。差別在部署前的那層保護，要看該 agent 允許專案的
hook 做到什麼程度。

| | Claude Code | Codex | Gemini CLI | 其他 agent |
|---|---|---|---|---|
| 三個 skill | plugin | plugin | extension | `npx skills add` |
| agent 讀的專案規則 | `CLAUDE.md` → `AGENTS.md` | `AGENTS.md` | `GEMINI.md` → `AGENTS.md` | `AGENTS.md` |
| 直接打部署指令會被專案的 hook 擋下 | 會 | 會，要先信任專案，再在 `/hooks` 信任這個 hook | 會，資料夾要先設為信任 | 不會 |
| 部署怎麼取得你的同意 | agent 執行 go 指令，你回答權限詢問 | 你在自己的終端機執行 go 指令 | 你在自己的終端機執行 go 指令 | 你在自己的終端機執行 go 指令 |
| 實際在 session 裡看過 | hook 擋下指令、go 指令停下來等同意 | hook 擋下 push | 還沒有 | 還沒有 |

在 Claude Code 以外，hook 沒辦法把權限詢問送到你面前，所以 gLoop 在那裡完全不讓 agent 自己執行 go：
hook 會拒絕那一行，腳本本身也會拒絕。代價是你要多貼一次指令，換來的是不會有任何一次部署是沒問過你的。
每個專案都會有一份 `docs/agents.md`，把這件事告訴 agent。

## 三個 skill

| Skill | 你說 | 它做什麼 |
|---|---|---|
| `gloop` | 「開新專案」、「建後端」、「加測試資料庫」 | 第一天的問題只問一次，檢查這台機器，裝上產品需要的零件，並證明骨架是通的：每個平台一個測試，用一個指令跑到全綠 |
| `gloop-feature` | 「這是功能清單」、「做下一個功能」、「修這個 bug」、「繼續」 | 把清單拆成功能單，每一項驗收條件都對應到測試；一次做一個功能（先寫測試、獨立審查、合併到整合分支）；中斷之後從磁碟上的狀態接續 |
| `gloop-ship` | 「發版」、「部署函式」、「送 TestFlight」、「上架」 | 發版前檢查、自動產生「可以／不可以發」的摘要、要你同意才執行的部署與上傳、部署後的檢查、回滾 |

## 會裝進你 repo 的東西

skill 裝的是**零件**：`tools/gloop/` 底下的腳本、一張把「改了哪些路徑」對應到「要跑哪些檢查」的
`gates.json`、App 和網站的骨架，以及幾份簡短的文件。裝完之後 repo 不靠 plugin 也能運作，CI 跑的是同一批腳本。

| 想法 | 落在哪裡 |
|---|---|
| 一個指令決定要跑什麼、這次改動行不行 | `node tools/gloop/check.mjs --changed` |
| 「檢查過了」指的是這一版檔案，不是印象中跑綠過 | 以檔案樹雜湊為鍵的記錄，`stamp.mjs verify` |
| 卡住的測試會被砍掉，不是一直等；兩個 agent 不會搶同一台模擬器 | 每個檢查外面都有逾時監看和鎖 |
| 任何會離開這台機器的動作都要擁有者同意 | `go.mjs`、擋下常見直接寫法的 hook，而且每支部署腳本會自己再確認一次 |
| 做完了什麼是從 git 讀的，不是靠人更新的檔案 | `features.mjs status`、`features.mjs handoff` |
| 只有擁有者能提供的設定，依順序列出來並標明要等多久 | `docs/setup.md`、`setup.mjs pending` |
| 寫給 agent 的每一條規則，都要寫出是哪支腳本或測試在把關 | `AGENTS.md`，由 `meta` 檢查驗證 |

零件是在需要的時候才加，不是第一天全部裝上。

| 零件 | 什麼時候加 | 內容 |
|---|---|---|
| `core` | 第一天 | 檢查執行器、通過記錄、逾時監看、鎖、同意閘門、防護 hook、機器檢查、worktree、`AGENTS.md` |
| `features` | 第一天 | 功能單、從 git 推導的狀態、執行記錄、自動產生的交接摘要 |
| `ios` | 產品有 iOS App | SwiftUI + XcodeGen 骨架、專案自己的模擬器、單元與 UI 測試（零個測試視為失敗）；你開啟後，接著實體 iPhone／iPad 時同一套 UI 測試也在實機上跑 |
| `android` | 產品有 Android App | Compose 骨架、固定連接埠的專案模擬器、單元與 UI 測試；你開啟後，接著實體 Android 裝置時同一套 UI 測試也在實機上跑 |
| `web` | 產品有網站 | Next.js 骨架，附版本指紋、正式建置的瀏覽器檢查、上線後檢查 |
| `backend` | 產品有後端 | Supabase 目錄結構、migration 規則、一支拆成接線與可測邏輯的函式 |
| `fixture` | 前端要連後端 | 本機的後端替身，可以模擬錯誤，給 UI 測試用 |
| `parity` | 第二個 App 平台有了第一個行為 | 一張把每個行為的 iOS 測試和 Android 測試配對的表，擋下只修一邊的改動 |
| `spec` | 專案有寫下來的規格，或有 bug 回頭而測試本該擋住 | 有編號的規格條目，每條都要有指名的測試；最後一道檢查要求這些測試真的跑過；每個修正都要在踩坑紀錄加一筆 |
| `testdb` | 有了第一個 migration 檔 | 用完即丟的 Postgres（跑在 Docker context 上），測 migration 和資料列權限 |
| `ledger` | 快要第一次部署 | 「已部署的」對照「repo 裡的」、部署包裝腳本、正式環境 migration |
| `release` | 計畫第一次發版 | 發版計畫、發版前檢查、可否發版摘要、網站發版腳本、回滾 |
| `release-ios` | 排定第一次上傳 TestFlight | 重用這台機器 App Store Connect API key 的 fastlane lane |
| `release-android` | 排定第一次上傳 Play | 用 Play 服務帳號的 fastlane lane、版本號檢查、簽章金鑰放在 repo 外 |
| `milestones` | 功能超過十個左右 | 里程碑清單（含人工關卡和完成條件）、執行計畫 |
| `ci` | repo 放在 GitHub | 一個在 pull request 上跑快速檢查的 workflow |
| `nightly` | 合併時只跑跟路徑相關的檢查 | 每晚跑全部檢查並寫出報告的 launchd 工作 |

`node <skill>/scripts/gloop.mjs list` 會列出每個零件、加入時機和相依。

## 它是什麼、不是什麼

- **有範本的技術組合：**原生 iOS（SwiftUI、XcodeGen）、原生 Android（Compose）、Supabase、Vercel 上的
  Next.js。其他技術組合仍然可以用引擎、功能循環和發版流程，只是要自己把指令接進 `gates.json`。
- **商店上傳**用 fastlane，搭配已經放在這台機器上、repo 以外的 App Store Connect API key 和 Play
  服務帳號。送 App Store 審查和 Play 正式發佈仍然是你在網頁後台手動做。
- **這裡的「CD」**是 agent 在你的 Mac 上執行有把關的腳本。雲端 CI 只跑快速檢查；模擬器的檢查靠本機的
  通過記錄。
- **防護 hook 是安全帶，不是鎖。**它擋的是手滑；能改檔案的 agent 有心的話繞得過去。真正的界線是權限
  詢問、正式分支的分支保護，以及權限剛好夠用的 token，這些由「擁有者步驟」設定。什麼算漏洞寫在
  [SECURITY.md](SECURITY.md)。
- App 和商店相關的零件需要 macOS。

## 驗證過的，和沒驗證的

寫這些 skill 的時候在真實工具上跑過（2026 年 12 月，Xcode 26.3、Android Gradle Plugin 9.2、Node 22、
Next.js 16）：iOS 和 Android 骨架在全新的手機與平板模擬器上建置並通過單元和 UI 測試；網站骨架建置並
通過瀏覽器檢查；測試資料庫在遠端 Docker 主機上跑過。三個全新的 Claude Code agent（每一輪修正後各一個）
只靠 skill 的文字，各自建出一個四個平台的產品、做完並合併一個功能、在測試資料庫上驗證第一個
migration，被要求發版時也都被發版前檢查擋下；只給「繼續」兩個字的新 session 每次都接回進行中的功能。
三個裡只有第一個跑了模擬器檢查，另外兩個在那之前就停了。

在真實的 Claude Code session（無頭模式、允許 Bash）裡，防護 hook 擋下了 `fastlane beta` 並顯示訊息，
`go.mjs --go` 那一行停下來等同意、沒有執行。沒有觀察到的是：有人按下同意之後指令接著執行；以及略過
權限模式下 hook 的行為，所以 hook 在那個模式下一律拒絕 go。

從這個 GitHub repo 安裝，在 Claude Code 2.1、Codex 0.172、Gemini CLI 0.34 上各用一份空的設定實際跑過，
也用 `npx skills add` 裝進一個空專案：每一次三個 skill 都找得到，而且用 skills CLI 裝下來的那份建立的專案，
自己的檢查是綠的。在真實的無頭 Codex session 裡，hook 擋下了 `git push origin main` 並顯示防護訊息，Codex
送給 hook 的內容和測試餵的一致。要求它執行 go 指令時，那個 Codex session 自己就拒絕了，理由是專案的
`AGENTS.md`，所以 hook 本身對 go 的拒絕只有測試驗過。在還沒被信任的 Codex 專案裡，hook 檔根本不會載入，
直接打的指令在那裡是會執行的。沒有跑過真實的 Gemini CLI session，它的 hook 轉接是照文件描述的輸入來
測的。還沒有人用 Codex 或 Gemini CLI 靠這些 skill 做過一個功能或發過一次版。

沒有對真實服務跑過的：所有會連到 Apple 或 Google 的 fastlane lane、所有會連到代管的 Supabase、Vercel
或 Cloudflare 專案的指令、`ci` 零件的 workflow 在 GitHub runner 上的執行，以及 launchd 裡的夜間工作。
這些都是對著替身測的。第一次真的上傳和部署時，預期會要修一些小地方，修好之後請把修正搬回零件裡。

## 開發 gLoop 本身

```bash
bash test.sh        # 驗證每個零件並跑完所有自我測試；不需要網路和裝置，大約五分鐘
```

每次 push 都會在 macOS 和 Linux、Node 20 和 22 上跑同一套測試；需要 macOS 或較新 Node 的測試在其他環境會自動略過。

零件放在 `skills/gloop/assets/pieces/<piece>/`，格式寫在 `skills/gloop/references/pieces.md`。在專案裡
做的修正，要連同測試搬回零件，再用 `gloop.mjs upgrade` 帶到其他專案。詳見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 授權

MIT。見 [LICENSE](LICENSE) 與 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

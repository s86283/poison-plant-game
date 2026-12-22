# 這草有毒！｜GitHub Pages ＋ Firebase Realtime Database 部署教學

本版本已改寫為 **「模式 B（教師頁裁判）＋ Firebase Realtime Database」**，全程使用 **GitHub Pages** 與 **Firebase Spark 免費方案（免綁信用卡、免安裝 Node.js、免寫終端機指令）** 即可上線使用。

---

## 一、運作原理與課堂使用方式

* **GitHub Pages**：託管網頁與 12 張植物圖片，學生平板掃描 QR 即可開啟。
* **Firebase Realtime Database**：即時同步四桌房間狀態、個人手牌（嚴格隔離，其他學生無法偷看）、辨識挑戰密答與教師成績紀錄。
* **模式 B（教師頁裁判）**：
  * 上課時，老師在電腦開啟 **遊戲入口（`index.html`）** 或 **教師端（`teacher.html`）** 並登入教師帳號，教師瀏覽器即自動擔任四桌裁判（發牌、計分、10 秒倒數、20 秒辨識作答、AI 出牌）。
  * 如果老師同時開了「遊戲入口」和「教師端」兩個分頁，系統會自動選一個擔任主裁判、另一個待命備援；關掉其中一個也不會中斷遊戲！
  * 若教師不小心按到重新整理（F5），遊戲進度會自動從 Firebase 還原，不會掉局。

---

## 二、步驟 1：建立 Firebase 專案（全程免費 Spark 方案）

1. 前往 [Firebase Console](https://console.firebase.google.com/) 登入 Google 帳號，點選 **「新增專案」**（例如命名 `poison-plant-game`），Google Analytics 可關閉以加快建立。
2. **啟用 Authentication（登入驗證）**：
   * 左側選單點 **Build（建構）→ Authentication → 開始使用**。
   * 在 **Sign-in method（登入方式）** 分頁啟用兩項：
     1. **匿名（Anonymous）**：開啟並儲存（讓學生平板免註冊自動登入）。
     2. **電子郵件／密碼（Email/Password）**：開啟第一項「電子郵件／密碼」並儲存（不要開啟 Email link）。
   * 切換到 **Users（使用者）** 分頁 → 點 **新增使用者** → 建立一組老師專用帳密（例如 `teacher@school.edu.tw` 與密碼，**信箱請記下來並保持全小寫**）。
3. **建立 Realtime Database（即時資料庫）**：
   * 左側選單點 **Build（建構）→ Realtime Database → 建立資料庫**。
   * 區域建議選 **新加坡 (`asia-southeast1`)**（台灣連線延遲最低）。
   * 初始規則先選「以鎖定模式啟動」，點「啟用」。
   * 進入資料庫後，切換到上方的 **規則（Rules）** 分頁：
     * 打開本壓縮檔內的 `database.rules.json`，把裡面全部的 `REPLACE_WITH_TEACHER_EMAIL` 替換成剛才建立的**教師 Email（全小寫）**。
     * 整段貼到 Firebase 的規則編輯框，按 **發佈（Publish）**。
4. **取得網頁設定碼（`firebaseConfig`）**：
   * 點左上角齒輪 → **專案設定** → 拉到最下面「您的應用程式」→ 點選 **`</>`（網頁）** 圖示。
   * 輸入名稱（例如 `poison-plant-web`），**不用勾選 Firebase Hosting**，按「註冊應用程式」。
   * 複製畫面上出現的 `firebaseConfig = { ... }`（確認裡面包含 `databaseURL`；若沒有，請從 Realtime Database 頁面上方複製 `https://....firebasedatabase.app` 補上）。

---

## 三、步驟 2：補上 Firebase 設定

1. 用記事本（或 VS Code）打開本資料夾的 **`firebase-config.js`**：
   * 把剛才複製的 `firebaseConfig` 貼進去覆蓋佔位文字。
   * 把 `TEACHER_EMAIL` 改成剛才建立的教師 Email（全小寫），存檔。
2. 本壓縮檔已自動包含 `styles.css` 與 `assets/` 內的 **12 張植物照片**（`01夾竹桃.JPG` ～ `12海檬果.JPG`），無須另外複製。

---

## 四、步驟 3：上傳到 GitHub Pages 免費上線

1. 登入 [GitHub](https://github.com/)，按右上角 **`+` → New repository**。
2. Repository name 填 `poison-plant-game`，權限選 **Public**（免費帳號使用 GitHub Pages 須設為 Public；放心，學生手牌與教師成績都存於受安全規則保護的 Firebase，不在 GitHub 上），按 **Create repository**。
3. 在新專案頁面點 **uploading an existing file**：
   * 將本資料夾裡**所有檔案與 `assets` 資料夾**全部拖曳上傳（確認 `index.html` 在最外層，`assets/` 裡有 12 張照片）。
   * 按下綠色的 **Commit changes**。
4. 上方分頁點 **Settings** → 左側選單點 **Pages**：
   * Source 選 **Deploy from a branch**。
   * Branch 選 **`main`** 與 **`/ (root)`** → 按 **Save**。
5. 等約 1～2 分鐘重新整理，頁面最上方會出現你的永久免費網址：
   `https://你的GitHub帳號.github.io/poison-plant-game/`

---

## 五、步驟 4：加上授權網域（重要！）

1. 回到 Firebase Console → **Authentication → Settings（設定）→ 授權網域（Authorized domains）**。
2. 點 **新增網域**，輸入 `你的GitHub帳號.github.io` 並按新增，這樣教師登入與學生匿名登入就能在 GitHub Pages 正常運作。

---

## 六、上課前 30 秒檢查清單

1. 教師電腦打開 `https://你的GitHub帳號.github.io/poison-plant-game/`。
2. 在最上方狀態列登入教師 Email／密碼，確認出現綠色標籤 **「主機裁判運作中」**。
3. 點擊各桌 QR 投影（或到 `qr.html` 印出桌牌，**網址固定後印一次就能重複使用**）。
4. 學生掃碼加入即可開玩！

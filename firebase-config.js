// ============================================================================
// 【已完成設定！】
// 已填入專案 poison-plant-game 的 firebaseConfig 與教師登入信箱。
// 無須再手動修改，直接將本資料夾上傳至 GitHub Pages 即可。
// ============================================================================

export const firebaseConfig = {
  apiKey: "AIzaSyDlVLM3yl6cdx94tDKJwFHRXfZNykUgI_4",
  authDomain: "poison-plant-game.firebaseapp.com",
  databaseURL: "https://poison-plant-game-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "poison-plant-game",
  storageBucket: "poison-plant-game.firebasestorage.app",
  messagingSenderId: "102469392654",
  appId: "1:102469392654:web:61d2f7111f63f8ad5c5f5f"
};

// 教師帳號 Email（全小寫），須與 Firebase Authentication 及 database.rules.json 一致
export const TEACHER_EMAIL = "s86283@ckjh.tc.edu.tw";

export function isFirebaseConfigured() {
  const required = [
    firebaseConfig.apiKey,
    firebaseConfig.authDomain,
    firebaseConfig.databaseURL,
    firebaseConfig.projectId
  ];
  return required.every(v => typeof v === 'string' && v.trim() !== '' && !v.includes('REPLACE_WITH_'));
}

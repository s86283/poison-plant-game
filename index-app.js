import {
  firebaseReady,
  auth,
  db,
  ref,
  onValue,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  isTeacherUser
} from './firebase-client.js';
import { API_VERSION, asArray, escapeHtml, getBasePathUrl } from './game-data.js';
import { startTeacherReferee } from './firebase-engine.js';

const $ = s => document.querySelector(s);
const grid = $('#qrGrid');
const hint = $('#hint');
const labels = { waiting: '等待玩家', countdown: '開局倒數', playing: '進行中', finished: '本局結束' };
let gameBase = getBasePathUrl();
let refereeHandle = null;
let lastActiveVal = null;

function compactName(p) {
  if (p.isAI) return `${p.name} · AI`;
  if (p.teamNo != null && p.seatNo != null) return `${p.teamNo}小隊 · ${p.seatNo}號`;
  return p.name;
}

function standings(players) {
  let place = 0, lastScore = null;
  return [...players]
    .sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name), 'zh-Hant'))
    .map((p, i) => {
      if (i === 0 || p.score !== lastScore) place = i + 1;
      lastScore = p.score;
      return { ...p, place };
    });
}

function liveCard(room) {
  const players = asArray(room.players);
  const history = asArray(room.history);
  const host = room.hostName
    ? escapeHtml(compactName(players.find(p => p.name === room.hostName) || { name: room.hostName }))
    : '尚未選出';
  const people = players.length;
  const real = players.filter(p => !p.isAI).length;
  const ai = people - real;
  const awayPlayers = players.filter(p => p.pageAway && !p.isAI);
  const title = room.status === 'playing'
    ? `第 ${room.currentGame} 局 · 第 ${room.turnNo} 回合`
    : room.status === 'finished' && history.length
      ? `第 ${history[history.length - 1].gameNo} 局已結束`
      : room.gamesStarted
        ? `已進行 ${room.gamesStarted} 局`
        : '尚未開局';

  let scorePlayers = [], scoreLabel = '';
  if (room.status === 'playing') {
    scorePlayers = standings(players);
    scoreLabel = '即時排名';
  } else if (history.length) {
    const latest = history[history.length - 1];
    scorePlayers = standings(asArray(latest.players));
    scoreLabel = room.status === 'finished' ? `第 ${latest.gameNo} 局排名` : '上一局排名';
  }

  const shown = scorePlayers.filter(p => p.place <= 3);
  const list = shown.length
    ? `<ol class="live-rank">${shown.map(p => `<li><span class="rank-medal">${['', '🥇', '🥈', '🥉'][p.place] || `${p.place}名`}</span><span>${escapeHtml(compactName(p))}${p.isAI ? ' · AI' : ''}</span><b>${p.score} 分</b></li>`).join('')}</ol>${scorePlayers.length > 3 ? `<details class="all-ranks"><summary>查看全部 ${scorePlayers.length} 位排名</summary><ol>${scorePlayers.map(p => `<li>${p.place}名 · ${escapeHtml(compactName(p))}${p.isAI ? ' · AI' : ''}：${p.score} 分</li>`).join('')}</ol></details>` : ''}`
    : '<p class="live-empty">本桌尚無結算排名</p>';

  return `<div class="room-live"><div class="live-head"><strong>第 ${room.id} 桌賽況</strong><span class="status-pill ${room.status}">${labels[room.status] || room.status}</span></div><div class="room-meta"><span>👥 ${people} / 8 人（真人 ${real}${ai ? `、AI ${ai}` : ''}）</span><span>👑 桌長：${host}</span><span>🎴 ${escapeHtml(title)}</span>${awayPlayers.length ? `<span class="away-count">⚠ ${awayPlayers.length} 人離開遊戲畫面</span>` : ''}</div>${people ? `<div class="live-roster">${players.map(p => `<span class="roster-chip ${p.name === room.hostName ? 'host' : ''} ${p.pageAway && !p.isAI ? 'away' : ''}">${escapeHtml(compactName(p))}${p.isAI ? ' · AI' : ''}${p.name === room.hostName ? ' · 桌長' : ''}${p.pageAway && !p.isAI ? ' · 離開畫面' : ''}</span>`).join('')}</div>` : '<p class="live-empty">等待同學加入</p>'}${scorePlayers.length ? `<div class="live-head"><strong>${scoreLabel}</strong></div>${list}` : ''}</div>`;
}

function makeQrs() {
  gameBase = getBasePathUrl();
  const urls = [1, 2, 3, 4].map(n => `${gameBase}/play.html?room=${n}`);
  grid.innerHTML = urls.map((url, i) => `
    <article class="qr-card" data-room="${i + 1}" data-url="${escapeHtml(url)}">
      <div>
        <p class="eyebrow">掃描加入第 ${i + 1} 桌</p>
        <h2>第 ${i + 1} 桌</h2>
        <p>點選 QR 放大後投影，方便整桌同學掃描。</p>
        <p class="url">${escapeHtml(url)}</p>
      </div>
      <button class="qr-open" type="button" data-room="${i + 1}" aria-label="放大第 ${i + 1} 桌 QR 碼">
        <img src="https://quickchart.io/qr?size=500&margin=2&text=${encodeURIComponent(url)}" alt="第 ${i + 1} 桌 QR 碼">
      </button>
      <div data-live-room="${i + 1}" class="room-live"><p class="live-empty">等待同步賽況…</p></div>
    </article>`).join('');

  hint.textContent = `遊戲網址：${gameBase}。賽況即時同步；點選各桌 QR 可放大。`;
  grid.querySelectorAll('.qr-open').forEach(button => {
    button.addEventListener('click', () => {
      const room = button.dataset.room;
      const url = `${gameBase}/play.html?room=${room}`;
      $('#modalTitle').textContent = `第 ${room} 桌`;
      $('#modalUrl').textContent = url;
      $('#modalQr').src = `https://quickchart.io/qr?size=900&margin=3&text=${encodeURIComponent(url)}`;
      $('#qrModal').hidden = false;
    });
  });
}

function updateRefereeBannerUI(user) {
  const bar = $('#refereeBar');
  const badge = $('#refereeStatusBadge');
  const text = $('#refereeStatusText');
  const loginForm = $('#teacherQuickLoginForm');
  const logoutBtn = $('#teacherLogoutBtn');
  const toggleLoginBtn = $('#toggleTeacherLoginBtn');

  if (!firebaseReady) {
    bar.dataset.state = 'warn';
    badge.textContent = '尚未設定';
    text.textContent = '請先打開 firebase-config.js 填入你的 Firebase 專案設定與教師信箱。';
    loginForm.hidden = true;
    logoutBtn.hidden = true;
    toggleLoginBtn.hidden = true;
    return;
  }

  const anotherRefereeAlive = Boolean(lastActiveVal && (Date.now() - Number(lastActiveVal.heartbeatAt || 0)) < 16000);

  if (isTeacherUser(user)) {
    loginForm.hidden = true;
    toggleLoginBtn.hidden = true;
    logoutBtn.hidden = false;
    return;
  }

  logoutBtn.hidden = true;
  if (anotherRefereeAlive) {
    bar.dataset.state = 'ok';
    badge.textContent = '其他視窗裁判中';
    text.textContent = '已有其他教師視窗擔任主機裁判，本頁目前為純投影賽況模式。';
    toggleLoginBtn.hidden = false;
  } else {
    bar.dataset.state = 'warn';
    badge.textContent = '主機尚未啟動';
    text.textContent = '請先登入教師帳號以啟動【模式 B 教師頁裁判】，學生平板才能加入並開局（上課期間請保持此頁開啟）。';
    loginForm.hidden = false;
    toggleLoginBtn.hidden = true;
  }
}

$('#refreshButton').addEventListener('click', makeQrs);
$('#closeModal').addEventListener('click', () => { $('#qrModal').hidden = true; });
$('#qrModal').addEventListener('click', e => { if (e.target.id === 'qrModal') e.currentTarget.hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#qrModal').hidden = true; });
$('#fullscreenButton').addEventListener('click', () => {
  const modal = $('#qrModal');
  if (!document.fullscreenElement) modal.requestFullscreen?.();
  else document.exitFullscreen?.();
});

$('#toggleTeacherLoginBtn')?.addEventListener('click', () => {
  const form = $('#teacherQuickLoginForm');
  form.hidden = !form.hidden;
});

$('#teacherQuickLoginForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  $('#teacherAuthError').textContent = '';
  const email = $('#teacherEmailInput').value.trim();
  const password = $('#teacherPasswordInput').value;
  try {
    await signInWithEmailAndPassword(auth, email, password);
    $('#teacherPasswordInput').value = '';
  } catch (err) {
    $('#teacherAuthError').textContent = `登入失敗：${err.message}`;
  }
});

$('#teacherLogoutBtn')?.addEventListener('click', async () => {
  if (refereeHandle) {
    await refereeHandle.stop();
    refereeHandle = null;
  }
  await signOut(auth);
});

makeQrs();

if (!firebaseReady) {
  updateRefereeBannerUI(null);
} else {
  // Real-time scoreboard subscription
  onValue(ref(db, 'public/scoreboard'), snap => {
    const data = snap.val();
    if (!data || data.apiVersion !== API_VERSION) {
      for (const slot of grid.querySelectorAll('[data-live-room]')) {
        slot.innerHTML = '<p class="live-empty">請先由教師登入啟動遊戲主機，四桌賽況將立即同步。</p>';
      }
      return;
    }
    for (const room of asArray(data.rooms)) {
      const slot = grid.querySelector(`[data-live-room="${room.id}"]`);
      if (slot) slot.innerHTML = liveCard(room);
    }
  }, err => {
    hint.textContent = `無法讀取賽況：${err.message}`;
  });

  // Track active referee status
  onValue(ref(db, 'referee/active'), snap => {
    lastActiveVal = snap.val();
    if (!isTeacherUser(auth.currentUser)) updateRefereeBannerUI(auth.currentUser);
  });

  // Teacher Auth -> Auto-start Mode B Referee
  onAuthStateChanged(auth, async user => {
    if (isTeacherUser(user)) {
      updateRefereeBannerUI(user);
      if (!refereeHandle) {
        refereeHandle = startTeacherReferee(status => {
          const bar = $('#refereeBar');
          const badge = $('#refereeStatusBadge');
          const text = $('#refereeStatusText');
          if (status.mode === 'leader') {
            bar.dataset.state = 'ok';
            badge.textContent = '主機裁判運作中';
            text.textContent = `已登入（${user.email}）· 本頁正負責四桌發牌、計分、AI 與倒數運算，上課期間請保持開啟。`;
          } else if (status.mode === 'standby') {
            bar.dataset.state = 'standby';
            badge.textContent = '備援待命中';
            text.textContent = `已登入（${user.email}）· 另一個教師分頁正在擔任裁判；若該頁關閉，本頁會自動接手。`;
          } else {
            bar.dataset.state = 'warn';
            badge.textContent = '權限錯誤';
            text.textContent = status.detail || '請確認 database.rules.json 裡的教師信箱是否與登入信箱完全一致。';
          }
        });
      }
    } else {
      if (refereeHandle) {
        await refereeHandle.stop();
        refereeHandle = null;
      }
      updateRefereeBannerUI(user);
    }
  });
}

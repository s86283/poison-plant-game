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
import { API_VERSION, asArray, escapeHtml as esc } from './game-data.js';
import { startTeacherReferee } from './firebase-engine.js';

const $ = s => document.querySelector(s);
let currentData = null;
let unsubSnapshot = null;
let refereeHandle = null;

function fmtDate(ms) {
  return new Date(ms).toLocaleString('zh-TW', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function table(rows, headers) {
  if (!rows.length) return '<p class="empty">目前沒有已完成的遊戲紀錄。</p>';
  return `<div class="table-wrap"><table><thead><tr>${headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function render(data) {
  if (!data || data.apiVersion !== API_VERSION) {
    currentData = null;
    $('#serverVersionWarning').hidden = false;
    $('#aiFillToggle').disabled = true;
    return;
  }
  $('#serverVersionWarning').hidden = true;
  $('#aiFillToggle').disabled = false;

  const openSections = new Map(
    [...$('#rooms').querySelectorAll('.room')].map(card => [
      card.dataset.room,
      Object.fromEntries([...card.querySelectorAll('details[data-section]')].map(section => [section.dataset.section, section.open]))
    ])
  );

  const normalizedRooms = asArray(data.rooms).map(r => ({
    ...r,
    players: asArray(r.players),
    history: asArray(r.history).map(g => ({ ...g, events: asArray(g.events), players: asArray(g.players) })),
    totals: asArray(r.totals),
    teamTotals: asArray(r.teamTotals)
  }));
  const normalizedData = {
    ...data,
    rooms: normalizedRooms,
    totals: asArray(data.totals),
    teamTotals: asArray(data.teamTotals)
  };
  currentData = normalizedData;

  const allGames = normalizedRooms.reduce((n, r) => n + (Number(r.gamesStarted) || 0), 0);
  const completed = normalizedRooms.reduce((n, r) => n + r.history.length, 0);

  $('#aiFillState').textContent = normalizedData.aiFillEnabled ? '已開啟' : '已關閉';
  $('#aiFillToggle').textContent = normalizedData.aiFillEnabled ? '關閉桌長 AI 補位' : '開啟桌長 AI 補位';
  $('#aiFillToggle').classList.toggle('danger', normalizedData.aiFillEnabled);
  $('#aiFillToggle').classList.toggle('secondary', !normalizedData.aiFillEnabled);
  $('#aiFillToggle').setAttribute('aria-pressed', String(normalizedData.aiFillEnabled));

  $('#metrics').innerHTML = [
    ['本期累計開局次數', allGames],
    ['本期完成結算局數', completed]
  ].map(([label, value]) => `<div class="metric"><span>${label}</span><b>${value}</b></div>`).join('');

  const studentRows = rows => rows.map(p => [p.classCode ?? '—', p.seatNo ?? '—', p.teamNo ?? '—', esc(p.name), p.games, `${p.total} 分`]);
  $('#totals').innerHTML = table(studentRows(normalizedData.totals), ['班級代碼', '座號', '小隊', '玩家', '已結算局數', '累計分數']);
  $('#teamTotals').innerHTML = table(normalizedData.teamTotals.map(p => [p.classCode, p.teamNo, p.games, `${p.total} 分`]), ['班級代碼', '小隊', '成員參賽人次', '小隊累計分數']);

  $('#rooms').innerHTML = normalizedRooms.map(room => {
    const roomTotals = table(studentRows(room.totals), ['班級代碼', '座號', '小隊', '玩家', '局數', '累計分數']);
    const roomTeamTotals = table(room.teamTotals.map(p => [p.classCode, p.teamNo, p.games, `${p.total} 分`]), ['班級代碼', '小隊', '成員參賽人次', '小隊累計分數']);
    const awayPlayers = room.players.filter(p => p.pageAway && !p.isAI);
    const awayNotice = awayPlayers.length
      ? `<div class="away-alert" role="status"><strong>⚠ ${awayPlayers.length} 位學生離開遊戲畫面</strong><ul>${awayPlayers.map(p => `<li>${esc(p.name)}${p.classCode != null && p.seatNo != null ? `（${p.classCode}班 ${p.seatNo}號）` : ''} · ${p.pageAwaySince ? `自 ${fmtDate(p.pageAwaySince)}` : '剛剛'}</li>`).join('')}</ul></div>`
      : '';
    const games = room.history.slice().reverse().map(g => [
      g.gameNo,
      g.mode === 'challenge' ? '辨識挑戰' : '經典模式',
      fmtDate(g.endedAt),
      g.events.length ? g.events.map(e => `${fmtDate(e.at)} ${esc(e.message)}`).join('<br>') : '（此局沒有補牌、棄牌或湊牌事件）',
      g.players.map(p => `${esc(p.name)}${p.isAI ? ' (AI)' : ''}：${p.score} 分`).join('；')
    ]);
    const history = table(games, ['局次', '模式', '結束時間', '補牌／棄牌／湊牌摘要', '各玩家結算分數']);
    return `<article class="room" data-room="${room.id}"><div class="room-head"><div><p class="eyebrow">TABLE ${room.id} · ${room.gamesStarted} 局</p><h3>第 ${room.id} 桌</h3></div><span class="badge">${room.history.length} 局已結算</span></div>${awayNotice}<details data-section="totals"><summary>本桌學生累計分數</summary>${roomTotals}</details><details data-section="teamTotals"><summary>本桌小隊累計分數</summary>${roomTeamTotals}</details><details data-section="history"><summary>每局結算紀錄（${room.history.length} 局）</summary>${history}</details></article>`;
  }).join('');

  for (const card of $('#rooms').querySelectorAll('.room')) {
    for (const section of card.querySelectorAll('details[data-section]')) {
      section.open = Boolean(openSections.get(card.dataset.room)?.[section.dataset.section]);
    }
  }
  $('#updated').textContent = `更新 ${new Date(normalizedData.updatedAt || Date.now()).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}

function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileDate() {
  return new Date().toISOString().slice(0, 10);
}

$('#downloadJson').addEventListener('click', () => {
  if (!currentData) return;
  downloadFile(`這草有毒_成績備份_${fileDate()}.json`, JSON.stringify(currentData, null, 2), 'application/json;charset=utf-8');
});

$('#downloadCsv').addEventListener('click', () => {
  if (!currentData) return;
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [['班級代碼', '座號', '小隊', '桌次', '局次', '遊戲模式', '結束時間', '關鍵事件', '玩家顯示名稱', '是否AI', '分數', '完成植物數']];
  for (const room of currentData.rooms) {
    for (const game of room.history) {
      const events = (game.events || []).map(e => `${new Date(e.at).toLocaleString('zh-TW')} ${e.message}`).join('；');
      for (const player of game.players) {
        rows.push([
          player.classCode ?? '',
          player.seatNo ?? '',
          player.teamNo ?? '',
          room.id,
          game.gameNo,
          game.mode === 'challenge' ? '辨識挑戰' : '經典模式',
          new Date(game.endedAt).toLocaleString('zh-TW'),
          events,
          player.name,
          player.isAI ? '是' : '否',
          player.score,
          player.completed
        ]);
      }
    }
  }
  const csv = '\ufeff' + rows.map(row => row.map(quote).join(',')).join('\r\n');
  downloadFile(`這草有毒_每局成績_${fileDate()}.csv`, csv, 'text/csv;charset=utf-8');
});

$('#downloadTeamCsv').addEventListener('click', () => {
  if (!currentData) return;
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [['班級代碼', '小隊', '成員參賽人次', '小隊累計分數']];
  for (const team of currentData.teamTotals) {
    rows.push([team.classCode, team.teamNo, team.games, team.total]);
  }
  const csv = '\ufeff' + rows.map(row => row.map(quote).join(',')).join('\r\n');
  downloadFile(`這草有毒_小隊累計_${fileDate()}.csv`, csv, 'text/csv;charset=utf-8');
});

$('#aiFillToggle').addEventListener('click', async () => {
  if (!currentData || !refereeHandle) return;
  const enabled = !currentData.aiFillEnabled;
  try {
    await refereeHandle.sendTeacherCommand('ai-fill', { enabled });
  } catch (e) {
    alert(e.message);
  }
});

$('#clearRecords').addEventListener('click', async () => {
  if (!refereeHandle) return;
  if (!confirm('清除本期所有已結算紀錄並重置四桌？這會將開局與結算計數歸零、清空入口排名，並移除四桌目前等待中的所有玩家。進行中或倒數中的桌次不能清除。建議先下載備份。')) return;
  if (prompt('請輸入 0000 確認清除：') !== '0000') return;
  try {
    await refereeHandle.sendTeacherCommand('clear-records', {});
    alert('本期已清除；四桌已重置為空桌，入口排名與計數已歸零。');
  } catch (e) {
    alert(e.message);
  }
});

function closeDashboard() {
  if (unsubSnapshot) { unsubSnapshot(); unsubSnapshot = null; }
  if (refereeHandle) { refereeHandle.stop(); refereeHandle = null; }
  currentData = null;
  $('#dashboard').hidden = true;
  $('#teacherLogin').hidden = false;
  $('#teacherLogout').hidden = true;
}

function openDashboard(user) {
  $('#teacherLogin').hidden = true;
  $('#dashboard').hidden = false;
  $('#teacherLogout').hidden = false;

  if (!refereeHandle) {
    refereeHandle = startTeacherReferee(status => {
      const pill = $('#refereeStatusPill');
      if (!pill) return;
      if (status.mode === 'leader') {
        pill.textContent = '🟢 本頁擔任裁判主機';
        pill.className = 'badge playing';
      } else if (status.mode === 'standby') {
        pill.textContent = '🟡 備援待命（入口頁裁判中）';
        pill.className = 'badge';
      } else {
        pill.textContent = '🔴 權限錯誤';
        pill.className = 'badge';
      }
    });
  }

  if (unsubSnapshot) unsubSnapshot();
  unsubSnapshot = onValue(ref(db, 'teacher/snapshot'), snap => {
    const data = snap.val();
    if (data) render(data);
    else $('#updated').textContent = '初始化成績資料中…';
  }, err => {
    $('#updated').textContent = `讀取失敗（請確認教師帳號權限）：${err.message}`;
  });
}

$('#teacherLoginForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('#loginError').textContent = '';
  const email = $('#teacherEmail').value.trim();
  const password = $('#teacherPassword').value;
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    if (!isTeacherUser(cred.user)) {
      await signOut(auth);
      $('#loginError').textContent = '此帳號不是 firebase-config.js 中指定的教師信箱。';
      return;
    }
    $('#teacherPassword').value = '';
  } catch (error) {
    $('#loginError').textContent = `登入失敗：${error.message}`;
  }
});

$('#teacherLogout').addEventListener('click', async () => {
  closeDashboard();
  await signOut(auth);
});

if (!firebaseReady) {
  $('#teacherLogin').hidden = false;
  $('#loginError').textContent = '尚未設定 firebase-config.js，請先填入 Firebase 設定後再重新整理。';
} else {
  onAuthStateChanged(auth, user => {
    if (isTeacherUser(user)) {
      openDashboard(user);
    } else {
      closeDashboard();
    }
  });
}

import {
  firebaseReady,
  db,
  ref,
  get,
  set,
  update,
  remove,
  push,
  onValue,
  onDisconnect,
  ensureAnonymousAuth
} from './firebase-client.js';
import {
  API_VERSION,
  PLANT_BY_ID,
  ALL_ACTION_CARDS,
  asArray,
  sanitizeForRtdb,
  escapeHtml,
  makeUuid,
  safeKey
} from './game-data.js';

const $ = selector => document.querySelector(selector);
const actionCards = new Set(ALL_ACTION_CARDS);

const state = {
  uid: null,
  room: null,
  player: null,
  selectedElement: null,
  selectedMove: null,
  lastStatus: null,
  lastPublicRoom: null,
  lastPrivateData: null,
  unsubRoom: null,
  unsubPrivate: null,
  unsubConnected: null,
  unsubSummary: null,
  unsubReferee: null,
  presenceRef: null,
  tickTimer: null,
  toastTimer: null,
  dismissedQuiz: null,
  aiAdjusting: false,
  pageWasHidden: false,
  refereeOnline: false
};

const sessionKey = room => `poison-plant-player-${room}`;
const nameKey = room => `poison-plant-name-${room}`;
const identityKey = room => `poison-plant-identity-${room}`;
const clientKey = 'poison-plant-client-id';

function clientId() {
  let id = localStorage.getItem(clientKey);
  if (!id) {
    id = makeUuid();
    localStorage.setItem(clientKey, id);
  }
  return id;
}

function savedIdentity(room) {
  try { return JSON.parse(localStorage.getItem(identityKey(room)) || 'null'); }
  catch { return null; }
}

function displayIdentity(identity) {
  return `${identity.classCode}班 ${identity.teamNo ? `${identity.teamNo}小隊 ` : ''}${identity.seatNo}號`;
}

function rememberedJoin(room) {
  const identity = savedIdentity(room);
  return identity
    ? { room, ...identity, name: displayIdentity(identity), clientId: clientId() }
    : { room, name: localStorage.getItem(nameKey(room)) || '', clientId: clientId() };
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function isToxicPart(element) {
  return Object.values(PLANT_BY_ID).some(def => def.parts?.includes(element));
}

function handArt(element, action, isPart) {
  if (action) {
    if (element.includes('向左')) return '↶';
    if (element.includes('向右')) return '↷';
    if (element.includes('抽2張')) return '＋2';
    return '⇄';
  }
  if (isPart) {
    if (/種子|果實/.test(element)) return '◉';
    if (/花/.test(element)) return '✿';
    if (/汁液|乳汁/.test(element)) return '💧';
    if (/葉/.test(element)) return '❧';
    return '🌱';
  }
  if (/心跳|脈搏|血壓/.test(element)) return '♥';
  if (/呼吸|吞嚥/.test(element)) return '〰';
  if (/皮膚|紅腫|過敏|刺鼻/.test(element)) return '✳';
  if (/暈|麻痺|瞳孔|燥熱/.test(element)) return '✺';
  if (/嘔吐|腹|腸|噁心/.test(element)) return '◉';
  return '✦';
}

function capturePlayedCard(element, move) {
  const node = move
    ? [...document.querySelectorAll('.element-slot.filled')].find(x => x.dataset.plant === move.plant && x.dataset.element === element)
    : [...document.querySelectorAll('.hand-card[data-hand]')].find(x => x.dataset.hand === element);
  if (!node) return null;
  return { clone: node.cloneNode(true), rect: node.getBoundingClientRect() };
}

function animatePlayedCard(flight, plant, element) {
  if (!flight || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const target = [...document.querySelectorAll('.element-slot')].find(x => x.dataset.plant === String(plant) && x.dataset.element === element);
  if (!target) return;
  const to = target.getBoundingClientRect();
  const from = flight.rect;
  const ghost = flight.clone;
  ghost.classList.add('card-flight');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.disabled = true;
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: '0',
    zIndex: '1000',
    pointerEvents: 'none',
    transition: 'transform 620ms cubic-bezier(.2,.8,.2,1), opacity 620ms ease',
    transformOrigin: 'top left'
  });
  document.body.append(ghost);
  requestAnimationFrame(() => {
    ghost.style.transform = `translate(${to.left - from.left}px,${to.top - from.top}px) scale(${to.width / from.width},${to.height / from.height})`;
    ghost.style.opacity = '.12';
  });
  setTimeout(() => {
    ghost.remove();
    target.classList.add('arrival-glow');
    setTimeout(() => target.classList.remove('arrival-glow'), 750);
  }, 650);
}

function seatGridPosition(index, count) {
  const layouts = {
    4: [[2,4],[1,2],[2,1],[3,2]],
    5: [[2,4],[1,3],[1,1],[3,1],[3,3]],
    6: [[2,4],[1,3],[1,1],[2,1],[3,1],[3,3]],
    7: [[2,4],[1,3],[1,2],[1,1],[3,1],[3,2],[3,3]],
    8: [[2,4],[1,3],[1,2],[1,1],[2,1],[3,1],[3,2],[3,3]]
  };
  return (layouts[count] || layouts[8])[index] || [2,4];
}

function updateRefereeNotice(online) {
  state.refereeOnline = online;
  const notice = $('#refereeOfflineNotice');
  if (notice) notice.hidden = online;
  if (!online && state.room) {
    $('#connectionLabel').textContent = '等待教師主機連線';
  } else if (online && state.room) {
    $('#connectionLabel').textContent = '即時同步';
  }
}

function watchRefereeHeartbeat() {
  if (state.unsubReferee) state.unsubReferee();
  const check = val => {
    const online = Boolean(val && (Date.now() - Number(val.heartbeatAt || 0)) < 16000);
    updateRefereeNotice(online);
  };
  let lastVal = null;
  state.unsubReferee = onValue(ref(db, 'referee/active'), snap => {
    lastVal = snap.val();
    check(lastVal);
  });
  setInterval(() => check(lastVal), 5000);
}

async function sendCommand(type, room, payload = {}) {
  if (!state.uid) throw new Error('尚未完成連線驗證，請稍候再試');
  const cmdRef = push(ref(db, `commands/${state.uid}`));
  const cmdId = cmdRef.key;
  const respRef = ref(db, `responses/${state.uid}/${cmdId}`);

  await set(cmdRef, sanitizeForRtdb({
    type,
    room: String(room),
    payload,
    createdAt: Date.now()
  }));

  return new Promise((resolve, reject) => {
    let unsub = null;
    const timer = setTimeout(() => {
      if (unsub) unsub();
      remove(cmdRef).catch(() => {});
      reject(new Error('教師主機暫無回應，請確認老師電腦已開啟「遊戲入口」或「教師端」並登入。'));
    }, 10000);

    unsub = onValue(respRef, snap => {
      const val = snap.val();
      if (!val) return;
      clearTimeout(timer);
      if (unsub) unsub();
      remove(respRef).catch(() => {});
      if (val.ok) resolve(val.data || { ok: true });
      else reject(new Error(val.error || '操作失敗'));
    }, err => {
      clearTimeout(timer);
      if (unsub) unsub();
      reject(err);
    });
  });
}

function composeViewerState() {
  const pub = state.lastPublicRoom;
  if (!pub) return null;
  const priv = state.lastPrivateData;
  const viewerId = state.player;
  const players = asArray(pub.players).map(p => ({
    ...p,
    isYou: p.id === viewerId
  }));
  const plants = asArray(pub.plants).map(card => ({
    ...card,
    elements: card.elements ? asArray(card.elements) : undefined,
    parts: card.parts ? asArray(card.parts) : undefined,
    placed: asArray(card.placed)
  }));
  const rawQuiz = pub.quiz || null;
  const quiz = rawQuiz ? {
    ...rawQuiz,
    options: asArray(rawQuiz.options),
    clues: {
      parts: asArray(rawQuiz.clues?.parts),
      symptoms: asArray(rawQuiz.clues?.symptoms)
    },
    secondsLeft: rawQuiz.status === 'open' && rawQuiz.endsAt
      ? Math.max(0, Math.ceil((Number(rawQuiz.endsAt) - Date.now()) / 1000))
      : 0,
    yourAnswer: rawQuiz.status === 'open' ? (priv?.yourQuizAnswer || null) : null,
    result: rawQuiz.status === 'resolved' && rawQuiz.result ? {
      ...rawQuiz.result,
      rows: asArray(rawQuiz.result.rows).map(r => ({ ...r, isYou: r.id === viewerId }))
    } : null
  } : null;

  return {
    apiVersion: pub.apiVersion || API_VERSION,
    id: pub.id,
    status: pub.status || 'waiting',
    phase: pub.phase || 'draw',
    mode: pub.mode || 'classic',
    sessionGameNo: Number(pub.sessionGameNo) || 0,
    aiFillEnabled: Boolean(pub.aiFillEnabled),
    countdownSeconds: pub.status === 'countdown' && pub.countdownEndsAt
      ? Math.max(0, Math.ceil((Number(pub.countdownEndsAt) - Date.now()) / 1000))
      : 0,
    players,
    hostId: pub.hostId || null,
    expectedCount: players.length,
    turnNo: Number(pub.turnNo) || 0,
    turnPlayerId: pub.turnPlayerId || null,
    plantDeckCount: Number(pub.plantDeckCount) || 0,
    elementDeckCount: Number(pub.elementDeckCount) || 0,
    discardCount: Number(pub.discardCount) || 0,
    plants,
    quiz,
    hand: priv && priv.playerId === viewerId ? asArray(priv.hand) : [],
    log: asArray(pub.log),
    isYourTurn: pub.turnPlayerId === viewerId
  };
}

function renderCurrent() {
  const data = composeViewerState();
  if (!data) return;
  if (!data.players.some(p => p.id === state.player)) {
    handleSeatCleared();
    return;
  }
  render(data);
}

function handleSeatCleared() {
  const room = state.room;
  cleanupRoomSubscriptions();
  if (room) {
    localStorage.removeItem(sessionKey(room));
    if (localStorage.getItem('poison-plant-last-room') === room) {
      localStorage.removeItem('poison-plant-last-room');
    }
  }
  state.room = null;
  state.player = null;
  state.lastPublicRoom = null;
  state.lastPrivateData = null;
  state.selectedElement = null;
  state.selectedMove = null;
  document.body.classList.remove('game-active', 'game-finished', 'quiz-open');
  $('#gameView').hidden = true;
  $('#joinView').hidden = false;
  $('#connectionLabel').textContent = '桌次已重置';
  subscribeRoomsSummary();
  toast('原桌次已重置；如要繼續，請重新選桌加入。');
}

function cleanupRoomSubscriptions() {
  if (state.unsubRoom) { state.unsubRoom(); state.unsubRoom = null; }
  if (state.unsubPrivate) { state.unsubPrivate(); state.unsubPrivate = null; }
  if (state.unsubConnected) { state.unsubConnected(); state.unsubConnected = null; }
  if (state.tickTimer) { clearInterval(state.tickTimer); state.tickTimer = null; }
  if (state.presenceRef) {
    update(state.presenceRef, { online: false, lastSeenAt: Date.now() }).catch(() => {});
    state.presenceRef = null;
  }
}

function updatePresence(away) {
  if (!state.presenceRef || !state.room || !state.player) return;
  update(state.presenceRef, {
    playerId: state.player,
    room: state.room,
    online: true,
    pageAway: Boolean(away),
    pageAwaySince: away ? Date.now() : null,
    lastSeenAt: Date.now()
  }).catch(() => {});
}

function setRoom(room, player, name) {
  if (state.unsubSummary) { state.unsubSummary(); state.unsubSummary = null; }
  cleanupRoomSubscriptions();

  state.room = String(room);
  state.player = player;
  state.selectedElement = null;
  state.selectedMove = null;
  state.lastStatus = null;
  state.lastPublicRoom = null;
  state.lastPrivateData = null;

  document.body.classList.add('game-active');
  document.body.classList.remove('game-finished');
  localStorage.setItem(sessionKey(room), player);
  localStorage.setItem('poison-plant-last-room', String(room));
  if (name) localStorage.setItem(nameKey(room), name);

  $('#joinView').hidden = true;
  $('#gameView').hidden = false;
  $('#roomNumber').textContent = room;
  $('#tableTitle').textContent = `第 ${room} 桌`;
  $('[aria-label$="遊戲桌面"]')?.setAttribute('aria-label', `第 ${room} 桌遊戲桌面`);
  $('#connectionLabel').textContent = state.refereeOnline ? '即時同步' : '等待教師主機連線';

  // Presence & disconnect tracking
  state.presenceRef = ref(db, `private/presence/${state.room}/${state.uid}`);
  state.unsubConnected = onValue(ref(db, '.info/connected'), snap => {
    if (!snap.val() || !state.presenceRef) return;
    onDisconnect(state.presenceRef).update({ online: false, lastSeenAt: Date.now() }).catch(() => {});
    set(state.presenceRef, {
      playerId: state.player,
      room: state.room,
      online: true,
      pageAway: Boolean(document.hidden),
      pageAwaySince: document.hidden ? Date.now() : null,
      lastSeenAt: Date.now()
    }).catch(() => {});
  });

  state.unsubRoom = onValue(ref(db, `public/rooms/${state.room}`), snap => {
    state.lastPublicRoom = snap.val();
    renderCurrent();
  });

  state.unsubPrivate = onValue(ref(db, `private/players/${state.uid}`), snap => {
    state.lastPrivateData = snap.val();
    renderCurrent();
  });

  // Local 1-second timer for smooth countdown & quiz seconds display
  state.tickTimer = setInterval(() => {
    const pub = state.lastPublicRoom;
    if (!pub) return;
    if (pub.status === 'countdown' || pub.quiz?.status === 'open') {
      renderCurrent();
    }
  }, 1000);
}

function renderRoomButtons(summaryMap) {
  const myKey = safeKey(clientId());
  const rooms = ['1', '2', '3', '4'].map(id => {
    const r = summaryMap?.[id] || { id, status: 'waiting', players: 0, clientIds: null };
    return {
      id,
      status: r.status || 'waiting',
      players: Number(r.players) || 0,
      canResume: Boolean(r.clientIds && r.clientIds[myKey])
    };
  });

  const params = new URLSearchParams(location.search);
  const deepRoom = params.get('room');
  if (deepRoom && rooms.some(r => r.id === deepRoom)) {
    const room = rooms.find(r => r.id === deepRoom);
    const canJoin = ['waiting', 'countdown'].includes(room.status) || room.canResume;
    const status = room.canResume
      ? '你原本的座位仍在本桌，可返回遊戲'
      : room.status === 'countdown'
        ? `${room.players} 人已加入 · 倒數中仍可加入`
        : room.status === 'waiting'
          ? `${room.players} 人已加入 · 等候開局`
          : '遊戲進行中，請等下一局';
    $('#roomGrid').innerHTML = `<button class="room-button qr-join" data-room="${room.id}" ${!canJoin ? 'disabled' : ''}><strong>${room.canResume ? `返回第 ${room.id} 桌` : `加入第 ${room.id} 桌`}</strong><span>${status}</span></button>`;
    $('#joinHint').textContent = room.canResume
      ? '這台裝置原本已加入此桌，點選即可回到原座位。'
      : `掃描的是第 ${room.id} 桌 QR 碼；填好班級與座號，小隊可留白，再點選加入。`;
  } else {
    $('#roomGrid').innerHTML = rooms.map(r => `<button class="room-button ${r.canResume ? 'qr-join' : ''}" data-room="${r.id}" ${!['waiting', 'countdown'].includes(r.status) && !r.canResume ? 'disabled' : ''}><strong>${r.canResume ? `返回第 ${r.id} 桌` : `第 ${r.id} 桌`}</strong><span>${r.canResume ? '你已在本桌有座位，可返回遊戲' : r.status === 'countdown' ? `${r.players} 人已加入 · 倒數中可加入` : r.status === 'waiting' ? `${r.players} 人已加入 · 等候開局` : '遊戲進行中'}</span></button>`).join('');
    $('#joinHint').textContent = '填寫班級與座號；小隊可留白，再選擇桌次加入。';
  }
  $('#roomGrid').querySelectorAll('[data-room]').forEach(btn =>
    btn.addEventListener('click', () => joinRoom(btn.dataset.room))
  );
}

function subscribeRoomsSummary() {
  if (state.unsubSummary) state.unsubSummary();
  state.unsubSummary = onValue(ref(db, 'public/roomsSummary'), snap => {
    renderRoomButtons(snap.val());
  }, () => {
    $('#joinHint').textContent = '無法連線至 Firebase，請確認網路與設定。';
  });
}

async function joinRoom(room) {
  const saved = savedIdentity(room);
  let classCode = $('#classCode').value.trim();
  let seatNo = $('#seatNo').value.trim();
  let teamNo = $('#teamNo').value.trim();
  if (!classCode && !seatNo && !teamNo && saved) {
    classCode = String(saved.classCode);
    seatNo = String(saved.seatNo);
    teamNo = saved.teamNo == null ? '' : String(saved.teamNo);
  }
  if (!/^\d{3}$/.test(classCode)) {
    $('#joinHint').textContent = '班級代碼請填 3 位數，例如 720。';
    $('#classCode').focus();
    return;
  }
  if (!/^\d{1,2}$/.test(seatNo) || Number(seatNo) < 1) {
    $('#joinHint').textContent = '座號請填 1–99 的數字。';
    $('#seatNo').focus();
    return;
  }
  if (teamNo && (!/^\d{1,2}$/.test(teamNo) || Number(teamNo) < 1)) {
    $('#joinHint').textContent = '小隊若要填寫，請輸入 1–99 的數字。';
    $('#teamNo').focus();
    return;
  }
  const identity = {
    classCode: Number(classCode),
    seatNo: Number(seatNo),
    teamNo: teamNo ? Number(teamNo) : null
  };
  const name = displayIdentity(identity);
  $('#classCode').value = String(identity.classCode);
  $('#seatNo').value = String(identity.seatNo);
  $('#teamNo').value = identity.teamNo == null ? '' : String(identity.teamNo);
  $('#roomGrid').querySelectorAll('button').forEach(b => { b.disabled = true; });
  $('#joinHint').textContent = '正在加入桌次…';

  try {
    const result = await sendCommand('join', room, { room, name, ...identity, clientId: clientId() });
    localStorage.setItem(identityKey(room), JSON.stringify(identity));
    setRoom(room, result.playerId, name);
    toast(result.resumed ? `已回到第 ${room} 桌原座位` : `已加入第 ${room} 桌`);
  } catch (e) {
    $('#joinHint').textContent = e.message;
    $('#roomGrid').querySelectorAll('button').forEach(b => { b.disabled = false; });
  }
}

function render(data) {
  if (data.apiVersion !== API_VERSION) {
    $('#connectionLabel').textContent = '遊戲版本不一致，請重新整理';
    return;
  }
  document.body.classList.toggle('game-finished', data.status === 'finished');
  const finishedNow = data.status === 'finished' && state.lastStatus !== 'finished';
  const endBanner = $('#gameEndBanner');
  const me = data.players.find(p => p.isYou);
  const host = data.hostId === state.player;

  if (data.status === 'finished') {
    const ranking = [...data.players].sort((a, b) => b.score - a.score);
    let place = 0, lastScore = null;
    const rows = ranking.map((p, i) => {
      if (i === 0 || p.score !== lastScore) place = i + 1;
      lastScore = p.score;
      return `<li><span class="rank-number">${place}</span><strong>${escapeHtml(p.name)}${p.isAI ? ' · AI' : ''}</strong><b>${p.score} 分</b></li>`;
    }).join('');
    endBanner.innerHTML = `<div><p class="eyebrow">GAME OVER · FINAL SCORE</p><h2>本局結束！</h2><p>植物牌補牌堆已空，無法補上新的植物牌。以下是本桌最終分數：</p><ol class="final-ranking">${rows}</ol>${host ? `<button class="button button-primary" id="nextGameButton">開啟第 ${data.sessionGameNo + 1} 局</button><p class="lobby-message">第二局起使用辨識挑戰模式；玩家名單會留在本桌。</p>` : ''}</div>`;
    endBanner.hidden = false;
    $('#nextGameButton')?.addEventListener('click', () => post('next-game', {}));
    if (finishedNow) {
      toast('本局結束，請查看最終排名與分數。');
      endBanner.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } else {
    endBanner.hidden = true;
  }

  state.lastStatus = data.status;
  $('#playerCount').textContent = `${data.players.length} / 8 人 · 4 人即可開桌`;

  const orderedPlayers = [...data.players];
  const selfIndex = orderedPlayers.findIndex(p => p.isYou);
  if (selfIndex > 0) orderedPlayers.push(...orderedPlayers.splice(0, selfIndex));

  $('#playersList').innerHTML = orderedPlayers.map((p, i) => {
    const [col, row] = seatGridPosition(i, orderedPlayers.length);
    const neighbor = i === 1 ? '↻ 左手' : (i === orderedPlayers.length - 1 && i > 0 ? '↺ 右手' : '');
    return `<div class="seat-chip ${p.active ? 'active' : ''} ${p.isYou ? 'you' : ''} ${p.pageAway ? 'page-away' : ''} ${!p.isAI && !p.online ? 'offline' : ''}" style="--seat-col:${col};--seat-row:${row}" aria-label="座位 ${i + 1}，${escapeHtml(p.name)}${neighbor ? `，${neighbor}` : ''}${p.pageAway ? '，已離開遊戲畫面' : ''}"><span class="seat-number">${i + 1}</span><strong>${escapeHtml(p.name)}${p.isAI ? ' · AI' : data.hostId === p.id ? ' · 桌長' : ''}${p.isYou ? ' · 你' : ''}</strong><span>${p.pageAway ? '離開遊戲畫面' : p.isAI ? `AI · 手牌 ${p.handCount} 張` : p.online && data.status === 'playing' ? `手牌 ${p.handCount} 張` : p.online ? '在線' : '暫離 · 座位保留'}</span><b class="score">${['waiting', 'countdown'].includes(data.status) ? '' : `${p.score} 分`}</b>${neighbor ? `<em class="seat-neighbor">${neighbor}</em>` : ''}</div>`;
  }).join('') || '<span class="lobby-message">等候玩家入座</span>';

  $('#tableTitle').textContent = `第 ${data.id} 桌 · ${data.mode === 'challenge' ? '辨識挑戰' : '經典模式'}`;
  $('#tableSurface').classList.toggle('challenge-mode', data.mode === 'challenge');
  $('#plantCount').textContent = data.mode === 'challenge'
    ? `公區 ${data.plants.length} 張 · 牌庫 ${data.plantDeckCount} 張`
    : `${data.plants.length} 張植物牌 · 牌庫 ${data.plantDeckCount} 張`;
  $('#emptyBoard').hidden = data.plants.length > 0;

  renderPlantBoard(data);
  renderQuiz(data);

  $('#handCount').textContent = `手牌 ${data.hand.length} · 牌庫 ${data.elementDeckCount} · 棄牌 ${data.discardCount}`;
  $('#handCards').innerHTML = data.hand.map(element => {
    const action = actionCards.has(element);
    const isPart = isToxicPart(element);
    const kind = isPart ? 'part' : 'symptom';
    return `<button class="hand-card ${action ? 'action-card' : `info-${kind}`} ${state.selectedElement === element ? 'selected' : ''}" data-hand="${escapeHtml(element)}" ${data.phase === 'quiz' || (data.phase === 'action-discard' && !data.isYourTurn) ? 'disabled' : ''}><span class="card-art ${action ? 'action-art' : `art-${kind}`}" aria-hidden="true">${handArt(element, action, isPart)}</span><span class="hand-element-label">${action ? '' : `<b class="element-kind-mark ${kind}" aria-hidden="true">${isPart ? '部' : '症'}</b>`}${escapeHtml(element.replace(/^功能牌：/, ''))}</span><small>${action ? '功能牌' : isPart ? '有毒部位／範圍' : '中毒症狀'}</small></button>`;
  }).join('') || `<div class="hand-empty">${data.status === 'waiting' ? '開局後，手牌會顯示在這裡。' : '手牌已用完'}</div>`;

  $('#handCards').querySelectorAll('[data-hand]').forEach(btn =>
    btn.addEventListener('click', () => {
      state.selectedMove = null;
      state.selectedElement = state.selectedElement === btn.dataset.hand ? null : btn.dataset.hand;
      renderCurrent();
    })
  );

  const log = [...data.log].reverse();
  $('#activityLog').innerHTML = log.map(x => `<li><time>${new Date(x.at).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })}</time> ${escapeHtml(x.message)}</li>`).join('') || '<li>本桌尚無活動</li>';

  const yourTurn = data.isYourTurn && data.status === 'playing';
  $('#turnPill').textContent = data.status === 'waiting'
    ? '等待全員準備'
    : data.status === 'countdown'
      ? `即將發牌 · ${data.countdownSeconds} 秒`
      : data.status === 'finished'
        ? '本桌已結束'
        : data.phase === 'quiz'
          ? `全桌辨識作答 · ${data.quiz?.secondsLeft ?? 0} 秒`
          : yourTurn
            ? `第 ${data.turnNo} 回合 · 輪到你了`
            : `第 ${data.turnNo} 回合 · ${escapeHtml(data.players.find(p => p.id === data.turnPlayerId)?.name || '玩家')}`;

  renderLobby(data, host, me);
  renderHandActions(data, yourTurn);

  $('#handHelp').textContent = state.selectedMove
    ? `已選自己植物上的「${state.selectedMove.element}」（${isToxicPart(state.selectedMove.element) ? '有毒部位／範圍' : '中毒症狀'}）；請點另一株植物上相同的空缺，移動這張牌。再點來源牌可取消。`
    : data.phase === 'action-discard'
      ? '功能牌已抽牌，請從手牌中選 1 張棄掉；處理完成後仍可繼續出牌。'
      : data.status === 'playing' && data.phase === 'draw'
        ? (data.elementDeckCount === 0 && data.discardCount === 0 ? '牌庫和棄牌堆都已空；可直接進入出牌階段。' : '回合開始時補牌到 5 張，或棄掉整手重抽；完成後才能出牌。')
        : state.selectedElement && actionCards.has(state.selectedElement)
          ? (state.selectedElement === '功能牌：抽2張，選1張棄掉' ? '使用後抽 2 張，再選 1 張手牌棄掉；處理後仍可繼續出牌。' : '選好功能牌後按「使用功能牌」；功能牌使用後仍可繼續出牌。')
          : state.selectedElement
            ? `已選「${state.selectedElement}」（${isToxicPart(state.selectedElement) ? '有毒部位／範圍' : '中毒症狀'}），點選植物牌上相同類型與內容的空缺。`
            : data.isYourTurn && data.phase === 'play'
              ? '補牌後可出手牌；手牌上的「部」代表有毒部位／範圍，「症」代表中毒症狀。'
              : '補牌後可出元素牌，或使用功能牌；打出後仍可繼續出牌。';
}

function plantCard(card, data) {
  if (data.mode !== 'challenge' && (!card.revealed || !card.plantId)) {
    const owner = data.players.find(p => p.id === card.ownerId);
    return `<article class="plant-card hidden-plant"><div class="plant-image"><div class="plant-back">植物牌<br>尚未翻開</div></div><div class="plant-body"><div class="plant-title"><h4>未翻開的植物牌</h4><span class="owner-label ${card.ownerId === state.player ? 'owner-you' : ''}">${card.ownerId === state.player ? '你的補牌' : `持有：${escapeHtml(owner?.name || '玩家')}`}</span></div><p class="plant-instruction">輪到持有人時翻開</p></div></article>`;
  }
  const def = PLANT_BY_ID[card.plantId] || (card.elements ? { elements: card.elements, parts: card.parts || [], image: '', name: '' } : null);
  if (!def) return '';
  const owner = data.players.find(p => p.id === card.ownerId);
  const isOwner = card.ownerId === state.player;
  const slots = def.elements.map(element => {
    const placed = card.placed.find(x => x.element === element);
    const isPart = (def.parts || []).includes(element);
    const kind = isPart ? 'part' : 'symptom';
    const moveSource = placed && data.isYourTurn && data.phase === 'play' && (data.mode === 'challenge' ? placed.playerId === state.player : isOwner);
    const moveTarget = !placed && (data.mode === 'challenge' || !isOwner) && state.selectedMove?.element === element && state.selectedMove.plant !== card.instanceId && data.isYourTurn && data.phase === 'play';
    const handTarget = !placed && !state.selectedMove && state.selectedElement === element && data.isYourTurn && data.status === 'playing' && data.phase === 'play';
    const kindClass = `${kind}-element`;
    const className = placed
      ? `element-slot ${kindClass} filled ${placed.playerId === state.player ? 'mine' : ''} ${state.selectedMove?.plant === card.instanceId && state.selectedMove?.element === element ? 'move-source-selected' : ''} ${moveSource ? 'move-source-available' : ''}`
      : `element-slot ${kindClass} ${moveTarget || handTarget ? 'selected-target' : ''}`;
    const title = placed
      ? `${isPart ? '有毒部位／範圍' : '中毒症狀'}。${moveSource ? '點選以移動這張元素牌。' : ''}由 ${escapeHtml(data.players.find(p => p.id === placed.playerId)?.name || '玩家')} 放置`
      : `${isPart ? '有毒部位／範圍' : '中毒症狀'}：尚未放置`;
    const clickable = Boolean(moveSource || moveTarget || handTarget);
    return `<button class="${className}" title="${title}" data-owner="${placed?.playerId === state.player ? 'you' : 'other'}" data-plant="${card.instanceId}" data-element="${escapeHtml(element)}" ${clickable ? '' : 'disabled'}>${placed ? '✓ ' : ''}<b class="element-kind-mark ${kind}" aria-hidden="true">${isPart ? '部' : '症'}</b>${escapeHtml(element)}</button>`;
  }).join('');

  const challenge = data.mode === 'challenge';
  const photo = challenge
    ? `<div class="plant-image challenge-image"><span aria-hidden="true">🌿</span><strong>待辨識植物</strong><small>完成線索後選名稱</small></div>`
    : `<div class="plant-image"><img loading="lazy" src="assets/${encodeURIComponent(def.image)}" alt="${escapeHtml(def.name)}"><span class="plant-score">${def.score}</span></div>`;
  const title = challenge ? '待辨識植物' : escapeHtml(def.name);
  const ownership = challenge ? '公區挑戰植物' : isOwner ? '★ 我的植物牌' : `持有：${escapeHtml(owner?.name || '玩家')}`;
  return `<article class="plant-card ${challenge ? 'challenge-plant' : ''} ${isOwner ? 'own-plant' : ''}">${photo}<div class="plant-body"><div class="plant-title"><h4>${title}</h4><span class="owner-label ${isOwner ? 'owner-you' : ''}">${ownership}</span></div><div class="element-grid">${slots}</div><p class="plant-instruction">${card.placed.length} / ${def.elements.length} 個部位與症狀線索已放置</p></div></article>`;
}

function renderQuiz(data) {
  const box = $('#quizPanel');
  const q = data.quiz;
  if (!q || (q.status === 'resolved' && state.dismissedQuiz === q.id)) {
    box.hidden = true;
    box.innerHTML = '';
    box.dataset.renderKey = '';
    document.body.classList.remove('quiz-open');
    return;
  }
  box.hidden = false;
  document.body.classList.add('quiz-open');
  const renderKey = `${q.id}:${q.status}:${q.yourAnswer || ''}`;
  if (box.dataset.renderKey === renderKey) {
    const clock = box.querySelector('.quiz-clock');
    const seconds = box.querySelector('.quiz-seconds');
    const progress = box.querySelector('.quiz-progress');
    if (clock) clock.textContent = `${q.secondsLeft}s`;
    if (seconds) seconds.textContent = q.secondsLeft;
    if (progress) progress.textContent = `已答 ${q.submittedCount} / ${q.playerCount} 人`;
    return;
  }
  box.dataset.renderKey = renderKey;

  if (q.status === 'open') {
    const choices = q.options.map(o => `<button class="quiz-option" data-answer="${escapeHtml(o.id)}" ${q.yourAnswer ? 'disabled' : ''}>${escapeHtml(o.name)}</button>`).join('');
    box.innerHTML = `<div class="quiz-modal-card"><div class="quiz-head"><div><p class="eyebrow">辨識挑戰 · 限時密答</p><h2 id="quizTitle">線索完成！你認為是哪一種植物？</h2><p>請獨立作答，送出後不能更改。剩下 <strong class="quiz-seconds">${q.secondsLeft}</strong> 秒 · <span class="quiz-progress">已答 ${q.submittedCount} / ${q.playerCount} 人</span></p></div><span class="quiz-clock">${q.secondsLeft}s</span></div><div class="quiz-clues"><b>可能吃到的部位</b><span>${q.clues.parts.map(escapeHtml).join('、')}</span><b>觀察到的症狀</b><span>${q.clues.symptoms.map(escapeHtml).join('、')}</span></div>${q.yourAnswer ? `<p class="quiz-locked" tabindex="-1">答案已送出，等待同桌完成作答……</p>` : `<div class="quiz-options">${choices}</div>`}</div>`;
    box.querySelectorAll('[data-answer]').forEach(btn =>
      btn.addEventListener('click', () => post('answer', { answer: btn.dataset.answer }))
    );
    (box.querySelector('[data-answer]') || box.querySelector('.quiz-locked') || box).focus({ preventScroll: true });
  } else {
    const rows = q.result.rows.map(r => `<li><span>${escapeHtml(r.name)}${r.isYou ? '（你）' : ''}${r.isAI ? '（AI）' : ''}</span><strong>${r.answerName ? `${r.correct ? '答對' : '答錯'} · ${escapeHtml(r.answerName)}` : '逾時未答'}</strong><b>+${r.points} 分</b></li>`).join('');
    const correct = q.result.rows.some(r => r.correct);
    box.innerHTML = `<div class="quiz-modal-card quiz-result-card"><div class="quiz-head"><div><p class="eyebrow">辨識結果</p><h2 id="quizTitle">${correct ? '答題完成！' : '全桌再記一次線索'}</h2><p>正確答案：<strong>${escapeHtml(q.result.answerName)}</strong></p></div><button class="button button-quiet" id="closeQuiz">收起結果</button></div><div class="quiz-result-content"><img src="assets/${encodeURIComponent(q.result.image)}" alt="${escapeHtml(q.result.answerName)}"><p><b>可能吃到的部位：</b>${q.clues.parts.map(escapeHtml).join('、')}<br><b>觀察到的症狀：</b>${q.clues.symptoms.map(escapeHtml).join('、')}</p></div><ul class="quiz-results">${rows}</ul></div>`;
    $('#closeQuiz').addEventListener('click', () => {
      state.dismissedQuiz = q.id;
      box.hidden = true;
      document.body.classList.remove('quiz-open');
    });
    $('#closeQuiz').focus({ preventScroll: true });
  }
}

function renderPlantBoard(data) {
  const ownPlants = data.mode === 'challenge' ? [] : data.plants.filter(card => card.ownerId === state.player);
  const tablePlants = data.mode === 'challenge' ? data.plants : data.plants.filter(card => card.ownerId !== state.player);
  $('#myPlantZone').hidden = ownPlants.length === 0;
  $('#tableSurface').classList.toggle('has-personal-plant', ownPlants.length > 0);
  $('#emptyBoard').hidden = tablePlants.length > 0;
  $('#emptyBoard').textContent = data.mode === 'challenge' ? '檯面上暫時沒有植物牌。' : '中央檯面上暫時沒有其他玩家的植物牌。';
  renderPlantCards($('#plantBoard'), tablePlants, data);
  renderPlantCards($('#myPlantBoard'), ownPlants, data);
}

function renderPlantCards(board, cards, data) {
  const wanted = new Set(cards.map(x => x.instanceId));
  board.querySelectorAll('[data-card-id]').forEach(node => {
    if (!wanted.has(node.dataset.cardId)) node.remove();
  });
  for (const card of cards) {
    const template = document.createElement('template');
    template.innerHTML = plantCard(card, data).trim();
    const fresh = template.content.firstElementChild;
    if (!fresh) continue;
    fresh.dataset.cardId = card.instanceId;
    let current = [...board.children].find(x => x.dataset.cardId === card.instanceId);
    if (!current) { board.append(fresh); continue; }
    const oldImage = current.querySelector('.plant-image');
    const newImage = fresh.querySelector('.plant-image');
    if (oldImage?.innerHTML !== newImage?.innerHTML) { current.replaceWith(fresh); continue; }
    const oldBody = current.querySelector('.plant-body');
    const newBody = fresh.querySelector('.plant-body');
    if (oldBody?.innerHTML !== newBody?.innerHTML) {
      const oldElements = new Set([...current.querySelectorAll('.element-slot.filled')].map(x => x.dataset.element));
      oldBody.replaceWith(newBody);
      newBody.querySelectorAll('.element-slot.filled').forEach(slot => {
        if (!oldElements.has(slot.dataset.element)) {
          slot.classList.add('just-played');
          setTimeout(() => slot.classList.remove('just-played'), 650);
        }
      });
    }
    board.append(current);
  }
}

function renderLobby(data, host, me) {
  const box = $('#lobbyControls');
  if (data.status === 'countdown') {
    box.innerHTML = `<strong class="countdown-message">${host ? '開局倒數中' : '桌長正在開桌'} · ${data.countdownSeconds} 秒後發牌</strong>${host ? '<button class="button button-warn" id="cancelStartButton">取消倒數，開放加入</button>' : ''}<span class="lobby-message">倒數期間仍可加入；有新玩家加入時倒數也會自動取消。</span>${host && data.players.some(p => p.isAI) ? '<button class="button button-quiet" id="clearAIButton">移除所有 AI</button>' : ''}`;
    $('#cancelStartButton')?.addEventListener('click', () => post('cancel-start', {}));
    $('#clearAIButton')?.addEventListener('click', () => post('clear-ai', {}));
    return;
  }
  if (data.status !== 'waiting') {
    box.innerHTML = data.status === 'finished'
      ? '<span class="lobby-message">遊戲結束。桌長可開啟下一局。</span>'
      : '<span class="lobby-message">遊戲進行中；若中途離線，可回到本桌繼續。</span>';
    return;
  }
  const humanCount = data.players.filter(p => !p.isAI).length;
  const hasAI = data.players.some(p => p.isAI);
  const immediateAIStart = humanCount === 1 && hasAI;
  const startDisabled = !(host && data.players.length >= 4 && data.players.length <= 8);
  const aiCount = data.players.filter(p => p.isAI).length;
  const aiCapacity = data.players.length < 8;
  const aiCanRemove = aiCount > 0;

  const aiControl = host && data.aiFillEnabled
    ? `<div class="ai-tools"><div class="ai-count-control"><span>本桌 AI</span><button type="button" class="ai-stepper" id="aiFillMinus" aria-label="減少一位 AI 玩家" ${!aiCanRemove || state.aiAdjusting ? 'disabled' : ''}>−</button><output id="aiFillValue" aria-live="polite">${aiCount} 位 · 全桌 ${data.players.length} 人</output><button type="button" class="ai-stepper" id="aiFillPlus" aria-label="增加一位 AI 玩家" ${!aiCapacity || state.aiAdjusting ? 'disabled' : ''}>＋</button></div><button type="button" class="button button-quiet remove-ai-button" id="clearAIButton" ${!aiCount || state.aiAdjusting ? 'disabled' : ''}>移除所有 AI</button></div>`
    : '';

  const hint = host
    ? (data.players.length < 4
        ? `目前 ${data.players.length} 人；加入到 4 人後，桌長即可開始。`
        : immediateAIStart
          ? '目前只有 1 位真人，其餘為 AI；開始後會立即發牌，不倒數。'
          : data.players.length === 8
            ? '人數已滿，桌長可以開始 10 秒倒數。'
            : `目前 ${data.players.length} 人；桌長可以開始 10 秒倒數，倒數期間仍可加入。`)
    : immediateAIStart
      ? '本桌只有 1 位真人玩家；桌長開始後會立即發牌。'
      : '等待桌長開始開局倒數；倒數期間仍可加入本桌。';

  const modeHint = data.sessionGameNo >= 1
    ? '下一局是辨識挑戰模式：植物名稱會隱藏，完成線索後全桌作答。'
    : '第一局是經典模式；結束後可由桌長開啟辨識挑戰。';

  box.innerHTML = `${aiControl}${host ? `<button class="button button-primary" id="startButton" ${startDisabled ? 'disabled' : ''}>${immediateAIStart ? '立即開始遊戲' : '開始 10 秒倒數'}</button>` : ''}<span class="lobby-message">${hint}<br>${modeHint}</span>`;
  if (host) {
    const adjustAI = async delta => {
      if (state.aiAdjusting) return;
      state.aiAdjusting = true;
      renderLobby(data, host, me);
      await post('adjust-ai', { delta });
      state.aiAdjusting = false;
      renderCurrent();
    };
    $('#aiFillMinus')?.addEventListener('click', () => adjustAI(-1));
    $('#aiFillPlus')?.addEventListener('click', () => adjustAI(1));
    $('#clearAIButton')?.addEventListener('click', () => post('clear-ai', {}));
    $('#startButton')?.addEventListener('click', () => post('start', {}));
  }
}

function renderHandActions(data, yourTurn) {
  const box = $('#handActions');
  if (data.status !== 'playing') { box.innerHTML = ''; return; }
  if (data.phase === 'quiz') { box.innerHTML = '<span class="lobby-message">線索已完成，請先完成辨識作答。</span>'; return; }
  if (data.phase === 'action-discard') {
    if (!yourTurn) { box.innerHTML = '<span class="lobby-message">等待目前玩家選擇一張手牌棄掉。</span>'; return; }
    const selected = state.selectedElement;
    box.innerHTML = `<span class="lobby-message">選 1 張手牌棄掉</span><button class="button button-warn" id="confirmActionDiscard" ${selected ? '' : 'disabled'}>棄掉選取的牌</button>`;
    $('#confirmActionDiscard').addEventListener('click', () => {
      if (!selected) return;
      state.selectedElement = null;
      post('action-discard', { card: selected });
    });
    return;
  }
  if (data.phase === 'draw') {
    if (data.elementDeckCount === 0 && data.discardCount === 0) {
      box.innerHTML = `<button class="button button-primary" id="skipDraw" ${yourTurn ? '' : 'disabled'}>牌庫已空，直接出牌</button>`;
      $('#skipDraw').addEventListener('click', () => post('draw', { skip: true }));
    } else {
      box.innerHTML = `<button class="button button-primary" id="drawCards" ${yourTurn ? '' : 'disabled'}>補牌到 5 張</button><button class="button button-warn" id="redraw" ${yourTurn ? '' : 'disabled'}>棄掉整手並重抽</button>`;
      $('#drawCards').addEventListener('click', () => post('draw', { redraw: false }));
      $('#redraw').addEventListener('click', () => post('draw', { redraw: true }));
    }
  } else {
    const selected = state.selectedElement;
    let actionControl = '';
    if (yourTurn && actionCards.has(selected)) {
      const exchange = selected.includes('交換手牌');
      const targets = data.players.filter(p => !p.isYou).map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
      actionControl = `${exchange ? `<select id="actionTarget" class="action-target">${targets}</select>` : ''}<button class="button button-primary" id="useAction">使用功能牌</button>`;
    }
    box.innerHTML = `${actionControl}<button class="button button-quiet" id="endTurn" ${yourTurn ? '' : 'disabled'}>結束出牌，輪到下一位</button>`;
    if (actionControl) {
      $('#useAction').addEventListener('click', () => {
        const target = $('#actionTarget')?.value;
        state.selectedElement = null;
        post('action', { card: selected, target });
      });
    }
    $('#endTurn').addEventListener('click', () => {
      state.selectedMove = null;
      state.selectedElement = null;
      post('finish-turn', {});
    });
  }
}

async function playElement(plant, element) {
  if (state.selectedMove) {
    if (plant === state.selectedMove.plant || element !== state.selectedMove.element) return;
    const move = state.selectedMove;
    const flight = capturePlayedCard(element, move);
    state.selectedMove = null;
    const result = await post('move-element', { sourcePlant: move.plant, targetPlant: plant, element });
    if (result) {
      animatePlayedCard(flight, plant, element);
      if (result.completionMsg) toast(result.completionMsg);
    }
    return;
  }
  if (!state.selectedElement || element !== state.selectedElement) return;
  const flight = capturePlayedCard(element, null);
  const result = await post('play', { plant, element });
  state.selectedElement = null;
  if (result) {
    animatePlayedCard(flight, plant, element);
    if (result.completionMsg) toast(result.completionMsg);
  }
}

async function post(type, body) {
  try {
    const data = await sendCommand(type, state.room, { ...body, room: state.room, player: state.player });
    if (type === 'start') {
      toast(data.status === 'playing' ? '只有一位真人玩家，已立即發牌。' : '已開始 10 秒倒數；期間仍可加入或取消。');
    }
    if (type === 'cancel-start') toast('倒數已取消，本桌重新開放加入。');
    if (type === 'next-game') toast('下一局已開啟，請同桌重新準備。');
    if (type === 'adjust-ai') toast(body.delta > 0 ? '已增加 1 位 AI 玩家。' : '已移除 1 位 AI 玩家。');
    if (type === 'clear-ai') toast('已移除所有 AI 玩家。');
    return data;
  } catch (e) {
    toast(e.message);
    renderCurrent();
    return null;
  }
}

$('#leaveButton').addEventListener('click', async () => {
  if (!confirm('要離開這桌嗎？等待或結束狀態會移除你的座位；遊戲進行中會保留座位，之後可從桌次列表返回。若本桌只剩 AI，系統會中止並清空本局。')) return;
  const room = state.room;
  const player = state.player;
  let result;
  try {
    result = await sendCommand('leave', room, { room, player });
  } catch (e) {
    toast(e.message);
    return;
  }
  cleanupRoomSubscriptions();
  if (!result.retained) {
    localStorage.removeItem(sessionKey(room));
    localStorage.removeItem(nameKey(room));
    if (localStorage.getItem('poison-plant-last-room') === room) localStorage.removeItem('poison-plant-last-room');
  }
  state.room = null;
  state.player = null;
  state.lastPublicRoom = null;
  state.lastPrivateData = null;
  state.selectedElement = null;
  state.selectedMove = null;
  document.body.classList.remove('game-active', 'game-finished', 'quiz-open');
  $('#gameView').hidden = true;
  $('#joinView').hidden = false;
  subscribeRoomsSummary();
  if (result.retained) toast('座位已保留，可從桌次列表返回遊戲。');
});

$('#newPlayerGuideButton').addEventListener('click', () => {
  const guide = $('#quickGuide');
  guide.hidden = !guide.hidden;
  $('#newPlayerGuideButton').setAttribute('aria-expanded', String(!guide.hidden));
  if (!guide.hidden) guide.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

$('#returningPlayerButton').addEventListener('click', () => {
  $('#quickGuide').hidden = true;
  $('#newPlayerGuideButton').setAttribute('aria-expanded', 'false');
  $('#classCode').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#classCode').focus({ preventScroll: true });
});

function handlePlantBoardClick(e) {
  const btn = e.target.closest('[data-element]');
  if (!btn || btn.disabled) return;
  if (state.selectedMove) {
    if (btn.dataset.plant === state.selectedMove.plant && btn.dataset.element === state.selectedMove.element) {
      state.selectedMove = null;
      renderCurrent();
      return;
    }
    playElement(btn.dataset.plant, btn.dataset.element);
    return;
  }
  if (btn.classList.contains('move-source-available')) {
    state.selectedMove = { plant: btn.dataset.plant, element: btn.dataset.element };
    state.selectedElement = null;
    renderCurrent();
    return;
  }
  playElement(btn.dataset.plant, btn.dataset.element);
}

$('#plantBoard').addEventListener('click', handlePlantBoardClick);
$('#myPlantBoard').addEventListener('click', handlePlantBoardClick);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (state.room) {
      state.pageWasHidden = true;
      updatePresence(true);
    }
    return;
  }
  if (state.room) {
    if (state.pageWasHidden) {
      state.pageWasHidden = false;
      toast('已回到遊戲，請繼續參與。');
      updatePresence(false);
    }
    renderCurrent();
  }
});

async function init() {
  if (!firebaseReady) {
    $('#joinHint').textContent = '尚未設定 firebase-config.js，請老師先完成 Firebase 設定後再使用。';
    $('#connectionLabel').textContent = '尚未設定 Firebase';
    return;
  }
  try {
    const user = await ensureAnonymousAuth();
    state.uid = user.uid;
    watchRefereeHeartbeat();
  } catch (err) {
    $('#joinHint').textContent = `Firebase 連線失敗（請確認已啟用匿名登入）：${err.message}`;
    $('#connectionLabel').textContent = '連線失敗';
    return;
  }

  const params = new URLSearchParams(location.search);
  const deepRoom = params.get('room');
  const rememberedRoom = deepRoom || localStorage.getItem('poison-plant-last-room');
  const remembered = rememberedRoom && localStorage.getItem(sessionKey(rememberedRoom));

  if (remembered) {
    try {
      const snap = await get(ref(db, `public/roomsSummary/${rememberedRoom}`));
      const summary = snap.val();
      const myKey = safeKey(clientId());
      if (summary?.clientIds?.[myKey]) {
        const result = await sendCommand('join', rememberedRoom, rememberedJoin(rememberedRoom));
        setRoom(rememberedRoom, result.playerId, localStorage.getItem(nameKey(rememberedRoom)));
        return;
      }
    } catch {
      // Fall back to room list
    }
    localStorage.removeItem(sessionKey(rememberedRoom));
  }

  subscribeRoomsSummary();
}

init();

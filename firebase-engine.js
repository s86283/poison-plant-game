import {
  db,
  ref,
  get,
  set,
  update,
  remove,
  push,
  onValue,
  onDisconnect,
  runTransaction
} from './firebase-client.js';
import {
  API_VERSION,
  PLANTS,
  PLANT_BY_ID,
  ELEMENT_POOL,
  ACTION_CARDS,
  ALL_ACTION_CARDS,
  asArray,
  sanitizeForRtdb,
  shuffle,
  makeUuid,
  safeKey
} from './game-data.js';

const HEARTBEAT_MS = 4000;
const STALE_LOCK_MS = 13000;
const ROOM_IDS = ['1', '2', '3', '4'];

function freshRoom(id, saved = {}) {
  return {
    id,
    status: 'waiting',
    phase: 'draw',
    mode: 'classic',
    sessionGameNo: 0,
    quiz: null,
    players: [],
    hostId: null,
    expectedCount: 4,
    turn: 0,
    turnNo: 0,
    plants: [],
    plantDeck: [],
    elementDeck: [],
    discardPile: [],
    log: [],
    gameEvents: [],
    startedAt: null,
    countdownEndsAt: null,
    gamesStarted: Number(saved.gamesStarted) || 0,
    history: asArray(saved.history).map(normalizeHistoryGame)
  };
}

function normalizeHistoryGame(game) {
  return {
    gameNo: Number(game.gameNo) || 0,
    mode: game.mode === 'challenge' ? 'challenge' : 'classic',
    endedAt: Number(game.endedAt) || Date.now(),
    reason: String(game.reason || '植物牌補牌堆已空'),
    events: asArray(game.events).map(e => ({ at: Number(e.at) || Date.now(), message: String(e.message || '') })),
    players: asArray(game.players).map(p => ({
      name: String(p.name || ''),
      classCode: p.classCode ?? null,
      seatNo: p.seatNo ?? null,
      teamNo: p.teamNo ?? null,
      isAI: Boolean(p.isAI),
      score: Number(p.score) || 0,
      completed: Number(p.completed) || 0
    }))
  };
}

function normalizeQuiz(q) {
  if (!q || typeof q !== 'object') return null;
  const plantDef = q.plant?.id ? PLANT_BY_ID[q.plant.id] : null;
  return {
    id: String(q.id || makeUuid()),
    status: q.status === 'resolved' ? 'resolved' : 'open',
    plant: q.plant ? {
      id: q.plant.id,
      name: q.plant.name || plantDef?.name || '',
      image: q.plant.image || plantDef?.image || '',
      score: Number(q.plant.score ?? plantDef?.score ?? 0),
      parts: asArray(q.plant.parts),
      symptoms: asArray(q.plant.symptoms)
    } : null,
    finisherId: q.finisherId || null,
    options: asArray(q.options),
    answers: (q.answers && typeof q.answers === 'object') ? { ...q.answers } : {},
    points: (q.points && typeof q.points === 'object') ? { ...q.points } : {},
    endsAt: q.endsAt ? Number(q.endsAt) : null
  };
}

function normalizeRoom(id, raw) {
  if (!raw || typeof raw !== 'object') return freshRoom(id);
  const players = asArray(raw.players).map(p => ({
    id: String(p.id || makeUuid()),
    uid: p.uid || null,
    clientId: String(p.clientId || ''),
    name: String(p.name || ''),
    classCode: p.classCode ?? null,
    seatNo: p.seatNo ?? null,
    teamNo: p.teamNo ?? null,
    score: Number(p.score) || 0,
    hand: asArray(p.hand),
    completed: Number(p.completed) || 0,
    ready: Boolean(p.ready),
    isAI: Boolean(p.isAI),
    lastSeenAt: Number(p.lastSeenAt) || Date.now(),
    connected: p.connected !== false,
    pageAway: Boolean(p.pageAway),
    pageAwaySince: p.pageAwaySince ? Number(p.pageAwaySince) : null
  }));
  const plants = asArray(raw.plants).map(x => ({
    instanceId: String(x.instanceId || makeUuid()),
    plantId: String(x.plantId || ''),
    ownerId: x.ownerId ?? null,
    placed: asArray(x.placed).map(y => ({ element: String(y.element), playerId: String(y.playerId) })),
    completed: Boolean(x.completed),
    revealed: Boolean(x.revealed)
  }));
  return {
    id,
    status: raw.status || 'waiting',
    phase: raw.phase || 'draw',
    mode: raw.mode === 'challenge' ? 'challenge' : 'classic',
    sessionGameNo: Number(raw.sessionGameNo) || 0,
    quiz: normalizeQuiz(raw.quiz),
    players,
    hostId: raw.hostId || null,
    expectedCount: Number(raw.expectedCount) || Math.max(4, players.length),
    turn: Number(raw.turn) || 0,
    turnNo: Number(raw.turnNo) || 0,
    plants,
    plantDeck: asArray(raw.plantDeck),
    elementDeck: asArray(raw.elementDeck),
    discardPile: asArray(raw.discardPile),
    log: asArray(raw.log).map(item => ({ at: Number(item.at) || Date.now(), message: String(item.message || '') })),
    gameEvents: asArray(raw.gameEvents).map(item => ({ at: Number(item.at) || Date.now(), message: String(item.message || '') })),
    startedAt: raw.startedAt ? Number(raw.startedAt) : null,
    countdownEndsAt: raw.countdownEndsAt ? Number(raw.countdownEndsAt) : null,
    gamesStarted: Number(raw.gamesStarted) || 0,
    history: asArray(raw.history).map(normalizeHistoryGame)
  };
}

function serializeRoomForStorage(room) {
  return sanitizeForRtdb({
    id: room.id,
    status: room.status,
    phase: room.phase,
    mode: room.mode,
    sessionGameNo: room.sessionGameNo,
    quiz: room.quiz,
    players: room.players,
    hostId: room.hostId,
    expectedCount: room.expectedCount,
    turn: room.turn,
    turnNo: room.turnNo,
    plants: room.plants,
    plantDeck: room.plantDeck,
    elementDeck: room.elementDeck,
    discardPile: room.discardPile,
    log: room.log.slice(-40),
    gameEvents: room.gameEvents,
    startedAt: room.startedAt,
    countdownEndsAt: room.countdownEndsAt,
    gamesStarted: room.gamesStarted,
    history: room.history
  });
}

function isPlayerOnline(p) {
  if (p.isAI) return true;
  return Boolean(p.connected);
}

function buildPublicRoom(room, aiFillEnabled) {
  const players = room.players.map(p => ({
    id: p.id,
    name: p.name,
    score: p.score,
    handCount: p.hand.length,
    completed: p.completed,
    ready: p.ready,
    active: room.players[room.turn]?.id === p.id,
    isAI: Boolean(p.isAI),
    pageAway: Boolean(p.pageAway && !p.isAI),
    pageAwaySince: p.pageAwaySince || null,
    online: isPlayerOnline(p)
  }));

  const quiz = room.quiz ? (() => {
    const q = room.quiz;
    const submitted = Object.keys(q.answers || {}).length;
    return {
      id: q.id,
      status: q.status,
      finisherId: q.finisherId,
      options: q.options.map(id => ({ id, name: PLANT_BY_ID[id]?.name || id })),
      clues: { parts: q.plant.parts, symptoms: q.plant.symptoms },
      submittedCount: submitted,
      playerCount: room.players.length,
      endsAt: q.status === 'open' ? q.endsAt : null,
      result: q.status === 'resolved' ? {
        answerName: q.plant.name,
        image: q.plant.image,
        rows: room.players.map(p => ({
          id: p.id,
          name: p.name,
          isAI: Boolean(p.isAI),
          answerName: PLANT_BY_ID[q.answers?.[p.id]]?.name || null,
          correct: q.answers?.[p.id] === q.plant.id,
          points: q.points?.[p.id] || 0
        }))
      } : null
    };
  })() : null;

  return sanitizeForRtdb({
    apiVersion: API_VERSION,
    id: room.id,
    status: room.status,
    phase: room.phase,
    mode: room.mode,
    sessionGameNo: room.sessionGameNo,
    aiFillEnabled,
    countdownEndsAt: room.status === 'countdown' ? room.countdownEndsAt : null,
    players,
    hostId: room.hostId,
    expectedCount: room.players.length,
    turnNo: room.turnNo,
    turnPlayerId: room.players[room.turn]?.id || null,
    plantDeckCount: room.plantDeck.length,
    elementDeckCount: room.elementDeck.length,
    discardCount: room.discardPile.length,
    plants: room.plants.map(x => {
      const def = PLANT_BY_ID[x.plantId];
      return {
        instanceId: x.instanceId,
        plantId: room.mode === 'challenge' ? null : (x.revealed ? x.plantId : null),
        elements: room.mode === 'challenge' ? (def?.elements || []) : null,
        parts: room.mode === 'challenge' ? (def?.parts || []) : null,
        ownerId: x.ownerId,
        revealed: room.mode === 'challenge' ? false : x.revealed,
        placed: x.placed.map(y => ({ element: y.element, playerId: y.playerId })),
        completed: x.completed
      };
    }),
    quiz,
    log: room.log.slice(-40),
    updatedAt: Date.now()
  });
}

function buildRoomsSummary(roomsMap) {
  const summary = {};
  for (const room of roomsMap.values()) {
    const clientIds = {};
    for (const p of room.players) {
      if (!p.isAI && p.clientId) clientIds[safeKey(p.clientId)] = true;
    }
    summary[room.id] = {
      id: room.id,
      status: room.status,
      players: room.players.length,
      clientIds: Object.keys(clientIds).length ? clientIds : null
    };
  }
  return sanitizeForRtdb(summary);
}

function buildTeacherSnapshot(roomsMap, aiFillEnabled) {
  const totals = new Map();
  const teamTotals = new Map();
  const accumulate = (map, key, p) => {
    if (!map.has(key)) {
      map.set(key, {
        classCode: p.classCode ?? null,
        seatNo: p.seatNo ?? null,
        teamNo: p.teamNo ?? null,
        name: p.name,
        total: 0,
        games: 0
      });
    }
    const row = map.get(key);
    row.total += p.score;
    row.games++;
  };

  const roomData = [...roomsMap.values()].map(room => {
    const history = room.history.map(game => ({
      ...game,
      players: game.players.map(p => ({ ...p }))
    }));
    const roomTotals = new Map();
    const roomTeamTotals = new Map();
    for (const game of history) {
      for (const p of game.players) {
        if (p.isAI) continue;
        const key = (p.classCode != null && p.seatNo != null)
          ? `student:${p.classCode}:${p.seatNo}`
          : `legacy:${p.name.trim().toLocaleLowerCase()}`;
        accumulate(totals, key, p);
        accumulate(roomTotals, key, p);
        if (p.classCode != null && p.teamNo != null) {
          const teamKey = `${p.classCode}:${p.teamNo}`;
          accumulate(teamTotals, teamKey, p);
          accumulate(roomTeamTotals, teamKey, p);
        }
      }
    }
    return {
      id: room.id,
      status: room.status,
      expectedCount: room.expectedCount,
      gamesStarted: room.gamesStarted,
      currentGame: room.status === 'playing' ? room.gamesStarted : null,
      turnNo: room.turnNo,
      hostName: room.players.find(p => p.id === room.hostId)?.name || null,
      players: room.players.map(p => ({
        name: p.name,
        classCode: p.classCode ?? null,
        seatNo: p.seatNo ?? null,
        teamNo: p.teamNo ?? null,
        isAI: Boolean(p.isAI),
        pageAway: Boolean(p.pageAway && !p.isAI),
        pageAwaySince: p.pageAwaySince || null,
        online: isPlayerOnline(p),
        ready: p.ready,
        score: p.score,
        completed: p.completed,
        active: room.players[room.turn]?.id === p.id
      })),
      history,
      totals: [...roomTotals.values()].sort((a, b) => (a.classCode ?? 9999) - (b.classCode ?? 9999) || (a.seatNo ?? 9999) - (b.seatNo ?? 9999)),
      teamTotals: [...roomTeamTotals.values()].sort((a, b) => (a.classCode ?? 9999) - (b.classCode ?? 9999) || (a.teamNo ?? 9999) - (b.teamNo ?? 9999))
    };
  });

  return sanitizeForRtdb({
    apiVersion: API_VERSION,
    updatedAt: Date.now(),
    aiFillEnabled,
    rooms: roomData,
    totals: [...totals.values()].sort((a, b) => (a.classCode ?? 9999) - (b.classCode ?? 9999) || (a.seatNo ?? 9999) - (b.seatNo ?? 9999)),
    teamTotals: [...teamTotals.values()].sort((a, b) => (a.classCode ?? 9999) - (b.classCode ?? 9999) || (a.teamNo ?? 9999) - (b.teamNo ?? 9999))
  });
}

function buildPublicScoreboard(snapshot) {
  return sanitizeForRtdb({
    apiVersion: API_VERSION,
    updatedAt: snapshot.updatedAt,
    rooms: snapshot.rooms.map(room => ({
      id: room.id,
      status: room.status,
      expectedCount: room.expectedCount,
      gamesStarted: room.gamesStarted,
      currentGame: room.currentGame,
      turnNo: room.turnNo,
      hostName: room.hostName,
      players: room.players.map(({ name, teamNo, seatNo, isAI, pageAway, pageAwaySince, online, score, completed }) => ({
        name, teamNo, seatNo, isAI, pageAway, pageAwaySince, online, score, completed
      })),
      history: room.history.slice(-1).map(game => ({
        gameNo: game.gameNo,
        mode: game.mode,
        endedAt: game.endedAt,
        players: game.players.map(({ name, isAI, score, completed }) => ({ name, isAI, score, completed }))
      }))
    }))
  });
}

export function startTeacherReferee(onStatusChange = () => {}) {
  const tabId = makeUuid();
  const rooms = new Map(ROOM_IDS.map(id => [id, freshRoom(id)]));
  const aiTimers = new Map();
  const processingCmds = new Set();
  const processingAdminCmds = new Set();
  let aiFillEnabled = false;
  let stopped = false;
  let isLeader = false;
  let leaderReady = false;
  let workQueue = Promise.resolve();

  let heartbeatInterval = null;
  let watchdogInterval = null;
  let unsubActive = null;
  let unsubCommands = null;
  let unsubAdminCommands = null;
  let unsubPresence = null;
  let lockCheckInterval = null;

  const activeRef = ref(db, 'referee/active');

  function notifyStatus(mode, detail) {
    onStatusChange({ mode, isLeader, detail, tabId });
  }

  function enqueue(task) {
    workQueue = workQueue.then(task).catch(err => {
      console.error('[Referee Engine Error]', err);
    });
    return workQueue;
  }

  function addLog(room, message) {
    room.log.push({ at: Date.now(), message });
    if (room.log.length > 40) room.log.shift();
  }

  function addGameEvent(room, message) {
    room.gameEvents.push({ at: Date.now(), message });
  }

  function drawCards(room, player, count) {
    let drawn = 0;
    for (let i = 0; i < count; i++) {
      if (room.elementDeck.length === 0 && room.discardPile.length) {
        room.elementDeck = shuffle(room.discardPile);
        room.discardPile = [];
        addLog(room, '元素牌庫已空，將棄牌堆洗回成新的元素牌庫。');
      }
      if (room.elementDeck.length === 0) break;
      player.hand.push(room.elementDeck.pop());
      drawn++;
    }
    return drawn;
  }

  function nextPlant(room, ownerId) {
    const plant = room.plantDeck.pop();
    if (!plant) return false;
    room.plants.push({
      instanceId: makeUuid(),
      plantId: plant.id,
      ownerId,
      placed: [],
      completed: false,
      revealed: false
    });
    return true;
  }

  function publicPlant(room) {
    const plant = room.plantDeck.pop();
    if (!plant) return false;
    room.plants.push({
      instanceId: makeUuid(),
      plantId: plant.id,
      ownerId: null,
      placed: [],
      completed: false,
      revealed: false
    });
    return true;
  }

  function clearAITimer(roomId) {
    const t = aiTimers.get(roomId);
    if (t) {
      clearTimeout(t);
      aiTimers.delete(roomId);
    }
  }

  function scheduleAI(room, delay = 900) {
    clearAITimer(room.id);
    if (!isLeader || stopped) return;
    if (room.status !== 'playing' || room.phase === 'quiz' || !room.players[room.turn]?.isAI) return;
    const timer = setTimeout(() => {
      aiTimers.delete(room.id);
      if (!isLeader || stopped) return;
      enqueue(async () => {
        const currentRoom = rooms.get(room.id);
        if (!currentRoom) return;
        const changed = runAITurn(currentRoom);
        if (changed) {
          await persistState([currentRoom.id]);
        }
      });
    }, delay);
    aiTimers.set(room.id, timer);
  }

  function startQuiz(room, finisher) {
    const target = room.plants.find(card => card.completed);
    if (!target) return;
    const plant = PLANT_BY_ID[target.plantId];
    room.plants = room.plants.filter(card => card.instanceId !== target.instanceId);

    const signature = new Set(plant.elements);
    const candidates = PLANTS
      .filter(other => other.id !== plant.id)
      .map(other => ({ id: other.id, similarity: other.elements.filter(x => signature.has(x)).length }))
      .sort((a, b) => b.similarity - a.similarity);
    const distractors = shuffle(candidates.slice(0, Math.min(8, candidates.length))).slice(0, 3).map(x => x.id);
    const parts = plant.parts;
    const symptoms = plant.elements.filter(x => !parts.includes(x));

    room.phase = 'quiz';
    room.quiz = {
      id: makeUuid(),
      status: 'open',
      plant: { id: plant.id, name: plant.name, image: plant.image, score: plant.score, parts, symptoms },
      finisherId: finisher.id,
      options: shuffle([plant.id, ...distractors]),
      answers: {},
      points: {},
      endsAt: Date.now() + 20000
    };
    addLog(room, `${finisher.name} 完成一株植物，所有玩家有 20 秒私下選擇植物名稱。`);
    for (const p of room.players.filter(x => x.isAI)) {
      const right = Math.random() < 0.68;
      const choice = right ? plant.id : room.quiz.options.find(id => id !== plant.id);
      room.quiz.answers[p.id] = choice;
    }
    if (Object.keys(room.quiz.answers).length === room.players.length) {
      finishQuiz(room);
    }
  }

  function finishQuiz(room) {
    const q = room.quiz;
    if (!q || q.status !== 'open') return;
    q.status = 'resolved';
    q.endsAt = null;
    room.phase = 'quiz-result';

    for (const p of room.players) {
      const correct = q.answers[p.id] === q.plant.id;
      let points = correct ? 1 : 0;
      if (correct && p.id === q.finisherId) points += 2;
      p.score += points;
      q.points[p.id] = points;
      if (p.id === q.finisherId) p.completed++;
    }

    const correctNames = room.players.filter(p => q.answers[p.id] === q.plant.id).map(p => p.name);
    const finisher = room.players.find(p => p.id === q.finisherId);
    const finisherCorrect = q.answers[q.finisherId] === q.plant.id;
    const answerSummary = room.players
      .map(p => `${p.name}：${PLANT_BY_ID[q.answers[p.id]]?.name || '逾時未答'}（+${q.points[p.id] || 0}）`)
      .join('；');
    const summary = `${
      correctNames.length
        ? `辨識答案是「${q.plant.name}」。${correctNames.join('、')}答對，各得 1 分${finisherCorrect ? `；完成者 ${finisher?.name} 額外得 2 分` : ''}。`
        : `全桌都未答對；正解是「${q.plant.name}」。請記住：有毒部位為${q.plant.parts.join('、')}；可能症狀包含${q.plant.symptoms.slice(0, 4).join('、')}。`
    }作答紀錄：${answerSummary}`;
    addLog(room, summary);
    addGameEvent(room, summary);

    if (!publicPlant(room)) {
      room.status = 'finished';
      room.phase = 'finished';
      addLog(room, '植物牌補牌堆已空，遊戲結束並結算分數。');
      room.history.push({
        gameNo: room.gamesStarted,
        mode: room.mode,
        endedAt: Date.now(),
        reason: '植物牌補牌堆已空',
        events: [...room.gameEvents],
        players: room.players.map(p => ({
          name: p.name,
          classCode: p.classCode ?? null,
          seatNo: p.seatNo ?? null,
          teamNo: p.teamNo ?? null,
          isAI: Boolean(p.isAI),
          score: p.score,
          completed: p.completed
        }))
      });
      return;
    }

    room.phase = 'play';
    scheduleAI(room, 700);
  }

  function beginTurn(room, playerIndex) {
    room.turn = playerIndex;
    room.turnNo++;
    room.phase = 'draw';
    const player = room.players[playerIndex];
    for (const card of room.plants) {
      if (card.ownerId === player.id && !card.revealed) {
        card.revealed = true;
        addLog(room, `${player.name} 翻開新的植物牌。`);
      }
    }
  }

  function resolvePlacement(room, player, target, element) {
    target.placed.push({ element, playerId: player.id });
    const definition = PLANT_BY_ID[target.plantId];
    if (!definition.elements.every(e => target.placed.some(x => x.element === e))) return;

    if (room.mode === 'challenge') {
      target.completed = true;
      startQuiz(room, player);
      return;
    }

    const owner = room.players.find(p => p.id === target.ownerId);
    room.plants = room.plants.filter(x => x.instanceId !== target.instanceId);
    player.score += definition.score;
    if (owner) {
      owner.score -= definition.score;
      owner.completed++;
    }
    if (owner?.id === player.id) {
      const summary = `${player.name} 湊齊自己的「${definition.name}」，得 0 分。`;
      addLog(room, summary);
      addGameEvent(room, summary);
    } else {
      const summary = `${player.name} 湊齊「${definition.name}」得 ${definition.score} 分；${owner?.name || '植物牌持有人'} 扣 ${definition.score} 分。`;
      addLog(room, summary);
      addGameEvent(room, summary);
    }

    if (!nextPlant(room, owner?.id || player.id)) {
      room.status = 'finished';
      room.phase = 'finished';
      addLog(room, '植物牌補牌堆已空，遊戲結束並結算分數。');
      room.history.push({
        gameNo: room.gamesStarted,
        mode: room.mode,
        endedAt: Date.now(),
        reason: '植物牌補牌堆已空',
        events: [...room.gameEvents],
        players: room.players.map(p => ({
          name: p.name,
          classCode: p.classCode ?? null,
          seatNo: p.seatNo ?? null,
          teamNo: p.teamNo ?? null,
          isAI: Boolean(p.isAI),
          score: p.score,
          completed: p.completed
        }))
      });
    }
  }

  function dealRoom(room) {
    if (!['countdown', 'waiting'].includes(room.status)) return false;
    room.countdownEndsAt = null;
    room.status = 'playing';
    room.phase = 'draw';
    room.startedAt = Date.now();
    room.gamesStarted++;
    room.sessionGameNo++;
    room.mode = room.sessionGameNo === 1 ? 'classic' : 'challenge';
    room.quiz = null;
    room.turnNo = 1;
    room.plants = [];
    room.gameEvents = [];
    room.plantDeck = shuffle(PLANTS);
    room.elementDeck = shuffle([...ELEMENT_POOL, ...ALL_ACTION_CARDS]);
    room.discardPile = [];

    for (const p of room.players) {
      p.hand = room.elementDeck.splice(0, 5);
      p.score = 0;
      p.completed = 0;
    }

    if (room.mode === 'classic') {
      for (const p of room.players) {
        const plant = room.plantDeck.pop();
        room.plants.push({
          instanceId: makeUuid(),
          plantId: plant.id,
          ownerId: p.id,
          placed: [],
          completed: false,
          revealed: true
        });
      }
    } else {
      const activeCount = Math.ceil(room.players.length / 2);
      for (let i = 0; i < activeCount; i++) publicPlant(room);
    }

    room.turn = 0;
    addLog(
      room,
      room.mode === 'classic'
        ? '第一局開始：經典模式。每位玩家拿到 5 張手牌與 1 張植物牌。'
        : '辨識挑戰模式開始：公區植物名稱隱藏；每位玩家拿到 5 張手牌，檯面依人數放置公區植物。'
    );
    return true;
  }

  function aiHasPlayableCard(room, player) {
    if (player.hand.some(card => ALL_ACTION_CARDS.includes(card))) return true;
    return room.plants.some(card => {
      const definition = PLANT_BY_ID[card.plantId];
      return definition && player.hand.some(element =>
        definition.elements.includes(element) && !card.placed.some(placed => placed.element === element)
      );
    });
  }

  function runAITurn(room) {
    if (room.status !== 'playing' || room.phase === 'quiz') return false;
    const player = room.players[room.turn];
    if (!player?.isAI) return false;

    if (room.phase === 'draw') {
      const redraw = !aiHasPlayableCard(room, player) && (room.elementDeck.length > 0 || room.discardPile.length > 0 || player.hand.length > 0);
      if (redraw) {
        const discarded = player.hand.length;
        room.discardPile.push(...player.hand);
        player.hand = [];
        drawCards(room, player, 5);
        const message = `${player.name} 棄掉 ${discarded} 張手牌並重抽。`;
        addLog(room, message);
        addGameEvent(room, message);
      } else {
        const beforeDraw = player.hand.length;
        drawCards(room, player, Math.max(0, 5 - player.hand.length));
        const message = `${player.name} 補牌 ${player.hand.length - beforeDraw} 張（手牌共 ${player.hand.length} 張）。`;
        addLog(room, message);
        addGameEvent(room, message);
      }
      room.phase = 'play';
      scheduleAI(room, 650);
      return true;
    }

    const action = player.hand.find(c =>
      ALL_ACTION_CARDS.includes(c) && (c !== ACTION_CARDS.drawDiscard || room.elementDeck.length > 0 || room.discardPile.length > 0)
    );
    if (action) {
      if (action === ACTION_CARDS.drawDiscard) {
        const count = (room.elementDeck.length + room.discardPile.length) ? drawCards(room, player, 2) : 0;
        player.hand.splice(player.hand.indexOf(action), 1);
        room.discardPile.push(action);
        const discardIndex = player.hand.length ? Math.floor(Math.random() * player.hand.length) : -1;
        if (discardIndex >= 0) {
          const [discarded] = player.hand.splice(discardIndex, 1);
          room.discardPile.push(discarded);
          addLog(room, `${player.name} 使用「抽2張，選1張棄掉」，抽到 ${count} 張並棄掉「${discarded}」；仍可繼續出牌。`);
        } else {
          addLog(room, `${player.name} 使用「抽2張，選1張棄掉」，沒有可棄的手牌；仍可繼續出牌。`);
        }
      } else {
        player.hand.splice(player.hand.indexOf(action), 1);
        room.discardPile.push(action);
        if (action === ACTION_CARDS.left || action === ACTION_CARDS.right) {
          const hands = room.players.map(p => [...p.hand]);
          const n = hands.length;
          for (let i = 0; i < n; i++) {
            const from = action === ACTION_CARDS.left ? (i - 1 + n) % n : (i + 1) % n;
            room.players[i].hand = hands[from];
          }
          addLog(room, `${player.name} 使用「${action.replace('功能牌：', '')}」，全桌同步傳遞手牌。`);
        } else {
          const choices = room.players.map((p, i) => ({ p, i })).filter(x => x.p.id !== player.id);
          const target = choices[Math.floor(Math.random() * choices.length)]?.p;
          if (target) {
            const hand = [...player.hand];
            player.hand = [...target.hand];
            target.hand = hand;
            addLog(room, `${player.name} 與 ${target.name} 交換手牌。`);
          }
        }
      }
      scheduleAI(room, 700);
      return true;
    }

    const options = [];
    for (const card of room.plants) {
      const def = PLANT_BY_ID[card.plantId];
      if (!def) continue;
      for (const element of player.hand) {
        if (def.elements.includes(element) && !card.placed.some(x => x.element === element)) {
          options.push({ card, element });
        }
      }
    }
    if (options.length) {
      const choice = options[Math.floor(Math.random() * options.length)];
      player.hand.splice(player.hand.indexOf(choice.element), 1);
      resolvePlacement(room, player, choice.card, choice.element);
      if (room.status === 'playing' && room.phase !== 'quiz') scheduleAI(room, 700);
      return true;
    }

    const next = (room.turn + 1) % room.players.length;
    beginTurn(room, next);
    scheduleAI(room, 700);
    return true;
  }

  async function persistState(affectedRoomIds = ROOM_IDS, extraUpdates = {}) {
    if (!isLeader || stopped) return;
    const updates = { ...extraUpdates };
    const snapshot = buildTeacherSnapshot(rooms, aiFillEnabled);
    const scoreboard = buildPublicScoreboard(snapshot);
    const roomsSummary = buildRoomsSummary(rooms);

    updates['referee/aiFillEnabled'] = aiFillEnabled;
    updates['teacher/engineState/aiFillEnabled'] = aiFillEnabled;
    updates['teacher/snapshot'] = snapshot;
    updates['public/scoreboard'] = scoreboard;
    updates['public/roomsSummary'] = roomsSummary;

    for (const roomId of affectedRoomIds) {
      const room = rooms.get(roomId);
      if (!room) continue;
      updates[`teacher/engineState/rooms/${roomId}`] = serializeRoomForStorage(room);
      updates[`public/rooms/${roomId}`] = buildPublicRoom(room, aiFillEnabled);
      for (const p of room.players) {
        if (!p.isAI && p.uid) {
          updates[`private/players/${p.uid}`] = sanitizeForRtdb({
            room: room.id,
            playerId: p.id,
            hand: p.hand,
            yourQuizAnswer: room.quiz?.status === 'open' ? (room.quiz.answers?.[p.id] || null) : null,
            updatedAt: Date.now()
          });
        }
      }
    }

    await update(ref(db), updates);
  }

  function handleStudentCommand(senderUid, cmd) {
    const type = String(cmd?.type || '');
    const data = cmd?.payload || {};
    const room = rooms.get(String(cmd?.room ?? data.room ?? ''));
    if (!room) return { error: '桌次不存在' };

    const extraUpdates = {};

    if (type === 'join') {
      const name = String(data.name || '').trim().slice(0, 14);
      const clientId = String(data.clientId || '').slice(0, 80);
      if (!name) return { error: '請輸入姓名或代號' };

      const existing = room.players.find(p => !p.isAI && ((clientId && p.clientId === clientId) || p.uid === senderUid));
      if (existing) {
        if (existing.uid && existing.uid !== senderUid) {
          extraUpdates[`private/players/${existing.uid}`] = null;
        }
        existing.uid = senderUid;
        if (clientId) existing.clientId = clientId;
        existing.lastSeenAt = Date.now();
        existing.connected = true;
        existing.pageAway = false;
        existing.pageAwaySince = null;
        return { ok: true, roomIds: [room.id], extraUpdates, data: { playerId: existing.id, resumed: true } };
      }

      const hasIdentity = data.classCode !== undefined || data.seatNo !== undefined || data.teamNo !== undefined;
      let identity = null;
      if (hasIdentity) {
        const classCode = String(data.classCode ?? '').trim();
        const seatNo = Number(data.seatNo);
        const teamText = String(data.teamNo ?? '').trim();
        const teamNo = teamText ? Number(teamText) : null;
        if (!/^\d{3}$/.test(classCode)) return { error: '班級代碼請填 3 位數，例如 720' };
        if (!Number.isInteger(seatNo) || seatNo < 1 || seatNo > 99) return { error: '座號需為 1–99' };
        if (teamText && (!Number.isInteger(teamNo) || teamNo < 1 || teamNo > 99)) return { error: '小隊若要填寫，請輸入 1–99' };
        identity = { classCode: Number(classCode), seatNo, teamNo };
      }

      if (identity) {
        const enrolledRoom = [...rooms.values()].find(candidate =>
          candidate.players.some(p => !p.isAI && p.classCode === identity.classCode && p.seatNo === identity.seatNo)
        );
        if (enrolledRoom) {
          return { error: `這個班級座號已加入第 ${enrolledRoom.id} 桌，請檢查班級與座號是否填正確。` };
        }
      }

      const playerName = identity
        ? `${identity.classCode}班 ${identity.teamNo != null ? `${identity.teamNo}小隊 ` : ''}${identity.seatNo}號`
        : name;

      if (room.players.some(p => p.name.toLocaleLowerCase() === playerName.toLocaleLowerCase())) {
        return { error: '這個姓名已在本桌；請回到原遊戲頁面，或確認班級與座號。' };
      }
      if (!['waiting', 'countdown'].includes(room.status)) return { error: '這桌已開始，暫時不能加入' };
      if (room.players.length >= 8) return { error: '這桌已滿（最多 8 人）' };

      if (room.status === 'countdown') {
        room.countdownEndsAt = null;
        room.status = 'waiting';
        addLog(room, '倒數期間有新同學加入，已取消開局倒數；桌長可重新開始 10 秒倒數。');
      }

      const player = {
        id: makeUuid(),
        uid: senderUid,
        clientId,
        name: playerName,
        classCode: identity?.classCode ?? null,
        seatNo: identity?.seatNo ?? null,
        teamNo: identity?.teamNo ?? null,
        score: 0,
        hand: [],
        completed: 0,
        ready: false,
        isAI: false,
        lastSeenAt: Date.now(),
        connected: true,
        pageAway: false,
        pageAwaySince: null
      };
      if (!room.hostId) room.hostId = player.id;
      room.players.push(player);
      room.expectedCount = room.players.length;
      addLog(room, `${playerName} 加入第 ${room.id} 桌。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { playerId: player.id, resumed: false } };
    }

    const player = room.players.find(p => p.id === data.player && (!p.uid || p.uid === senderUid));
    if (!player) return { error: '找不到你的玩家資料（或座位已失效）' };
    player.lastSeenAt = Date.now();
    player.connected = true;

    if (type === 'leave') {
      if (room.status === 'playing') {
        if (player.isAI) return { error: 'AI 座位不能自行離桌' };
        const humans = room.players.filter(p => !p.isAI);
        if (humans.length === 1) {
          clearAITimer(room.id);
          if (player.uid) {
            extraUpdates[`private/players/${player.uid}`] = null;
            extraUpdates[`private/presence/${room.id}/${player.uid}`] = null;
          }
          room.status = 'waiting';
          room.phase = 'draw';
          room.mode = 'classic';
          room.sessionGameNo = 0;
          room.quiz = null;
          room.players = [];
          room.hostId = null;
          room.expectedCount = 4;
          room.turn = 0;
          room.turnNo = 0;
          room.plants = [];
          room.plantDeck = [];
          room.elementDeck = [];
          room.discardPile = [];
          room.startedAt = null;
          addLog(room, `${player.name} 離桌；本局只剩 AI，已中止遊戲並清空桌次。`);
          return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true, cleared: true } };
        }
        player.connected = false;
        player.lastSeenAt = 0;
        if (room.hostId === player.id) {
          room.hostId = humans.find(p => p.id !== player.id && p.connected)?.id
            || humans.find(p => p.id !== player.id)?.id
            || null;
        }
        addLog(room, `${player.name} 暫時離開遊戲；座位保留，可用原裝置返回。${room.hostId ? `桌長交接給 ${room.players.find(p => p.id === room.hostId)?.name}。` : ''}`);
        return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true, retained: true } };
      }

      if (!['waiting', 'countdown', 'finished'].includes(room.status)) return { error: '無法離開目前桌次' };
      const wasFinished = room.status === 'finished';
      if (room.status === 'countdown') {
        room.countdownEndsAt = null;
        room.status = 'waiting';
      }
      if (player.uid) {
        extraUpdates[`private/players/${player.uid}`] = null;
        extraUpdates[`private/presence/${room.id}/${player.uid}`] = null;
      }
      room.players = room.players.filter(p => p.id !== player.id);
      if (room.hostId === player.id) room.hostId = room.players.find(p => !p.isAI)?.id || null;
      if (wasFinished) {
        room.status = 'waiting';
        room.phase = 'draw';
        room.mode = room.sessionGameNo >= 1 ? 'challenge' : 'classic';
        room.turn = 0;
        room.turnNo = 0;
        room.plants = [];
        room.plantDeck = [];
        room.elementDeck = [];
        room.discardPile = [];
        room.startedAt = null;
        for (const remaining of room.players) {
          remaining.hand = [];
          remaining.score = 0;
          remaining.completed = 0;
          remaining.ready = false;
        }
        addLog(room, '上一局已結束；本桌已回到等待狀態，可開始新一局。');
      }
      if (!room.players.some(p => !p.isAI)) {
        room.players = [];
        room.hostId = null;
        room.expectedCount = 4;
        room.sessionGameNo = 0;
        room.mode = 'classic';
        room.quiz = null;
      } else {
        room.expectedCount = Math.max(4, Math.min(room.expectedCount, room.players.length));
      }
      room.players.forEach(p => { p.ready = false; });
      addLog(
        room,
        `${player.name} 離開本桌。${
          room.hostId
            ? '桌長已交接給下一位真人玩家。'
            : room.players.length
              ? '目前沒有真人桌長；下一位加入的真人玩家會成為桌長。'
              : '本桌已清空，可重新加入。'
        }`
      );
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'ready') {
      if (room.status !== 'waiting') return { error: '遊戲已開始' };
      player.ready = Boolean(data.ready);
      addLog(room, `${player.name}${player.ready ? '已準備完成' : '取消準備'}。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'next-game') {
      if (room.status !== 'finished') return { error: '本局尚未結束' };
      if (player.id !== room.hostId) return { error: '只有桌長可以開啟下一局' };
      if (!aiFillEnabled) {
        const before = room.players.length;
        room.players = room.players.filter(p => !p.isAI);
        room.expectedCount = room.players.length;
        room.hostId = room.players.some(p => p.id === player.id) ? player.id : (room.players.find(p => !p.isAI)?.id || null);
        if (before !== room.players.length) {
          addLog(room, `教師已關閉 AI 補位；開啟下一局時已移除 ${before - room.players.length} 位 AI。`);
        }
      }
      room.status = 'waiting';
      room.phase = 'draw';
      room.mode = 'challenge';
      room.quiz = null;
      room.plants = [];
      room.plantDeck = [];
      room.elementDeck = [];
      room.discardPile = [];
      room.turn = 0;
      room.turnNo = 0;
      room.startedAt = null;
      for (const p of room.players) {
        p.hand = [];
        p.score = 0;
        p.completed = 0;
        p.ready = Boolean(p.isAI);
      }
      addLog(room, `桌長開啟第 ${room.sessionGameNo + 1} 局；${room.sessionGameNo === 1 ? '本局開始使用辨識挑戰模式。' : '本局繼續使用辨識挑戰模式。'}請玩家重新準備。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'clear-ai') {
      if (!['waiting', 'countdown'].includes(room.status)) return { error: '只能在開局前移除 AI' };
      if (player.id !== room.hostId) return { error: '只有桌長可以移除 AI 玩家' };
      if (room.status === 'countdown') {
        room.countdownEndsAt = null;
        room.status = 'waiting';
      }
      const before = room.players.length;
      room.players = room.players.filter(p => !p.isAI);
      const removed = before - room.players.length;
      room.expectedCount = room.players.length;
      addLog(room, removed ? `桌長移除了 ${removed} 位 AI 玩家。` : '目前沒有 AI 玩家需要移除。');
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'adjust-ai') {
      if (room.status !== 'waiting') return { error: '只能在等待開局時調整 AI 人數' };
      if (!aiFillEnabled) return { error: '教師端目前已關閉桌長 AI 補位功能' };
      if (player.id !== room.hostId) return { error: '只有桌長可以調整 AI 人數' };
      const delta = Number(data.delta);
      if (delta !== 1 && delta !== -1) return { error: '每次只能增減 1 位 AI 玩家' };
      if (delta > 0) {
        if (room.players.length >= 8) return { error: '本桌最多 8 人，無法再增加 AI' };
        let n = 1;
        const names = new Set(room.players.filter(p => p.isAI).map(p => p.name));
        while (names.has(`AI 玩家 ${n}`)) n++;
        room.players.push({
          id: makeUuid(),
          uid: null,
          clientId: `ai-${room.id}-${makeUuid()}`,
          name: `AI 玩家 ${n}`,
          classCode: null,
          seatNo: null,
          teamNo: null,
          score: 0,
          hand: [],
          completed: 0,
          ready: true,
          lastSeenAt: Date.now(),
          isAI: true,
          connected: true,
          pageAway: false,
          pageAwaySince: null
        });
        addLog(room, `桌長增加 1 位 AI 玩家；目前共 ${room.players.length} 人。`);
      } else {
        let aiIndex = -1;
        for (let i = room.players.length - 1; i >= 0; i--) {
          if (room.players[i].isAI) { aiIndex = i; break; }
        }
        if (aiIndex < 0) return { error: '本桌沒有可移除的 AI 玩家' };
        const [removed] = room.players.splice(aiIndex, 1);
        addLog(room, `桌長移除 ${removed.name}；目前共 ${room.players.length} 人。`);
      }
      room.expectedCount = room.players.length;
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'fill-ai') {
      if (room.status !== 'waiting') return { error: '請先取消開局倒數，再補入 AI' };
      if (!aiFillEnabled) return { error: '教師端目前已關閉桌長 AI 補位功能' };
      if (player.id !== room.hostId) return { error: '只有桌長可以補入 AI 玩家' };
      const count = Number(data.count);
      if (!Number.isInteger(count) || count < 1 || room.players.length + count > 8) {
        return { error: `AI 人數需為 1 至 ${Math.max(0, 8 - room.players.length)} 人` };
      }
      const names = new Set(room.players.filter(p => p.isAI).map(p => p.name));
      for (let i = 0; i < count; i++) {
        let n = i + 1;
        while (names.has(`AI 玩家 ${n}`)) n++;
        const name = `AI 玩家 ${n}`;
        names.add(name);
        room.players.push({
          id: makeUuid(),
          uid: null,
          clientId: `ai-${room.id}-${makeUuid()}`,
          name,
          classCode: null,
          seatNo: null,
          teamNo: null,
          score: 0,
          hand: [],
          completed: 0,
          ready: true,
          lastSeenAt: Date.now(),
          isAI: true,
          connected: true,
          pageAway: false,
          pageAwaySince: null
        });
      }
      room.expectedCount = room.players.length;
      addLog(room, `桌長補入 ${count} 位 AI 玩家；目前共 ${room.players.length} 人。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'cancel-start') {
      if (room.status !== 'countdown') return { error: '目前沒有開局倒數' };
      if (player.id !== room.hostId) return { error: '只有桌長可以取消開局倒數' };
      room.countdownEndsAt = null;
      room.status = 'waiting';
      addLog(room, `${player.name} 取消開局倒數；本桌重新開放加入。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'start') {
      if (room.status !== 'waiting') return { error: '這桌已經開始或正在倒數' };
      if (player.id !== room.hostId) return { error: '只有桌長可以開桌' };
      if (room.players.length < 4) return { error: `目前 ${room.players.length} 人；每桌至少 4 人才能開桌` };
      if (room.players.length > 8) return { error: '每桌最多 8 人' };
      const humanCount = room.players.filter(p => !p.isAI).length;
      if (humanCount === 1 && room.players.some(p => p.isAI)) {
        dealRoom(room);
        scheduleAI(room, 1000);
        addLog(room, '本桌只有一位真人玩家，其餘為 AI；已略過倒數並立即發牌。');
        return { ok: true, roomIds: [room.id], extraUpdates, data: { status: 'playing' } };
      }
      room.status = 'countdown';
      room.countdownEndsAt = Date.now() + 10000;
      addLog(room, '桌長已開始 10 秒開局倒數；倒數期間新玩家仍可加入，桌長也可取消倒數。');
      return { ok: true, roomIds: [room.id], extraUpdates, data: { status: 'countdown' } };
    }

    if (type === 'answer') {
      if (room.status !== 'playing' || room.phase !== 'quiz' || room.quiz?.status !== 'open') {
        return { error: '目前沒有開放中的辨識題' };
      }
      if (player.isAI) return { error: 'AI 會自動作答' };
      if (room.quiz.answers[player.id]) return { error: '答案已送出，不能更改' };
      const answer = String(data.answer || '');
      if (!room.quiz.options.includes(answer)) return { error: '請從本題選項中選擇植物' };
      room.quiz.answers[player.id] = answer;
      if (Object.keys(room.quiz.answers).length === room.players.length) {
        finishQuiz(room);
      }
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (room.status !== 'playing') return { error: '遊戲尚未開始或已結束' };
    if (room.players[room.turn]?.id !== player.id) return { error: '還沒輪到你' };

    if (type === 'action-discard') {
      if (room.phase !== 'action-discard') return { error: '目前沒有等待處理的功能牌' };
      const discardIndex = player.hand.indexOf(data.card);
      if (discardIndex < 0) return { error: '請選擇手牌中的一張牌棄掉' };
      const [discarded] = player.hand.splice(discardIndex, 1);
      room.discardPile.push(discarded);
      room.phase = 'play';
      addLog(room, `${player.name} 棄掉「${discarded}」；仍可繼續出牌。`);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'draw') {
      if (room.phase !== 'draw') return { error: '你已完成本回合的補牌階段' };
      if (data.skip) {
        if (room.elementDeck.length || room.discardPile.length) {
          return { error: '牌庫或棄牌堆還有牌，請選擇補牌或整手重抽' };
        }
        room.phase = 'play';
        addLog(room, `${player.name} 因元素牌庫與棄牌堆都已空，跳過補牌並直接出牌。`);
        return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
      }
      const redraw = Boolean(data.redraw);
      if (redraw) {
        const discarded = player.hand.length;
        room.discardPile.push(...player.hand);
        player.hand = [];
        const message = `${player.name} 棄掉 ${discarded} 張手牌並重抽。`;
        addLog(room, message);
        addGameEvent(room, message);
      }
      const beforeDraw = player.hand.length;
      const needed = Math.max(0, 5 - player.hand.length);
      drawCards(room, player, needed);
      if (!redraw) {
        const message = `${player.name} 補牌 ${player.hand.length - beforeDraw} 張（手牌共 ${player.hand.length} 張）。`;
        addLog(room, message);
        addGameEvent(room, message);
      }
      room.phase = 'play';
      if (player.hand.length < 5 && room.elementDeck.length === 0 && room.discardPile.length === 0) {
        addLog(room, `${player.name} 的元素牌庫與棄牌堆都已空，手牌不足 5 張；開始出牌。`);
      }
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'action') {
      if (room.phase !== 'play') return { error: '請先完成目前的步驟，再使用功能牌' };
      const index = player.hand.indexOf(data.card);
      if (index < 0 || !ALL_ACTION_CARDS.includes(data.card)) return { error: '手牌中沒有這張功能牌' };
      if (data.card === ACTION_CARDS.swap) {
        const target = room.players.find(p => p.id === data.target);
        if (!target || target.id === player.id) return { error: '請選擇另一位玩家交換手牌' };
      }
      if (data.card === ACTION_CARDS.drawDiscard) {
        if (!room.elementDeck.length && !room.discardPile.length) {
          return { error: '元素牌庫和棄牌堆都已空，這張功能牌目前無法抽牌。' };
        }
        const drawn = drawCards(room, player, 2);
        player.hand.splice(index, 1);
        room.discardPile.push(data.card);
        room.phase = 'action-discard';
        addLog(room, `${player.name} 使用「抽2張，選1張棄掉」，抽到 ${drawn} 張，請選一張手牌棄掉。`);
        return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
      }
      player.hand.splice(index, 1);
      room.discardPile.push(data.card);
      if (data.card === ACTION_CARDS.left || data.card === ACTION_CARDS.right) {
        const hands = room.players.map(p => [...p.hand]);
        const n = hands.length;
        for (let i = 0; i < n; i++) {
          const from = data.card === ACTION_CARDS.left ? (i - 1 + n) % n : (i + 1) % n;
          room.players[i].hand = hands[from];
        }
        addLog(room, `${player.name} 使用「${data.card.replace('功能牌：', '')}」，全桌同步傳遞手牌；仍由 ${player.name} 繼續出牌。`);
      } else {
        const target = room.players.find(p => p.id === data.target);
        const hand = [...player.hand];
        player.hand = [...target.hand];
        target.hand = hand;
        addLog(room, `${player.name} 使用功能牌，與 ${target.name} 交換手牌；仍由 ${player.name} 繼續出牌。`);
      }
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    if (type === 'play') {
      if (room.phase !== 'play') return { error: '請先完成回合開始的補牌階段' };
      const handIndex = player.hand.indexOf(data.element);
      if (handIndex < 0) return { error: '手牌中沒有這張元素牌' };
      const target = room.plants.find(x => x.instanceId === data.plant);
      if (!target) return { error: '植物牌已離開檯面' };
      const definition = PLANT_BY_ID[target.plantId];
      if (!definition.elements.includes(data.element)) return { error: '這個元素不屬於該植物的牌面需求' };
      if (target.placed.some(x => x.element === data.element)) return { error: '這張元素已放到植物牌上' };
      player.hand.splice(handIndex, 1);
      const beforeLogLen = room.log.length;
      resolvePlacement(room, player, target, data.element);
      const completionMsg = room.log.slice(beforeLogLen).find(item => /湊齊/.test(item.message))?.message || null;
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true, completionMsg } };
    }

    if (type === 'move-element') {
      if (room.phase !== 'play') return { error: '請先完成回合開始的補牌階段' };
      const source = room.plants.find(x => x.instanceId === data.sourcePlant);
      const target = room.plants.find(x => x.instanceId === data.targetPlant);
      const element = String(data.element || '');
      if (!source || !target) return { error: '來源或目標植物牌已離開檯面' };
      if (source.instanceId === target.instanceId) return { error: '請選擇另一張植物牌作為目標' };
      if (room.mode === 'challenge') {
        if (!source.placed.some(x => x.element === element && x.playerId === player.id)) {
          return { error: '只能移動自己放置的元素牌' };
        }
      } else {
        if (source.ownerId !== player.id) return { error: '只能移動自己植物牌上的元素' };
        if (target.ownerId === player.id) return { error: '元素只能移到其他玩家的植物牌上' };
      }
      const sourceIndex = source.placed.findIndex(x => x.element === element);
      if (sourceIndex < 0) return { error: '自己的植物牌上沒有這張元素' };
      const definition = PLANT_BY_ID[target.plantId];
      if (!definition?.elements.includes(element)) return { error: '目標植物不需要這個元素' };
      if (target.placed.some(x => x.element === element)) return { error: '目標植物上已經有這個元素' };
      source.placed.splice(sourceIndex, 1);
      const beforeLogLen = room.log.length;
      resolvePlacement(room, player, target, element);
      const completionMsg = room.log.slice(beforeLogLen).find(item => /湊齊/.test(item.message))?.message || null;
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true, completionMsg } };
    }

    if (type === 'finish-turn') {
      if (room.phase !== 'play') return { error: '請先完成回合開始的補牌階段' };
      const next = (room.turn + 1) % room.players.length;
      beginTurn(room, next);
      scheduleAI(room, 800);
      return { ok: true, roomIds: [room.id], extraUpdates, data: { ok: true } };
    }

    return { error: '未知的遊戲指令' };
  }

  function handleTeacherAdminCommand(type, payload = {}) {
    if (type === 'ai-fill') {
      aiFillEnabled = Boolean(payload.enabled);
      let removed = 0;
      const affected = [];
      if (!aiFillEnabled) {
        for (const room of rooms.values()) {
          if (['waiting', 'countdown'].includes(room.status) && room.players.some(p => p.isAI)) {
            if (room.status === 'countdown') {
              room.countdownEndsAt = null;
              room.status = 'waiting';
            }
            const before = room.players.length;
            room.players = room.players.filter(p => !p.isAI);
            removed += before - room.players.length;
            room.expectedCount = room.players.length;
            addLog(room, '教師已關閉 AI 補位；已移除本桌等待中的 AI 玩家。');
            affected.push(room.id);
          }
        }
      }
      return { ok: true, roomIds: ROOM_IDS, extraUpdates: {}, data: { ok: true, aiFillEnabled, removed } };
    }

    if (type === 'clear-records') {
      if ([...rooms.values()].some(room => room.status === 'playing' || room.status === 'countdown')) {
        return { error: '仍有遊戲進行中或正在倒數；請等本班遊戲結束後再清除。' };
      }
      for (const room of rooms.values()) {
        clearAITimer(room.id);
        Object.assign(room, freshRoom(room.id));
      }
      return {
        ok: true,
        roomIds: ROOM_IDS,
        extraUpdates: {
          'private/players': null,
          'private/presence': null,
          'commands': null,
          'responses': null
        },
        data: { ok: true }
      };
    }

    return { error: '未知的教師管理指令' };
  }

  function stopLeaderListeners() {
    leaderReady = false;
    if (heartbeatInterval) { clearInterval(heartbeatInterval); heartbeatInterval = null; }
    if (watchdogInterval) { clearInterval(watchdogInterval); watchdogInterval = null; }
    if (unsubCommands) { unsubCommands(); unsubCommands = null; }
    if (unsubAdminCommands) { unsubAdminCommands(); unsubAdminCommands = null; }
    if (unsubPresence) { unsubPresence(); unsubPresence = null; }
    for (const id of ROOM_IDS) clearAITimer(id);
    processingCmds.clear();
    processingAdminCmds.clear();
  }

  function startLeaderListeners() {
    notifyStatus('leader', '本頁擔任遊戲主機裁判（四桌即時運作中）');

    heartbeatInterval = setInterval(() => {
      if (!isLeader || stopped) return;
      update(activeRef, { tabId, heartbeatAt: Date.now() }).catch(() => {});
    }, HEARTBEAT_MS);

    watchdogInterval = setInterval(() => {
      if (!isLeader || !leaderReady || stopped) return;
      enqueue(async () => {
        const now = Date.now();
        const changedRooms = [];
        for (const room of rooms.values()) {
          if (room.status === 'countdown' && room.countdownEndsAt && now >= room.countdownEndsAt) {
            if (room.players.length >= 4 && room.players.length <= 8) {
              dealRoom(room);
              scheduleAI(room, 1000);
            } else {
              room.countdownEndsAt = null;
              room.status = 'waiting';
            }
            changedRooms.push(room.id);
          } else if (room.status === 'playing' && room.phase === 'quiz' && room.quiz?.status === 'open' && room.quiz.endsAt && now >= room.quiz.endsAt) {
            finishQuiz(room);
            changedRooms.push(room.id);
          } else if (room.status === 'playing' && room.phase !== 'quiz' && room.players[room.turn]?.isAI && !aiTimers.has(room.id)) {
            scheduleAI(room, 700);
          }
        }
        if (changedRooms.length) {
          await persistState(changedRooms);
        }
      });
    }, 1000);

    // Load saved authoritative state, then attach listeners
    enqueue(async () => {
      const snap = await get(ref(db, 'teacher/engineState'));
      const saved = snap.val();
      if (saved && typeof saved === 'object') {
        aiFillEnabled = Boolean(saved.aiFillEnabled);
        for (const id of ROOM_IDS) {
          rooms.set(id, normalizeRoom(id, saved.rooms?.[id]));
        }
      } else {
        aiFillEnabled = false;
        for (const id of ROOM_IDS) rooms.set(id, freshRoom(id));
      }
      leaderReady = true;
      await persistState(ROOM_IDS);

      for (const room of rooms.values()) {
        if (room.status === 'playing' && room.phase !== 'quiz' && room.players[room.turn]?.isAI) {
          scheduleAI(room, 800);
        }
      }

      if (!isLeader || stopped) return;

      // Listen to student commands
      unsubCommands = onValue(ref(db, 'commands'), snapshot => {
        if (!isLeader || stopped) return;
        const all = snapshot.val();
        if (!all || typeof all !== 'object') return;
        const batch = [];
        for (const [uid, userCmds] of Object.entries(all)) {
          if (!userCmds || typeof userCmds !== 'object') continue;
          for (const [cmdId, cmd] of Object.entries(userCmds)) {
            const key = `${uid}/${cmdId}`;
            if (processingCmds.has(key)) continue;
            processingCmds.add(key);
            batch.push({ uid, cmdId, cmd, createdAt: Number(cmd?.createdAt) || 0, key });
          }
        }
        batch.sort((a, b) => a.createdAt - b.createdAt);
        for (const item of batch) {
          enqueue(async () => {
            if (!isLeader || stopped) return;
            const result = handleStudentCommand(item.uid, item.cmd);
            const responsePayload = sanitizeForRtdb({
              ok: Boolean(result.ok),
              data: result.data || null,
              error: result.error || null,
              at: Date.now()
            });
            const extra = {
              ...(result.extraUpdates || {}),
              [`commands/${item.uid}/${item.cmdId}`]: null,
              [`responses/${item.uid}/${item.cmdId}`]: responsePayload
            };
            if (result.ok) {
              await persistState(result.roomIds || ROOM_IDS, extra);
            } else {
              await update(ref(db), extra);
            }
            processingCmds.delete(item.key);
          });
        }
      });

      // Listen to cross-tab teacher admin commands
      unsubAdminCommands = onValue(ref(db, 'teacher/adminCommands'), snapshot => {
        if (!isLeader || stopped) return;
        const all = snapshot.val();
        if (!all || typeof all !== 'object') return;
        for (const [cmdId, cmd] of Object.entries(all)) {
          if (processingAdminCmds.has(cmdId)) continue;
          processingAdminCmds.add(cmdId);
          enqueue(async () => {
            if (!isLeader || stopped) return;
            const result = handleTeacherAdminCommand(cmd?.type, cmd?.payload);
            const extra = {
              ...(result.extraUpdates || {}),
              [`teacher/adminCommands/${cmdId}`]: null,
              [`teacher/adminResponses/${cmdId}`]: sanitizeForRtdb({
                ok: Boolean(result.ok),
                data: result.data || null,
                error: result.error || null,
                at: Date.now()
              })
            };
            if (result.ok) {
              await persistState(result.roomIds || ROOM_IDS, extra);
            } else {
              await update(ref(db), extra);
            }
            processingAdminCmds.delete(cmdId);
          });
        }
      });

      // Listen to student presence (online / pageAway)
      unsubPresence = onValue(ref(db, 'private/presence'), snapshot => {
        if (!isLeader || stopped) return;
        const presByRoom = snapshot.val() || {};
        enqueue(async () => {
          if (!isLeader || stopped) return;
          const changedRoomIds = [];
          for (const room of rooms.values()) {
            const roomPres = presByRoom[room.id] || {};
            let roomChanged = false;
            for (const p of room.players) {
              if (p.isAI || !p.uid) continue;
              const entry = roomPres[p.uid];
              if (!entry) continue;
              const nextOnline = entry.online !== false;
              const nextAway = Boolean(entry.pageAway);
              const nextAwaySince = nextAway ? (Number(entry.pageAwaySince) || p.pageAwaySince || Date.now()) : null;
              if (p.connected !== nextOnline || p.pageAway !== nextAway || p.pageAwaySince !== nextAwaySince) {
                p.connected = nextOnline;
                p.pageAway = nextAway;
                p.pageAwaySince = nextAwaySince;
                p.lastSeenAt = Date.now();
                roomChanged = true;
              }
            }
            if (roomChanged) changedRoomIds.push(room.id);
          }
          if (changedRoomIds.length) {
            await persistState(changedRoomIds);
          }
        });
      });
    });
  }

  async function tryAcquireLock() {
    if (stopped || isLeader) return;
    try {
      const result = await runTransaction(activeRef, current => {
        const now = Date.now();
        if (!current || current.tabId === tabId || (now - Number(current.heartbeatAt || 0)) > STALE_LOCK_MS) {
          return { tabId, heartbeatAt: now };
        }
        return undefined; // abort transaction
      });
      if (result.committed && result.snapshot.val()?.tabId === tabId) {
        isLeader = true;
        onDisconnect(activeRef).remove().catch(() => {});
        startLeaderListeners();
      } else {
        notifyStatus('standby', '備援待命中（另一個教師分頁正在擔任裁判）');
      }
    } catch (err) {
      console.error('[Referee Lock Error]', err);
      notifyStatus('error', `裁判主機權限錯誤：${err.message}`);
    }
  }

  unsubActive = onValue(activeRef, snapshot => {
    if (stopped) return;
    const val = snapshot.val();
    const now = Date.now();
    if (isLeader) {
      if (!val || val.tabId !== tabId) {
        isLeader = false;
        stopLeaderListeners();
        notifyStatus('standby', '已切換至備援模式（另一分頁接手裁判）');
      }
      return;
    }
    if (!val || (now - Number(val.heartbeatAt || 0)) > STALE_LOCK_MS) {
      tryAcquireLock();
    } else {
      notifyStatus('standby', '備援待命中（另一個教師分頁正在擔任裁判）');
    }
  });

  lockCheckInterval = setInterval(() => {
    if (!stopped && !isLeader) tryAcquireLock();
  }, 6000);

  tryAcquireLock();

  async function sendTeacherCommand(type, payload = {}) {
    if (isLeader && leaderReady) {
      return new Promise((resolve, reject) => {
        enqueue(async () => {
          const result = handleTeacherAdminCommand(type, payload);
          if (!result.ok) {
            reject(new Error(result.error || '執行失敗'));
            return;
          }
          await persistState(result.roomIds || ROOM_IDS, result.extraUpdates || {});
          resolve(result.data);
        });
      });
    }

    // Standby tab: send via teacher/adminCommands to the active leader tab
    const cmdRef = push(ref(db, 'teacher/adminCommands'));
    const cmdId = cmdRef.key;
    const respRef = ref(db, `teacher/adminResponses/${cmdId}`);
    await set(cmdRef, sanitizeForRtdb({ type, payload, createdAt: Date.now() }));

    return new Promise((resolve, reject) => {
      let unsub = null;
      const timer = setTimeout(() => {
        if (unsub) unsub();
        remove(cmdRef).catch(() => {});
        reject(new Error('裁判分頁未回應，請稍後再試或重新整理頁面。'));
      }, 8000);

      unsub = onValue(respRef, snap => {
        const val = snap.val();
        if (!val) return;
        clearTimeout(timer);
        if (unsub) unsub();
        remove(respRef).catch(() => {});
        if (val.ok) resolve(val.data);
        else reject(new Error(val.error || '執行失敗'));
      });
    });
  }

  async function stop() {
    stopped = true;
    if (lockCheckInterval) { clearInterval(lockCheckInterval); lockCheckInterval = null; }
    if (unsubActive) { unsubActive(); unsubActive = null; }
    const wasLeader = isLeader;
    isLeader = false;
    stopLeaderListeners();
    if (wasLeader) {
      try {
        await runTransaction(activeRef, current => (current?.tabId === tabId ? null : current));
      } catch {}
    }
  }

  return {
    stop,
    isLeader: () => isLeader,
    sendTeacherCommand
  };
}

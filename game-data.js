export const API_VERSION = 3;

export const PLANTS = [
  { id:'oleander', name:'夾竹桃', score:10, image:'01夾竹桃.JPG', parts:['全株'], elements:['全株','嘔吐','腹部抽筋','暈眩','昏睡','瞳孔放大','瀉血','痙攣','呼吸系統麻痺','死亡'] },
  { id:'pothos', name:'黃金葛', score:4, image:'02黃金葛.JPG', parts:['汁液'], elements:['汁液','皮膚過敏','嘴唇紅腫','腹瀉'] },
  { id:'allamanda', name:'軟枝黃蟬', score:7, image:'03軟枝黃蟬.JPG', parts:['全株'], elements:['全株','嘔吐','腹瀉','高燒','噁心','嘴唇紅腫','皮膚過敏'] },
  { id:'amaryllis', name:'孤挺花', score:4, image:'04孤挺花.JPG', parts:['鱗莖'], elements:['鱗莖','嘔吐','昏睡','腹瀉'] },
  { id:'alocasia', name:'姑婆芋', score:4, image:'05姑婆芋.JPG', parts:['汁液','塊莖'], elements:['汁液','塊莖','口部、喉部、胃部灼痛','眼睛劇痛'] },
  { id:'ageratum', name:'藿香薊', score:3, image:'06藿香薊.JPG', parts:['全株'], elements:['全株','小腸充血急性腸黏膜血管鬱積','皮膚及尿液出現特異刺鼻味'] },
  { id:'poinsettia', name:'聖誕紅', score:5, image:'07聖誕紅.JPG', parts:['全株'], elements:['全株','喉嚨灼痛','嘔吐','腹瀉','皮膚過敏'] },
  { id:'abrus', name:'雞母珠', score:6, image:'08雞母珠.JPG', parts:['種子'], elements:['種子','噁心','腹瀉','腹痛','脈搏加速','死亡'] },
  { id:'delonix', name:'鳳凰木', score:7, image:'09鳳凰木.JPG', parts:['花','種子'], elements:['花','種子','暈眩','流口水','腹脹','腹痛','腹瀉'] },
  { id:'brugmansia', name:'大花曼陀羅', score:9, image:'10大花曼陀羅.JPG', parts:['全株','花','種子'], elements:['全株','花','種子','瞳孔放大','口部乾燥灼熱','吞嚥困難','手腳發冷','肌肉麻痺','呼吸系統麻痺'] },
  { id:'ampelopsis', name:'漢氏山葡萄', score:4, image:'11漢氏山葡萄.JPG', parts:['果實'], elements:['果實','嘔吐','腹痛','腹瀉'] },
  { id:'cerbera', name:'海檬果', score:10, image:'12海檬果.JPG', parts:['全株','果實','果仁'], elements:['全株','果實','果仁','嘔吐','腹痛','腹瀉','手腳麻木','血壓下降','呼吸困難','心跳停止'] }
];

export const PLANT_BY_ID = Object.fromEntries(
  PLANTS.map(p => [p.id, { ...p, symptoms: p.elements.filter(x => !p.parts.includes(x)) }])
);

export const ELEMENT_POOL = PLANTS.flatMap(p => p.elements);

export const ACTION_CARDS = {
  left: '功能牌：全員向左傳手牌',
  right: '功能牌：全員向右傳手牌',
  swap: '功能牌：選一位玩家交換手牌',
  drawDiscard: '功能牌：抽2張，選1張棄掉'
};

export const ALL_ACTION_CARDS = Object.values(ACTION_CARDS);

export function asArray(value) {
  if (Array.isArray(value)) return value.filter(v => v !== undefined && v !== null);
  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort((a, b) => Number(a) - Number(b))
      .map(k => value[k])
      .filter(v => v !== undefined && v !== null);
  }
  return [];
}

export function sanitizeForRtdb(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(item => sanitizeForRtdb(item));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = sanitizeForRtdb(v);
  }
  return out;
}

export function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function makeUuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

// Convert arbitrary clientId into a Firebase RTDB-safe key (no . # $ [ ] /)
export function safeKey(raw) {
  return String(raw || '').replace(/[.#$\[\]\/]/g, '_').slice(0, 120);
}

export function getBasePathUrl() {
  return new URL('./', location.href).href.replace(/\/+$/, '');
}

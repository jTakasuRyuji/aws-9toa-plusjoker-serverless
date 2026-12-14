'use strict';
/**
 * ローカード捨てちゃったポーカー（aws-9toa-plusjoker-serverless）ゲーム状態遷移。
 * ヘッズアップ（2人）専用。状態はプレーンオブジェクトで DynamoDB にそのまま保存する。
 *
 * 進行: WAITING（ルール同意形成）→ BET1（場0枚）→ BET2（場4枚）→ BET3（場5枚）
 * ルーム作成時にホストがジョーカーあり（25枚）/なし（24枚）を選択する。
 * 開始前に双方がルールへ同意する（同意状態はサーバ管理。CPU戦は
 * CPUが同意済み扱いで、ホストの同意のみで開始）。雀荘サーバレスの方式を踏襲。
 *       → HAND_END（次のハンドへ）/ GAME_END（どちらかチップ0）
 * ストラクチャー（2026-12-14 本人決定）: 初期スタック50枚（=25BB）、
 * ブラインドSB1/BB2から開始し、1周（ヘッズアップなので2ハンド）ごとに上昇。
 * ヘッズアップ標準でボタン=SB。場が出る前のアクションはSBから、場が出た後はBBから。
 * ベット/レイズの最小額はBB単位（ノーリミット、オールイン可）。
 * オールインでこれ以上ベットが成立しない場合は残りの場を一気に開いてショーダウン。
 * 21ハンド目以降はオールイン対決: 双方自動オールインで場を全て開いて
 * ショーダウンする（ベットアクションなし）。スプリットで決着しなければ繰り返す。
 * これにより決着上限が構造的に保証される。
 */
const ALL_IN_SHOWDOWN_FROM = 21; // このハンド数以降はオールイン対決
const crypto = require('crypto');
const { buildDeck, evaluate7Brute, computePayouts } = require('./hand');
const cpu = require('./cpu');

const INITIAL_CHIPS = 50; // 25BB設計
// ブラインド上昇表（SB/BB）。1周=2ハンドごとに次のレベルへ。表の先はフィボナッチ継続。
const BLIND_LEVELS = [[1, 2], [2, 4], [3, 6], [5, 10], [8, 16], [13, 26]];

function blindsForHand(handNumber) {
  const level = Math.floor((handNumber - 1) / 2);
  if (level < BLIND_LEVELS.length) {
    const [sb, bb] = BLIND_LEVELS[level];
    return { sb, bb, level: level + 1 };
  }
  // SBはフィボナッチ数列（1,2,3,5,8,13,21,...）、BBはその2倍
  let a = 1; let b = 2;
  for (let i = 1; i <= level; i++) { const next = a + b; a = b; b = next; }
  return { sb: a, bb: a * 2, level: level + 1 };
}
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 紛らわしい I,O,0,1 を除外

function err(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function generateGameId(rng = Math.random) {
  let id = '';
  for (let i = 0; i < 8; i++) id += ID_CHARS[Math.floor(rng() * ID_CHARS.length)];
  return id;
}

function shuffledDeck(rng, withJoker = true) {
  const deck = buildDeck(withJoker);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function log(room, entry) {
  room.history.push({ seq: room.history.length + 1, hand: room.handNumber, ...entry });
}

function newPlayer({ name, token, isCpu }) {
  return {
    name, token, isCpu: !!isCpu, joined: !!isCpu, agreed: !!isCpu,
    chips: INITIAL_CHIPS, hand: [], folded: false, allIn: false,
    bet: 0, committed: 0, acted: false,
  };
}

/**
 * ルーム作成。joker=true なら25枚、false なら24枚（ジョーカーなし）。
 * 作成直後は WAITING（ルール同意形成）。mode='cpu' はCPUが同意済み扱いで
 * ホストの同意のみで開始、mode='human' は招待相手の参加（先着1名）と
 * 双方の同意で開始する。
 * deck / dealerIdx / rng はテスト用注入。
 */
function createRoom({
  roomId, creatorName, creatorToken, mode = 'human', difficulty = 'medium', joker = true,
  now, ttlDays = 365, rng = Math.random, deck = null, dealerIdx = null, cpuSamples = null,
}) {
  if (!cpu.DIFFICULTY[difficulty]) throw err('難易度が不正です');
  const room = {
    roomId,
    mode,
    difficulty,
    joker: !!joker,
    status: 'WAITING',
    version: 1,
    createdAt: now,
    ttl: now + ttlDays * 86400,
    players: [
      { ...newPlayer({ name: creatorName || 'プレイヤー1', token: creatorToken }), joined: true },
      newPlayer({
        name: mode === 'cpu' ? `CPU（${cpu.DIFFICULTY[difficulty].label}）` : 'プレイヤー2',
        token: mode === 'cpu' ? `cpu-${crypto.randomBytes(12).toString('base64url')}` : null,
        isCpu: mode === 'cpu',
      }),
    ],
    dealerIdx: dealerIdx !== null ? dealerIdx : Math.floor(rng() * 2),
    handNumber: 0,
    board: [],       // 公開済みの場札
    boardFull: [],   // 場札5枚（未公開分含む。ビューには出さない）
    deck: [],        // 残り山札（ビューには出さない）
    currentBet: 0,
    blinds: { sb: 1, bb: 2, level: 1 },
    allInShowdown: false,
    turn: null,
    result: null,    // 直近ハンドの結果
    nextReady: [false, false],
    history: [],
    _testDeck: deck, // テスト注入用（本番はnull。ビューには出さない）
    cpuSamples,
  };
  log(room, {
    type: 'room',
    message: `${mode === 'cpu' ? 'CPU対戦' : '対戦'}ルームを作成（${room.joker ? '25枚・ジョーカーあり' : '24枚・ジョーカーなし'}、ルール同意待ち）`,
  });
  return room;
}

function joinRoom(room, { name, token }, rng = Math.random) {
  if (room.mode !== 'human') throw err('このルームはCPU対戦です', 409);
  if (room.players[1].joined) throw err('このルームは満席です（先着1名で締め切り）', 409);
  room.players[1].joined = true;
  room.players[1].name = name ? String(name).slice(0, 20) : 'プレイヤー2';
  room.players[1].token = token;
  log(room, { type: 'join', player: 1, message: `${room.players[1].name} が参加` });
  maybeStart(room, rng);
}

/** ルール同意。双方が参加済みかつ同意済みになった時点で第1ハンド開始 */
function agreeRoom(room, idx, rng = Math.random) {
  if (room.status !== 'WAITING') return room; // 開始後は冪等
  if (!room.players[idx].joined) throw err('先に参加してください', 409);
  if (!room.players[idx].agreed) {
    room.players[idx].agreed = true;
    log(room, { type: 'agree', player: idx, message: `${room.players[idx].name} がルールに同意` });
  }
  maybeStart(room, rng);
  return room;
}

function maybeStart(room, rng = Math.random) {
  if (room.status !== 'WAITING') return;
  if (!room.players.every((p) => p.joined && p.agreed)) return;
  log(room, { type: 'start', message: '双方同意で対戦開始' });
  startHand(room, rng);
}

function potOf(room) {
  return room.players.reduce((s, p) => s + p.committed, 0);
}

function startHand(room, rng = Math.random) {
  // 脱落判定: ハンド開始時点でチップ0なら終了
  const alive = room.players.map((p) => p.chips > 0);
  if (!alive[0] || !alive[1]) {
    room.status = 'GAME_END';
    room.turn = null;
    log(room, { type: 'game_end', message: `${room.players[alive[0] ? 0 : 1].name} の優勝` });
    return;
  }
  room.handNumber += 1;
  room.allInShowdown = room.handNumber >= ALL_IN_SHOWDOWN_FROM;
  room.result = null;
  room.nextReady = [false, false];
  room.blinds = blindsForHand(room.handNumber);
  const deck = room._testDeck ? [...room._testDeck] : shuffledDeck(rng, room.joker);
  room._testDeck = null;
  for (const p of room.players) {
    p.hand = [deck.pop(), deck.pop()];
    p.folded = false;
    p.allIn = false;
    p.bet = 0;
    p.committed = 0;
    p.acted = false;
  }
  room.boardFull = [deck.pop(), deck.pop(), deck.pop(), deck.pop(), deck.pop()];
  room.deck = deck;
  if (room.allInShowdown) {
    for (const p of room.players) {
      p.bet = p.chips;
      p.committed = p.chips;
      p.chips = 0;
      p.allIn = true;
      p.acted = true;
    }
    room.board = [];
    room.currentBet = Math.max(room.players[0].bet, room.players[1].bet);
    room.status = 'BET3';
    room.turn = null;
    log(room, {
      type: 'all_in_showdown',
      message: `第${room.handNumber}ハンド: オールイン対決（双方自動オールイン）`,
    });
    revealBoard(room, 5);
    showdown(room);
    return;
  }
  // ブラインド: ボタン=SB、相手=BB。スタック不足なら全額オールインで投稿
  const sbIdx = room.dealerIdx;
  const bbIdx = 1 - room.dealerIdx;
  for (const [idx, blind] of [[sbIdx, room.blinds.sb], [bbIdx, room.blinds.bb]]) {
    const p = room.players[idx];
    const posted = Math.min(blind, p.chips);
    p.chips -= posted;
    p.bet += posted;
    p.committed += posted;
    if (p.chips === 0) p.allIn = true;
  }
  room.board = [];
  room.currentBet = Math.max(room.players[0].bet, room.players[1].bet);
  room.status = 'BET1';
  room.turn = sbIdx; // 場が出る前はSB（ボタン）から
  log(room, {
    type: 'hand_start',
    message: `第${room.handNumber}ハンド開始（ブラインド ${room.blinds.sb}/${room.blinds.bb}、ボタン: ${room.players[sbIdx].name}）`,
  });
  advance(room, rng);
}

/** 現在の手番プレイヤーが取れる行動一覧 */
function legalActions(room, idx) {
  if (room.turn !== idx || !['BET1', 'BET2', 'BET3'].includes(room.status)) return [];
  const p = room.players[idx];
  if (p.folded || p.allIn) return [];
  const toCall = room.currentBet - p.bet;
  const actions = [{ action: 'fold' }];
  if (toCall === 0) actions.push({ action: 'check' });
  else actions.push({ action: 'call', amount: Math.min(toCall, p.chips) });
  // ベット/レイズ: 最小額はBB単位（ベットはBB以上、レイズは現在額+BB以上）。
  // スタックが足りない場合のオールイン（最小額未満）も許可する。
  const minTotal = room.currentBet === 0 ? room.blinds.bb : room.currentBet + room.blinds.bb;
  const maxTotal = p.bet + p.chips;
  if (maxTotal > room.currentBet && p.chips > toCall) {
    actions.push({
      action: room.currentBet === 0 ? 'bet' : 'raise',
      minAmount: Math.min(minTotal, maxTotal), maxAmount: maxTotal,
    });
  }
  return actions;
}

function applyAction(room, idx, { action, amount }, rng = Math.random) {
  if (!['BET1', 'BET2', 'BET3'].includes(room.status)) throw err('現在アクションできません');
  if (room.turn !== idx) throw err('あなたの手番ではありません');
  const p = room.players[idx];
  const opp = room.players[1 - idx];
  const toCall = room.currentBet - p.bet;
  let message;

  const pay = (n) => {
    p.chips -= n;
    p.bet += n;
    p.committed += n;
    if (p.chips === 0) p.allIn = true;
  };

  switch (action) {
    case 'fold':
      p.folded = true;
      message = `${p.name} フォールド`;
      break;
    case 'check':
      if (toCall !== 0) throw err('ベットに直面しているためチェックできません');
      message = `${p.name} チェック`;
      break;
    case 'call': {
      if (toCall <= 0) throw err('コールするベットがありません');
      const n = Math.min(toCall, p.chips);
      pay(n);
      message = `${p.name} コール（${n}枚${p.allIn ? '・オールイン' : ''}）`;
      break;
    }
    case 'bet':
    case 'raise': {
      if (action === 'bet' && room.currentBet !== 0) throw err('既にベットがあるためレイズしてください');
      if (action === 'raise' && room.currentBet === 0) throw err('ベットがないためベットしてください');
      const total = Number(amount);
      if (!Number.isInteger(total)) throw err('ベット額が不正です');
      const minTotal = room.currentBet === 0 ? room.blinds.bb : room.currentBet + room.blinds.bb;
      const isAllIn = total === p.bet + p.chips;
      if (total <= room.currentBet) throw err('現在のベット額より上げる必要があります');
      if (total < minTotal && !isAllIn) {
        throw err(`最低${minTotal}枚まで上げる必要があります（BB単位。オールインは除く）`);
      }
      if (total > p.bet + p.chips) throw err('チップが足りません');
      pay(total - p.bet);
      room.currentBet = total;
      opp.acted = false; // 相手は再度応答が必要
      message = `${p.name} ${action === 'bet' ? 'ベット' : 'レイズ'}（合計${total}枚${p.allIn ? '・オールイン' : ''}）`;
      break;
    }
    default:
      throw err('不正なアクションです');
  }
  p.acted = true;
  log(room, {
    type: 'action', player: idx, action,
    // amount: undefined を入れると DynamoDB 保存時に marshall エラーになるため、
    // ベット/レイズ以外ではキー自体を持たせない
    ...(action === 'bet' || action === 'raise' ? { amount: Number(amount) } : {}),
    pot: potOf(room), message,
  });
  advance(room, rng);
}

/** ラウンド完了判定とフェーズ進行、CPUの自動行動 */
function advance(room, rng = Math.random) {
  for (;;) {
    if (!['BET1', 'BET2', 'BET3'].includes(room.status)) return;
    const [a, b] = room.players;

    if (a.folded || b.folded) {
      finishByFold(room);
      return;
    }
    // 片方がオールインで相手が既に同額まで出している場合は即ショーダウン
    // （ブラインドでオールインした場合も含む。未コールのベットがある時だけ相手が応答する）
    const allInSettled = (a.allIn && (b.allIn || b.bet === room.currentBet))
      || (b.allIn && a.bet === room.currentBet);
    if (allInSettled) {
      revealBoard(room, 5);
      showdown(room);
      return;
    }
    const settled = (p) => p.folded || p.allIn || (p.acted && p.bet === room.currentBet);
    const roundDone = settled(a) && settled(b)
      && (a.acted || a.allIn) && (b.acted || b.allIn)
      && !(room.currentBet > 0 && !a.acted && !a.allIn)
      && !(room.currentBet > 0 && !b.acted && !b.allIn);
    // 誰もまだ行動していないラウンド開始直後は完了扱いしない
    const nobodyActed = !a.acted && !b.acted && !a.allIn && !b.allIn;

    if (roundDone && !nobodyActed) {
      if (a.allIn || b.allIn) {
        // これ以上ベットが成立しない → 残りの場を開いてショーダウン
        revealBoard(room, 5);
        showdown(room);
        return;
      }
      if (room.status === 'BET1') {
        revealBoard(room, 4);
        startRound(room, 'BET2');
      } else if (room.status === 'BET2') {
        revealBoard(room, 5);
        startRound(room, 'BET3');
      } else {
        showdown(room);
        return;
      }
      continue;
    }

    // 次の手番を決める
    const canAct = (p) => !p.folded && !p.allIn && !(p.acted && p.bet === room.currentBet);
    if (!canAct(room.players[room.turn])) {
      const other = 1 - room.turn;
      if (canAct(room.players[other])) room.turn = other;
      else if (!nobodyActed) {
        // 両者行動不能（全員オールイン等）→ ショーダウンへ
        revealBoard(room, 5);
        showdown(room);
        return;
      }
    }
    const turnPlayer = room.players[room.turn];
    if (turnPlayer.isCpu) {
      cpuAct(room, rng);
      continue;
    }
    return; // 人間の手番で停止
  }
}

function startRound(room, status) {
  room.status = status;
  room.currentBet = 0;
  for (const p of room.players) { p.bet = 0; p.acted = false; }
  room.turn = 1 - room.dealerIdx; // 場が出た後はBB（非ボタン）から
  log(room, { type: 'round', message: `場に${room.board.length}枚公開（ポット${potOf(room)}枚）` });
}

function revealBoard(room, count) {
  room.board = room.boardFull.slice(0, count);
}

function cpuAct(room, rng) {
  const idx = room.turn;
  const p = room.players[idx];
  const choice = cpu.chooseAction({
    hole: p.hand,
    board: room.board,
    pot: potOf(room),
    toCall: room.currentBet - p.bet,
    stack: p.chips,
    myBet: p.bet,
    currentBet: room.currentBet,
    minRaise: room.blinds.bb,
    joker: room.joker,
  }, { missRate: cpu.DIFFICULTY[room.difficulty].missRate, rng, samples: room.cpuSamples || undefined });
  // CPUの勝率・見逃しは履歴に残す（デバッグ・振り返り用。ビューでは相手に見せない）
  log(room, {
    type: 'cpu_think', player: idx,
    equity: Math.round(choice.equity * 1000) / 1000, missed: choice.missed,
    message: `CPU思考（勝率${Math.round(choice.equity * 100)}%${choice.missed ? '・見逃し' : ''}）`,
  });
  applyAction(room, idx, { action: choice.action, amount: choice.amount }, rng);
}

function finishByFold(room) {
  const winner = room.players[0].folded ? 1 : 0;
  const { payouts, pots } = computePayouts({
    committed: room.players.map((p) => p.committed),
    folded: room.players.map((p) => p.folded),
    evals: [null, null],
    winnersOverride: [winner],
    dealerIdx: room.dealerIdx,
  });
  settle(room, {
    showdown: false, winners: [winner], payouts, pots,
    hands: [null, null],
    message: `${room.players[winner].name} がフォールド勝ち（${payouts[winner]}枚獲得）`,
  });
}

function showdown(room) {
  revealBoard(room, 5);
  const evals = room.players.map((p) => evaluate7Brute([...p.hand, ...room.board]));
  const { payouts, pots } = computePayouts({
    committed: room.players.map((p) => p.committed),
    folded: room.players.map((p) => p.folded),
    evals,
    dealerIdx: room.dealerIdx,
  });
  const winners = [...new Set(pots.filter((pot) => !pot.refund).flatMap((pot) => pot.winners))];
  const names = room.players.map((p, i) => `${p.name}: ${evals[i].name}`).join(' / ');
  settle(room, {
    showdown: true, winners, payouts, pots,
    hands: evals.map((ev, i) => ({
      cards: room.players[i].hand, name: ev.name, category: ev.category, best5: ev.best5,
    })),
    message: `ショーダウン（${names}）→ ${winners.map((w) => room.players[w].name).join('・')} が獲得`,
  });
}

function settle(room, result) {
  room.players.forEach((p, i) => {
    p.chips += result.payouts[i];
    p.bet = 0;
    p.committed = 0;
  });
  room.currentBet = 0;
  room.result = {
    hand: room.handNumber, board: [...room.board],
    allInShowdown: !!room.allInShowdown, ...result,
  };
  room.turn = null;
  log(room, { type: 'result', message: result.message });
  const broke = room.players.some((p) => p.chips === 0);
  room.status = broke ? 'GAME_END' : 'HAND_END';
  if (broke) {
    const winner = room.players[0].chips > 0 ? 0 : 1;
    room.result.gameWinner = winner;
    log(room, { type: 'game_end', message: `${room.players[winner].name} の優勝（チップ総取り）` });
  }
}

/**
 * 連戦（次のハンド）。人間同士は双方OKで開始、CPU戦は即開始。
 * GAME_END からの連戦はチップを初期化して新しい対戦にする。
 */
function nextHand(room, idx, rng = Math.random) {
  if (!['HAND_END', 'GAME_END'].includes(room.status)) throw err('ハンド終了後にのみ次へ進めます');
  room.nextReady[idx] = true;
  if (room.players[1 - idx].isCpu) room.nextReady[1 - idx] = true;
  log(room, { type: 'next_ready', player: idx, message: `${room.players[idx].name} が次のハンドを希望` });
  if (!room.nextReady[0] || !room.nextReady[1]) return;
  if (room.status === 'GAME_END') {
    for (const p of room.players) p.chips = INITIAL_CHIPS;
    room.handNumber = 0;
    log(room, { type: 'rematch', message: '新しい対戦を開始（チップ初期化）' });
  }
  room.dealerIdx = 1 - room.dealerIdx; // ディーラー交代
  startHand(room, rng);
}

/**
 * プレイヤー視点ビュー。相手の手札はショーダウンまで含めない。
 * 山札・未公開の場札・トークン・CPU思考ログも含めない。
 */
/**
 * 自分視点の勝率・アウツ（サーバ側計算、自分の画面にだけ返す）。
 * 相手の手札は使わない。CPUの行動決定と同じ cpu.equity を共通利用する。
 */
function myStats(room, idx) {
  const me = room.players[idx];
  if (!['BET1', 'BET2', 'BET3'].includes(room.status) || me.hand.length !== 2 || me.folded) {
    return { winRate: null, outs: null };
  }
  const key = `${room.handNumber}:${room.board.length}:${idx}:${me.hand.join(',')}:${room.board.join(',')}`;
  room.statsCache = room.statsCache || {};
  if (room.statsCache.key !== key) {
    const eq = cpu.equity(me.hand, room.board, {
      rng: cpu.seededRng(key),
      samples: 4000,
      joker: room.joker,
    });
    room.statsCache = {
      key,
      winRate: {
        equity: Math.round(eq.equity * 1000) / 1000,
        win: eq.win, tie: eq.tie, loss: eq.loss,
        samples: eq.samples, exact: eq.exact,
      },
      outs: room.board.length === 4 ? cpu.outs(me.hand, room.board, { joker: room.joker }) : null,
    };
  }
  return { winRate: room.statsCache.winRate, outs: room.statsCache.outs };
}

function playerView(room, idx, { withStats = true } = {}) {
  const me = room.players[idx];
  const opp = room.players[1 - idx];
  const showdownDone = room.result && room.result.showdown
    && ['HAND_END', 'GAME_END'].includes(room.status);
  const playerState = (p, isMe) => ({
    name: p.name,
    isCpu: p.isCpu,
    joined: p.joined,
    agreed: !!p.agreed,
    chips: p.chips,
    bet: p.bet,
    committed: p.committed,
    folded: p.folded,
    allIn: p.allIn,
    hand: isMe || showdownDone ? [...p.hand] : null, // 相手手札は伏せる
    handCount: p.hand.length,
  });
  return {
    roomId: room.roomId,
    mode: room.mode,
    difficulty: room.difficulty,
    joker: !!room.joker,
    deckSize: room.joker ? 25 : 24,
    waitingFor: room.status !== 'WAITING' ? null
      : !opp.joined ? 'opponent_join'
        : !me.agreed ? 'your_agreement' : 'opponent_agreement',
    status: room.status,
    version: room.version,
    you: idx,
    dealerIdx: room.dealerIdx,
    handNumber: room.handNumber,
    board: [...room.board],
    pot: potOf(room),
    currentBet: room.currentBet,
    blinds: { ...room.blinds },
    allInShowdown: !!room.allInShowdown,
    turn: room.turn,
    players: [playerState(room.players[0], idx === 0), playerState(room.players[1], idx === 1)],
    legalActions: legalActions(room, idx),
    nextReady: [...room.nextReady],
    result: room.result ? {
      hand: room.result.hand,
      showdown: room.result.showdown,
      winners: room.result.winners,
      payouts: room.result.payouts,
      board: room.result.board,
      // フォールド決着では手札を公開しない
      hands: room.result.showdown ? room.result.hands : [null, null],
      gameWinner: room.result.gameWinner ?? null,
      allInShowdown: !!room.result.allInShowdown,
      message: room.result.message,
    } : null,
    // CPU思考ログは相手に勝率が漏れるため除外
    history: room.history.filter((h) => h.type !== 'cpu_think'),
    me: { name: me.name, chips: me.chips, agreed: !!me.agreed, joined: me.joined },
    opponentJoined: opp.joined,
    // 自分の勝率・アウツのみ（相手のものは含めない）
    ...(withStats ? myStats(room, idx) : { winRate: null, outs: null }),
  };
}

module.exports = {
  INITIAL_CHIPS, BLIND_LEVELS, ALL_IN_SHOWDOWN_FROM, blindsForHand,
  generateGameId, createRoom, joinRoom, agreeRoom, applyAction, nextHand,
  legalActions, playerView, potOf,
};

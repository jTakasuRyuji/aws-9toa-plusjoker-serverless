'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const hand = require('../backend/hand');
const cpu = require('../backend/cpu');
const game = require('../backend/game');
const { createHandler, createMemoryStore } = require('../backend/app');

/** 指定した手札・場になる山札を作る（pop順: P0×2, P1×2, 場×5） */
function deckFor(p0, p1, board) {
  const used = new Set([...p0, ...p1, ...board]);
  const rest = hand.buildDeck().filter((c) => !used.has(c));
  return [...rest, ...[...board].reverse(), ...[...p1].reverse(), ...[...p0].reverse()];
}
function makeRoom({ p0 = ['As', 'Ah'], p1 = ['9c', '10d'], board = ['10s', 'Js', 'Qs', 'Ks', '9d'], dealerIdx = 0, joker = true } = {}) {
  const room = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1',
    mode: 'human', joker, now: 1700000000, deck: deckFor(p0, p1, board), dealerIdx,
  });
  game.joinRoom(room, { name: 'B', token: 'tok2' });
  game.agreeRoom(room, 0);
  game.agreeRoom(room, 1);
  return room;
}
const totalChips = (room) => room.players.reduce((s, p) => s + p.chips + p.committed, 0);

// ---------- 役判定 ----------
test('デッキは25枚（9〜A×4スート＋ジョーカー）', () => {
  const deck = hand.buildDeck();
  assert.equal(deck.length, 25);
  assert.equal(new Set(deck).size, 25);
  assert.ok(deck.includes('As') && deck.includes('9c') && deck.includes('10h'));
  assert.ok(deck.includes('JOKER'));
  assert.ok(!deck.some((c) => c.startsWith('8')));
});

test('役順: 出現率順の独自序列（フラッシュ＞SF＞フォー、ストレートはツーペアより弱い）', () => {
  const flush = hand.evaluate5(['As', 'Ks', 'Qs', 'Js', '9s']);
  const sf = hand.evaluate5(['9s', '10s', 'Js', 'Qs', 'Ks']);
  const four = hand.evaluate5(['As', 'Ah', 'Ad', 'Ac', 'Ks']);
  const trips = hand.evaluate5(['As', 'Ah', 'Ad', 'Ks', 'Qd']);
  const twoPair = hand.evaluate5(['As', 'Ah', 'Ks', 'Kh', 'Qd']);
  const straight = hand.evaluate5(['9c', '10d', 'Jh', 'Qc', 'Kd']);
  assert.equal(flush.name, 'フラッシュ');
  assert.equal(sf.name, 'ストレートフラッシュ');
  assert.ok(hand.compareEval(flush, sf) > 0);
  assert.ok(hand.compareEval(sf, four) > 0);
  assert.ok(hand.compareEval(four, trips) > 0);
  assert.ok(hand.compareEval(trips, twoPair) > 0);
  assert.ok(hand.compareEval(twoPair, straight) > 0);
  // 7枚ではストレートとツーペアが両方作れてもツーペアとして評価される
  const both = hand.evaluate7(['9c', '10d', 'Jh', 'Qc', 'Kd', '9d', '10h']);
  assert.equal(both.name, 'ツーペア');
});

test('フルハウスは存在しない（スリーカード＋ペアはスリーカード、ツーペアより上）', () => {
  const ev = hand.evaluate7(['As', 'Ah', 'Ad', 'Ks', 'Kh', '9c', '10d']);
  assert.equal(ev.name, 'スリーカード');
  assert.deepEqual(ev.tiebreak, [14, 13, 13]);
  const flush = hand.evaluate5(['9s', 'Js', 'Qs', 'Ks', 'As']);
  assert.ok(hand.compareEval(flush, ev) > 0);
});

test('ストレートは2通りのみ（A-9-10-J-Qは不可、Aは常時最強）', () => {
  assert.equal(hand.evaluate5(['9c', '10d', 'Jh', 'Qc', 'Kd']).name, 'ストレート');
  assert.equal(hand.evaluate5(['10c', 'Jd', 'Qh', 'Kc', 'Ad']).name, 'ストレート');
  assert.equal(hand.evaluate5(['Ac', '9d', '10h', 'Jc', 'Qd']).name, 'ハイカード');
});

test('ジョーカー: ファイブカード（重複カードへの置換）', () => {
  const five = hand.evaluate7(['As', 'Ah', 'Ad', 'Ac', 'JOKER', '9c', '10d']);
  assert.equal(five.name, 'ファイブカード');
  assert.deepEqual(five.tiebreak, [14]);
  const fiveK = hand.evaluate5(['Ks', 'Kh', 'Kd', 'Kc', 'JOKER']);
  assert.ok(hand.compareEval(five, fiveK) > 0);
});

test('ジョーカー: 最適置換（フラッシュ完成・フォーカード・スリーカード）', () => {
  // 同スート4枚＋ジョーカーはフラッシュ（SF形でもフラッシュとして評価）
  const flush = hand.evaluate7(['9s', '10s', 'Js', 'Qs', 'JOKER', '9c', '10d']);
  assert.equal(flush.name, 'フラッシュ');
  // スリー＋ジョーカーはフォーカード
  const four = hand.evaluate7(['As', 'Ah', 'Ad', 'JOKER', 'Ks', '9c', '10d']);
  assert.equal(four.name, 'フォーカード');
  assert.deepEqual(four.tiebreak, [14, 13]);
  // ペア＋ジョーカーはスリーカード（ストレートより強い）
  const trips = hand.evaluate7(['As', 'Ah', 'JOKER', 'Ks', 'Qd', 'Jc', '10d']);
  assert.equal(trips.name, 'スリーカード');
  // ジョーカーでストレート補完（ペアがない場合）
  const straight = hand.evaluate5(['9c', '10d', 'Jh', 'Qc', 'JOKER']);
  assert.equal(straight.name, 'ストレート');
  assert.deepEqual(straight.tiebreak, [13]);
});

test('ストレートフラッシュ／フォーカードのタイブレーク', () => {
  const sfA = hand.evaluate5(['10s', 'Js', 'Qs', 'Ks', 'As']);
  const sfK = hand.evaluate5(['9s', '10s', 'Js', 'Qs', 'Ks']);
  assert.equal(sfA.name, 'ストレートフラッシュ');
  assert.ok(hand.compareEval(sfA, sfK) > 0);
  const four = hand.evaluate7(['As', 'Ah', 'Ad', 'Ac', 'Ks', '9c', '10d']);
  assert.equal(four.name, 'フォーカード');
  assert.deepEqual(four.tiebreak, [14, 13]);
});

test('キッカー判定と完全一致の引き分け', () => {
  const a = hand.evaluate5(['As', 'Ah', 'Kd', 'Qc', '9s']);
  const b = hand.evaluate5(['Ad', 'Ac', 'Kh', 'Qd', '10s']);
  assert.ok(hand.compareEval(b, a) > 0); // ワンペアA、キッカー KQ10 > KQ9
  const board = ['10s', 'Js', 'Qs', 'Ks', 'As']; // 場でSF完成
  const c = hand.evaluate7(['9c', '10h', ...board]);
  const d = hand.evaluate7(['9d', '10c', ...board]);
  assert.equal(hand.compareEval(c, d), 0); // 場のストレートフラッシュで引き分け
});

// ---------- ポット配分 ----------
test('サイドポット: 拠出額の層ごとに配分し、未コール分は返却', () => {
  const strong = hand.evaluate5(['As', 'Ah', 'Ad', 'Ac', 'Ks']);
  const weak = hand.evaluate5(['9c', '10d', 'Jh', 'Qc', 'Kd']);
  const { payouts } = hand.computePayouts({
    committed: [4, 2, 1], folded: [false, false, false],
    evals: [weak, weak, strong], dealerIdx: 0,
  });
  // 層1: 3枚→P2、層2: 2枚→P0/P1同点で1枚ずつ、層3: 2枚→P0へ返却
  assert.deepEqual(payouts, [3, 1, 3]);
  assert.equal(payouts.reduce((s, x) => s + x, 0), 7);
});

test('スプリットポットの端数はディーラーから反時計回りに近い勝者へ', () => {
  const ev = hand.evaluate5(['9c', '10d', 'Jh', 'Qc', 'Kd']);
  const { payouts } = hand.computePayouts({
    committed: [2, 2, 1], folded: [false, false, true],
    evals: [ev, ev, null], dealerIdx: 0,
  });
  // 層1: 3枚をP0/P1で分割→端数1枚は反時計回り優先でP1へ。層2: 2枚を1枚ずつ
  assert.deepEqual(payouts, [2, 3, 0]);
});

// ---------- ベット進行 ----------

test('ブラインド投稿→コール/チェックで3ラウンド進みショーダウン', () => {
  const room = makeRoom(); // ボタン=P0(SB1), P1=BB2
  assert.equal(room.status, 'BET1');
  assert.deepEqual(room.blinds, { sb: 1, bb: 2, level: 1 });
  assert.equal(room.turn, 0); // 場が出る前はSBから
  assert.equal(game.potOf(room), 3);
  assert.equal(room.players[0].chips, 49);
  assert.equal(room.players[1].chips, 48);
  assert.throws(() => game.applyAction(room, 0, { action: 'check' }), /チェックできません/);
  game.applyAction(room, 0, { action: 'call' }); // SBが1枚追加
  assert.equal(room.turn, 1); // BBにチェック/レイズの権利
  game.applyAction(room, 1, { action: 'check' });
  assert.equal(room.status, 'BET2');
  assert.equal(room.board.length, 4);
  assert.equal(room.turn, 1); // 場が出た後はBBから
  game.applyAction(room, 1, { action: 'check' });
  game.applyAction(room, 0, { action: 'check' });
  assert.equal(room.status, 'BET3');
  assert.equal(room.board.length, 5);
  game.applyAction(room, 1, { action: 'check' });
  game.applyAction(room, 0, { action: 'check' });
  assert.equal(room.status, 'HAND_END');
  assert.equal(room.result.showdown, true);
  assert.equal(room.players[0].chips + room.players[1].chips, 100);
  assert.deepEqual(room.result.winners, [0]); // ストレートフラッシュ（Aハイ）
  assert.equal(room.players[0].chips, 52);
  assert.equal(room.result.hands[0].name, 'ストレートフラッシュ');
});

test('レイズ→再レイズ→コールでラウンド終了。最小額はBB単位', () => {
  const room = makeRoom();
  assert.throws(() => game.applyAction(room, 0, { action: 'raise', amount: 3 }), /最低4枚/);
  game.applyAction(room, 0, { action: 'raise', amount: 4 }); // BB2の倍
  assert.throws(() => game.applyAction(room, 1, { action: 'check' }), /チェックできません/);
  assert.throws(() => game.applyAction(room, 1, { action: 'raise', amount: 5 }), /最低6枚/);
  game.applyAction(room, 1, { action: 'raise', amount: 6 });
  game.applyAction(room, 0, { action: 'call' });
  assert.equal(room.status, 'BET2');
  assert.equal(game.potOf(room), 12);
  assert.equal(totalChips(room), 100);
  // 場が出た後の最小ベットはBB
  assert.throws(() => game.applyAction(room, 1, { action: 'bet', amount: 1 }), /最低2枚/);
  game.applyAction(room, 1, { action: 'bet', amount: 2 });
  game.applyAction(room, 0, { action: 'call' });
  assert.equal(room.status, 'BET3');
});

test('フォールドで即決着し、手札は公開されない', () => {
  const room = makeRoom();
  game.applyAction(room, 0, { action: 'raise', amount: 10 });
  game.applyAction(room, 1, { action: 'fold' });
  assert.equal(room.status, 'HAND_END');
  assert.deepEqual(room.result.winners, [0]);
  assert.equal(room.players[0].chips, 40 + 12); // 残40 + ポット12（SB10+BB2）
  assert.equal(room.players[1].chips, 48);
  const view = game.playerView(room, 1, { withStats: false });
  assert.equal(view.players[0].hand, null);
  assert.deepEqual(view.result.hands, [null, null]);
});

test('オールイン同士は残りの場を開いて即ショーダウン', () => {
  const room = makeRoom();
  game.applyAction(room, 0, { action: 'raise', amount: 50 }); // 全額
  assert.equal(room.players[0].allIn, true);
  game.applyAction(room, 1, { action: 'call' });
  assert.equal(room.board.length, 5);
  assert.equal(room.status, 'GAME_END'); // P0総取り
  assert.equal(room.players[0].chips, 100);
  assert.equal(room.result.gameWinner, 0);
});

test('ブラインド不足のオールイン投稿（SB・BB両ケース）', () => {
  // SBのスタック1枚: SB1を全額投稿、BB2の超過分は返却されて即ショーダウン
  const room = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1', mode: 'human',
    now: 1700000000, deck: deckFor(['As', 'Ah'], ['9c', '10d'], ['10s', 'Js', 'Qs', 'Ks', '9d']),
    dealerIdx: 0,
  });
  room.players[0].chips = 1;
  room.players[1].chips = 99;
  game.joinRoom(room, { name: 'B', token: 'tok2' });
  game.agreeRoom(room, 0);
  game.agreeRoom(room, 1);
  assert.equal(room.board.length, 5);
  assert.equal(room.status, 'HAND_END');
  assert.equal(room.players[0].chips, 2); // メインポット2枚を獲得
  assert.equal(room.players[1].chips, 98); // 超過1枚返却

  // BBのスタック1枚（BB2未満）: 全額投稿でSBと同額になり即ショーダウン
  const room2 = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1', mode: 'human',
    now: 1700000000, deck: deckFor(['As', 'Ah'], ['9c', '10d'], ['10s', 'Js', 'Qs', 'Ks', '9d']),
    dealerIdx: 0,
  });
  room2.players[0].chips = 99;
  room2.players[1].chips = 1;
  game.joinRoom(room2, { name: 'B', token: 'tok2' });
  game.agreeRoom(room2, 0);
  game.agreeRoom(room2, 1);
  assert.equal(room2.board.length, 5);
  assert.equal(room2.status, 'GAME_END');
  assert.equal(room2.players[0].chips, 100);
});

test('連戦: 双方OKで次ハンド、ボタン交代・チップ引き継ぎ', () => {
  const room = makeRoom();
  game.applyAction(room, 0, { action: 'fold' }); // SBフォールド、BBがポット3獲得
  assert.equal(room.status, 'HAND_END');
  const chipsBefore = room.players.map((p) => p.chips);
  assert.deepEqual(chipsBefore, [49, 51]);
  game.nextHand(room, 0);
  assert.equal(room.status, 'HAND_END'); // 相手待ち
  game.nextHand(room, 1);
  assert.equal(room.status, 'BET1');
  assert.equal(room.handNumber, 2);
  assert.equal(room.dealerIdx, 1); // ボタン交代
  assert.equal(room.turn, 1); // SB=P1から
  assert.deepEqual(room.blinds, { sb: 1, bb: 2, level: 1 }); // まだレベル1
  assert.equal(room.players[1].chips, chipsBefore[1] - 1); // SB投稿
  assert.equal(room.players[0].chips, chipsBefore[0] - 2); // BB投稿
});

test('ブラインドは2ハンドごとに上昇する（フィボナッチ風）', () => {
  assert.deepEqual(game.blindsForHand(1), { sb: 1, bb: 2, level: 1 });
  assert.deepEqual(game.blindsForHand(2), { sb: 1, bb: 2, level: 1 });
  assert.deepEqual(game.blindsForHand(3), { sb: 2, bb: 4, level: 2 });
  assert.deepEqual(game.blindsForHand(5), { sb: 3, bb: 6, level: 3 });
  assert.deepEqual(game.blindsForHand(7), { sb: 5, bb: 10, level: 4 });
  assert.deepEqual(game.blindsForHand(9), { sb: 8, bb: 16, level: 5 });
  assert.deepEqual(game.blindsForHand(11), { sb: 13, bb: 26, level: 6 });
  assert.deepEqual(game.blindsForHand(13), { sb: 21, bb: 42, level: 7 });

  // 実プレイでも上昇が反映される（SBフォールドを繰り返す）
  const room = makeRoom();
  for (let h = 1; h <= 6; h++) {
    assert.equal(room.handNumber, h);
    game.applyAction(room, room.turn, { action: 'fold' });
    assert.equal(room.status, 'HAND_END');
    game.nextHand(room, 0);
    game.nextHand(room, 1);
  }
  assert.equal(room.handNumber, 7);
  assert.deepEqual(room.blinds, { sb: 5, bb: 10, level: 4 });
  assert.equal(totalChips(room), 100);
});

test('21ハンド目以降はオールイン対決（自動オールイン・即ショーダウン、スプリットなら繰り返し）', () => {
  const tieDeck = () => deckFor(['9c', '10h'], ['9d', '10c'], ['10s', 'Js', 'Qs', 'Ks', 'As']);
  const room = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1', mode: 'human',
    now: 1700000000, deck: tieDeck(), dealerIdx: 0,
  });
  game.joinRoom(room, { name: 'B', token: 'tok2' });
  game.agreeRoom(room, 0);
  game.agreeRoom(room, 1);
  game.applyAction(room, 0, { action: 'fold' });
  assert.equal(room.status, 'HAND_END');
  // 第21ハンドへジャンプ。場のSFでスプリットになる山札を仕込む
  room.handNumber = 20;
  room.players[0].chips = 50;
  room.players[1].chips = 50;
  room._testDeck = tieDeck();
  game.nextHand(room, 0);
  game.nextHand(room, 1);
  assert.equal(room.handNumber, 21);
  assert.equal(room.allInShowdown, true);
  assert.equal(room.board.length, 5); // 場は全て開く
  assert.equal(room.result.allInShowdown, true);
  assert.equal(room.result.showdown, true);
  assert.equal(room.status, 'HAND_END'); // スプリットで未決着
  assert.deepEqual(room.players.map((p) => p.chips), [50, 50]);
  const view = game.playerView(room, 0, { withStats: false });
  assert.equal(view.allInShowdown, true);
  assert.equal(view.result.allInShowdown, true);
  // 次のハンドもオールイン対決を繰り返す
  room._testDeck = deckFor(['As', 'Ah'], ['9c', '10d'], ['10s', 'Js', 'Qs', 'Ks', '9d']);
  game.nextHand(room, 0);
  game.nextHand(room, 1);
  assert.equal(room.handNumber, 22);
  assert.equal(room.allInShowdown, true);
  assert.equal(room.status, 'GAME_END'); // SFで総取り
  assert.equal(room.players[0].chips, 100);
});

test('手番でない行動・チップ超過ベットは拒否', () => {
  const room = makeRoom();
  assert.throws(() => game.applyAction(room, 1, { action: 'check' }), /手番/);
  assert.throws(() => game.applyAction(room, 0, { action: 'raise', amount: 999 }), /足りません/);
});
test('ビューに相手手札・山札・未公開場札が含まれず、自分の勝率だけ入る', () => {
  const room = makeRoom();
  const view = game.playerView(room, 0);
  assert.deepEqual(view.players[0].hand, ['As', 'Ah']);
  assert.equal(view.players[1].hand, null);
  const json = JSON.stringify(view);
  assert.ok(!json.includes('9c') && !json.includes('10d')); // 相手手札
  assert.ok(!json.includes('10s')); // 未公開の場札
  assert.ok(view.winRate && view.winRate.equity > 0.5); // AAは優勢
  assert.equal(view.outs, null); // 場0枚ではアウツなし
});

test('場4枚ではアウツが表示され、場5枚では表示されない（ジョーカー含む）', () => {
  const room = makeRoom({
    p0: ['Kd', 'Qd'], p1: ['9s', '10c'], board: ['Jd', '10d', '9c', 'Ah', '9h'],
  });
  game.applyAction(room, 0, { action: 'call' });
  game.applyAction(room, 1, { action: 'check' });
  assert.equal(room.status, 'BET2');
  const view = game.playerView(room, 0);
  assert.equal(view.outs.currentName, 'ストレート');
  assert.deepEqual([...view.outs.cards].sort(), ['9d', 'Ad', 'JOKER']);
  assert.equal(view.outs.count, 3);
  assert.equal(view.outs.remaining, 19);
  assert.equal(view.winRate.exact, true);
  game.applyAction(room, 1, { action: 'check' });
  game.applyAction(room, 0, { action: 'check' });
  const view3 = game.playerView(room, 0);
  assert.equal(view3.outs, null);
  assert.equal(view3.winRate.exact, true);
});

test('アウツ抽出の正確性（ストレートからSF／フラッシュになる3枚、ジョーカー含む）', () => {
  const o = cpu.outs(['Kd', 'Qd'], ['Jd', '10d', '9c', 'Ah']);
  assert.equal(o.currentName, 'ストレート');
  assert.deepEqual([...o.cards].sort(), ['9d', 'Ad', 'JOKER']);
  assert.equal(o.details.find((d) => d.card === 'JOKER').name, 'フラッシュ');
  assert.equal(o.remaining, 19);
  assert.equal(cpu.outs(['As', 'Ah'], []), null);
  assert.equal(cpu.outs(['As', 'Ah'], ['Ks', 'Qs', 'Js', '10s', '9d']), null);
});

test('勝率計算: ナッツは1、強い手は弱い手より高い', () => {
  // 場にジョーカー。自分のフラッシュ（A重複置換）が相手のフラッシュに常時勝つ
  const nuts = cpu.equity(['As', '9d'], ['10s', 'Js', 'Qs', 'Ks', 'JOKER']);
  assert.equal(nuts.equity, 1);
  assert.equal(nuts.exact, true);
  const aa = cpu.equity(['As', 'Ah'], [], { rng: cpu.seededRng('aa') });
  const weak = cpu.equity(['9c', '10d'], [], { rng: cpu.seededRng('910') });
  assert.ok(aa.equity > 0.65, `AA equity=${aa.equity}`);
  assert.ok(weak.equity < aa.equity, `9To=${weak.equity} AA=${aa.equity}`);
  // ジョーカー＋Aは最強クラス
  const jokerA = cpu.equity(['JOKER', 'As'], [], { rng: cpu.seededRng('ja') });
  assert.ok(jokerA.equity > aa.equity, `JOKER+A=${jokerA.equity} AA=${aa.equity}`);
  // 場4枚は全列挙（相手171通り×残り17枚）
  const turn = cpu.equity(['As', 'Ks'], ['Qs', 'Js', '9d', '10c']);
  assert.equal(turn.samples, 171 * 17);
  assert.equal(turn.exact, true);
});

// ---------- CPU ----------
test('CPU: 見逃し率0では最適行動、見逃し時は次点行動', () => {
  const state = {
    hole: ['As', '9d'], board: ['10s', 'Js', 'Qs', 'Ks', 'JOKER'], // ナッツ確定
    pot: 4, toCall: 1, stack: 3, myBet: 0, currentBet: 1,
  };
  const best = cpu.chooseAction(state, { missRate: 0, rng: () => 0.99 });
  assert.equal(best.missed, false);
  assert.equal(best.action, 'raise'); // ナッツはレイズが最適
  const missed = cpu.chooseAction(state, { missRate: 1, rng: () => 0 });
  assert.equal(missed.missed, true);
  // 次点はレイズ額違いでもよい（候補順位の2番目を選ぶ）
  assert.equal(missed.action, missed.candidates[1].action);
  assert.equal(missed.amount, missed.candidates[1].amount);
  assert.notEqual(missed.amount, best.amount);
});

test('CPU: ポットオッズに合わない弱い手はフォールド、合えばコール', () => {
  const board = ['10s', 'Js', 'Qs', 'Ks', 'As']; // 場でSF完成
  // 自分は場のSF。相手が♠かジョーカーを持てばフラッシュで負け、それ以外は引き分け
  const eq = cpu.equity(['9c', '9d'], board);
  assert.ok(eq.equity > 0.3 && eq.equity < 0.45, `equity=${eq.equity}`);
  const cheap = cpu.chooseAction(
    { hole: ['9c', '9d'], board, pot: 5, toCall: 1, stack: 1, myBet: 0, currentBet: 1 },
    { missRate: 0, rng: () => 0.99 });
  assert.equal(cheap.action, 'call'); // ポットオッズが合う
  const expensive = cpu.chooseAction(
    { hole: ['9c', '9d'], board, pot: 3, toCall: 3, stack: 3, myBet: 0, currentBet: 3 },
    { missRate: 0, rng: () => 0.99 });
  assert.equal(expensive.action, 'fold'); // ポットオッズが合わない
});

test('CPU対戦が最後まで進み、チップ総数は常に100', () => {
  const rng = cpu.seededRng('sim');
  const room = game.createRoom({
    roomId: 'CPUTEST1', creatorName: 'A', creatorToken: 'tok1',
    mode: 'cpu', difficulty: 'medium', now: 1700000000, rng,
  });
  game.agreeRoom(room, 0, rng); // CPU戦はホスト同意で開始
  let steps = 0;
  while (room.status !== 'GAME_END' && steps < 3000) {
    steps++;
    assert.equal(totalChips(room), 100);
    if (room.status === 'HAND_END') { game.nextHand(room, 0, rng); continue; }
    assert.equal(room.turn, 0, 'CPUの手番で止まってはいけない');
    const legal = game.legalActions(room, 0);
    const pick = legal.find((a) => a.action === 'check')
      || legal.find((a) => a.action === 'call')
      || legal[0];
    game.applyAction(room, 0, { action: pick.action }, rng);
  }
  assert.equal(room.status, 'GAME_END', `steps=${steps}`);
  assert.equal(room.players[0].chips + room.players[1].chips, 100);
  assert.ok(room.history.length > 10);
});

// ---------- APIハンドラ ----------
test('API: ルーム作成→招待参加は先着1名、2人目は409。双方同意で開始', async () => {
  const handler = createHandler(createMemoryStore());
  const created = await handler({
    routeKey: 'POST /rooms', body: JSON.stringify({ name: 'A', mode: 'human' }),
  });
  assert.equal(created.statusCode, 201);
  const { roomId, token, view } = JSON.parse(created.body);
  assert.match(roomId, /^[A-Z0-9]{8}$/);
  assert.equal(view.status, 'WAITING');

  const joined = await handler({
    routeKey: 'POST /rooms/{roomId}/join', pathParameters: { roomId },
    body: JSON.stringify({ name: 'B' }),
  });
  assert.equal(joined.statusCode, 200);
  const joinBody = JSON.parse(joined.body);
  assert.equal(joinBody.view.status, 'WAITING'); // 同意前は開始しない
  assert.equal(joinBody.view.waitingFor, 'your_agreement');
  assert.equal(joinBody.view.players[0].hand, null); // 相手手札は伏せる

  // 片方だけ同意では開始しない
  const agreeB = await handler({
    routeKey: 'POST /rooms/{roomId}/agree', pathParameters: { roomId },
    body: JSON.stringify({ p: joinBody.token }),
  });
  assert.equal(JSON.parse(agreeB.body).status, 'WAITING');
  assert.equal(JSON.parse(agreeB.body).waitingFor, 'opponent_agreement');
  // 双方同意で開始
  const agreeA = await handler({
    routeKey: 'POST /rooms/{roomId}/agree', pathParameters: { roomId },
    body: JSON.stringify({ p: token }),
  });
  assert.equal(JSON.parse(agreeA.body).status, 'BET1');

  const second = await handler({
    routeKey: 'POST /rooms/{roomId}/join', pathParameters: { roomId },
    body: JSON.stringify({ name: 'C' }),
  });
  assert.equal(second.statusCode, 409);

  const bad = await handler({
    routeKey: 'GET /rooms/{roomId}', pathParameters: { roomId },
    queryStringParameters: { p: 'wrong-token' },
  });
  assert.equal(bad.statusCode, 403);

  const mine = await handler({
    routeKey: 'GET /rooms/{roomId}', pathParameters: { roomId },
    queryStringParameters: { p: token },
  });
  assert.equal(mine.statusCode, 200);
  assert.equal(JSON.parse(mine.body).players[0].hand.length, 2);
});

test('API: CPU対戦はホスト同意で開始し、行動が進む', async () => {
  const handler = createHandler(createMemoryStore());
  const created = await handler({
    routeKey: 'POST /rooms',
    body: JSON.stringify({ name: 'A', mode: 'cpu', difficulty: 'weak' }),
  });
  assert.equal(created.statusCode, 201);
  const { roomId, token } = JSON.parse(created.body);
  assert.equal(JSON.parse(created.body).view.status, 'WAITING'); // 同意前
  const agreed = await handler({
    routeKey: 'POST /rooms/{roomId}/agree', pathParameters: { roomId },
    body: JSON.stringify({ p: token }),
  });
  const view = JSON.parse(agreed.body);
  assert.ok(['BET1', 'BET2', 'BET3', 'HAND_END', 'GAME_END'].includes(view.status));
  assert.deepEqual(view.blinds, { sb: 1, bb: 2, level: 1 });
  assert.equal(view.players[1].hand, null);
  if (view.turn === 0) {
    const action = view.legalActions.find((a) => a.action === 'check') ? 'check' : 'call';
    const res = await handler({
      routeKey: 'POST /rooms/{roomId}/action', pathParameters: { roomId },
      body: JSON.stringify({ p: token, action }),
    });
    assert.equal(res.statusCode, 200);
  }
});

test('高速役判定evaluate7が全21通り評価と一致する（ジョーカー含む）', () => {
  const rng = cpu.seededRng('verify');
  const deck = hand.buildDeck();
  for (let i = 0; i < 3000; i++) {
    const d = [...deck];
    for (let j = 0; j < 7; j++) {
      const k = j + Math.floor(rng() * (deck.length - j));
      [d[j], d[k]] = [d[k], d[j]];
    }
    const cards = d.slice(0, 7);
    const fast = hand.evaluate7(cards);
    const brute = hand.evaluate7Brute(cards);
    assert.equal(fast.category, brute.category, cards.join(' '));
    assert.deepEqual(fast.tiebreak, brute.tiebreak, cards.join(' '));
  }
});

// ---------- ジョーカーあり/なし・ルール同意 ----------
test('デッキ24枚（ジョーカーなし）と25枚（ジョーカーあり）', () => {
  assert.equal(hand.buildDeck(false).length, 24);
  assert.ok(!hand.buildDeck(false).includes('JOKER'));
  assert.equal(hand.buildDeck(true).length, 25);
  assert.equal(hand.buildDeck().length, 25); // 既定はジョーカーあり
});

test('同意フロー: 片方だけ同意では開始せず、双方同意で開始（人間同士）', () => {
  const room = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1',
    mode: 'human', joker: false, now: 1700000000, dealerIdx: 0,
  });
  assert.equal(room.status, 'WAITING');
  assert.equal(room.joker, false);
  // 相手未参加でもホストは先に同意できる
  game.agreeRoom(room, 0);
  assert.equal(room.status, 'WAITING');
  assert.equal(game.playerView(room, 0, { withStats: false }).waitingFor, 'opponent_join');
  game.joinRoom(room, { name: 'B', token: 'tok2' });
  assert.equal(room.status, 'WAITING'); // 参加だけでは開始しない
  assert.equal(game.playerView(room, 1, { withStats: false }).waitingFor, 'your_agreement');
  game.agreeRoom(room, 1);
  assert.equal(room.status, 'BET1'); // 双方同意で開始
  assert.equal(room.handNumber, 1);
  // 開始後の同意は冪等
  game.agreeRoom(room, 0);
  assert.equal(room.status, 'BET1');
  const view = game.playerView(room, 0, { withStats: false });
  assert.equal(view.joker, false);
  assert.equal(view.deckSize, 24);
  assert.equal(view.waitingFor, null);
  assert.ok(view.players.every((pl) => pl.agreed));
  // 24枚モードでは山札・手札・場にジョーカーが存在しない
  const allCards = [...room.deck, ...room.boardFull, ...room.players.flatMap((pl) => pl.hand)];
  assert.ok(!allCards.includes('JOKER'));
  assert.equal(allCards.length, 24);
});

test('同意フロー: CPU戦はホスト同意のみで開始', () => {
  const room = game.createRoom({
    roomId: 'TEST1234', creatorName: 'A', creatorToken: 'tok1',
    mode: 'cpu', difficulty: 'medium', joker: false, now: 1700000000,
    rng: cpu.seededRng('cpu-consent'),
  });
  assert.equal(room.status, 'WAITING');
  assert.equal(room.players[1].agreed, true); // CPUは同意済み扱い
  assert.equal(game.playerView(room, 0, { withStats: false }).waitingFor, 'your_agreement');
  game.agreeRoom(room, 0, cpu.seededRng('cpu-consent2'));
  assert.notEqual(room.status, 'WAITING');
  assert.ok(![...room.deck, ...room.boardFull].includes('JOKER'));
});

test('24枚モードの勝率・アウツ（残り18枚、ジョーカーはアウツに出ない）', () => {
  const o = cpu.outs(['Kd', 'Qd'], ['Jd', '10d', '9c', 'Ah'], { joker: false });
  assert.equal(o.currentName, 'ストレート');
  assert.deepEqual([...o.cards].sort(), ['9d', 'Ad']);
  assert.equal(o.remaining, 18);
  // 場4枚の全列挙: 相手C(18,2)=153通り × 残り16枚
  const turn = cpu.equity(['As', 'Ks'], ['Qs', 'Js', '9d', '10c'], { joker: false });
  assert.equal(turn.samples, 153 * 16);
  assert.equal(turn.exact, true);
  // ジョーカーなしモードにジョーカーが混ざったらエラー
  assert.throws(() => cpu.equity(['JOKER', 'As'], [], { joker: false }), /ジョーカーなし/);
  assert.throws(() => cpu.outs(['JOKER', 'Kd'], ['Jd', '10d', '9c', 'Ah'], { joker: false }), /ジョーカーなし/);
  // 24枚でも強い手は弱い手より勝率が高い
  const aa = cpu.equity(['As', 'Ah'], [], { rng: cpu.seededRng('aa24'), joker: false });
  const weak = cpu.equity(['9c', '10d'], [], { rng: cpu.seededRng('91024'), joker: false });
  assert.ok(aa.equity > weak.equity, `AA=${aa.equity} 9To=${weak.equity}`);
});

test('24枚モードでも役序列は共通（フラッシュ＞SF＞フォー、ストレート＜ツーペア）', () => {
  const flush = hand.evaluate7(['As', 'Ks', 'Qs', 'Js', '9s', '9c', '10d']);
  const sf = hand.evaluate7(['9s', '10s', 'Js', 'Qs', 'Ks', '9c', '10d']);
  assert.equal(flush.name, 'フラッシュ');
  assert.ok(hand.compareEval(flush, sf) > 0);
  const straightVsTwoPair = hand.evaluate7(['9c', '10d', 'Jh', 'Qc', 'Kd', '9d', '10h']);
  assert.equal(straightVsTwoPair.name, 'ツーペア');
});

test('API: joker=falseで24枚ルーム作成、infoで参加前にモード確認できる', async () => {
  const handler = createHandler(createMemoryStore());
  const created = await handler({
    routeKey: 'POST /rooms',
    body: JSON.stringify({ name: 'A', mode: 'human', joker: false }),
  });
  assert.equal(created.statusCode, 201);
  const { roomId, view } = JSON.parse(created.body);
  assert.equal(view.joker, false);
  assert.equal(view.deckSize, 24);
  assert.equal(view.status, 'WAITING');
  const info = await handler({
    routeKey: 'GET /rooms/{roomId}/info', pathParameters: { roomId },
  });
  assert.equal(info.statusCode, 200);
  const infoBody = JSON.parse(info.body);
  assert.equal(infoBody.joker, false);
  assert.equal(infoBody.deckSize, 24);
  assert.equal(infoBody.hostName, 'A');
  assert.equal(infoBody.opponentJoined, false);
});

test('ベット/レイズはパターン化（2倍・3倍・6倍・オールイン）CPUも同じ', () => {
  // ベット: BB2の2/3/6倍 = 4/6/12枚 + オールイン
  const bet = cpu.rankActions(
    { hole: ['As', 'Ah'], board: [], pot: 3, toCall: 0, stack: 48, myBet: 0, currentBet: 0, minRaise: 2 },
    { rng: cpu.seededRng('pattern-bet'), samples: 500 });
  const betAmounts = bet.candidates.filter((c) => c.action === 'bet').map((c) => c.amount).sort((a, b) => a - b);
  assert.deepEqual(betAmounts, [4, 6, 12, 48]);
  // レイズ: 現在のベット4枚の2/3/6倍まで = 8/12/24枚 + オールイン
  const raise = cpu.rankActions(
    { hole: ['As', 'Ah'], board: [], pot: 9, toCall: 3, stack: 47, myBet: 1, currentBet: 4, minRaise: 2 },
    { rng: cpu.seededRng('pattern-raise'), samples: 500 });
  const raiseAmounts = raise.candidates.filter((c) => c.action === 'raise').map((c) => c.amount).sort((a, b) => a - b);
  assert.deepEqual(raiseAmounts, [8, 12, 24, 48]);
  // スタック不足で届かない倍率は出さず、オールインに丸める（重複なし）
  const short = cpu.rankActions(
    { hole: ['As', 'Ah'], board: [], pot: 9, toCall: 3, stack: 9, myBet: 1, currentBet: 4, minRaise: 2 },
    { rng: cpu.seededRng('pattern-short'), samples: 500 });
  const shortAmounts = short.candidates.filter((c) => c.action === 'raise').map((c) => c.amount).sort((a, b) => a - b);
  assert.deepEqual(shortAmounts, [8, 10]); // 3倍12・6倍24は届かない。オールイン合計10枚のみ
});

test('フロント: レイズメニュー（2倍・3倍・6倍・オールイン・キャンセル）があり金額±調整はない', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
  assert.ok(html.includes('data-raise-amount'));
  assert.ok(html.includes('キャンセル'));
  assert.ok(html.includes('24枚でスタート') && html.includes('25枚でスタート'));
  assert.ok(html.includes('ルールに同意する'));
  assert.ok(!html.includes('amt-plus') && !html.includes('金額プリセット'));
});

test('バージョン表示・手番通知・BB表記・PWA（Issue #7/#9/#10/#5）', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'frontend', 'index.html'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  // #7 バージョンはpackage.jsonと連動
  assert.ok(html.includes(`const APP_VERSION = '${pkg.version}'`), 'APP_VERSIONがpackage.jsonと一致');
  assert.ok(html.includes('app-version'));
  // #9 手番通知（振動＋音、ミュート切替、localStorage）
  assert.ok(html.includes('navigator.vibrate'));
  assert.ok(html.includes('AudioContext'));
  assert.ok(html.includes('poker_sound'));
  // #10 BB倍率表記オプション（localStorage保存、2倍（6枚）⇔3BB）
  assert.ok(html.includes('poker_bb_notation'));
  assert.ok(html.includes('fmtAmt'));
  assert.ok(html.includes('${o.label}（${o.amount}枚）'));
  // #5 PWA: manifest・Service Worker・アイコン
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'frontend', 'manifest.json'), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some((i) => i.src === '/icon.svg'));
  const sw = fs.readFileSync(path.join(root, 'frontend', 'sw.js'), 'utf8');
  assert.ok(sw.includes("startsWith('/rooms')"), 'APIはネットワーク優先');
  assert.ok(fs.existsSync(path.join(root, 'frontend', 'icon.svg')));
  assert.ok(html.includes('rel="manifest"'));
  assert.ok(html.includes("serviceWorker.register('/sw.js')"));
});

test('フロント: チップ音・チップスタック・飛ぶチップ演出（差分発火・reduced-motion）', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
  // WebAudio自前生成のチップ音・カード音、ミュート設定（soundOn）連動
  assert.ok(html.includes('function chipSound'));
  assert.ok(html.includes('function potWinSound'));
  assert.ok(html.includes('function cardSound'));
  assert.ok(html.includes('function soundReady(){ return soundOn'));
  // チップスタック表示（額面色分け）と飛ぶチップ
  assert.ok(html.includes('function chipStackHtml'));
  assert.ok(html.includes('chip-25') && html.includes('chip-10') && html.includes('chip-5') && html.includes('chip-1'));
  assert.ok(html.includes('function flyChips'));
  assert.ok(html.includes('data-anchor="pot"'));
  // 状態差分でのみ発火（ポーリング再描画で繰り返さない）
  assert.ok(html.includes('function collectFx'));
  assert.ok(html.includes('prevFx'));
  // prefers-reduced-motion対応
  assert.ok(html.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
  assert.ok(html.includes('@media (prefers-reduced-motion: reduce) { .fly-chip { display:none; } }'));
});

test('回帰: ルーム状態にundefinedが含まれない（DynamoDB保存500対策）', () => {
  // 2026-12-14本番バグ: CPU先手でフォールド/コールすると履歴ログの
  // amount: undefined がDynamoDB marshallで弾かれ、agreeが500になった
  const findUndef = (o, path = '') => {
    if (o === undefined) return [path];
    if (o && typeof o === 'object') {
      return Object.entries(o).flatMap(([k, v]) => findUndef(v, `${path}.${k}`));
    }
    return [];
  };
  for (const joker of [true, false]) {
    for (const dealerIdx of [0, 1]) {
      for (let i = 0; i < 20; i++) {
        const room = game.createRoom({
          roomId: 'REGRESSION', creatorToken: 't', mode: 'cpu', joker, dealerIdx, now: 0,
        });
        game.agreeRoom(room, 0);
        assert.deepEqual(findUndef(room), [], `joker=${joker} dealer=${dealerIdx}`);
        // 人間の手番ならチェック/コールで進め、CPU応答後も確認する
        let guard = 0;
        while (room.status.startsWith('BET') && room.turn === 0 && guard++ < 10) {
          const legal = game.legalActions(room, 0);
          const act = legal.find((a) => a.action === 'check')
            || legal.find((a) => a.action === 'call') || legal[0];
          game.applyAction(room, 0, { action: act.action, amount: act.amount });
          assert.deepEqual(findUndef(room), [], `action後 joker=${joker} dealer=${dealerIdx}`);
        }
      }
    }
  }
  // Dynamoストア側でも二重に防ぐ
  const appSrc = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'backend', 'app.js'), 'utf8');
  assert.ok(appSrc.includes('removeUndefinedValues: true'));
});

test('フロント: ショーダウンで負けた側のカードを暗くし勝者の役構成を際立たせる', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
  // 減光CSS（グレースケール＋明度低下）と勝者カードの強調
  assert.ok(html.includes('.pcard.dim { filter:grayscale(.85) brightness(.5);'));
  assert.ok(html.includes('.pcard.win { outline:3px solid var(--accent);'));
  assert.ok(html.includes("opts.dim ? 'dim' : ''"));
  // 判定ヘルパー: best5基準、スプリット時は暗くしない、フォールド決着は対象外
  assert.ok(html.includes('function showdownCardFx'));
  assert.ok(html.includes('!r.showdown'));
  assert.ok(html.includes('const split = r.winners.length > 1;'));
  assert.ok(html.includes('if (split) return { win: best5[playerIdx].has(c) };'));
  assert.ok(html.includes('sdFx.hand(opp, c)') && html.includes('sdFx.hand(me, c)') && html.includes('sdFx.board(shownBoard[i])'));
  // 役名表示も勝者は金色・敗者はmuted
  assert.ok(html.includes('class="lose-name"'));
  // prefers-reduced-motion時は遷移なし
  assert.ok(html.includes('@media (prefers-reduced-motion: reduce) { .pcard { transition:none; } }'));
});

test('フロント: 試合終了時はもう一度対戦（青）とトップへ戻る（白）を横並び', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
  // 横並びレイアウト（スマホ縦でも均等幅）
  assert.ok(html.includes('.result-actions { display:flex; gap:10px;'));
  assert.ok(html.includes('.result-actions > * { flex:1 1 0; min-width:0; }'));
  // もう一度対戦する: 青ベースの主ボタン
  assert.ok(html.includes('button.btn-rematch { background:linear-gradient(180deg,#3b82f6,#1d4ed8); color:#fff;'));
  // トップへ戻る: 白ベースの副ボタン（白背景＋濃色文字＋枠線）
  assert.ok(html.includes('a.btn-top {'));
  assert.ok(html.includes('background:linear-gradient(180deg,#ffffff,#e2e8f0); color:#0f172a;'));
  // GAME_END時のみ並べ、連戦ロジック（nextReady・/next）はそのまま
  assert.ok(html.includes("view.status === 'GAME_END' ? `<div class=\"result-actions\">"));
  assert.ok(html.includes('<button id="next" class="btn-rematch"'));
  assert.ok(html.includes('<a class="btn-top" href="/">トップへ戻る</a>'));
});

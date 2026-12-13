'use strict';
/**
 * CPU同士（見逃し率 中=15%）のシミュレーション。
 * 決着までのハンド数分布を出し、設計目標「1試合5〜10分で決着」を検証する。
 *
 * 使い方: node scripts/simulate.js [試合数=500] [見逃し率=0.15] [MCサンプル数=1500] [ジョーカー=1(25枚)/0(24枚)]
 *
 * プレイヤー1は内蔵CPU、プレイヤー0は同じ cpu.chooseAction で駆動する。
 * 勝率計算のモンテカルロは速度のためサンプル数を落とす（場4枚・5枚は全列挙のまま）。
 */
const game = require('../backend/game');
const cpu = require('../backend/cpu');

const MATCHES = Number(process.argv[2] || 500);
const MISS_RATE = Number(process.argv[3] ?? 0.15);
const SAMPLES = Number(process.argv[4] || 1500);
const JOKER = process.argv[5] === undefined ? true : process.argv[5] !== '0';

function playMatch(seed) {
  const rng = cpu.seededRng(seed);
  const room = game.createRoom({
    roomId: 'SIMULATE', creatorName: 'CPU-A', creatorToken: 'sim-a',
    mode: 'cpu', difficulty: 'medium', joker: JOKER, now: 1700000000, rng, cpuSamples: SAMPLES,
  });
  game.agreeRoom(room, 0, rng); // CPU戦はホスト同意で開始
  let splits = 0;
  let showdowns = 0;
  let folds = 0;
  let steps = 0;
  while (room.status !== 'GAME_END' && steps < 10000) {
    steps++;
    if (room.status === 'HAND_END') {
      if (room.result.showdown) {
        showdowns++;
        if (room.result.winners.length > 1) splits++;
      } else folds++;
      game.nextHand(room, 0, rng);
      continue;
    }
    if (room.turn !== 0) throw new Error(`CPUの手番で停止: status=${room.status} turn=${room.turn}`);
    const me = room.players[0];
    const choice = cpu.chooseAction({
      hole: me.hand,
      board: room.board,
      pot: game.potOf(room),
      toCall: room.currentBet - me.bet,
      stack: me.chips,
      myBet: me.bet,
      currentBet: room.currentBet,
      minRaise: room.blinds.bb,
      joker: room.joker,
    }, { missRate: MISS_RATE, rng, samples: SAMPLES });
    game.applyAction(room, 0, { action: choice.action, amount: choice.amount }, rng);
  }
  if (room.status !== 'GAME_END') throw new Error('決着しませんでした');
  if (room.result.showdown) {
    showdowns++;
    if (room.result.winners.length > 1) splits++;
  } else folds++;
  return { hands: room.handNumber, splits, showdowns, folds, winner: room.result.gameWinner };
}

function main() {
  const started = Date.now();
  const results = [];
  for (let i = 0; i < MATCHES; i++) {
    results.push(playMatch(`sim-${i}`));
    if ((i + 1) % 100 === 0) console.error(`...${i + 1}/${MATCHES}試合`);
  }
  const hands = results.map((r) => r.hands).sort((a, b) => a - b);
  const mean = hands.reduce((s, x) => s + x, 0) / hands.length;
  const median = hands.length % 2
    ? hands[(hands.length - 1) / 2]
    : (hands[hands.length / 2 - 1] + hands[hands.length / 2]) / 2;
  const pct = (n) => `${(n / MATCHES * 100).toFixed(1)}%`;
  const within = (limit) => hands.filter((h) => h <= limit).length;
  const long = results.filter((r) => r.hands > 20);

  // ヒストグラム（5ハンド刻み）
  const buckets = new Map();
  for (const h of hands) {
    const b = Math.floor((h - 1) / 5) * 5 + 1;
    buckets.set(b, (buckets.get(b) || 0) + 1);
  }

  console.log(`CPU同士シミュレーション: ${MATCHES}試合、${JOKER ? '25枚（ジョーカーあり）' : '24枚（ジョーカーなし）'}、見逃し率${MISS_RATE * 100}%、MCサンプル${SAMPLES}回`);
  console.log(`決着までのハンド数: 平均${mean.toFixed(1)} / 中央値${median} / 最小${hands[0]} / 最大${hands[hands.length - 1]}`);
  console.log(`10ハンド以内: ${pct(within(10))} / 15ハンド以内: ${pct(within(15))} / 20ハンド以内: ${pct(within(20))} / 20ハンド超: ${long.length}試合（${pct(long.length)}）`);
  console.log('分布（5ハンド刻み）:');
  for (const [b, count] of [...buckets.entries()].sort((a, b2) => a[0] - b2[0])) {
    console.log(`  ${b}〜${b + 4}ハンド: ${count}試合（${pct(count)}）`);
  }
  const totalHands = hands.reduce((s, x) => s + x, 0);
  const totalSplits = results.reduce((s, r) => s + r.splits, 0);
  const totalShowdowns = results.reduce((s, r) => s + r.showdowns, 0);
  console.log(`全${totalHands}ハンド中 ショーダウン${totalShowdowns}回（うちスプリット${totalSplits}回、ショーダウン比${(totalSplits / totalShowdowns * 100).toFixed(1)}%）`);
  if (long.length) {
    const longSplits = long.reduce((s, r) => s + r.splits, 0);
    const longHands = long.reduce((s, r) => s + r.hands, 0);
    console.log(`20ハンド超の試合: 平均${(longHands / long.length).toFixed(1)}ハンド、`
      + `スプリット平均${(longSplits / long.length).toFixed(1)}回/試合`
      + `（全体平均${(totalSplits / MATCHES).toFixed(1)}回/試合）`);
  }
  console.log(`想定試合時間（1ハンド30〜45秒換算）: 平均${(mean * 30 / 60).toFixed(1)}〜${(mean * 45 / 60).toFixed(1)}分、`
    + `中央値${(median * 30 / 60).toFixed(1)}〜${(median * 45 / 60).toFixed(1)}分、`
    + `最大${(hands[hands.length - 1] * 30 / 60).toFixed(1)}〜${(hands[hands.length - 1] * 45 / 60).toFixed(1)}分`);
  console.log(`実行時間: ${((Date.now() - started) / 1000).toFixed(1)}秒`);
}

main();

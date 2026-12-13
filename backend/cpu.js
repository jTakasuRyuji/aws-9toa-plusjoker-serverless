'use strict';
/**
 * CPU対戦ロジック。
 *
 * 設計方針（2026-12-14 本人の指示）:
 *   まずフル攻略（正確な勝率計算＋ポットオッズ比較）を全部実装し、
 *   その上で「見逃し率」パラメータで難易度を調整する。
 *   見逃し率の確率で、最適行動ではなく次点行動を選ぶ。
 *   難易度は見逃し率の値で表現する（強=0% / 中=15% / 弱=35%）。
 *
 * 勝率（エクイティ）計算:
 *   - 場が4枚・5枚: 相手手札（＋残り場札）の全列挙で正確に計算
 *   - 場が0枚: 全列挙は約660万通りで重いためモンテカルロ（既定4,000回）。
 *     25枚デッキでは標準誤差約0.8%で、行動判断には十分。
 */
const { buildDeck, evaluate5, evaluate7, compareEval, CATEGORY_NAME } = require('./hand');

const DIFFICULTY = {
  strong: { label: '強', missRate: 0 },
  medium: { label: '中', missRate: 0.15 },
  weak: { label: '弱', missRate: 0.35 },
};

function combinations(arr, k) {
  const out = [];
  const idx = Array.from({ length: k }, (_, i) => i);
  if (k === 0) return [[]];
  if (arr.length < k) return out;
  for (;;) {
    out.push(idx.map((i) => arr[i]));
    let i = k - 1;
    while (i >= 0 && idx[i] === arr.length - k + i) i--;
    if (i < 0) break;
    idx[i]++;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
  return out;
}

/**
 * 勝率を計算する。戻り値 {equity, win, tie, loss, samples, exact}
 * equity = 勝ち + 引き分け×0.5（0〜1）
 */
function equity(hole, board, { rng = Math.random, samples = 4000, joker = true } = {}) {
  const known = new Set([...hole, ...board]);
  if (!joker && known.has('JOKER')) throw new Error('ジョーカーなしモードにジョーカーは含まれません');
  const rest = buildDeck(joker).filter((c) => !known.has(c));
  let win = 0; let tie = 0; let loss = 0;

  const mineCache = new Map();
  const theirsCache = new Map();
  const judge = (oppHole, fullBoard) => {
    const key = fullBoard.join(',');
    if (!mineCache.has(key)) mineCache.set(key, evaluate7([...hole, ...fullBoard]));
    const mine = mineCache.get(key);
    const tKey = [...oppHole, ...fullBoard].sort().join(',');
    if (!theirsCache.has(tKey)) theirsCache.set(tKey, evaluate7([...oppHole, ...fullBoard]));
    const theirs = theirsCache.get(tKey);
    const d = compareEval(mine, theirs);
    if (d > 0) win++; else if (d < 0) loss++; else tie++;
  };

  let exact = true;
  if (board.length === 5) {
    for (const opp of combinations(rest, 2)) judge(opp, board);
  } else if (board.length === 4) {
    for (const opp of combinations(rest, 2)) {
      const remain = rest.filter((c) => !opp.includes(c));
      for (const river of remain) judge(opp, [...board, river]);
    }
  } else if (board.length === 0) {
    exact = false;
    const pool = [...rest];
    for (let s = 0; s < samples; s++) {
      // 部分シャッフルで相手2枚＋場5枚を引く
      for (let i = 0; i < 7; i++) {
        const j = i + Math.floor(rng() * (pool.length - i));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      judge(pool.slice(0, 2), pool.slice(2, 7));
    }
  } else {
    throw new Error(`場の枚数が不正です: ${board.length}`);
  }
  const total = win + tie + loss;
  return { equity: (win + tie * 0.5) / total, win, tie, loss, samples: total, exact };
}

/**
 * 行動候補を期待値の高い順に並べる（フル攻略）。
 *
 * 状態入力:
 *   hole, board        CPUの手札と場
 *   pot                現在のポット総額（相手のベット込み、自分の追加拠出は含まない）
 *   toCall             コールに必要な追加チップ（0ならチェック可）
 *   stack              CPUの残りチップ
 *   myBet, currentBet  このラウンドの自分のベット額と最高ベット額
 *   minRaise           ベット/レイズの最小単位（=BB。既定1）
 *
 * 期待値モデル（簡易な相手モデル）:
 *   - チェック: equity × pot
 *   - コール:   equity × (pot + toCall) − toCall（ポットオッズ比較そのもの）
 *   - ベット/レイズ: 相手の勝率分布（平均1−equityの正規近似）から
 *     フォールド／コール／再レイズ確率を見積もり、コールレンジ相手の
 *     equityを割り引いて期待値を計算する
 *   - フォールド: 0
 * 候補はベットサイズ違いも含めて全て順位付けするので、
 * 「見逃し」時は自然に次点（サイズ違い・コール・フォールド等）が選ばれる。
 */
function rankActions(state, opts = {}) {
  const { hole, board, pot, toCall, stack } = state;
  const minRaise = state.minRaise || 1;
  const eq = equity(hole, board, { ...opts, joker: state.joker !== undefined ? state.joker : opts.joker });
  const e = eq.equity;
  const candidates = [];

  candidates.push({ action: 'fold', ev: 0, equity: e });
  if (toCall === 0) {
    candidates.push({ action: 'check', ev: e * pot, equity: e });
  } else if (stack > 0) {
    const callAmount = Math.min(toCall, stack);
    candidates.push({
      action: 'call', amount: callAmount,
      ev: e * (pot + callAmount) - callAmount, equity: e,
    });
  }

  // ベット/レイズ候補はパターン化する（2026-12-14 本人決定。UIと共通）:
  // ベット時はBBの2/3/6倍、レイズ時は現在のベット額の2/3/6倍まで引き上げ、
  // およびオールイン。スタック不足で届かない倍率は候補にしない
  // （オールインがその役割を果たす）。最小額未満のオールインも候補にする。
  const minAdd = toCall === 0 ? minRaise : toCall + minRaise;
  if (stack > toCall) {
    const base = (state.currentBet || 0) === 0 ? minRaise : state.currentBet;
    const sizes = new Set();
    for (const mult of [2, 3, 6]) {
      const add = base * mult - (state.myBet || 0);
      if (add >= minAdd && add < stack) sizes.add(add);
    }
    sizes.add(stack); // オールイン
    // 相手モデル: 相手の勝率は平均(1-e)・標準偏差0.18の正規分布近似。
    // 相手はポットオッズを満たす手でコールし、強い手（勝率68%以上）で再レイズする。
    // コールレンジ相手の自分の勝率は、相手レンジが強い分だけ割り引く。
    // 相手が既にベットしている場合は、相手レンジはランダムより強い前提にする
    const oppMean = toCall > 0 ? (1 - e) + e * 0.35 : 1 - e;
    const sd = 0.18;
    const phi = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);
    const Phi = (z) => 0.5 * (1 + Math.tanh(z * 0.7978845608 * (1 + 0.044715 * z * z)));
    for (const add of sizes) {
      if (add <= toCall || add > stack) continue;
      if (add < minAdd && add !== stack) continue; // 最小額未満はオールインのみ
      const oppAdd = add - toCall; // 相手がコールに必要な追加分
      const required = oppAdd / (pot + add + oppAdd); // 相手のコールに必要な勝率
      const zCall = (required - oppMean) / sd;
      const foldProb = Math.min(0.9, Math.max(0.02, Phi(zCall)));
      const zRaise = (0.68 - oppMean) / sd;
      let raiseProb = Math.min(0.5, Math.max(0, 1 - Phi(zRaise)));
      raiseProb = Math.min(raiseProb, 1 - foldProb);
      const callProb = 1 - foldProb - raiseProb;
      // コールレンジ（required〜0.68）に対する自分の勝率の割引
      const truncShift = callProb > 0.01
        ? sd * (phi(zCall) - phi(zRaise)) / callProb * 0.8
        : 0.2;
      const eCond = Math.max(0.03, e - truncShift);
      // 再レイズされたら原則フォールド（追加分を失う）。強い手だけ応戦する近似
      const raiseEv = e >= 0.75
        ? e * (pot + add + oppAdd * 2) - add - oppAdd
        : -add;
      // 残りストリートがある間は、チップを入れるリスク分を割り引く
      // （将来のベット・逆転リスクをモデルに入れていない補正）
      const riskPremium = (board.length === 0 ? 0.25 : board.length === 4 ? 0.15 : 0) * add;
      const ev = foldProb * pot
        + callProb * (eCond * (pot + add + oppAdd) - add)
        + raiseProb * raiseEv
        - riskPremium;
      candidates.push({
        action: (state.currentBet || 0) === 0 ? 'bet' : 'raise',
        amount: state.myBet + add, // ラウンド総ベット額で表現
        add, ev, equity: e,
      });
    }
  }

  // チェック可能な場面でフォールドが次点になるのは不自然なので除外
  const filtered = toCall === 0
    ? candidates.filter((c) => c.action !== 'fold')
    : candidates;
  filtered.sort((a, b) => b.ev - a.ev);
  return { candidates: filtered, equity: eq };
}

/**
 * CPUの行動を1つ選ぶ。見逃し率の確率で次点行動を選ぶ。
 * rng は [0,1) を返す関数（テストで固定可能）。
 */
function chooseAction(state, { missRate = 0, rng = Math.random, samples } = {}) {
  const { candidates, equity: eq } = rankActions(state, { rng, samples });
  const missed = candidates.length > 1 && rng() < missRate;
  const chosen = missed ? candidates[1] : candidates[0];
  return { ...chosen, missed, equity: eq.equity, candidates };
}

/** 文字列シードの決定的乱数（勝率表示がポーリングごとに揺れないように） */
function seededRng(seedString) {
  let h = 2166136261;
  for (const ch of seedString) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * アウツ抽出（場4枚・残り1枚の段階のみ）。
 * 引くと自分の役カテゴリが上がる残りカードを一覧する。
 * 相手の手札は使わない（残りカードは自分の手札＋場を除いた枚数:
 * 25枚モード19枚・24枚モード18枚。ジョーカーありモードで
 * ジョーカーが残っていればアウツ候補に含まれる）。
 * 現在の役は6枚（手札2＋場4）から作れる最強の5枚のカテゴリ。
 */
function outs(hole, board, { joker = true } = {}) {
  if (board.length !== 4) return null;
  const six = [...hole, ...board];
  let current = null;
  for (let i = 0; i < 6; i++) {
    const ev = evaluate5(six.filter((_, k) => k !== i));
    if (!current || compareEval(ev, current) > 0) current = ev;
  }
  const known = new Set(six);
  if (!joker && known.has('JOKER')) throw new Error('ジョーカーなしモードにジョーカーは含まれません');
  const deck = buildDeck(joker);
  const cards = [];
  for (const card of deck) {
    if (known.has(card)) continue;
    const ev = evaluate7([...six, card]);
    if (ev.category > current.category) cards.push({ card, name: ev.name });
  }
  return {
    currentName: current.name,
    currentCategory: current.category,
    cards: cards.map((c) => c.card),
    details: cards,
    count: cards.length,
    remaining: deck.length - six.length,
  };
}

module.exports = { DIFFICULTY, equity, rankActions, chooseAction, combinations, seededRng, outs, CATEGORY_NAME };

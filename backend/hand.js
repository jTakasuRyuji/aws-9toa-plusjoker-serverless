'use strict';
/**
 * ローカード捨てちゃったポーカー（aws-9toa-plusjoker-serverless）の役判定・ポット配分（純粋関数）。
 *
 * ルール（2026-12-14 本人決定、9toA版。ジョーカーあり/なしを選択可能）:
 * - 25枚デッキ: 4スート × 9,10,J,Q,K,A ＋ ジョーカー1枚（ワイルドカード）
 * - 24枚デッキ: ジョーカーなし。役序列は両モード共通（ファイブカードのみ
 *   成立しないため序列・表示から外れる）。全列挙による出現率検証と
 *   統一序列の判断理由は docs/design.md §2 参照
 * - 役順は出現率順に組み直した独自序列:
 *   ファイブカード > フラッシュ > ストレートフラッシュ > フォーカード
 *   > スリーカード > ツーペア > ストレート > ワンペア > ハイカード
 *   （7枚配布の実測出現率: ストレート34.3%が最頻出の完成役、
 *     フラッシュ1.3%はフォーカード7.1%よりレア。docs/design.md参照）
 * - フルハウスは存在しない（スリーカード＋ペアはスリーカードとして評価。
 *   ただしツーペアより上）
 * - ストレートは 9-10-J-Q-K / 10-J-Q-K-A の2通りのみ（Aは常時最強）
 * - ジョーカーは任意のカードとして使える。置換先が既存カードと重複してもよい
 *   （ファイブカード成立のため）。常に最強の役になるよう置換する。
 *
 * カード表記: ランク + スート1文字。例 'As' '10h' '9c' 'Kd'（s=♠ h=♥ d=♦ c=♣）、
 * ジョーカーは 'JOKER'。
 */

const SUITS = ['s', 'h', 'd', 'c'];
const RANKS = [9, 10, 11, 12, 13, 14]; // 11=J 12=Q 13=K 14=A
const RANK_LABEL = { 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const JOKER = 'JOKER';
const STRAIGHTS = [
  [9, 10, 11, 12, 13],
  [10, 11, 12, 13, 14],
];

// 出現率順の独自序列（数値が大きいほど強い）
const CATEGORY = {
  HIGH_CARD: 0,
  PAIR: 1,
  STRAIGHT: 2, // 最頻出の完成役（34.3%）なのでツーペアより弱い
  TWO_PAIR: 3,
  TRIPS: 4,
  FOUR: 5,
  STRAIGHT_FLUSH: 6,
  FLUSH: 7, // 1.3%とレアなためストレートフラッシュより強い
  FIVE: 8,
};
const CATEGORY_NAME = [
  'ハイカード', 'ワンペア', 'ストレート', 'ツーペア', 'スリーカード',
  'フォーカード', 'ストレートフラッシュ', 'フラッシュ', 'ファイブカード',
];

function buildDeck(withJoker = true) {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push(RANK_LABEL[rank] + suit);
  if (withJoker) deck.push(JOKER);
  return deck;
}

function parseCard(card) {
  if (card === JOKER) return { rank: null, suit: null, joker: true };
  const suit = card.slice(-1);
  const label = card.slice(0, -1);
  const rank = { J: 11, Q: 12, K: 13, A: 14 }[label] || Number(label);
  if (!SUITS.includes(suit) || !RANKS.includes(rank)) throw new Error(`不正なカード: ${card}`);
  return { rank, suit, joker: false };
}

const RANK_OF = {};
for (const c of buildDeck()) RANK_OF[c] = parseCard(c).rank;

/** ランク配列がストレート（2通りのみ）なら最高ランク、でなければnull */
function straightHighOfRanks(ranks) {
  const set = new Set(ranks);
  if (set.size !== 5) return null;
  for (let i = STRAIGHTS.length - 1; i >= 0; i--) {
    if (STRAIGHTS[i].every((r) => set.has(r))) return STRAIGHTS[i][4];
  }
  return null;
}

/**
 * ジョーカーなし5枚の評価（置換後のカード列もここで評価する。
 * 置換先の重複カードがあり得るため、ランク・スート配列で受け取る）。
 * 分類の優先順位に注意: ストレートフラッシュは「フラッシュ」ではなく
 * ストレートフラッシュとして分類する（序列上はフラッシュが上だが、
 * 同じ5枚が両方に該当する場合はストレートフラッシュの名で評価する）。
 * 7枚から選ぶ場合は、別の5枚でフラッシュが作れればそちらが勝つ。
 */
function evaluate5Real(ranksIn, suitsIn) {
  const ranks = [...ranksIn].sort((a, b) => b - a);
  const isFlush = suitsIn.every((s) => s === suitsIn[0]);
  const straightHigh = straightHighOfRanks(ranks);
  const counts = new Array(15).fill(0);
  for (const r of ranks) counts[r]++;
  const groups = [];
  for (let r = 14; r >= 9; r--) if (counts[r]) groups.push({ rank: r, count: counts[r] });
  groups.sort((a, b) => b.count - a.count || b.rank - a.rank);
  const kickers = (exclude) => ranks.filter((r) => !exclude.includes(r));
  const result = (category, tiebreak) => ({ category, name: CATEGORY_NAME[category], tiebreak });

  if (groups[0].count === 5) return result(CATEGORY.FIVE, [groups[0].rank]);
  if (isFlush && straightHigh) return result(CATEGORY.STRAIGHT_FLUSH, [straightHigh]);
  if (groups[0].count === 4) {
    return result(CATEGORY.FOUR, [groups[0].rank, ...kickers([groups[0].rank])]);
  }
  if (isFlush) return result(CATEGORY.FLUSH, ranks);
  if (groups[0].count === 3) {
    // フルハウスは存在しない。ペア部分はキッカーとしてそのまま比較する
    return result(CATEGORY.TRIPS, [groups[0].rank, ...kickers([groups[0].rank])]);
  }
  if (groups[0].count === 2 && groups[1].count === 2) {
    const pairs = [groups[0].rank, groups[1].rank].sort((a, b) => b - a);
    return result(CATEGORY.TWO_PAIR, [...pairs, ...kickers(pairs)]);
  }
  if (straightHigh) return result(CATEGORY.STRAIGHT, [straightHigh]);
  if (groups[0].count === 2) {
    return result(CATEGORY.PAIR, [groups[0].rank, ...kickers([groups[0].rank])]);
  }
  return result(CATEGORY.HIGH_CARD, ranks);
}

/** 評価結果の比較。aが強ければ正、弱ければ負、同等は0 */
function compareEval(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const len = Math.max(a.tiebreak.length, b.tiebreak.length);
  for (let i = 0; i < len; i++) {
    const d = (a.tiebreak[i] || 0) - (b.tiebreak[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * 5枚を評価する。ジョーカーがあれば全24通りの置換（重複カード可）を試し、
 * 最強の役を採用する。戻り値 {category, name, tiebreak:number[]}
 */
function evaluate5(cards) {
  if (cards.length !== 5) throw new Error('evaluate5は5枚専用です');
  const real = cards.filter((c) => c !== JOKER);
  const ranks = real.map((c) => RANK_OF[c]);
  const suits = real.map((c) => c.slice(-1));
  if (real.length === 5) return evaluate5Real(ranks, suits);
  let best = null;
  for (const rank of RANKS) {
    for (const suit of SUITS) {
      const ev = evaluate5Real([...ranks, rank], [...suits, suit]);
      if (!best || compareEval(ev, best) > 0) best = ev;
    }
  }
  return best;
}

/** 7枚（手札2＋場5）から最強の5枚を選ぶ。全21通り評価（参照実装）。 */
function evaluate7Brute(cards) {
  if (cards.length !== 7) throw new Error('evaluate7は7枚専用です');
  let best = null;
  for (let i = 0; i < 7; i++) {
    for (let j = i + 1; j < 7; j++) {
      const five = cards.filter((_, k) => k !== i && k !== j);
      const ev = evaluate5(five);
      if (!best || compareEval(ev, best) > 0) best = { ...ev, best5: five };
    }
  }
  return best;
}

/**
 * 7枚評価の直接実装（高速版）。勝率計算で大量に呼ぶため全21通りを避ける。
 * カテゴリ・タイブレークは evaluate7Brute と一致することをテストで検証している。
 * best5 は返さない（必要な場面では evaluate7Brute を使う）。
 *
 * 序列が出現率順のため、判定順序もそれに合わせる:
 * ファイブ > フラッシュ > SF > フォー > スリー > ツーペア > ストレート > ペア > ハイ。
 * フラッシュ判定では「ストレートフラッシュに分類される5枚」しか作れない場合を
 * 除外する（その場合はSFとして評価される）。ジョーカーがある場合は
 * 重複ランクへの置換で常に非ストレートのフラッシュが作れる。
 */
function evaluate7(cards) {
  if (cards.length !== 7) throw new Error('evaluate7は7枚専用です');
  const hasJoker = cards.includes(JOKER);
  const real = cards.filter((c) => c !== JOKER);
  const ranks = real.map((c) => RANK_OF[c]);
  const counts = new Array(15).fill(0);
  for (const r of ranks) counts[r]++;
  const groups = [];
  for (let r = 14; r >= 9; r--) if (counts[r]) groups.push({ rank: r, count: counts[r] });
  groups.sort((a, b) => b.count - a.count || b.rank - a.rank);
  const result = (category, tiebreak) => ({ category, name: CATEGORY_NAME[category], tiebreak });
  const othersDesc = (excludeRanks, n) => ranks
    .filter((r) => !excludeRanks.includes(r)).sort((a, b) => b - a).slice(0, n);
  const lexCompare = (a, b) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d !== 0) return d;
    }
    return 0;
  };

  // ファイブカード: 4枚同ランク＋ジョーカーのみ（通常カードは4スートまで）
  if (hasJoker && groups[0].count === 4) {
    return result(CATEGORY.FIVE, [groups[0].rank]);
  }

  // フラッシュ候補: 同スート5枚（ジョーカー置換含む）で、
  // ストレートフラッシュに分類されないものの最強タイブレーク
  const suitedBySuit = { s: [], h: [], d: [], c: [] };
  for (const c of real) suitedBySuit[c.slice(-1)].push(RANK_OF[c]);
  for (const suit of SUITS) suitedBySuit[suit].sort((a, b) => b - a);
  let flushTiebreak = null;
  for (const suit of SUITS) {
    const suited = suitedBySuit[suit];
    const candidates = [];
    if (suited.length >= 5) {
      // 同スートから5枚選ぶ全通り（最大6通り）。ストレート形はSF分類なので除外
      for (let drop = 0; drop < suited.length; drop++) {
        const five = suited.filter((_, i) => i !== drop).slice(0, 5);
        if (five.length === 5 && !straightHighOfRanks(five)) candidates.push(five);
      }
      if (suited.length === 5 && !straightHighOfRanks(suited)) candidates.push(suited);
    }
    if (hasJoker && suited.length >= 4) {
      // 同スートから4枚選ぶ全通り × ジョーカー置換ランク6通り（重複可）。
      // 上位4枚固定では、ストレート形を避けるために下位カードを使う
      // 候補（例: KQJ9+ジョーカー→Aでフラッシュ）を取りこぼす。
      const n = suited.length;
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++)
        for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
          const four = [suited[a], suited[b], suited[c], suited[d]];
          for (let ri = RANKS.length - 1; ri >= 0; ri--) {
            const five = [...four, RANKS[ri]].sort((x, y) => y - x);
            if (!straightHighOfRanks(five)) { candidates.push(five); break; }
          }
        }
    }
    for (const cand of candidates) {
      if (!flushTiebreak || lexCompare(cand, flushTiebreak) > 0) flushTiebreak = cand;
    }
  }
  if (flushTiebreak) return result(CATEGORY.FLUSH, flushTiebreak);

  // ストレートフラッシュ（ジョーカーがある場合は上のフラッシュが常に成立する）
  for (const suit of SUITS) {
    const suited = suitedBySuit[suit];
    if (suited.length >= 5) {
      const set = new Set(suited);
      for (let i = STRAIGHTS.length - 1; i >= 0; i--) {
        if (STRAIGHTS[i].every((r) => set.has(r))) {
          return result(CATEGORY.STRAIGHT_FLUSH, [STRAIGHTS[i][4]]);
        }
      }
    }
  }

  // フォーカード: 自然な4枚、またはスリー＋ジョーカー
  if (groups[0].count === 4) {
    return result(CATEGORY.FOUR, [groups[0].rank, ...othersDesc([groups[0].rank], 1)]);
  }
  if (hasJoker && groups[0].count === 3) {
    return result(CATEGORY.FOUR, [groups[0].rank, ...othersDesc([groups[0].rank], 1)]);
  }

  // スリーカード: 自然な3枚（フルハウス形含む）、またはペア＋ジョーカー
  if (groups[0].count === 3) {
    return result(CATEGORY.TRIPS, [groups[0].rank, ...othersDesc([groups[0].rank], 2)]);
  }
  if (hasJoker && groups[0].count === 2) {
    return result(CATEGORY.TRIPS, [groups[0].rank, ...othersDesc([groups[0].rank], 2)]);
  }

  // ツーペア（ジョーカーがあればペアがスリーになるためここには来ない）
  const pairs = groups.filter((g) => g.count === 2).map((g) => g.rank).sort((a, b) => b - a);
  if (pairs.length >= 2) {
    return result(CATEGORY.TWO_PAIR, [pairs[0], pairs[1], ...othersDesc([pairs[0], pairs[1]], 1)]);
  }

  // ストレート: 2通りのうち、実カード＋ジョーカー1枚で補完できる最強のもの
  const rankSet = new Set(ranks);
  for (let i = STRAIGHTS.length - 1; i >= 0; i--) {
    const missing = STRAIGHTS[i].filter((r) => !rankSet.has(r)).length;
    if (missing === 0 || (missing === 1 && hasJoker)) {
      return result(CATEGORY.STRAIGHT, [STRAIGHTS[i][4]]);
    }
  }

  if (pairs.length === 1) {
    return result(CATEGORY.PAIR, [pairs[0], ...othersDesc([pairs[0]], 3)]);
  }
  if (hasJoker) {
    // ジョーカーで最高ランクのペアを作る
    const top = Math.max(...ranks);
    return result(CATEGORY.PAIR, [top, ...othersDesc([top], 3)]);
  }
  return result(CATEGORY.HIGH_CARD, [...ranks].sort((a, b) => b - a).slice(0, 5));
}

/**
 * ポット配分（サイドポット＋スプリット端数処理）。
 *
 * @param {object} args
 * @param {number[]} args.committed 各プレイヤーのこのハンドの総拠出（ブラインド含む）
 * @param {boolean[]} args.folded フォールド済みか
 * @param {(object|null)[]} args.evals ショーダウン評価（フォールド者はnull可）。
 *   フォールドで決着した場合は勝者1人に evals[winner]={category:99,...} 等を渡すか、
 *   winnersOverride を使う。
 * @param {number[]} [args.winnersOverride] フォールド決着時の勝者（全ポット取得。
 *   ただし未コールの超過分は拠出者へ返却される）
 * @param {number} args.dealerIdx ディーラー位置（端数配分の起点）
 * @returns {{payouts:number[], pots:{amount:number, eligible:number[], winners:number[]}[]}}
 *   payouts[i] = プレイヤーiが受け取るチップ総数（返却分含む）。合計は committed 合計と一致。
 *
 * 端数処理（設計メモ§3）: 余りはディーラーから反時計回りに近い勝者から1枚ずつ。
 * 座席番号は時計回りに増える前提で、反時計回り = 番号が減る方向として
 * dealerIdx-1, dealerIdx-2, ... の順に優先する。
 */
function computePayouts({ committed, folded, evals, winnersOverride, dealerIdx }) {
  const n = committed.length;
  const payouts = new Array(n).fill(0);
  const pots = [];

  // 拠出額の層ごとにサイドポットを切り分ける
  const levels = [...new Set(committed.filter((c) => c > 0))].sort((a, b) => a - b);
  let prev = 0;
  for (const level of levels) {
    const contributors = [];
    for (let i = 0; i < n; i++) if (committed[i] >= level) contributors.push(i);
    const amount = (level - prev) * contributors.length;
    prev = level;
    if (amount === 0) continue;

    if (contributors.length === 1) {
      // 誰もコールしていない超過分は拠出者へ返却
      payouts[contributors[0]] += amount;
      pots.push({ amount, eligible: contributors, winners: contributors, refund: true });
      continue;
    }
    const eligible = contributors.filter((i) => !folded[i]);
    let winners;
    if (winnersOverride) {
      winners = eligible.filter((i) => winnersOverride.includes(i));
      if (winners.length === 0) winners = eligible;
    } else {
      let best = null;
      for (const i of eligible) {
        if (!best || compareEval(evals[i], best) > 0) best = evals[i];
      }
      winners = eligible.filter((i) => compareEval(evals[i], best) === 0);
    }
    const share = Math.floor(amount / winners.length);
    let remainder = amount - share * winners.length;
    for (const w of winners) payouts[w] += share;
    // 端数: ディーラーから反時計回りに近い勝者順
    const order = [];
    for (let k = 1; k <= n; k++) order.push(((dealerIdx - k) % n + n) % n);
    for (const idx of order) {
      if (remainder === 0) break;
      if (winners.includes(idx)) { payouts[idx] += 1; remainder -= 1; }
    }
    pots.push({ amount, eligible, winners });
  }
  return { payouts, pots };
}

module.exports = {
  SUITS, RANKS, RANK_LABEL, JOKER, STRAIGHTS, CATEGORY, CATEGORY_NAME,
  buildDeck, parseCard, evaluate5, evaluate7, evaluate7Brute, compareEval, computePayouts,
};

/**
 * ちゃいぽ 共通ゲームロジック
 * サーバー（Node.js）とクライアント（ブラウザ）の両方で使用
 */
(function(exports) {
  'use strict';

  // ===== 定数 =====
  const SUITS = ['♠','♥','♦','♣'];
  const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
  const RANK_VALUE = {2:2,3:3,4:4,5:5,6:6,7:7,8:8,9:9,10:10,J:11,Q:12,K:13,A:14};
  const SUIT_ORDER = {'♠':0,'♥':1,'♦':2,'♣':3,'★':4};
  const SUIT_CSS_CLASS = {'♠':'c-spade','♥':'c-heart','♦':'c-diamond','♣':'c-club'};

  // ===== カードユーティリティ =====

  /** カードの一意ID */
  function cardId(card) {
    return card.isJoker ? `JK_${card._id}` : `${card.rank}${card.suit}`;
  }

  /** デッキ生成（ジョーカー枚数指定） */
  function createDeck(jokerCount) {
    const deck = [];
    for (const suit of SUITS)
      for (const rank of RANKS)
        deck.push({ suit, rank, isJoker: false });
    for (let i = 0; i < jokerCount; i++)
      deck.push({ suit: '★', rank: 'JK', isJoker: true, _id: i });
    return shuffle(deck);
  }

  /** 配列シャッフル（Fisher-Yates） */
  function shuffle(array) {
    for (let i = array.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
  }

  /** カードをソート（スート順 or 数字順） */
  function sortCards(cards, mode) {
    return [...cards].sort((a, b) => {
      if (a.isJoker) return 1;
      if (b.isJoker) return -1;
      if (mode === 'rank') {
        const rd = RANK_VALUE[b.rank] - RANK_VALUE[a.rank];
        return rd !== 0 ? rd : SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
      }
      const sd = SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
      return sd !== 0 ? sd : RANK_VALUE[b.rank] - RANK_VALUE[a.rank];
    });
  }

  // ===== 役判定ヘルパー =====

  /** ランクの出現回数をグループ化（出現数降順→ランク降順） */
  function groupRanks(rankValues) {
    const counts = {};
    for (const r of rankValues) counts[r] = (counts[r] || 0) + 1;
    return Object.entries(counts)
      .map(([rank, count]) => [+rank, count])
      .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  }

  /** ストレート判定 */
  function isStraight(rankValues) {
    const unique = [...new Set(rankValues)].sort((a, b) => b - a);
    if (unique.length !== 5) return false;
    // 通常のストレート
    if (unique[0] - unique[4] === 4) return true;
    // ホイール（A-2-3-4-5）
    if (unique[0] === 14 && unique[1] === 5 && unique[4] === 2) return true;
    return false;
  }

  /** ストレートの最高ランク */
  function straightHighCard(rankValues) {
    const unique = [...new Set(rankValues)].sort((a, b) => b - a);
    return (unique[0] === 14 && unique[1] === 5) ? 5 : unique[0];
  }

  /** キッカーのスコア化（グループ配列のstartIndex以降を数値化） */
  function kickerScore(groups, startIndex) {
    let score = 0, multiplier = 1;
    for (let i = groups.length - 1; i >= startIndex; i--) {
      score += groups[i][0] * multiplier;
      multiplier *= 100;
    }
    return score;
  }

  /** 全ランクのスコア化（ハイカード・フラッシュ用） */
  function allRanksScore(rankValues) {
    let score = 0, multiplier = 1;
    for (let i = rankValues.length - 1; i >= 0; i--) {
      score += rankValues[i] * multiplier;
      multiplier *= 100;
    }
    return score;
  }

  // ===== 5枚ハンド判定 =====

  /** 5枚ハンドの役判定（ジョーカーなし） */
  function evaluateNormal5(cards) {
    const ranks = cards.map(c => RANK_VALUE[c.rank]).sort((a, b) => b - a);
    const suits = cards.map(c => c.suit);
    const isFlush = suits.every(s => s === suits[0]);
    const straight = isStraight(ranks);
    const groups = groupRanks(ranks);

    if (isFlush && straight) {
      const high = straightHighCard(ranks);
      return { rank: high === 14 ? 9 : 8, score: high,
        name: high === 14 ? 'ロイヤルストレートフラッシュ' : 'ストレートフラッシュ' };
    }
    if (groups[0][1] === 4)
      return { rank: 7, score: groups[0][0] * 100 + groups[1][0], name: 'フォーカード' };
    if (groups[0][1] === 3 && groups[1][1] === 2)
      return { rank: 6, score: groups[0][0] * 100 + groups[1][0], name: 'フルハウス' };
    if (isFlush)
      return { rank: 5, score: allRanksScore(ranks), name: 'フラッシュ' };
    if (straight)
      return { rank: 4, score: straightHighCard(ranks), name: 'ストレート' };
    if (groups[0][1] === 3)
      return { rank: 3, score: groups[0][0] * 10000 + kickerScore(groups, 1), name: 'スリーカード' };
    if (groups[0][1] === 2 && groups[1][1] === 2)
      return { rank: 2, score: Math.max(groups[0][0], groups[1][0]) * 10000 +
        Math.min(groups[0][0], groups[1][0]) * 100 + groups[2][0], name: 'ツーペア' };
    if (groups[0][1] === 2)
      return { rank: 1, score: groups[0][0] * 10000 + kickerScore(groups, 1), name: 'ワンペア' };
    return { rank: 0, score: allRanksScore(ranks), name: 'ハイカード' };
  }

  /** 5枚ハンドの役判定（ジョーカーあり） */
  function evaluateJoker5(normalCards, jokerCount) {
    // ファイブカード判定（同ランク4枚+ジョーカー）
    if (jokerCount >= 1) {
      const ranks = normalCards.map(c => RANK_VALUE[c.rank]);
      const counts = {};
      for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
      for (const [r, c] of Object.entries(counts)) {
        if (+c + jokerCount >= 5) return { rank: 10, score: +r, name: 'ファイブカード' };
      }
    }

    // 既存カードを除外した候補カードで総当たり
    let best = { rank: -1, score: -1 };
    const existing = new Set(normalCards.map(c => c.rank + c.suit));
    const candidates = [];
    for (const s of SUITS)
      for (const r of RANKS)
        if (!existing.has(r + s)) candidates.push({ suit: s, rank: r, isJoker: false });

    if (jokerCount === 1) {
      for (const t of candidates) {
        const ev = evaluateNormal5([...normalCards, t]);
        if (compareHands(ev, best) > 0) best = ev;
      }
    } else if (jokerCount === 2) {
      for (const t1 of candidates) for (const t2 of candidates) {
        const ev = evaluateNormal5([...normalCards, t1, t2]);
        if (compareHands(ev, best) > 0) best = ev;
      }
    } else {
      best = { rank: 9, score: 14, name: 'ロイヤルストレートフラッシュ' };
    }
    return best;
  }

  /** 5枚ハンド判定（メインエントリ） */
  function evaluateHand5(cards) {
    if (cards.length < 5) return { rank: -1, score: 0, name: '' };
    const jokers = cards.filter(c => c.isJoker).length;
    const normals = cards.filter(c => !c.isJoker);
    return jokers === 0 ? evaluateNormal5(cards) : evaluateJoker5(normals, jokers);
  }

  // ===== 3枚ハンド判定（フロント） =====

  /** 3枚ハンドの役判定（ジョーカーなし） */
  function evaluateNormal3(cards) {
    const ranks = cards.map(c => RANK_VALUE[c.rank]).sort((a, b) => b - a);
    const groups = groupRanks(ranks);
    if (groups[0][1] === 3)
      return { rank: 3, score: groups[0][0], name: 'スリーカード' };
    if (groups[0][1] === 2)
      return { rank: 1, score: groups[0][0] * 100 + groups[1][0], name: 'ワンペア' };
    return { rank: 0, score: allRanksScore(ranks), name: 'ハイカード' };
  }

  /** 3枚ハンドの役判定（ジョーカーあり） */
  function evaluateJoker3(normalCards, jokerCount) {
    let best = { rank: -1, score: -1 };
    const existing = new Set(normalCards.map(c => c.rank + c.suit));
    const candidates = [];
    for (const s of SUITS)
      for (const r of RANKS)
        if (!existing.has(r + s)) candidates.push({ suit: s, rank: r, isJoker: false });

    if (jokerCount === 1) {
      for (const t of candidates) {
        const ev = evaluateNormal3([...normalCards, t]);
        if (compareHands(ev, best) > 0) best = ev;
      }
    } else if (jokerCount === 2) {
      for (const t1 of candidates) for (const t2 of candidates) {
        const ev = evaluateNormal3([...normalCards, t1, t2]);
        if (compareHands(ev, best) > 0) best = ev;
      }
    } else {
      best = { rank: 3, score: 14, name: 'スリーカード' };
    }
    return best;
  }

  /** 3枚ハンド判定（メインエントリ） */
  function evaluateHand3(cards) {
    if (cards.length < 3) return { rank: -1, score: 0, name: '' };
    const jokers = cards.filter(c => c.isJoker).length;
    const normals = cards.filter(c => !c.isJoker);
    return jokers === 0 ? evaluateNormal3(cards) : evaluateJoker3(normals, jokers);
  }

  // ===== ハンド比較 =====

  /** 2つのハンドを比較（正:a勝ち, 負:b勝ち, 0:引き分け） */
  function compareHands(a, b) {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.score - b.score;
  }

  // ===== ロイヤリティ（ボーナス点） =====

  /** 指定行のロイヤリティ点数を計算 */
  function calcRoyalty(row, handEval) {
    if (row === 'back') {
      if (handEval.rank === 10) return 50;  // ファイブカード
      if (handEval.rank === 9) return 25;   // ロイヤルストレートフラッシュ
      if (handEval.rank === 8) return 15;   // ストレートフラッシュ
      if (handEval.rank === 7) return 10;   // フォーカード
      if (handEval.rank === 6) return 6;    // フルハウス
      if (handEval.rank === 5) return 4;    // フラッシュ
      if (handEval.rank === 4) return 2;    // ストレート
      return 0;
    }
    if (row === 'middle') {
      if (handEval.rank === 10) return 100; // ファイブカード
      if (handEval.rank === 9) return 50;   // ロイヤルストレートフラッシュ
      if (handEval.rank === 8) return 30;   // ストレートフラッシュ
      if (handEval.rank === 7) return 20;   // フォーカード
      if (handEval.rank === 6) return 12;   // フルハウス
      if (handEval.rank === 5) return 8;    // フラッシュ
      if (handEval.rank === 4) return 4;    // ストレート
      if (handEval.rank === 3) return 2;    // スリーカード
      return 0;
    }
    // フロント
    if (handEval.rank === 3) return handEval.score - 2 + 10; // スリーカード: 222=10 〜 AAA=22
    if (handEval.rank === 1) {
      const pairRank = Math.floor(handEval.score / 100);
      return pairRank >= 6 ? pairRank - 5 : 0; // 66=1 〜 AA=9
    }
    return 0;
  }

  // ===== ファウル・ファンタジーランド =====

  /**
   * 役のメインランクを抽出（ペアならペアの数字、トリップスならトリップスの数字）
   * ミドル(5枚)とフロント(3枚)のクロス比較用
   * 3枚ペア: score = pairRank*100 + kicker
   * 5枚ペア: score = pairRank*10000 + kickerScore
   * 3枚トリップス: score = tripRank
   * 5枚トリップス: score = tripRank*10000 + kickerScore
   */
  function getMainRank(cards, handEval) {
    if (handEval.rank <= 0) return 0; // ハイカード: メインランクなし、同ランクならOK
    // カードからグループ化してメインペア/トリップスのランクを直接取得
    const ranks = cards.filter(c => !c.isJoker).map(c => RANK_VALUE[c.rank]);
    const counts = {};
    for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
    // 最も多い枚数のグループのランクを返す
    let mainRank = 0, mainCount = 0;
    for (const [r, c] of Object.entries(counts)) {
      if (c > mainCount || (c === mainCount && +r > mainRank)) {
        mainCount = c; mainRank = +r;
      }
    }
    return mainRank;
  }

  /** ファウル判定（バック≧ミドル≧フロントに違反しているか） */
  function isFouled(player) {
    if (player.front.length !== 3 || player.middle.length !== 5 || player.back.length !== 5) return false;
    const evalFront = evaluateHand3(player.front);
    const evalMiddle = evaluateHand5(player.middle);
    const evalBack = evaluateHand5(player.back);
    // バック vs ミドル（両方5枚なので直接比較）
    if (compareHands(evalBack, evalMiddle) < 0) return true;
    // ミドル vs フロント（枚数が違うのでランク→メインランクで比較）
    if (evalMiddle.rank > evalFront.rank) return false; // ミドルの役が上 → OK
    if (evalMiddle.rank < evalFront.rank) return true;  // フロントの役が上 → ファウル
    // 同じ役ランクの場合: メインランク（ペアの数字等）で比較
    const middleMain = getMainRank(player.middle, evalMiddle);
    const frontMain = getMainRank(player.front, evalFront);
    if (middleMain < frontMain) return true; // フロントの方が強い → ファウル
    return false;
  }

  /** ファンタジーランド突入判定（配布枚数を返す、0なら非突入） */
  function checkFantasylandEntry(player) {
    if (isFouled(player)) return 0;
    const evalFront = evaluateHand3(player.front);
    if (evalFront.rank === 3) return 17;  // スリーカード → 17枚
    if (evalFront.rank === 1) {
      const pairRank = Math.floor(evalFront.score / 100);
      if (pairRank === 14) return 16;     // AA → 16枚
      if (pairRank === 13) return 15;     // KK → 15枚
      if (pairRank >= 12) return 14;      // QQ → 14枚
    }
    return 0;
  }

  /** ファンタジーランド滞在判定 */
  function checkFantasylandStay(player) {
    if (isFouled(player)) return false;
    const evalFront = evaluateHand3(player.front);
    const evalMiddle = evaluateHand5(player.middle);
    const evalBack = evaluateHand5(player.back);
    // フロント:スリーカード / ミドル:フルハウス以上 / バック:フォーカード以上
    return evalFront.rank === 3 || evalMiddle.rank >= 6 || evalBack.rank >= 7;
  }

  // ===== スコアリング =====

  /** ラウンドのスコアを計算（全プレイヤー対戦） */
  function scoreRound(players) {
    const n = players.length;

    // 各プレイヤーの役を評価
    const evals = players.map(p => ({
      front: evaluateHand3(p.front),
      middle: evaluateHand5(p.middle),
      back: evaluateHand5(p.back),
      fouled: isFouled(p)
    }));

    const roundScores = new Array(n).fill(0);

    // ロイヤリティ詳細
    const royaltyDetails = evals.map(e => {
      if (e.fouled) return { front: 0, middle: 0, back: 0, total: 0 };
      const f = calcRoyalty('front', e.front);
      const m = calcRoyalty('middle', e.middle);
      const b = calcRoyalty('back', e.back);
      return { front: f, middle: m, back: b, total: f + m + b };
    });
    const royalties = royaltyDetails.map(r => r.total);

    // 対戦詳細
    const details = Array.from({ length: n }, () => ({
      rowWins: { front: 0, middle: 0, back: 0 },
      rowLosses: { front: 0, middle: 0, back: 0 },
      scoop: 0, scooped: 0, royaltyNet: 0, rowNet: 0
    }));

    // 全ペアで対戦
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let iWins = 0, jWins = 0;

        // 両方ファウル → 何もなし
        if (evals[i].fouled && evals[j].fouled) continue;

        // 片方ファウル → 相手の全勝ち
        if (evals[i].fouled) {
          roundScores[j] += 6 + royalties[j]; roundScores[i] -= (6 + royalties[j]);
          for (const row of ['front','middle','back']) { details[j].rowWins[row]++; details[i].rowLosses[row]++; }
          details[j].scoop++; details[i].scooped++;
          details[j].rowNet += 3; details[i].rowNet -= 3;
          details[j].royaltyNet += royalties[j]; details[i].royaltyNet -= royalties[j];
          continue;
        }
        if (evals[j].fouled) {
          roundScores[i] += 6 + royalties[i]; roundScores[j] -= (6 + royalties[i]);
          for (const row of ['front','middle','back']) { details[i].rowWins[row]++; details[j].rowLosses[row]++; }
          details[i].scoop++; details[j].scooped++;
          details[i].rowNet += 3; details[j].rowNet -= 3;
          details[i].royaltyNet += royalties[i]; details[j].royaltyNet -= royalties[i];
          continue;
        }

        // 各行で比較
        for (const row of ['front','middle','back']) {
          const cmp = compareHands(evals[i][row], evals[j][row]);
          if (cmp > 0) { roundScores[i]++; roundScores[j]--; iWins++; details[i].rowWins[row]++; details[j].rowLosses[row]++; }
          else if (cmp < 0) { roundScores[j]++; roundScores[i]--; jWins++; details[j].rowWins[row]++; details[i].rowLosses[row]++; }
        }

        // スクープボーナス
        if (iWins === 3) { roundScores[i] += 3; roundScores[j] -= 3; details[i].scoop++; details[j].scooped++; }
        if (jWins === 3) { roundScores[j] += 3; roundScores[i] -= 3; details[j].scoop++; details[i].scooped++; }

        // ロイヤリティ差分
        roundScores[i] += royalties[i] - royalties[j];
        roundScores[j] += royalties[j] - royalties[i];
        details[i].royaltyNet += royalties[i] - royalties[j];
        details[j].royaltyNet += royalties[j] - royalties[i];
      }
    }

    // 行勝敗ネット計算
    for (let i = 0; i < n; i++) {
      const d = details[i];
      d.rowNet = (d.rowWins.front + d.rowWins.middle + d.rowWins.back)
               - (d.rowLosses.front + d.rowLosses.middle + d.rowLosses.back);
    }

    return { roundScores, evals, royalties, ryDetail: royaltyDetails, details };
  }

  // ===== ポジション =====

  /** ターン順序を取得（UTGが先頭、BTNが末尾） */
  function getTurnOrder(buttonIndex, playerCount) {
    const order = [];
    for (let i = 1; i <= playerCount; i++) {
      order.push((buttonIndex + i) % playerCount);
    }
    return order;
  }

  /** ポジションラベルを取得 */
  function getPositionLabel(playerIndex, buttonIndex, playerCount) {
    const offset = (playerIndex - buttonIndex + playerCount) % playerCount;
    if (offset === 0) return 'BTN';
    if (playerCount === 2) return 'UTG';
    return offset === 1 ? 'UTG' : 'CO';
  }

  // ===== エクスポート =====
  exports.SUITS = SUITS;
  exports.RANKS = RANKS;
  exports.RANK_VALUE = RANK_VALUE;
  exports.SUIT_ORDER = SUIT_ORDER;
  exports.SUIT_CSS_CLASS = SUIT_CSS_CLASS;
  exports.cardId = cardId;
  exports.createDeck = createDeck;
  exports.shuffle = shuffle;
  exports.sortCards = sortCards;
  exports.evaluateHand5 = evaluateHand5;
  exports.evaluateHand3 = evaluateHand3;
  exports.compareHands = compareHands;
  exports.calcRoyalty = calcRoyalty;
  exports.isFouled = isFouled;
  exports.checkFantasylandEntry = checkFantasylandEntry;
  exports.checkFantasylandStay = checkFantasylandStay;
  exports.scoreRound = scoreRound;
  exports.getTurnOrder = getTurnOrder;
  exports.getPositionLabel = getPositionLabel;

})(typeof module !== 'undefined' ? module.exports : (window.GameLogic = {}));

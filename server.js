/**
 * ちゃいぽオンライン サーバー
 * パイナップル・オープンフェイス・チャイニーズポーカー
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const GL = require('./public/game-logic.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

// ===== ルーム管理 =====
const rooms = {};
const RECONNECT_TIMEOUT = 100000; // 再接続猶予: 100秒
const disconnectTimers = {}; // playerId -> timer

/** HTMLエスケープ（XSS対策） */
function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** プレイヤー名のサニタイズ（空白トリム、最大12文字、HTMLエスケープ） */
function sanitizeName(name) {
  if (typeof name !== 'string') return '';
  return escapeHtml(name.trim().slice(0, 12));
}

/** 5文字のルームコード生成 */
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms[code]);
  return code;
}

/** プレイヤーID生成 */
function generatePlayerId() {
  return `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/** 新規プレイヤーオブジェクト作成 */
function createPlayer(id, socketId, name) {
  return {
    id, socketId, name,
    hand: [], front: [], middle: [], back: [],
    totalScore: 0, fantasyland: false, flCards: 0,
    isCPU: false, flDone: false
  };
}

// ===== CPU AI =====

/** CPU: 初期5枚配置（強い順にバック→ミドル→フロント） */
function cpuPlaceInitial(player) {
  const cards = [...player.hand];
  cards.sort((a, b) => {
    if (a.isJoker) return -1; if (b.isJoker) return 1;
    return GL.RANK_VALUE[b.rank] - GL.RANK_VALUE[a.rank];
  });
  const placements = [];
  for (let i = 0; i < cards.length; i++) {
    if (i < 2)      placements.push({ cid: GL.cardId(cards[i]), row: 'back' });
    else if (i < 4)  placements.push({ cid: GL.cardId(cards[i]), row: 'middle' });
    else              placements.push({ cid: GL.cardId(cards[i]), row: 'front' });
  }
  return placements;
}

/** CPU: ドロー3枚から2枚配置（最良の組み合わせを選択） */
function cpuPlaceDraw(player) {
  const cards = [...player.hand];
  let bestScore = -Infinity, bestMoves = null;

  for (let discard = 0; discard < 3; discard++) {
    const toPlace = cards.filter((_, i) => i !== discard);
    const availableRows = [];
    if (player.back.length < 5) availableRows.push('back');
    if (player.middle.length < 5) availableRows.push('middle');
    if (player.front.length < 3) availableRows.push('front');

    for (const r1 of availableRows) for (const r2 of availableRows) {
      const counts = { front: 0, middle: 0, back: 0 };
      counts[r1]++; counts[r2]++;
      if (player.front.length + counts.front > 3) continue;
      if (player.middle.length + counts.middle > 5) continue;
      if (player.back.length + counts.back > 5) continue;

      player[r1].push(toPlace[0]); player[r2].push(toPlace[1]);
      const score = evaluateRowScore(player, 'back') * 1.2
                  + evaluateRowScore(player, 'middle')
                  + evaluateRowScore(player, 'front') * 0.8;
      player[r1].pop(); player[r2].pop();

      if (score > bestScore) {
        bestScore = score;
        bestMoves = [
          { cid: GL.cardId(toPlace[0]), row: r1 },
          { cid: GL.cardId(toPlace[1]), row: r2 }
        ];
      }
    }
  }
  return bestMoves || [];
}

/** CPU: ファンタジーランド13枚配置（強い順に配分） */
function cpuPlaceFantasyland(player) {
  const cards = [...player.hand];
  cards.sort((a, b) => {
    if (a.isJoker) return -1; if (b.isJoker) return 1;
    return GL.RANK_VALUE[b.rank] - GL.RANK_VALUE[a.rank];
  });
  const placements = [];
  for (let i = 0; i < Math.min(cards.length, 5); i++)
    placements.push({ cid: GL.cardId(cards[i]), row: 'back' });
  for (let i = 5; i < Math.min(cards.length, 10); i++)
    placements.push({ cid: GL.cardId(cards[i]), row: 'middle' });
  for (let i = 10; i < Math.min(cards.length, 13); i++)
    placements.push({ cid: GL.cardId(cards[i]), row: 'front' });
  return placements;
}

/** 行のスコアを概算（CPUの配置判断用） */
function evaluateRowScore(player, row) {
  const cards = player[row];
  if (!cards.length) return 0;
  const maxLen = row === 'front' ? 3 : 5;
  if (cards.length === maxLen) {
    const ev = maxLen === 3 ? GL.evaluateHand3(cards) : GL.evaluateHand5(cards);
    return ev.rank * 1000 + ev.score;
  }
  let score = 0;
  for (const c of cards) score += c.isJoker ? 15 : GL.RANK_VALUE[c.rank];
  return score;
}

// ===== ゲームフロー =====

/** ラウンド開始 */
function startRound(room) {
  room.round++;
  room.deck = GL.createDeck(room.jokers);

  // ボタン移動（FL発生時はスキップ）
  const anyFL = room.players.some(p => p.fantasyland);
  if (!anyFL && room.round > 1) {
    room.buttonIndex = (room.buttonIndex + 1) % room.players.length;
  }

  room.turnOrder = GL.getTurnOrder(room.buttonIndex, room.players.length);
  room.phase = 'initial';
  room.drawRound = 0;
  room.turnIdx = 0;

  // プレイヤー初期化 & カード配布
  for (const p of room.players) {
    p.hand = []; p.front = []; p.middle = []; p.back = []; p.flDone = false;
  }
  for (const p of room.players) {
    const dealCount = (p.fantasyland && p.flCards > 0) ? p.flCards : 5;
    for (let i = 0; i < dealCount; i++) p.hand.push(room.deck.pop());
  }

  skipToNextActive(room);

  // CPU FL自動配置
  for (const p of room.players) {
    if (p.isCPU && p.fantasyland) {
      applyPlacements(p, cpuPlaceFantasyland(p));
      p.hand = []; p.flDone = true;
    }
  }

  broadcastState(room);
  tryCPUAutoPlay(room);
}

/** FLプレイヤーをスキップして次のアクティブプレイヤーへ */
function skipToNextActive(room) {
  for (let tries = 0; tries < room.players.length; tries++) {
    if (room.turnIdx >= room.turnOrder.length) return;
    const p = room.players[room.turnOrder[room.turnIdx]];
    if (p.fantasyland) { room.turnIdx++; continue; }
    return;
  }
}

/** 現在のアクティブプレイヤーを取得 */
function getCurrentPlayer(room) {
  if (room.turnIdx >= room.turnOrder.length) return null;
  return room.players[room.turnOrder[room.turnIdx]];
}

/** 配置をプレイヤーに適用 */
function applyPlacements(player, placements) {
  for (const pl of placements) {
    const idx = player.hand.findIndex(c => GL.cardId(c) === pl.cid);
    if (idx >= 0) player[pl.row].push(player.hand.splice(idx, 1)[0]);
  }
}

/** CPU自動プレイ（現在のプレイヤーがCPUなら実行） */
function tryCPUAutoPlay(room) {
  const cp = getCurrentPlayer(room);
  if (!cp || !cp.isCPU) return;

  if (room.phase === 'initial') {
    applyPlacements(cp, cpuPlaceInitial(cp)); cp.hand = [];
  } else if (room.phase === 'draw') {
    applyPlacements(cp, cpuPlaceDraw(cp)); cp.hand = [];
  }
  advanceTurn(room);
}

/** ターンを進める */
function advanceTurn(room) {
  room.turnIdx++;
  skipToNextActive(room);

  if (room.turnIdx >= room.turnOrder.length) {
    if (room.phase === 'initial') {
      startDrawDeal(room);
    } else if (room.phase === 'draw') {
      room.drawRound++;
      if (room.drawRound >= 4) {
        const allDone = room.players.every(p =>
          (p.front.length === 3 && p.middle.length === 5 && p.back.length === 5) ||
          (p.fantasyland && p.flDone)
        );
        if (allDone) { endRound(room); return; }
        room.phase = 'fl_wait';
        broadcastState(room);
        return;
      }
      startDrawDeal(room);
    }
    return;
  }

  broadcastState(room);
  tryCPUAutoPlay(room);
}

/** ドローラウンド開始（3枚配布） */
function startDrawDeal(room) {
  room.phase = 'draw';
  room.turnIdx = 0;
  skipToNextActive(room);

  for (const p of room.players) {
    if (p.fantasyland) continue;
    for (let i = 0; i < 3; i++) if (room.deck.length > 0) p.hand.push(room.deck.pop());
  }

  broadcastState(room);
  tryCPUAutoPlay(room);
}

/** ラウンド終了 */
function endRound(room) {
  room.phase = 'result';
  const result = GL.scoreRound(room.players);

  // スコア加算 & FL判定
  for (let i = 0; i < room.players.length; i++) {
    room.players[i].totalScore += result.roundScores[i];
    const p = room.players[i];
    if (p.fantasyland) {
      if (GL.checkFantasylandStay(p)) { p.flCards = GL.checkFantasylandEntry(p) || 14; }
      else { p.fantasyland = false; p.flCards = 0; }
    } else {
      const flCards = GL.checkFantasylandEntry(p);
      if (flCards > 0) { p.fantasyland = true; p.flCards = flCards; }
    }
  }

  // 結果送信
  for (const p of room.players) {
    const sock = io.sockets.sockets.get(p.socketId);
    if (sock) {
      sock.emit('roundResult', {
        result,
        players: room.players.map(pl => ({
          name: pl.name, front: pl.front, middle: pl.middle, back: pl.back,
          totalScore: pl.totalScore, fantasyland: pl.fantasyland
        }))
      });
    }
  }
}

// ===== 状態配信 =====

/** 全プレイヤーにゲーム状態を送信 */
function broadcastState(room) {
  const cp = getCurrentPlayer(room);
  const currentPlayerId = cp ? cp.id : null;

  for (const p of room.players) {
    if (p.isCPU) continue;
    const sock = io.sockets.sockets.get(p.socketId);
    if (!sock) continue;

    sock.emit('gameState', {
      phase: room.phase,
      round: room.round,
      hand: p.hand,
      players: room.players.map((pl, idx) => {
        // FLプレイヤーの配置は完了まで非公開
        const flHidden = pl.fantasyland && !pl.flDone && pl.id !== p.id;
        return {
          id: pl.id, name: pl.name,
          front: flHidden ? [] : pl.front,
          middle: flHidden ? [] : pl.middle,
          back: flHidden ? [] : pl.back,
          placedCount: pl.front.length + pl.middle.length + pl.back.length,
          handCount: pl.hand.length,
          totalScore: pl.totalScore,
          fantasyland: pl.fantasyland, flCards: pl.flCards, flDone: pl.flDone,
          isCPU: pl.isCPU, isYou: pl.id === p.id,
          disconnected: pl.disconnected || false,
          disconnectedAt: pl.disconnected ? pl.disconnectedAt : null,
          reconnectTimeout: RECONNECT_TIMEOUT,
          isButton: idx === room.buttonIndex,
          position: GL.getPositionLabel(idx, room.buttonIndex, room.players.length)
        };
      }),
      currentPlayerId,
      jokers: room.jokers
    });
  }
}

/** ロビー状態を取得 */
function getLobbyState(room) {
  return {
    code: room.code, maxPlayers: room.maxPlayers, jokers: room.jokers,
    players: room.players.map(p => ({ id: p.id, name: p.name })),
    host: room.host
  };
}

/** 切断プレイヤーをCPUに変換 */
function convertToCPU(room, player) {
  player.disconnected = false;
  player.isCPU = true;
  player.name += ' (CPU)';
  io.to(room.code).emit('chatMsg', {
    name: 'システム', msg: `${player.name}が退出しました`, time: Date.now()
  });

  // 自分のターンならCPU自動プレイ
  const cp = getCurrentPlayer(room);
  if (cp && cp.id === player.id) {
    if (room.phase === 'initial' && player.hand.length > 0) {
      applyPlacements(player, cpuPlaceInitial(player)); player.hand = [];
      advanceTurn(room);
    } else if (room.phase === 'draw' && player.hand.length > 0) {
      applyPlacements(player, cpuPlaceDraw(player)); player.hand = [];
      advanceTurn(room);
    }
  }
  // FL未完了ならCPU配置
  if (player.fantasyland && !player.flDone && player.hand.length > 0) {
    applyPlacements(player, cpuPlaceFantasyland(player));
    player.hand = []; player.flDone = true;
    if (room.phase === 'fl_wait') {
      const allDone = room.players.every(p => p.front.length === 3 && p.middle.length === 5 && p.back.length === 5);
      if (allDone) endRound(room);
      else broadcastState(room);
    } else broadcastState(room);
  }

  // 全員CPUならルーム削除
  if (room.players.every(p => p.isCPU)) {
    delete rooms[room.code];
  }
}

// ===== Socket.IO イベントハンドラ =====
io.on('connection', (socket) => {
  let currentRoom = null;
  let playerId = null;

  // ルーム作成
  socket.on('createRoom', (data) => {
    if (!data || typeof data !== 'object') return;
    const { name, maxPlayers, jokers } = data;
    const code = generateRoomCode();
    playerId = generatePlayerId();
    const room = {
      code, host: playerId,
      maxPlayers: Math.min(3, Math.max(2, maxPlayers || 2)),
      jokers: Math.min(2, Math.max(0, jokers || 0)),
      players: [createPlayer(playerId, socket.id, sanitizeName(name) || 'プレイヤー1')],
      phase: 'lobby', round: 0, deck: [],
      buttonIndex: 0, turnOrder: [], turnIdx: 0, drawRound: 0, chat: []
    };
    rooms[code] = room;
    currentRoom = code;
    socket.join(code);
    socket.emit('roomCreated', { code, playerId });
    io.to(code).emit('lobbyUpdate', getLobbyState(room));
  });

  // ルーム参加
  socket.on('joinRoom', (data) => {
    if (!data || typeof data !== 'object') return;
    const { code, name } = data;
    const room = rooms[code?.toUpperCase()];
    if (!room) return socket.emit('error', { msg: 'ルームが見つかりません' });
    if (room.phase !== 'lobby') return socket.emit('error', { msg: 'ゲームはすでに開始されています' });
    if (room.players.length >= room.maxPlayers) return socket.emit('error', { msg: 'ルームが満員です' });

    playerId = generatePlayerId();
    room.players.push(createPlayer(playerId, socket.id, sanitizeName(name) || `プレイヤー${room.players.length + 1}`));
    currentRoom = code.toUpperCase();
    socket.join(currentRoom);
    socket.emit('roomJoined', { code: currentRoom, playerId });
    io.to(currentRoom).emit('lobbyUpdate', getLobbyState(room));
  });

  // ゲーム開始
  socket.on('startGame', () => {
    const room = rooms[currentRoom];
    if (!room || room.host !== playerId) return;
    if (room.players.length < 2) return socket.emit('error', { msg: '2人以上必要です' });
    room.buttonIndex = Math.floor(Math.random() * room.players.length);
    startRound(room);
  });

  // ターン確定
  socket.on('confirmTurn', (data) => {
    if (!data || typeof data !== 'object' || !Array.isArray(data.placements)) return;
    const { placements } = data;
    const room = rooms[currentRoom];
    if (!room || room.phase === 'lobby' || room.phase === 'result') return;
    const player = room.players.find(p => p.id === playerId);
    if (!player || player.isCPU) return;

    // FL配置（ターン順に関係なくいつでも可能）
    if (player.fantasyland && !player.flDone) {
      if (placements.length !== 13) return socket.emit('error', { msg: '13枚配置してください' });
      if (!validatePlacements(player, placements)) return socket.emit('error', { msg: '不正なカードです' });
      const rowCounts = countRows(placements);
      if (rowCounts.front !== 3 || rowCounts.middle !== 5 || rowCounts.back !== 5)
        return socket.emit('error', { msg: 'フロント3枚、ミドル5枚、バック5枚にしてください' });

      applyPlacements(player, placements);
      player.hand = []; player.flDone = true;
      if (room.phase === 'fl_wait') {
        const allDone = room.players.every(p => p.front.length === 3 && p.middle.length === 5 && p.back.length === 5);
        if (allDone) { endRound(room); return; }
      }
      broadcastState(room);
      return;
    }

    // 通常ターン（自分の番のみ）
    const cp = getCurrentPlayer(room);
    if (!cp || cp.id !== playerId) return socket.emit('error', { msg: 'あなたの番ではありません' });

    if (room.phase === 'initial') {
      if (placements.length !== 5) return socket.emit('error', { msg: '5枚配置してください' });
      if (!validatePlacements(player, placements)) return socket.emit('error', { msg: '不正なカードです' });
      if (!validateRowCapacity(player, placements)) return socket.emit('error', { msg: '配置先が満員です' });
      applyPlacements(player, placements); player.hand = [];
      advanceTurn(room);
    } else if (room.phase === 'draw') {
      if (placements.length !== 2) return socket.emit('error', { msg: '2枚配置してください' });
      if (!validatePlacements(player, placements)) return socket.emit('error', { msg: '不正なカードです' });
      if (!validateRowCapacity(player, placements)) return socket.emit('error', { msg: '配置先が満員です' });
      applyPlacements(player, placements); player.hand = [];
      advanceTurn(room);
    }
  });

  // 次のラウンド
  socket.on('nextRound', () => {
    const room = rooms[currentRoom];
    if (!room || room.phase !== 'result' || room.host !== playerId) return;
    startRound(room);
  });

  // チャット
  socket.on('chatMsg', (data) => {
    if (!data || typeof data !== 'object') return;
    const { msg } = data;
    const room = rooms[currentRoom];
    if (!room) return;
    const player = room.players.find(p => p.id === playerId);
    if (!player) return;
    const safeMsg = typeof msg === 'string' ? escapeHtml(msg.slice(0, 200)) : '';
    if (!safeMsg) return;
    const entry = { name: player.name, msg: safeMsg, time: Date.now() };
    room.chat.push(entry);
    if (room.chat.length > 100) room.chat.shift();
    io.to(currentRoom).emit('chatMsg', entry);
  });

  // 明示的な退出
  socket.on('leaveRoom', () => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    if (!room) return;
    const player = room.players.find(p => p.id === playerId);
    if (!player) return;

    // 再接続タイマーがあればクリア
    if (disconnectTimers[playerId]) {
      clearTimeout(disconnectTimers[playerId]);
      delete disconnectTimers[playerId];
    }

    if (room.phase === 'lobby') {
      room.players = room.players.filter(p => p.id !== playerId);
      if (room.players.length === 0) { delete rooms[currentRoom]; return; }
      if (room.host === playerId) room.host = room.players[0].id;
      io.to(currentRoom).emit('lobbyUpdate', getLobbyState(room));
    } else {
      convertToCPU(room, player);
    }
    socket.leave(currentRoom);
    currentRoom = null;
    playerId = null;
  });

  // 再接続
  socket.on('rejoinRoom', (data) => {
    if (!data || typeof data !== 'object') return;
    const { code, savedPlayerId } = data;
    const room = rooms[code];
    if (!room) return socket.emit('rejoinFailed');
    const player = room.players.find(p => p.id === savedPlayerId);
    if (!player) return socket.emit('rejoinFailed');
    // 既に接続中（切断もCPUもされていない）なら拒否
    if (!player.disconnected && !player.isCPU) return socket.emit('rejoinFailed');

    // 再接続タイマーをクリア
    if (disconnectTimers[savedPlayerId]) {
      clearTimeout(disconnectTimers[savedPlayerId]);
      delete disconnectTimers[savedPlayerId];
    }

    // プレイヤー復帰
    const wasCPU = player.isCPU;
    if (player.disconnected || player.isCPU) {
      player.disconnected = false;
      player.disconnectedAt = null;
      if (player.isCPU) {
        player.isCPU = false;
        player.name = player.name.replace(/ \(CPU\)$/, '');
      }
    }
    player.socketId = socket.id;
    playerId = savedPlayerId;
    currentRoom = code;
    socket.join(code);

    socket.emit('rejoinSuccess', { code, playerId: savedPlayerId });

    io.to(code).emit('chatMsg', {
      name: 'システム', msg: `${player.name}が再接続しました`, time: Date.now()
    });

    if (room.phase === 'lobby') {
      io.to(code).emit('lobbyUpdate', getLobbyState(room));
    } else {
      broadcastState(room);
    }
  });

  // 切断処理
  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = rooms[currentRoom];
    if (!room) return;
    const player = room.players.find(p => p.id === playerId);
    if (!player) return;

    if (room.phase === 'lobby') {
      // ロビー: プレイヤー除去
      room.players = room.players.filter(p => p.id !== playerId);
      if (room.players.length === 0) { delete rooms[currentRoom]; return; }
      if (room.host === playerId) room.host = room.players[0].id;
      io.to(currentRoom).emit('lobbyUpdate', getLobbyState(room));
    } else {
      // ゲーム中: 再接続猶予を設ける
      player.disconnected = true;
      player.disconnectedAt = Date.now();
      io.to(currentRoom).emit('chatMsg', {
        name: 'システム', msg: `${player.name}が切断しました（再接続を待っています...）`, time: Date.now()
      });
      broadcastState(room);

      const savedRoom = currentRoom;
      const savedPlayerId = playerId;

      // 自分のターンの場合も猶予を与えてからCPU化
      disconnectTimers[savedPlayerId] = setTimeout(() => {
        delete disconnectTimers[savedPlayerId];
        const r = rooms[savedRoom];
        if (!r) return;
        const pl = r.players.find(p => p.id === savedPlayerId);
        if (!pl || !pl.disconnected) return;

        convertToCPU(r, pl);
      }, RECONNECT_TIMEOUT);
    }
  });
});

// ===== バリデーションヘルパー =====

const VALID_ROWS = ['front', 'middle', 'back'];

/** 配置カードが手札に存在し、行名が正しいか検証 */
function validatePlacements(player, placements) {
  return placements.every(pl =>
    typeof pl.cid === 'string' &&
    VALID_ROWS.includes(pl.row) &&
    player.hand.some(c => GL.cardId(c) === pl.cid)
  );
}

/** 行の容量を超えないか検証 */
function validateRowCapacity(player, placements) {
  const counts = { front: player.front.length, middle: player.middle.length, back: player.back.length };
  for (const pl of placements) counts[pl.row]++;
  return counts.front <= 3 && counts.middle <= 5 && counts.back <= 5;
}

/** 配置の行ごとの枚数をカウント */
function countRows(placements) {
  const counts = { front: 0, middle: 0, back: 0 };
  for (const pl of placements) counts[pl.row]++;
  return counts;
}

// ===== サーバー起動 =====
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`ちゃいぽオンライン: http://localhost:${PORT}`));

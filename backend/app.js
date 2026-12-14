'use strict';
/**
 * ローカード捨てちゃったポーカー（aws-9toa-plusjoker-serverless）Lambdaハンドラ。
 * ストアは注入可能にし、テストとローカルサーバではインメモリ実装を使う。
 *
 * 招待方式: ルームID = 英数字8文字のゲームID。招待URL (?room=XXXXXXXX) を
 * 開いた相手が join すると先着1名で締め切られ、以降の join は 409。
 * 各プレイヤーは発行されたトークンで自分の視点ビューを取得する。
 * 相手の手札はショーダウンまでレスポンスに含まれない（game.playerView）。
 */
const crypto = require('crypto');
const game = require('./game');

const TTL_DAYS = Number(process.env.TTL_DAYS || 365);

function response(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}
function token() { return crypto.randomBytes(24).toString('base64url'); }
function nowSec() { return Math.floor(Date.now() / 1000); }

// ---------- ストア ----------
function createMemoryStore() {
  const rooms = new Map();
  return {
    async getRoom(id) { const r = rooms.get(id); return r ? structuredClone(r) : null; },
    async putRoom(room, expectedVersion) {
      const cur = rooms.get(room.roomId);
      if (cur && expectedVersion !== undefined && cur.version !== expectedVersion) {
        const e = new Error('競合が発生しました。再読み込みしてください'); e.status = 409; throw e;
      }
      rooms.set(room.roomId, structuredClone(room));
    },
  };
}

function createDynamoStore() {
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
  // removeUndefinedValues: undefined を含む状態でも保存で落ちないようにする
  // （既定では marshall エラーで500になる。2026-12-14 本番バグの再発防止）
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  const roomsTable = process.env.ROOMS_TABLE;
  return {
    async getRoom(id) {
      const r = await doc.send(new GetCommand({ TableName: roomsTable, Key: { roomId: id } }));
      return r.Item || null;
    },
    async putRoom(room, expectedVersion) {
      const params = { TableName: roomsTable, Item: room };
      if (expectedVersion !== undefined) {
        params.ConditionExpression = 'attribute_not_exists(roomId) OR version = :v';
        params.ExpressionAttributeValues = { ':v': expectedVersion };
      }
      try {
        await doc.send(new PutCommand(params));
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') {
          const err = new Error('競合が発生しました。再読み込みしてください'); err.status = 409; throw err;
        }
        throw e;
      }
    },
  };
}

// ---------- ハンドラ ----------
function createHandler(store) {
  async function loadRoom(roomId, playerToken) {
    const room = await store.getRoom(roomId);
    if (!room) { const e = new Error('ルームが見つかりません'); e.status = 404; throw e; }
    const idx = room.players.findIndex((p) => p.token && p.token === playerToken);
    if (idx < 0) { const e = new Error('トークンが無効です'); e.status = 403; throw e; }
    return { room, idx };
  }

  async function mutate(roomId, playerToken, fn) {
    const { room, idx } = await loadRoom(roomId, playerToken);
    const expected = room.version;
    fn(room, idx);
    room.version += 1;
    await store.putRoom(room, expected);
    return response(200, game.playerView(room, idx));
  }

  return async function handler(event) {
    const routeKey = event.routeKey || '';
    const params = event.pathParameters || {};
    const query = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      try { body = JSON.parse(event.body); } catch { return response(400, { error: '不正なJSON形式です' }); }
      if (!body || typeof body !== 'object') return response(400, { error: 'JSONオブジェクト形式で送信してください' });
    }
    try {
      if (routeKey === 'POST /rooms') {
        // ゲームID（8文字）の衝突を避ける
        let roomId = game.generateGameId();
        for (let i = 0; i < 5 && await store.getRoom(roomId); i++) roomId = game.generateGameId();
        if (await store.getRoom(roomId)) return response(503, { error: 'ルームIDを発行できませんでした。再試行してください' });
        const creatorToken = token();
        const room = game.createRoom({
          roomId,
          creatorName: body.name ? String(body.name).slice(0, 20) : undefined,
          creatorToken,
          mode: body.mode === 'cpu' ? 'cpu' : 'human',
          difficulty: body.difficulty || 'medium',
          joker: body.joker !== false,
          now: nowSec(),
          ttlDays: TTL_DAYS,
        });
        await store.putRoom(room);
        return response(201, {
          roomId: room.roomId,
          token: creatorToken,
          invitePath: `/?room=${room.roomId}`,
          view: game.playerView(room, 0),
        });
      }
      if (routeKey === 'GET /rooms/{roomId}/info') {
        // 参加前のルール確認用（モードと参加可否のみ。手札等の秘匿情報は含めない）
        const room = await store.getRoom(params.roomId);
        if (!room) return response(404, { error: 'ルームが見つかりません' });
        return response(200, {
          roomId: room.roomId, mode: room.mode,
          joker: !!room.joker, deckSize: room.joker ? 25 : 24,
          status: room.status, opponentJoined: room.players[1].joined,
          hostName: room.players[0].name,
        });
      }
      if (routeKey === 'GET /rooms/{roomId}') {
        const { room, idx } = await loadRoom(params.roomId, query.p);
        return response(200, game.playerView(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/join') {
        const room = await store.getRoom(params.roomId);
        if (!room) return response(404, { error: 'ルームが見つかりません' });
        const expected = room.version;
        const joinToken = token();
        game.joinRoom(room, { name: body.name, token: joinToken });
        room.version += 1;
        await store.putRoom(room, expected);
        return response(200, { token: joinToken, view: game.playerView(room, 1) });
      }
      if (routeKey === 'POST /rooms/{roomId}/agree') {
        return await mutate(params.roomId, body.p, (room, idx) => game.agreeRoom(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/action') {
        return await mutate(params.roomId, body.p, (room, idx) =>
          game.applyAction(room, idx, { action: body.action, amount: body.amount }));
      }
      if (routeKey === 'POST /rooms/{roomId}/next') {
        return await mutate(params.roomId, body.p, (room, idx) => game.nextHand(room, idx));
      }
      return response(404, { error: 'Not Found' });
    } catch (e) {
      if (e.status) return response(e.status, { error: e.message });
      console.error(e);
      return response(500, { error: 'Internal Server Error' });
    }
  };
}

let defaultHandler = null;
exports.handler = async (event) => {
  if (!defaultHandler) defaultHandler = createHandler(createDynamoStore());
  return defaultHandler(event);
};
exports.createHandler = createHandler;
exports.createMemoryStore = createMemoryStore;

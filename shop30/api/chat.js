"use strict";
const { UserError, text, limit } = require("./util");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_messages (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES shop_users(id) ON DELETE CASCADE,
  from_shop   boolean NOT NULL,
  body        text NOT NULL,
  is_read     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_messages_user_idx ON shop_messages(user_id, id DESC);
CREATE INDEX IF NOT EXISTS shop_messages_unread_idx ON shop_messages(user_id) WHERE NOT is_read;
`;

// Latest 100 messages, or only those after an id. Reading marks the other side's messages as read.
async function readMessages(pool, userId, after, asShop) {
  const from = /^\d{1,18}$/.test(after || "") ? after : "0";
  const { rows } = await pool.query(
    "SELECT id::int, from_shop AS \"fromShop\", body, created_at AS \"createdAt\" FROM shop_messages WHERE user_id = $1 AND id > $2 ORDER BY id DESC LIMIT 100", [userId, from]);
  if (rows.length) await pool.query("UPDATE shop_messages SET is_read = true WHERE user_id = $1 AND from_shop = $2 AND NOT is_read AND id <= $3", [userId, !asShop, rows[0].id]);
  return rows.reverse();
}

async function sendMessage(pool, userId, body, fromShop) {
  const message = text(body?.body, "tin nhắn", 1000);
  if (!fromShop) limit(`chat:${userId}`, 60);
  const { rowCount } = await pool.query("INSERT INTO shop_messages (user_id, from_shop, body) SELECT id, $2, $3 FROM shop_users WHERE id = $1", [userId, fromShop, message]);
  if (!rowCount) throw new UserError("Không tìm thấy khách hàng.", 404);
}

const unreadFor = async (pool, userId) =>
  (await pool.query("SELECT count(*)::int AS count FROM shop_messages WHERE user_id = $1 AND from_shop AND NOT is_read", [userId])).rows[0].count;

async function listChats(pool) {
  const { rows } = await pool.query(
    `SELECT u.id::int, u.name, u.email, u.phone, m.body AS last, m.from_shop AS "lastFromShop", m.created_at AS "lastAt",
       (SELECT count(*)::int FROM shop_messages x WHERE x.user_id = u.id AND NOT x.from_shop AND NOT x.is_read) AS unread
     FROM shop_users u JOIN LATERAL (SELECT * FROM shop_messages WHERE user_id = u.id ORDER BY id DESC LIMIT 1) m ON true
     ORDER BY m.id DESC LIMIT 100`);
  return rows;
}

module.exports = { SCHEMA, readMessages, sendMessage, unreadFor, listChats };

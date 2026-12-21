"use strict";
// Builds a VietQR (EMVCo) transfer code here, so bank details go to no third party
const QRCode = require("qrcode");

const { BANK_BIN, BANK_NAME, BANK_ACCOUNT, BANK_HOLDER } = process.env;
const bank = BANK_BIN && BANK_ACCOUNT && BANK_HOLDER ? { name: BANK_NAME || "", account: BANK_ACCOUNT, holder: BANK_HOLDER } : null;

const field = (id, value) => `${id}${String(value.length).padStart(2, "0")}${value}`;

function crc16(value) {
  let crc = 0xffff;
  for (const byte of Buffer.from(value)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function payload(bin, account, amount, content) {
  const receiver = field("00", "A000000727") + field("01", field("00", bin) + field("01", account)) + field("02", "QRIBFTTA");
  const data = field("00", "01") + field("01", "12") + field("38", receiver) + field("53", "704") + field("54", String(amount))
    + field("58", "VN") + field("62", field("08", content)) + "6304";
  return data + crc16(data);
}

const transferContent = orderId => `ANNHI${orderId}`;

async function transferInfo(orderId, amount) {
  if (!bank) return null;
  const content = transferContent(orderId);
  return { ...bank, content, qr: await QRCode.toDataURL(payload(BANK_BIN, BANK_ACCOUNT, amount, content), { width: 320, margin: 2 }) };
}

module.exports = { bank, payload, crc16, transferInfo };

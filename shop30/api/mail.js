"use strict";
const nodemailer = require("nodemailer");

// Gmail needs an App Password (16 letters), not the account password
const { SMTP_HOST = "smtp.gmail.com", SMTP_USER, SMTP_PASS } = process.env;
const port = Number(process.env.SMTP_PORT) || 465;
const mailEnabled = Boolean(SMTP_USER && SMTP_PASS);
const transport = mailEnabled && nodemailer.createTransport({
  host: SMTP_HOST, port, secure: port === 465, auth: { user: SMTP_USER, pass: SMTP_PASS.replace(/\s/g, "") },
  connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000
});

const sendMail = (to, subject, text) => transport.sendMail({ from: { name: "An Nhi", address: SMTP_USER }, to: { name: "", address: to }, subject, text });

module.exports = { mailEnabled, sendMail };

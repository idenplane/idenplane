'use strict';

const { createServer } = require('node:http');
const { createServer: createSmtpServer } = require('node:net');
const { createInterface } = require('node:readline');

const messages = [];

// The disposable Compose inbox accepts plaintext SMTP from Nodemailer and
// stores the entire message for the browser checks and CI failure artifacts.
createSmtpServer((socket) => {
  let recipients = [];
  let lines = [];
  let receiving = false;
  socket.on('error', () => socket.destroy());
  socket.setTimeout(10_000, () => socket.end());
  const reply = (line) => socket.write(line + '\r\n');
  reply('220 walkthrough ESMTP');

  createInterface({ input: socket, crlfDelay: Infinity }).on('line', (line) => {
    if (receiving) {
      if (line !== '.') {
        lines.push(line.startsWith('..') ? line.slice(1) : line);
        return;
      }
      messages.push({ recipients, raw: lines.join('\r\n') });
      recipients = [];
      lines = [];
      receiving = false;
      reply('250 Message accepted');
      return;
    }
    const command = line.split(/[ :]/, 1)[0].toUpperCase();
    switch (command) {
      case 'HELO':
      case 'EHLO':
      case 'NOOP':
        reply('250 walkthrough');
        break;
      case 'MAIL':
      case 'RSET':
        recipients = [];
        reply('250 OK');
        break;
      case 'RCPT': {
        const address = line.match(/<([^>]+)>/)?.[1];
        if (address) recipients.push(address);
        reply(address ? '250 OK' : '501 Expected recipient');
        break;
      }
      case 'DATA':
        receiving = true;
        reply('354 End with <CRLF>.<CRLF>');
        break;
      case 'QUIT':
        socket.end('221 Bye\r\n');
        break;
      default:
        reply('500 Unsupported command');
    }
  });
}).listen(1025, '0.0.0.0');

createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(messages, null, 2));
}).listen(8025, '0.0.0.0');

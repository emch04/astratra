'use strict';

// Un serveur d'essai dans son propre processus, pour que sa mémoire se lise par son pid. « leaky » garde un tampon
// rempli à chaque requête (une fuite) ; « healthy » ne garde rien.
const http = require('node:http');

const kind = process.argv[2];
const kept = [];
const server = http.createServer((req, res) => {
  if (kind === 'leaky') kept.push(Buffer.alloc(48 * 1024, kept.length & 0xff));
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ok');
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`PORT ${server.address().port}\n`));

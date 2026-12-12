// Aide des essais d'attaque de la revue 4.1.0 : de vrais serveurs HTTP sur 127.0.0.1, fermés après chaque essai.
const http = require('node:http');
const net = require('node:net');

const ouverts = [];

/** Lance un serveur HTTP (gestionnaire Node) sur un port libre de 127.0.0.1 et rend son adresse. */
async function ecouter(gestionnaire) {
  const serveur = http.createServer(gestionnaire);
  await new Promise((resolve) => serveur.listen(0, '127.0.0.1', resolve));
  ouverts.push(serveur);
  const port = serveur.address().port;
  return { serveur, port, base: 'http://127.0.0.1:' + port };
}

/** À appeler après chaque essai. */
async function fermer() {
  for (const serveur of ouverts.splice(0)) {
    serveur.closeAllConnections();
    await new Promise((resolve) => serveur.close(resolve));
  }
}

/** Une requête POST écrite à la main sur la connexion : seule façon d'envoyer deux lignes du même en-tête. */
function postBrut(port, chemin, lignes, corps) {
  return new Promise((resolve, reject) => {
    const connexion = net.connect(port, '127.0.0.1', () => {
      connexion.write([
        'POST ' + chemin + ' HTTP/1.1', 'Host: 127.0.0.1', 'Connection: close', 'Content-Type: application/json',
        'Accept: application/json, text/event-stream', 'Content-Length: ' + Buffer.byteLength(corps), ...lignes, '', corps
      ].join('\r\n'));
    });
    let recu = '';
    connexion.on('data', (morceau) => { recu += morceau; });
    connexion.on('error', reject);
    connexion.on('close', () => {
      const coupure = recu.indexOf('\r\n\r\n');
      const texte = recu.slice(coupure + 4);
      const debut = texte.indexOf('{');
      let json = null;
      try { json = JSON.parse(texte.slice(debut, texte.lastIndexOf('}') + 1)); } catch { /* corps vide ou non JSON */ }
      resolve({ status: Number(recu.split(' ')[1]), json });
    });
  });
}

/** Lit le corps JSON d'une requête reçue par un faux serveur. */
function lireCorps(req) {
  return new Promise((resolve) => {
    let texte = '';
    req.on('data', (morceau) => { texte += morceau; });
    req.on('end', () => {
      try { resolve(JSON.parse(texte)); } catch { resolve(null); }
    });
  });
}

module.exports = { ecouter, fermer, postBrut, lireCorps };

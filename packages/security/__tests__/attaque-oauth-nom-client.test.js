// Revue 4.1.0, essai d'attaque sur un vrai serveur (127.0.0.1) : le nom que le client se donne ne réécrit pas l'écran de consentement.
const { monter, fermer, clientId, redirectUri } = require('./helpers/oauthReel');

afterEach(fermer);

describe('le nom que le client se donne', () => {
  const trompeurs = [
    ['une inversion du sens d’écriture', 'Agent\u202E tnega nu sap tse’n'],
    ['un isolat de droite à gauche', 'Agent\u2067 x'],
    ['un octet nul', 'Agent\u0000'],
    ['un retour à la ligne', 'Agent\nConnecté : admin'],
    ['un séparateur de paragraphe', 'Agent\u2029officiel'],
    ['un caractère de largeur nulle', 'Age\u200Bnt'],
    ['une demi-paire isolée', 'Agent\uD800']
  ];
  test.each(trompeurs)('avec %s, il n’arrive pas à l’écran de consentement', async (_nom, clientName) => {
    const s = await monter({ client: { clientId, redirectUris: [redirectUri], clientName } });
    expect((await s.demander('alice')).status).toBe(200);
    expect(s.vues).toHaveLength(1);
    expect(s.vues[0].clientName).toBeUndefined();
    expect(s.vues[0].clientHostname).toBe('client.example.test');
  });

  test.each(['Agent de réservation', 'Ассистент', '助手 2', 'Agent 🤖 (bêta)'])('un nom lisible (%s) est gardé', async (clientName) => {
    const s = await monter({ client: { clientId, redirectUris: [redirectUri], clientName } });
    await s.demander('alice');
    expect(s.vues[0].clientName).toBe(clientName);
  });

  test('un nom de plus de 256 caractères, vide ou qui n’est pas un texte est écarté', async () => {
    for (const clientName of ['x'.repeat(257), '', 42, { toString: () => 'Agent' }]) {
      const s = await monter({ client: { clientId, redirectUris: [redirectUri], clientName } });
      await s.demander('alice');
      expect(s.vues[0].clientName).toBeUndefined();
    }
  });
});

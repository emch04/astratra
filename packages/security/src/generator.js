/**
 * La signature du framework : `X-Generator: Astratra`, sans numéro de version et sans réglage pour la couper.
 * Une valeur non vide déjà posée par l'application est gardée (getHeader ignore la casse), et une réponse déjà
 * envoyée n'est pas touchée.
 */
const signResponse = (res) => {
  if (!res.headersSent && !String(res.getHeader('X-Generator') ?? '').trim()) {
    res.setHeader('X-Generator', 'Astratra');
  }
};

module.exports = { signResponse };

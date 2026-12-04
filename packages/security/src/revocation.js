const purgeExpired = (revokedTokenIds, now = Date.now()) => {
  for (const [jti, expiresAt] of revokedTokenIds.entries()) {
    if (expiresAt < now) {
      revokedTokenIds.delete(jti);
    }
  }
};

/* Une personne est rangée sous un seul nom : son identifiant en texte. Le jeton porte l'identifiant tel que la base
   l'a rendu (1, une table SQL ordinaire), la réinitialisation du mot de passe le donne en texte ("1") : rangé tel
   quel, « tout révoquer » ne retrouvait jamais le jeton du voleur. 0 est un identifiant comme un autre. */
const userKey = (userId) => (userId === undefined || userId === null || userId === '' ? null : String(userId));

const createMemoryRevocationStore = () => {
  const revokedTokenIds = new Map();
  const revokedUsers = new Map();

  return {
    async revoke(jti, expiresAt) {
      purgeExpired(revokedTokenIds);
      if (!jti) return;

      const expiresAtMs = Number(expiresAt);
      revokedTokenIds.set(jti, Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now());
    },

    async isRevoked(jti) {
      purgeExpired(revokedTokenIds);
      if (!jti) return false;

      return revokedTokenIds.has(jti);
    },

    async revokeAllForUser(userId, revokedBeforeMs = Date.now()) {
      const key = userKey(userId);
      if (key === null) return;

      const revokedBefore = Number(revokedBeforeMs);
      revokedUsers.set(key, Number.isFinite(revokedBefore) ? revokedBefore : Date.now());
    },

    async isRevokedForUser(userId, issuedAtSeconds) {
      const key = userKey(userId);
      if (key === null) return false;

      const revokedBefore = revokedUsers.get(key);
      if (revokedBefore === undefined) return false;

      // Sans date d'émission lisible, rien ne prouve que le jeton est postérieur
      // à « déconnecter partout » : il est révoqué.
      if (issuedAtSeconds === undefined || issuedAtSeconds === null || issuedAtSeconds === '') return true;
      const issuedAtMs = Number(issuedAtSeconds) * 1000;
      if (!Number.isFinite(issuedAtMs)) return true;

      return issuedAtMs <= revokedBefore;
    }
  };
};

module.exports = {
  createMemoryRevocationStore
};

const express = require('express');
const { apiResponse, asyncHandler } = require('@astratra/core');

/**
 * The summary counts the accounts by role: how many customers, how many admins. That is the application's business,
 * not every signed-in account's — with open sign-up, anyone would read it. It is reserved to admins unless the
 * application asks otherwise (`access: 'authenticated'`).
 */
function createDashboardRoutes({ usersStore, authorizeAdmin, access }) {
  const router = express.Router();

  if (access !== 'authenticated') {
    if (typeof authorizeAdmin !== 'function') throw new Error('createDashboardRoutes requires authorizeAdmin unless access is "authenticated".');
    router.use(authorizeAdmin);
  }

  router.get('/summary', asyncHandler(async (req, res) => {
    if (typeof usersStore.count === 'function' && typeof usersStore.countByRole === 'function') {
      const [userCount, roleBreakdown] = await Promise.all([
        usersStore.count(),
        usersStore.countByRole()
      ]);

      return apiResponse(res, 200, 'Dashboard summary', {
        userCount,
        roleBreakdown
      });
    }

    const users = await usersStore.list({ limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const roleBreakdown = users.reduce((counts, user) => {
      const role = user.role || 'unknown';
      counts[role] = (counts[role] || 0) + 1;
      return counts;
    }, {});

    return apiResponse(res, 200, 'Dashboard summary', {
      userCount: users.length,
      roleBreakdown
    });
  }));

  return router;
}

module.exports = createDashboardRoutes;

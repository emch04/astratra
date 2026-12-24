'use strict';

module.exports = {
  ...require('./appleRoot'),
  ...require('./apple'),
  ...require('./google'),
  StorePurchaseError: require('./purchase').StorePurchaseError,
  assertOwner: require('./purchase').assertOwner,
  isEntitled: require('./purchase').isEntitled
};

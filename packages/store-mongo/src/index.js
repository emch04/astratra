const DEFAULT_USERS_COLLECTION = 'astratra_users';
const DEFAULT_SETTINGS_COLLECTION = 'astratra_settings';

function loadMongoose() {
  try {
    return require('mongoose');
  } catch (error) {
    throw new Error('@astratra/store-mongo requires mongoose. Install mongoose or pass it from an app that already depends on it.', { cause: error });
  }
}

function modelName(prefix, collection) {
  const safeCollection = String(collection).replace(/[^a-zA-Z0-9_]/g, '_');
  return `Astratra${prefix}_${safeCollection}`;
}

function createConnectionContext(options = {}) {
  const mongoose = loadMongoose();
  if (options.connection) {
    return {
      mongoose,
      connection: options.connection,
      managed: false,
      ready: Promise.resolve()
    };
  }

  if (!options.uri) {
    throw new Error('createMongo store requires options.connection or options.uri.');
  }

  const connection = mongoose.createConnection(options.uri, options.connectionOptions || {});
  return {
    mongoose,
    connection,
    managed: true,
    ready: typeof connection.asPromise === 'function' ? connection.asPromise() : Promise.resolve(connection)
  };
}

function getModel(connection, name, schema, collection) {
  if (connection.models[name]) {
    return connection.models[name];
  }
  return connection.model(name, schema, collection);
}

function stripMongoFields(doc) {
  if (!doc) return null;
  const plain = { ...doc };
  if (plain.id === undefined && plain._id !== undefined) {
    plain.id = String(plain._id);
  }
  delete plain._id;
  delete plain.__v;
  return plain;
}

function isDuplicateKeyError(error) {
  return error && (error.code === 11000 || error.code === 11001);
}

function nullForCastError(error) {
  if (error && (error.name === 'CastError' || error.name === 'BSONError')) {
    return null;
  }
  throw error;
}

function safeNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(number, 0) : fallback;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function initModel(Model) {
  if (!Model.astratraInitPromise) {
    Model.astratraInitPromise = Model.init();
  }
  return Model.astratraInitPromise;
}

/*
 * Ce qui vient d'un corps JSON peut être un objet à la place d'un texte, et MongoDB lit un objet comme une condition :
 * { "$ne": null } désigne n'importe quel document. Un identifiant est un texte, un nombre ou un ObjectId ; un rôle et
 * une clé de réglage sont des textes. Tout le reste ne désigne rien.
 */
const isIdentifier = (mongoose, value) => typeof value === 'string' || typeof value === 'number' || value instanceof mongoose.Types.ObjectId;
const isText = (value) => typeof value === 'string';

function createMongoUsersStore(options = {}) {
  const collection = options.collection || DEFAULT_USERS_COLLECTION;
  const uniqueEmail = options.uniqueEmail !== false;
  const context = createConnectionContext(options);
  const schema = new context.mongoose.Schema({
    email: { type: String, index: uniqueEmail ? { unique: true } : true },
    role: String
  }, {
    strict: false
  });
  const User = getModel(context.connection, modelName('User', collection), schema, collection);

  async function ready() {
    await context.ready;
    if (uniqueEmail) {
      await initModel(User);
    }
  }

  return {
    async findByEmail(email) {
      await ready();
      const normalized = normalizeEmail(email);
      const user = await User.findOne({ email: normalized }).lean();
      return stripMongoFields(user);
    },

    async findById(id) {
      await ready();
      if (!isIdentifier(context.mongoose, id)) return null;
      try {
        const user = await User.findById(id).lean();
        return stripMongoFields(user);
      } catch (error) {
        return nullForCastError(error);
      }
    },

    async create(userData) {
      await ready();
      const data = { ...(userData || {}) };
      if (data.email !== undefined) {
        data.email = normalizeEmail(data.email);
      }
      if (data.id !== undefined && data._id === undefined && context.mongoose.isValidObjectId(data.id)) {
        data._id = data.id;
        delete data.id;
      }

      try {
        const user = await User.create(data);
        return stripMongoFields(user.toObject());
      } catch (error) {
        if (uniqueEmail && isDuplicateKeyError(error)) {
          throw error;
        }
        throw error;
      }
    },

    async list({ role, limit = 50, offset = 0 } = {}) {
      await ready();
      if (role !== undefined && role !== null && role !== '' && !isText(role)) return [];
      const query = role ? { role } : {};
      const users = await User.find(query)
        .sort({ _id: 1 })
        .skip(safeNumber(offset, 0))
        .limit(safeNumber(limit, 50))
        .lean();
      return users.map(stripMongoFields);
    },

    async count({ role } = {}) {
      await ready();
      if (role !== undefined && role !== null && role !== '' && !isText(role)) return 0;
      const query = role ? { role } : {};
      return User.countDocuments(query);
    },

    async countByRole() {
      await ready();
      const rows = await User.aggregate([
        { $group: { _id: { $ifNull: ['$role', 'unknown'] }, count: { $sum: 1 } } },
        { $sort: { _id: 1 } }
      ]);
      return Object.fromEntries(rows.map((row) => [row._id, row.count]));
    },

    async update(id, patch) {
      await ready();
      if (!isIdentifier(context.mongoose, id)) return null;
      const data = { ...(patch || {}) };
      delete data.id;
      delete data._id;
      if (data.email !== undefined) {
        data.email = normalizeEmail(data.email);
      }

      try {
        const user = await User.findByIdAndUpdate(id, { $set: data }, {
          returnDocument: 'after',
          runValidators: false
        }).lean();
        return stripMongoFields(user);
      } catch (error) {
        return nullForCastError(error);
      }
    },

    async disconnect() {
      if (context.managed) {
        await context.connection.close();
      }
    }
  };
}

function createMongoSettingsStore(options = {}) {
  const collection = options.collection || DEFAULT_SETTINGS_COLLECTION;
  const context = createConnectionContext(options);
  const schema = new context.mongoose.Schema({
    key: { type: String, unique: true, index: true },
    value: context.mongoose.Schema.Types.Mixed
  }, {
    strict: false
  });
  const Setting = getModel(context.connection, modelName('Setting', collection), schema, collection);

  async function ready() {
    await context.ready;
    await initModel(Setting);
  }

  return {
    async get(key) {
      await ready();
      if (!isText(key)) return null;
      const setting = await Setting.findOne({ key }).lean();
      return setting ? setting.value : null;
    },

    async set(key, value) {
      await ready();
      if (!isText(key) || !key) throw new TypeError('@astratra/store-mongo: a setting key must be a non-empty string.');
      const setting = await Setting.findOneAndUpdate(
        { key },
        { $set: { key, value } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
      ).lean();
      return setting.value;
    },

    async getAll() {
      await ready();
      const settings = await Setting.find({}).lean();
      return Object.fromEntries(settings.map((setting) => [setting.key, setting.value]));
    },

    async disconnect() {
      if (context.managed) {
        await context.connection.close();
      }
    }
  };
}

module.exports = {
  createMongoSettingsStore,
  createMongoUsersStore,
  ...require('./migrations')
};

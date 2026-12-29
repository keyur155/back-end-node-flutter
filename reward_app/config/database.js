import mongoose from 'mongoose';

const READY_STATES = Object.freeze({
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
});

let connectPromise = null;
const registeredConnections = new WeakSet();

const formatSafeDbError = (error) => {
  if (!error) {
    return 'Unknown database error';
  }
  const parts = [];
  if (error.name) {
    parts.push(error.name);
  }
  if (error.code) {
    parts.push(`code=${error.code}`);
  }
  if (error.message && !/mongodb(\+srv)?:\/\//i.test(error.message)) {
    parts.push(error.message);
  }
  return parts.length > 0 ? parts.join(' - ') : 'Database operation failed';
};

const registerConnectionListeners = (connection) => {
  if (registeredConnections.has(connection)) {
    return;
  }
  registeredConnections.add(connection);

  connection.on('connected', () => {
    console.info('Database connected');
  });

  connection.on('reconnected', () => {
    console.info('Database reconnected');
  });

  connection.on('disconnected', () => {
    console.warn('Database disconnected');
  });

  connection.on('error', (error) => {
    console.error('Database connection error:', formatSafeDbError(error));
  });
};

const getDatabaseStatus = (mongooseInstance = mongoose) => {
  const readyState = mongooseInstance.connection.readyState;
  const state = READY_STATES[readyState] ?? 'unknown';
  return Object.freeze({
    state,
    ready: readyState === 1,
  });
};

const isDatabaseReady = (mongooseInstance = mongoose) =>
  mongooseInstance.connection.readyState === 1;

const connectDatabase = async (mongoConfig = {}, { mongooseInstance = mongoose } = {}) => {
  const uri = typeof mongoConfig === 'string'
    ? mongoConfig.trim()
    : (mongoConfig.uri ?? process.env.MONGODB_URI ?? '').trim();

  if (!uri) {
    throw new Error('MONGODB_URI is required');
  }
  if (!uri.startsWith('mongodb://') && !uri.startsWith('mongodb+srv://')) {
    throw new Error('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  }

  registerConnectionListeners(mongooseInstance.connection);

  if (mongooseInstance.connection.readyState === 1) {
    return mongooseInstance.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const options = {
    family: 4,
    maxPoolSize: mongoConfig.maxPoolSize ?? 10,
    minPoolSize: mongoConfig.minPoolSize ?? 0,
    serverSelectionTimeoutMS: mongoConfig.serverSelectionTimeoutMS ?? 5000,
    socketTimeoutMS: mongoConfig.socketTimeoutMS ?? 45000,
    connectTimeoutMS: mongoConfig.connectTimeoutMS ?? 10000,
  };

  connectPromise = mongooseInstance
    .connect(uri, options)
    .then(() => mongooseInstance.connection)
    .catch((error) => {
      throw new Error(`Failed to connect to MongoDB: ${formatSafeDbError(error)}`);
    })
    .finally(() => {
      connectPromise = null;
    });

  return connectPromise;
};

const disconnectDatabase = async ({ mongooseInstance = mongoose } = {}) => {
  connectPromise = null;

  if (mongooseInstance.connection.readyState === 0) {
    return;
  }

  await mongooseInstance.connection.close();
};

export {
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
  isDatabaseReady,
};
export default connectDatabase;

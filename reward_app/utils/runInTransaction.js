import mongoose from 'mongoose';

/**
 * Executes an async callback inside a MongoDB session transaction.
 * Ensures session cleanup even on error.
 */
const runInTransaction = async (work, { mongooseInstance = mongoose } = {}) => {
  const session = await mongooseInstance.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
};

export { runInTransaction };

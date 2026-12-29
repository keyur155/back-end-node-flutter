const buildDateParts = (date = new Date()) => ({
  dateString: `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`,
  orderIdPrefix: `${date.getDate()}${date.getMonth() + 1}${date.getFullYear()}`,
});

/**
 * Atomically increments the daily OrderCounter and returns the next order ID
 * preserving the existing format: "<day><month><year><3-digit-padded-count>".
 *
 * Retries once on E11000 duplicate-key error to handle concurrent first-of-day upserts.
 */
const generateNextOrderId = async (
  OrderCounterModel,
  { date = new Date(), session = null } = {}
) => {
  const { dateString, orderIdPrefix } = buildDateParts(date);
  const options = {
    new: true,
    upsert: true,
    ...(session ? { session } : {}),
  };

  let counter;
  try {
    counter = await OrderCounterModel.findOneAndUpdate(
      { date: dateString },
      { $inc: { count: 1 } },
      options
    );
  } catch (error) {
    if (error?.code !== 11000) {
      throw error;
    }
    counter = await OrderCounterModel.findOneAndUpdate(
      { date: dateString },
      { $inc: { count: 1 } },
      { new: true, ...(session ? { session } : {}) }
    );
  }

  if (!counter || typeof counter.count !== 'number') {
    throw new Error('Failed to generate order counter');
  }

  return `${orderIdPrefix}${String(counter.count).padStart(3, '0')}`;
};

export { buildDateParts, generateNextOrderId };

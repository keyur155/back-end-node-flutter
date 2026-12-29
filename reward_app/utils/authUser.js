const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

/**
 * Extracts and validates the authenticated user ID from verified JWT claims.
 * If req.query.userid is supplied, it must match the authenticated user ID
 * (prevents IDOR / cross-user access).
 *
 * Returns { ok: true, userId } or { ok: false, status: 401 | 403, message }.
 */
const resolveAuthorizedUserId = (req) => {
  const rawJwtUserId = req?.user?.userId;
  const userId = typeof rawJwtUserId === 'string' ? rawJwtUserId.trim() : '';

  if (!userId || !OBJECT_ID_REGEX.test(userId)) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  const queryUserId = req?.query?.userid;
  if (queryUserId !== undefined && queryUserId !== null && queryUserId !== '') {
    if (typeof queryUserId !== 'string' || queryUserId.trim() !== userId) {
      return { ok: false, status: 403, message: 'Forbidden: cannot access another user resource' };
    }
  }

  return { ok: true, userId };
};

const buildUserScopedRequest = (req, userId) => ({
  path: req.path,
  query: {
    ...(req.query && typeof req.query === 'object' ? req.query : {}),
    userid: userId,
  },
});

const parsePositiveSafeInt = (value) => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
};

const isValidObjectIdString = (value) =>
  typeof value === 'string' && OBJECT_ID_REGEX.test(value.trim());

export {
  OBJECT_ID_REGEX,
  buildUserScopedRequest,
  isValidObjectIdString,
  parsePositiveSafeInt,
  resolveAuthorizedUserId,
};

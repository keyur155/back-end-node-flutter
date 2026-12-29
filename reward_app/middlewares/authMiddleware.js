import jwt from 'jsonwebtoken';
import { getEnv } from '../../config/env.js';

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;
const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

const extractBearerToken = (authHeader) => {
  if (typeof authHeader !== 'string') {
    return null;
  }
  const match = authHeader.trim().match(BEARER_HEADER_REGEX);
  return match ? match[1] : null;
};

const authMiddleware = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({ message: 'No token provided', success: 'false' });
  }

  const token = extractBearerToken(authHeader);
  if (!token) {
    return res.status(401).json({ message: 'Access denied. Invalid authorization format.' });
  }

  let jwtSecret;
  try {
    jwtSecret = getEnv().jwt.secret;
  } catch {
    return res.status(500).json({ message: 'Authentication configuration error' });
  }

  try {
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (!decoded || typeof decoded !== 'object') {
      return res.status(401).json({ message: 'Invalid token.' });
    }

    // Strictly reject admin tokens on normal user routes.
    if (
      decoded.tokenType === 'admin' ||
      decoded.role === 'admin' ||
      decoded.role === 'super admin'
    ) {
      return res.status(403).json({ message: 'Access denied. User token required.' });
    }

    // Preserve compatibility with legacy user tokens (no tokenType/role claim),
    // while rejecting any unknown tokenType.
    if (decoded.tokenType !== undefined && decoded.tokenType !== 'user') {
      return res.status(401).json({ message: 'Invalid token.' });
    }

    const userId = typeof decoded.userId === 'string' ? decoded.userId.trim() : '';
    if (!userId || !OBJECT_ID_REGEX.test(userId)) {
      return res.status(401).json({ message: 'Invalid token.' });
    }

    req.user = decoded;
    return next();
  } catch {
    return res.status(401).json({ message: 'Invalid token.' });
  }
};

export { extractBearerToken };
export default authMiddleware;

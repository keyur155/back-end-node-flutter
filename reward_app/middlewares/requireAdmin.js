import jwt from 'jsonwebtoken';
import { getEnv } from '../../config/env.js';
import { extractBearerToken } from './authMiddleware.js';

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
const ALLOWED_ADMIN_ROLES = Object.freeze(['admin', 'super admin']);

const requireAdmin = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({ success: false, message: 'No token provided' });
  }

  const token = extractBearerToken(authHeader);
  if (!token) {
    return res.status(401).json({ success: false, message: 'Invalid authorization format' });
  }

  let jwtSecret;
  try {
    jwtSecret = getEnv().jwt.secret;
  } catch {
    return res.status(500).json({ success: false, message: 'Authentication configuration error' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }

  if (!decoded || typeof decoded !== 'object') {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }

  // Strictly enforce admin token type and role from signed JWT claims only.
  if (decoded.tokenType !== 'admin' || !ALLOWED_ADMIN_ROLES.includes(decoded.role)) {
    return res.status(403).json({ success: false, message: 'Admin access required' });
  }

  const adminId = typeof decoded.adminId === 'string' ? decoded.adminId.trim() : '';
  if (!adminId || !OBJECT_ID_REGEX.test(adminId)) {
    return res.status(401).json({ success: false, message: 'Invalid token' });
  }

  req.admin = {
    adminId,
    username: typeof decoded.username === 'string' ? decoded.username : undefined,
    role: decoded.role,
  };
  return next();
};

export { ALLOWED_ADMIN_ROLES };
export default requireAdmin;

const jwt = require('jsonwebtoken');
const db = require('../db');

const getBearerToken = (req) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  return scheme === 'Bearer' ? token : null;
};

/**
 * Authentication middleware to verify JWT tokens
 * Extracts token from Authorization header and validates it
 * Adds user information to req.user for authenticated requests
 */
const authenticateToken = (req, res, next) => {
  const token = getBearerToken(req);

  if (!token) {
    return res.status(401).json({ 
      error: 'Access token required',
      message: 'Please provide a valid authentication token in the Authorization header'
    });
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err || !user || !user.restaurant_id || user.client_type) {
      console.error('Restaurant token verification failed');
      return res.status(403).json({ 
        error: 'Invalid or expired token',
        message: 'The provided token is invalid or has expired. Please login again.'
      });
    }
    
    // Add user information to request object
    req.user = user;
    next();
  });
};

/**
 * Optional authentication middleware
 * Similar to authenticateToken but doesn't fail if no token is provided
 * Useful for endpoints that have different behavior for authenticated vs anonymous users
 */
const optionalAuth = (req, res, next) => {
  const token = getBearerToken(req);

  if (!token) {
    req.user = null;
    return next();
  }

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) {
      req.user = null;
    } else {
      req.user = user;
    }
    next();
  });
};

const authenticateClient = async (req, res, next) => {
  const token = getBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Customer session token required' });
  }

  let user;
  try {
    user = jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired customer session' });
  }

  const table = user.client_type === 'internal' ? 'InternalClient'
    : user.client_type === 'external' ? 'ExternalClient' : null;
  if (!table || !user.client_id || !user.restaurant_id) {
    return res.status(403).json({ error: 'Invalid or expired customer session' });
  }

  try {
    const { rows } = await db.query(
      `SELECT id, restaurant_id FROM ${table}
       WHERE id = $1 AND restaurant_id = $2 AND session_token = $3`,
      [user.client_id, user.restaurant_id, token]
    );
    if (rows.length === 0) {
      return res.status(403).json({ error: 'Invalid or expired customer session' });
    }

    req.client = {
      client_id: rows[0].id,
      client_type: user.client_type,
      restaurant_id: rows[0].restaurant_id,
      session_token: token
    };
    return next();
  } catch (err) {
    console.error('Customer session verification failed:', err);
    return res.status(500).json({ error: 'Unable to verify customer session' });
  }
};

module.exports = {
  authenticateToken,
  optionalAuth,
  authenticateClient
};

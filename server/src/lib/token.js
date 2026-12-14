const jwt = require('jsonwebtoken');
const prisma = require('./prisma');

// Single place that signs and verifies session JWTs.
const ALGORITHM = 'HS256';
const ISSUER = 'task-flow-api';
const AUDIENCE = 'task-flow-web';
const TOKEN_TTL_SECONDS = 24 * 60 * 60; // shortcut: no refresh flow yet, so 1 day keeps users logged in for a workday

const signToken = (user) =>
  jwt.sign({ userId: user.id, tv: user.tokenVersion ?? 0 }, process.env.JWT_SECRET, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    audience: AUDIENCE,
    expiresIn: TOKEN_TTL_SECONDS,
  });

// Returns the decoded payload, or null if the token is invalid, expired or revoked.
const verifyToken = async (token) => {
  if (!token) return null;
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: AUDIENCE,
    });
  } catch {
    return null;
  }
  if (typeof decoded.userId !== 'string' || !Number.isInteger(decoded.tv)) return null;

  const user = await prisma.user.findUnique({ where: { id: decoded.userId }, select: { tokenVersion: true } });
  if (!user || user.tokenVersion !== decoded.tv) return null;
  return decoded;
};

module.exports = { signToken, verifyToken, TOKEN_TTL_SECONDS };

const validator = require('validator');
const prisma = require('./prisma');
const logger = require('./logger');

// Canonical form for every stored or compared email: trim, Unicode NFKC, lowercase.
const normalizeEmail = (raw) => (typeof raw === 'string' ? raw.trim().normalize('NFKC').toLowerCase() : raw);

// Accounts that may own an already-normalised email (at most 2). Accounts created before normalisation
// may be stored in express-validator's old normalizeEmail() form (default options: provider dots and
// subaddresses stripped) or with mixed case from an OAuth provider.
const findEmailCandidates = async (email, select) => {
  const exact = await prisma.user.findUnique({ where: { email }, select });
  if (exact) return [exact];
  const legacy = validator.normalizeEmail(email) || email;
  return prisma.user.findMany({
    where: { OR: [{ email: legacy }, { email: { equals: email, mode: 'insensitive' } }] },
    select,
    take: 2,
  });
};

// The one account for this email, or null when none or several match (never guess between accounts).
const findUserByEmail = async (email, select) => {
  const matches = await findEmailCandidates(email, select);
  if (matches.length > 1) {
    logger.error('Email lookup matched several accounts; refusing to pick one. Run the duplicate-email report.');
    return null;
  }
  return matches[0] || null;
};

// True when any account may own the email, ambiguous ones included: blocks creating another account.
const isEmailTaken = async (email) => (await findEmailCandidates(email, { id: true })).length > 0;

module.exports = { normalizeEmail, findUserByEmail, isEmailTaken };

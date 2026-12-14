const validator = require('validator');
const prisma = require('./prisma');

// Canonical form for every stored or compared email: trim, Unicode NFKC, lowercase.
const normalizeEmail = (raw) => (typeof raw === 'string' ? raw.trim().normalize('NFKC').toLowerCase() : raw);

// Finds a user by an already-normalised email. Accounts created before normalisation may be stored in
// express-validator's old normalizeEmail() form (Gmail dots and +tags stripped) or with mixed case from
// an OAuth provider; fall back to those, but only when exactly one account matches.
const findUserByEmail = async (email, select) => {
  const exact = await prisma.user.findUnique({ where: { email }, select });
  if (exact) return exact;

  const legacy = validator.normalizeEmail(email) || email;
  const matches = await prisma.user.findMany({
    where: { OR: [{ email: legacy }, { email: { equals: email, mode: 'insensitive' } }] },
    select,
    take: 2,
  });
  if (matches.length > 1) {
    console.error('Email lookup matched several accounts; refusing to pick one. Run the duplicate-email report.');
    return null;
  }
  return matches[0] || null;
};

module.exports = { normalizeEmail, findUserByEmail };

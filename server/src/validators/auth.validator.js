const { body, text, email } = require('./common');

// bcrypt only reads the first 72 bytes; reject longer passwords at signup instead of silently ignoring the tail.
const BCRYPT_MAX_BYTES = 72;

const name = () => text(body('name'), 'Name', { min: 2, max: 50 });

const signupValidator = [
  name(),
  email(),
  body('password')
    .custom((v) => typeof v === 'string').withMessage('Password is required').bail()
    .isLength({ min: 8 }).withMessage('Password must be at least 8 characters').bail()
    .custom((v) => Buffer.byteLength(v, 'utf8') <= BCRYPT_MAX_BYTES).withMessage('Password must be at most 72 bytes'),
];

const loginValidator = [
  email(),
  // Generous cap: accounts made before the 72-byte rule must still log in (bcrypt ignores the extra bytes).
  body('password')
    .custom((v) => typeof v === 'string').withMessage('Password is required').bail()
    .isLength({ min: 1, max: 1024 }).withMessage('Password is required'),
];

const updateProfileValidator = [name()];

module.exports = { signupValidator, loginValidator, updateProfileValidator };

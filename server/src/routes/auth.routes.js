const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { signup, login, logout, me, updateProfile, googleLogin, googleCallback, githubLogin, githubCallback } = require('../controllers/auth.controller');
const { signupValidator, loginValidator, updateProfileValidator } = require('../validators/auth.validator');
const validate = require('../middleware/validate.middleware');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');

// Throttle signup/login attempts per IP to slow down credential-stuffing and brute-force attacks
const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts from this IP. Please try again in 15 minutes.' },
});

// Throttle failed logins per account, whatever IP they come from. Runs after validation so the email is normalized.
// shortcut: anyone can lock a known email out for one window; add CAPTCHA or email unlock if that is abused.
const accountLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `login:${req.body.email}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many failed attempts for this account. Please try again in 15 minutes.' },
});

router.post('/signup', authRateLimiter, signupValidator, validate, signup);
router.post('/login', authRateLimiter, loginValidator, validate, accountLoginLimiter, login);
router.post('/logout', logout);
router.get('/me', authMiddleware, me);
router.put('/profile', authMiddleware, updateProfileValidator, validate, updateProfile);

// OAuth Routes
router.get('/google', limits.oauth, googleLogin);
router.get('/google/callback', limits.oauth, googleCallback);
router.get('/github', limits.oauth, githubLogin);
router.get('/github/callback', limits.oauth, githubCallback);

module.exports = router;

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const { signup, login, logout, me, updateProfile, googleLogin, googleCallback, githubLogin, githubCallback } = require('../controllers/auth.controller');
const { signupValidator, loginValidator, updateProfileValidator } = require('../validators/auth.validator');
const validate = require('../middleware/validate.middleware');
const authMiddleware = require('../middleware/auth.middleware');

// Throttle signup/login attempts per IP to slow down credential-stuffing and brute-force attacks
const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts from this IP. Please try again in 15 minutes.' },
});

router.post('/signup', authRateLimiter, signupValidator, validate, signup);
router.post('/login', authRateLimiter, loginValidator, validate, login);
router.post('/logout', logout);
router.get('/me', authMiddleware, me);
router.put('/profile', authMiddleware, updateProfileValidator, validate, updateProfile);

// OAuth Routes
router.get('/google', googleLogin);
router.get('/google/callback', googleCallback);
router.get('/github', githubLogin);
router.get('/github/callback', githubCallback);

module.exports = router;

const bcrypt = require('bcryptjs');
const prisma = require('../lib/prisma');
const axios = require('axios');
const { createState, consumeState, safeEqual, OAuthStateUnavailableError } = require('../lib/oauthState');
const { signToken, verifyToken, TOKEN_TTL_SECONDS } = require('../lib/token');
const { disconnectUserSockets } = require('../lib/socket');
const { normalizeEmail, findUserByEmail, isEmailTaken } = require('../lib/userLookup');
const logger = require('../lib/logger');

const isProduction = process.env.NODE_ENV === 'production';

const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  path: "/",
  maxAge: TOKEN_TTL_SECONDS * 1000,
};

const BCRYPT_COST = 12;
// Compared against when the account is missing or has no password, so every failed login costs one bcrypt compare.
const DUMMY_HASH = bcrypt.hashSync('task-flow-dummy-password', BCRYPT_COST);
const INVALID_CREDENTIALS = { error: 'Invalid credentials' };

const signup = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // Check if user already exists
    const existingUser = await isEmailTaken(email);
    if (existingUser) {
      return res.status(409).json({ error: 'Email already in use' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, BCRYPT_COST);

    // Create user
    const user = await prisma.user.create({
      data: { name, email, password: hashedPassword, provider: 'email' },
      select: { id: true, name: true, email: true, createdAt: true, tokenVersion: true },
    });

    const { tokenVersion: _tv, ...publicUser } = user;
    res.cookie('token', signToken(user), cookieOptions);

    res.status(201).json({ user: publicUser });
  } catch (err) {
    logger.error({ err }, 'Signup error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Same work and same response whether the account is missing, OAuth-only or the password is wrong
    const user = await findUserByEmail(email);
    const isValidPassword = await bcrypt.compare(password, user?.password || DUMMY_HASH);
    if (!user?.password || !isValidPassword) {
      return res.status(401).json(INVALID_CREDENTIALS);
    }

    // Upgrade hashes created with a lower cost
    if (bcrypt.getRounds(user.password) < BCRYPT_COST) {
      await prisma.user.update({ where: { id: user.id }, data: { password: await bcrypt.hash(password, BCRYPT_COST) } });
    }

    res.cookie('token', signToken(user), cookieOptions);

    const { password: _, tokenVersion: _tv, providerId: _pid, ...publicUser } = user;
    res.json({ user: publicUser });
  } catch (err) {
    logger.error({ err }, 'Login error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

// No auth middleware: an expired cookie must still be able to log out.
const logout = async (req, res) => {
  try {
    // Revoke every token for this user (all devices), not just this cookie
    const decoded = await verifyToken(req.cookies?.token);
    if (decoded) {
      await prisma.user.update({ where: { id: decoded.userId }, data: { tokenVersion: { increment: 1 } } });
      disconnectUserSockets(decoded.userId);
    }
    res.clearCookie('token', {
      ...cookieOptions,
      maxAge: 0,
    });
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    logger.error({ err }, 'Logout error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const me = async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { 
        id: true, 
        name: true, 
        email: true, 
        createdAt: true,
        avatarUrl: true,
        provider: true,
        _count: {
          select: {
            memberships: true,
            assignedTasks: true,
          }
        }
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user });
  } catch (err) {
    logger.error({ err, userId: req.user?.userId }, 'Me auth error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const updateProfile = async (req, res) => {
  try {
    const { name } = req.body;

    const user = await prisma.user.update({
      where: { id: req.user.userId },
      data: { name },
      select: {
        id: true,
        name: true,
        email: true,
        createdAt: true,
        avatarUrl: true,
        provider: true,
        _count: {
          select: {
            memberships: true,
            assignedTasks: true,
          }
        }
      },
    });

    res.json({ user });
  } catch (err) {
    logger.error({ err }, 'UPDATE PROFILE ERROR');
    res.status(500).json({ error: 'Internal server error' });
  }
};


// ==========================================
// OAUTH LOGIN (Google / GitHub)
// ==========================================
const OAUTH_STATE_COOKIE = 'oauth_state';
const oauthStateCookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax', // sent on the top-level redirect back from the provider
  path: '/api/auth',
  maxAge: 10 * 60 * 1000,
};

const loginError = (res, code) => res.redirect(`${process.env.CLIENT_URL}/login?error=${code}`);

// Issues a signed state and binds it to this browser with a cookie (blocks login CSRF).
// `?link=1` from a logged-in user marks the flow as "link this provider to my account".
const issueLoginState = async (req, res, provider) => {
  let linkUserId;
  if (req.query.link) {
    linkUserId = (await verifyToken(req.cookies?.token))?.userId;
    if (!linkUserId) return null;
  }
  const { state, nonce } = createState(`login_${provider}`, linkUserId ? { linkUserId } : {});
  res.cookie(OAUTH_STATE_COOKIE, nonce, oauthStateCookieOptions);
  return state;
};

// Returns the state data if it is valid and was issued to this browser, else null.
// Throws OAuthStateUnavailableError when the nonce store is down (see stateUnavailable).
const verifyLoginState = async (req, res, provider) => {
  const data = await consumeState(req.query.state, `login_${provider}`);
  const browserNonce = req.cookies?.[OAUTH_STATE_COOKIE];
  res.clearCookie(OAUTH_STATE_COOKIE, { ...oauthStateCookieOptions, maxAge: undefined });
  if (!data || !browserNonce || !safeEqual(data.nonce, browserNonce)) return null;
  return data;
};

// Nonce store down: fail closed with a clear 503 instead of accepting a possibly replayed state.
const stateUnavailable = (res, err) => {
  logger.warn({ err }, 'OAuth state store unavailable');
  return res.status(503).json({ error: 'Sign-in is temporarily unavailable. Please try again in a minute.' });
};

const googleRedirectUri = (req) =>
  `${process.env.SERVER_URL || `${req.protocol}://${req.get('host')}`}/api/auth/google/callback`;

const googleLogin = async (req, res) => {
  let state;
  try {
    state = await issueLoginState(req, res, 'google');
  } catch (err) {
    logger.error({ err }, 'google login start error');
    return loginError(res, 'oauth_failed');
  }
  if (!state) return loginError(res, 'not_authenticated');
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${process.env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(googleRedirectUri(req))}&response_type=code&scope=profile%20email&state=${encodeURIComponent(state)}`;
  res.redirect(url);
};

const googleCallback = async (req, res) => {
  let stateData;
  try {
    stateData = await verifyLoginState(req, res, 'google');
  } catch (err) {
    if (err instanceof OAuthStateUnavailableError) return stateUnavailable(res, err);
    throw err;
  }
  if (!stateData) return loginError(res, 'invalid_state');

  try {
    const { data } = await axios.post('https://oauth2.googleapis.com/token', {
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      code: req.query.code,
      redirect_uri: googleRedirectUri(req),
      grant_type: 'authorization_code',
    });

    const profileRes = await axios.get('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });

    const profile = profileRes.data;
    await handleOAuthLogin(res, {
      email: profile.verified_email === true ? profile.email : null,
      name: profile.name,
      avatarUrl: profile.picture,
      provider: 'google',
      providerId: String(profile.id),
      linkUserId: stateData.linkUserId,
    });
  } catch (err) {
    logger.error({ err }, 'Google Auth Error');
    loginError(res, 'oauth_failed');
  }
};

const githubLogin = async (req, res) => {
  let state;
  try {
    state = await issueLoginState(req, res, 'github');
  } catch (err) {
    logger.error({ err }, 'github login start error');
    return loginError(res, 'oauth_failed');
  }
  if (!state) return loginError(res, 'not_authenticated');
  const url = `https://github.com/login/oauth/authorize?client_id=${process.env.GITHUB_CLIENT_ID}&scope=user:email&state=${encodeURIComponent(state)}`;
  res.redirect(url);
};

const githubCallback = async (req, res) => {
  let stateData;
  try {
    stateData = await verifyLoginState(req, res, 'github');
  } catch (err) {
    if (err instanceof OAuthStateUnavailableError) return stateUnavailable(res, err);
    throw err;
  }
  if (!stateData) return loginError(res, 'invalid_state');

  try {
    const { data } = await axios.post('https://github.com/login/oauth/access_token', {
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      code: req.query.code,
    }, {
      headers: { Accept: 'application/json' }
    });

    const headers = { Authorization: `Bearer ${data.access_token}` };
    const profile = (await axios.get('https://api.github.com/user', { headers })).data;

    // Email may be private in the profile; only a primary AND verified address is trusted
    const emails = (await axios.get('https://api.github.com/user/emails', { headers })).data;
    const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : null;

    await handleOAuthLogin(res, {
      email: primary?.email || null,
      name: profile.name || profile.login,
      avatarUrl: profile.avatar_url,
      provider: 'github',
      providerId: String(profile.id),
      linkUserId: stateData.linkUserId,
    });
  } catch (err) {
    logger.error({ err }, 'GitHub Auth Error');
    loginError(res, 'oauth_failed');
  }
};

// Common handler for OAuth login. `email` must already be provider-verified (null otherwise).
// Never links to an existing account by email: that account must log in first and link explicitly.
const handleOAuthLogin = async (res, { email: providerEmail, name, avatarUrl, provider, providerId, linkUserId }) => {
  if (!providerEmail) return loginError(res, 'email_unverified');
  const email = normalizeEmail(providerEmail);

  let user;

  if (linkUserId) {
    // shortcut: one provider per user (single provider/providerId column); add a linked-accounts table for several.
    const owner = await prisma.user.findFirst({ where: { provider, providerId } });
    if (owner && owner.id !== linkUserId) return loginError(res, 'account_exists');
    user = await prisma.user.update({ where: { id: linkUserId }, data: { provider, providerId } });
  } else {
    user = await prisma.user.findFirst({ where: { provider, providerId } });

    if (!user) {
      // Accounts linked before this fix may carry another provider label; accept only an exact id + verified email match
      const legacy = await prisma.user.findFirst({ where: { providerId, email: { equals: email, mode: 'insensitive' } } });
      if (legacy && !legacy.password) user = legacy;
    }

    if (!user) {
      if (await isEmailTaken(email)) return loginError(res, 'account_exists');
      user = await prisma.user.create({ data: { email, name, provider, providerId, avatarUrl } });
    }
  }

  res.cookie('token', signToken(user), cookieOptions);
  res.redirect(`${process.env.CLIENT_URL}/dashboard?login_success=${provider}`);
};

module.exports = { cookieOptions, signup, login, logout, me, updateProfile, googleLogin, googleCallback, githubLogin, githubCallback };
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const prisma = require('../lib/prisma');
const axios = require('axios');
const { createState, consumeState } = require('../lib/oauthState');

const isProduction = process.env.NODE_ENV === 'production';

const cookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  path: "/",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};

const signup = async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(409).json({ error: 'Email already in use' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 12);

    // Create user
    const user = await prisma.user.create({
      data: { name, email, password: hashedPassword, provider: 'email' },
      select: { id: true, name: true, email: true, createdAt: true },
    });

    // Generate token
    const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });

    // Set cookie
    res.cookie('token', token, cookieOptions);

    res.status(201).json({ user });
  } catch (err) {
    console.error('SIGNUP ERROR:', {
      message: err.message,
      stack: err.stack,
      body: { ...req.body, password: '***' } // Log everything but the password
    });
    res.status(500).json({ error: 'Internal server error', details: err.message });
  }
};

const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Find user
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Check password (if user signed up via OAuth they won't have a password)
    if (!user.password) {
      return res.status(401).json({ error: `Please sign in using your ${user.provider} account.` });
    }

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Generate token
    const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });

    // Set cookie
    res.cookie('token', token, cookieOptions);

    const { password: _, ...userWithoutPassword } = user;
    res.json({ user: userWithoutPassword });
  } catch (err) {
    console.error('LOGIN ERROR:', {
      message: err.message,
      stack: err.stack,
      email: req.body.email
    });
    res.status(500).json({ error: 'Internal server error', details: err.message });
  }
};

const logout = async (req, res) => {
  try {
    res.clearCookie('token', {
      ...cookieOptions,
      maxAge: 0,
    });
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    console.error('Logout error:', err);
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
    console.error('ME AUTH ERROR:', {
      message: err.message,
      userId: req.user?.userId
    });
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
    console.error('UPDATE PROFILE ERROR:', err);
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
const issueLoginState = (req, res, provider) => {
  let linkUserId;
  if (req.query.link) {
    try {
      linkUserId = jwt.verify(req.cookies?.token, process.env.JWT_SECRET).userId;
    } catch {
      return null;
    }
  }
  const { state, nonce } = createState(`login_${provider}`, linkUserId ? { linkUserId } : {});
  res.cookie(OAUTH_STATE_COOKIE, nonce, oauthStateCookieOptions);
  return state;
};

// Returns the state data if it is valid and was issued to this browser, else null.
const verifyLoginState = (req, res, provider) => {
  const data = consumeState(req.query.state, `login_${provider}`);
  const browserNonce = req.cookies?.[OAUTH_STATE_COOKIE];
  res.clearCookie(OAUTH_STATE_COOKIE, { ...oauthStateCookieOptions, maxAge: undefined });
  if (!data || !browserNonce || data.nonce !== browserNonce) return null;
  return data;
};

const googleRedirectUri = (req) =>
  `${process.env.SERVER_URL || `${req.protocol}://${req.get('host')}`}/api/auth/google/callback`;

const googleLogin = (req, res) => {
  const state = issueLoginState(req, res, 'google');
  if (!state) return loginError(res, 'not_authenticated');
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${process.env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(googleRedirectUri(req))}&response_type=code&scope=profile%20email&state=${encodeURIComponent(state)}`;
  res.redirect(url);
};

const googleCallback = async (req, res) => {
  const stateData = verifyLoginState(req, res, 'google');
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
    console.error('Google Auth Error:', err.response?.data || err.message);
    loginError(res, 'oauth_failed');
  }
};

const githubLogin = (req, res) => {
  const state = issueLoginState(req, res, 'github');
  if (!state) return loginError(res, 'not_authenticated');
  const url = `https://github.com/login/oauth/authorize?client_id=${process.env.GITHUB_CLIENT_ID}&scope=user:email&state=${encodeURIComponent(state)}`;
  res.redirect(url);
};

const githubCallback = async (req, res) => {
  const stateData = verifyLoginState(req, res, 'github');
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
    console.error('GitHub Auth Error:', err.response?.data || err.message);
    loginError(res, 'oauth_failed');
  }
};

// Common handler for OAuth login. `email` must already be provider-verified (null otherwise).
// Never links to an existing account by email: that account must log in first and link explicitly.
const handleOAuthLogin = async (res, { email, name, avatarUrl, provider, providerId, linkUserId }) => {
  if (!email) return loginError(res, 'email_unverified');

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
      const legacy = await prisma.user.findFirst({ where: { providerId, email } });
      if (legacy && !legacy.password) user = legacy;
    }

    if (!user) {
      if (await prisma.user.findUnique({ where: { email } })) return loginError(res, 'account_exists');
      user = await prisma.user.create({ data: { email, name, provider, providerId, avatarUrl } });
    }
  }

  const token = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '7d' });
  res.cookie('token', token, cookieOptions);
  res.redirect(`${process.env.CLIENT_URL}/dashboard?login_success=${provider}`);
};

module.exports = { signup, login, logout, me, updateProfile, googleLogin, googleCallback, githubLogin, githubCallback };
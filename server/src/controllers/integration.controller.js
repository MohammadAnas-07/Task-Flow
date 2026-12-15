const { verifyToken } = require('../lib/token');
const prisma = require('../lib/prisma');
const { encryptToken } = require('../lib/crypto');
const { isProjectMember } = require('../lib/access');
const { createState, consumeState, OAuthStateUnavailableError } = require('../lib/oauthState');
const { exchangeSlackCode } = require('../services/slack.service');
const { getGoogleCalendarAuthUrl, exchangeGoogleCalendarCode } = require('../services/googleCalendar.service');
const logger = require('../lib/logger');

const clientUrl = () => process.env.CLIENT_URL || 'http://localhost:5173';

// Logged-in user from the auth cookie, or null. Callbacks redirect instead of returning 401 JSON.
const cookieUserId = async (req) => (await verifyToken(req.cookies?.token))?.userId || null;

// Issues a signed, single-use state bound to the caller and a project they belong to.
const issueIntegrationState = async (req, res, purpose) => {
  const { projectId } = req.query;
  if (!projectId) {
    res.status(400).json({ error: 'projectId is required' });
    return null;
  }
  if (!(await isProjectMember(req.user.userId, projectId))) {
    res.status(403).json({ error: 'You are not a member of this project' });
    return null;
  }
  return createState(purpose, { projectId, userId: req.user.userId }).state;
};

// Validates the callback: signed state, same logged-in user, still a project member.
const verifyIntegrationCallback = async (req, purpose) => {
  const data = await consumeState(req.query.state, purpose);
  if (!data || !req.query.code) return null;
  const userId = await cookieUserId(req);
  if (!userId || userId !== data.userId) return null;
  if (!(await isProjectMember(userId, data.projectId))) return null;
  return { projectId: data.projectId, userId };
};

const getSlackAuthUrl = async (req, res) => {
  try {
    const clientId = process.env.SLACK_CLIENT_ID;
    if (!clientId) {
      return res.status(503).json({ error: 'Slack integration is not available' });
    }

    const state = await issueIntegrationState(req, res, 'slack');
    if (!state) return;

    const redirectUri = `${process.env.SERVER_URL || 'http://localhost:5000'}/api/integrations/slack/callback`;
    const url = `https://slack.com/oauth/v2/authorize?client_id=${clientId}&scope=chat:write,incoming-webhook,commands&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
    res.json({ url });
  } catch (err) {
    logger.error({ err }, 'Get Slack Auth URL error');
    res.status(500).json({ error: 'Failed to generate Slack authorization URL' });
  }
};

// Nonce store down: fail closed with a clear 503 instead of accepting a possibly replayed state.
const stateUnavailable = (res, err) => {
  logger.warn({ err }, 'OAuth state store unavailable');
  return res.status(503).json({ error: 'Connecting integrations is temporarily unavailable. Please try again in a minute.' });
};

const handleSlackCallback = async (req, res) => {
  try {
    const verified = await verifyIntegrationCallback(req, 'slack');
    if (!verified) return res.redirect(`${clientUrl()}/projects?integration_error=slack`);
    const { projectId, userId } = verified;

    const slackData = await exchangeSlackCode(req.query.code);

    await prisma.integration.create({
      data: {
        type: 'SLACK',
        name: slackData.teamName || 'Slack Workspace',
        encryptedAccessToken: encryptToken(slackData.accessToken),
        webhookUrl: slackData.webhookUrl,
        channelId: slackData.channelId,
        channelName: slackData.channelName,
        events: ['TASK_CREATED', 'TASK_UPDATED', 'DEADLINE'],
        projectId,
        userId,
      },
    });

    res.redirect(`${clientUrl()}/projects/${projectId}?integration_success=slack`);
  } catch (err) {
    if (err instanceof OAuthStateUnavailableError) return stateUnavailable(res, err);
    logger.error({ err }, 'Slack OAuth callback error');
    res.redirect(`${clientUrl()}/projects?integration_error=slack`);
  }
};

const getGoogleCalendarAuth = async (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return res.status(503).json({ error: 'Google Calendar integration is not available' });
    }

    const state = await issueIntegrationState(req, res, 'google_calendar');
    if (!state) return;

    const url = getGoogleCalendarAuthUrl(state);
    res.json({ url });
  } catch (err) {
    logger.error({ err }, 'Get Google Calendar Auth URL error');
    res.status(500).json({ error: 'Failed to generate Google Calendar auth URL' });
  }
};

const handleGoogleCalendarCallback = async (req, res) => {
  try {
    const verified = await verifyIntegrationCallback(req, 'google_calendar');
    if (!verified) return res.redirect(`${clientUrl()}/projects?integration_error=google_calendar`);
    const { projectId, userId } = verified;

    const tokens = await exchangeGoogleCalendarCode(req.query.code);

    await prisma.integration.create({
      data: {
        type: 'GOOGLE_CALENDAR',
        name: 'Google Calendar Sync',
        encryptedAccessToken: encryptToken(tokens.access_token),
        encryptedRefreshToken: tokens.refresh_token ? encryptToken(tokens.refresh_token) : null,
        events: ['DEADLINE'],
        projectId,
        userId,
      },
    });

    res.redirect(`${clientUrl()}/projects/${projectId}?integration_success=google_calendar`);
  } catch (err) {
    if (err instanceof OAuthStateUnavailableError) return stateUnavailable(res, err);
    logger.error({ err }, 'Google Calendar callback error');
    res.redirect(`${clientUrl()}/projects?integration_error=google_calendar`);
  }
};
const getProjectIntegrations = async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.userId;

    const integrations = await prisma.integration.findMany({
      where: {
        userId,
        OR: [
          { projectId },
          { projectId: null },
        ],
      },
      select: {
        id: true,
        type: true,
        name: true,
        channelName: true,
        events: true,
        createdAt: true,
        projectId: true,
      },
    });

    res.json({ integrations });
  } catch (err) {
    logger.error({ err }, 'Get project integrations error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const updateIntegrationEvents = async (req, res) => {
  try {
    const { id } = req.params;
    const { events } = req.body;
    const userId = req.user.userId;

    const integration = await prisma.integration.findFirst({
      where: { id, userId },
    });

    if (!integration) {
      return res.status(404).json({ error: 'Integration not found' });
    }

    const updated = await prisma.integration.update({
      where: { id },
      data: { events: Array.isArray(events) ? events : [] },
      select: {
        id: true,
        type: true,
        name: true,
        events: true,
      },
    });

    res.json({ integration: updated });
  } catch (err) {
    logger.error({ err }, 'Update integration events error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const deleteIntegration = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.userId;

    const integration = await prisma.integration.findFirst({
      where: { id, userId },
    });

    if (!integration) {
      return res.status(404).json({ error: 'Integration not found' });
    }

    await prisma.integration.delete({ where: { id } });

    res.json({ message: 'Integration disconnected' });
  } catch (err) {
    logger.error({ err }, 'Delete integration error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = {
  getSlackAuthUrl,
  handleSlackCallback,
  getGoogleCalendarAuth,
  handleGoogleCalendarCallback,
  getProjectIntegrations,
  updateIntegrationEvents,
  deleteIntegration,
};
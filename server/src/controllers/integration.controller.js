const prisma = require('../lib/prisma');
const { encryptToken } = require('../lib/crypto');
const { exchangeSlackCode } = require('../services/slack.service');
const { getGoogleCalendarAuthUrl, exchangeGoogleCalendarCode } = require('../services/googleCalendar.service');

const getSlackAuthUrl = (req, res) => {
  try {
    const { projectId } = req.query;
    const clientId = process.env.SLACK_CLIENT_ID;
    if (!clientId) {
      return res.status(400).json({ error: 'SLACK_CLIENT_ID is not configured in server environment' });
    }

    const redirectUri = `${process.env.SERVER_URL || 'http://localhost:5000'}/api/integrations/slack/callback`;
    const state = JSON.stringify({ projectId, userId: req.user.userId });

    const url = `https://slack.com/oauth/v2/authorize?client_id=${clientId}&scope=chat:write,incoming-webhook,commands&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
    res.json({ url });
  } catch (err) {
    console.error('Get Slack Auth URL error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate Slack authorization URL' });
  }
};

const handleSlackCallback = async (req, res) => {
  try {
    const { code, state } = req.query;
    let parsedState = {};
    if (state) {
      try { parsedState = JSON.parse(state); } catch (e) {}
    }

    const { projectId, userId } = parsedState;
    const targetUserId = userId || req.user?.userId;

    const slackData = await exchangeSlackCode(code);

    const integration = await prisma.integration.create({
      data: {
        type: 'SLACK',
        name: slackData.teamName || 'Slack Workspace',
        encryptedAccessToken: encryptToken(slackData.accessToken),
        webhookUrl: slackData.webhookUrl,
        channelId: slackData.channelId,
        channelName: slackData.channelName,
        events: ['TASK_CREATED', 'TASK_UPDATED', 'DEADLINE'],
        projectId: projectId || null,
        userId: targetUserId,
      },
    });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    res.redirect(`${clientUrl}/projects/${projectId || ''}?integration_success=slack`);
  } catch (err) {
    console.error('Slack OAuth callback error:', err);
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    res.redirect(`${clientUrl}/projects?integration_error=slack`);
  }
};

const getGoogleCalendarAuth = (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      return res.status(400).json({ error: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured' });
    }

    const { projectId } = req.query;
    const state = JSON.stringify({ projectId, userId: req.user.userId });
    const url = getGoogleCalendarAuthUrl(state);
    res.json({ url });
  } catch (err) {
    console.error('Get Google Calendar Auth URL error:', err);
    res.status(500).json({ error: err.message || 'Failed to generate Google Calendar auth URL' });
  }
};

const handleGoogleCalendarCallback = async (req, res) => {
  try {
    const { code, state } = req.query;
    let parsedState = {};
    if (state) {
      try { parsedState = JSON.parse(state); } catch (e) {}
    }

    const { projectId, userId } = parsedState;
    const targetUserId = userId || req.user?.userId;

    const tokens = await exchangeGoogleCalendarCode(code);

    await prisma.integration.create({
      data: {
        type: 'GOOGLE_CALENDAR',
        name: 'Google Calendar Sync',
        encryptedAccessToken: encryptToken(tokens.access_token),
        encryptedRefreshToken: tokens.refresh_token ? encryptToken(tokens.refresh_token) : null,
        events: ['DEADLINE'],
        projectId: projectId || null,
        userId: targetUserId,
      },
    });

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    res.redirect(`${clientUrl}/projects/${projectId || ''}?integration_success=google_calendar`);
  } catch (err) {
    console.error('Google Calendar callback error:', err);
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';
    res.redirect(`${clientUrl}/projects?integration_error=google_calendar`);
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
    console.error('Get project integrations error:', err);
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
    console.error('Update integration events error:', err);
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
    console.error('Delete integration error:', err);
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

const axios = require('axios');
const prisma = require('../lib/prisma');
const { decryptToken } = require('../lib/crypto');
const { escapeSlack } = require('../lib/escape');
const logger = require('../lib/logger');

/**
 * Exchange OAuth code for Slack tokens
 */
const exchangeSlackCode = async (code) => {
  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  const redirectUri = `${process.env.SERVER_URL || 'http://localhost:5000'}/api/integrations/slack/callback`;

  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const { data } = await axios.post('https://slack.com/api/oauth.v2.access', params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  if (!data.ok) {
    throw new Error(data.error || 'Slack OAuth exchange failed');
  }

  return {
    accessToken: data.access_token || data.bot_user_id,
    botToken: data.access_token,
    teamName: data.team?.name,
    channelId: data.incoming_webhook?.channel_id,
    channelName: data.incoming_webhook?.channel,
    webhookUrl: data.incoming_webhook?.url,
  };
};

/**
 * Dispatch Slack notification message for project task events
 */
const sendSlackEventNotification = async ({ projectId, eventType, title, message, task, details }) => {
  try {
    const integrations = await prisma.integration.findMany({
      where: {
        projectId,
        type: 'SLACK',
      },
    });

    for (const integration of integrations) {
      // Check if eventType is enabled for this integration
      const enabledEvents = integration.events || [];
      if (enabledEvents.length > 0 && !enabledEvents.includes(eventType)) {
        continue;
      }

      const webhookUrl = integration.webhookUrl;
      const accessToken = decryptToken(integration.encryptedAccessToken);

      const payload = {
        text: `*${escapeSlack(title)}*: ${escapeSlack(message)}`,
        blocks: [
          {
            type: 'header',
            text: {
              type: 'plain_text',
              text: `📌 ${title}`,
              emoji: true,
            },
          },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*Task:* ${escapeSlack(task?.title || message)}\n*Priority:* ${escapeSlack(task?.priority || 'N/A')}\n*Status:* ${escapeSlack(task?.status || 'N/A')}\n${details ? `_${escapeSlack(details)}_` : ''}`,
            },
          },
        ],
      };

      if (webhookUrl) {
        await axios.post(webhookUrl, payload);
      } else if (accessToken && integration.channelId) {
        await axios.post(
          'https://slack.com/api/chat.postMessage',
          {
            channel: integration.channelId,
            ...payload,
          },
          {
            headers: { Authorization: `Bearer ${accessToken}` },
          }
        );
      }
    }
  } catch (err) {
    logger.error({ err }, 'Failed to send Slack event notification');
  }
};

module.exports = {
  exchangeSlackCode,
  sendSlackEventNotification,
};

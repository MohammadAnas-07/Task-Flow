const axios = require('axios');
const prisma = require('../lib/prisma');
const { decryptToken } = require('../lib/crypto');
const { escapeSlack } = require('../lib/escape');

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

// Slack integrations of a project that want this event type (an empty list means all events).
const getSlackIntegrations = async (projectId, eventType) => {
  const integrations = await prisma.integration.findMany({ where: { projectId, type: 'SLACK' } });
  return integrations.filter((i) => !i.events?.length || i.events.includes(eventType));
};

/**
 * Post one task event message to one Slack integration. Throws on failure so the event dispatcher retries.
 */
const postSlackEvent = async (integration, { title, message, task, details }) => {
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
};

const SEND_TIMEOUT_MS = 10_000;

/**
 * Post one workflow message (already Slack-escaped mrkdwn). The token is decrypted here, per call, and never
 * returned. Resolves { ok: true } or { ok: false, error, retryable } when Slack answered and did not post;
 * throws a credential-free Error when no answer came back (the message may or may not have been posted).
 */
const sendSlackMessage = async (integration, text) => {
  const send = () => {
    if (integration.webhookUrl) return axios.post(integration.webhookUrl, { text }, { timeout: SEND_TIMEOUT_MS });
    const accessToken = decryptToken(integration.encryptedAccessToken);
    if (!accessToken || !integration.channelId) return null;
    return axios.post(
      'https://slack.com/api/chat.postMessage',
      { channel: integration.channelId, text },
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: SEND_TIMEOUT_MS }
    );
  };
  let res;
  try {
    res = await send();
  } catch (err) {
    // Never pass the axios error on: err.config holds the webhook URL and the Authorization header.
    if (!err.response) throw new Error(`Slack did not answer (${err.code || 'network error'})`);
    const status = err.response.status;
    // 429 is surely not posted, so it is retried. A 5xx might have been posted: a person checks, nothing is resent.
    return { ok: false, error: `Slack rejected the message (HTTP ${status})`, retryable: status === 429, needsReview: status >= 500 };
  }
  if (!res) return { ok: false, error: 'The Slack integration has no webhook or channel', retryable: false };
  if (res.data && res.data.ok === false) {
    const code = String(res.data.error || 'unknown_error').replace(/[^a-z0-9_]/gi, '').slice(0, 60);
    return { ok: false, error: `Slack rejected the message (${code})`, retryable: code === 'ratelimited' };
  }
  return { ok: true };
};

module.exports = {
  exchangeSlackCode,
  getSlackIntegrations,
  postSlackEvent,
  sendSlackMessage,
};

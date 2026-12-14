const { google } = require('googleapis');
const prisma = require('../lib/prisma');
const { decryptToken, encryptToken } = require('../lib/crypto');
const logger = require('../lib/logger');

const getOAuthClient = () => {
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || `${process.env.SERVER_URL || 'http://localhost:5000'}/api/integrations/google-calendar/callback`;
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri
  );
};

/**
 * Generate Google Calendar OAuth authorization URL
 */
const getGoogleCalendarAuthUrl = (state) => {
  const oauth2Client = getOAuthClient();
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: ['https://www.googleapis.com/auth/calendar.events'],
    state,
  });
};

/**
 * Exchange code for tokens
 */
const exchangeGoogleCalendarCode = async (code) => {
  const oauth2Client = getOAuthClient();
  const { tokens } = await oauth2Client.getToken(code);
  return tokens;
};

/**
 * Get authenticated Google Calendar API instance for an integration
 */
const getCalendarClient = async (integration) => {
  const oauth2Client = getOAuthClient();
  const accessToken = decryptToken(integration.encryptedAccessToken);
  const refreshToken = decryptToken(integration.encryptedRefreshToken);

  oauth2Client.setCredentials({
    access_token: accessToken,
    refresh_token: refreshToken,
  });

  // Automatically handle token refresh if needed
  oauth2Client.on('tokens', async (tokens) => {
    if (tokens.access_token) {
      await prisma.integration.update({
        where: { id: integration.id },
        data: {
          encryptedAccessToken: encryptToken(tokens.access_token),
          ...(tokens.refresh_token ? { encryptedRefreshToken: encryptToken(tokens.refresh_token) } : {}),
        },
      });
    }
  });

  return google.calendar({ version: 'v3', auth: oauth2Client });
};

/**
 * Sync task due date to Google Calendar (create or update event)
 */
const syncTaskToGoogleCalendar = async (task, projectId, userId) => {
  try {
    if (!task || !task.dueDate) return;

    // Find active Google Calendar integrations for this project and user
    const integrations = await prisma.integration.findMany({
      where: {
        userId,
        projectId,
        type: 'GOOGLE_CALENDAR',
      },
    });

    if (integrations.length === 0) return;

    const startDate = new Date(task.dueDate);
    const endDate = new Date(startDate.getTime() + 60 * 60 * 1000); // Default 1 hr

    const eventResource = {
      summary: `Task: ${task.title}`,
      description: `${task.description || ''}\n\nPriority: ${task.priority}\nStatus: ${task.status}`,
      start: { dateTime: startDate.toISOString() },
      end: { dateTime: endDate.toISOString() },
    };

    for (const integration of integrations) {
      const calendar = await getCalendarClient(integration);

      if (task.googleCalendarEventId) {
        // Update existing event
        try {
          await calendar.events.update({
            calendarId: 'primary',
            eventId: task.googleCalendarEventId,
            resource: eventResource,
          });
          logger.info(`Updated Google Calendar event ${task.googleCalendarEventId} for task ${task.id}`);
        } catch (err) {
          // If event not found on calendar, create a new one
          const created = await calendar.events.insert({
            calendarId: 'primary',
            resource: eventResource,
          });

          await prisma.task.update({
            where: { id: task.id },
            data: { googleCalendarEventId: created.data.id },
          });
        }
      } else {
        // Insert new event
        const created = await calendar.events.insert({
          calendarId: 'primary',
          resource: eventResource,
        });

        await prisma.task.update({
          where: { id: task.id },
          data: { googleCalendarEventId: created.data.id },
        });
        logger.info(`Created Google Calendar event ${created.data.id} for task ${task.id}`);
      }
    }
  } catch (err) {
    logger.error({ err }, 'Google Calendar sync error');
  }
};

/**
 * Remove event from Google Calendar on task deletion or due date removal
 */
const removeGoogleCalendarTaskEvent = async (task, projectId, userId) => {
  try {
    if (!task || !task.googleCalendarEventId) return;

    const integrations = await prisma.integration.findMany({
      where: {
        userId,
        projectId,
        type: 'GOOGLE_CALENDAR',
      },
    });

    for (const integration of integrations) {
      const calendar = await getCalendarClient(integration);
      try {
        await calendar.events.delete({
          calendarId: 'primary',
          eventId: task.googleCalendarEventId,
        });
        logger.info(`Deleted Google Calendar event ${task.googleCalendarEventId}`);
      } catch (err) {
        logger.error({ err }, 'Failed to delete Google Calendar event');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Remove Google Calendar event error');
  }
};

module.exports = {
  getGoogleCalendarAuthUrl,
  exchangeGoogleCalendarCode,
  syncTaskToGoogleCalendar,
  removeGoogleCalendarTaskEvent,
};

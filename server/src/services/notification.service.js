const prisma = require('../lib/prisma');
const { sendEmail } = require('./email.service');
const logger = require('../lib/logger');

const notifyUser = async ({ userId, type, title, message, emailHtml }) => {
  try {
    // 1. Create in-app notification
    await prisma.notification.create({
      data: {
        userId,
        title,
        message,
        type
      }
    });

    // 2. Send email
    if (emailHtml) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user) {
        await sendEmail({
          to: user.email,
          subject: title,
          html: emailHtml
        });
      }
    }
  } catch (err) {
    logger.error({ err }, 'Failed to notify user');
  }
};

const logActivity = async ({ projectId, userId, action, details }) => {
  try {
    await prisma.activity.create({
      data: {
        projectId,
        userId,
        action,
        details
      }
    });
  } catch (err) {
    logger.error({ err }, 'Failed to log activity');
  }
};

module.exports = {
  notifyUser,
  logActivity
};

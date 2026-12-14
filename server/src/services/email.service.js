const { Resend } = require('resend');
const logger = require('../lib/logger');

let resend = null;
if (process.env.RESEND_API_KEY) {
  resend = new Resend(process.env.RESEND_API_KEY);
}

const sendEmail = async ({ to, subject, html }) => {
  if (!resend) {
    logger.info(`[Email Mock] Subject: ${subject}`);
    return;
  }
  try {
    // In test mode, you must verify the domain or use a verified "From" address
    // We will use a standard noreply or the default Resend testing email if available
    const { data, error } = await resend.emails.send({
      from: 'Team Task Manager <onboarding@resend.dev>', // Resend testing domain
      to,
      subject,
      html
    });
    
    if (error) {
      logger.error({ err: error }, 'Resend API Error');
    }
  } catch (err) {
    logger.error({ err }, 'Email sending failed');
  }
};

module.exports = {
  sendEmail
};

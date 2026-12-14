const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const SLACK_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

// For user text placed inside HTML (emails).
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

// For user text inside Slack mrkdwn: blocks <!channel>, <@user> mentions and <url|text> links.
const escapeSlack = (value) => String(value ?? '').replace(/[&<>]/g, (c) => SLACK_ESCAPES[c]);

// For spreadsheet cells: a leading = + - @ tab or CR makes Excel/Sheets run the cell as a formula.
const escapeCsvCell = (value) => (typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

module.exports = { escapeHtml, escapeSlack, escapeCsvCell };

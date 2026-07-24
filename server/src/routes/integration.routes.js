const express = require('express');
const router = express.Router({ mergeParams: true });
const authMiddleware = require('../middleware/auth.middleware');
const {
  getSlackAuthUrl,
  handleSlackCallback,
  getGoogleCalendarAuth,
  handleGoogleCalendarCallback,
  getProjectIntegrations,
  updateIntegrationEvents,
  deleteIntegration,
} = require('../controllers/integration.controller');

// Public OAuth Callback endpoints
router.get('/slack/callback', handleSlackCallback);
router.get('/google-calendar/callback', handleGoogleCalendarCallback);
router.get('/google/callback', handleGoogleCalendarCallback);

// Authenticated OAuth endpoints
router.get('/slack/authorize', authMiddleware, getSlackAuthUrl);
router.get('/google-calendar/authorize', authMiddleware, getGoogleCalendarAuth);

// Project Integration Management endpoints
router.get('/projects/:projectId', authMiddleware, getProjectIntegrations);
router.put('/:id/events', authMiddleware, updateIntegrationEvents);
router.delete('/:id', authMiddleware, deleteIntegration);

module.exports = router;

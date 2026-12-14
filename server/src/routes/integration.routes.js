const express = require('express');
const router = express.Router({ mergeParams: true });
const validate = require('../middleware/validate.middleware');
const { integrationEventsValidator, integrationProjectQuery } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');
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
router.get('/slack/callback', limits.oauth, handleSlackCallback);
router.get('/google-calendar/callback', limits.oauth, handleGoogleCalendarCallback);
router.get('/google/callback', limits.oauth, handleGoogleCalendarCallback);

// Authenticated OAuth endpoints
router.get('/slack/authorize', limits.oauth, authMiddleware, integrationProjectQuery, validate, getSlackAuthUrl);
router.get('/google-calendar/authorize', limits.oauth, authMiddleware, integrationProjectQuery, validate, getGoogleCalendarAuth);

// Project Integration Management endpoints
router.get('/projects/:projectId', authMiddleware, getProjectIntegrations);
router.put('/:id/events', authMiddleware, integrationEventsValidator, validate, updateIntegrationEvents);
router.delete('/:id', authMiddleware, deleteIntegration);

module.exports = router;

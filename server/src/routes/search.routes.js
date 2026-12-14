const express = require('express');
const { globalSearch } = require('../controllers/search.controller');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');

const router = express.Router();

router.get('/', limits.search, authMiddleware, globalSearch);

module.exports = router;

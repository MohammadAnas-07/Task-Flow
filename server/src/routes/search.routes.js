const express = require('express');
const { globalSearch } = require('../controllers/search.controller');
const validate = require('../middleware/validate.middleware');
const { searchValidator } = require('../validators/misc.validator');
const authMiddleware = require('../middleware/auth.middleware');
const { limits } = require('../middleware/security.middleware');

const router = express.Router();

router.get('/', limits.search, authMiddleware, searchValidator, validate, globalSearch);

module.exports = router;

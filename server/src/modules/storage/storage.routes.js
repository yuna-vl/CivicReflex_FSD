const express = require('express');
const auth = require('../../middleware/auth');
const storageController = require('./storage.controller');

const router = express.Router();

router.use(auth);

router.post('/presign-upload', storageController.presignUpload);
router.get('/:key', storageController.getMediaUrl);

module.exports = router;

const { z } = require('zod');
const storageService = require('./storage.service');

const presignUploadSchema = z.object({
  mimeType: z.string().trim().min(1),
  sizeBytes: z.coerce.number().int().positive(),
  fileHeaderBase64: z.string().trim().max(256).optional()
});

const presignUpload = async (req, res, next) => {
  try {
    const body = presignUploadSchema.parse(req.body);
    const data = await storageService.requestPresignedUpload(body, req.user);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const getMediaUrl = async (req, res, next) => {
  try {
    const objectKey = decodeURIComponent(req.params.key || '');
    const data = await storageService.getAuthorizedDownloadUrl(objectKey, req.user);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  presignUpload,
  getMediaUrl
};

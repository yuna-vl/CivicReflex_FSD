/**
 * src/modules/storage/storage.service.js
 *
 * Secure S3-compatible / GCS-interop signed upload & retrieval service.
 * - Uses AWS Signature V4 query presigning with Node built-in `crypto`.
 * - Validates MIME types, magic bytes, file size, and object ownership.
 * - Preserves existing inline/base64 reports while enabling object storage when configured.
 */

const crypto = require('crypto');
const env = require('../../config/env');
const ApiError = require('../../utils/ApiError');
const MediaAsset = require('./mediaAsset.model');

const MIME_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm'
};

const ALLOWED_MIME_TYPES = new Set(Object.keys(MIME_EXTENSIONS));

const validateMagicBytes = (buffer, mimeType) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return false;
  }

  switch (mimeType) {
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/png':
      return (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/webp':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    case 'video/mp4':
      return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'video/webm':
      return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    default:
      return false;
  }
};

const isS3Configured = () => {
  return (
    env.storageProvider === 's3' &&
    Boolean(env.storageBucket) &&
    Boolean(env.storageAccessKeyId) &&
    Boolean(env.storageSecretAccessKey)
  );
};

const buildObjectKey = (userCode, mimeType) => {
  const ext = MIME_EXTENSIONS[mimeType];
  if (!ext) {
    throw new ApiError(400, `Unsupported media MIME type: ${mimeType}`);
  }
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const safeUser = String(userCode || 'anon').replace(/[^a-zA-Z0-9_-]/g, '');
  const id = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
  return `reports/${yyyy}/${mm}/${safeUser}/${id}.${ext}`;
};

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();
const sha256Hex = (data) => crypto.createHash('sha256').update(data, 'utf8').digest('hex');

const signS3Url = ({ method, objectKey, expiresInSeconds = 300, contentType = null }) => {
  if (!isS3Configured()) {
    throw new ApiError(503, 'Object storage is not configured on this server');
  }

  const endpoint = env.storageEndpoint || `https://${env.storageBucket}.s3.${env.storageRegion}.amazonaws.com`;
  const parsed = new URL(endpoint);
  const host = parsed.host;
  const basePath = parsed.pathname.replace(/\/+$/, '');
  const encodedKey = objectKey.split('/').map(encodeURIComponent).join('/');
  const canonicalUri = env.storageEndpoint
    ? `${basePath}/${encodeURIComponent(env.storageBucket)}/${encodedKey}`
    : `${basePath}/${encodedKey}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = env.storageRegion || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const queryParams = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${env.storageAccessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresInSeconds),
    'X-Amz-SignedHeaders': contentType ? 'content-type;host' : 'host'
  });

  // Sort query params lexicographically for SigV4 canonical query string
  const sortedEntries = Array.from(queryParams.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const canonicalQuery = sortedEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const canonicalHeaders = contentType
    ? `content-type:${contentType}\nhost:${host}\n`
    : `host:${host}\n`;
  const signedHeaders = contentType ? 'content-type;host' : 'host';

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD'
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmac(`AWS4${env.storageSecretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  return `${parsed.protocol}//${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
};

const requestPresignedUpload = async ({ mimeType, sizeBytes, fileHeaderBase64 }, actor) => {
  if (!actor || !actor.userCode) {
    throw new ApiError(401, 'Authentication is required to upload media');
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new ApiError(400, `Unsupported MIME type '${mimeType}'. Allowed: JPEG, PNG, WebP, MP4, WebM`);
  }
  const size = Number(sizeBytes);
  if (!Number.isFinite(size) || size <= 0 || size > env.storageMaxFileBytes) {
    throw new ApiError(400, `File size must be between 1 byte and ${env.storageMaxFileBytes} bytes`);
  }

  if (fileHeaderBase64) {
    const buf = Buffer.from(String(fileHeaderBase64), 'base64');
    if (!validateMagicBytes(buf, mimeType)) {
      throw new ApiError(400, 'File signature does not match declared MIME type');
    }
  }

  const objectKey = buildObjectKey(actor.userCode, mimeType);
  const uploadUrl = signS3Url({
    method: 'PUT',
    objectKey,
    expiresInSeconds: 300,
    contentType: mimeType
  });

  await MediaAsset.create({
    objectKey,
    ownerUserCode: actor.userCode,
    mimeType,
    sizeBytes: size,
    status: 'pending'
  });

  return {
    uploadUrl,
    objectKey,
    expiresInSeconds: 300,
    mediaPath: `/api/media/${encodeURIComponent(objectKey)}`
  };
};

const getAuthorizedDownloadUrl = async (objectKey, actor) => {
  if (!actor || !actor.userCode) {
    throw new ApiError(401, 'Authentication is required to access media');
  }

  const asset = await MediaAsset.findOne({ objectKey }).lean();
  if (!asset) {
    throw new ApiError(404, 'Media asset not found');
  }

  const privilegedRoles = new Set(['admin', 'authority', 'officer']);
  if (asset.ownerUserCode !== actor.userCode && !privilegedRoles.has(actor.role)) {
    throw new ApiError(403, 'You are not authorized to access this media asset');
  }

  const downloadUrl = signS3Url({
    method: 'GET',
    objectKey: asset.objectKey,
    expiresInSeconds: 300
  });

  return {
    objectKey: asset.objectKey,
    mimeType: asset.mimeType,
    downloadUrl,
    expiresInSeconds: 300
  };
};

module.exports = {
  ALLOWED_MIME_TYPES,
  validateMagicBytes,
  isS3Configured,
  buildObjectKey,
  requestPresignedUpload,
  getAuthorizedDownloadUrl
};

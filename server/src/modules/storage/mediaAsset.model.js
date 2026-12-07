const mongoose = require('mongoose');

const mediaAssetSchema = new mongoose.Schema(
  {
    objectKey: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    ownerUserCode: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    mimeType: {
      type: String,
      required: true,
      trim: true
    },
    sizeBytes: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: ['pending', 'attached'],
      default: 'pending'
    },
    reportId: {
      type: String,
      trim: true,
      default: null
    }
  },
  {
    timestamps: true
  }
);

const MediaAsset = mongoose.model('MediaAsset', mediaAssetSchema);

module.exports = MediaAsset;

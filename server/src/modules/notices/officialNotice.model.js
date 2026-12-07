/**
 * src/modules/notices/officialNotice.model.js
 *
 * Purpose:
 * Mongoose model for admin-published Official Notices (municipal maintenance,
 * service disruptions, regulations) displayed in the public Civic Activity Ticker
 * and Official Gazette page.
 */

const mongoose = require('mongoose');

const officialNoticeSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    },
    category: {
      type: String,
      trim: true,
      default: 'Citizen Services',
      maxlength: 80
    },
    sourceName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140
    },
    sourceUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    },
    targetWardUid: {
      type: String,
      trim: true,
      default: null
    },
    targetArea: {
      type: String,
      trim: true,
      default: null,
      maxlength: 140
    },
    publishedAt: {
      type: Date,
      default: Date.now
    },
    expiresAt: {
      type: Date,
      required: true
    },
    isActive: {
      type: Boolean,
      default: true
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    createdByName: {
      type: String,
      trim: true
    }
  },
  {
    timestamps: true
  }
);

officialNoticeSchema.index({ isActive: 1, expiresAt: 1, publishedAt: -1 });
officialNoticeSchema.index({ targetWardUid: 1, isActive: 1 });

officialNoticeSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id.toString();
    delete ret.__v;
    return ret;
  }
});

module.exports = mongoose.model('OfficialNotice', officialNoticeSchema);

/**
 * src/modules/departments/officerAssignment.model.js
 *
 * Purpose:
 * Tracks official assignments of GovernmentOfficers across Greater Bengaluru Authority (GBA),
 * the 5 City Corporations, and Zones. Department reference is strictly nullable and only linked
 * when explicitly supported by an official source (never inferred from designation alone).
 */

const mongoose = require('mongoose');

const officerAssignmentSchema = new mongoose.Schema(
  {
    assignmentKey: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    officerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GovernmentOfficer',
      required: true
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      default: null
    },
    administrativeLevel: {
      type: String,
      enum: ['GBA Head Office', 'City Corporation', 'Zone'],
      required: true
    },
    corporationAsPublished: {
      type: String,
      required: true,
      trim: true
    },
    zoneAsPublished: {
      type: String,
      required: true,
      trim: true
    },
    roleAsPublished: {
      type: String,
      required: true,
      trim: true
    },
    functionalResponsibility: {
      type: String,
      trim: true,
      default: ''
    },
    effectiveDate: {
      type: Date,
      default: null
    },
    source: {
      title: { type: String, required: true, trim: true },
      url: { type: String, required: true, trim: true },
      asOfDate: { type: String, required: true, trim: true },
      datasetFile: { type: String, required: true, trim: true },
      rowNumber: { type: Number, required: true }
    },
    verificationStatus: {
      type: String,
      required: true,
      trim: true,
      default: 'Source snapshot: 08 Dec 2025 — current appointment not reverified'
    },
    manuallyVerified: {
      type: Boolean,
      default: false
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

officerAssignmentSchema.index({ officerId: 1 });
officerAssignmentSchema.index({ corporationAsPublished: 1, zoneAsPublished: 1 });
officerAssignmentSchema.index({ administrativeLevel: 1 });
officerAssignmentSchema.index({ departmentId: 1 });

officerAssignmentSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

const OfficerAssignment = mongoose.model('OfficerAssignment', officerAssignmentSchema);

module.exports = OfficerAssignment;

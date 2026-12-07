/**
 * src/modules/departments/department.model.js
 * 
 * Purpose:
 * Mongoose schema and model definition for municipal departments responsible
 * for resolving citizen grievances (e.g. Roads, Solid Waste, Streetlights).
 */

const mongoose = require('mongoose');

const departmentSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Department name is required'],
      trim: true
    },
    code: {
      type: String,
      required: [true, 'Department code is required'],
      unique: true,
      trim: true,
      uppercase: true
    },
    description: {
      type: String,
      trim: true,
      default: ''
    },
    administrativeScope: {
      type: String,
      enum: ['GBA', 'City Corporation', 'CivicReflex Operational'],
      default: 'CivicReflex Operational'
    },
    corporationName: {
      type: String,
      trim: true,
      default: ''
    },
    parentAuthority: {
      type: String,
      trim: true,
      default: 'Greater Bengaluru Authority'
    },
    applicableZones: {
      type: [String],
      default: []
    },
    officialWebsite: {
      type: String,
      trim: true,
      default: ''
    },
    // Legacy/display fields preserved for backward compatibility; cleared for unverified demo records
    nodalOfficer: {
      type: String,
      trim: true,
      default: ''
    },
    nodalOfficerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GovernmentOfficer',
      default: null
    },
    officerCount: {
      type: Number,
      default: 0
    },
    budgetAllocated: {
      type: String,
      trim: true,
      default: ''
    },
    budgetAllocation: {
      amount: { type: String, trim: true, default: null },
      financialYear: { type: String, trim: true, default: null },
      category: { type: String, trim: true, default: null },
      sourceTitle: { type: String, trim: true, default: null },
      sourceUrl: { type: String, trim: true, default: null }
    },
    contactEmail: {
      type: String,
      trim: true,
      default: ''
    },
    departmentContact: {
      email: { type: String, trim: true, default: '' },
      phone: { type: String, trim: true, default: '' }
    },
    verificationStatus: {
      type: String,
      enum: ['verified', 'published_unreverified', 'awaiting_verification', 'demo_unverified'],
      default: 'awaiting_verification'
    },
    source: {
      title: { type: String, trim: true, default: '' },
      url: { type: String, trim: true, default: '' },
      asOfDate: { type: String, trim: true, default: '' }
    },
    lastVerifiedAt: {
      type: Date,
      default: null
    },
    isActive: {
      type: Boolean,
      default: true
    },
    deactivatedAt: {
      type: Date,
      default: null
    },
    deactivatedReason: {
      type: String,
      trim: true,
      default: ''
    },
    // Flag indicating seeded demo data
    isSeed: {
      type: Boolean,
      default: false
    }
  },
  {
    timestamps: true
  }
);

// Format JSON response: expose id and remove internal version __v
departmentSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

departmentSchema.set('toObject', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

const Department = mongoose.model('Department', departmentSchema);

module.exports = Department;


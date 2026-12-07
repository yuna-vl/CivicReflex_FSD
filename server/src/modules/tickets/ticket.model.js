/**
 * src/modules/tickets/ticket.model.js
 * 
 * Purpose:
 * Mongoose schema and model definition for official civic grievance tickets.
 * Tracks operational resolution progress, assigned authorities, field inspections,
 * and chronological milestones.
 */

const mongoose = require('mongoose');
const { REPORT_STATUSES, DEFAULT_STATUS } = require('../../constants/statuses');

// Sub-schema for assigned municipal authority details
const assignedAuthoritySchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    designation: { type: String, trim: true },
    department: { type: String, trim: true },
    contact: { type: String, trim: true }
  },
  { _id: false }
);

// Sub-schema for individual progression stages in the ticket timeline
const timelineStageSchema = new mongoose.Schema(
  {
    stage: {
      type: String,
      required: true,
      trim: true
    },
    title: {
      type: String,
      required: true,
      trim: true
    },
    description: {
      type: String,
      trim: true
    },
    date: {
      type: Date,
      default: null
    },
    completed: {
      type: Boolean,
      default: false
    },
    officer: {
      type: String,
      trim: true,
      default: null
    }
  },
  { _id: false }
);

// Sub-schema for field officer inspection workflow
const inspectionSchema = new mongoose.Schema(
  {
    startedAt: {
      type: Date,
      default: null
    },
    remarks: {
      type: String,
      trim: true,
      default: null
    },
    beforePhotoUrl: {
      type: String,
      trim: true,
      default: null
    },
    afterPhotoUrl: {
      type: String,
      trim: true,
      default: null
    },
    completionNote: {
      type: String,
      trim: true,
      default: null
    },
    completedAt: {
      type: Date,
      default: null
    }
  },
  { _id: false }
);

const ticketSchema = new mongoose.Schema(
  {
    // Unique human-readable ticket number (format: CR-<year>-<number>, starting at 9001)
    ticketNumber: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },

    // Citizen report IDs linked to this ticket (e.g. ["REP-2026-1001"])
    reportIds: {
      type: [String],
      default: []
    },

    // Source of ticket creation
    source: {
      type: String,
      enum: ['manual', 'auto-escalated'],
      default: 'manual'
    },

    // Current resolution status
    currentStatus: {
      type: String,
      enum: REPORT_STATUSES,
      default: DEFAULT_STATUS
    },

    // Grievance classification and location details
    urgencyLevel: {
      type: String,
      enum: ['Low', 'Medium', 'High', 'Critical'],
      default: 'Medium'
    },
    ward: {
      type: String,
      default: 'Unassigned',
      trim: true
    },
    wardUid: {
      type: String,
      trim: true,
      default: null
    },
    corporationId: {
      type: Number,
      default: null
    },
    corporationName: {
      type: String,
      trim: true,
      default: null
    },
    division: {
      type: String,
      trim: true,
      default: null
    },
    subdivision: {
      type: String,
      trim: true,
      default: null
    },
    wardAssignmentStatus: {
      type: String,
      enum: ['assigned', 'unassigned', 'ambiguous', 'legacy'],
      default: 'assigned'
    },
    legacyWard: {
      type: String,
      trim: true,
      default: null
    },
    migratedAt: {
      type: Date,
      default: null
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      trim: true
    },
    issueType: {
      type: String,
      trim: true
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true
    },
    address: {
      type: String,
      trim: true
    },

    // Deadlines and scheduling
    submissionDate: {
      type: Date,
      default: Date.now
    },
    expectedResolutionDate: {
      type: Date
    },
    slaWindowStartAt: {
      type: Date,
      default: null
    },
    slaDurationHours: {
      type: Number,
      default: null
    },
    slaPausedAt: {
      type: Date,
      default: null
    },
    slaTotalPausedMs: {
      type: Number,
      default: 0
    },
    slaWarnedAt: {
      type: Date,
      default: null
    },
    slaBreachedAt: {
      type: Date,
      default: null
    },
    slaMetAt: {
      type: Date,
      default: null
    },
    resolvedAt: {
      type: Date,
      default: null
    },
    escalationLevel: {
      type: Number,
      enum: [0, 1, 2],
      default: null
    },
    assignmentDeadlineAt: {
      type: Date,
      default: null
    },
    assignmentEscalatedAt: {
      type: Date,
      default: null
    },
    reopenCount: {
      type: Number,
      default: 0
    },
    preExistingOverdue: {
      type: Boolean,
      default: false
    },
    slaHistory: {
      type: [
        new mongoose.Schema(
          {
            cycle: { type: Number, required: true },
            urgencyLevel: { type: String },
            windowStartAt: { type: Date },
            deadlineAt: { type: Date },
            warnedAt: { type: Date, default: null },
            breachedAt: { type: Date, default: null },
            escalationLevel: { type: Number, default: null },
            resolvedAt: { type: Date, default: null },
            reopenedAt: { type: Date, default: null },
            reason: { type: String, trim: true }
          },
          { _id: false }
        )
      ],
      default: []
    },

    // Departmental assignment
    assignedOfficerId: {
      type: String,
      trim: true,
      default: null
    },
    assignedAuthority: {
      type: assignedAuthoritySchema,
      default: () => ({})
    },

    // Field officer inspection tracking
    inspection: {
      type: inspectionSchema,
      default: () => ({})
    },

    // Calculated priority score
    priorityScore: {
      type: Number,
      default: 0
    },

    // Citizen creator userCode
    createdBy: {
      type: String,
      trim: true
    },

    // Six-stage structured progression lifecycle
    timeline: {
      type: [timelineStageSchema],
      default: []
    },

    // Flag indicating seeded demo data
    isSeed: {
      type: Boolean,
      default: false
    },

    // Phase 3: Authority-controlled duplicate/merge metadata
    canonicalTicketNumber: {
      type: String,
      trim: true,
      default: null
    },
    mergedTicketNumbers: {
      type: [String],
      default: []
    },
    mergedAt: {
      type: Date,
      default: null
    },
    mergedBy: {
      type: String,
      trim: true,
      default: null
    }
  },
  {
    timestamps: true
  }
);

// Indexes
ticketSchema.index({ currentStatus: 1, ward: 1, submissionDate: -1, _id: -1 });
ticketSchema.index({ currentStatus: 1, updatedAt: -1 });
ticketSchema.index({ submissionDate: -1, _id: -1 });
ticketSchema.index({ currentStatus: 1, expectedResolutionDate: 1 });
ticketSchema.index({ escalationLevel: 1, slaBreachedAt: 1 });
ticketSchema.index({ assignedOfficerId: 1, assignmentDeadlineAt: 1 });
ticketSchema.index({ 'assignedAuthority.department': 1, currentStatus: 1, submissionDate: -1 });
ticketSchema.index({ canonicalTicketNumber: 1 });

// Clean JSON serialization
ticketSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

ticketSchema.set('toObject', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

const Ticket = mongoose.model('Ticket', ticketSchema);

module.exports = Ticket;

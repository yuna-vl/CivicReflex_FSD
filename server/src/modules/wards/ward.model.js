/**
 * src/modules/wards/ward.model.js
 *
 * Purpose:
 * Mongoose schema and model for Greater Bengaluru Authority (GBA) 369 administrative wards.
 * Uses stable compound identity (corporationId + wardNo -> wardUid), WGS84 GeoJSON boundaries
 * with 2dsphere index, 2011 Census demographics, division/subdivision hierarchy, and provenance.
 */

const mongoose = require('mongoose');

const isValidRing = (ring) => {
  if (!Array.isArray(ring) || ring.length < 4) return false;
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) return false;
    const [lng, lat] = pt;
    if (typeof lng !== 'number' || typeof lat !== 'number' || !Number.isFinite(lng) || !Number.isFinite(lat)) {
      return false;
    }
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return false;
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1];
};

const isValidGeoJsonGeometry = (geom) => {
  if (!geom || typeof geom !== 'object') return false;
  if (geom.type === 'Polygon') {
    return Array.isArray(geom.coordinates) && geom.coordinates.length > 0 && geom.coordinates.every(isValidRing);
  }
  if (geom.type === 'MultiPolygon') {
    return (
      Array.isArray(geom.coordinates) &&
      geom.coordinates.length > 0 &&
      geom.coordinates.every((poly) => Array.isArray(poly) && poly.length > 0 && poly.every(isValidRing))
    );
  }
  return false;
};

const wardSchema = new mongoose.Schema(
  {
    // Stable globally unique identifier: GBA-<corporationId>-<3-digit wardNo>
    wardUid: {
      type: String,
      required: true,
      trim: true
    },

    // Corporation metadata (1: Central, 2: North, 3: East, 4: South, 5: West)
    corporationId: {
      type: Number,
      required: true
    },
    corporationCode: {
      type: String,
      required: true,
      trim: true
    },
    corporationName: {
      type: String,
      required: true,
      trim: true
    },
    corporationNameKn: {
      type: String,
      trim: true
    },

    // Official ward numbering & names
    wardNo: {
      type: Number,
      required: true
    },
    wardNumber: {
      type: String,
      required: true,
      trim: true
    },
    wardName: {
      type: String,
      required: true,
      trim: true
    },
    wardNameKn: {
      type: String,
      trim: true
    },
    displayLabel: {
      type: String,
      trim: true
    },

    // GeoJSON Polygon / MultiPolygon in WGS84 [longitude, latitude]
    geometry: {
      type: {
        type: String,
        enum: ['Polygon', 'MultiPolygon'],
        required: true
      },
      coordinates: {
        type: mongoose.Schema.Types.Mixed,
        required: true
      }
    },
    bbox: {
      type: [Number],
      default: undefined
    },
    centroid: {
      type: {
        type: String,
        enum: ['Point']
      },
      coordinates: {
        type: [Number]
      }
    },

    // 2011 Census demographic attributes
    populationCensusYear: {
      type: Number,
      default: 2011
    },
    population: {
      total: { type: Number, default: null },
      male: { type: Number, default: null },
      female: { type: Number, default: null },
      scTotal: { type: Number, default: null },
      scMale: { type: Number, default: null },
      scFemale: { type: Number, default: null },
      stTotal: { type: Number, default: null },
      stMale: { type: Number, default: null },
      stFemale: { type: Number, default: null }
    },

    // Administrative hierarchy
    assemblyConstituency: {
      no: { type: Number, default: null },
      name: { type: String, trim: true },
      nameKn: { type: String, trim: true },
      label: { type: String, trim: true }
    },
    division: {
      code: { type: String, trim: true },
      name: { type: String, trim: true }
    },
    subdivision: {
      code: { type: String, trim: true },
      name: { type: String, trim: true }
    },

    // Official source provenance
    sourceDataset: {
      type: String,
      trim: true,
      default: 'GBA 369 Wards Final Delimitation'
    },
    sourceVersion: {
      type: String,
      trim: true,
      default: '2025-12-01'
    },
    effectiveDate: {
      type: Date,
      default: () => new Date('2025-12-01T00:00:00.000Z')
    },
    importedAt: {
      type: Date,
      default: Date.now
    },
    sourceFeatureId: {
      type: String,
      trim: true
    },
    geometryHash: {
      type: String,
      trim: true
    },

    // Operational fields (editable by admins; preserved across official imports)
    status: {
      type: String,
      enum: ['Active', 'Inactive'],
      default: 'Active'
    },
    assignedAuthority: {
      type: String,
      trim: true,
      default: ''
    },
    fieldOfficers: {
      type: [String],
      default: []
    },

    // Flag indicating seeded demo data
    isSeed: {
      type: Boolean,
      default: false
    },

    // Documented source discrepancy flag (preserves original KML values without altering wardUid/geometry)
    sourceDiscrepancy: {
      hasDiscrepancy: { type: Boolean, default: false },
      status: { type: String, enum: ['none', 'documented_exception'], default: 'none' },
      note: { type: String, trim: true },
      alternateName: { type: String, trim: true },
      referenceDocument: { type: String, trim: true }
    }
  },
  {
    timestamps: true
  }
);

wardSchema.pre('validate', function validateGeometry(next) {
  if (!isValidGeoJsonGeometry(this.geometry)) {
    this.invalidate('geometry', 'Invalid GeoJSON Polygon or MultiPolygon geometry');
  }
  next();
});

// Indexes
wardSchema.index(
  { wardUid: 1 },
  { unique: true, partialFilterExpression: { wardUid: { $type: 'string' } } }
);
wardSchema.index(
  { corporationId: 1, wardNo: 1 },
  {
    unique: true,
    partialFilterExpression: {
      corporationId: { $type: 'number' },
      wardNo: { $type: 'number' }
    }
  }
);
wardSchema.index({ wardNumber: 1 });
wardSchema.index({ geometry: '2dsphere' });
wardSchema.index({ corporationId: 1, 'division.code': 1, 'subdivision.code': 1 });
wardSchema.index({ corporationCode: 1, status: 1 });

wardSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret.wardUid;
    delete ret.__v;
    return ret;
  }
});

const Ward = mongoose.model('Ward', wardSchema);

module.exports = Ward;
module.exports.isValidGeoJsonGeometry = isValidGeoJsonGeometry;

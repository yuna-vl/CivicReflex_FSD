const NAME_TO_LEGACY_KEY = {
  'road & pothole issues': 'roads',
  'road damage / potholes': 'roads',
  'sanitation & waste management': 'sanitation',
  'sanitation & garbage': 'sanitation',
  'streetlight issues': 'lighting',
  'streetlights': 'lighting',
  'drainage & flooding': 'drainage',
  'drainage & waterlogging': 'drainage',
  'footpath and accessibility': 'accessibility',
  'footpath & accessibility': 'accessibility',
  'public safety': 'public_safety'
};

export const normalizeCategoryRecord = (cat) => {
  if (!cat || typeof cat !== 'object') return null;
  const name = String(cat.name || '').trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  const iconKey = cat.id && NAME_TO_LEGACY_KEY[lower] ? NAME_TO_LEGACY_KEY[lower] : (NAME_TO_LEGACY_KEY[lower] || name);
  return {
    id: String(cat.id || cat._id || name),
    key: NAME_TO_LEGACY_KEY[lower] || name,
    iconKey,
    name,
    department: cat.department || 'Municipal Services',
    defaultPriority: cat.defaultPriority || 'Medium',
    description: cat.description || `Report ${name} issues in your neighborhood.`
  };
};

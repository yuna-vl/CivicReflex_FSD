import { useCallback, useEffect, useState } from 'react';
import { apiRequest, IS_MOCK_MODE } from '../lib/api';
import { CIVIC_CATEGORIES } from '../data/mockReports';
import { normalizeCategoryRecord } from '../lib/categoriesApi';

export function useCategories() {
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadCategories = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (IS_MOCK_MODE) {
        setCategories(CIVIC_CATEGORIES.map((c) => ({ ...c, key: c.id, iconKey: c.id })));
      } else {
        const data = await apiRequest('/categories');
        const list = Array.isArray(data) ? data : [];
        setCategories(list.map(normalizeCategoryRecord).filter(Boolean));
      }
    } catch (err) {
      setCategories([]);
      setError(err?.message || 'Unable to load civic categories.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  return { categories, loading, error, reload: loadCategories };
}

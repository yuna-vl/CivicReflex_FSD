import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('Task 2 Frontend Live Analytics Integration Suite', () => {
  it('1. AuthorityDashboardPage removes hardcoded trendDays and uses live analytics API with loading/empty/error states', () => {
    const src = fs.readFileSync(
      path.join(clientRoot, 'src/pages/Authority/AuthorityDashboardPage.jsx'),
      'utf8'
    );
    assert.ok(!src.includes('26 Oct'), 'Hardcoded trendDays date 26 Oct must be removed');
    assert.ok(!src.includes('7-Day Inflow: 65 Complaints'), 'Hardcoded 65 Complaints must be removed');
    assert.ok(src.includes('fetchAuthorityTrendAnalytics'));
    assert.ok(src.includes('fetchAuthorityWardAnalytics'));
    assert.ok(src.includes('analyticsLoading'));
    assert.ok(src.includes('analyticsError'));
    assert.ok(src.includes('Retry'));
  });

  it('2. AuthorityAnalyticsPage removes hardcoded departmentSla and uses live backend aggregations', () => {
    const src = fs.readFileSync(
      path.join(clientRoot, 'src/pages/Authority/AuthorityAnalyticsPage.jsx'),
      'utf8'
    );
    assert.ok(!src.includes('1890'), 'Hardcoded departmentSla count 1890 must be removed');
    assert.ok(!src.includes('94.2'), 'Hardcoded departmentSla rate 94.2 must be removed');
    assert.ok(src.includes('fetchAuthorityOverviewAnalytics'));
    assert.ok(src.includes('fetchAuthorityWardAnalytics'));
    assert.ok(src.includes('fetchAuthorityDepartmentAnalytics'));
    assert.ok(src.includes('Retry'));
    assert.ok(src.includes('7 Days'));
    assert.ok(src.includes('30 Days'));
    assert.ok(src.includes('90 Days'));
  });
});

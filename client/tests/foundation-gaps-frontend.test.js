import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCategoryRecord } from '../src/lib/categoriesApi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('Remaining Foundation Gaps — Frontend Verification Suite', () => {
  it('Area 2: Dynamic categories normalization & removal of static CIVIC_CATEGORIES from public/citizen pages', () => {
    const customCat = normalizeCategoryRecord({
      id: 'cat-99',
      name: 'Urban Tree Falling',
      department: 'Forestry',
      description: 'Fallen branches and tree hazards'
    });
    assert.equal(customCat.name, 'Urban Tree Falling');
    assert.equal(customCat.key, 'Urban Tree Falling');

    for (const rel of [
      'src/pages/Home/HomePage.jsx',
      'src/pages/Citizen/CitizenServicesPage.jsx',
      'src/pages/Reports/ReportIssuePage.jsx'
    ]) {
      const src = fs.readFileSync(path.join(clientRoot, rel), 'utf8');
      assert.doesNotMatch(src, /CIVIC_CATEGORIES/, `${rel} must not use static CIVIC_CATEGORIES`);
      assert.match(src, /useCategories/, `${rel} must use live useCategories hook`);
    }
  });

  it('Area 3: TrackComplaintPage integrates citizen flagging with reason selection and duplicate-flag handling', () => {
    const src = fs.readFileSync(
      path.join(clientRoot, 'src/pages/Tracking/TrackComplaintPage.jsx'),
      'utf8'
    );
    assert.match(src, /flagReportConcern/);
    assert.match(src, /Flag \/ Report Concern/);
    assert.match(src, /flag-reason-select/);
    assert.match(src, /err\?\.status === 409/);
  });

  it('Area 4: AuthorityBlindSpotsPage connects to live /authority/analytics/blind-spots endpoint', () => {
    const src = fs.readFileSync(
      path.join(clientRoot, 'src/pages/Authority/AuthorityBlindSpotsPage.jsx'),
      'utf8'
    );
    assert.match(src, /fetchAuthorityBlindSpots/);
    assert.match(src, /loadLiveClusters/);
  });

  it('Area 5: HomePage and AboutPage consume /reports/public-stats and render honest Unavailable state', () => {
    const homeSrc = fs.readFileSync(path.join(clientRoot, 'src/pages/Home/HomePage.jsx'), 'utf8');
    assert.match(homeSrc, /\/reports\/public-stats/);
    assert.match(homeSrc, /Unavailable/);
    assert.doesNotMatch(homeSrc, /totalReportsCount > 0 \? 'Within SLA'/);

    const aboutSrc = fs.readFileSync(path.join(clientRoot, 'src/pages/About/AboutPage.jsx'), 'utf8');
    assert.match(aboutSrc, /\/reports\/public-stats/);
    assert.match(aboutSrc, /SLA Benchmarks Unavailable/);
  });

  it('Area 7: Misleading NIC Server Gateway and NIC-* identifiers removed while Footer disclaimer preserved', () => {
    for (const rel of [
      'src/components/layout/AdminLayout.jsx',
      'src/pages/Admin/AdminProfilePage.jsx',
      'src/pages/Officer/OfficerProfilePage.jsx',
      'src/pages/Authority/AuthorityProfilePage.jsx'
    ]) {
      const src = fs.readFileSync(path.join(clientRoot, rel), 'utf8');
      assert.doesNotMatch(src, /NIC Server Gateway|NIC Digital Security Badge|NIC-SYS-ADM|NIC-MC-/, `${rel} still has misleading NIC claim`);
    }

    const footerSrc = fs.readFileSync(path.join(clientRoot, 'src/components/layout/Footer.jsx'), 'utf8');
    assert.match(footerSrc, /does not claim affiliation with any actual government ministry/i);
  });
});

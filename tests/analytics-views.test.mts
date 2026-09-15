import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeCsv, buildAnalyticsCsv } from '../apps/server/src/modules/analytics-export.ts';

test('escapeCsv leaves ordinary values unchanged', () => {
  assert.equal(escapeCsv('计划A'), '计划A');
  assert.equal(escapeCsv(123), '123');
  assert.equal(escapeCsv('ROI 1.2'), 'ROI 1.2');
});

test('escapeCsv quotes commas, quotes, CR and LF', () => {
  assert.equal(escapeCsv('a,b'), '"a,b"');
  assert.equal(escapeCsv('a"b'), '"a""b"');
  assert.equal(escapeCsv('a\nb'), '"a\nb"');
  assert.equal(escapeCsv('a\rb'), '"a\rb"');
});

test('buildAnalyticsCsv emits a BOM, header, data rows and total row', () => {
  const csv = buildAnalyticsCsv(
    [
      { name: '计划A', status: 'active', budget: 1000, spend: 200, gmv: 300, roi: 1.5, createdAt: '2026-09-15' },
      { name: '逗号,计划', status: 'paused', budget: 500, spend: 50, gmv: 0, roi: 0, createdAt: '2026-09-14' },
    ],
    { budget: 1500, spend: 250, gmv: 300, roi: 1.2 },
  );

  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('计划名称,状态,预算(分),消耗(分),GMV(分),ROI,创建日期'));
  assert.ok(csv.includes('"逗号,计划",paused,500,50,0,0,2026-09-14'));
  assert.ok(csv.endsWith('合计,,1500,250,300,1.2,\n'));
});

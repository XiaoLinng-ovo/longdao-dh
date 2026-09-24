import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultSettings,
  normalizeSettingsSection,
} from '../apps/server/src/modules/settings/service.ts';
import { decryptSecret, encryptSecret, maskSecret } from '../apps/server/src/modules/settings/secrets.ts';

test('workspace settings reject unsupported sections', () => {
  assert.throws(() => normalizeSettingsSection('unknown', {}), /INVALID_SETTINGS_SECTION/);
});

test('general settings fall back when timezone is invalid', () => {
  const settings = normalizeSettingsSection('general', {
    platformName: '  测试平台  ',
    timezone: 'Mars/Olympus',
    currency: 'usd',
    refreshIntervalMinutes: 2,
  });
  assert.equal(settings.platformName, '测试平台');
  assert.equal(settings.timezone, defaultSettings.general.timezone);
  assert.equal(settings.currency, 'USD');
  assert.equal(settings.refreshIntervalMinutes, 5);
});

test('business rule settings clamp risky values', () => {
  const settings = normalizeSettingsSection('business-rules', {
    stopLossSpend: -1,
    stopLossRoi: 0.8,
    autoScaleMultiplier: 99,
    maxBudgetIncreasePercent: 999,
    maxFissionCount: 8,
    attributionClickWindowDays: 120,
    attributionViewWindowDays: -1,
  });
  assert.equal(settings.stopLossSpend, 0);
  assert.equal(settings.stopLossRoi, 0.8);
  assert.equal(settings.autoScaleMultiplier, 10);
  assert.equal(settings.maxBudgetIncreasePercent, 200);
  assert.equal(settings.maxFissionCount, 5);
  assert.equal(settings.attributionClickWindowDays, 90);
  assert.equal(settings.attributionViewWindowDays, 0);
});

test('workspace secrets round-trip through encryption and expose only a mask', () => {
  const encrypted = encryptSecret('test-token-12345678');
  assert.notEqual(encrypted.ciphertext, 'test-token-12345678');
  assert.equal(decryptSecret(encrypted), 'test-token-12345678');
  assert.equal(maskSecret('test-token-12345678'), 'test****5678');
});

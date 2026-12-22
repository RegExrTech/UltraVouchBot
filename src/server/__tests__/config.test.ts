import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  parseAppConfig,
  validateDelaySetting,
  validateUrlSetting,
} from '../core/config';
import {
  DEFAULT_GREEN_FLAIR_TEMPLATE_ID,
  DEFAULT_NEW_USER_FLAIR,
  DEFAULT_ORANGE_FLAIR_TEMPLATE_ID,
  DEFAULT_PROCESSING_DELAY_SECONDS,
  DEFAULT_RED_FLAIR_TEMPLATE_ID,
  DEFAULT_RULES_URL,
} from '../core/constants';
import {validateFlairTemplateSetting} from '../core/flair';
import {makeServices} from './fakes';

describe('config parsing and validation', () => {
  it('uses lol_boosting.py defaults when settings are unset', () => {
    const cfg = parseAppConfig({});
    assert.equal(cfg.newUserFlair, DEFAULT_NEW_USER_FLAIR);
    assert.equal(cfg.redFlairTemplateId, DEFAULT_RED_FLAIR_TEMPLATE_ID);
    assert.equal(cfg.orangeFlairTemplateId, DEFAULT_ORANGE_FLAIR_TEMPLATE_ID);
    assert.equal(cfg.greenFlairTemplateId, DEFAULT_GREEN_FLAIR_TEMPLATE_ID);
    assert.equal(cfg.rulesUrl, DEFAULT_RULES_URL);
    assert.equal(cfg.processingDelaySeconds, DEFAULT_PROCESSING_DELAY_SECONDS);
  });

  it('respects explicit blank template IDs and rulesUrl while defaulting blank newUserFlair', () => {
    const cfg = parseAppConfig({
      newUserFlair: '   ',
      redFlairTemplateId: '',
      rulesUrl: '',
      processingDelaySeconds: 0,
    });
    assert.equal(cfg.newUserFlair, DEFAULT_NEW_USER_FLAIR);
    assert.equal(cfg.redFlairTemplateId, '');
    assert.equal(cfg.rulesUrl, '');
    assert.equal(cfg.processingDelaySeconds, 0);
  });

  it('validates processingDelaySeconds', () => {
    assert.equal(validateDelaySetting(0), undefined);
    assert.equal(validateDelaySetting(10), undefined);
    assert.equal(validateDelaySetting(300), undefined);
    assert.ok(validateDelaySetting(-1));
    assert.ok(validateDelaySetting(1.5));
    assert.ok(validateDelaySetting(301));
    assert.ok(validateDelaySetting('abc'));
  });

  it('validates rulesUrl', () => {
    assert.equal(validateUrlSetting(''), undefined);
    assert.equal(
      validateUrlSetting(
        'https://www.reddit.com/r/Lolboosting/wiki/submissionrules',
      ),
      undefined,
    );
    assert.ok(validateUrlSetting('ftp://example.com'));
    assert.ok(validateUrlSetting('not a url'));
  });

  it('validates flair template IDs against subreddit templates', async () => {
    const {s} = makeServices();
    assert.equal(await validateFlairTemplateSetting(s, ''), undefined);
    assert.equal(
      await validateFlairTemplateSetting(s, DEFAULT_RED_FLAIR_TEMPLATE_ID),
      undefined,
    );
    const err = await validateFlairTemplateSetting(s, 'nonexistent-template');
    assert.ok(err && err.includes('nonexistent-template'));
  });
});

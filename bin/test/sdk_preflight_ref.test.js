/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC - https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md.
 *
 *********************************************************************/

'use strict';

const assert = require('node:assert');
const { resolveSdkRef } = require('../lib/sdk_preflight_ref.js');

const PINNED_REF = '1803cee51e6efdd03f65d4b4988d0da439074df9';

describe('SDK pre-flight drift ref', function () {
  it('uses the sibling checkout for a release branch', function () {
    assert.strictEqual(resolveSdkRef({
      currentBranch: 'release/v1.0.0',
      pinnedRef: PINNED_REF
    }), 'HEAD');
  });

  it('uses the sibling checkout for a hotfix branch', function () {
    assert.strictEqual(resolveSdkRef({
      currentBranch: 'hotfix/urgent',
      pinnedRef: PINNED_REF
    }), 'HEAD');
  });

  it('uses master on the master branch', function () {
    assert.strictEqual(resolveSdkRef({
      currentBranch: 'master',
      pinnedRef: PINNED_REF
    }), 'master');
  });

  it('keeps the workflow pin for an ordinary feature branch', function () {
    assert.strictEqual(resolveSdkRef({
      currentBranch: 'feature/preflight-copy',
      pinnedRef: PINNED_REF
    }), PINNED_REF);
  });
});

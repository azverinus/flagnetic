# Changelog

## [0.2.2](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.2.1...sdks/js/v0.2.2) (2026-12-09)


### Bug Fixes

* **sdk-js:** send a closing page's events once in Firefox ([#504](https://github.com/azverinus/flagnetic/issues/504)) ([f5c30ef](https://github.com/azverinus/flagnetic/commit/f5c30efeba1c0aef137f9a25d0816e7e1f97bbc4))


### Dependencies

* **console:** require a minimatch whose matcher cache cannot be poisoned ([#498](https://github.com/azverinus/flagnetic/issues/498)) ([f431c06](https://github.com/azverinus/flagnetic/commit/f431c06ce6e4b38614f4b4984539e3dbda1b7bb2))
* **sdk-js:** Bump the sdk-js group in /sdks/js with 2 updates ([#524](https://github.com/azverinus/flagnetic/issues/524)) ([42ec5e8](https://github.com/azverinus/flagnetic/commit/42ec5e8160b15ca6bd6f5bbc60bd7c99cf230b88))

## [0.2.1](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.2.0...sdks/js/v0.2.1) (2026-12-03)


### Dependencies

* **sdk-js:** Bump the sdk-js group in /sdks/js with 2 updates ([#436](https://github.com/azverinus/flagnetic/issues/436)) ([80f32ca](https://github.com/azverinus/flagnetic/commit/80f32ca3a0821df9af6455f2a81bf899988d42fa))
* **sdk-js:** Bump the sdk-js group in /sdks/js with 7 updates ([#448](https://github.com/azverinus/flagnetic/issues/448)) ([4fe7376](https://github.com/azverinus/flagnetic/commit/4fe73761658ef97667e2ec879e6e4eaaef178b64))

## [0.2.0](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.5...sdks/js/v0.2.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **sdk-js:** freeze the 1.0 API, log deprecations, add quickstart ([#424](https://github.com/azverinus/flagnetic/issues/424))
* **sdks:** pin delivery in conformance, one set of log names ([#423](https://github.com/azverinus/flagnetic/issues/423))

### Features

* **sdk-js:** freeze the 1.0 API, log deprecations, add quickstart ([#424](https://github.com/azverinus/flagnetic/issues/424)) ([5c52394](https://github.com/azverinus/flagnetic/commit/5c5239489630c360a635ea9572cfca38c547dcf7))
* **sdks:** pin delivery in conformance, one set of log names ([#423](https://github.com/azverinus/flagnetic/issues/423)) ([8eb53b9](https://github.com/azverinus/flagnetic/commit/8eb53b97e031010059fe586ebc3ec5cf9cc246de))


### Bug Fixes

* **eval:** close the evaluator and conformance findings ([#393](https://github.com/azverinus/flagnetic/issues/393)) ([7005803](https://github.com/azverinus/flagnetic/commit/70058031748337765046b86c8af7ab7e149258e8))
* **sdks:** close the JavaScript review findings, add summaryInterval ([#413](https://github.com/azverinus/flagnetic/issues/413)) ([f018603](https://github.com/azverinus/flagnetic/commit/f018603be9a9876438b2490c7bc4efefd23fbe71))
* **sdks:** report hook-enriched exposures, refuse bad JS keys ([#422](https://github.com/azverinus/flagnetic/issues/422)) ([3c891f6](https://github.com/azverinus/flagnetic/commit/3c891f688cf37bb3bfc68490a8c1e27a81527002))


### Dependencies

* **sdk-js:** Bump typescript-eslint from 8.72.2 to 8.73.0 ([#410](https://github.com/azverinus/flagnetic/issues/410)) ([c6863a6](https://github.com/azverinus/flagnetic/commit/c6863a6dddcfef069ebfa853f418bb5db2619c6f))

## [0.1.5](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.4...sdks/js/v0.1.5) (2026-11-17)


### Bug Fixes

* **sdks:** bound stream lines, events, response bodies and the matched input ([#337](https://github.com/azverinus/flagnetic/issues/337)) ([695477d](https://github.com/azverinus/flagnetic/commit/695477d7d31700fe25b1458eefd315e733355b2a))
* **sdks:** harden the smaller SDK findings ([#353](https://github.com/azverinus/flagnetic/issues/353)) ([dfa56a4](https://github.com/azverinus/flagnetic/commit/dfa56a4bbbebb92c97d1f63810130c0ec2c45b0b))
* **sdks:** record no exposure for the previous context's values ([#345](https://github.com/azverinus/flagnetic/issues/345)) ([b2a0899](https://github.com/azverinus/flagnetic/commit/b2a089971ebeaac8429b8b603dd519787fa62825))


### Dependencies

* **sdk-js:** Bump the sdk-js group in /sdks/js with 4 updates ([#354](https://github.com/azverinus/flagnetic/issues/354)) ([ada171a](https://github.com/azverinus/flagnetic/commit/ada171aa629ce4a389aaa53626f380073beb1569))

## [0.1.4](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.3...sdks/js/v0.1.4) (2026-11-16)


### Bug Fixes

* **sdk-js:** back off from a stream closed before its first heartbeat ([#317](https://github.com/azverinus/flagnetic/issues/317)) ([375f049](https://github.com/azverinus/flagnetic/commit/375f049e781202030336512bf5dcf05ff8d99520))
* **sdk-js:** bind the store file to the key it was received under ([#309](https://github.com/azverinus/flagnetic/issues/309)) ([78d53bd](https://github.com/azverinus/flagnetic/commit/78d53bd42dacc86f2876423689d0cc04e539c35b))
* **sdk-js:** cap Retry-After on a ruleset fetch at the retry backoff cap ([#278](https://github.com/azverinus/flagnetic/issues/278)) ([e41a18a](https://github.com/azverinus/flagnetic/commit/e41a18a14645822803b1410c877a6bb95c6f3e71))

## [0.1.3](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.2...sdks/js/v0.1.3) (2026-11-11)


### Bug Fixes

* **sdk-js:** no internal promise rejects on a malformed events answer ([#241](https://github.com/azverinus/flagnetic/issues/241)) ([98b6309](https://github.com/azverinus/flagnetic/commit/98b6309d967b2b726834a9d12cec84b966e8e82e))


### Dependencies

* **sdk-js:** Bump the sdk-js group in /sdks/js with 4 updates ([#235](https://github.com/azverinus/flagnetic/issues/235)) ([edd7b63](https://github.com/azverinus/flagnetic/commit/edd7b6311c900c6d1460dcb553c0d787f6f8077f))

## [0.1.2](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.1...sdks/js/v0.1.2) (2026-11-03)


### Dependencies

* resolve minimatch 11.0.1 in the console and the JavaScript SDK ([#202](https://github.com/azverinus/flagnetic/issues/202)) ([169cbb0](https://github.com/azverinus/flagnetic/commit/169cbb04c916c60c1b187ff3a3c311377dcae0f1))
* **sdk-js:** Bump the sdk-js group in /sdks/js with 2 updates ([#197](https://github.com/azverinus/flagnetic/issues/197)) ([b4ea002](https://github.com/azverinus/flagnetic/commit/b4ea00207e2e18ce52729430ad0fcf54fd030b23))

## [0.1.1](https://github.com/azverinus/flagnetic/compare/sdks/js/v0.1.0...sdks/js/v0.1.1) (2026-10-29)


### Bug Fixes

* **sdk-js:** fire the change listeners when a flag's detail changes ([#177](https://github.com/azverinus/flagnetic/issues/177)) ([565902a](https://github.com/azverinus/flagnetic/commit/565902ae11bd21cc8da380b62562a815f5772038))
* **sdk-js:** serve a local JSON override as a copy the caller may mutate ([#178](https://github.com/azverinus/flagnetic/issues/178)) ([4f3596f](https://github.com/azverinus/flagnetic/commit/4f3596ffaa2da05180d4bf7db5146900710ce6b9))

## 0.1.0 (2026-10-27)


### Features

* **sdk-js:** add OpenFeature providers for Node and the web ([#124](https://github.com/azverinus/flagnetic/issues/124)) ([3279436](https://github.com/azverinus/flagnetic/commit/32794368b7d00c3652a27549452d9455dca013be))
* **sdk-js:** add React provider and hooks with server rendering ([#107](https://github.com/azverinus/flagnetic/issues/107)) ([1dc1fe1](https://github.com/azverinus/flagnetic/commit/1dc1fe1506c38d94c12130f70eed1bc112584fc3))
* **sdk-js:** add the browser client ([#95](https://github.com/azverinus/flagnetic/issues/95)) ([247fa98](https://github.com/azverinus/flagnetic/commit/247fa98b8fef26506d451dffcf0b4cd2f16aec9a))
* **sdk-js:** add the flagnetic package with a conformance-tested evaluator ([#69](https://github.com/azverinus/flagnetic/issues/69)) ([49b5ff9](https://github.com/azverinus/flagnetic/commit/49b5ff9b602bb22f1a73707bd1782d3382f509fa))
* **sdk-js:** add the server mode client ([#85](https://github.com/azverinus/flagnetic/issues/85)) ([5eee0fe](https://github.com/azverinus/flagnetic/commit/5eee0fe5b8174018dcb12aa563501418a5f10093))
* **sdk-js:** release the npm package and prove it against two replicas ([#134](https://github.com/azverinus/flagnetic/issues/134)) ([004bfa1](https://github.com/azverinus/flagnetic/commit/004bfa118763baea6d8758db0de909990aafe6ed))
* **sdk-js:** send a closing tab's events by beacon and keep one anonymous ID ([#123](https://github.com/azverinus/flagnetic/issues/123)) ([b9d8554](https://github.com/azverinus/flagnetic/commit/b9d8554d62d20e5260c181427b10dc2562ad8c37))


### Bug Fixes

* **sdk-js:** send ERROR or STALE once when the client reports before the announcement ([#127](https://github.com/azverinus/flagnetic/issues/127)) ([63c6934](https://github.com/azverinus/flagnetic/commit/63c6934224208da2ee3d8e3dab265a343e55c1f7))


### Dependencies

* clear the open security advisories and audit the npm lockfiles ([#80](https://github.com/azverinus/flagnetic/issues/80)) ([ba480a5](https://github.com/azverinus/flagnetic/commit/ba480a5e696c7f2283b5a4d7e1b41b327e0da4bb))
* **sdk-js:** bump eslint to 10 and vitest to 5 ([#86](https://github.com/azverinus/flagnetic/issues/86)) ([c096cc3](https://github.com/azverinus/flagnetic/commit/c096cc31329e42d25e30ddb2f1378fb2887356e5))

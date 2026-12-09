# Changelog

## [0.3.2](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.3.1...sdks/python/v0.3.2) (2026-12-09)


### Dependencies

* **sdk-python:** bump openfeature-sdk to 0.11.0 ([#523](https://github.com/azverinus/flagnetic/issues/523)) ([1d23895](https://github.com/azverinus/flagnetic/commit/1d2389515434298abeabc00f72951d27baa47908))

## [0.3.1](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.3.0...sdks/python/v0.3.1) (2026-12-03)


### Dependencies

* **sdk-python:** Bump ruff from 0.17.5 to 0.17.6 in /sdks/python in the sdk-python group ([#437](https://github.com/azverinus/flagnetic/issues/437)) ([852a459](https://github.com/azverinus/flagnetic/commit/852a459ed5a661adaf4754ebc18aee9c683901ff))

## [0.3.0](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.2.0...sdks/python/v0.3.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **sdks:** one operation_deprecated log name in every SDK ([#430](https://github.com/azverinus/flagnetic/issues/430))

### Features

* **sdks:** one operation_deprecated log name in every SDK ([#430](https://github.com/azverinus/flagnetic/issues/430)) ([f8a28d9](https://github.com/azverinus/flagnetic/commit/f8a28d9640a2edafc0bc4e45409eda22168023a8))

## [0.2.0](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.5...sdks/python/v0.2.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **sdk-python:** log deprecated operations, freeze the public API ([#425](https://github.com/azverinus/flagnetic/issues/425))
* **sdks:** pin delivery in conformance, one set of log names ([#423](https://github.com/azverinus/flagnetic/issues/423))

### Features

* **sdk-python:** log deprecated operations, freeze the public API ([#425](https://github.com/azverinus/flagnetic/issues/425)) ([a48c4d7](https://github.com/azverinus/flagnetic/commit/a48c4d74e0718c5d03bcdb53412c116fe10b5a03))
* **sdks:** pin delivery in conformance, one set of log names ([#423](https://github.com/azverinus/flagnetic/issues/423)) ([8eb53b9](https://github.com/azverinus/flagnetic/commit/8eb53b97e031010059fe586ebc3ec5cf9cc246de))


### Bug Fixes

* **eval:** close the evaluator and conformance findings ([#393](https://github.com/azverinus/flagnetic/issues/393)) ([7005803](https://github.com/azverinus/flagnetic/commit/70058031748337765046b86c8af7ab7e149258e8))
* **sdks:** close the Python and Ruby SDK review findings ([#414](https://github.com/azverinus/flagnetic/issues/414)) ([d02c998](https://github.com/azverinus/flagnetic/commit/d02c998264c98f3a0904f0187d779be749270237))
* **sdks:** report hook-enriched exposures, refuse bad JS keys ([#422](https://github.com/azverinus/flagnetic/issues/422)) ([3c891f6](https://github.com/azverinus/flagnetic/commit/3c891f688cf37bb3bfc68490a8c1e27a81527002))


### Dependencies

* **sdk-python:** Bump the sdk-python group in /sdks/python with 3 updates ([#411](https://github.com/azverinus/flagnetic/issues/411)) ([c7e2ae2](https://github.com/azverinus/flagnetic/commit/c7e2ae20cae912b122c9555de2f2bd00c5f77a40))

## [0.1.5](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.4...sdks/python/v0.1.5) (2026-11-17)


### Bug Fixes

* **sdks:** bound stream lines, events, response bodies and the matched input ([#337](https://github.com/azverinus/flagnetic/issues/337)) ([695477d](https://github.com/azverinus/flagnetic/commit/695477d7d31700fe25b1458eefd315e733355b2a))
* **sdks:** harden the smaller SDK findings ([#353](https://github.com/azverinus/flagnetic/issues/353)) ([dfa56a4](https://github.com/azverinus/flagnetic/commit/dfa56a4bbbebb92c97d1f63810130c0ec2c45b0b))

## [0.1.4](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.3...sdks/python/v0.1.4) (2026-11-17)


### Bug Fixes

* **sdk-python:** back off from a stream closed before its first heartbeat ([#318](https://github.com/azverinus/flagnetic/issues/318)) ([fa832cf](https://github.com/azverinus/flagnetic/commit/fa832cfa0dd8f8912a23a89d5f69f42c5d8ced3b))
* **sdk-python:** bind the store file to the key it was received under ([#314](https://github.com/azverinus/flagnetic/issues/314)) ([625c710](https://github.com/azverinus/flagnetic/commit/625c7100f1edb9f37fbf7b1effa97b550f63c2cc))
* **sdk-python:** drop an event that does not serialise alone ([#279](https://github.com/azverinus/flagnetic/issues/279)) ([5197ea9](https://github.com/azverinus/flagnetic/commit/5197ea9c9d775a224e45c3aafdbfc443aaf1e1f6))
* **sdk-ruby:** read Unicode class names as the server does ([#310](https://github.com/azverinus/flagnetic/issues/310)) ([b1e3fa5](https://github.com/azverinus/flagnetic/commit/b1e3fa5781ff497d8cefced0b98f468aedcada83))

## [0.1.3](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.2...sdks/python/v0.1.3) (2026-11-12)


### Bug Fixes

* **sdk-python:** refuse an SDK key that is no header token and never log it ([#258](https://github.com/azverinus/flagnetic/issues/258)) ([e839cfe](https://github.com/azverinus/flagnetic/commit/e839cfe33b276462099d6fe39f1296cc66d809ef))

## [0.1.2](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.1...sdks/python/v0.1.2) (2026-11-11)


### Bug Fixes

* **sdk-python:** keep the delivery thread alive through unexpected errors ([#243](https://github.com/azverinus/flagnetic/issues/243)) ([af6c79f](https://github.com/azverinus/flagnetic/commit/af6c79fbcf86c6ae4c91076c1c1caf374d60d706))

## [0.1.1](https://github.com/azverinus/flagnetic/compare/sdks/python/v0.1.0...sdks/python/v0.1.1) (2026-10-28)


### Bug Fixes

* **sdk-python:** keep comparing pre-release identifiers equal in value ([#176](https://github.com/azverinus/flagnetic/issues/176)) ([a3ed282](https://github.com/azverinus/flagnetic/commit/a3ed2828db1e780c3e8200d44883524198134223))

## 0.1.0 (2026-10-28)


### Features

* **sdk-python:** add the flagnetic package with a local evaluator ([#71](https://github.com/azverinus/flagnetic/issues/71)) ([e5c6593](https://github.com/azverinus/flagnetic/commit/e5c65932696d1867b586718b763466686784eabc))
* **sdk-python:** add the OpenFeature provider behind the openfeature extra ([#110](https://github.com/azverinus/flagnetic/issues/110)) ([ba936b2](https://github.com/azverinus/flagnetic/commit/ba936b251ef249334228da16683c622479707756))
* **sdk-python:** keep the ruleset fresh from the server ([#83](https://github.com/azverinus/flagnetic/issues/83)) ([de2e35b](https://github.com/azverinus/flagnetic/commit/de2e35bf2fb08ba8f94757888fda7d51b33db842))
* **sdk-python:** release the PyPI package and prove it against two replicas ([#141](https://github.com/azverinus/flagnetic/issues/141)) ([e227c58](https://github.com/azverinus/flagnetic/commit/e227c58aef89c2c12b3f9a0ac41b202fec686a9d))
* **sdk-python:** report events, survive forks and serve asyncio ([#96](https://github.com/azverinus/flagnetic/issues/96)) ([2cad510](https://github.com/azverinus/flagnetic/commit/2cad510e0d9c7e67b7dcb3740f0c89ea6a3f391f))

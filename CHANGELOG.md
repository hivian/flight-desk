# Changelog

## [0.3.0](https://github.com/hivian/flight-desk/compare/v0.2.0...v0.3.0) (2026-12-20)


### Features

* **alerts:** alerts on a bar's close, not only on a touch ([#59](https://github.com/hivian/flight-desk/issues/59)) ([b52d195](https://github.com/hivian/flight-desk/commit/b52d195afd63de87162a2f4d65db5403774ba1fe))
* **alerts:** every alert on screen with a sound, Discord and mail on top ([#41](https://github.com/hivian/flight-desk/issues/41)) ([7ccb83e](https://github.com/hivian/flight-desk/commit/7ccb83e83516ae5cec93a5c3b3d827266d9f8ca7))
* **broker:** accounts and stocks in pounds, francs and the other major currencies ([#63](https://github.com/hivian/flight-desk/issues/63)) ([ca4140a](https://github.com/hivian/flight-desk/commit/ca4140aa25a8c4677968976ab9ed4b3343a500d1))
* **chart:** six-month and one-year bars ([#46](https://github.com/hivian/flight-desk/issues/46)) ([33449d2](https://github.com/hivian/flight-desk/commit/33449d2d7c83759742438d851182f91c1267c243))
* **docker:** run the whole desk with one compose file, credentials from the page ([#40](https://github.com/hivian/flight-desk/issues/40)) ([d311633](https://github.com/hivian/flight-desk/commit/d311633c7a201e4952dffa0b8997a5c5bfc2f0f6))
* **engine:** the desk's day and hours in its own time zone, from TZ ([#58](https://github.com/hivian/flight-desk/issues/58)) ([eb659ec](https://github.com/hivian/flight-desk/commit/eb659ec89beb5209789e2b95725df7e14d7fce1e))
* **hermes:** prompts in English, Hermes in the desk's language, your own profile apart ([#51](https://github.com/hivian/flight-desk/issues/51)) ([b26d2b1](https://github.com/hivian/flight-desk/commit/b26d2b1e5b9f398c3c6544fb22343733a4aace02))
* **hermes:** score his calls against the market and his own plan ([#56](https://github.com/hivian/flight-desk/issues/56)) ([b6917c0](https://github.com/hivian/flight-desk/commit/b6917c0d83fc9362ce13165231c91f8297b44160))
* **journal:** one page for Hermes' notes, each note with its stock ([#44](https://github.com/hivian/flight-desk/issues/44)) ([8543610](https://github.com/hivian/flight-desk/commit/8543610e42a82e2587bdbac28d173b4bbb6e1ee2))
* **journal:** sections that say what they hold, each with its colour ([#69](https://github.com/hivian/flight-desk/issues/69)) ([e27823a](https://github.com/hivian/flight-desk/commit/e27823a261d7695b056cf2f08c52b450bdb69cf2))
* **journal:** setups and mistakes on each trade, and the performance by setup ([#62](https://github.com/hivian/flight-desk/issues/62)) ([c76eba5](https://github.com/hivian/flight-desk/commit/c76eba5fc30343037a8d4460aa3f927c0c6a46ad))
* **orders:** trailing stops and a choice of day or good-till-cancelled ([#60](https://github.com/hivian/flight-desk/issues/60)) ([1bb3e5a](https://github.com/hivian/flight-desk/commit/1bb3e5a237edfc5862ac22abfacdc539cd00144a))
* **rules:** an optional lock that stops new orders once the day is lost ([#57](https://github.com/hivian/flight-desk/issues/57)) ([61b7924](https://github.com/hivian/flight-desk/commit/61b79243b8c635ce2d63475826bcd946e9815d6a))
* **settings:** settings grouped by use, data keys held by the page ([#42](https://github.com/hivian/flight-desk/issues/42)) ([34b2049](https://github.com/hivian/flight-desk/commit/34b2049cc1f76cd48769d7304904fe0db6a7b74b))
* **setup:** the voice at the desk set up by setup.sh, Discord optional ([#39](https://github.com/hivian/flight-desk/issues/39)) ([8a69665](https://github.com/hivian/flight-desk/commit/8a69665b211cc6c8e33372a36a59a61aa47034de))
* **shell:** reconnect the account from the IBKR disconnected caution ([#43](https://github.com/hivian/flight-desk/issues/43)) ([b0dc2fc](https://github.com/hivian/flight-desk/commit/b0dc2fc3c0a162569c585a7eeb3369b91aec7789))
* **ui:** the account leads the top bar, the trades read in full, imported statements apart ([#53](https://github.com/hivian/flight-desk/issues/53)) ([78cd15a](https://github.com/hivian/flight-desk/commit/78cd15a7e5677f0ce757a96869a480c63c618c48))
* **ui:** the site's colours and type on the desk ([#54](https://github.com/hivian/flight-desk/issues/54)) ([10b6401](https://github.com/hivian/flight-desk/commit/10b6401a795371ff3574c62cfbeae5387228b255))
* **watchlists:** candidates from IBKR's scanner, for you and for Hermes ([#61](https://github.com/hivian/flight-desk/issues/61)) ([15a39c5](https://github.com/hivian/flight-desk/commit/15a39c5314596c3a30bb557c65ef9c96efef265d))


### Bug fixes

* **analyses:** an analysis asked by voice shows in Hermes' window ([#36](https://github.com/hivian/flight-desk/issues/36)) ([439a88f](https://github.com/hivian/flight-desk/commit/439a88f359f33361ad484d010f404de34fd06a9c))
* **broker:** drop the prices IBKR's crypto bars carry without a trade ([#47](https://github.com/hivian/flight-desk/issues/47)) ([c800998](https://github.com/hivian/flight-desk/commit/c80099886885c4d29c52ace2c66d0d6cea5172f2))
* corrections from the checkup ([#50](https://github.com/hivian/flight-desk/issues/50)) ([7313630](https://github.com/hivian/flight-desk/commit/731363060f08a4a38d2dc011cda7ef1dec679bcc))
* **hermes:** turn jobs off by their file's name ([#65](https://github.com/hivian/flight-desk/issues/65)) ([d68f8fb](https://github.com/hivian/flight-desk/commit/d68f8fbb29c1f353256183bb0722be17321aecdb))
* **i18n:** translate the price alert dialog and the buttons left in French ([#31](https://github.com/hivian/flight-desk/issues/31)) ([3e799a7](https://github.com/hivian/flight-desk/commit/3e799a7fad87a946cfb4c6cf6343adc1976beb55))
* **risk:** count the day's P&L from the desk's midnight, not on IBKR's clock ([#68](https://github.com/hivian/flight-desk/issues/68)) ([6d0817d](https://github.com/hivian/flight-desk/commit/6d0817d7aab992ff1b56840f8d0c36496a88640d))
* **setup:** ship the root .env.template that setup.sh copies ([#38](https://github.com/hivian/flight-desk/issues/38)) ([cd33191](https://github.com/hivian/flight-desk/commit/cd33191ea92517ca4d54f1cee8419fd212d7ca73))
* **ui:** readable sizes, visible controls, Hermes' empty window and the lab's delete apart ([#52](https://github.com/hivian/flight-desk/issues/52)) ([3414d4d](https://github.com/hivian/flight-desk/commit/3414d4d710915fb439d83a81e7079ce77f31e1fe))
* **voice:** quote the words heard the English way in English ([#34](https://github.com/hivian/flight-desk/issues/34)) ([380768c](https://github.com/hivian/flight-desk/commit/380768c8a6290c3189df64da4084df0839138ce2))
* **voice:** the voice named in VOICE_NAME is the one Hermes speaks with ([#48](https://github.com/hivian/flight-desk/issues/48)) ([286308e](https://github.com/hivian/flight-desk/commit/286308e53c4546ea08cff4c9e920c220b79393ae))


### Documentation

* shorter readme, the rest moved to the site and docs ([#70](https://github.com/hivian/flight-desk/issues/70)) ([27cd380](https://github.com/hivian/flight-desk/commit/27cd380d8e0c810346e11a00989458304cdb953f))

## [0.2.0](https://github.com/hivian/flight-desk/compare/v0.1.0...v0.2.0) (2026-12-19)


### Features

* onboarding with the desk's account, broker, limits and data keys ([#25](https://github.com/hivian/flight-desk/issues/25)) ([24efeb6](https://github.com/hivian/flight-desk/commit/24efeb6f1bc4f34e2b6cc1fa5fe12307dfad803e))
* **voice:** drive the desk by voice with Hermes ([#23](https://github.com/hivian/flight-desk/issues/23)) ([de9741f](https://github.com/hivian/flight-desk/commit/de9741fc94edb92d776d6e870c6d87b4a21767a5))
* **voice:** talk over Hermes to cut him off ([#28](https://github.com/hivian/flight-desk/issues/28)) ([152b0c2](https://github.com/hivian/flight-desk/commit/152b0c20cfe5087d4eccecde5fe4789e3362b43d))


### Bug fixes

* **hermes:** a short placeholder in Hermes' box ([#20](https://github.com/hivian/flight-desk/issues/20)) ([27ff65f](https://github.com/hivian/flight-desk/commit/27ff65f37577389691407f2cc558f40f5ddcdb08))
* **hermes:** the bubble leads to an answer come in on another stock ([#30](https://github.com/hivian/flight-desk/issues/30)) ([3e31482](https://github.com/hivian/flight-desk/commit/3e31482d8bc4268d3c096581bfda03e058f854e2))
* **voice:** name the voice shortcut as the system does ([#24](https://github.com/hivian/flight-desk/issues/24)) ([71f6edf](https://github.com/hivian/flight-desk/commit/71f6edf802efcf20608ef5bcb87e8c8cc659961c))


### Chores

* release 0.2.0 ([#27](https://github.com/hivian/flight-desk/issues/27)) ([b068dc1](https://github.com/hivian/flight-desk/commit/b068dc116e8f0ed2f9170051f2154dcb51da64f6))

## [0.1.0](https://github.com/hivian/flight-desk/compare/v0.1.0...v0.1.0) (2026-12-18)


### Features

* initial public release ([c7c5302](https://github.com/hivian/flight-desk/commit/c7c5302171f495305eee935a739a86532e47142a))
* **voice:** talk with Hermes in English too ([#13](https://github.com/hivian/flight-desk/issues/13)) ([6510d8a](https://github.com/hivian/flight-desk/commit/6510d8ad694fe5b02ec91005155c05ddaecefb79))


### Bug fixes

* **i18n:** open a new desk in the browser's language ([#11](https://github.com/hivian/flight-desk/issues/11)) ([4728dac](https://github.com/hivian/flight-desk/commit/4728dac4aa62859952e3c316bfc283de294a96e7))
* **i18n:** translate the observation's durations ([#12](https://github.com/hivian/flight-desk/issues/12)) ([b8952fe](https://github.com/hivian/flight-desk/commit/b8952fe35fe940d277054bb3e14f67c7e2dc636b))


### CI

* steady test run and first release as v0.1.0 ([#10](https://github.com/hivian/flight-desk/issues/10)) ([4e7c650](https://github.com/hivian/flight-desk/commit/4e7c65032e950b554a2024f79d6cf66ae1f2d948))

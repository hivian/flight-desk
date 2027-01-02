# Changelog

## [0.6.10](https://github.com/hivian/flight-desk/compare/v0.6.9...v0.6.10) (2027-01-02)


### Bug fixes

* **page:** keep a day without an hour on that day in every time zone ([#220](https://github.com/hivian/flight-desk/issues/220)) ([0faf8e0](https://github.com/hivian/flight-desk/commit/0faf8e05af2d296dbe5660491447c5e50d1da854))

## [0.6.9](https://github.com/hivian/flight-desk/compare/v0.6.8...v0.6.9) (2027-01-02)


### Features

* **account:** open the Simulation when the live and demo accounts are both cut off ([#218](https://github.com/hivian/flight-desk/issues/218)) ([7f77af8](https://github.com/hivian/flight-desk/commit/7f77af836862bb403e23777c3ad79d0eae8877d6))


### Bug fixes

* **orders:** keep an order on the account it was prepared on, the Simulation included ([#217](https://github.com/hivian/flight-desk/issues/217)) ([4eb4413](https://github.com/hivian/flight-desk/commit/4eb44134d9fd45f6d1b2ec0bdaaa027928fed756))
* **orders:** refuse a click from a page that shows another account ([#219](https://github.com/hivian/flight-desk/issues/219)) ([fd16e85](https://github.com/hivian/flight-desk/commit/fd16e85cb0f40dd2b362bb67cb9a08fdd1bc0f07))
* **setup:** say the Simulation asks for the Alpaca keys ([#215](https://github.com/hivian/flight-desk/issues/215)) ([f530240](https://github.com/hivian/flight-desk/commit/f53024077e2d0b06382813dff55af26cba1e0f0a))

## [0.6.8](https://github.com/hivian/flight-desk/compare/v0.6.7...v0.6.8) (2027-01-01)


### Bug fixes

* **docker:** publish the image for arm64 too, and clear the ws and glob security alerts ([#212](https://github.com/hivian/flight-desk/issues/212)) ([bcafe48](https://github.com/hivian/flight-desk/commit/bcafe483e93757caec35dc70de24dbd3d7adf0cd))

## [0.6.7](https://github.com/hivian/flight-desk/compare/v0.6.6...v0.6.7) (2027-01-01)


### Features

* **account:** call IBKR's practice account the demo account, and tag both IBKR accounts ([#211](https://github.com/hivian/flight-desk/issues/211)) ([3ae7549](https://github.com/hivian/flight-desk/commit/3ae75493e8aad571b4fe079fcb8ab290586a65db))
* **account:** open the paper account when the live one is cut off from IBKR ([#209](https://github.com/hivian/flight-desk/issues/209)) ([e542cf6](https://github.com/hivian/flight-desk/commit/e542cf60c7f34a2ce278559eaabbb4698d561a17))

## [0.6.6](https://github.com/hivian/flight-desk/compare/v0.6.5...v0.6.6) (2026-12-31)


### Bug fixes

* **chart:** keep a removed trade tool off its stock ([#202](https://github.com/hivian/flight-desk/issues/202)) ([570474a](https://github.com/hivian/flight-desk/commit/570474aaf570df4a0e1f02a4a2cabd6ce93366d2))
* **chart:** keep scrolling back after a request that failed ([#200](https://github.com/hivian/flight-desk/issues/200)) ([f28b9b5](https://github.com/hivian/flight-desk/commit/f28b9b5fd0a819bb52b21d5547bdea517333c989))
* clear the last rows of the lists, size anew after a resend, undo a move whole ([#206](https://github.com/hivian/flight-desk/issues/206)) ([19c3a38](https://github.com/hivian/flight-desk/commit/19c3a38fafe21afd7d04485008f5ec34b9e531aa))
* **settings:** choose the margin cushion and the day loss alerts apart ([#205](https://github.com/hivian/flight-desk/issues/205)) ([de51a07](https://github.com/hivian/flight-desk/commit/de51a079997370d3b7e2658c284c4809d7bd0c92))
* **ticket:** keep a prepared order whole through a reload ([#204](https://github.com/hivian/flight-desk/issues/204)) ([03850d6](https://github.com/hivian/flight-desk/commit/03850d6571aa36a6e7e718cb7fa2af122c4fbf90))

## [0.6.5](https://github.com/hivian/flight-desk/compare/v0.6.4...v0.6.5) (2026-12-29)


### Bug fixes

* **account:** log in to the live account from a phone, security code included ([#195](https://github.com/hivian/flight-desk/issues/195)) ([05fb410](https://github.com/hivian/flight-desk/commit/05fb410d4eb70fbe66763c81e8e0246622af76c9))
* **chart:** scroll back through every session on 1m in the Simulation ([#199](https://github.com/hivian/flight-desk/issues/199)) ([e640a33](https://github.com/hivian/flight-desk/commit/e640a33f709ec66f010c66a68f1357466263f4a3))
* **chart:** show the open of the year of a stock listed during it ([#198](https://github.com/hivian/flight-desk/issues/198)) ([98d352e](https://github.com/hivian/flight-desk/commit/98d352e171f58981eb33e1efd5e43a4e81d42836))
* **coaching:** give the weekly review the form of the daily signal ([#197](https://github.com/hivian/flight-desk/issues/197)) ([cc705f9](https://github.com/hivian/flight-desk/commit/cc705f94fab77c050ff18d0d728aa2ca23a567da))

## [0.6.4](https://github.com/hivian/flight-desk/compare/v0.6.3...v0.6.4) (2026-12-25)


### Bug fixes

* **account:** open the live account only when its login window confirms ([#194](https://github.com/hivian/flight-desk/issues/194)) ([43050f2](https://github.com/hivian/flight-desk/commit/43050f2197687e3dc01f056e28aa78aeab084130))
* **hermes:** keep his answers short in a conversation ([#192](https://github.com/hivian/flight-desk/issues/192)) ([7c8e262](https://github.com/hivian/flight-desk/commit/7c8e262d8178b5ae1debb966c2ae87560b863230))
* **phone:** keep the live account login inside the screen ([#193](https://github.com/hivian/flight-desk/issues/193)) ([e0b22a0](https://github.com/hivian/flight-desk/commit/e0b22a019aac1f07a6392ffdffa083e88b458ec3))
* the analysis on the chart stays there, after a reload or another symbol ([#190](https://github.com/hivian/flight-desk/issues/190)) ([6f2e404](https://github.com/hivian/flight-desk/commit/6f2e404b3c09ebf38c30c8a7cb24b51d37a3d910))

## [0.6.3](https://github.com/hivian/flight-desk/compare/v0.6.2...v0.6.3) (2026-12-24)


### Features

* an analysis asked by voice is announced in one sentence, then summed up on request ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* choose whether Hermes draws on the chart by himself or waits for you ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* go back up to the welcome during the setup, and correct the desk's name or password ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* hermes only serves the desk, the Home Assistant voice route is removed ([a8edcd5](https://github.com/hivian/flight-desk/commit/a8edcd5da32a6a4906f3dcd2390e30003feb077b))
* Hermes records Sunday's summary, with its context and agenda, in the journal ([47af630](https://github.com/hivian/flight-desk/commit/47af6305f8619a566f665e1bc60001338cd6c9bb))
* Hermes' Discord bot is removed; paste a webhook in Settings › Notifications to keep getting messages there ([47af630](https://github.com/hivian/flight-desk/commit/47af6305f8619a566f665e1bc60001338cd6c9bb))
* **hermes:** ask for a Claude key alone, tried before it is kept ([#182](https://github.com/hivian/flight-desk/issues/182)) ([6d8d34f](https://github.com/hivian/flight-desk/commit/6d8d34f168cf5f37271d892c9b2d527656932126))
* notifications go to a webhook of yours, on Discord, Slack or Mattermost, tried before it is kept ([47af630](https://github.com/hivian/flight-desk/commit/47af6305f8619a566f665e1bc60001338cd6c9bb))
* say in Settings whether the voice is installed, and how to add it ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* start the setup with the broker, and open the paper, live or Simulation account from it ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* tell in the journal when Hermes is ready, or why his setup failed ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* the desk and Hermes speak English only ([a8edcd5](https://github.com/hivian/flight-desk/commit/a8edcd5da32a6a4906f3dcd2390e30003feb077b))
* the setup tries the IBKR paper login and the Eulerpool key before keeping them ([d25d68b](https://github.com/hivian/flight-desk/commit/d25d68bb8abef48f4f69564f1fc402fb3513b7fb))
* the welcome no longer asks for a theme nor a language, a new desk opens dark ([a8edcd5](https://github.com/hivian/flight-desk/commit/a8edcd5da32a6a4906f3dcd2390e30003feb077b))
* try a version on a second desk, beside yours ([#189](https://github.com/hivian/flight-desk/issues/189)) ([8738e2e](https://github.com/hivian/flight-desk/commit/8738e2e84c944b7418def7b1b36fe3d32ef80efc))


### Bug fixes

* ask for Alpaca's keys once, and show the Key ID as typed ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* **docker:** start again in seconds, deliver the daily signal without Discord, give Hermes the market's sessions ([#178](https://github.com/hivian/flight-desk/issues/178)) ([8153034](https://github.com/hivian/flight-desk/commit/81530343ec4f4aff7fa71151ec3a61c9fb8edc98))
* find the indicator template of a fundamental analysis under its English name ([a8edcd5](https://github.com/hivian/flight-desk/commit/a8edcd5da32a6a4906f3dcd2390e30003feb077b))
* **hermes:** close a failed analysis at once, and say why in plain words ([#180](https://github.com/hivian/flight-desk/issues/180)) ([e2f85f8](https://github.com/hivian/flight-desk/commit/e2f85f888fc0077fdd9b4e6e12b85596bd2e08a3))
* keep the IB Gateways out of Hermes' reach under Docker Compose, and Hermes without a shell in conversations ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* keep the IBKR username when a login is refused ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* log in to the paper account once, not twice, when its login is given ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* no account menu during the setup ([d25d68b](https://github.com/hivian/flight-desk/commit/d25d68bb8abef48f4f69564f1fc402fb3513b7fb))
* **onboarding:** keep the steps going with no account open, and say where Hermes is ([#177](https://github.com/hivian/flight-desk/issues/177)) ([18766c3](https://github.com/hivian/flight-desk/commit/18766c350fea353d0ba14e43e9391cf872d5010c))
* open dark until a theme is chosen in Settings ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* **phone:** change the unit of time while an order is prepared, no blue ring under a finger ([#181](https://github.com/hivian/flight-desk/issues/181)) ([ceb0667](https://github.com/hivian/flight-desk/commit/ceb06671120a6e06bb2d064bacaf4b5f6385e93f))
* put a note about no stock under Conversations in the journal ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* read a typed 12,000 as twelve thousand, not twelve ([a8edcd5](https://github.com/hivian/flight-desk/commit/a8edcd5da32a6a4906f3dcd2390e30003feb077b))
* say at once when IBKR does not take the paper login ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* say at once when the IBKR user is already logged in elsewhere ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* say every refused key of the setup at once ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* say where the paper login really stands, after a restart too ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* show an analysis whole on the chart, and take it off with the same button ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))
* start a new desk in the dark theme, without the settings a former one left in the browser ([08c4e8c](https://github.com/hivian/flight-desk/commit/08c4e8c9968cf667947e5cdfbcd1b19797e522a0))
* the setup keeps what was typed when going on, and stops on a missing or refused key ([d25d68b](https://github.com/hivian/flight-desk/commit/d25d68bb8abef48f4f69564f1fc402fb3513b7fb))
* the setup waits for a slow account and says each error ([#186](https://github.com/hivian/flight-desk/issues/186)) ([1865747](https://github.com/hivian/flight-desk/commit/18657471c004cd5c26db63eb0784fa9388af4d78))
* try an IBKR login again, change it or remove it after a failure ([7b10caf](https://github.com/hivian/flight-desk/commit/7b10caf620aa61e9124164316fed3bb60ef03d2d))

## [0.6.2](https://github.com/hivian/flight-desk/compare/v0.6.1...v0.6.2) (2026-12-24)


### Features

* chart any interval, not only the desk's ([#156](https://github.com/hivian/flight-desk/issues/156)) ([b524c56](https://github.com/hivian/flight-desk/commit/b524c565d612eb9c00e3e730e6d409a98c7888dd))
* clearer texts across the desk ([#174](https://github.com/hivian/flight-desk/issues/174)) ([95c655e](https://github.com/hivian/flight-desk/commit/95c655e98723aa7b0b8a427f91d6690a37e7ba2b))
* **hermes:** draw on the chart what an answer names ([#163](https://github.com/hivian/flight-desk/issues/163)) ([cef29cc](https://github.com/hivian/flight-desk/commit/cef29cc0beac300cba220a24ab49380dc80ad703))
* **hermes:** give each analysis the instructions it needs, read as a view to test ([#157](https://github.com/hivian/flight-desk/issues/157)) ([9a0d8ca](https://github.com/hivian/flight-desk/commit/9a0d8ca3ca15352005d5b95d3fd2cd1c89527a2d))
* **hermes:** object from the trader's own record, and answer typed messages as spoken ones ([#155](https://github.com/hivian/flight-desk/issues/155)) ([8053e3f](https://github.com/hivian/flight-desk/commit/8053e3f9d1a52db5d102c053cb740b04af75985e))
* **hermes:** run on the model provider of your choice ([#170](https://github.com/hivian/flight-desk/issues/170)) ([ded97af](https://github.com/hivian/flight-desk/commit/ded97af4febfc94d368ffa2f4f4d22502e85c8c5))
* **notifications:** choose what goes to the phone, to Discord and by mail ([#169](https://github.com/hivian/flight-desk/issues/169)) ([939d829](https://github.com/hivian/flight-desk/commit/939d8298b47095adece1cebcb7b828d40874f073))
* **phone:** next report and earnings in the top bar, settings on every screen ([#164](https://github.com/hivian/flight-desk/issues/164)) ([e4b2a5a](https://github.com/hivian/flight-desk/commit/e4b2a5ad7600bec2570f46e82005a0fecf755e47))
* **phone:** prepare a stop with its price, its kind and its shares alone ([#165](https://github.com/hivian/flight-desk/issues/165)) ([af82874](https://github.com/hivian/flight-desk/commit/af82874a240418aff044a416651b90fce6e35536))
* **phone:** say what a stop costs over its send button ([#167](https://github.com/hivian/flight-desk/issues/167)) ([9e3814a](https://github.com/hivian/flight-desk/commit/9e3814aaa9637239d1ba34413f339fcfb97709f5))
* **web:** ask any timeframe in one small window, and remove your own from the list ([#172](https://github.com/hivian/flight-desk/issues/172)) ([792a729](https://github.com/hivian/flight-desk/commit/792a729347517c3a2a378302bdccb21e6e292b68))
* **web:** give each indicator one button on the phone, its window does the rest ([#150](https://github.com/hivian/flight-desk/issues/150)) ([e66f8c8](https://github.com/hivian/flight-desk/commit/e66f8c8d7a52eaf270ef6d314eea0fcad5335575))
* **web:** keep half of a phone for the candles, a double tap for the whole screen ([#152](https://github.com/hivian/flight-desk/issues/152)) ([26b855a](https://github.com/hivian/flight-desk/commit/26b855a11fb845fb5c21d5f77193f07b9c40abc6))
* **web:** set a trade's risk on a bar, with a warning past 2 % ([#154](https://github.com/hivian/flight-desk/issues/154)) ([d1bcadb](https://github.com/hivian/flight-desk/commit/d1bcadb3cbb35e24dd93deca26d9d64d74be49d6))
* **web:** set an order on the phone with the chart in view ([#149](https://github.com/hivian/flight-desk/issues/149)) ([99695fd](https://github.com/hivian/flight-desk/commit/99695fdb050ffc17d741d39d26b65bcc44cf749c))
* **web:** show the day's loss limit as one bar on the phone ([#151](https://github.com/hivian/flight-desk/issues/151)) ([22d96e5](https://github.com/hivian/flight-desk/commit/22d96e59da196eb2e283ba38b2604d0e17d67b03))
* **web:** size a new order by half a percent of the capital from the start ([#160](https://github.com/hivian/flight-desk/issues/160)) ([7fe6f1c](https://github.com/hivian/flight-desk/commit/7fe6f1c8e71a38b044ba722c9eb9462059b3ea39))
* **web:** start a new order blank and at the market, seen whole before it leaves ([#153](https://github.com/hivian/flight-desk/issues/153)) ([499a580](https://github.com/hivian/flight-desk/commit/499a580e5f7e23f9193a699b4ebd4d52038f3a84))


### Bug fixes

* **account:** ask IBKR for the report once a day, never again on a refused token ([#166](https://github.com/hivian/flight-desk/issues/166)) ([af2d4d0](https://github.com/hivian/flight-desk/commit/af2d4d0dba7b376ed4b6c1d71388ec9a9d0ebe6d))
* **engine:** close a position whose stop left with its target when the desk is in English ([#146](https://github.com/hivian/flight-desk/issues/146)) ([63a3a46](https://github.com/hivian/flight-desk/commit/63a3a46ba13a124713c48736cde39690f0fb7f31))
* **hermes:** no reasoning for the voice, as its route says ([#168](https://github.com/hivian/flight-desk/issues/168)) ([70aeaee](https://github.com/hivian/flight-desk/commit/70aeaeeb2f9de0524c0b1bc8c9bbd36b5dab8363))
* **hermes:** write the daily signal and the reviews in the desk's language ([#175](https://github.com/hivian/flight-desk/issues/175)) ([348f615](https://github.com/hivian/flight-desk/commit/348f615ef5f9b51c40c9c5f965ee2397d6ecd6ad))
* the development page server hands out only the page's own files ([#141](https://github.com/hivian/flight-desk/issues/141)) ([c8e9108](https://github.com/hivian/flight-desk/commit/c8e9108c8d4056d66b9564929c38055db6b95576))
* **web:** hold the phone's top bar in place, so iOS 26 no longer blurs it ([#145](https://github.com/hivian/flight-desk/issues/145)) ([08cf526](https://github.com/hivian/flight-desk/commit/08cf5260f54a46dacc5ca6ced01c8fe85205aed0))
* **web:** keep the desk still behind the phone's order window ([#161](https://github.com/hivian/flight-desk/issues/161)) ([1393ab0](https://github.com/hivian/flight-desk/commit/1393ab05031d5e19d0caee8d56a5b6dc3be73db1))
* **web:** keep the stock on screen in a saved layout ([#147](https://github.com/hivian/flight-desk/issues/147)) ([7007423](https://github.com/hivian/flight-desk/commit/7007423119cbdbc6252a945d9efc3a8bd0a3dc9c))
* **web:** let the risk bar follow the hand, by quarter percents, and add a setup from the ticket ([#158](https://github.com/hivian/flight-desk/issues/158)) ([dda6204](https://github.com/hivian/flight-desk/commit/dda620486e436e86da3f2c84a6c127ad0954ad0f))
* **web:** let the trader see he is heard again after Hermes fails, and read why ([#159](https://github.com/hivian/flight-desk/issues/159)) ([21dd339](https://github.com/hivian/flight-desk/commit/21dd33950d81f55887dd31620364b319b07233ca))

## [0.6.1](https://github.com/hivian/flight-desk/compare/v0.6.0...v0.6.1) (2026-12-23)


### Features

* a distant plane crosses the login sky ([#130](https://github.com/hivian/flight-desk/issues/130)) ([0319bfe](https://github.com/hivian/flight-desk/commit/0319bfeff1870c4266a24d220ebda8a0b30fdd67))
* new default colours for the volume profile and the period opens, no more hollow bars ([#133](https://github.com/hivian/flight-desk/issues/133)) ([a5f1743](https://github.com/hivian/flight-desk/commit/a5f174318041cf15181a9e0ea450bc06dbf02e22))
* score Hermes' calls right or wrong, without the index ([#124](https://github.com/hivian/flight-desk/issues/124)) ([57fb50f](https://github.com/hivian/flight-desk/commit/57fb50fe414908e45665310aeee080ef933974ad))
* turn the lab off for now ([#128](https://github.com/hivian/flight-desk/issues/128)) ([a571f3f](https://github.com/hivian/flight-desk/commit/a571f3fb4973d87fa7f229dcd07ba3ce18cfa1ac))
* **web:** larger type, drawn icons and sheets at the foot of a phone ([#123](https://github.com/hivian/flight-desk/issues/123)) ([ffb25f4](https://github.com/hivian/flight-desk/commit/ffb25f46d7fe4a5211ee106f2c89edf622b64ba3))
* **web:** the chart on the whole screen, without its indicators ([#122](https://github.com/hivian/flight-desk/issues/122)) ([192ea14](https://github.com/hivian/flight-desk/commit/192ea14f2aaa60d27cb8aac01753081f68f73312))


### Bug fixes

* light Hermes' button, bubble and voice bar in the light theme ([#132](https://github.com/hivian/flight-desk/issues/132)) ([c6a586d](https://github.com/hivian/flight-desk/commit/c6a586dafb45a2e5eefa41f0d482bd14ade031be))
* read a period's open from its first day, not from the first bar loaded ([#131](https://github.com/hivian/flight-desk/issues/131)) ([64fe608](https://github.com/hivian/flight-desk/commit/64fe608c4aa3cac0a38941c90e07cf89cd69d0f2))
* show imported statements only on a desk that holds some ([#126](https://github.com/hivian/flight-desk/issues/126)) ([e3653b3](https://github.com/hivian/flight-desk/commit/e3653b3f474619f7cf8dcafdb4b4d15fe77cfc5e))
* volume legend in the page's language ([#129](https://github.com/hivian/flight-desk/issues/129)) ([810b86d](https://github.com/hivian/flight-desk/commit/810b86dd5f3177b0e3deacb8012467ad5b027592))
* **web:** a lower search button and a full-width account line on the phone's top bar ([#136](https://github.com/hivian/flight-desk/issues/136)) ([20f3925](https://github.com/hivian/flight-desk/commit/20f39257e2589fafb85b43df84267bd93c535d29))
* **web:** a stock's tag no taller than its text in the phone's notes, and « Low » in English ([#138](https://github.com/hivian/flight-desk/issues/138)) ([62d0b8c](https://github.com/hivian/flight-desk/commit/62d0b8ce4ebbdd50b4e084d6a3044d2b29a8585b))
* **web:** a voice bar with its words over the sound, and a meter one can see ([#134](https://github.com/hivian/flight-desk/issues/134)) ([5e934b0](https://github.com/hivian/flight-desk/commit/5e934b0590deee722669ee827872849a5bd0c6de))
* **web:** smaller words for what Hermes is doing in the voice bar ([#135](https://github.com/hivian/flight-desk/issues/135)) ([5c66430](https://github.com/hivian/flight-desk/commit/5c6643079df6c31a1b8d0b2775efa94c4fbef74b))
* **web:** the positions scroll with the list on a phone, a slimmer voice button ([#121](https://github.com/hivian/flight-desk/issues/121)) ([b9ae8c3](https://github.com/hivian/flight-desk/commit/b9ae8c37b33409575eee2748e51e77a3d17cfc1d))

## [0.6.0](https://github.com/hivian/flight-desk/compare/v0.5.0...v0.6.0) (2026-12-22)


### Features

* **desk:** remove the First steps guide from the chart ([#108](https://github.com/hivian/flight-desk/issues/108)) ([5e59407](https://github.com/hivian/flight-desk/commit/5e59407184eeacbd26b1e1c5fed2773ce57940e3))
* **mantra:** a plain text and its button, without questions ([#109](https://github.com/hivian/flight-desk/issues/109)) ([2834984](https://github.com/hivian/flight-desk/commit/28349840a8892b2f2c77a8d537c7c21967881685))
* notifications on the phone that open the right page ([#119](https://github.com/hivian/flight-desk/issues/119)) ([07351e2](https://github.com/hivian/flight-desk/commit/07351e284242d65423f45e518ff10c6a78f6eeaa))
* **phone:** open on Now, where the day and the positions stand ([#113](https://github.com/hivian/flight-desk/issues/113)) ([a43bdc9](https://github.com/hivian/flight-desk/commit/a43bdc9bcb90ac8bb281441a64095de336847146))
* **phone:** the desk laid out as an app, installable on the home screen ([#110](https://github.com/hivian/flight-desk/issues/110)) ([fd15170](https://github.com/hivian/flight-desk/commit/fd1517032bab832f77d93ef20d0bd5c325c695a1))
* **trades:** open trades show their running P&L ([#105](https://github.com/hivian/flight-desk/issues/105)) ([bc6342e](https://github.com/hivian/flight-desk/commit/bc6342e2e0b24361ba77eca0a2cbe169f07b1925))
* **web:** a page for Hermes and a logbook on a phone ([#117](https://github.com/hivian/flight-desk/issues/117)) ([dc808f1](https://github.com/hivian/flight-desk/commit/dc808f1d4e82b1dee7b8c1a06b2efcbba231940a))
* **web:** chart and ticket made for the thumb on a phone ([#115](https://github.com/hivian/flight-desk/issues/115)) ([8c10474](https://github.com/hivian/flight-desk/commit/8c10474bf780918b4a954924d48ae71a0eb11f3b))
* **web:** the voice bar on one line, its next step lit ([#118](https://github.com/hivian/flight-desk/issues/118)) ([bc802bc](https://github.com/hivian/flight-desk/commit/bc802bcaebe3eeeaffb3993403e4277dd2eace29))


### Bug fixes

* a page whose engine is gone says so, and comes back by itself ([#114](https://github.com/hivian/flight-desk/issues/114)) ([8af7a3c](https://github.com/hivian/flight-desk/commit/8af7a3c2b57b8a887a30ce65833864ba2e91649f))
* **chart:** a new trade tool keeps its proportions when the price sits at the chart's edge ([#103](https://github.com/hivian/flight-desk/issues/103)) ([5051298](https://github.com/hivian/flight-desk/commit/505129864c2f2bc10c959b488409a2aef3de788f))
* the desk comes back on its account, and smaller defects ([#112](https://github.com/hivian/flight-desk/issues/112)) ([b7b3d5a](https://github.com/hivian/flight-desk/commit/b7b3d5a4860885146c12257a7553bc8c515195be))
* **voice:** the words Hermes heard stay as wide as his bar ([#106](https://github.com/hivian/flight-desk/issues/106)) ([3f9ab9b](https://github.com/hivian/flight-desk/commit/3f9ab9bb1423654da23fb263fa702568594cb0d9))
* **web:** every chart tool in sight on a phone, without a row to slide ([#116](https://github.com/hivian/flight-desk/issues/116)) ([7238473](https://github.com/hivian/flight-desk/commit/72384731ad93f39d3409ac04e12b17528e1c0e9b))
* **web:** say how to get notifications in brave and on an iphone ([#120](https://github.com/hivian/flight-desk/issues/120)) ([32f29a3](https://github.com/hivian/flight-desk/commit/32f29a30263bd40f40cbd7918d4cb7ccc3766fd9))

## [0.5.0](https://github.com/hivian/flight-desk/compare/v0.4.0...v0.5.0) (2026-12-21)


### Features

* one simulation on alpaca, and a desk that starts with no account ([#92](https://github.com/hivian/flight-desk/issues/92)) ([0ad0a34](https://github.com/hivian/flight-desk/commit/0ad0a34f4503c24c78ee3fe6dca80611b735d1d5))
* the simulation finds its stocks' isins, for their reports and fundamentals ([#100](https://github.com/hivian/flight-desk/issues/100)) ([a498f61](https://github.com/hivian/flight-desk/commit/a498f61797621202296fb582b91cd33cbd3ed4f5))


### Bug fixes

* **shell:** tell the simulation's delay once, by the quote tag ([#96](https://github.com/hivian/flight-desk/issues/96)) ([137048f](https://github.com/hivian/flight-desk/commit/137048f137b7cdacb7e1d260f7706516fdadaa36))
* the simulation is a margin account, reg t as ibkr applies it to stocks ([#98](https://github.com/hivian/flight-desk/issues/98)) ([a17b992](https://github.com/hivian/flight-desk/commit/a17b992547539b0e4dcc39ac5c6c364b2dc4381a))
* the simulation's messages name it, a us-only first list, a cancel confirmation that stays ([#97](https://github.com/hivian/flight-desk/issues/97)) ([c635fe0](https://github.com/hivian/flight-desk/commit/c635fe0403992f3e9f7d21986ab00a1ea73ba1b8))


### Chores

* release 0.5.0 ([#102](https://github.com/hivian/flight-desk/issues/102)) ([385ff94](https://github.com/hivian/flight-desk/commit/385ff9418b865d9385ae9cbf2b429d2e9bf788c6))

## [0.4.0](https://github.com/hivian/flight-desk/compare/v0.3.0...v0.4.0) (2026-12-21)


### Features

* alpaca market data for the simulation and the lab ([#84](https://github.com/hivian/flight-desk/issues/84)) ([93cd102](https://github.com/hivian/flight-desk/commit/93cd1020e5a170871f88055d4b63e425d88b4f62))
* **hermes:** read the screen as the trader sees it ([#79](https://github.com/hivian/flight-desk/issues/79)) ([48a87aa](https://github.com/hivian/flight-desk/commit/48a87aae9a65893258254221e7eb61967ae250dd))
* **hermes:** the daily signal waits for ibkr instead of posting without a measure ([#73](https://github.com/hivian/flight-desk/issues/73)) ([fe0b2a7](https://github.com/hivian/flight-desk/commit/fe0b2a7c5cc18b3604d703fac6c922c68104971d))
* **journal:** count unread notes on the nav and show each new note as it arrives ([#74](https://github.com/hivian/flight-desk/issues/74)) ([0ad4cdc](https://github.com/hivian/flight-desk/commit/0ad4cdc1df82968759f58babbba7839b6d4bad1b))
* **lab:** show each trade in full, its strategy's rules and its way to proof ([#81](https://github.com/hivian/flight-desk/issues/81)) ([e856ebf](https://github.com/hivian/flight-desk/commit/e856ebf08b622fe48a46c60990e74fb621c8ed9e))
* **rules:** order the rules page by what acts on the next order ([#75](https://github.com/hivian/flight-desk/issues/75)) ([3031080](https://github.com/hivian/flight-desk/commit/303108069a5f7f4e9e9534f5e52adef4f98ad896))
* **voice:** talk, send and cut hermes off with cmd+e, escape closes ([#78](https://github.com/hivian/flight-desk/issues/78)) ([f0712f9](https://github.com/hivian/flight-desk/commit/f0712f99291ef33cb97017b73b7b9aeaffea57bf))


### Bug fixes

* **chart:** legible value tags on every indicator in both themes ([#80](https://github.com/hivian/flight-desk/issues/80)) ([fd43ab1](https://github.com/hivian/flight-desk/commit/fd43ab13a49be7cbb874a47307d3f51e062d72df))
* **chart:** stack the axis tags so none hides another or a graduation ([#82](https://github.com/hivian/flight-desk/issues/82)) ([0a74bb3](https://github.com/hivian/flight-desk/commit/0a74bb35c8731914c7980d982ed92e8d7c689b3b))
* desk issues found shooting the trailer ([#87](https://github.com/hivian/flight-desk/issues/87)) ([c7608ac](https://github.com/hivian/flight-desk/commit/c7608ac65837afdb656787f705293dd71c7c2416))
* **hermes:** a daily signal readable in a minute, plain words and a proofread before sending ([#86](https://github.com/hivian/flight-desk/issues/86)) ([67209b3](https://github.com/hivian/flight-desk/commit/67209b34bf86406f33ed9960e4e087b4ecf07f80))
* **hermes:** page back through the history as the chart does ([#77](https://github.com/hivian/flight-desk/issues/77)) ([960c3f0](https://github.com/hivian/flight-desk/commit/960c3f005543d5048a1ce2df60e1f6b6dc42c6aa))
* **lab:** at its turn cap a run says so where lire is, with the cap to raise ([#88](https://github.com/hivian/flight-desk/issues/88)) ([0c79e13](https://github.com/hivian/flight-desk/commit/0c79e1351c694fc6b3b0d63609005ff6d5deb7cd))
* **lab:** the real dates of blind runs, and how long each trade lasted ([#76](https://github.com/hivian/flight-desk/issues/76)) ([2875869](https://github.com/hivian/flight-desk/commit/28758694a6e25f5c1c9f7298d12c5c17414633b8))
* **trades:** the open trades always on top of the list ([#71](https://github.com/hivian/flight-desk/issues/71)) ([b0b0cb9](https://github.com/hivian/flight-desk/commit/b0b0cb940a30f8812df879a09e3819cee550ce37))
* **voice:** keep the level meter at its own size instead of stretching with the bar ([#83](https://github.com/hivian/flight-desk/issues/83)) ([a10f232](https://github.com/hivian/flight-desk/commit/a10f2322b28f646250672639d17749593010f043))
* **voice:** size the voice bar to its content instead of the side column ([#85](https://github.com/hivian/flight-desk/issues/85)) ([10e6846](https://github.com/hivian/flight-desk/commit/10e6846b827eb9ba841eccf812d290264740e307))


### Chores

* release 0.4.0 ([#91](https://github.com/hivian/flight-desk/issues/91)) ([6e276e6](https://github.com/hivian/flight-desk/commit/6e276e666da955c94ef0136e710b543d72333d79))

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

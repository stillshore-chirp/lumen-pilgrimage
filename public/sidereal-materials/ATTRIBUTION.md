# 星渦の大広間の素材

| ファイル・生成元 | 来歴と利用範囲 |
|---|---|
| [星空と外周](../../src/coast/world/sidereal/siderealStorm.ts) | 星の分布、[三次元の密度](../../src/coast/world/sidereal/siderealDensity.ts)、旋回・透過・明暗を実行時に生成。遠景の画像ファイルは使用しない。 |
| [marble-color.webp](../atrium-materials/marble-color.webp) | 既存の [Marble 01 の配布用拡散色](../atrium-materials/ATTRIBUTION.md) を共用。Rob Tuytel、Poly Haven、CC0 1.0。床・柱・浮彫の色むらと反射像の揺らぎに使用。 |
| 建築、飛散する流体、音 | 形状と材質、気流の粒子・薄膜、濾波雑音・低音・歩行・残響をコードから生成。外部の建築模型、録音、楽曲は使用しない。 |

[流体面](../../src/coast/world/sidereal/siderealFlow.ts)、[巻き上がる塊](../../src/coast/world/sidereal/siderealUplift.ts)と[発光帯](../../src/coast/world/sidereal/siderealAccretion.ts)は同じ時刻から形状と発光を計算する。[旧版の遠景の配布記録](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/2e03ddb32125d476d52561d27263373f2d2bb51b/public/sidereal-materials/ATTRIBUTION.md)は当時の台帳を参照。

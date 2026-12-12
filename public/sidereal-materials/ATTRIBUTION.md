# 星渦の大広間の素材

| ファイル・生成元 | 来歴と利用範囲 |
|---|---|
| [vortex.png](vortex.png) | 本作品向けに OpenAI の画像生成で制作した遠景。1672×941、sRGB として読み込む。出力の PNG をそのまま配布。生成内容は星空、雲状の渦、傾いた降着円盤。参照図版の切り抜きは含めない。 |
| [marble-color.webp](../atrium-materials/marble-color.webp) | 既存の [Marble 01 の配布用拡散色](../atrium-materials/ATTRIBUTION.md) を共用。Rob Tuytel、Poly Haven、CC0 1.0。床・柱・浮彫の色むらと反射像の揺らぎに使用。 |
| 建築、飛散する流体、音 | 形状と材質、気流の粒子・薄膜、濾波雑音・低音・歩行・残響をコードから生成。外部の建築模型、録音、楽曲は使用しない。 |

2026-12-13 に [OpenAI 利用規約の Content](https://openai.com/policies/terms-of-use/) を確認。出力の権利に関する規定を根拠に本作で生成・配布する。出力の一意性や第三者の権利について保証するものではない。生成画像を独自に CC0 と表示しない。

遠景は [流体の描画](../../src/coast/world/sidereal/siderealFlow.ts) で方向に対応付け、星と流れる微粒子を加える。画像生成は非決定的なので同じ景観の再現には同梱 PNG を使用する。手前の流れは位置と経過時間から算出し、飛行時には視差が生じる。

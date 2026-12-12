# 星渦の大広間の素材

| ファイル・生成元 | 来歴と利用範囲 |
|---|---|
| [vortex.png](vortex.png) | 本作品向けに OpenAI の画像生成で制作した遠景。1672×941、sRGB として読み込む。出力の PNG をそのまま配布。生成内容は星空、雲状の渦、傾いた降着円盤。参照図版の切り抜きは含めない。 |
| [marble-color.webp](../atrium-materials/marble-color.webp) | 既存の [Marble 01 の配布用拡散色](../atrium-materials/ATTRIBUTION.md) を共用。Rob Tuytel、Poly Haven、CC0 1.0。床・柱・浮彫の色むらと反射像の揺らぎに使用。 |
| 建築、飛散する流体、音 | 形状と材質、気流の粒子・薄膜、濾波雑音・低音・歩行・残響をコードから生成。外部の建築模型、録音、楽曲は使用しない。 |

2026-12-13 に [OpenAI 利用規約の Content](https://openai.com/policies/terms-of-use/) を確認。出力の権利に関する規定を根拠に本作で生成・配布する。出力の一意性や第三者の権利について保証するものではない。生成画像を独自に CC0 と表示しない。

[星空の描画](../../src/coast/world/sidereal/siderealFlow.ts)で同梱 PNG の周辺部を空の方位に対応付ける。画像の中心部はマスクし、[流体面・光の筋・発光帯](../../src/coast/world/sidereal/siderealAccretion.ts)を位置と経過時間から描く。密度と形状を変えながら、手前の流れから立ち上がって中心に入る。

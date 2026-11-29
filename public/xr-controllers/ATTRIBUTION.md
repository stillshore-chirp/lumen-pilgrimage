# XRコントローラーモデルの出典と再現

実機に対応するモデルと、機器を同定できない場合の汎用表示を同梱します。読込入口は [`manifest.json`](manifest.json)、形式は [`manifest.schema.json`](manifest.schema.json)、取得元と原bytesは [`source-manifest.json`](source-manifest.json)、生成物と適用範囲の検査記録は [`intake.json`](intake.json) です。モデルとprofileはこの配布物内から読み、外部CDNへ問い合わせません。完全に通信を切った再読込は配布先のキャッシュにも依存するため、同一origin内の読込と区別します。

## 原典と配布条件

[WebXR Input Profiles](https://github.com/immersive-web/webxr-input-profiles/tree/f4992299601614adbfefd398dc8e281556bb7444) のcommit `f4992299601614adbfefd398dc8e281556bb7444` を固定しています。GLB、asset側JSON、生成コードはassets packageのMIT、Copyright (c) 2019 Amazonです。[MIT全文](notices/ASSETS-MIT.txt)、[package README](notices/ASSETS-README.md)、[リポジトリの既定notice](notices/REPOSITORY-LICENSE.md)を保持します。

registryのJSONは別にW3C Software and Document Licenseへ従います。[原notice](notices/REGISTRY-LICENSE.md)と[リンク先の完全なライセンス本文](notices/W3C-LICENSE.txt)を保持します。原noticeのURLは現在2023版へ転送されます。W3C本文は公式ページのLicense/Disclaimersを文字列へ抽出したもので、条件の要約ではありません。生成profileはregistryとassets双方に由来するため、MITだけの配布物とは扱いません。

一部モデルは、対応する実機を正確に表すためメーカーの登録商標を含みます。[原商標notice](notices/TRADEMARKS.txt)のとおり、許諾は別のskinや商標の改変、製品の推奨・宣伝を認めるものではありません。GLBの形状、色、texture、normal、材質、マークは改変せず、hover/選択の表示は別のray・reticle・操作対象へ描きます。これらの出典表示は、第三者の全権利や非侵害を独立に保証するものではありません。

共通描画のThree.jsについては[既存のソフトウェア表示](../licenses/ATTRIBUTION.md)を参照してください。公式MotionController helperを利用する場合のAmazon MIT本文は、同梱したassetsのMIT本文と同一です。

## 取得物と用途

| profile | 左右GLBの原bytes合計 | 用途 |
| --- | ---: | --- |
| `meta-quest-touch-plus` | 431852 | 対応するreported profile、または検証済みの公式fallback。 |
| `meta-quest-touch-pro` | 597948 | 対応するreported profile。 |
| `oculus-touch-v3` | 1331740 | 対応するreported profile、または公式に宣言されたfallback。 |
| `generic-trigger` | 2667472 | trigger-onlyと未知機器の最小限の代替表示。実物の形状を同定したとは示さない。 |
| `generic-trigger-squeeze-thumbstick` | 2775120 | 対応するgeneric profileが確認できる場合の表示。 |

10GLBの総量は7804132 bytesです。全配布量と、同時に表示する一組・保持cacheのメモリは別です。例えばPlusは片手2048²画像を持ち、左右RGBA8と全mipを仮定するとtextureだけで約42.67MiBになります。これは転送量や実測GPU使用量ではなく、geometry、driver、decode中の複製等を含みません。容量だけを理由に原textureを縮小していません。

モデルを選んでも入力能力は増やしません。trigger版はbutton0のみ・axesなし、stick版はsqueeze1、thumbstick3、axes2/3を宣言し、どちらもface button4/5を宣言しません。入力は実際のsource、profile、mapping、配列範囲、native select等から判定します。表示用の汎用profileを実機のreported profilesへ書き戻しません。手追跡・視線・無効gripへコントローラーを仮置きせず、`none` handednessはこのモデル群の対象外です。

## 原本とruntime用profileの違い

[`source/registry/`](source/registry/)、[`source/asset-info/`](source/asset-info/)、[`source/generation/`](source/generation/) は固定版の原bytesです。[`source/official-profiles/`](source/official-profiles/) は公式の展開・default・override手順を適用した未加工のmerged出力です。公開npm packageの版との同一性を別途主張していません。5件のasset overridesは全て空で、新たなoverrideや未対応component typeは再生成を停止して実装の見直しを要求します。

原典には、選択した10GLBに存在しないlayout root名10件、component root名27件、visual参照9件があります。visual参照9件は既知3モデルの左手 `menu_pressed` のmin/max/valueです。元の命名を修復したとは扱いません。

runtime profileは左右だけに限定し、genericの`none` layout2件と、上記menu animation3件を明示的に除きます。registryにはmenu slot7があり、UAで常に非公開とは断定できません。実UAでの露出は未確認です。このアプリはslot7へ操作を割り当てず、モデルにも対応nodeがないためanimationだけを未対応とします。X/Y/A/B4/5、select source、全componentとgamepad indices、その他のvisualResponseは保持します。[差分台帳](profile-differences.json)に削除したJSON pointerと原本・出力hashを残します。

loaderは実際の `GLTF.scene` をgripへ接続し、存在を検査したvisual nodeだけを参照します。未使用のlayout/component root名を実在すると仮定しません。[原典所見](raw-profile-findings.json)とruntime用参照の成立範囲は分離しています。検査済みのJSON名と、GLTFLoaderが生成した実objectの解決・描画・animationは別に確認します。

## offline検査と再生成

Python標準ライブラリだけで実行できます。固定入力、原GLB、notice、原profileを同梱しているため、検査や同じ版の再生成に再ダウンロードは不要です。

```sh
python3 scripts/prepare-xr-controller-assets.py --check
XR_ASSET_STAGE="$(mktemp -d)"
python3 scripts/prepare-xr-controller-assets.py --write --output "$XR_ASSET_STAGE"
node --test scripts/xr-controller-assets.test.mjs
```

`--check`は元hash/bytes、原典とのmerged一致、runtime node参照、明示した省略、indices、配布path、noticeと生成物を照合します。`--write`は固定入力を検査してから生成します。別outputへ書けば、元配布treeと同一bytesで再現できます。入力を改訂する場合は、固定revision・原物・出典・hash・加工差分とscriptの入力manifest pinをまとめて更新し、同じ用途で表示・操作・資源解放を評価します。

原典全参照の完全性だけを確認する `--strict-upstream` は、上記の未使用root名・menu参照の不在を保持しているためexit2です。runtime用データの成立を原典全体の合格へ読み替えません。CPU検査は描画・実機追跡・HMD可読性・初期化時間・メモリ解放の合格を示しません。

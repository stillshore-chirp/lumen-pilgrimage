# 検証と配布ビルド

依存関係は [README の起動手順](../README.md#起動と操作) に沿って用意します。変更時に必要な共通ゲートは [AGENTS.md](../AGENTS.md#検証)、文書変更の受け入れ条件は [文書の責務と更新基準](documentation-structure.md#更新と受け入れ) を参照してください。

まず `npm run check:affected -- --plan-only` で対象と理由を確認します。操作・描画・音響・移動を変えたときは `npm run check:affected -- --browser` で標準検査と必要なブラウザー試験をまとめて実行します。選択だけでは実行結果は残りません。

| 知りたいこと | 手順・判断材料 |
| --- | --- |
| どの変更で何が走るか | [比較元と選択理由](verification/gates.md#変更影響によるゲート選択)・[ワールドごとの編集先と試験](development.md#ワールド別の編集先と検査) |
| 失敗後・再開時に何を引き継ぐか | [検証記録からの引き継ぎ](agent-harness.md#検証記録からの引き継ぎ)・[GitHubの検査対象](verification/gates.md#githubでの比較と必須チェック) |
| どの条件で画面や音を比べるか | [撮影と照合](verification/world.md#撮影と照合の記入表)・[隔離したブラウザー](verification/browser.md#ブラウザでの回帰テスト)・[実機の確認範囲](verification/devices.md#実機での確認) |

## ゲートの選び方

全ワールドの制作音源は[制作基準](assets.md#ゲーム音源の制作基準)に従います。`npm run validate:audio-samples` とビルド出力で台帳・配布ファイル・実際の参照を照合します。欠損ファイル・通信失敗・再試行・退出中の完了も確認し、旧素材や合成への退避を認めません。[同条件の聴感比較](learning/acoustics.md#生成素材を空間に置く前後の評価)で採否と限界を記録し、機械検査だけで品質や権利を認定しません。

| 変更範囲 | 実行するゲート | 確認できること |
| --- | --- | --- |
| 文書と参照だけ | `npm run validate:harness` | 現行文書と素材クレジットのリポジトリ内リンク、記載した npm スクリプト名、README からの到達可能性と、ワールド工程の正本見出し・入口/様式の参照契約を検査します。内容の正確さ、工程の実施、実画面品質や実機での動作は証明しません。 |
| アプリのコード | `npm run check:affected` | 比較元と変更入力から型/build・文書/素材・該当機能のNode試験を選びます。CIも同じ選択器を使います。 |
| 探索、移動、描画、音響、ワールド遷移 | `npm run check:affected -- --browser` | ビルドしたアプリの操作・描画・音響・時間帯引き継ぎをブラウザーで確認します。 |
| 仮想モニター、WebXR | `npm run check:affected -- --browser` | 別タブの接続、合成メディアの伝送、表示・配置・音声、Fキーでの掴みと解放、模擬WebXRでの探索を確認します。OSの画面選択ダイアログは試験用に置き換えます。 |
| 住戸または映画館 | `npm run check:affected -- --browser`（個別は residence/cinema のbrowser） | 該当ワールドの画面操作とブラウザー描画を確認します。物理ディスプレイ、スピーカー、VR機器の出力品質は所有者の運用確認へ分けます。 |
| 商業アトリウム | `npm run check:affected -- --browser`（個別は `test:atrium:browser`） | ソファ初期位置、立ち上がり、上階への移動、点灯による画面の変化を確認します。 |
| 星渦の大広間 | `npm run check:affected -- --browser`（個別は `test:sidereal`、ビルド後に `test:sidereal:browser`） | [投影・着地点と境界](../scripts/sidereal-navigation.test.mjs)、[固定視点の運動・飛行・音量・劇伴の単独再生と停止・音量の保存・模擬XR・再訪](../scripts/sidereal-browser.test.mjs)。追加の比較は[設計資料](sidereal/hall.md)に従う。[撮影・巡回と移流の測定結果](sidereal/verification.md)。 |
| 水都・霞ノ宮 | `npm run check:affected -- --browser`（個別は `test:kasumi`、ビルド後に `test:kasumi:browser`） | [投影と街路・建物の境界](../scripts/kasumi-navigation.test.mjs) · [全域の検証記録](kasumi/verification.md) · [水面の動き・明暗・入室・登坂・音・模擬XR・再訪](../scripts/kasumi-browser.test.mjs) |
| 湖畔の広間 | `npm run check:affected -- --browser`（個別は `test:lake:browser`） | 正面の昼夜、Fキーと模擬WebXRのグリップによる行灯と光源の持ち運び、両窓と背面の歩行境界、全方向の見え方、ワールド間の時刻、環境音と模擬WebXRを確認します。 |

`npm run check:affected` は通常のローカルとCIの選択ゲートです。ブラウザー試験と実機の画面共有・入力・音響は、それぞれ別の確認です。`validate:harness` は維持対象の各文書を README から辿れることも検査します。

## 制作前の検証設計

[受入条件・入力・測定方法を決める](verification/evidence.md#制作前の検証設計)

## 証拠の範囲と確認できない条件

[出力、推定、未計測を区別する](verification/evidence.md#証拠の範囲と確認できない条件)

### 運用確認の記録と既存Issueの整理

[実機に関する既存の記録を扱う](verification/evidence.md#運用確認の記録と既存issueの整理)

## ワールド制作の検証記録

[制作段階と確認範囲を選ぶ](verification/world.md#ワールド制作の検証記録)

### 観察・設計・出力を結ぶ記録

[設計と観察の対応を残す](verification/world.md#観察設計出力を結ぶ記録)

### 撮影と照合の記入表

[撮影地点と比較結果を記入する](verification/world.md#撮影と照合の記入表)

### 欠陥を検出できるかの確認

[見逃しを調べる](verification/world.md#欠陥を検出できるかの確認)

### 比較画像の取得条件

[視点と描画条件をそろえる](verification/world.md#比較画像の取得条件)

### 全方向と連続経路の確認

[移動中や視野外の欠陥を探す](verification/world.md#全方向と連続経路の確認)

### 通常画面の姿勢移行

[目線と聴取位置を追う](verification/movement.md#通常画面の姿勢移行)

### 家具の身体透過

[通り抜けと支持を確認する](verification/movement.md#家具の身体透過)

### 高さに応じた飛行の確認

[高度と移動の関係を確かめる](verification/movement.md#高さに応じた飛行の確認)

### 展望台の自由探索経路

[着地から往復まで試す](verification/movement.md#展望台の自由探索経路)

### 展望台の表示地形と局所支持

[足元と地表を照合する](verification/movement.md#展望台の表示地形と局所支持)

### 展望台の床断面と受影

[段差と接地を比較する](verification/movement.md#展望台の床断面と受影)

### 展望台の道路地形と道路音

[道路と聴取位置を確認する](verification/movement.md#展望台の道路地形と道路音)

### 最適化と実行性能

[比較に使う条件を固定する](verification/movement.md#最適化と実行性能)

### 過去事例を工程設計に使う

[過去の失敗を検査条件に反映する](verification/cases.md#過去事例を工程設計に使う)

### ハーネスの机上適用検証

[机上検証の条件を確認する](verification/cases.md#ハーネスの机上適用検証)

#### ケースA：主視点と写真方向が異なる施設

[視点の選び方](verification/cases.md#ケースa主視点と写真方向が異なる施設)

#### ケースB：窓端で現れる水際の切断

[窓の周囲の検証](verification/cases.md#ケースb窓端で現れる水際の切断)

#### ケースC：建築の裏面と開口の欠落

[死角の検証](verification/cases.md#ケースc建築の裏面と開口の欠落)

#### ケースD：移動や時間で崩れる環境

[状態変化の検証](verification/cases.md#ケースd移動や時間で崩れる環境)

#### ケースE：設計対象が実視界では遮蔽される

[見え方の成立条件](verification/cases.md#ケースe設計対象が実視界では遮蔽される)

## WebGPU表示の切替

[起動・切替・復帰の検査](verification/webgpu.md#webgpu表示の切替)

### WebGPUとWebGLの比較画像

[比較画像を同じ条件で撮る](verification/webgpu.md#webgpuとwebglの比較画像)

## 変更影響によるゲート選択

[比較元、依存経路、台帳エラー、再実行の判断](verification/gates.md#変更影響によるゲート選択)

### GitHubでの比較と必須チェック

[CIの対象版と必須チェック](verification/gates.md#githubでの比較と必須チェック)

### 選択規則の保守とレビュー

[選択漏れと過剰選択の回帰検査](verification/gates.md#選択規則の保守とレビュー)

## 一括検証

[全検査の内容と実行方法](verification/gates.md#一括検証)

## 配布ビルドの確認

[ビルド結果をローカルで開く](verification/gates.md#配布ビルドの確認)

## ブラウザでの回帰テスト

[隔離起動とワールド別の試験](verification/browser.md#ブラウザでの回帰テスト)

[モニター試験の切り分けと実装一覧](verification/browser.md#モニター試験の切り分け)

### VR全体の時間変化と点灯時の出力

[両眼の時間変化と明るさを追う](verification/xr.md#vr全体の時間変化と点灯時の出力)

### 海岸構築中のVR・共有メディア継続

[移動中の姿勢、映像と音を照合する](verification/xr.md#海岸構築中のvr共有メディア継続)

### XR出力境界の低輝度ステップ

[出力の階調を調べる](verification/xr.md#xr出力境界の低輝度ステップ)

### PCVRミラーの直接検証

[左眼とミラーの画素を比較する](verification/xr.md#pcvrミラーの直接検証)

### 実眼反射と近接陰影の直接検証

[反射像と影を視点別に確認する](verification/rendering.md#実眼反射と近接陰影の直接検証)

### 通常画面とXRの軽量描画比較

[軽量設定の画質と負荷を比較する](verification/rendering.md#通常画面とxrの軽量描画比較)

### 共通UIの操作・表示・応答

[入力、画面寸法と応答を測る](verification/interaction.md#共通uiの操作表示応答)

### VRの移動時のビネット

[減光と移動状態を照合する](verification/interaction.md#vrの移動時のビネット)

### 住戸の境界と音の直接確認

[境界と音の伝わり方を試す](verification/residence.md#住戸の境界と音の直接確認)

### 住戸の6スピーカー音声処理

[音声経路と各出力を比較する](verification/residence.md#住戸の6スピーカー音声処理)

### 映像面の安定性と遅延の切り分け

[映像の安定性と遅延を測る](verification/monitor.md#映像面の安定性と遅延の切り分け)

### 映画館の映像に連動する場内光

[上映映像と反射光を比較する](verification/cinema.md#映画館の映像に連動する場内光)

### 映画館の機器接続と接近

[機器の取付と細部を観察する](verification/cinema.md#映画館の機器接続と接近)

[商業アトリウムの試験](verification/atrium.md)・[湖畔の広間の試験](verification/lake.md)

## XR色診断

[診断の前提と範囲](verification/color.md#xr色診断)

### 実行と結果の保存

[起動方法と記録先](verification/color.md#実行と結果の保存)

### 入力・参照値・実測値の区別

[比較に使う値と実測の区別](verification/color.md#入力参照値実測値の区別)

### 原典と開発側の検証

[参照資料と検査範囲](verification/color.md#原典と開発側の検証)

### 実機表示・撮影経路の運用確認

[実機で追加確認する項目](verification/color.md#実機表示撮影経路の運用確認)

## 実機での確認

[通常画面、VRと音響の確認](verification/devices.md#実機での確認)

### Windows PCVR

[接続・開始・復帰の確認](verification/devices.md#windows-pcvr)

## 仮想モニターの実機確認

[画面共有の運用条件](verification/devices.md#仮想モニターの実機確認)

### Macの画面と音声

[Macから配信する](verification/devices.md#macの画面と音声)

### 別端末とVR

[別端末で視聴する](verification/devices.md#別端末とvr)

### Windowsを配信元にする

[Windowsから配信する](verification/devices.md#windowsを配信元にする)

# 開発ガイド

この文書は、会話履歴なしで開発を再開するための環境、作業場所、検証入口をまとめます。文書ごとの正本と更新条件は[文書の責務と更新基準](documentation-structure.md)を参照してください。

## 環境と起動

README は Node.js 22.18 以降を案内し、CI は Node.js 22 系を使います。依存の導入を確認した環境は Node.js 22.23.4 と npm 10.9.9 です。

```sh
npm ci
npm run dev
```

Vite が表示した URL を Chrome で開きます。入り江から始まり、丘陵展望台、住戸、映画館はファストトラベルか `?world=overlook`、`?world=residence`、`?world=cinema` で直接開けます。操作の入口は[README](../README.md#起動と操作)、ビルド後のプレビューは[運用ガイド](operations.md)にあります。

Windows PCVRは通常の `npm run pcvr` で互換起動します。ビルド後に `127.0.0.1:4173` のプレビューと、インストール済みChromeの専用一時profileを起動します。明示的な互換起動の `npm run pcvr:compat` も残しています。すでにプレビューが動いている場合は `npm run pcvr:browser` で専用Chromeだけ開けます。Windows以外の `npm run pcvr` は、従来どおり同じループバック・portのプレビューを既定browserへ開きます。

専用起動はPlaywrightを使用し、通常のChrome profileには接続しません。ChromeのsandboxとGPUを有効にしたまま、WebXR layerのBlink feature設定だけを切り替えます。ゲームを開く前にAPI公開状態を確認し、設定が効かない場合は停止します。この事前確認はXRセッション・機器・描画の試験ではありません。終了と比較用オプションは[Windows PCVR](verification.md#windows-pcvr)、ランチャーのCPU回帰は `npm run test:pcvr` を参照してください。

材質・照明と分離した色出力の切り分けには、独立した `/tools/xr-color-probe.html` を開きます。通常ゲームから読み込まず、追加依存もありません。開発サーバーと配布ビルドの両方で同じ入口を使えます。[XR色診断の手順と取得範囲](verification.md#xr色診断)を参照してください。

## 技術と検証ツール

バージョンは [`package-lock.json`](../package-lock.json) の解決値です。[`package.json`](../package.json) は npm スクリプトと依存宣言の正本です。

| 技術 | バージョン・責務 |
| --- | --- |
| Node.js / npm | CI は Node.js 22 系。[README](../README.md#起動と操作)の下限は 22.18。依存は `npm ci` でロックファイルから導入します。 |
| WebGPU 型定義 | `@webgpu/types` 0.1.74（BSD-3-Clause）。TypeScript 5.9 の DOM 定義を補う開発用の型のみ。配布 JavaScript への組み込みはありません。 |
| TypeScript | 5.9.3。[`tsconfig.json`](../tsconfig.json) は strict、ES2022、未使用ローカル・引数の検査を有効にします。 |
| Three.js | 0.184.0。3D の景観、ワールド描画、入力、音響のブラウザー API 連携に使います。 |
| Vite | 7.3.8。[`vite.config.mjs`](../vite.config.mjs)で開発サーバー、本番ビルド、ローカルプレビューを構成します。仮想モニターのシグナリング middleware も Vite に接続します。 |
| Playwright | 1.65.1。ブラウザー回帰試験で Chromium またはインストール済み Chrome を操作します。 |
| WebGPU | 通常画面の3D描画。ワーカー内で `@shaderfrog/glsl-parser` 7.0.1、`@webgpu/glslang` 0.0.15、`naga-wasm` 31.1.0 を使用。[配布ライセンス](../public/licenses/webgpu.txt)と[切替条件](architecture.md#通常画面のwebgpu出力)を確認してください。 |
| WebGL 2 | 全端末で材質の準備に使用し、VR と互換表示では景観を描画します。[`CoastApp`](../src/coast/CoastApp.ts) は WebGL renderer を作り、WebGL 2 が使えない場合は [`main.ts`](../src/main.ts) が Chrome とグラフィックアクセラレーションの確認を案内します。 |
| Web Audio API | [`CoastAudio`](../src/coast/CoastAudio.ts) が環境音を空間化し、[`monitorAudio`](../src/monitor/monitorAudio.ts) と[映画館の再生処理](../src/coast/world/cinema/cinemaPlayback.ts)が共有音声を処理します。環境音は画面上の利用者操作から開始します。 |
| WebRTC | [`monitorSession.ts`](../src/monitor/monitorSession.ts) が画面・音声を端末間で直接送ります。ペアリングは Vite の[シグナリング middleware](../server/virtual-monitor-signaling.mjs)を使い、STUN/TURN を設定していないため、別端末同士は直接到達できる必要があります。詳しくは[仮想モニター技術仕様](monitor.md)を参照してください。 |
| WebXR | [`ImmersiveSession.ts`](../src/xr/ImmersiveSession.ts) が `immersive-vr` を検査し、`local-floor` を必須、手の追跡を任意として開始します。操縦とヘッドセット追跡は [`CoastXR.ts`](../src/coast/CoastXR.ts) が接続します。入力試験は模擬で、実機確認は[検証ガイド](verification.md#別端末とvr)に分けてあります。 |

素材準備とXRコントローラー資産の検証では、Windowsは `python`、それ以外のOSは `python3` を使います。別の実行ファイルを使う場合は、検証を起動するシェルで `PYTHON` に実行ファイル名またはパスを設定します。生成台帳のリポジトリ相対パスは、OSにかかわらず `/` で記録します。

主な入口は [`package.json`](../package.json) の `dev`、`build`、`check:affected`、全検査の`check`、`validate:harness`、領域別テストです。GitHub Actions の [CI ワークフロー](../.github/workflows/ci.yml)は `main` への push または pull request で Node.js 22 を用意し、`npm ci` と `npm run check:affected -- --ci` を実行します。CIの比較元と[選択理由・結果](verification.md#変更影響によるゲート選択)を残し、非対象の検査を実行しません。細かなブラウザー試験と実機確認の条件は[検証と配布ビルド](verification.md)に集約しています。

## どこを編集するか

| 変更対象 | 主な場所 |
| --- | --- |
| 起動ルートと初期状態、移動先・時間帯の URL 判断 | [`explorationRoute.ts`](../src/coast/explorationRoute.ts) |
| ワールド読込、起動表示、移動の適用 | [`src/main.ts`](../src/main.ts)、[`CoastApp.ts`](../src/coast/CoastApp.ts)、[`CoastTravelPanel.ts`](../src/coast/CoastTravelPanel.ts) |
| 操作、移動先と座標、共有する時間・場所の状態 | [`CoastControls.ts`](../src/coast/CoastControls.ts)、[`coastDestinations.ts`](../src/coast/coastDestinations.ts) |
| ワールドのID・時刻・カメラ・音・操作、実装の登録 | [設定](../src/coast/worldProfiles.ts)、[シーンの読込](../src/coast/sceneLoaders.ts)、[受け渡す型](../src/coast/ExplorationScene.ts) |
| 読込後の初期化・切替時の取消と解放・フレーム進行 | [初期化](../src/coast/sceneStart.ts)、[移動](../src/coast/worldTravel.ts)、[毎フレームの処理](../src/coast/explorationFrame.ts) |
| 仮想モニターの送信・視聴・キャプチャ・WebRTC・配置・音声 | [`monitorSender.ts`](../src/monitor/monitorSender.ts)、[`monitorCapture.ts`](../src/monitor/monitorCapture.ts)、[`monitorSession.ts`](../src/monitor/monitorSession.ts)、[`monitorXR.ts`](../src/monitor/monitorXR.ts)、[`monitorAudio.ts`](../src/monitor/monitorAudio.ts) |
| 仮想モニターのセッション確立 | [`virtual-monitor-signaling.mjs`](../server/virtual-monitor-signaling.mjs) と [`vite.config.mjs`](../vite.config.mjs) |
| 配布時に読む画像・音声・地理データ | `public/**`。制作・検証の案内は[素材ガイド](assets.md)、出典と再配布条件は各 `ATTRIBUTION.md` が正本です。 |
| 自動試験 | [`scripts/`](../scripts/) の `*.test.mjs` と [`package.json`](../package.json) のスクリプト |
| 独立したXR色診断 | [`tools/xr-color-probe.html`](../tools/xr-color-probe.html)、[`src/tools/XRColorProbe.ts`](../src/tools/XRColorProbe.ts)。[`vite.config.mjs`](../vite.config.mjs)の独立HTML entryとしてビルドし、[`scripts/xr-color-probe-browser.mjs`](../scripts/xr-color-probe-browser.mjs)を既存monitor browser gateから実行します。 |

起動と責務のつながりは[設計](architecture.md)、操作と利用者向けの設定は[探索ガイド](exploration.md)にあります。編集前に[文書の責務と更新基準](documentation-structure.md)で対象の正本を選び、仕様・操作・素材に影響する場合は対応する文書も更新してください。

## ワールド別の編集先と検査

[ワールド案内](worlds.md)で初期到着点や仕様を確認し、次の表から実装へ進みます。右端はビルド後に行える代表的な単独検査です。共有処理や旅程に対する他の試験は[変更影響による選択](verification.md#変更影響によるゲート選択)で確認します。

| ID | シーンと編集対象 | ブラウザー試験 |
| --- | --- | --- |
| `coast` | [入り江と山道](../src/coast/CoastWorld.ts)・[森と湖の地形](../src/coast/terrain.ts) | `npm run test:coast:browser` |
| `overlook` | [丘陵展望台](../src/coast/world/overlook/OverlookWorld.ts)・[地形](../src/coast/world/overlook/overlookTerrain.ts) | `npm run test:coast:browser` |
| `residence` | [都心の70階住戸](../src/coast/world/residence/ResidenceWorld.ts)・[平面](../src/coast/world/residence/residencePlan.ts)・[設備操作](../src/coast/ResidenceControlPanel.ts) | `npm run test:residence:browser` |
| `cinema` | [映画館](../src/coast/world/cinema/CinemaWorld.ts)・[客席](../src/coast/world/cinema/cinemaLayout.ts) | `npm run test:cinema:browser` |
| `atrium` | [商業アトリウム](../src/coast/world/atrium/AtriumWorld.ts)・[フロア](../src/coast/world/atrium/atriumLayout.ts) | `npm run test:atrium:browser` |
| `lake` | [湖畔の広間](../src/coast/world/lake/LakeWorld.ts)・[配置](../src/coast/world/lake/lakeLayout.ts) | `npm run test:lake:browser` |
| `sidereal` | [星渦の大広間](../src/coast/world/sidereal/SiderealWorld.ts)・[配置](../src/coast/world/sidereal/siderealLayout.ts) | `npm run test:sidereal:browser` |
| `kasumi` | [水都・霞ノ宮](../src/coast/world/kasumi/KasumiWorld.ts)・[配置](../src/coast/world/kasumi/kasumiLayout.ts) | `npm run test:kasumi:browser` |

ワールド追加時は設定と読込、[到着点](../src/coast/coastDestinations.ts)、[起動と移動の期待値](../scripts/exploration-route.test.mjs)、[検査対象](../scripts/ci-impact.mjs)を照合します。操作台帳を再生成し、この表、[構成図](architecture.md#全体構成とデータの流れ)、[ワールド案内](worlds.md)を更新します。`npm run validate:harness` は登録・シーン・操作台帳・案内・試験の対応を照合します。過去の測定記録は取得時の対象を維持します。

## 通常の変更手順

1. 作業開始時点のブランチ・HEAD・未コミット変更と有効な指示を確認します。[文書の責務と更新基準](documentation-structure.md)から最新正本を特定し、[専門分野の業務工程](agent-harness.md#専門分野の業務工程)に従って要求、関連分野、再利用できる調査と追加調査を整理します。
2. [Issueテンプレート](../.github/ISSUE_TEMPLATE/change.md)に対象・根拠・未解決事項を記録し、制作前に設計と受け入れ条件・検証方法を確定します。調査・設計の詳細は正本へ置き、Issueから参照します。計画を残す場合は[作業計画テンプレート](../plans/TEMPLATE.md)を使います。
3. [コーディング規約](coding-standards.md)、[`package.json`](../package.json)、対象に近い実装・テストを確認し、設計を制作・実装へ反映します。同じ責務の試験を更新し、入力、移動、地形、描画、音響、ワールド切替では [AGENTS.md の検証条件](../AGENTS.md#検証)も確認します。
4. [検証ガイド](verification.md)に従い、受け入れ条件ごとに直接評価できる方法を実施します。コード変更の `npm run check:affected` と、必要時の `--browser` で選んだブラウザー試験、文書変更の `npm run validate:harness` を選び、同じ長時間試験を重複させません。静的検査を研究の妥当性や体験品質・実機の証明には使いません。
5. [PRテンプレート](../.github/pull_request_template.md)と[段階判定](agent-harness.md#進行段階の確認)で、根拠から成果物・結果の対応、未達と未検証、分野間の整合を照合します。不足を補ってからReady・マージ・完了を判断し、未達は元の条件のまま引き継ぎます。

ツールの実行入口はリポジトリの `package.json` と GitHub Actions の CI です。人の承認者、デプロイ権限、公開用の認証情報はリポジトリ内で定義されていません。リモート操作の権限は作業環境と対象サービスの設定に従います。

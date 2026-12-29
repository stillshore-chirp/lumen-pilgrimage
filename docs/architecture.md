# Lumen Pilgrimage の設計

探索の実装上の責務と接続をまとめます。利用者向けの操作や設定は [探索ガイド](exploration.md)、ワールドごとの構成と接続先は [ワールド案内](worlds.md)、開発作業の入口は [README](../README.md#開発者の作業から探す) を参照してください。

## 全体構成とデータの流れ

| 責務 | 主な担当 | 主な受け渡し |
| --- | --- | --- |
| 起動とアプリの進行 | [explorationRoute.ts](../src/coast/explorationRoute.ts) が URL から入口・初期状態を読み取り、移動先と時間帯の URL を計算します。[main.ts](../src/main.ts) は入口を切り替えます。[CoastApp](../src/coast/CoastApp.ts) は[シーン読込](../src/coast/sceneLoaders.ts)、描画、カメラ、入力、画面、フレーム更新と移動の副作用を接続します。 | URL の `world`・`place`・`time` の判断を、現在のワールドと移動状態へ反映します。 |
| ワールド固有の環境 | [CoastWorld](../src/coast/CoastWorld.ts)、[OverlookWorld](../src/coast/world/overlook/OverlookWorld.ts)、[ResidenceWorld](../src/coast/world/residence/ResidenceWorld.ts)、[CinemaWorld](../src/coast/world/cinema/CinemaWorld.ts)、[AtriumWorld](../src/coast/world/atrium/AtriumWorld.ts)、[LakeWorld](../src/coast/world/lake/LakeWorld.ts)、[SiderealWorld](../src/coast/world/sidereal/SiderealWorld.ts)、[KasumiWorld](../src/coast/world/kasumi/KasumiWorld.ts) が地形や建物、配置、描画と環境音を組み立てます。[受け渡す型](../src/coast/ExplorationScene.ts)と[品質段階](../src/coast/sceneQuality.ts)を共有し、ワールドから起動処理の型を参照しません。 | 各ワールドの地形・配置定義を描画、歩行判定、移動先の計算で共有します。詳細は [ワールド案内](worlds.md) とこの文書の各設計節に記録します。 |
| 共通の操作画面 | [ExplorationUIHost](../src/coast/ui/ExplorationUIHost.ts) が1つの操作画面とフォーカスを所有し、[ExplorationViews](../src/coast/ui/ExplorationViews.ts) が目的別の画面を構成します。[共通command定義](../src/coast/ui/ExplorationCommands.ts) と [dispatch](../src/coast/ui/ExplorationDispatch.ts) を通常画面・WebXRで共有します。 | 操作の現在値・可否・理由は各controllerから読み、表示先ごとに投影します。経路、選択、スクロール位置はUIが所有します。 |
| 移動と共通状態 | [CoastControls の CoastPose / CoastNavigation](../src/coast/CoastControls.ts) が入力、現在の姿勢、接地を扱います。 | 姿勢、ワールドの支持面、時間帯をフレーム更新へ渡し、描画と音響が同じ位置・昼夜に追従します。 |
| 仮想モニター | [配信ページ](../src/monitor/monitorSender.ts)、[シグナリング](../server/virtual-monitor-signaling.mjs)、[セッション](../src/monitor/monitorSession.ts) が接続とメディアの受け渡しを担います。 | 視聴側は受け取った映像をワールド内の表示先へ渡し、音を専用のモニター音響へ渡します。シグナリングと直接通信の契約は [仮想モニター仕様](monitor.md) を参照してください。 |

[ワールド定義](../src/coast/worldProfiles.ts) のキーがURLのIDとメニュー順を決めます。名称・初期時刻・視野・音・操作の設定をここに集め、[着地点と旧名の解決](../src/coast/coastDestinations.ts) と [読込関数](../src/coast/sceneLoaders.ts) は全IDを型で照合します。場面ごとの構築は起動情報の読取りから分離し、各読込関数は自分のIDを持つシーンだけを返せます。追加時は独立した経路試験、操作台帳、音源検査と各ブラウザー試験の登録も照合します。

[場面の初期化](../src/coast/sceneStart.ts) は到着点、カメラと場面固有の準備を決めます。[移動処理](../src/coast/worldTravel.ts) では読込中はシーン、候補生成後は候補アプリが破棄対象です。表示中のアプリは準備完了まで維持し、音声の引継ぎは確定・取消・失敗のいずれでも終了させます。[フレーム処理](../src/coast/explorationFrame.ts) は姿勢に実時間、物理に最大50msを渡し、同じ視点で世界・音、主描画、必要なミラー、次の場面の準備をこの順序で進めます。

```mermaid
flowchart LR
  url["URL: monitor / world"] --> route["explorationRoute.ts"]
  route --> main["main.ts"]
  main -->|通常の探索| app["CoastApp"]
  url -->|ワールド読込後: place / time| app
  main -->|monitor=sender| sender["配信ページ"]
  assets["静的配布物<br/>dist/ の HTML・JS・public 素材"] --> worlds["8つのワールド<br/>coast / overlook / residence / cinema<br/>atrium / lake / sidereal / kasumi"]
  definitions["worldProfiles.ts<br/>ID、環境、操作"] --> route
  definitions --> ui
  app --> travel["worldTravel.ts<br/>切替と取消"]
  travel --> loaders["sceneLoaders.ts"]
  app -->|初回| loaders
  loaders --> worlds
  app --> ui["目的別の共通view・command"]
  ui --> dom["通常画面の単一dialog・配置編集欄"]
  ui --> xr["WebXRの操作パネル"]
  worlds --> scene["各ワールドの描画・環境音"]

  subgraph viteOnly["Vite の開発・プレビューのみ"]
    signaling["同一オリジンのシグナリング API"]
  end
  sender <-->|接続調整| signaling
  viewer["CoastApp の視聴側"] <-->|接続調整| signaling
  sender -->|WebRTC 映像・音声| viewer
  viewer -->|映像| displays["浮遊モニター<br/>住戸のテレビ<br/>映画館の幕"]
  viewer -->|音声| monitorAudio["モニター音響"]
```

## 起動と状態遷移

画質変更、移動先のワールド構築、音響準備の前に行う2回のpresentation yieldは、[presentationYield](../src/xr/presentationYield.ts)で共通化します。ワールド移動では先にloading状態を設定し、yield後に移動要求の世代・Appの破棄・abortを確認してからsceneを割り当てます。提示中は現在の`XRSession.requestAnimationFrame()`を使い、通常画面ではWindow RAFを使います。セッション終了・登録時の0返却・登録失敗は通常画面へ切り替え、非表示の通常画面ではpaintを待ちません。非表示への遷移とAppのabortで保留handle・listenerを解放し、呼出側でも破棄状態と画質要求の世代を再確認します。独立した描画ループは追加しません。

- [explorationRoute.ts](../src/coast/explorationRoute.ts) の `parseStartupRoute` が起動入口を選び、`readInitialExplorationState` が読み込み後の初期到着点と時間帯を解釈する。同モジュールの `decideTravel` と `urlForTime` は移動先・時間帯を反映した URL を計算する。[main.ts](../src/main.ts) は `#app`、ワールドの遅延読み込み、起動中・エラー時の表示、配信ページへの振り分けを担当します。`?world=overlook` は丘陵展望台、`?world=residence` は都心の70階住戸、`?world=cinema` は映画館シアター（大）を読み込みます。 [OverlookWorld](../src/coast/world/overlook/OverlookWorld.ts) · [ResidenceWorld](../src/coast/world/residence/ResidenceWorld.ts) · [CinemaWorld](../src/coast/world/cinema/CinemaWorld.ts)
- `CoastApp` は読み込み済みワールドへ初期状態を適用し、レンダラー、カメラ、共通UI、フレームループと入力を接続します。[ExplorationViews](../src/coast/ui/ExplorationViews.ts) の「移動先」から移動先を受け取り、[coastDestinations.ts](../src/coast/coastDestinations.ts) の着地点と到着時の向きを使います。別ワールドへの移動は常に同じdocumentで行います。読込・準備が済んでから履歴を更新し、新しいAppへ同じレンダラー・XR・視聴controllerを引き渡し、前のワールドを破棄します。失敗時は表示中のワールドを保ち、履歴操作による失敗はその表示に対応する履歴へ戻します。
- `main.ts` は非同期の `CoastApp.start()` を待ち、起動失敗を共通のエラー表示へつなぎます。準備APIを持つ音響では、操作を有効にする前に `prepare()` を待ちます。[CoastAudio](../src/coast/CoastAudio.ts) の準備はContext生成だけを行い、音声の再開や素材・graphの開始はしません。保存したオン設定の復元はその後に行い、自動再生が保留された場合は利用者の操作で再試行します。
- [CoastXR](../src/coast/CoastXR.ts) はワールドを交換しても同じ没入型セッションとXR rigを維持します。到着姿勢と支持面へXRの床と向きを合わせ、追跡中の視点を景観更新と音響へ渡します。通常画面の視野角は保存設定、没入型の両眼投影はヘッドセットに従います。[XRセッション](../src/xr/ImmersiveSession.ts) · [入力契約](worlds.md#フレームと入力)
- VRの操作設定は [ImmersivePreferences](../src/xr/ImmersivePreferences.ts) の一つの状態から通常画面・XRへ投影します。`CoastXR` は設定と現在の追跡・入力源から実行時の役割と可用性を解決します。モデルのgrip座標、照準のtarget-ray座標、メニューの安定化座標は用途を分け、同じrigとreference spaceへ結び付けます。メニューの入力占有は表示の有無と別に管理し、近接安全のため一時的に隠れたときもシーン操作へ入力を漏らしません。[操作設計](interaction-design.md#vrへの投影)
- [ExplorationSoundController](../src/coast/ExplorationSoundController.ts) が環境音、歩行音、全体・種類別の音量と保存・再開を所有します。希望するオン設定、準備中、実際の再生状態を分け、同じ状態からUIを描きます。全体音量は [MonitorView](../src/monitor/monitorView.ts) にも渡します。BFCache復帰時は保存値を読み直し、既存の音響資源を使って再開を試みます。[保存形式](worlds.md#設定の保存)

## 海岸生成の継続と取消

`CoastWorld.create({ signal })` は、通常の `new CoastWorld()` と同じ順序のgeneratorを協調実行します。地形の頂点/index、Three r184と同じFloat32演算順の法線、植生試行・root・instanceに加え、海面depth/detail、大気・星空のtexture行/画素、Inariの仕上げmap・石段・建築instanceと各滝の完成境界で制御を返します。[構築driver](../src/coast/cooperativeBuild.ts)は既定2msのsoft予算で `scheduler.yield()`、利用不能なら `setTimeout(0)` を使い、別の描画loopやWindow RAFを構築の時計にしません。これは各部品の最大時間やXR frameの保証ではありません。

`CoastApp` は移動ごとのAbortControllerを所有し、別の移動、同一worldへの移動、履歴、時刻変更、退役で古い構築を取り消します。完成前のsceneは公開せず、旧worldの提示と共有接続を保ちます。factoryが返る前の取消・例外は生成側が未接続root・専用mapを含め解放し、返った後の古い候補はAppがspecial資源とscene drawablesを解放します。GLTFの部分失敗・取消後に届くpackも生成側の一つのownerが回収します。

[SceneShaderPreparation](../src/coast/SceneShaderPreparation.ts) は、移動元の主描画とPCミラーを終えた既存callbackから、移動先のprogram準備を進めます。移動先の時間帯・品質と遅延modelを確定し、候補AppのDOMや入力listenerを接続する前に待ちます。mainとowned 1px通常RTのcompileを実drawableの小batchへ分け、既定64件・大量の海岸では512件を上限として既存callbackで進め、`KHR_parallel_shader_compile` の完了後に診断とuniform取得をprogramごとに行います。DoubleSideの両programを含むunionを対象にし、診断は無効化しません。GPU待機のidle時計は最初の実KHR未完了応答から開始し、CPU側のbatch投入や、その前後の通常描画の経過を待機へ含めません。期限経過時もreadyのprogramを先に処理し、soft予算内のqueue確認で進捗がないことを確かめてから失敗させます。reflection進行とfresh resetで待機時計を更新します。現在の描画先とrenderer状態を毎回取得し、同じ同期呼出し内で復元します。取消・終了・context lossで待機と一時RTを退役し、共有programは破棄しません。品質世代の変更は旧要求を取り消します。

静的textureの転送は [SceneTexturePreparation](../src/coast/SceneTexturePreparation.ts) が別段階で進めます。Worldは到着地点・品質に対応する既存LODの候補だけを読取り、地形・樹皮のshader閉包にある参照も明示します。可視性・LOD履歴は変更しません。旧main/mirror後に実textureを最大1件ずつ `initTexture()` へ渡し、共有sampler/sourceとThreeのstate cacheを保持してactive unit/binding/UNPACKを復元します。動画・RT・Canvas等の非対象、未ロード、世代変更、上限超過はpartialとして通常描画へ残します。256MiBは型・mipmap込みの推定上限で、実VRAMの計測値ではありません。queueは参照を借用し、textureの解放は元Worldが所有します。準備のready/partial後にprogram段階へ移り、取消・終了・loss・品質変更は両方を退役します。

ワールド間の移動中も同じ文書とcanvasを使います。クリック、キー操作、履歴、ページとWebGLのイベントは初回に登録し、移動先の確定時に配送先だけを変更します。候補の破棄時は表示中のワールドを維持し、文書の終了時に登録を解放します。通常画面の移動用リスナーはXR中に外し、復帰時に戻します。遅れて届くPointer Lockの完了と失敗は引き続き処理します。

浜の構築完了後、準備中に離脱しない単一材質のInstancedMeshについて、同一形状・同一材質・インスタンス色の有無・モーフテクスチャの有無が一致する場合だけ、代表をシェーダー準備に使います。[Three.js r184のプログラム選択](https://github.com/mrdoob/three.js/blob/r184/src/renderers/webgl/WebGLPrograms.js) に対応した条件です。複数材質、借用中のリグやモニターは個別に扱い、再準備時は代表を選び直します。実際の描画数やLODの選択は変えません。

XRで浜に移る際は、移動元を両眼とミラーへ描画した後に、候補シーンの行列を先に更新します。[ArrivalGeometry](../src/coast/ArrivalGeometry.ts) は到着カメラから見える候補のうち、属性が64 KiB以上の形状を重複なく大きい順に最大64 MiBまで選び、program準備中の各コールバックで最大1件を転送します。これは転送候補の上限で、VRAM使用量ではありません。

Three.js r184の [projectObject](https://github.com/mrdoob/three.js/blob/r184/src/renderers/WebGLRenderer.js) はマテリアルの可視性を調べる前に形状属性を更新します。専用の1画素の描画先と非表示マテリアルを使うため、実シーンの水面反射や影、音、シミュレーションは進めません。描画先とXRの状態を毎回復元し、終了時に一時資源だけを解放します。索引、インスタンス固有の属性、移動後の実視野との差、残った候補は通常の初回描画で扱います。

VR rigと保持中の浮遊モニターはhandoffで新Sceneへ移るため、Worldだけのinventoryでは初回programを取り逃します。これらの既存rootを `extraRoots` で借用し、元の親を保ったまま移動先Sceneのlight/fog条件で準備します。重複objectを一度だけ扱い、借用材・programを解放しません。foreign rootのLightは対象外として明示的に拒否し、遅延child/material変更時はresetが必要です。到着時の実移設は従来のbind/rebindが所有します。

この準備はshadow/depth、private AO、background、render callback固有variant、texture uploadを網羅しません。compileのsubmission自体は同期処理で上限時間は保証しません。既存住戸のVR開始前の準備も同じprogram処理を使い、native開始の要求は追加しません。

生成順序と出力の一致、取消、実XR callback・頭部姿勢・共有PCMの継続を別々に確認します。配列確保、分割外の部品生成、初回shader/driver/uploadは残り得るため、実際の最大停止と初回描画を測り、構築のsoft予算だけで快適性を保証しません。[検証](verification.md#ブラウザでの回帰テスト)

## 共通UIと入力の所有

ホームは「VR」「画面共有」を先頭に置き、「移動先」「音・環境」「設備」「表示・操作」を続けます。映画館の「上映・場内設定」は別の直接入口です。[RouteStack](../src/coast/ui/ExplorationRouteStack.ts) が経路、操作IDによるフォーカス、スクロール位置を保持し、Hostが単一のdialogを開閉します。「戻る」は前のframe、「閉じる」は起点の操作または探索画面へ戻します。全体入口はホーム、視聴中の明示入口は現在の視聴操作、設備の入口は同じ住戸で保持している部屋・種類を開きます。UIを閉じても接続、音、設備の運転は終了しません。

[Registry](../src/coast/ui/ExplorationRegistry.ts) に実commandを登録し、通常画面のHTMLと [ImmersiveProjection](../src/xr/ImmersiveProjection.ts) が同じview・getter・可否から表示を作ります。値・pending・不可理由はdomainのcontrollerが正本です。DOMの表示文字、`disabled`、選択欄からdomain状態を逆算しません。選択や数値の操作は実行直前にも可否を読み直し、古いview/worldの入力を拒否します。worldの識別はHostを作り直しても再利用しません。

権限を必要とする音声・VR・画面取得の開始は、実際の入力handler内で同期呼出しを始めます。共通dispatchの入力記録をブラウザー権限の代理にはしません。遅延読込は準備だけを行い、準備後の新しい明示操作から開始します。接続コードはlive入力欄から明示送信時だけ渡し、入力中に接続を始めません。コード、確認番号、素材名を含み得るエラー詳細はUI専用readerで表示し、汎用snapshot・台帳・ログへ含めません。

通常の操作画面中は、キーボード・ゲームパッド・XRの探索移動とシーン掴みを停止します。モニター配置はdialogを閉じて画面下の編集欄へ移り、映像面の操作だけを許可します。編集状態の正本は視聴controllerの配置modeです。完了・Escape・Back・別経路への移動でmodeを解除し、Escapeは戻ったdialogの既定cancelへ同時に適用しません。Close、ワールド交換、XRへの移行でも入力や掴みを解放します。

住戸の遠隔操作は部屋一覧から設備へ進み、実平面図と器具anchorを共有します。近接E・XRの近接決定は、戸やスイッチならその場で1回作用し、家電・水栓なら同じ設備viewをlocal入口で開きます。local入口には部屋一覧へ戻る操作を加えず、閉じて探索へ戻します。遠隔の部屋選択を上書きしません。[ResidenceControlTypes](../src/coast/ResidenceControlTypes.ts) · [住戸の近接選択](../src/coast/world/residence/ResidenceWorld.ts)

[ResidenceControlPanel](../src/coast/ResidenceControlPanel.ts)、[CinemaPanel](../src/coast/world/cinema/CinemaPanel.ts)、[LakeEnvironmentPanel](../src/coast/LakeEnvironmentPanel.ts) は型・定数・transportの互換再exportだけを残し、独立したdialogやXRメニューを構築しません。旧 `CoastTravelPanel` と `CoastSoundControls` も探索Appの入口・状態所有には使いません。上映の可否は [CinemaControls](../src/coast/world/cinema/CinemaControls.ts)、設備の可否は同じdomain操作closureへ接続します。

### 表示寸法と検査用台帳

[coast.css](../src/coast/coast.css) は日本語system font、共通の[不透明面と色](../src/coast/ui/explorationTokens.css)、可視focus、reflowを定義します。ブラウザーの標準文字サイズ16px・製品UI倍率100%なら本文20 CSS px、補助16 CSS px、標準操作欄は高さ48 CSS px以上です。通常画面のUI倍率は100・125・150・200%です。物理4K画素数、CSS viewport、DPR、ブラウザーのzoomと製品UI倍率は別に扱います。通常画面のFOVとUI倍率はXRに作用しないため、XRでは理由付き不可にします。XRは同じ意味構造を空間内のパネルへ投影します。[操作設計](interaction-design.md) · [検証条件](verification.md)

フレームからのUI tickは100ms間隔とし、操作・domain通知時も再表示します。閉じた操作画面のcontrol DOMは同期しません。描画品質は適用済みの値と準備中の目標を分けます。低遅延の判定、初回・warm、非同期完了、XRのdrawと物理表示は[検証ガイド](verification.md)の別の観測として扱います。

[操作台帳](interaction-catalog.json) は実View登録、音のchannel、住戸のsection/control、上映・共有の実定義、scene・起動・履歴のbindingから生成します。[生成・照合tool](../scripts/exploration-catalog.mjs) は登録されたcommand ID、view候補、機微readonly、直接scene作用と設備画面を開く作用を区別し、公開metadataだけを収集します。getter、可否判定、private reader、invokeは収集時に呼びません。`npm run generate:interaction-catalog` で生成し、`npm run validate:interaction-catalog` で入力hashと閉包を照合します。台帳の一致は操作・見た目・XR geometry・応答時間の合格を代替しません。

## GPU画像の所有とワールド終了

`CoastApp.disposeWorld` はワールド固有の終了処理を先に呼び、その後で [disposeSceneDrawables](../src/coast/disposeSceneDrawables.ts) がscene内の材・画像・形状を回収する。通常のmaterialプロパティとShaderMaterialのuniformから参照する画像は後者が扱い、`onBeforeCompile` のclosureだけにあるsamplerは生成側が明示して解放する。

海岸では [地形factory](../src/coast/world/coastSurface.ts) がlitter・mud・reliefの3画像、[植生factory](../src/coast/world/coastVegetation.ts) がbarkの色・高さ2画像を所有する。`disposeTextures` は繰返し呼出しで再解放しない。地形へ渡すstone・sandと、外へ返すmossRockは子factoryの解放対象へ入れない。元のsand Textureは [CoastWorld](../src/coast/CoastWorld.ts) が所有し、水面Reflectorのuniform cloneはscene回収側が扱う。この2つは画像Sourceを共有しても別のTextureである。

[CPU寿命回帰](../scripts/coast-texture-lifetime.test.mjs) はcompile前後、独立した2world、借用画像とuniform clone、終了の反復を確認する。実GPUの滞留は同一documentでワールドを有限回往復し、warm後のrenderer画像数とWebGLの生成・削除差を併記して確認する。CPUのdisposeイベントだけでGPU数の安定を認定しない。[TextureとSourceの説明](learning/modeling-materials.md#textureと画像sourceの寿命を分ける)

Appと共通Hostは終了時に入力listenerを解除し、controllerの購読とUI専用入力を破棄します。Appのprivate AbortControllerは終了理由へ `null` を渡し、遅延完了時の `aborted` 判定とモニターの短い音量移行の中止にも使います。終了と画面のCloseは別の寿命です。[入力の回帰](../scripts/coast-controls.test.mjs) と [共有音の回帰](../scripts/monitor-audio.test.mjs) は購読解除、反復終了、遅れた音声開始の完了・失敗と中止時の寿命を確認します。

## 通常画面のWebGPU出力

[CoastApp](../src/coast/CoastApp.ts) がカメラ・ワールド・音響・入力を持ち、[DesktopPresentation](../src/coast/DesktopPresentation.ts) が通常画面の出力と機器の寿命を持つ。全ワールドで同じ仕組みを使う。WebGL 2 は必須。[移行ガイド](https://threejs.org/manual/pages/webgpurenderer) にある ShaderMaterial と onBeforeCompile の非互換、および [r184 XRManager](https://github.com/mrdoob/three.js/blob/r184/src/renderers/common/XRManager.js#L938) の制約から、既存の材質を共用し、描画命令を出す段階で切り替える。

1. [異なる種類の context は同じ canvas に置けない](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext)。元の canvas で入力・フォーカスを受け、通常表示用の WebGPU 面は入力を受けず UI の背面に置く。準備中も WebGL で探索できる。
2. [ScenePass](../src/coast/gpu/ScenePass.ts) は [r184 の描画順・マテリアル解決](https://github.com/mrdoob/three.js/blob/r184/src/renderers/WebGLRenderer.js) を利用する。GL で確定したシェーダーと有効属性を収集し、[専用ワーカー](../src/coast/gpu/translate.worker.ts) で GLSL を前処理し、glslang で SPIR-V、Naga で WGSL に変換する。[変換規則](../src/coast/gpu/shaderSource.ts) は本作の GLSL に限定し、行列・光源配列・サンプラー・深度範囲・描画先の上下・点の四角形展開を扱う。
3. 準備後は、同期的なシーン描画中だけその renderer と context の描画呼び出しを [WebGPU パイプライン](../src/coast/gpu/DrawProgram.ts) に渡し、finally で復元する。試行中に未知のプログラムが現れたフレームは WebGL で再描画する。通常時にも WebGL 2 で材質・頂点状態を設定し、事前生成した環境マップを取り込む場合がある。両 API の資源を使うためメモリ消費と準備時間が増える。Three.js 更新時は内部の currentProgram、uniforms、renderBufferDirect と変換規則を再検証する。
4. [GPU 資源](../src/coast/gpu/Resources.ts) はジオメトリと画像の dispose に追従する。頂点、索引、インスタンス、影、反射、動画と体積密度を扱い、画面は4サンプルで描く。透過面の裏側が同じ描画先を読む場合は、[Three.js の透過処理](https://github.com/mrdoob/three.js/blob/r184/src/renderers/WebGLRenderer.js#L2037-L2077)に合わせ、不透明な背景を縮小段階ごとに別の画像へ保存してからガラスを描く。水都の拡散用コピーと映画館の測光は画面を描いた機器から取得する。通常画面の解像度に合わせ、色変換済みの画像を局所的な色域に収めながら再構成する。
5. XR 開始時は出力面を外して画面用テクスチャを解放する。XR とミラーは WebGL 2 で描き、終了後は通常の次フレームで再構築する。切替時には静的な影も再生成する。ワールド間で device と出力面を引き継ぐ。`renderer=webgl`、非対応、ソフトウェア代替アダプター、初期化・変換失敗、[機器喪失](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost) では WebGL に戻る。再試行は再読込時。アプリ終了時はワーカー、画面と機器を破棄する。

[実描画の確認・画面比較・未確認範囲](verification.md#webgpu表示の切替)

## PCVRの通常画面へのミラー

`?vr=pc` では [CoastApp](../src/coast/CoastApp.ts) が [ImmersiveMirror](../src/xr/ImmersiveMirror.ts) を所有し、主XR描画が完了した同じXR animation callback内で左眼の画像を通常画面のcanvasへ複写します。ワールドやThree.jsのsceneは再描画せず、CPUへの毎フレームの画素読戻しも行いません。対象はアプリがXRへ渡す眼の画像で、コンポジターの再投影、レンズ補正、Link転送後の最終像は含みません。[観測点の区別](learning/vr-evaluation.md#実眼画像を複写して観測する)

従来型レイヤーでは公開された `XRWebGLLayer.framebuffer` と左眼のviewportを使い、opaque framebufferのattachmentは検査・変更しません。投影レイヤーでは現在の `XRFrame.getViewerPose(referenceSpace)` の左眼から `getViewSubImage()` の `colorTexture` とviewportを取り、所有する読取り用FBOへ一時的に取り付け、callbackから戻る前に外します。Three.js r184のMSAA resolve後に残るDRAW FBOを画像の取得元とは見なしません。[WebXRManagerのレイヤー取得とフレーム処理](https://github.com/mrdoob/three.js/blob/r184/src/renderers/webxr/WebXRManager.js) · [WebGLTexturesのupdateMultisampleRenderTarget](https://github.com/mrdoob/three.js/blob/r184/src/renderers/webgl/WebGLTextures.js)

左眼のviewportを `(x, y, width, height)` とし、`(x + width) × (y + height)` の単一サンプルRGBA8画像を確保します。GPUの複写・resolveでは取得元と取得先の座標境界を一致させ、GLSLの全画面三角形では同じ左眼領域だけを切り出して通常画面へ描きます。MSAAの取得元では寸法だけの一致では不十分です。[座標境界の条件](learning/vr-evaluation.md#実眼画像を複写して観測する)

複写先の矩形と `gl_FragCoord` から表示画素の中心を求め、左眼のテクセルを1つ選びます。全画面三角形が描画領域で分割されても、同じ表示画素の各サンプルに異なる色を割り当てないためです。出力済みの符号値へtone mappingや色変換を重ねません。表示はcanvasのCSS寸法と内部描画寸法の差を考慮して縦横比を保ち、余白を黒で埋めます。raw GLで変更したFBO、read/draw buffer、program、VAO、texture・sampler、viewport、mask、clear色、enable状態は `finally` で復元します。読取り元のframebuffer完全性を同じXR callback内で検査し、不完全なら通常画面をクリア・更新せずミラーを利用不能にします。opaque framebufferのattachment検査やGL errorの反復読取りは行いません。

画像は必要時に確保し、viewportの原点まで含む実際の確保領域を16,777,216画素（RGBA8で64 MiB）以下に制限します。各辺もGLの最大texture寸法以下とします。上限超過や複数texture array layerなどの非対応条件ではミラーを停止し、セッションごとに一度だけ固定の警告を出します。XR終了、context喪失・復元、ワールド交換、App終了時に所有資源を解放し、次のセッションで再生成します。CPU・ブラウザーの確認範囲と実機の限界は[検証手順](verification.md#pcvrミラーの直接検証)を参照してください。

## 仮想モニターの設計

ここでは主要な実装接続を示します。遷移・権限・接続期限・対応ブラウザーの詳細は [仮想モニター仕様](monitor.md) を正本として参照してください。

- `?monitor=sender` は [配信ページ](../src/monitor/monitorSender.ts) を起動する。共有ボタンの操作から `getDisplayMedia()` を呼び、ブラウザが選択と許可を管理する。macOSとWindowsは同じ [画面取得](../src/monitor/monitorCapture.ts) とトラック契約を使う。保護コンテンツは共有元の制限に従う。[W3C Screen Capture](https://www.w3.org/TR/screen-capture/) · [ChromiumのmacOSウィンドウ音声対応](https://chromium.googlesource.com/chromium/src/+/c27d9c73c94555e3ec51dcec1317aedd539537fb)
- [シグナリング](../server/virtual-monitor-signaling.mjs) はViteの開発・プレビューで同一オリジンのPOSTを受ける。配信元が視聴先を許可してからセッションを接続し、一時情報はプロセス内に保持して接続終了時に破棄する。録画・保存は行わない。接続の役割、期限、メディア経路は [仮想モニター仕様](monitor.md) にまとめています。
- [視聴controller](../src/monitor/monitorView.ts) は接続、表示先、配置mode、音声と計測を所有し、独立したDOM panelを作りません。[共通media command](../src/monitor/monitorCommands.ts) を目的別viewへ組み込みます。一枚の [映像面](../src/monitor/monitorObject.ts) は位置・向き・大きさをワールド座標に保持し、元の縦横比で描きます。映像を失うと面に状態を表示します。配置編集ではマウスロックと探索移動を止め、ドラッグを映像面へ渡します。
- Closeは表示経路だけを閉じ、共有の切断、track停止、File解放とは分けます。ワールド交換では同じ視聴controllerと受信メディアを新sceneへrebindし、音響の下流providerを交換します。映画館で選んだローカルFileと再開位置は同じdocumentに保持し、退出時に古い映画館のdecoder・音響Contextを破棄します。再訪時は利用者の再生操作から再生成します。「上映素材を閉じる」は保持した素材も解放します。[媒体・資源の寿命](monitor.md)
- 住戸のテレビは同じ映像テクスチャを壁の固定画面に描く。表示先と音の出力方式は別に選べる。5.1ch出力では、受信したチャンネルを音声の数に応じて割り当て、住戸内のスピーカーの位置から頭部伝達関数で定位させる。 [テレビとスピーカーの配置](../src/coast/world/residence/residenceTheater.ts) · [ITU-R BS.775-4](https://www.itu.int/rec/R-REC-BS.775-4-202212-I/en) · [Web Audioのチャンネル順序](https://www.w3.org/TR/webaudio/#ChannelOrdering)
- [モニターのVR入力](../src/monitor/monitorXR.ts) は探索と同じXR rigを使う。コントローラーのグリップと手の関節座標によるピンチを扱う。追跡を失うと掴みを解除し、その時点の姿勢に固定する。 [W3C WebXR Hand Input](https://www.w3.org/TR/webxr-hand-input-1/)
- [モニター音声](../src/monitor/monitorAudio.ts) は受信音声専用のWeb Audioコンテキストを持つ。音量と受信音声のオン・オフを滑らかに変更し、頭部固定ステレオとHRTFによる定位・距離減衰・指向性を切り替える。映像要素はミュートし、Web Audioに再生を集約する。描画品質の変更は配信接続と利用者の音量を変えない。ワールドが音の伝搬を提供する場合は、その品質契約で経路数などを選ぶ。

## 地形と移動

- [地形メッシュ](../src/coast/world/coastSurface.ts)は各頂点で最寄りの道と路肩の勾配を一度求め、高さと踏み跡に共有する。[地形計算](../src/coast/terrain.ts)では、線分までの差の一成分だけで勾配の合成範囲を超える候補を除き、残りは従来の距離と重みで合成する。尾根の索引は半径の1.25倍までを登録し、寄与の判定に使う1.21倍の範囲を余裕をもって含める。候補の加算順と接地用の高さ計算は維持する。
- [海岸の植生](../src/coast/world/coastVegetation.ts)は、タイル追加後に各タイルとその子のローカル変換を固定する。初回は非表示の詳細度も含めて全配置を計算し、植生全体のワールド行列が変わったときとタイル追加時に更新する。個別の位置照会で一部だけが別の座標系に更新された場合も、次の描画で全体をそろえる。詳細度は表示の切り替え、風は頂点シェーダーで表現する。独立して動く物体はこの階層の外に置く。
- [CoastWorld](../src/coast/CoastWorld.ts) と [CoastControls](../src/coast/CoastControls.ts) は、[地形、散策路、沢の水位](../src/coast/terrain.ts) を共有する。道の縦断勾配を滑らかにつなぎ、周囲の地面に応じて横断勾配を付ける。西の岩棚、東の潮棚、林内の分岐と沢は、地形と [岩・シダの配置](../src/coast/world/coastLandmarks.ts) を合わせて組む。素材は [景観素材のクレジット](../public/coast-materials/ATTRIBUTION.md) を参照。
- 地上の登坂判定に引っかかったときは横方向の移動を試す。急な下りとジャンプは重力で接地させる。遊泳と潜水は海・沢・湖の水位を参照し、潜水時に水底への進入を止める。水底が浅くなると浮上し、岸で接地する。水中の視界は深さで減衰し、水面の裏側と水底に届く光を描く。
- 地上の `C` と共通UIの「探索視点の高さ」は、足元の支持面を保って仮想の眼高を切り替えます。空間不足・非接地・飛行・遊泳などの可否はControlsが判定します。XRでは仮想眼高の差分をrigへ加え、元の頭部追跡を変えません。座席への着地は目的地の眼高を使い、reference resetは移動先変更と区別します。[視点と入力](worlds.md#共通座標ナビゲーション契約)
- 密林の高所から峠、湖の周回路、稜線へつながる。[朱の参道](../src/coast/world/coastInariTrail.ts) は湖の周回路から分かれ、地形の二つの歩行路に沿って石段と鳥居を置く。山の鞍部と樹冠の高さを調整し、南東から楼門や前庭、石段の入口に日が入る。小社からの下り道は稜線への道に合流する。路肩の地形、ベンチと屋外休憩所の座標、視界を空ける範囲を地形定義に持つ。[休憩所](../src/coast/world/coastRestAreas.ts) は地形に合わせて木製ベンチと低い石の縁を置く。
- [2階展望デッキ](../src/coast/world/overlook/overlookUpperDeck.ts) は東側の階段と踊り場をパビリオンの屋外デッキにつなぐ。階段の滑らかな歩行面と各踊り場の高さを共有し、手すりの位置で歩行を止める。ファストトラベルで選んだ着地点にも同じ高さを適用する。1階はテラスの縁、建物、望遠鏡に沿って歩行を制限する。夜は石の縁と段鼻の灯りが足元を照らす。展望台の高品質設定では、石材の凹凸と床に接する部分の影、手すりに反射する夜空の光、斜面の植生と露岩を描き分ける。夜の街路には道路面と周囲への光の広がりを加える。各ワールドのベンチは通り抜けられる。

- 飛行時の衝突はカメラ中心の高さと余裕半径をワールドへ渡し、移動経路のXYZを標本化して最後に安全だった位置を保持する。展望台の亭は主外殻・段違い屋根・ドームの寸法を描画と共有し、屋根上の空間まで平面境界で塞がない。XRでは追跡された頭部の位置も移動判定へ渡す。物理的な頭部移動を固定する処理ではない。 [ナビゲーション契約](worlds.md#共通座標ナビゲーション契約) · [亭の共通形状](../src/coast/world/overlook/overlookPavilionPlan.ts)

## 景観と描画

- 丘陵展望台は標高データに展望デッキの擁壁と、その外側に落ちる斜面を接続する。手前の街区から約15 km先の都心へ向けて建物を段階的に高くし、西・東・さらに奥へ複数の高層街区を広げる。高層棟と周囲の低・中層街区は同じ基準位置を使う。既存の街路沿いの建物から向きと間隔を求め、遠方の低・中層街区を補う。幹線と高層棟の敷地を空け、延伸先でも車体・前照灯・尾灯を道路の高さと線形に合わせる。 [街区の基準位置](../src/coast/world/overlook/overlookDistricts.ts) · [高層業務街区](../src/coast/world/overlook/overlookSkyline.ts) · [幹線交通](../src/coast/world/overlook/overlookTraffic.ts) · [地理データの出典](../public/coast-overlook/ATTRIBUTION.md)
- 展望台の道路は純粋な[共通plan](../src/coast/world/overlook/overlookCorridorPlan.ts)でXZ・縦断・station・坑口を確定し、実地面の三角形を切る[earthworks](../src/coast/world/overlook/overlookEarthworks.ts)、路面、閉鎖slab・覆工、交通を生成する。設計標高と描画地盤を分け、造成後の合成支持面を展望台の橋脚・都市・局所接地へ渡す。住戸の共有地勢には道路工事前の面を保持する。 [道路と地形の設計](overlook/road-terrain-design.md)
- 展望台の舗装は、石fieldの連続bedと従来高さを保つ非石backingを分け、既存cap/foundationへ支持をつなぐ。亭の本体・翼・入口柱と敷居は共通planの実footprintでbearingを生成し、床高さ・足音材区分と亭の描画/飛行volumeを保つ。 [床の断面](worlds.md#舗装と建物の支持断面)
- 展望台の局所接地は、表示地形が返すFloat32三角形補間を斜面の植物・岩と鳥/虫の音源へ渡す。個体の基部だけを支持検査し、補正は個体全体のY移動に限定する。音源支持と道路伝搬の地形入力を分け、都市や住戸の高さAPIを暗黙に置換しない。 [接地の契約](worlds.md#表示地形と局所接地)
- [空と大気](../src/coast/world/coastAtmosphere.ts) は太陽光の色、空の散乱、距離霞を計算する。昼と夜の切替を空、環境光、距離霞、各ワールドの描画に反映する。入り江と山道の海・湖は、両品質で同じ空と光源を反射に使う。[湖面](../src/coast/world/coastUplandLake.ts) は地形の浅瀬を参照する。高品質の通常画面では海岸と湖の反射画像を既存の間隔で更新し、XRでは実際に描く眼ごとの反射画像を使う。丘陵展望台では、夜間に街灯と窓、デッキの照明が点く。
- [入り江の星空](../src/coast/world/coastMilkyWay.ts) は天の川の星の密集と暗黒帯を手続き生成する。空の方角に固定して星と銀河の帯を描き、地平線近くと月の周囲では弱める。軽量と高品質で同じ星の配置を使う。[天の川の暗黒帯の解説](https://science.nasa.gov/solar-system/skywatching/night-sky-network/augusts-night-sky-notes-the-great-rift/)
- 通常の起動時は「軽量」、PCVR用の `vr=pc` は「高品質」。[照明](../src/coast/world/coastLighting.ts) は広域の影と林の間接光を共有する。高品質では視点近くを追従する影、地表の凹凸、近くの植生の詳細と内部解像度を追加する。軽量の広域影は視点が別の場所へ移るまで再利用する。
- [XR描画設定](../src/xr/ImmersiveRenderQuality.ts)は、両品質でframebuffer倍率1を使い、runtimeの推奨寸法を維持する。通常画面のDPRによる内部解像度とは独立している。[session開始処理](../src/xr/ImmersiveSession.ts)でlayer生成前に設定し、managerが初期化中・表示中の場合は倍率変更を拒否する。
- XRのfoveationは軽量・高品質とも最小値0を要求し、軽量だけに周辺解像度の追加低下を要求しない。ワールドの品質別の影・素材・反射予算とは独立した設定である。品質切替では対応layerへ0を送り、実行中のsessionやlayerを再生成しない。再入場時も0を要求する。[Three.js r184の設定処理](https://github.com/mrdoob/three.js/blob/r184/src/renderers/webxr/WebXRManager.js#L849-L869)はbase/projection両方式へ値を渡すが、[WebXR Device API §11.2](https://www.w3.org/TR/2026/CRD-webxr-20261204/#dom-xrwebgllayer-fixedfoveation)と[Layers API §3.5](https://www.w3.org/TR/2026/WD-webxrlayers-1-20261204/#dom-xrprojectionlayer-fixedfoveation)では0の解釈はruntime依存であり、未対応時は読戻しがnull、設定はno-opとなる。要求値を全機器での完全解像度の保証へ置き換えず、[設定の検証と実表示・負荷の範囲](verification.md)を区別する。
- [海面](../src/coast/world/coastOcean.ts) は海底の深さを使い、浅瀬で波が盛り上がる位置と崩れた泡を計算する。[波の周期](../src/coast/world/coastSwell.ts) を [CoastAudio](../src/coast/CoastAudio.ts) と共有し、砕波音の位置と強さを寄せ引きに合わせる。
- 入江の滝は岩に沿った流路と着水地点を地形から求める。飛沫の虹は観察者から水滴へ向かう方向を対日点から測り、外側の赤約42°から内側の紫約40°の帯を描く。日が当たる飛沫だけに出て、地形が太陽を遮る箇所は抑える。 [滝の描画](../src/coast/world/coastWaterfall.ts) · [飛沫の虹](../src/coast/world/coastSprayRainbow.ts) · [WMOの主虹](https://cloudatlas.wmo.int/en/primary-rainbow.html)

### 実眼反射の描画と所有

[PlanarReflectionPass](../src/coast/world/PlanarReflectionPass.ts) は海・高地湖・湖畔の水面、アトリウムの床、住戸の窓・鏡・床で使うXRの平面反射を所有する。rigの統合カメラではなく、実際の物体描画に渡される眼のworld/projection行列から鏡映カメラとtexture行列を作り、各眼の画像をその眼の描画直前に結び直す。住戸の[近接陰影](../src/coast/world/residence/residenceScreenOcclusion.ts)も眼別のdepth/imageとview/projectionを組にする。面ごとの対象・画像寸法・近似は[ワールド仕様](worlds.md#実眼反射と近接陰影)に集約する。

[CoastAppの主描画callback](../src/coast/CoastApp.ts)は冒頭で `beginRendererCaptureFrame` を一度呼び、rendererごとの連番を進める。高品質では同じcallback・眼・pose・projection・反射面・revisionのcaptureを再利用し、多passでも画像と行列を結び直す。`XRFrame` のobject identityや固定した経過時刻を描画境界の代わりにしない。

軽量の湖畔水面・アトリウム床・住戸の窓と鏡は、consumerが眼別の最終capture姿勢・時刻と内容revisionから更新を判断する。`PlanarReflectionRefreshState` は実際に更新した時だけ基準を進め、細かい移動を観測するたびに基準を戻さない。

住戸の軽量は滑らかな移動の最短更新間隔を持ち、主callbackごとに固定した同じ時刻で両眼を判断・記録する。面・眼ごとの前回可視callbackから新しい表示を判定し、急な移動・旋回と共に通常の最短間隔を待たずに再取得する。具体値と時間的な近似は[ワールド仕様](worlds.md#実眼反射と近接陰影)に置く。

`PlanarReflectionPass` は再利用中も撮影時のtexture行列と画像を一組で返し、新しい眼姿勢の行列を古い画像へ組み合わせない。実際の眼camera、反射面の正面側にある有限な視点、projection・反射面・寸法・品質mode・内容revision・XR sessionの一致を確認し、sessionが変われば同じ眼cameraを再利用していても初回に再描画する。context喪失・復元ではtargetを破棄して作り直す。

内容revisionは主callback番号や経過秒とは分ける。住戸の照明・上映灯・戸・カーテン・障子、アトリウムの照明・時間帯、湖畔の空・光源設定がそれぞれの経路で無効化する。住戸は主描画で影が更新された次のcallbackにも両眼を更新する。任意の材質・動画の直接変更や非同期texture完了を一律に検出する仕組みではないため、新たな状態変更を加える場合は対応する無効化と初回読込の出力を確認する。

consumerは主描画でscene行列が確定済みであることを明示して重複更新を省き、非表示の子孫は走査しない。景観の対象を減らすLODやcullingとは別の処理である。

通常画面とXRの色出力はrendererの設定を共有する。[Three.js r184のprogram選択](https://github.com/mrdoob/three.js/blob/r184/src/renderers/WebGLRenderer.js#L2334-L2351)はXR targetにも出力色空間とtone mappingを適用し、[XR target生成](https://github.com/mrdoob/three.js/blob/r184/src/renderers/webxr/WebXRManager.js#L445-L504)はrendererの出力色空間を引き継ぐ。一般の線形offscreen targetとXR提示targetを同一視せず、比較条件と直接出力は[軽量描画比較](verification.md#通常画面とxrの軽量描画比較)で確認する。

captureの生成側がtarget、context listener、再帰guardと一時状態を所有する。finallyで所有するviewport・scissor・depth mask・XR・shadow・visibility・scene hooksを戻し、描画失敗は再throwして当該描画ライフサイクルを終了する。Three内部のrender stackまで復旧して次frameへ継続できるとは保証しない。資源の世代、通常画面への復帰、実GPUのbindingと復元対照は[検証ガイド](verification.md#実眼反射と近接陰影の直接検証)で扱う。

### VRの周辺減光の所有

[CoastXR](../src/coast/CoastXR.ts) は人工並進の判定と減光の寿命を持ち、[ImmersivePreferences](../src/xr/ImmersivePreferences.ts) の `vignette` を読みます。通常画面とXRは共通コマンド `xr.comfort.vignette` を使い、設定の変更で画面側に副本を作りません。[ImmersiveVignette](../src/xr/ImmersiveVignette.ts) はsceneに置くfullscreen triangle、強度の指数追従、眼別uniformとGPU資源を所有し、再配置・追跡喪失・メニュー・セッション終了ではCoastXRからresetし、破棄時にgeometryとmaterialを解放します。発動条件と設計値は[ワールド仕様](worlds.md#vrの移動時のビネット)を正本とします。

各眼の `projectionMatrixInverse` でpixelの視線を復元し、頭の正面をその眼のview座標へ変換して比較します。非対称投影や傾いた眼でも、ランタイムの投影行列を置換せず同じ頭方向の角度を使います。物体はrenderOrder 9000、depth test/writeなし、raycastなしです。既存の反射・陰影captureはpresentation meshを非表示にして除外します。加えて実眼・XR描画先・有効なXR・override materialなしを描画時に検査し、不一致ならdraw rangeを0にして頂点・三角形を送らず画素を変えません。このguardだけで描画APIの呼出し数が0になるとは扱いません。設定オフ・reset時は非表示かつdraw range 0で呼出しを止め、中央透明のshaderを入力対象やシーンの遮蔽物として扱いません。

## 都心の70階住戸

窓のある居間・個室は室内の壁スイッチでカーテンを動かす。部屋の内側から近づいたときに操作でき、バルコニー引戸の近くでは距離で操作対象を選ぶ。布のひだに沿った長さを保ちながらレール方向の幅を変え、動いている間は窓の反射と影の更新を要求する。 [カーテン](../src/coast/world/residence/residenceCurtains.ts)

- 図面の P1 を基準に、東を `x`、北を `-z`、70階の仕上げ床を `y=0` とし、単位をメートルにそろえる。部屋、壁、開口、手すりを描画と歩行判定で共有する。室内家具の外形は間接光の遮蔽に使い、歩行では通り抜けられる。主寝室の引戸は開き量を描画と音響に渡し、人が敷居を通れる幅まで開いてから通行できる。 [設計図 PDF](residence/residence-70f-drawings.pdf) · [平面](../src/coast/world/residence/residencePlan.ts) · [歩行判定](../src/coast/world/residence/residenceNavigation.ts)
- 街路面は `y=-246`。南窓から大通り沿いの屋上と約277 m南の交差点を見下ろす。南北幹線を住戸の塔の東に通し、横断街路と沿道への出入りを担う街路をつなぐ。車道・歩道・走行経路と敷地は同じ道路網から決める。幹線を街区の外へ延ばし、車道とその先の見通しに建物や基壇が重ならないことを描画形状で確認する。夜は走行中の車両の灯りが舗装を照らす。 [基本設計](residence/residence-70f-design.md#街区と視線) · [高さ](../src/coast/world/residence/residenceFloor.ts) · [都市の描画](../src/coast/world/residence/residenceCity.ts)
- 夜の街は建物の用途、部屋、ロビーに応じて窓の点灯と色を変える。住戸から見える遠方の高層棟は、窓が画面上の1画素より小さくなる距離で、まとまりのある小さな窓明かりに移行する。 [近景の外壁](../src/coast/world/residence/residenceCityMaterials.ts) · [遠景の高層棟](../src/coast/world/overlook/overlookCity.ts)
- 住戸周辺のビルも、画面に投影された窓の大きさに合わせて個別の窓明かりを数室のまとまりへ連続的に移行させる。小さい窓の点灯が画素の境界を横切る際の明滅を減らし、遠くでの平均の明るさを保つ。 [近景の窓明かり](../src/coast/world/residence/residenceCityMaterials.ts)
- 室内はオークや漆喰、織物の実寸の色・凹凸・粗さを使う。窓からの日射、間接光、夜の照明を組み合わせる。高品質では家具の実形状から床際の影を作る。通常画面では視点に応じて窓・鏡の反射を描き、高品質では室内の深度を使った近接陰影と、床材の粗さに応じた平面反射も加える。XRの高品質も実眼ごとの反射と深度画像を使い、軽量では追加の反射・近接陰影を使わない。 [室内照明](../src/coast/world/residence/residenceLighting.ts) · [反射](../src/coast/world/residence/residenceReflections.ts) · [内装材の出典](../public/residence-materials/ATTRIBUTION.md)
- 生成した交通音を南と東の街路に分散する。壁や扉を通る音と開口を回る音の低域・高域の強さを別々に見積もり、到来方向と室内の反射へ反映する。室内の反射は部屋の寸法に合わせ、扉を開けると接続先の残響を滑らかに混ぜる。歩行音には室内履きの柔らかな接地音と擦れを加え、床材ごとに音を変える。閉じた建具の係数はこの住戸モデル向けの推定値。 [住戸の音響](../src/coast/world/residence/residenceAudio.ts) · [開口の伝搬に関する実測・解析](https://gakui.dl.itc.u-tokyo.ac.jp/cgi-bin/gazo.cgi?no=124544) · [動的開口の研究](https://arxiv.org/abs/2107.11548) · [録音の出典](../public/coast-overlook/ATTRIBUTION.md)

- 住戸の局所天井と水勾配は描画と移動が同じ面を使う。同階の隣接棟部は全室・バルコニー・共用廊下と昇降機の有限壁を除いたvolumeだけを既存外皮batchへ補う。反射・近接陰影・影はcontext喪失時に所有画像の世代を退役し、復元時は主カメラの影から再生成する。[編集入口と近似の範囲](residence/residence-70f-design.md#編集と再検証の入口)
- 住戸の環境音とTV/浮遊モニターは共通の室・有限壁・実戸板・開口経路を使う。共有モニターはcontext、入力source、利用者音量、配信寿命を所有し、住戸の同期providerはその下流の伝搬と7種類の室内応答を所有する。[音の経路と所有境界](residence/residence-70f-design.md#音の経路と近似)

- 住戸から見える遠方の旅客機は展望台と機体・灯火の描画を共有する。住戸の機体は南と東に通過経路を持ち、都市の地形を反転する変換から独立した座標に置く。機体は視覚だけで表現する。 [航空機の描画](../src/coast/world/overlook/overlookAirTraffic.ts) · [衝突防止灯の資料](https://www.govinfo.gov/content/pkg/CFR-2025-title14-vol1/xhtml/CFR-2025-title14-vol1-sec25-1401.html)

## 映画館シアター

- 側壁・後壁・天井の可視48台は、音響中心と`aim`から筐体、放射面、取付板と支持材を組み立てる。飛行時の接触も同じ向き付き箱を使い、描画の丸みは箱内へ収める。天井の取付座は中央の屋根面へ接続し、コファーを避ける。 [形と接触の基準](../src/coast/world/cinema/cinemaSpeakerGeometry.ts) · [機器の描画](../src/coast/world/cinema/cinemaSpeakerEquipment.ts) · [寸法・支持・再生成](cinema/cinema-speaker-mounts.md)
- 平面吸音パネルの模様は、単位boxの各面へinstanceの実寸と周期を一度適用し、samplerのrepeatを1にする。色とbumpで同じ座標を使い、室内照明のshader hookと合成する。丸い座席や筐体はこのunit box専用の写像へ含めない。 [平面の実寸UV](../src/coast/world/cinema/cinemaMetricUv.ts) · [材の周期と振幅](../src/coast/world/cinema/cinemaFinishes.ts) · [原理と適用条件](learning/modeling-materials.md#面の寸法と模様の周期を結び付ける)
- 丸角のクッションは形とnormalを実寸へ焼き、6面chartの平坦部と円弧に距離を割り当てる。名目の糸pitchは0.5mmで、球角では局所尺度の近似が残る。座席のrepeat1は独立したtexture変換に持たせ、同じ画像Sourceを使う垂幕の既存repeatを変えない。壁の不透明な孔模様は512pxで面積samplingし、スピーカー前板の透過coverageとは分ける。 [張地の写像](../src/coast/world/cinema/cinemaUpholsteryGeometry.ts) · [曲面の適用限界](learning/modeling-materials.md#丸い張地のchartと繊維の尺度)
- 上部4か所の還気口は、コファーの実切欠き、ライナー、空間、側壁を貫通するダクトと屋根への支持を共通定義から作る。環境音の出口は可視口のY21.62mを共有する。上映スピーカーの位置・照準は変えず、ダクト内伝搬や風量を再現するモデルとは分ける。 [還気口と断面図](cinema/cinema-ventilation.md) · [共通定義](../src/coast/world/cinema/cinemaVentilation.ts)
- 幕面を `z=0`、客席方向を正とする。室内40 × 57 × 22 m、幕の幅30 m、高さ16.875 m、中心高9.8 m。段床・座席・扉と、照明の受光面・音響の経路は配置データを共有する。588席のうち8席が同伴席で、車いすスペース8か所を含む収容人数は596。座席は[家具の身体透過方針](worlds.md#家具と身体移動)に従い、背もたれを障害物・身体の支持面に使わない。縦通路では各列の段を歩行用の支持面でつなぐ。車いす席の前後では、前列の頭上に幕の下端が見えるよう段数を増やし、横通路から扉までは同じ高さを通す。 [平面と断面 PDF](cinema/cinema-floor-plan.pdf) · [配置](../src/coast/world/cinema/cinemaLayout.ts) · [歩行判定](../src/coast/world/cinema/cinemaNavigation.ts)
- 受信した映像を元の縦横比のまま幕に投影し、幕を色が場所ごとに変わる拡散面として扱う。幕の各区画から床・壁・天井・座席へ届く光は、受光点の距離と向きから求める。座席の前面と上端は別に計算し、壁のリブと手すりには面の向きに応じた弱い反射を加える。軽量は16×7区画と受光面ごとに4×5点で毎秒最大15回、高品質は32×14区画と7×9点で最大30回更新し、座席の遮蔽と幕への位置別の戻り光も計算する。 [照明](../src/coast/world/cinema/cinemaLighting.ts) · [光の伝達](../src/coast/world/cinema/cinemaLightTransport.ts) · [面光源の放射計算](https://pbr-book.org/4ed/Radiometry%2C_Spectra%2C_and_Color/Working_with_Radiometric_Integrals)
- 入場時は壁上部の間接灯を起点に壁面を照らし、暗転中は段鼻・壁下の足元灯と出口誘導灯が点灯する。非常点検では映写を停止し、扉上の灯具から出入口と通路を白く照らす。露出は固定し、明るさの履歴は入退場時の照明切替に使う。技術設計PDFの光の分布図と受光点数は初版の記録で、現行の設定は実装に記載する。 [灯具の位置](../src/coast/world/cinema/cinemaFixtureLighting.ts) · [光と音の技術設計 PDF・第3–4ページ](cinema/cinema-light-sound-design.pdf) · [実館の迷光とコントラストの研究](https://journal.smpte.org/periodicals/SMPTE%20Motion%20Imaging%20Journal/125/4/17/)
- 上映の暗転後、共有映像を隠して試映も停止すると、幕から場内へ届く光は途切れる。段鼻と壁下の灯具は遮光された足元の範囲を照らし、出口表示は発光を続ける。天井や離れた客席の照明は、点灯中の場内灯と再生中の映像から求める。幕面に残る迷光は安全照明を残す映像測定環境を参考にした設計上の近似値とする。 [室内と幕の描画](../src/coast/world/cinema/cinemaLightShaders.ts) · [DCI 試験計画 §7.1](https://ctp.dcimovies.com/5a469c66c7393136f99eb06c7039e10cfea457e3/ctp.html)
- 共有音から直接音、幕の透過、鏡像法の反射、帯域別の後期残響を合成する。直接音には座席までの距離に応じたゲインを使い、反射に経路差の遅れを加える。高品質は頭部伝達関数と最大12本、軽量は等電力パンと最大4本の初期反射を使う。足音、空調、試聴の音声は共有音と独立する。 [音響](../src/coast/world/cinema/cinemaPlayback.ts) · [光と音の技術設計 PDF](cinema/cinema-light-sound-design.pdf)
- 本編と内蔵試映の57出力は、担当群と隣接台へ連続に配分した信号を、各台の伝搬と耳への応答へ渡す。校正後の空間係数と作品のdBを分離し、全144tapのHRIR、帯域別の伝搬FIRと分割畳み込みを使う。既存共有音の固定feedフィルターと、57出力の有限幕を通る経路別処理は適用単位が異なる。方式と方向範囲、処理負荷、開発検証は[上映音響設計](cinema/cinema-sound-design.md)、対象版の証拠と限界は[検証記録](cinema/cinema-reevaluation-verification.md)を参照する。
- 清掃・非常点検では現行の投影と共有音の出力を一時停止する。出口扉・表示灯は閉じた館内景観として保ち、館外への移動はファストトラベルで行う。実施設計に必要な屋外避難・廊下以降の設備は、基本設計PDFに建物側の条件として記録した。
- 同じシアター内で座席を変えると、デスクトップとWebXRで全画面を短時間暗くして着地点を変える。WebXRは座位と頭の向きを追跡し、スクリーンの投影を停止した状態で入っても停止を維持する。 [座席移動](../src/coast/world/cinema/cinemaSeatTransition.ts)

### 幕の裏面と縁

正面の投影面は既存の幅30 m・高さ16.875 m・`z = 0`を保つ。その直後に閉じた薄膜形状を置き、静止した頭部追跡で裏へ回った場合も、裏面と四周の断面が不透明に見えるようにする。制作上の寸法仮定は厚さ1.2 mm、正面投影面から薄膜前面まで0.5 mm、背面は`z = −1.7 mm`。開口より幅・高さを各2 mm大きくし、既存枠へ四周1 mmずつ差し込む。寸法は`CINEMA_SCREEN`から生成し、実枠との重なりと前後・四辺のrayで照合する。製造品の構造・耐力を再現した寸法ではない。

裏と縁は既存の非発光・不透明な低反射材（色0x101114、roughness 0.97）を場内照明で受光させる。専用の閉Box geometryは36 indexを保ち、正面投影面と重なる+Z capの6 indexだけを非表示材のgroupへ分離する。裏と四周の30 indexは一つの可視groupとして描き、通常の追加drawは1回とする。物理volumeとRaycasterは非表示groupを含む閉形状を参照する。共有Box geometry・matte材・正面投影shaderは変更せず、depth test/writeとLessEqual判定を維持する。薄膜の描画順は−1、正面投影面は既存の0とするが、深度のfloat誤差を描画順だけで解決する設計にはしない。正面動画shader、投影面の位置、音響上の幕交差判定と穿孔による帯域近似は変更しない。この薄膜は光学的な裏面表現であり、新たな遮音板や二枚目の音響境界を意味しない。孔の微細形状・裏側の局所透光は解像しない。専用geometry・非表示材と既存の共有matte材はauditoriumの所有で一度だけ解放する。静止1:1頭部追跡を制限して裏面を隠すことはしない。

### 床の表面

座席段床と通路のカーペットは、既存の形・UV密度3.4周期/m・128px・seed・材参照と所有を保つ。tileは約294.1mm、1texelは約2.30mmで、tile自体の反復は残る。従来の位相がそろった正弦2項を除き、同じseedからの188〜208未満の細粒変動を使う。float値の理論期待平均は198であり、8bit切り捨て後の期待平均は197.5、有限tileの実byte平均は197.501831（旧197.502747）、実範囲は188–207だった。近接の細粒と遠方の平均化を表す光学近似で、実製品の織り・厚さを再現したデータではない。

roughness 0.98、既存colorとbumpの画像共有、HighのbumpScale 0.018/0.020、Lightの切替を維持する。新しいtexture・GPU処理やanisotropy増加は加えない。理論的なheightmap変動の上限は約1.41/1.57mmで、実byte範囲からの変動は約1.34/1.49mmだった。これは描画上の高さ差で、実カーペットの厚さ・性能・音響吸音率ではない。床の音響材係数やseat/tread伝搬近似は変更しない。垂幕・座席・壁材の画像はこの変更へ混ぜない。

[幕の実形状](../src/coast/world/cinema/cinemaScreenSurface.ts) · [周囲との接続](../src/coast/world/cinema/cinemaAuditorium.ts) · [床材の生成](../src/coast/world/cinema/cinemaFinishes.ts) · [対象版と実出力](cinema/cinema-reevaluation-verification.md)

## 音響

- 音響は明示操作で開始する。[海岸の発音点](../src/coast/coastShore.ts) は海につながる浅瀬と陸の境界から求め、波が打つ方向へ動かす。再生中の発音点はクロスフェードで入れ替える。[伝播の計算](../src/coast/coastAcoustics.ts) は岩壁による遮蔽と短い反射、開口を経由する到達音を扱う。[足音と水音](../src/coast/CoastFoley.ts) は移動・潜水と地表の材質から選ぶ。カメラが潜ると、水中にいる深さに応じてミックスの高域を下げる。
- [住戸と映画館の足音](../src/coast/world/residence/residenceAudioSamples.ts) は、靴底が沈む低い接地音と、体重が前へ移るときの短い擦れを帯域の異なるノイズから合成する。石やタイルは擦れの輪郭が残り、木床は落ち着いた音、絨毯はさらにこもった音になる。映画館では足元の位置から絨毯と段鼻を判定し、一歩ごとに移動距離と0.48秒以上の間隔を取る。 [映画館の発音処理](../src/coast/world/cinema/cinemaAmbience.ts)
- [丘陵展望台の音響](../src/coast/world/overlook/overlookAudio.ts) は、道路8路の露出部8声と実孔14声を区別し、区間の源長を保存して合成する。坑内の道のりと孔から耳までを一度だけ距離則へ入れ、外部の地形遮蔽とHRTFを適用する。露出部の幅を重心へ縮約する近似、同じPCMの時間/再生率差、坑内反射の未モデル化を区別する。鳥・虫の支持面と道路音の発生位置は [道路と地形の設計](overlook/road-terrain-design.md#道路音の到来と範囲) を参照する。 [録音の出典](../public/coast-overlook/ATTRIBUTION.md)
- 丘陵展望台の足音は、描画と共用する[舗装区画](../src/coast/world/overlook/overlookDeck.ts)と[階段・上階の接地形状](../src/coast/world/overlook/overlookUpperDeck.ts)からデッキ、階段、外周の石畳を判定し、足元の左右に交互に定位させる。探索の歩行音にはナビゲーションの座標と接地状態を渡し、聴取位置と向きには描画時の視点を使う。 [フレーム処理](../src/coast/CoastApp.ts)
- `CoastApp` は描画と音響に同じ時間帯を渡す。自然景観では昼の鳥声と夜の虫声をなじませ、丘陵展望台と住戸の夜は交通の発音量を下げる。静穏な昼と弱い夜間逆転層を想定し、伝搬経路の曲がり方を地形遮蔽に反映する。遠方の低域を補正し、近くの波や落水、潜水時の処理は各音源の位置と水深に従う。[大気による吸収と屈折の資料](https://www.fhwa.dot.gov/ENVIRonment/noise/noise_barriers/design_construction/design/design03.cfm)
- [落水](../src/coast/world/coastWaterfall.ts) は水の加速と岩に沿った流れを描く。泡と霧の起点は海・湖ごとの水位に合わせ、音響は描画と同じ着水点を参照する。
- [鳥](../src/coast/world/coastBirdLife.ts) が種類・個体・鳴いた位置を音響へ渡す。表示距離の外にいる鳥や、林と尾根に置いた止まり場からも、[鳥種ごとの減衰距離](../src/coast/coastBirdCue.ts)に応じて声を届ける。音響は生成した鳥声を選び、飛行中は再生中の音源を動かす。距離による到達時間と地形による遮蔽を適用する。 [録音のクレジット](../public/coast-audio/ATTRIBUTION.md)

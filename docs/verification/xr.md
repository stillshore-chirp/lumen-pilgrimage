# XRの動きと表示の継続

[検証の入口と選択表](../verification.md#ゲートの選び方)

## 確認項目

### VR全体の時間変化と点灯時の出力

メニュー面の安定性と、ワールド全体のVR映像のちらつき・振動は別の検証対象です。固定視点の画素一致だけでは、頭を動かしたときのcamera更新や描画時間を確認できません。所有者の個人ブラウザーを使わず、専用のブラウザーと合成入力を使い、GPU・native XR・重いCPU検査は同時実行しません。

[`xr-visual-motion-profile.mjs`](../../scripts/xr-visual-motion-profile.mjs) は住戸・映画館・アトリウムで連続6DoFの頭部移動を与えます。既定は片眼2064×2272、60 warmup・60計測・12整合性確認frameです。通常のworld時刻を進め、CPUのupdate/prepare/main/mirror/tailと、重ならない非同期GPU timerを記録します。計測中はreadPixels・gl.finish・画面取得・全scene走査を行いません。別区間でrig×XRView、左右眼の間隔・viewport、実GPUのview/projection uniformを照合します。品質とミラー有無は一条件ずつ比較し、必要なときだけ時刻固定を追加します。

```powershell
$env:COAST_CHROME_CHANNEL = 'chrome'
$env:XR_MOTION_QUALITIES = 'light' # highも同じ入力で比較
$env:XR_MOTION_MIRRORS = 'on' # offでcopyの追加負荷を分離
$env:XR_MOTION_WORLD = 'residence' # cinema/atriumも選択可能
node --experimental-transform-types scripts/xr-visual-motion-profile.mjs
```

manifestはharnessとruntimeの入力hash、元bundleと観測挿入後のhash、GPU timerの有効性・disjoint・shader準備、時間統計を分けます。標準の対称投影fixtureとdesktopの合成RAFであり、native compositor・reprojection・HMDの実刷新間隔は測りません。72/90Hzの時間予算は比較シナリオであり、実HMDのfpsや症状の解消と同一視しません。

[`xr-visual-frame-probe.mjs`](../../scripts/xr-visual-frame-probe.mjs) は映画館の固定時刻・視点・品質・照明で、両眼の実framebufferと左眼PCミラーを比較します。`XR_VISUAL_LIGHTING=on|off|auto`、`XR_VISUAL_SOURCE=none|black|white`、`XR_VISUAL_AISLE=none|left|right`、`XR_VISUAL_HEAD_HEIGHT` を条件として記録します。120frameの行列・画素変化、足元矩形と地物に当たる疎なray、alpha、照明uniform、mirror copyとGL状態を確認します。読戻しを含むため性能測定には使いません。画面の相対輝度は実照度・HMDの光学系やパネル輝度ではありません。

アトリウムの固定出力比較では `XR_VISUAL_WORLD=atrium`、`XR_VISUAL_PLACE=concourse` と `XR_VISUAL_ATRIUM_VIEW=concourse|reverse|garden-close` を使えます。実眼の中心と向きが要求したworld姿勢へ一致することを記録し、同一条件の通常画面・両眼・PCミラーを比較します。この3視点を実歩行や全域可視性の証拠には使わず、庭側ガラスと影の更新・再利用は施設browser試験でも確認します。 `XR_VISUAL_CAPTURE_FIRST_DELTA=1`は、最初に1codeを超える変化が出た各眼の画像、変化範囲と最大8画素の前後RGBAを追加保存します。追加のGL読戻しや許容値の変更は行わず、微小な固定画素の変化と広域の提示変化を切り分けます。

`XR_MOTION_STATE_PROFILE=1` は描画と選択したGL状態取得の呼出数・CPU時間を分類します。追加のobserver費用を含むため、非計測時のprofileと区別し、CPU API時間をGPU実行時間と呼びません。アトリウムのbatch inventoryは論理頂点・index・material・instance数と重複を除いたgeometry buffer量です。総heapやGPUメモリーの測定ではありません。

既存サーバーを比較に使うときはoriginと実際のbuild rootを対で指定し、別checkoutのソースを対象版の証拠へ混ぜません。自動検証の出力は既定でローカルの非公開cacheへ置き、個人の共有画面・OS音声を素材にしません。

共有映像の光量比較では、同じgainの直近6行に通常更新とperiodic更新の両方がある時点で、draw総数と内訳を一つのbrowser turnで保存します。PNG取得後に変わる履歴を再切出しせず、保存したgain・時刻・draw serialと、取得後のallocation/readback counterを分けます。これは同条件の描画履歴であり、PNGと同一frameの計数という意味ではありません。lossy RTCの色鮮度は正規化chromaで調べ、実受信RGBと絶対色差は別に保持します。室内の色・光量・contrastの判定条件は維持します。

### 海岸構築中のVR・共有メディア継続

`monitor-browser.test.mjs` の `cooperative Coast construction` 条件は、住戸の実描画と合成WebRTCの再生から、実XRメニューで海岸へ移ります。Window RAFを保留した間も既存XR callbackで頭部姿勢と左右眼を更新し、同じsession・peer・stream・track・AudioContext/source、最終PCMと映像の進行を照合します。読取専用observerを入れた元/変更後bundleのhashを分け、factory内とfactory後の初回描画を別に測ります。250msは長い停止の回帰を検出する工学条件であり、XRの目標fpsや快適性の合格値ではありません。

切り替え時は直前の住戸描画終了から浜の最初のXRコールバック開始、主描画直前、ミラー処理後までを分けて記録します。WebGLの `bufferData` に渡した配列の長さは転送規模の目安です。構築、準備、切り替えの各区間を通した最大描画間隔に同じ250 ms上限を適用します。共有音声、両眼の間隔、入力元の同一性を最初の浜の描画まで照合します。

到着準備の所要時間と描画間隔は別に扱います。共通browser helperでは、別worldから海岸へ移る到着待ちだけを軽量25秒・高品質35秒とし、入力前の可用性・押下・同一world内の操作の期限は維持します。高品質ではcallbackごとに進めるprogram準備の総時間も含め、実際の段階進行・完了と描画継続を照合します。軽量の上記通し試験は独自の25秒期限と250ms条件を維持し、通常画面のクリックでは自動navigation barrierを到着確認と重複させません。XR終了後の再入場は通常画面1回の描画だけで完了とせず、期待world・終了数、公開entryの可視/有効・aria-busy=false・開始labelを確認します。再試行labelを準備成功とは扱いません。

生成の一致は、同じgeneratorの同期/協調実行だけで判定しません。変更前sourceの独立閉包と、全attribute/index/instance・材/GLSL・texture byte・要求/child/乱数順を比較します。部分取消では借用textureを保ち、未接続root、専用map、GLTF decodeのImageBitmapも所有者の退役時に回収することを近傍CPU試験で確認します。program準備は現在target・通常RT・全program union、KHR完了後の診断、取消/終了/lossと旧world保持を個別に検査します。 [`scene-shader-preparation.browser.test.mjs`](../../scripts/scene-shader-preparation.browser.test.mjs) は新しい実Three rendererをreference/batchごとに作り、defaultとXR相当の所有RTでprogram key集合と128×96の左右・通常RTのRGBAを厳密比較します。実drawableを再生する小batchと元Sceneを使い、reparent・独自のmaterial key省略は行いません。これはnative XRの試験ではありません。[`scene-texture-preparation.browser.test.mjs`](../../scripts/scene-texture-preparation.browser.test.mjs) は48pxの制御した実Three出力で、事前転送の有無のRGBA、初回/再描画のupload回数、共有sourceのsampler差、非ゼロUNPACKを含むstate cache復元と旧sceneの再描画を比較します。Byte上限・deferred/partial・取消・LOD読取り・全5到着点と実Controlsの対応は近傍CPU試験へ分けます。VRAM実測や非対象textureの準備成功とは扱いません。`test:monitor:browser` は両fixture計4条件と本来の共有試験をファイル間でも直列に実行します。模擬XRからnative compositorの提示周期や実機の酔い改善を保証しません。

### XR出力境界の低輝度ステップ

[`xr-visual-luminance-steps.mjs`](../../scripts/xr-visual-luminance-steps.mjs) は、0〜32のRGB8符号値と、独立したsRGB参照値からThree.js r184のOETFへ通す線形入力を分けて検査します。左右眼と同一callbackのPCミラーから1行ずつを保存し、alpha、GL error、copy範囲、前後のGL状態も照合します。保存物は細い検査列と数値で、共有映像や画面全体は収録しません。

```sh
# 各条件を直列に実行。出力先はXR_LUMINANCE_OUTPUTで分けられます。
XR_LUMINANCE_GPU=software node scripts/xr-visual-luminance-steps.mjs
XR_LUMINANCE_GPU=hardware node scripts/xr-visual-luminance-steps.mjs
```

このCLIは所有するPlaywrightページでRGBA8のbase、原点をずらした4x MSAA、projection相当の3条件を作ります。実際の `ImmersiveMirror` と色変換shader chunkを使いますが、rendererとXR sessionは制御fixtureです。アプリのThree.js renderer全体、native opaque framebuffer、compositor、HMDの黒レベルを測った結果ではありません。既知のsoftware rendererを優先分類し、明示したGPU vendor以外はunknownとして、要求したbackendの確認を不合格にします。

nativeの追加観測は、既存の許可済みセッションがある専用検証ページだけに明示的に接続します。ページ遷移前に `installLuminanceStepsOnPage(page)` を登録し、実行中の同ページで `window.xrLuminanceSteps.captureRegisteredNative()` を呼びます。すでにApp参照を公開した検証ページでは `registerApp()` による接続も可能です。App参照を持たない未計測ページへ後付けするために、再読み込みやVRの終了・再開は行いません。このhelperにセッション開始経路はありません。

native経路は一致するXR callbackを2回待ち、終了・context loss・5秒のcallback期限で解除します。この期限は同期driver呼出しの強制中断を保証しません。opaque attachmentの形式と符号化は照会せず、取得不可の理由とnullを保存します。制御fixtureの成功からnative経路の成功や、HMDの知覚上の暗さの解消を推定しません。物理機材での確認は運用確認として別に記録します。

### PCVRミラーの直接検証

`?vr=pc` のミラーは、同じXRフレームで主描画を終えた左眼をPCのcanvasへ複写します。[実装契約](../architecture.md#pcvrの通常画面へのミラー)と[観測点](../learning/vr-evaluation.md#実眼画像を複写して観測する)を確認し、通常画面から描き直した比較画像と区別します。

```sh
# CPUの寸法・状態・資源寿命
node --experimental-transform-types --test scripts/immersive-mirror.test.mjs

# ビルド後のミラー直接評価。通常は既存のXRブラウザーゲートにも含まれる。
npm run build
node --test scripts/xr-mirror.browser.test.mjs
npm run test:ui:xr:browser
```

CPU試験は既存の `test:coast`、ブラウザー試験は既存の `test:ui:xr:browser` に登録します。変更時の通常入口は `npm run check:affected -- --browser` とし、主描画・ミラー・試験fixtureの依存を含む選択理由を記録します。

ブラウザーでは、従来型の非null framebufferと投影レイヤーの左眼textureを模擬し、左右非対称な既知画像で取得元、向き、符号値、同一フレームの更新を判定します。従来型には実際の4x-MSAA renderbufferを使い、左眼viewportの原点を `(23, 31)` へずらした条件も含めます。取得・転送の失敗をJavaScript例外だけで模擬せず、GLの非throwエラーで画素が更新されない条件と区別します。CPU試験では、同一座標境界、原点を含む実確保量の上限、不完全な読取り元での停止も確認します。

主描画を追加実行せず、XR側の元画像を変えないこと、CSS寸法と内部描画寸法が異なるときの比率と余白、GL状態の復元、セッション終了・再開時の解放を確認します。証拠には対象版、ブラウザー、GPU backend、レイヤー経路、MSAA sample数、viewportとcanvas寸法、模擬条件、判定と取得画像を対応付けます。試験用の画素読戻しは観測器の処理であり、製品の毎フレーム処理には含めません。

この試験のXRレイヤーと姿勢は開発用の模擬入力です。native WebXRのopaque資源、実機のGPU・XRコンポジター、レンズ越しの像、Link転送の成立・性能は保証しません。鏡像の一致は黒い材質面などの描画不具合を修正した証拠にもなりません。描画不具合は再現した場面・品質・姿勢・観測点を固定し、別に原因と修正を確認します。

所有者の運用確認では[Windows PCVR](devices.md#windows-pcvr)で接続し、昼夜・描画品質・ワールド・頭部姿勢を記録して、HMD左眼とPCミラーの対応、VR終了後の通常画面復帰を確認します。結果はアプリ眼画像と最終表示の差を分けて記録し、未実施は実機未確認として残します。

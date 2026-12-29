# 反射と描画品質

[検証の入口と選択表](../verification.md#ゲートの選び方)

## 確認項目

### 実眼反射と近接陰影の直接検証

[共通passのCPU対照](../../scripts/planar-reflection.test.mjs)は鏡映と非対称投影、眼別target、主callback連番、同callbackでの再bind、所有状態の復元、再帰拒否、context世代とdisposeを確認する。

軽量cacheは撮影行列の保持、眼別の更新間隔と移動閾値、projection・面・寸法・内容・品質の即時更新、同じ眼cameraを使う別sessionへの再入場、住戸の次主描画後の影更新と床/AOの無効維持も確認する。

住戸の軽量は、capture処理で時計が進んでも両眼が同じcallback時刻を使うこと、通常画面と同じ4mm・quaternion内積0.999995の更新条件、静止・閾値未満の再利用、可視性の復帰による再取得を実際のconsumerを通して確認する。旧XR専用36ms待ちの記録は過去版の証拠とし、現行の待ち時間へ流用しない。

[住戸AOの対照](../../scripts/residence-screen-occlusion.test.mjs)は眼別image/depthと行列の組、元の眼cameraの非破壊、2眼置換と通常復帰を確認する。CPUの成功を実GPU bindingや画像品質の証拠へ置き換えない。

GPUの直接評価は[海岸の反射probe](../../scripts/vr-reflection-probe.mjs)、[world別probe](../../scripts/vr-world-reflection-probe.mjs)、[反射性能probe](../../scripts/vr-reflection-performance.mjs)の対象版・build入力・fixture条件へ結び付ける。主描画のreceiverからCURRENT_PROGRAMを読み、sampler unitに結ばれたnative WebGLTextureと期待する眼のThree.Textureを照合する。texture行列はGPUのfloat32値と期待値をfloat32化した値を比較する。住戸AOでは陰影imageだけでなくdepth sampler、view/projection/inverse projectionも同じ眼の組で照合する。JSのuniform値やtexture IDの違いだけではGPUへの反映を認定しない。

手動probeはリポジトリのrootから次の順で一つずつ実行する。[共通のbrowser準備](browser.md#ブラウザでの回帰テスト)を済ませ、他のGPU検証と実行窓を分ける。3本ともsourceの `chromium.launch` によりPlaywright同梱Chromiumを使う。下の準備はheadless shellも含めて導入し、インストール済みChromeへ切り替えない。

```powershell
npx playwright install chromium
npm run build
node scripts/vr-reflection-probe.mjs
node scripts/vr-world-reflection-probe.mjs
node scripts/vr-reflection-performance.mjs
```

world別probeだけは `VR_REFLECTION_WORLDS` に `upland`、`lake`、`atrium`、`residence`、`residence-mirror` をカンマ区切りで指定して対象を絞れる。PowerShellで3worldを確認する例は次のとおり。全対象を確認するときはこの変数を設定しない。

```powershell
$env:VR_REFLECTION_WORLDS = 'upland,lake,atrium'
node scripts/vr-world-reflection-probe.mjs
Remove-Item Env:VR_REFLECTION_WORLDS
```

出力は `artifacts/xr-interaction/vr-quality/` 配下に置く。海岸probeは固定の `coast-prototype/` を更新し、world別と性能probeは実行日時付きの `worlds-*/`、`performance-*/` へ記録する。再現に使った版・build・条件と結果の参照先をPR等の対象版の検証記録へ残し、性能数値を本節の恒久仕様へ転記しない。

状態復元はcaptureを呼ぶ同じ `onBeforeRender` callbackの直前・直後で測る。viewportの公開値・current値・実GL値、target/cube face/mip、scissor/test、depth mask、XR/shadow設定、visibility・scene hooksなど所有する項目を対にする。通常のreceiver描画がその後に適用するmaterialのdepthWriteなどをcaptureの変更へ混ぜない。単に各眼の最初のmeshを観測した記録を、別の反射consumerの復元証拠に使わない。実render例外後はfatal境界として扱い、Three内部stackの回復継続をCPU mockから保証しない。

base/projection両fixtureでXR提示用framebufferへの主描画だけを区別して記録し、reflection、transmission、AOのtargetを提示像へ数えない。MSAAの描画先とresolve後の画像を分け、context喪失後は画像の世代・取得元・callbackの所属を確認する。終了済みsessionや旧callbackが残した値を復帰後の値と扱わない。喪失中・復元後の通常画面・XR中の喪失・再入場は別の条件として記録する。

画像は主描画と左右のraw targetを両方確認する。raw PNGは線形targetを診断gammaと8bit量子化で表示した像であり、HMDの最終表示やnative HalfFloat値のbit一致ではない。昼夜、品質往復、通常画面への復帰、再入場、視点の並進・回転、近接限界・coverage境界を比較し、lakeのbasin-onlyなど[対象制約](../worlds.md#実眼反射と近接陰影)による除外と描画欠落を区別する。時刻を固定する対照でも主callbackの境界を進め、夜へ変更した後に新しい画像が取得されたことを確認する。

画像読戻し、uniform/GL照会、診断DOMや別probeを性能区間から外す。実行版、world、眼viewport、target寸法、品質、姿勢列、CPU submit、反射/AOを含む重複しないGPU区間、timer有効性とdisjointを記録して比較する。小さい模擬viewportの機能試験を、runtime推奨寸法での速度、実HMD、Link符号化、runtimeのfoveation適用の保証へ広げない。測定の数値と全scenarioの成否は対象版の検証記録で判定し、本節の手順だけで完了とはしない。

### 通常画面とXRの軽量描画比較

[軽量比較](../../scripts/xr-light-parity.browser.test.mjs)は、隔離したlocalhostの実アプリで軽量を明示し、模擬XRの実際の眼cameraを通常のdefault framebuffer描画と比べる。通常起動とPCVR起動の品質既定値が違うため、起動URLだけで同じ品質と判断しない。全6ワールドの16条件と、反射差を確認するbase/projection両方式を対象版に合わせて選ぶ。

比較ではworld・場所・時間帯・経過秒・照明設定・更新用viewerを共有し、各眼のworld/projection行列、viewportの寸法と原点をそろえる。通常の画面写真は構図の参考として別に保存し、投影・姿勢・解像度が異なる写真を色差の原因判定に使わない。presentation用のrig、menu、hint、launcher、vignetteは、比較対象のsceneとは区別してprepareRenderから主描画まで隠す。反射生成の前に隠さなければ、表示物が反射画像へ残る。

通常referenceは親を持たない眼cameraをTRSから復元し、派生するReflector cameraの行列更新も有効にする。初回TRS復元時の単位basis成分だけはFloat32の丸めを2e-7まで許し、translationは1e-10、projectionと同次成分は厳密一致とする。更新・prepare・主描画後の追加姿勢変化は1e-10以内で、projectionは厳密一致を確認する。各成分の実差と、この480px眼画像の焦点距離から求めた一次の画素変位上限を記録する。この表現誤差の許容を、色差や見た目の合格閾値へ流用しない。

本番のXR targetを描いた後、base framebufferまたはprojectionのresolve済みtextureからRGBAを読む。模擬baseがnull framebufferを使う場合はその由来を明記し、実runtimeの非null framebufferと区別する。raw値へ追加の色変換を加えずPNGと共に保存し、alphaの値・非不透明率と眼間・通常画面間の差も記録する。RGB一致を、異なる背景に合成した像やHMD表示の一致へ広げない。

ビルド後、画像と性能は別の実行窓で順に取得する。次の例はbaseの全条件、projectionの反射3条件、反射3場面の静止・移動を2寸法で測る。環境変数は終了後に除去する。

```powershell
$env:XR_PARITY_LABEL = 'candidate'
$env:XR_PARITY_LAYER = 'base'
$env:XR_PARITY_SCENARIOS = 'all'
node scripts/xr-light-parity.browser.test.mjs
$env:XR_PARITY_LAYER = 'projection'
$env:XR_PARITY_SCENARIOS = 'residence-mirror-day,atrium-day,lake-day'
node scripts/xr-light-parity.browser.test.mjs
Remove-Item Env:XR_PARITY_LABEL, Env:XR_PARITY_LAYER, Env:XR_PARITY_SCENARIOS
$env:XR_PARITY_PERF_LABEL = 'candidate-monotonic'
$env:XR_PARITY_PERF_SCENARIOS = 'residence,atrium,lake'
$env:XR_PARITY_PERF_MOTIONS = 'stationary,micro-head-motion'
$env:XR_PARITY_PERF_SIZES = '480x480,1600x1800'
node scripts/xr-light-parity-performance.mjs
Remove-Item Env:XR_PARITY_PERF_LABEL, Env:XR_PARITY_PERF_SCENARIOS, Env:XR_PARITY_PERF_MOTIONS, Env:XR_PARITY_PERF_SIZES
```

性能probeの `XR_PARITY_BUILD_ROOT` は配信するcheckoutのrootを指定し、省略時はこのscriptのcheckoutを使う。変更前の既存buildを調べる場合は、別のread-only checkoutにある `dist` の親rootの絶対pathを指定する。比較元を作り直したり、候補のファイルを上書きしたりせず、同じ計測scriptから別labelで実行する。`XR_PARITY_BUILD_COMMIT` にはbuild元が確認できた場合だけ40桁のcommit IDを渡す。`XR_PARITY_PERF_MOTIONS` は `stationary`、`micro-head-motion` の一方またはカンマ区切りを受け付け、各scene・眼寸法・modeの組ごとに新しいページを作る。

結果は `artifacts/xr-interaction/light-parity/` の日時付きdirectoryへ保存する。manifestのserved bundle・素材・harness hashと入力条件を対象版のPRから参照する。working sourceのHEADだけで、別に保持したbuildの版を証明しない。上のコマンド自体を検証成功とは扱わず、各条件のcaptureValid、両眼の画像、数値と未確認範囲を判定する。

基準版の6ワールドでは次の範囲を分けて診断する。基準版 `30d7769c` の対応条件では、反射を使わない対照場面の共通RGB出力に差は観測されなかった。これは指定した場面のアプリ出力の観測であり、全移動範囲や物理HMDの同等性を保証しない。反射を含む通常referenceは、眼cameraの複製先でも行列更新が成立することを確認してから比較する。

| ワールドと代表条件 | 確認する範囲 | 原因判定に使う対照 |
| --- | --- | --- |
| 入り江・昼夜 | 軽量の海面近似、地形、植生、空。 | 基準の両眼RGB差なし。水面近似は両modeで共有する。 |
| 丘陵展望台・昼夜 | 共通照明、石材、建築と遠景。 | 基準の両眼RGB差なし。対象場面に共通色変換の不具合は観測されなかった。 |
| 住戸・メディア面の昼夜、窓辺の昼夜、鏡 | 不透明な壁・家具・布地、無照明TV内部、窓と鏡の反射。 | メディア場面の基準RGB差なし。反射面は有効な撮影cameraと画像・行列の対応を別に確認する。 |
| 映画館・中央席の昼夜 | 材質・照明と幕周囲。 | 基準の両眼RGB差なし。共通の出力変換修正を要する証拠はなかった。 |
| 商業アトリウム・昼夜 | 床の反射画像と器具光近似、上部建築。 | 床と上部の対照領域を分け、XR軽量と通常画面のcaptureを照合する。 |
| 湖畔・窓辺の昼夜 | 水面反射、空、露出した岩、非不透明画素。 | 水面と空・岩の対照領域を分ける。alphaの分布に加えて対応するbyteを照合する。 |

全画面の平均だけで小さい重要対象を合格にしない。見えている材質内部のROI、RGB差の中央値・p95・最大値・差分画素率、alphaを併記する。投影AABBは遮蔽物や背景を含むため材質maskではない。通常画面の左右眼referenceは実製品のcacheを共有するので、固定時刻では先の眼の反射画像を次の眼が再利用し得る。撮影cameraとcacheの由来を照合し、その差を候補の誤りや同等性へ直結させない。

湖の右眼referenceを独立に再取得する補助比較では、`XR_PARITY_PRIME_RIGHT_PROJECTION=1` と `XR_PARITY_SCENARIOS=lake-day,lake-night` を使い、別labelで保存する。通常cameraの水平投影係数を1.01倍にしたprepare・描画の後、実際の眼のprojectionとinverseを厳密に戻して通常のprepare・描画を行う。製品の投影変更による更新条件を通し、最終drawの姿勢・時刻・projection、GPU sampler binding、texture行列、target寸法から右眼用の新規取得を確認する。元の連続左右referenceは残し、この補助比較を通常のcache挙動そのものの証拠にはしない。

実眼viewportが同じでも、通常画面の反射処理が全framebuffer寸法からtargetを決める場合と、XRが眼寸法から決める場合ではcaptureの解像度が違う。target寸法・更新時刻・画像と行列の対応を両modeで記録し、反射画像の解像度差を共通の色変換不具合へ置き換えない。見た目の差が受け入れられるかは実出力で判定し、平均誤差の閾値を後から動かして解消したことにしない。

住戸の更新間隔の機能観測は、`XR_PARITY_CADENCE_PROBE=1` と `XR_PARITY_SCENARIOS=residence-mirror-day` を組み合わせて別labelで取得する。40frameの微小な頭部移動、0.30mの移動、0.35radの旋回と、選択した両眼のendpoint画像を保存する。保持した反射画像・撮影lookupと、現在の入力world行列・GPU view/projection/modelViewを別に照合し、反射の再利用を主視点の追跡遅延へ混同しない。更新の両眼対応、急な移動直後の再取得、実際のsampler binding、表示物の混入や反射の分離・欠落を確認する。GL targetを結んだCPU時刻はGPU完了時刻ではなく、endpointの読戻しも実行間隔へ影響し得るため、この観測を速度測定へ使わない。

性能は[専用probe](../../scripts/xr-light-parity-performance.mjs)でwarmup後40frameのprepareから主描画までを測り、stationary/micro-head-motion、眼viewport480×480と1600×1800、3場面を分ける。各条件を新しいページで始め、mode間でworld時刻を戻さない。setup中は42秒を保ち、warmupの60stepを `42 + step / 90`、計測の40stepを続くstep61〜100で進め、armedとGPU queryのdrain中は直前の時刻を保つ。計測関数内の補助変数だけでなく、実際の `world.update` に渡した値を記録する。

時刻の負差分・非有限値は0件、全体stepは100、warmupと計測の進行数は60・40でなければ取得を不合格とする。各計測rowの経過秒も期待値と照合する。住戸の戸のworld行列は計測区間の前後で読み、意図しない状態変化を頭部移動の費用へ混ぜていないか確認する。以前の時刻巻き戻りを含む記録は残すが、戸などのアニメーションが動いた区間を純粋な頭部移動のbenchmarkとして扱わない。固定時刻のcadence機能観測とは入力条件が違うため、そのcapture回数の減少を性能改善率へ置き換えない。

比較前後は計測script全体と計測関数のhash、配信したbundle・素材、条件の一致を確認する。`captureValid` は時刻・row数・軽量設定・眼viewport・実行環境など取得条件の成立を表し、GPU timerの成功とは分ける。GPU比較にはさらに `gpuStatus` が `measured` であることを確認し、timer未対応・未完了・disjointを0msにしない。取得が有効でも、見た目の同等性、追加負荷の妥当性、受け入れ条件への適合を自動的に合格とはしない。

CPU submit、draw/triangle、capture回数、target寸法と推定offscreen payloadを記録する。payloadは対象targetの形式・mipmap・MSAA等に基づく推定で、driverを含む総VRAM実測ではない。readback・PNG生成・scene inventoryを区間へ含めず、foveationが無効なfixtureから実機の追加負荷や表示周波数達成を保証しない。既存sceneの負荷と変更による増分を分け、画像と性能の受け入れは対象版の直接証拠で判定する。

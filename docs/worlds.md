# ワールド構成と変更経路

[全8ワールドの写真](gallery/README.md)。撮影条件はギャラリーを参照してください。

このページは、探索ワールドを会話履歴なしで読み直し、位置・地形・建築・音響の変更先を判断するための開発者向け案内です。利用者向けの操作と景観は[探索ガイド](exploration.md)、共通ランタイムの設計は[アーキテクチャ](architecture.md)を参照してください。[実装とブラウザー試験の対応表](development.md#ワールド別の編集先と検査)から各ワールドの編集先と回帰試験を選べます。

| ワールド ID | 初期到着点・URL | 主な実装・設計資料 |
| --- | --- | --- |
| `coast` | 入り江の浜。通常起動時の既定ワールド。`?world=coast` | [CoastWorld](../src/coast/CoastWorld.ts) · [地形と水位](../src/coast/terrain.ts) |
| `overlook` | 中央展望デッキ。`?world=overlook` | [OverlookWorld](../src/coast/world/overlook/OverlookWorld.ts) · [標高と展望台の接地](../src/coast/world/overlook/overlookTerrain.ts) |
| `residence` | 夜のリビング南窓。`?world=residence` | [ResidenceWorld](../src/coast/world/residence/ResidenceWorld.ts) · [70階住戸の設計](residence/residence-70f-design.md) |
| `cinema` | 中段中央の座席。`?world=cinema` | [CinemaWorld](../src/coast/world/cinema/CinemaWorld.ts) · [客席・幕・退出点の配置](../src/coast/world/cinema/cinemaLayout.ts) |
| `atrium` | 通路を向いたラウンジのソファ。`?world=atrium` | [AtriumWorld](../src/coast/world/atrium/AtriumWorld.ts) · [商業アトリウムの設計](#商業アトリウム) |
| `sidereal` | 大アーチの正面。 `?world=sidereal` | [SiderealWorld](../src/coast/world/sidereal/SiderealWorld.ts) · [星渦の大広間の設計](#星渦の大広間) |
| `kasumi` | 見晴らし橋。 `?world=kasumi` | [KasumiWorld](../src/coast/world/kasumi/KasumiWorld.ts) · [水都・霞ノ宮の設計](#水都霞ノ宮) |
| `lake` | 湖を向いた畳の広間。`?world=lake` | [LakeWorld](../src/coast/world/lake/LakeWorld.ts) · [湖畔の広間の設計](#湖畔の広間) |

## 起動 URL、時間帯、設定の引き継ぎ

[起動ルートの判断](../src/coast/explorationRoute.ts)は `monitor` と `world` を読みます。`monitor=sender` はワールド選択より先に配信ページを開くルートになります。`world` は表にあるIDの完全一致でワールドを選びます。省略時と未登録値は海岸を選びます。[main.ts](../src/main.ts)は選ばれたルートに応じて配信ページを読み込むか、[CoastApp](../src/coast/CoastApp.ts)を通して[登録されたシーン](../src/coast/sceneLoaders.ts)を読み込みます。読み込みに失敗した場合は起動エラー画面を表示します。過去の `scene=expedition` はワールド選択に使われず、現行の探索を開きます。

[explorationRoute.ts](../src/coast/explorationRoute.ts)の`readInitialExplorationState`は読み込み後の `place` と `time` を解釈し、[着地点一覧](../src/coast/coastDestinations.ts)がワールドごとの有効な移動先と座標を定義します。[CoastApp](../src/coast/CoastApp.ts)は解釈した初期状態を読み込み済みワールドへ適用し、有効な着地点がない場合は、そのワールドの着地点一覧の先頭を使います。各ワールドで使えるIDとラベルも一覧にまとめているので、新しい到着点は同じ一覧へ追加し、対応するナビゲーションの `spawn` とブラウザーテストも照合してください。

時間帯は `time=night` のとき夜です。その他の値は昼として扱い、住戸だけは `time` 自体がない場合に夜から始まります。`?world=overlook&place=upper-deck` は展望台の2階、`?world=residence&place=foyer&time=day` は昼の玄関、`?world=cinema` は中段中央を開きます。利用方法は[探索ガイド](exploration.md)を参照してください。

「メニュー」→「音・環境を整える」の「時間帯」を変えると、現在のワールドと音響へ反映し、`urlForTime` が計算したURLを `history.replaceState` で適用します。「移動する」では `decideTravel` が `world`、`place`、現在の `time` を含むURLを計算し、`vr=pc` など既存のクエリも保持します。

別ワールドへの移動は常に同じdocument内の `changeWorld` で行います。移動先の読込と準備が済んでからシーンと履歴を更新します。共有・承認待ちのcontroller、受信映像・音声、選んだ描画品質を新しいAppへ引き渡します。同じタブで選んだ上映Fileと再開位置も保持し、映画館へ戻った後の明示再生に使います。各ワールドの描画資源と環境音は退出時に破棄し、映画館のdecoderや音響Contextも再訪時に必要な操作から作り直します。[媒体の寿命](monitor.md#接続切断失敗時の状態)

海岸への読み込みは地形・植生を同じ生成順序で小分けにします。読み込み中は旧ワールドを表示し、完成したワールドだけへ切り替えます。別の目的地や時刻、履歴、終了が要求を置き換えた場合は古い生成を取り消し、候補の資源を解放します。共有接続と受信メディアは生成の寿命から分けて維持します。[継続と取消の実装契約](architecture.md#海岸生成の継続と取消)

履歴を戻る・進むときに読み込みが失敗した場合は、表示中のワールドの履歴項目へ戻ります。失敗した移動先は履歴から再試行できます。同一ワールド内ではカメラと移動モードを着地点に戻してURLを置き換えます。映画館の場内は館内設定で照明を変え、`setTimeOfDay` は空処理です。「時間帯」の値はURLに保持され、次のワールドへ渡ります。

操作画面を開くとキー入力と予約操作を消し、ゲームパッドのボタン状態を同期し、ポインターロックと掴みを解除します。着地でも入力、飛行・潜水・垂直速度をリセットし、目的地の支持面と眼高へ置きます。座席着地は指定眼高を使います。共有の切断とUIのCloseは別の操作です。[利用者向けの入口と戻り方](exploration.md#操作画面の使い方)

### 夜の入り江から展望台へ移動する

1. [READMEの起動手順](../README.md#起動と操作)に従い、`npm ci` と `npm run dev` を実行して表示されたローカルURLを開きます。
2. URL の末尾を `?world=coast&place=inlet&time=night` にして、「メニュー」→「移動する」→「丘陵展望台」→「中央展望デッキ」を選びます。
3. 到着後のURLは `?world=overlook&place=main-deck&time=night` となり、展望台の夜景が表示され、「音・環境を整える」の「時間帯」は「夜」になります。既存の[ブラウザーテスト](../scripts/coast-browser.test.mjs)も同じ着地・時刻保持を確認します。

### 設定の保存

通常画面の視野角、UI倍率と音の設定は同一オリジンの `localStorage` に保存します。視野角キーは `lumen-pilgrimage:fov` です。範囲は40°〜95°、通常の既定値は60°、展望台は54°、商業アトリウムは42°、湖畔の広間は52°、星渦の大広間は48°、水都・霞ノ宮は40°です。既定に戻すと保存値を削除します。通常画面専用の値なので、XR中はヘッドセットの視野に作用せず理由付き不可になります。

UI倍率キーは `lumen-pilgrimage:ui-scale` です。100・125・150・200%から選び、DOMの文字・余白・操作欄を拡大します。物理4K、CSS viewport、DPR、ブラウザーzoomと区別し、XRのCanvas寸法や文字の角度には適用しません。[利用者向け表示設定](exploration.md#視野角と描画)

VRの手の役割、出現演出、移動時のビネットは、[ImmersivePreferences](../src/xr/ImmersivePreferences.ts) が `lumen-pilgrimage:xr-interaction` のversion 1で保存します。`menuHand` は `left` / `right`、`menuMotion` は `system` / `reduced` のみを受け付け、既定は左手とシステム設定です。`vignette` は真偽値で、欠落・不正値ではオフにし、既存の左右・演出設定を保持します。保存形式を検証できない場合は既定値、保存できない場合はページ内設定を使います。設定はワールドやセッションから独立して維持し、頭・手の追跡値や一時的な入力代替を保存しません。[VRの操作設計](interaction-design.md#vrへの投影)

音の設定キーは `lumen-pilgrimage:sound` です。全体音量、環境音と歩行音のオン・オフ、種類別の音量を保存します。未指定のオン・オフは初回の操作まで保留し、音量は既定の100%を使います。保存値は読み込み時に項目ごとに検証します。BFCacheから復帰したページでも、保存値を読み直して表示と音響に反映します。ストレージを利用できないときは現在のページ内で設定できます。時間帯はURL、住戸の選択や設備の操作状態は現在のUI・ワールドinstanceで管理します。部屋・種類の選択はCloseとlocal設備の開閉をまたいで保ち、ワールドを作り直す際は新しいinstanceになります。 [視野角の実装](../src/coast/CoastApp.ts) · [音の設定の実装](../src/coast/explorationSound.ts) · [探索ガイド](exploration.md)

起動時の描画品質は通常「軽量」です。PCVR用の `vr=pc` では「高品質」から始まり、選んだ品質は同じページでのワールド移動とVR終了後にも引き継ぎます。 [Windows PCVRの起動手順](verification.md#windows-pcvr)

映画館の映像由来の場内光は、`lumen-pilgrimage:cinema-screen-light-strength` に無次元の線形倍率を保存します。範囲は0〜5、既定は1（UIでは0〜500%、5%刻み）です。保存値が欠落・空・不正な形式・数値以外・非有限値、または読取り不能なら1で始めます。保存値の読取りと実行中の設定要求では、有限値を範囲内へ制限し、5%刻み（倍率0.05）へ丸めて正規化します。実行中の非有限な設定要求は現在値を保持します。書込み不能でも現在の場内へ反映し、再訪・再読み込みでは読める保存値を使います。館内モード・描画品質とは独立した好みの設定です。[保存値の実装](../src/coast/world/cinema/cinemaScreenLightStrength.ts)

### ワールド照明

[WorldLightingControl](../src/coast/WorldLightingControl.ts) の一括点灯・一括消灯は時間帯と独立したワールド内の操作です。「既定」は各ワールドの元の照明制御に戻します。同じシーンでの移動や昼夜の変更では一括設定を保持します。新しいシーンを作成したときは「既定」から始めます。

映画館の一括点灯はコーブと通常の天井灯の両回路へ反映し、一括消灯は両方を消します。入場・上映・清掃の運用モード、投影・共有接続、避難・誘導灯は各所有者の制御を保ちます。共有スクリーンの光量抽出と室内への伝達は、スクリーンが視野外にある間も進めます。床・壁の受光では、伝達係数へ含めた入射角を法線補正で重複適用しません。[照明モデルの確認](learning/lighting.md) · [眼画像と共有光の検証](verification.md#vr全体の時間変化と点灯時の出力)

映画館の「映像に連動する場内光」は一括点灯とは別です。[CinemaControls](../src/coast/world/cinema/CinemaControls.ts) の `screenLightStrength` / `setScreenLightStrength` を、通常画面とXRで共通の `cinema.screen-light.strength` / `cinema.screen-light.reset` から操作します。線形値へ復元した映像から、場内面への直接光・拡散反射・GGX反射の寄与だけを同じ倍率で変えます。0でその寄与を除き、1で既定の光量を保ちます。幕の映像・幕へ戻る光、投影の白基準、露出、建築の灯具・誘導灯、音響は変えません。倍率はroom用uniformだけを更新し、素材の再コンパイル・伝達係数の再生成・追加の映像読取りを要求しません。退役したワールドからの変更・保存は無効です。黒映像には既存の映写コントラストの下限があるため絶対的な無光とはせず、映写停止中は倍率差による場内光の差を生じません。[照明実装](../src/coast/world/cinema/cinemaLighting.ts) · [操作案内](exploration.md#映画館シアター)

| ワールド | 一括操作する照明 | 独立して動くもの |
| --- | --- | --- |
| 入り江と山道 | 朱の参道・社殿前の石灯籠と地面に落ちる光。既定は夜に点灯。 | 太陽・月・星と空、木漏れ日、水面と水中の光。 |
| 丘陵展望台 | 欄干、柱、上階とパビリオンの灯具、敷石・壁を照らす光。既定は夜に点灯。 | 自然光と空の反射、盆地の窓明かり・街灯、車両・航空機の灯火。 |
| 都心の70階住戸 | 各区画の照明、操作可能な足元灯、作業灯、室内の装飾・シアター照明。 | 日光や月明かり、窓外の街と交通、機器の運転表示・加熱、テレビや共有画面の映像。 |
| 映画館シアター | 通常の場内照明、コーブの発光と壁・天井・幕への照り返し。既定は上映設定に連動。 | 段鼻・出口の誘導灯、清掃灯と非常点検灯、試映や共有映像と音声。非常点検中は点検設定が優先。 |
| 商業アトリウム | コーブと階段の側板、売場、枝状照明、室内の照り返し。既定は点灯。 | 天窓側の明るさと色は時間帯に連動。 |
| 星渦の大広間 | 欄干灯と飛行境界の標識灯、周囲への照り返し。既定は点灯。 | 天窓と外界の色は時間帯に連動。 |
| 水都・霞ノ宮 | 紙灯、格子窓、街灯、室内の灯火と反射、周囲への照り返し。既定は点灯。 | 水門の火と外光は個別の環境表現。 |
| 湖畔の広間 | 左右奥の照明と、低卓のそばに現れる行灯。既定は夜に点灯。 | 外の自然光、星、雲、水面の明るさは時間帯に連動。 |

住戸の一括操作中も区画、器具、壁スイッチで調整できます。「既定」で一括操作前の点灯状態に戻ります。切り替えは発光材、局所照明、区画の照明データ、戸口からの漏れ光、反射に同じ状態を使います。映画館では通常照明に一括設定を適用します。非常点検中はワールドが操作できない理由を返し、一括設定の変更を止めます。点検を終えると直前の一括設定を再適用します。

### 実眼反射と近接陰影

XRの反射は実眼ごとのworld/projection行列から描く。左右でtarget・鏡映カメラ・texture行列を分け、同じ面でも片眼の画像を他眼へ流用しない。scene、材質、照明、露出とトーンマッピングの設定は通常画面と共有し、XR専用の色補正で差を埋めない。軽量では湖畔の水面・アトリウム床・住戸の窓と鏡にも反射画像を使う。海岸の海面・高地湖の軽量、およびcapture条件を満たさない領域は、各consumerの既存の空・光源・器具光などの近似を使う。通常画面のReflectorと更新間隔は別経路で維持する。[描画倍率と周辺解像度](architecture.md#景観と描画)は反射targetの寸法と別の設定である。

| 対象と実装 | XR高品質の各眼target | 粗さ用mipmap・対象制約 |
| --- | --- | --- |
| [海面](../src/coast/world/coastOcean.ts) | 840×512 | mipmapなし。水面より0.17 m上、既存の海岸側範囲でcaptureする。 |
| [高地湖](../src/coast/world/coastUplandLake.ts) | 840×512 | mipmapなし。水面より0.17 m上で使う。 |
| [湖畔の広間の水面](../src/coast/world/lake/lakeWater.ts) | 640×360 | mipmapあり。岩盆・石の環・空と雲・光源を対象とし、広間・魚・室内設備は含めない。水面・開口の視野条件も維持する。 |
| [アトリウムの床](../src/coast/world/atrium/atriumFloor.ts) | 840×512 | mipmapあり。床自身を除き、粗さに応じて反射像を広げる。captureのcoverage外は器具光などの近似を保つ。 |
| [住戸の窓](../src/coast/world/residence/residenceReflections.ts) | 640×512 | mipmapなし。距離・表裏・窓の視野と主寝室の領域条件に従う。 |
| 同上の鏡 | 840×512 | mipmapなし。近距離で見える鏡を選ぶ。 |
| 同上の床 | 576×512 | mipmapあり。室内の高さと床の視野条件に従う。 |

軽量の寸法と更新条件は次のとおり。眼幅・眼高はその眼のviewportの寸法で、全ステレオframebufferの幅ではない。

| 対象 | XR軽量の各眼target | 通常の再更新条件 |
| --- | --- | --- |
| 湖畔の広間の水面 | 384×216、mipmapあり。 | 0.22秒経過、または撮影位置から2m以上の移動。時間の巻き戻りも更新する。 |
| アトリウムの床 | 幅は眼幅の68%を320〜620pxに収め、高さは眼の縦横比から160〜720pxに収める。mipmapあり。 | 撮影位置から2cm以上、またはquaternion内積の絶対値が0.999996以下となる回転。移動中は36ms以上空ける。 |
| 住戸の窓 | 幅は眼幅の40%を160〜448pxに収め、高さは眼の縦横比から求める。mipmapなし。 | 撮影位置から4mm以上、またはquaternion内積の絶対値が0.999995以下となる回転。通常画面と同じ閾値を使い、XRだけの時間待ちを加えない。 |
| 住戸の鏡 | 幅は眼幅を640〜900pxに収め、高さは眼の縦横比から求める。mipmapなし。 | 住戸の窓と同じ。 |

住戸は静止・閾値未満の変化では眼別画像を再利用し、移動・回転の更新条件が成立した主callbackで再取得する。前の主callbackで見えていなかった面の再表示、投影・内容の変更も再取得の対象にする。左右眼の時計は同じ主callbackへ揃えるが、面の可視性と画像は眼別に扱う。以前のXR専用36ms待ちは、反射の応答を通常画面より遅らせるため廃止した。アトリウムの36msは通常画面にも適用される別の方針であり、本変更には含めない。いずれも物理HMDの提示遅延や一定fpsを保証するものではない。

projection・面の変換・target寸法・品質・内容revision・XR sessionが変わった場合とcontext復元後は、通常の間隔や移動閾値にかかわらず再取得する。更新しない間は古い画像とその撮影行列を一緒に使い、各眼の描画直前に結び直す。住戸の床反射と近接陰影は軽量では無効のままとする。内容revisionと主描画後の影更新の責務は[アーキテクチャ](architecture.md#実眼反射の描画と所有)を参照する。

反射targetはMSAAなしとし、`EXT_color_buffer_float` 対応時はHalfFloat、非対応時はUnsignedByteを使う。上表のmipmap指定がない面はLinearFilter、指定した面はLinearMipmapLinearFilterを使う。各面のpassは使用の古い眼から置き換え、最大2眼分を保持する。通常画面のtargetはこの2眼とは別に所有する。context喪失・復元でcacheを無効化して眼別targetを作り直す。XR sessionを終えて再入場した場合は画像を再描画し、world終了時に所有targetとlistenerを解放する。

[住戸の近接陰影](../src/coast/world/residence/residenceScreenOcclusion.ts)は室内の高さ条件を保ち、各眼のviewportからdepth/法線targetと縮小した陰影画像を作る。眼のworld行列をコピーしたcapture cameraを使い、元のXR cameraをnested renderで更新しない。陰影image、depth、view、projection、inverse projectionを同じ眼の組でmaterialへ渡す。最大2眼のcapture資源を所有し、通常画面へ戻るとdesktopのdepthを再取得する。窓・鏡のcaptureでは室内だけを映し、都市のportal visibilityを変更するscene hookを一時停止してから元へ戻す。

反射とAOの一時状態は生成側が戻す。viewportは公開値、Threeのcurrent値、実GL値を区別し、targetのcube face/mip、scissor/test、depth write mask、XR、shadow更新、visibilityとscene hooksを所有範囲で復元する。失敗時も清掃して再throwし、Three内部状態を含む全rendererの回復は保証しない。実装の接続は[アーキテクチャ](architecture.md#実眼反射の描画と所有)、GPU上の照合と限界は[検証](verification.md#実眼反射と近接陰影の直接検証)を参照する。

### VRの移動時のビネット

メニュートップの「VR」にある「移動時の視野制限（ビネット）」は初期状態でオフです。有効なXRセッションで人工並進が実際に成立した間だけ、頭の正面を中心に周辺を黒く減光します。[CoastXR](../src/coast/CoastXR.ts) が `CoastControls.updateXR` の前後で確定したcameraの変位を測り、有限な正のフレーム時間で0.05m/sを超え、変位も1µmを超えた場合を移動とします。歩行・遊泳・潜水・跳躍・落下・飛行の並進が対象で、物理的な頭の移動・回転、壁で止められた入力、30°の離散旋回だけでは発動しません。初回の追跡位置合わせや到着の再配置を移動へ数えません。

[ImmersiveVignette](../src/xr/ImmersiveVignette.ts) は頭の正面から半角28°以内を透明、48°以上を最大減光域とし、その間を滑らかにつなぎます。強度は移動中1、停止中0へ指数追従し、時定数は開始0.12秒・復帰0.20秒です。この時間は完了までの固定時間ではありません。復帰強度が0.001未満になると描画を止めます。無効化、メニュー、追跡・visibility喪失、参照空間のreset、セッションやワールドの切替では減光を即時解除します。

これらは製品の描画上の設計値であり、安全性や酔いの軽減効果を保証する閾値ではありません。頭部追跡と実眼の投影行列を維持し、各眼の逆投影から得た視線と頭の正面との角度で減光します。画面中央のUV円や通常画面のFOVを代用せず、反射・陰影のcaptureや入力の遮蔽物へ含めません。接続は[アーキテクチャ](architecture.md#vrの周辺減光の所有)、確認条件と実機の限界は[検証ガイド](verification.md#vrの移動時のビネット)を参照します。

## 共通座標・ナビゲーション契約

全ワールドは Three.js の座標を使い、Y を上下、X/Z を床面として扱います。座標原点はワールドごとに独立しています。ファストトラベルは `world`、`place`、`time` を引き継ぎ、各ワールドの目的地から位置を決めます。位置と向きは[CoastPose](../src/coast/CoastControls.ts)の `x`、`z`、`yaw`、`pitch` で表します。通常は地面または水面から眼高を算出します。上下に重なる床の上階を選ぶ着地点では `floorY` で支持層を指定できます。映画館の座席など、立位以外の視点は `seatedEyeHeight` を指定します。

[CoastNavigation](../src/coast/CoastControls.ts)はワールドごとに初期姿勢、`groundHeight`、任意の水平境界・飛行上限・水位・衝突判定・天井高を提供します。地表と構造支持がない場所では `groundHeight`／`supportAt` は `undefined` を返せます。共通処理はカメラ座標を有限に保って落下を続け、飛行を再開できます。共通の移動処理はこの契約から移動できる範囲と支持面を読みます。地形や建築を変更するときは、描画形状と同じ座標・高さをナビゲーションへ反映します。

飛行の任意判定 `blocksFlight(x, z, eyeY, clearance)` は、ワールド座標のカメラ中心高と余裕半径を受け取ります。共通処理の半径は0.25 mです。従来の2引数関数も使用できます。XYZ経路を屋外では最大0.46 m、屋内では最大0.15 m間隔で標本化し、形状・床・天井・頭部の余裕を満たした最後のXYZだけを確定します。上下移動にも同じ判定を行います。これは離散経路の検査であり、任意の薄い形状に対する連続衝突判定ではありません。

XRでスティック等により身体位置を動かす際は、追跡された頭部offsetを加えた位置でも判定します。既に重なっている場合は離れる向きへの退避を許可します。ヘッドセットから得る頭部の1対1追跡は維持し、現実の頭を動かした位置を仮想壁へ固定する処理にはしません。 [移動制御](../src/coast/CoastControls.ts) · [検査手順](verification.md#高さに応じた飛行の確認)

| 実装座標の前提 | 現行の基準 |
| --- | --- |
| 海岸 | 海面は `y=0`、海岸の既定着地点は `(-12, 79)`。湖は独立した水位を持ちます。 |
| 展望台 | 中央デッキは `y=346`。2階デッキは階段と踊り場の支持高さを地面判定と共有します。 |
| 住戸 | 平面の東座標を `x`、北座標を `-z` とし、仕上げ床は `y=0`。街路は住戸床から246 m下です。 |
| 映画館 | 幕面は `z=0`、客席方向は `+z`。段床、車いすスペース、出口は同じ配置データを使います。 |
| 商業アトリウム | 正面通路の比較点を原点に、ソファと曲階段へ向かう方向を `-z`。上階の回廊は `y=9.15` m。 |
| 星渦の大広間 | 廊下の高さは4.8 m。撮影点は (8, 0)、開口と屋外は `-z` 側。 |
| 水都・霞ノ宮 | 撮影点が XZ 原点。上流は −Z 側、橋の頂部 6.3 m、参道 20.3 m。 |
| 湖畔の広間 | 広間の床が `y=0`、湖が `y=-0.82` m。湖に向かう方向は `-z`。 |

立位の眼高は1.65 m、しゃがみは1.15 mです。共通歩行は6.4 m/s、水面の遊泳は4.1 m/s、潜水は3.6 m/s、自由飛行は20.5 m/sです。商業アトリウムと湖畔の広間では歩行とジャンプで移動します。屋内では移動経路に沿って支持面、壁、開口と天井の高さを確認します。住戸、映画館、商業アトリウム、湖畔の広間は各ワールドの歩行速度を使います。 [移動制御](../src/coast/CoastControls.ts) · [利用者向け操作表](exploration.md)

### 通常画面の姿勢と表示視点

立位・しゃがみの論理的な `eyeHeight`、`CoastControls.camera` と `PostureResult.eyeHeightDelta` は即時に切り替え、足元の高さと既存の支持・天井判定を維持します。通常画面の表示だけ、論理cameraとは別のpresentation cameraへY方向のoffsetを加えます。許可された姿勢変更の論理変位を `dY` mとすると、残っているoffsetから `dY` を引いて表示位置を連続させ、0.18秒でoffsetを0へ戻します。途中の反転も現在のoffsetから再始動します。補間は経過時間を0〜1へ制限した `t` に対する `t²(3−2t)` です。この時間は製品上の経験値で、普遍的な知覚・安全基準ではありません。[smoothstepの数学的定義](https://raw.githubusercontent.com/KhronosGroup/OpenGL-Refpages/main/gl4/smoothstep.xml)

[CoastApp](../src/coast/CoastApp.ts) はphysics用に上限を付ける `dt` と別に、通常画面では [表示用の経過時間](../src/coast/CoastControls.ts) を `updateDesktopView` へ渡します。通常はフレーム間の実時間を使い、単発の描画遅延で姿勢移行が飛ばないよう、1回に進む時間を移行時間の1/4（45ミリ秒）までにします。遅延時には実時間での移行が長くなります。タブが非表示になった場合は移行を打ち切り、復帰時は現在の姿勢に合わせます。`copyDesktopView` は論理cameraの投影・view offset・位置・回転をコピーし、表示offsetとworld matrixを更新します。同じ表示cameraを通常画面のray、モニター、DesktopGrab、視点依存の音響listener、描画準備と主描画に使い、イベント時も更新して表示と操作の原点をそろえます。身体移動・支持とナビゲーション用の音響位置は論理cameraを使い続けます。

低い開口へ向かう各水平移動候補では、天井領域の選択に論理上の足元を使い、まだ高い表示頭部の余裕も検査します。表示頭部が通れない間だけ進入を保留し、offsetの解消後に通常の移動へ戻ります。静止中に表示頭部の余裕が失われた場合は、offsetを破棄して有効な論理姿勢へ戻します。姿勢変更自体が頭上判定で拒否された場合は補間を始めません。跳躍・落下、入水・潜水、飛行、着地先の変更・着席、ワールド退役、XRへの移行とXR姿勢要求では残りのoffsetを取消します。メニューが移動入力を止めている間は補間だけを進め、OSの `prefers-reduced-motion: reduce` は途中の変更も含め即時切替にします。追加の保存設定は設けません。[動きを減らす選択の根拠](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html)

XRは既存の追跡pose、rigと座席offsetを使います。presentation cameraをXRの位置合わせへ渡さず、物理的な頭部の1対1追跡へ通常画面用の補間を加えません。[操作案内](exploration.md#移動と操作) · [確認手順](verification.md#通常画面の姿勢移行)

### 家具と身体移動

既存・新規のすべてのワールドで、椅子と机は原則として身体が透過できるようにします。椅子に相当するソファ・ベンチ、机に相当するローテーブル・カフェテーブル・展示テーブルを含みます。家具へ近づき、その位置で過ごせるようにする製品の操作方針です。

通常画面・ゲームパッド・XRの移動で同じ方針を使い、立位・低姿勢・ジャンプと、飛行を許可するワールドの飛行に適用します。対象家具の背・肘・脚・天板と、同じ家具として登録した付属物を、身体の移動阻害、接地・支持高さ、頭上制限へ使いません。横方向の障害判定だけを外し、家具の上へ着地させたり下面で上昇・姿勢変更を止めたりする扱いは避けます。XRの追跡された頭部offsetを含む移動判定にも適用し、物理的な頭部の1対1追跡は維持します。

壁・床・天井・地形・階段・扉・手すり・移動境界の拘束は維持します。鉢・彫刻・展示ケース・棚・サービスカウンターなどは椅子・机と一括で除外しません。家具と構造・用途境界が同じ制作単位に含まれる場合も、身体判定の対象を責務ごとに分けます。描画・材・照明、座席への到着位置と座位の眼高、卓上へ物を置く支持、操作rayの遮蔽、音響の形状・位置は別の判定として保ちます。共有座標を使うことは、すべての用途で同じ通過可否を使うことを意味しません。

例外が必要な場合は、対象、必要な根拠、接近・滞在への影響、確認方法をこの正本または対象の設計正本へ明記し、[受け入れ条件の変更手順](agent-harness.md#受け入れと実物検証)に従います。ワールド固有の実装だけで例外を増やしません。制作・変更時の[確認手順](verification.md#家具の身体透過)では、対象家具の通過と、構造・用途境界の維持を別々に確認します。

### フレームと入力

[CoastApp のフレーム処理](../src/coast/CoastApp.ts)は、最大0.05秒に制限した経過時間を使います。音声の実行状態と100ms刻みのUI tickを更新し、通常画面の移動、座席遷移、XRの移動と視点、モニター、ワールドの順に更新します。その視点を環境音へ渡し、任意の `world.prepareRender` を呼んでから描画します。操作やdomain通知でもUIを更新しますが、閉じた操作画面のcontrol DOMは同期しません。

環境音・歩行音は明示操作またはオン設定の復元で開始します。自動再生が保留された場合は、有効なクリックやキー入力で再開を試みます。準備APIがある音響は起動準備でContextだけを用意し、実際の再開とgraph・素材の開始を分けます。シーンの動的表現は `update(elapsed, viewer)`、描画準備は `prepareRender(renderer, camera)`、時間帯と品質は `setTimeOfDay`／`setQuality` を入口にします。

- **デスクトップ:** 文書が表示中でフォーカスを持ち、探索画面・本文・HUDなどに入力が戻っているときにWASDを読みます。入力欄と操作画面、配置編集、座席遷移、ワールド読込中は探索移動を止めます。マウス視点はキャンバスのポインターロック中に限ります。Tは「移動する」、Eはワールドが選ぶ近接操作です。Fは掴み・解放を優先し、対象がない場合に対応ワールドの飛行を切り替えます。
- **標準ゲームパッド:** 最初に見つかった接続済みの `standard` mappingを読み、左右スティックで移動・視点を操作します。デッドゾーンは0.16です。Xbox配置のA/B/Yはジャンプまたは上昇、潜水または下降、飛行切替です。軸はキーボード入力へ加算し、共通UIが入力を所有する間は移動を止めます。
- **WebXR:** [ImmersiveSession](../src/xr/ImmersiveSession.ts) がセッション、[CoastXR](../src/coast/CoastXR.ts) が移動基準と追跡視点を所有します。`xr-standard` の左右入力をControlsの支持面・水位・壁・天井判定へ渡します。頭の向きを基準に移動し、頭の位置を中心に30°ずつ旋回します。スティック移動では追跡視点のoffsetも衝突判定へ含め、物理的な頭部追跡は維持します。ワールドと音響には同じ視点を渡します。手の役割は設定から解決し、メニューと移動を同じ手、選択と旋回を反対の手へ割り当てます。共通の操作画面中は移動・シーン掴みを止め、有効な選択側のrayとselectを操作パネルへ渡します。役割変更・開閉・追跡回復では古い押下を破棄し、入力を離してから新しい操作を受け付けます。[操作表](exploration.md#meta-quest-3-で探索する) · [模擬入力試験](../scripts/xr-interaction.browser.test.mjs)

モニター配置は単一controllerのmodeを正本にします。通常画面ではdialogを閉じ、シーンと画面下の配置編集欄へ入力を渡して探索移動を止めます。Escape、完了、Backや別経路への移動でmodeを解除し、同じEscapeが戻ったdialogも閉じないようにします。XR中も操作パネルとシーンの入力を排他にします。モニターの掴み、座席の暗転、ワールドの読込など、各処理の停止条件を維持します。[視聴controller](../src/monitor/monitorView.ts) · [共通Host](../src/coast/ui/ExplorationUIHost.ts)

通常終了の `pagehide` はワールド、音響、入力、レンダラーを破棄します。BFCacheへ保存される場合はXRを終了してページを残し、復帰時に音・湖畔の保存設定とURLを読み直します。[接続とメディアの終了条件](monitor.md#接続切断失敗時の状態)

### 近接インタラクション

WebXRでは、湖畔の行灯を指してコントローラーのグリップを握ると掴めます。指した先の判定に `targetRaySpace`、保持位置の追従に `gripSpace` を使います。行灯の手前に浮遊モニターが重なるときは、指した先の映像面を掴みます。スティック移動と旋回を反映したワールド座標で行灯を更新します。解放時、メニューを開いたとき、追跡が途切れたときは、最後に置けた床または低卓の天板に着地します。 [WebXR Device API](https://www.w3.org/TR/webxr/#xrinputsource-interface) · [VR探索の実装](../src/coast/CoastXR.ts)

デスクトップの `F` は、保持中の対象の解放、照準内で射程に入った対象の掴み、対応ワールドの自由飛行切り替えの順に扱います。掴みは、探索画面にフォーカスがあり、ダイアログや配置編集が閉じているときに受け付けます。ワールドは掴める対象の描画ルート、交差判定、射程と、床に置く場合の支持面を登録できます。照準は視野角と投影のずれを含む画面中央の視線を使い、手前の壁や閉じた扉で遮られない範囲の対象を選びます。保持は移動先への着地や XR 開始時に解除します。 [掴みの実装](../src/coast/DesktopGrab.ts)

シーンごとの `label(position, facing)` が操作可能な対象を選び、画面ボタンまたはEキーで `invoke()` を呼び出します。ボタン表示は毎フレーム更新されます。距離・向き・建具の状態判定は各ワールドの実装が持ちます。

- 住戸は引戸、室内ドア、障子、カーテン、照明、家電を距離と向きで選びます。家電・水栓は共通の設備viewをlocal入口で開き、Closeだけで探索へ戻ります。扉・照明・カーテンなどの直接作用は、その場で一度実行します。遠隔の部屋選択は維持します。[住戸の操作選択](../src/coast/world/residence/ResidenceWorld.ts) · [住戸ナビゲーションとドア](../src/coast/world/residence/residenceNavigation.ts) · [ドア状態](../src/coast/world/residence/residenceDoors.ts)
- 映画館の出口扉と表示灯は館内の景観として残り、閉じた境界を保ちます。館外へ移動するときは「メニュー」→「移動する」で目的地を選びます。[映画館の出口・照明](../src/coast/world/cinema/cinemaFixtures.ts) · [映画館ナビゲーション](../src/coast/world/cinema/cinemaNavigation.ts)

## ワールド別の設計・変更経路

### 入り江と山道 — `coast`

海岸、森林、湖、稜線、朱の参道をひと続きの地形として生成します。[terrain.ts](../src/coast/terrain.ts)が地表高、水位、散策路と範囲の基準を持ち、[CoastWorld](../src/coast/CoastWorld.ts)が海岸・湖・地形・植生・滝・鳥・大気を組み立てます。描画と移動判定が同じ地形関数を参照する関係を保ってください。湖面は標高71 mです。

移動先は浜、密林の休憩所、湖畔、朱の参道、稜線です。[地形](../src/coast/terrain.ts) · [散策路と着地点](../src/coast/coastDestinations.ts) · [景観生成](../src/coast/world/coastSurface.ts) · [環境音](../src/coast/CoastAudio.ts) · [利用者向けルート](exploration.md)

地形やルートを変える場合は、支持面、海・湖・沢の水位、衝突、着地点、植生やランドマーク、音の発生位置を同じ座標で確認します。主な検証は[地形](../scripts/coast-terrain.test.mjs)、[操作](../scripts/coast-controls.test.mjs)、[ブラウザー](../scripts/coast-browser.test.mjs)です。

### 丘陵展望台 — `overlook`

標高グリッド2種（`public/coast-overlook/overlook-elevation.bin`、`overlook-detail.bin`）を読み込み、デッキの擁壁、斜面、盆地の街区をつなぎます。[overlookTerrain.ts](../src/coast/world/overlook/overlookTerrain.ts)が標高を補間し、中央デッキ周囲に接地用の斜面を作ります。[OverlookWorld](../src/coast/world/overlook/OverlookWorld.ts)はデッキ、街路、交通、航空機、空と照明をまとめ、更新処理から照明・交通・航空機を動かします。座標上の2階デッキは主デッキより7.2 m高く、東階段の各段・踊り場と歩行支持面を[overlookUpperDeck.ts](../src/coast/world/overlook/overlookUpperDeck.ts)で共有します。

中央デッキ、西テラス、東テラス、2階展望デッキへ直接移動できます。道路と地形の共通座標・役割・断面は [道路と地形の設計](overlook/road-terrain-design.md) を参照してください。標高データの出典と条件は[展望台の素材クレジット](../public/coast-overlook/ATTRIBUTION.md)、利用経路は[探索ガイド](exploration.md)を参照してください。

亭の主外殻、両翼、段違い屋根、八角drum、ドーム断面は [overlookPavilionPlan.ts](../src/coast/world/overlook/overlookPavilionPlan.ts) を描画と飛行で共有します。高さは主床346 mからの相対値です。箱とdrumは余裕半径で保守的に拡張し、ドームは回転軸断面の各線分までの最短距離へ半径と外殻の最大突出量約0.06435 mを加えます。頂部と斜面の両方を守り、屋根より高い空間の移動を許可します。水平の矩形制限と絶対標高451 mの飛行上限は設けません。着地点と階段の支持面は維持し、欄干の上を飛んで外の地形へ降りて歩けます。徒歩出口や階段は新設しません。

[展望台ナビゲーション](../src/coast/world/overlook/overlookNavigation.ts)は、道路造成後の実地表と[描画形状のCPU接触データ](../src/coast/world/overlook/overlookContactGeometry.ts)を使います。デッキ、亭、欄干、擁壁、道路slab、橋脚、坑口・覆工の接触と支持を有限なXYZ形状に限り、上階・橋面とその下の地面は現在の足元に応じて選びます。ベンチの身体透過は維持します。足音の位置と材区分も確定した支持層へ合わせます。 浅い目地へ下がるときは直前の支持高さも床の除外面へ反映し、出発側の敷石を身体の障害物と誤判定しません。身体の実footと寸法、欄干、既存階段の連続支持は維持します。

表示field外には支持面を作らず、移動をfield端へclampしません。飛行は継続でき、飛行を解除すれば支持のない空間を落下します。遠方都市・動く車両を全面的な物理モデルへ変えるものではありません。通常UI・模擬入力と実描画での確認範囲は[探索経路の検証](verification.md#展望台の自由探索経路)を参照してください。

#### 表示地形と局所接地

地形の解析関数と表示三角形の高さを分けて扱います。`createOverlookSurface` が返す `sampleHeight(x,z)` は、描画用Float32頂点と同じ格子・対角線を使う補間です。非有限入力と表示field外は `undefined` になり、端へclampしません。表示fieldはX=−23000..23000 m、Z=−26000..11000 mです。

この補間は斜面の植物・岩と、鳥2点・虫5点の音源支持に渡します。植物は幹下部・株元、岩は下部の支持点を変換後に照合し、最高の基部点が地表−10 mmを超える場合は個体全体をY方向へ下げます。葉や個々の頂点を引き伸ばさず、局所形状、XZ位置と配置分布を保ちます。地下の根リングを使う数値と、目に見える茎の地表交差は分けて確認します。岩は支持footprintと露出する本体を調べ、全埋没を接地の成功へ数えません。

道路・都市・住宅の高さAPIを一律に置換する変更ではありません。音源の高さは表示面から鳥1.15 m、虫0.4 mの制作値を使い、道路の伝搬には [道路造成後の面](overlook/road-terrain-design.md#高さの責務と生成順) を明示して渡し、局所音源の支持とは用途を分けます。編集先は [表示地形](../src/coast/world/overlook/overlookTerrain.ts)、[斜面の個体配置](../src/coast/world/overlook/overlookHillside.ts)、[局所音源](../src/coast/world/overlook/overlookAudio.ts)です。

#### 舗装と建物の支持断面

主床の基準はY=346 mで、歩行支持面と足音の材区分を保ちます。敷石は公称50 mm厚、top変動±1.5 mm、目地の芯幅10 mm、上端幅14 mm、面取り水平/鉛直各2 mmです。石を置く7fieldの直下だけに連続bedを設け、非石部と外縁は従来の床高さを保ちます。

| 層・接点 | 主床からの相対Y | 世界Y |
| --- | --- | --- |
| 石の上面 | 0±0.0015 m | 346±0.0015 m |
| 目地の上面 | −0.003 m | 345.997 m |
| 石の下面 / bed上面 | −0.050 m | 345.950 m |
| bed下面 / 既存cap上面 | −0.0785 m | 345.9215 m |
| 非石部のbacking上面 | −0.0355 m | 345.9645 m |
| 建物bearingの下面..上面 | −0.070..0 m | 345.930..346 m |

既存capの下面は345.7065 mで、foundation上面345.710 mへ3.5 mm重なります。亭の本体・両翼・入口柱2本・敷居の実6footprintにbearingを設け、backingへ34.5 mm重ねてcapまでの支持をつなぎます。敷居は `PAVILION_THRESHOLD` を描画と床支持で共有し、亭の描画形状や飛行volumeを変えません。装飾plinthの張出しは支持された本体からの持出しとして扱い、正当な影の隙間まで埋めません。数値は制作上の寸法であり、実施設の荷重認証ではありません。 [舗装生成](../src/coast/world/overlook/overlookDeck.ts) · [共通亭寸法](../src/coast/world/overlook/overlookPavilionPlan.ts)

#### 敷居支持前面の局所受影

[共通照明](../src/coast/world/coastLighting.ts) の `receiverPlaneShadowMaterials` は、展望台の石材3種へ受影平面の深度勾配補正を明示して適用します。`receiverPlaneShadowDomains` は、そのうち敷居の支持前面だけを有限な受影面として指定します。対象は `Recessed limestone` の実geometryから抽出した同一平面6triangleです。現在の範囲はX≈−5.45..5.45 m、Y≈345.93..346 m、Z≈8.565 mで、元の描画頂点・normal・index、caster、biasは保持します。座標を変更するときは共有敷居寸法と実geometryからdomainを再抽出します。

[有限面のshader](../src/coast/world/coastFiniteReceiverShadow.ts) は、texel光線と実受影面の交点がdomain内にある標本を集め、kernel全体の重みを再正規化します。深度比較は従来のnormalBias付き座標を使い、domain判定にはnormalBias前のworldPositionから投影した別のUVを使います。両者を同じアンカーにすると、normalBiasが実面上の接線方向のずれへ変わるためです。対象外の面と材、options未指定のワールドは既存経路を使います。平面が退化する場合や有効標本がない場合も、既存の受影へ戻します。

このdomainは矩形の支持前面1領域を対象とし、曲面・穴・非凸面へそのまま適用する条件ではありません。勾配guardとdomainの0.2 mm許容値は数値安定化の制作値です。近傍と広域のmap範囲・解像度・半径・fadeは維持します。各PCF標本を4texelの個別比較へ分けるため、texture命令、varyingとALUが増えます。fallbackを含む実GPU時間は別に測り、標本数だけで負荷やHMD性能を保証しません。 [座標の原理](learning/lighting.md#シャドウマップを有限な受影面へ対応付ける) · [再検証](verification.md#展望台の床断面と受影)

擁壁、段、手すり、デッキの境界を変える場合は、描画形状と `groundHeight`／`blocksWalking`／`blocksFlight` を一組として扱います。[地形接続](../scripts/coast-terrain.test.mjs)と[階段・デッキのブラウザー試験](../scripts/coast-browser.test.mjs)が既存の入口です。

### 都心の70階住戸 — `residence`

[residencePlan.ts](../src/coast/world/residence/residencePlan.ts)の壁・開口・各室の平面を基準に、[residenceShell.ts](../src/coast/world/residence/residenceShell.ts)の建具と[residenceNavigation.ts](../src/coast/world/residence/residenceNavigation.ts)の歩行判定を作ります。[ResidenceWorld](../src/coast/world/residence/ResidenceWorld.ts)が都市、住戸躯体、家具、カーテン、照明、反射、近接操作を統合します。室内家具とバルコニーの椅子は通り抜けられます。バルコニーの鉢は身体の障害物として残します。壁・建具・手すり・バルコニー引戸は歩行、飛行、ジャンプ中の移動を止めます。室ごとの天井、開口の上端、バルコニーの上階スラブ下面で上昇を止めます。歩行速度は2.4 m/sです。

主な着地点はリビング南窓、ホームシアター、玄関、主寝室、茶室、書斎です。寸法と納まりの現行正本は[70階住戸の設計資料](residence/residence-70f-design.md)と[70階住戸の平面・展開図PDF](residence/residence-70f-drawings.pdf)です。[50階住戸PDF](residence/residence-50f-drawings.pdf)は過去案の比較資料です。現行の受け入れ条件は70階住戸の設計資料を基準にします。設備は「メニュー」→「設備を使う」で部屋・種類から選び、近接操作はEまたはXRの近接決定から開きます。localとremoteは同じcontrolを使います。[利用手順](exploration.md#都心の70階住戸) · [実section/control型](../src/coast/ResidenceControlTypes.ts)

壁・戸・家具の変更では、図面、描画寸法、衝突判定、着地点、音響開口の状態を同じ平面で確認します。[住戸の移動・間取りテスト](../scripts/residence-navigation.test.mjs)、[住戸ブラウザーテスト](../scripts/residence-browser.test.mjs)、[住戸音響テスト](../scripts/residence-audio.test.mjs)が主な入口です。視線・街区寸法の詳細は設計資料を正本とします。

### 映画館シアター（大） — `cinema`

[cinemaLayout.ts](../src/coast/world/cinema/cinemaLayout.ts)が幕、20列の客席、段床、通路、車いすスペース、出口、移動先の共通配置データを持ちます。室内寸法は40 × 57 × 22 mです。スクリーンは16:9の30 × 16.875 mで、中心は前方床から9.8 mです。通常席580席と同伴席8席、車いすスペース8か所で596人分の位置を用意します。

[CinemaWorld](../src/coast/world/cinema/CinemaWorld.ts)が座席移動、上映、館内照明、空間音響をまとめます。[cinemaNavigation.ts](../src/coast/world/cinema/cinemaNavigation.ts)は段床と通路の支持高さを同じ配置から作ります。映画館内の歩行は3.2 m/sです。座席は[共通方針](#家具と身体移動)に従って身体が透過し、背もたれを歩行の障害物や着地面に使いません。飛行中もスクリーン手前と客席側の外周で止まり、天井と梁の下まで上昇できます。

側壁・後壁・天井のスピーカーと支持材への接近は、[筐体と取付の共通形状](cinema/cinema-speaker-mounts.md)を接触判定の基準にします。上部の[還気口・コファーの殻とダクト](cinema/cinema-ventilation.md)も描画と同じ体積で判定します。放射面の中心と向きは音響定義に合わせ、室全体の移動範囲を機器の高さで切り詰めません。飛行時の接触には、共通Controlsが頭部中心のYとクリアランスを渡す3D経路判定（[共通飛行の更新 #286](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/286)）が必要です。2引数の呼出しだけでは機器との接触を判定できません。静止中の1:1頭部追跡は通常移動の停止と区別し、その頭部から見える内側・上・裏面も検証します。対象版の統合と実動の確認範囲は[検証記録](cinema/cinema-reevaluation-verification.md)に記します。

出口の扉と表示灯は館内の造作です。館外への移動は「メニュー」→「移動する」で行います。

着地点は中段中央、前方中央、後方側席、車いす席です。中段中央（R09）の床高は3.25 mで、座位からの幕幅は水平約48°、幕中央への仰角は約9°です。後方側席（R20）の床高は7.39 mで、幕中央への仰角は約1.4°です。横通路の床高は前から0、2.80、5.655、7.39 mです。R08・R15の車いすスペースと左右の扉までは、横通路を通じて同じ高さの床でつながります。同一ワールド内の座席移動は[cinemaSeatTransition.ts](../src/coast/world/cinema/cinemaSeatTransition.ts)で画面を覆う遷移をはさみます。現行の寸法・配置は[基本設計PDF](cinema/cinema-floor-plan.pdf)、照明と音響の設計は[設計PDF](cinema/cinema-light-sound-design.pdf)を参照してください。

座席・段・出口を変える場合は、`cinemaLayout` を配置の単一基準として描画とナビゲーションの両方から使います。[ナビゲーションテスト](../scripts/cinema-navigation.test.mjs)、[照明・音響テスト](../scripts/cinema-lighting.test.mjs)、[映画館ブラウザーテスト](../scripts/cinema-browser.test.mjs)で利用経路を確認します。

### 商業アトリウム

[配置定義](../src/coast/world/atrium/atriumLayout.ts) を建築、支持面、環境音と共有します。地上共用部は幅22.8 m、奥行き63 m。ソファ `(-2.70, -29.70)` の眼高は1.20 mで、通路側を向きます。「正面通路」は原点、立位、仰角約7°、縦視野角42°です。写真の消失方向、ソファ、曲階段下端、立面の縦線から制作寸法を求めました。天窓の輪郭は、高さ17.10 mの仮定面に写真上の点を逆投影して楕円を近似しました。実装値は中心 `(0.565, -44.92)` m、半径9.56 mと13.17 m、Y軸回り約22°です。 [単視点からの寸法推定](https://www.robots.ox.ac.uk/~vgg/publications/1999/Criminisi99/) · [専門書の実装事例](learning/atrium-case.md#商業アトリウムの実装で確かめたこと)

共用部は一人で散策する空間です。原画方向には左右9店と正面奥2店を通路から見渡せます。各店の入口の引き込み、床、奥壁、什器の位置は [1階テナント内装詳細設計](atrium/tenant-interior-design.md) の [寸法データ](atrium/tenant-interiors.json) に合わせています。左の衣料店はラックの背後に陳列台や試着室が見え、右手前の小物売場ではガラス、吊り装飾、商品、奥棚が手前から重なります。中央の展示島3基とソファの間も共用部から見渡せます。

ソファは原画と反対の `+Z` を向きます。この方向の施設は写真から確認できないため、[ソファ正面の施設設計](atrium/sofa-facing-facility-design.md)として独自に設計しました。固定ガラスの奥に室内光庭、着座右の西側に装丁・書籍の店、着座左の東側に生活工芸の店を配置します。上階には読書室、素材展示室、小サロンが重なります。W・E店は実際の入口から店内へ歩けます。光庭・資料展示室・上階用途室は固定窓越しに見る区画です。ソファの位置・向きは維持します。

主階段は下端の幅約5 mから絞り、初めに右へ寄り、昇降塔の手前で左へ回り込んで西回廊の9.15 mへ着きます。西回廊の奥に続く階段でもう一層上がり、13.55 mの回廊へ渡れます。高さ4.55 mの回廊は手前で吹抜け側に張り出し、奥に向かって開きます。この回廊と奥の張り出しは景観と音の遮蔽に使います。[支持面](../src/coast/world/atrium/atriumNavigation.ts)は、踏面と同じ経路を連続した高さでたどります。地上の通路と回廊が上下に重なる場所では、現在の足元から到達できる支持面を選びます。[店舗内の移動](atrium/tenant-interior-design.md#店舗内の歩行と支持)は、実床の和集合と入口・固定窓・側奥壁、机・座席を除く有限の什器に接続します。昇降塔、閉じた用途室と手すりの境界も維持します。

[回廊と建築](../src/coast/world/atrium/atriumShell.ts)、[天窓の立ち上がりと昇降塔](../src/coast/world/atrium/atriumRoof.ts)、[階段](../src/coast/world/atrium/atriumStair.ts)、[店先](../src/coast/world/atrium/atriumRetail.ts)、[家具](../src/coast/world/atrium/atriumFurnishings.ts)を個別に編集できます。天窓には青い縦窓と上面の桟を置き、手前に昇降塔の上端を重ねます。回廊の庇と階段の側板は、光が器具から離れるにつれて弱くなる勾配を持ちます。店舗の照明は正面のケース、側面の木壁、奥の棚で光る位置を変えます。 [壁や天井を使う間接照明](https://www.erco.com/en/knowledge/fundamentals/indirect-lighting/)

不透明な静的meshは、[描画の統合処理](../src/coast/world/atrium/atriumBatches.ts)で材質・頂点属性・indexの有無・layer・影の授受・renderOrderが一致するものをまとめます。旧来の8×4.55×12 m区画で3個以上だった統合対象だけを区画越しにまとめ、旧区画の1〜2個のmeshは元のgeometryとモデル変換を保ちます。これにより、その面だけ新たにCPUで頂点変換してFloat32へ書き戻す変更を避けます。

透過・transmission、instance、skinning、morph、アニメーション更新、独自の描画・影callbackや影材質を持つ物は独立した所有を保ちます。取り外したgeometryは、同じ描画rootに使用中のmeshが残らない場合だけ破棄し、材質は共有します。

起動時のinventoryは論理頂点・index・InstancedMesh・材質数と共有bufferの配列bytesを数えます。配列bytesはプロセス全体のメモリやGPUのVRAM使用量ではなく、mesh数の削減だけでも画素の一致や一定fpsは保証しません。[属性と画素精度の違い](learning/modeling-materials.md#頂点の同値と画素の同値を分ける)

新設施設の寸法は [`atriumFrontPlan.ts`](../src/coast/world/atrium/atriumFrontPlan.ts)に集約しています。[閉じた建築とガラス](../src/coast/world/atrium/atriumFrontShell.ts)、[店内・上階の内装と照明](../src/coast/world/atrium/atriumFrontInteriors.ts)、[植床・樹木・低植栽](../src/coast/world/atrium/atriumFrontGarden.ts)、[素材](../src/coast/world/atrium/atriumFrontMaterials.ts)を編集し、[`atriumFrontCommons.ts`](../src/coast/world/atrium/atriumFrontCommons.ts)で統合します。光は4点の実光と局所の拡散受光近似を組み合わせ、一括点消灯へ接続します。庭の鑑賞光G2だけが静的な影を持ち、品質切替や点灯に伴う必要な更新後は同じmapを使います。棚や脚などの接点は、新設受光面の形状に対応する[間接光の遮蔽近似](../src/coast/world/atrium/atriumFrontOcclusion.ts)を適用します。育成用の設備は造形上の予約にとどまり、昼夜とも消灯します。画面輝度から実植物の育成性能や照度を保証する設計ではありません。

床は石板の中央から色・法線・粗さを取り、1.35 m角の板と通路沿いの淡い帯を割り付けます。通常画面とXRの高品質ではカメラを床に鏡映し、粗さに応じて反射の輪郭を広げます。XRは各眼の反射画像を使い、軽量とcaptureのcoverage外では各眼の反射方向から庇、店先、天窓の光を近似します。両方の反射に一括点消灯が反映されます。 [床の実装](../src/coast/world/atrium/atriumFloor.ts) · [素材の出典](../public/atrium-materials/ATTRIBUTION.md) · [WebXRのビュー](https://www.w3.org/TR/webxr/#xrview)

[店舗照明](../src/coast/world/atrium/atriumTenantLighting.ts)は、設計座標に合わせた灯具と棚の光を組み合わせます。黒枠の衣料店と右手前の小物売場には室内を照らす光源を各1点置きます。一括点消灯はこれらの光源、棚・縦光の発光、床に映る店舗の光に連動します。

[音響の実装](../src/coast/world/atrium/atriumAudio.ts)は、左右と上階の換気、1階カフェのカウンター下と上階の設備を別の位置から鳴らします。[伝搬の計算](../src/coast/world/atrium/atriumAcoustics.ts)は、店舗の開口、固定ガラス、入口の袖壁を設計と同じ座標から求め、通過する直接音と初期反射の高域・音量を調整します。石床、ガラス側の壁、回廊の床面と軒裏からの初期反射は、経路差に応じた遅れと方向を持ちます。ソファ正面の固定ガラスも共有寸法の有限面で反射を計算し、枠・不透明な支持柱・ガラスのない隙間では成立させません。新たな群衆音、店舗音楽、水音は追加しません。後期残響の設計値は吹抜け側1.86秒、低い天井の周辺0.95秒です。ソファの敷物や回廊の下に近づくと短い応答の比率が増え、歩行音にも反映されます。類似施設の測定を参考にした仮想空間の設定です。 [商業施設の残響実測](https://www.mdpi.com/2076-3417/10/3/1170) · [音源の生成と出典](../public/atrium-audio/ATTRIBUTION.md) · [鏡像法](https://pubs.aip.org/asa/jasa/article/65/4/943/765693/Image-method-for-efficiently-simulating-small-room)

### 湖畔の広間

[配置定義](../src/coast/world/lake/lakeLayout.ts)を建築、移動、音の境界に使います。`hall` は正面の比較視点、`west-window` と `east-window` は室内から浅瀬を見下ろす位置です。旧い着地点IDからも同じ室内の窓辺へ移れます。[移動判定](../src/coast/world/lake/lakeNavigation.ts)は湖側の窓、背面と左右の壁で歩行を止めます。低卓の位置は通常操作でもWebXRでも通過できます。

[広間](../src/coast/world/lake/lakeHall.ts)、[岩盆と石の環](../src/coast/world/lake/lakeBasin.ts)、[空と移流する雲](../src/coast/world/lake/lakeSky.ts)、[水面と水底](../src/coast/world/lake/lakeWater.ts)、[鳥と魚](../src/coast/world/lake/lakeWildlife.ts)を別々に編集できます。水面は通常画面で空と外の地形を縮小鏡映し、XRの高品質でも同じ対象を眼ごとの画像へ描きます。XRの軽量では各視点の方向から空の反射を近似します。[対象と画像の所有](#実眼反射と近接陰影)を参照してください。

湖畔専用の操作は「音・環境を整える」→「太陽と月」「湖畔の設置物と演奏」から開きます。設定は `lumen-pilgrimage:lake-settings` に保存します。布団と灯籠は既定で収納し、月は既定で表示します。太陽と月の方位・高度は時間帯ごとに保持し、対応する空、照明と水面反射へ適用します。月を隠すと円盤と反射が消え、夜の基礎照明は継続します。 [設定の実装](../src/coast/world/lake/lakeSettings.ts)

[音響](../src/coast/world/lake/lakeAudio.ts)は水と鳥の距離、固定ガラスの遮蔽と両端の換気ルーバーを参照します。床の位置から畳と板の足音を選びます。形や寸法の根拠と確認条件は [湖畔の広間の設計](lake/lake-hall-design.md) にまとめています。

### 星渦の大広間

[平面・断面と構図](sidereal/hall.md)に対応する[配置定義](../src/coast/world/sidereal/siderealLayout.ts)を移動・造形・音源で共有します。撮影点から欄干の手前まで、広間を歩いて流れを観察できます。歩行速度は通常画面で4.4 m/s。左右各3か所の階段で側廊へ上がれます。デバッグ用の飛行は左右のテラス内だけで切り替え、飛行中は壁・アーチの張り出しと流体に近づきすぎないように制限します。

[大広間](../src/coast/world/sidereal/siderealHall.ts)は[石材と部材](../src/coast/world/sidereal/siderealStone.ts)、[柱式・格天井](../src/coast/world/sidereal/siderealOrders.ts)、[橋脚・内輪の浮彫](../src/coast/world/sidereal/siderealReliefs.ts)を組み合わせます。[床の鏡映](../src/coast/world/sidereal/siderealFloor.ts)はカメラごとに軽量576×324、高品質1024×576の画像を保持。62 ms、24 ms を目安に更新し、点灯や昼夜の変更は即時反映します。[外界](../src/coast/world/sidereal/siderealFlow.ts)は非等間隔の立体面から[中心へ向かう渦](../src/coast/world/sidereal/siderealAccretion.ts)を立ち上げます。[外周の密度と光](sidereal/outer.md)は、左右の起伏・頭上を通る流線に沿って移り変わります。欄干へ歩くと、手前で裂ける薄膜や渦の奥の星野との距離差が見えます。

[音響](../src/coast/world/sidereal/siderealAudio.ts)は前方2点の流体と飛行直下、遠い渦を定位させます。歩行に応じて石の打音と残響を重ねます。種類別音量は流体が `water`、渦が `wind`、歩行が `footsteps`。素材条件は[配布台帳](../public/sidereal-materials/ATTRIBUTION.md)にまとめています。

### 水都・霞ノ宮

[全域設計](kasumi/town.md)と[共通寸法](../src/coast/world/kasumi/kasumiLayout.ts)から両岸の通り、階段、町家と拝所を構成します。通常画面の歩行は4.7 m/sです。見晴らし橋、太鼓橋、水門上の広場で東西を行き来できます。高欄の外、山上の石環、商家の上階と外周の建物は遠望用です。入水と飛行はありません。

[場面](../src/coast/world/kasumi/KasumiWorld.ts)が[照明](../src/coast/world/kasumi/pigments.ts)と[反射](../src/coast/world/kasumi/canal.ts)を更新し、視点ごとの鏡像を分離します。[音響](../src/coast/world/kasumi/kasumiAudio.ts)は川を `water`、風・鐘・風鈴を `wind`、木床と石の歩行音を `footsteps` に割り当てます。接地後の移動距離から歩を数え、開口から屋内へ入るにつれて外の音量と高域を落とします。

## 共通の変更経路

- 起動先、到着ID、時間帯の引き継ぎは [explorationRoute.ts](../src/coast/explorationRoute.ts)、[main.ts](../src/main.ts)、[CoastApp.ts](../src/coast/CoastApp.ts)、[coastDestinations.ts](../src/coast/coastDestinations.ts)、[ExplorationViews.ts](../src/coast/ui/ExplorationViews.ts)を追います。別ワールドへ座標を直渡しせず、移動先IDと時刻をURLへ渡します。[海岸・展望台のブラウザーテスト](../scripts/coast-browser.test.mjs)にURLと描画時刻の既存例があります。
- [ルート判断と着地点検索の単体テスト](../scripts/exploration-route.test.mjs)は未知のワールドを海岸へ戻す判断と、未登録・他ワールドの `place` が着地点に解決されないことを確認します。このテストは純粋な選択と検索を対象とし、無効な `place` でブラウザー起動した際に `CoastApp` が既定着地点へ移る画面挙動は確認しません。既存の[ブラウザーテスト](../scripts/coast-browser.test.mjs)は `scene=expedition` の旧URLと通常のURL・時刻保持を確認します。
- 移動入力、フォーカス、移動の解除は [CoastControls.ts](../src/coast/CoastControls.ts)、[CoastApp.ts](../src/coast/CoastApp.ts)、[ExplorationUIHost.ts](../src/coast/ui/ExplorationUIHost.ts)と[共通dispatch](../src/coast/ui/ExplorationDispatch.ts)を追います。モニター表示・VRとの競合条件は[monitorView.ts](../src/monitor/monitorView.ts)と[monitorXR.ts](../src/monitor/monitorXR.ts)も確認します。[操作単体テスト](../scripts/coast-controls.test.mjs)と[WebXR模擬入力テスト](../scripts/monitor-xr.test.mjs)があります。
- 時刻、照明、音響、フレーム更新の接続は [CoastApp.ts](../src/coast/CoastApp.ts)から各 `*World.ts`、[CoastAudio.ts](../src/coast/CoastAudio.ts)へ追います。地形・住戸・映画館の編集先と専用テストは、以下の各ワールド節にまとめています。

実commandとview候補、scene専用入力、機微readonlyの対応は[操作台帳](interaction-catalog.json)から追えます。これは現在のsource定義と登録IDの閉包です。操作の成功、初見での理解、4K判読性、物理HMD・音質・性能の確認結果は[検証手順](verification.md)で分けて扱います。

### 単体テスト

`npm run test:coast`、`npm run test:residence`、`npm run test:cinema` は地形・ナビゲーション・音響などのモジュール契約を確認します。対象に合わせて該当コマンドを選びます。スクリプトと対象範囲は[検証手順](verification.md)を参照してください。

### ブラウザー試験

探索や移動の変更ではビルド後に `COAST_CHROME_CHANNEL=chrome npm run test:coast:browser` を実行します。住戸・映画館を変更したときは[検証手順](verification.md)の該当ブラウザーテストを選びます。ここでの試験はPlaywrightによる自動操作です。WebXR入力は模擬セッション、モニターの画面取得は合成メディアと差し替えた `getDisplayMedia()` を使います。

### 実機確認

物理ゲームパッドの両スティック・ボタン、実機ヘッドセット上のWebXR、音響機器での定位や音割れを[実機確認手順](verification.md#実機での確認)に沿って確かめます。OSの画面・音声共有はブラウザーの許可操作も必要です。Windows機での画面取得・音声・PCVRは未確認です。自動試験の説明は実機での確認結果を意味しません。実施した検証は対象HEADと条件を作業記録に残します。

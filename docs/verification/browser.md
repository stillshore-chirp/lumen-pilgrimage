# ブラウザーの準備と回帰試験

[検証の入口と選択表](../verification.md#ゲートの選び方)

## ブラウザでの回帰テスト

**入力の隔離**　通常の自動撮影と巡回は専用のヘッドレス環境で行い、入力は検証ページ内に限定します。作業中のブラウザーやOSのポインター、前面ウィンドウ、システム音量を操作しません。捕捉が他の作業に干渉し得る場合は、ページ内で捕捉状態を模擬し、実際の捕捉・解除を要する試験は隔離できる環境で別に実施します。模擬した入力と確認範囲を記し、ネイティブ入力の試験を模擬で合格にしません。

海岸の歩行・音声・再読み込みを通す試験とワールド往復試験は、それぞれ全体120秒の有限枠を使います。共有映像配置の9組の画面寸法/倍率と7退出経路を通す試験は全体360秒です。個々の入力・待機の既存期限は維持し、全体の長さを操作応答の測定と混同しません。固定stageと経過時間、TestContextの取消による所有pageの終了を記録します。展望台の姿勢検証は、基準高度に石面の±1.5mm差があるため、実navigationの支持面に対する眼高を1mm以内で照合します。

[自動検査用の起動処理](../../scripts/isolated-chromium.mjs)を通し、通常のページ、ブラウザーコンテキスト、専用プロファイルのいずれも無音のヘッドレス実行にする。各ページの初期化時に Pointer Lock を模擬する。検査用の Vite サーバーでは [CSP の sandbox](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox) でもポインター捕捉を許可しない。通常の起動、配布物、利用者が操作する PCVR 専用ランチャーは対象外。自動検査で確認するのはページ内の状態と操作の遷移であり、OS 上の実捕捉・解除は確認範囲に含めない。[起動と隔離の回帰検査](../../scripts/isolated-chromium.test.mjs)

ブラウザー試験は、`dist/` を Vite のプレビューサーバーから開くため、実行前に `npm run build` を完了させます。`COAST_CHROME_CHANNEL=chrome` はインストール済みの Chrome を選びます。Playwright 付属の Chromium を使う場合は、必要に応じて `npx playwright install chromium --no-shell` を一度実行します。各試験は Playwright で自動操作し、実機の入力機器や音響機器は使いません。インストール済み Chrome で描画や操作の待機がタイムアウトする場合は、Playwright が指定する Chromium でも条件をそろえて確認できます。

景観探索のブラウザテストはビルド後に MacBook の Google Chrome で `COAST_CHROME_CHANNEL=chrome npm run test:coast:browser` を実行します。Playwright の Chromium を使う場合は、次のコマンドで準備と実行ができます。

```sh
npx playwright install chromium --no-shell
npm run test:coast:browser
```

海岸の協調生成は、`scripts/cooperative-build.test.mjs`、`coast-surface-build.test.mjs`、`coast-vegetation-build.test.mjs`、`coast-world-build.test.mjs`、`coast-scenery-assets.test.mjs` を標準の海岸ゲートへ含めます。法線は独立したThree実装との全byte、生成順序・属性/index・材質・再入・取消・GLTFの遅延/失敗・親の古い候補の解放を確認します。同じgeneratorの同期/非同期一致だけでは変更前との同等性にならないため、採用時には旧版と候補の独立したgeometry/instance/材質/LOD比較も残します。browserでは構築中の実XR callback・動く頭部の両眼・同じRTC/PCMの継続と、完成後の最初のframeを分離して記録します。

ブラウザテストは、海岸と丘陵展望台の描画・音響・移動と時間帯の引き継ぎを確認します。足音は住戸と映画館も含めた全4ワールドで、歩行時の Web Audio 出力、静止・飛行時の発音停止、環境音との独立したオン・オフ、0% での消音を確認します。展望台ではデッキ、外周の石畳、階段で使われる音も比較します。全体・種類別音量のワールド間の保持、コンテキスト中断からの再開、音量と視野角はそれぞれ目的別の画面で操作し、狭い画面での収まりも検証します。「音・環境」の音量画面を開いて375×740から667×375へ切り替え、本文をスクロールして種類別音量を操作でき、戻る・閉じるが画面内に残ることも確認します。音声の開始待ちにオフへ切り替える操作、模擬した自動再生制限下の再開、模擬したBFCache復帰通知による音量とオン・オフの再適用も確認します。

直接起動時は、フォーカス通知とフォーカス状態の反映の順を変え、環境音をオンにする前に `W` `A` `S` `D` で視点が動くことを確認します。林の休憩所と展望台のベンチは歩いて通過し、展望台の階段と手すりも確認します。夜の展望台では前方の地上の虫の信号を計測し、昼に戻すと静まることを検証します。過去の直接起動 URL で開いた場合も自然景観探索が起動することを確認します。

展望台の踊り場は実デッキの接触形状を使い、記録された同じ開始姿勢とgamepad入力で144Hz・60Hzの下降をCPU検証します。到着半径0.27m・15秒・下階の高さを維持し、18.5mmの目地下りを通過できることと欄干2箇所が身体を止めることを照合します。大きい移動刻みだけで目地の接触不良を見落とさず、ブラウザー側でも元の階段経路を確認します。

`COAST_SCREENSHOTS` に画像の出力先を指定すると、潮だまり沿いの東散策路を歩いて、棚滝の同じ位置を昼夜で撮影できます。昼は飛沫と虹の位置、夜は色帯が消えることを見比べます。

ワールド照明は、海岸・展望台・住戸・映画館のブラウザー試験で、同じ時刻・視点で点灯前後の描画を比較します。住戸では区画・器具の状態と「既定」での復帰、映画館では場内灯の切り替えと上映・清掃・非常点検の共存も確認します。

住戸はビルド後に `COAST_CHROME_CHANNEL=chromium npm run test:residence:browser` で確認します。直接起動の移動とソファの通過、ジャンプと飛行からの着地、飛行中の居間の天井と窓の停止、南窓の昼夜と描画切替、ワールド間移動、主寝室からバルコニーへの往復、手すりと引戸開閉時の Web Audio の信号変化を確認します。`RESIDENCE_SCREENSHOTS` に出力先を指定すると、窓辺とバルコニーの描画に加え、検証用ページでソファ位置・眼高1.15 mからの眺望を記録します。座位の撮影は縦視野角60°で、下向き17°と、足元側も含めた下向き24°を使います。

水栓の現地操作だけを直接確認するときは、ビルド後に次を実行します。通常画面のE・設備ボタンと模擬XRで9箇所の水流状態・実表示・メニュー非表示、重複入力と追跡喪失時の取消、遠隔操作との状態共有を確認し、洗濯機・電子レンジの詳細入口も回帰確認します。物理HMDの操作感は所有者の運用確認へ分けます。

```sh
node --test --test-name-pattern="nearby water outlets switch directly|nearby appliances open individual" scripts/residence-browser.test.mjs
```

住戸の既定ブラウザーは現在のPlaywright同梱Chromiumです。起動前に、Playwrightが選んだ実行ファイルと実際の子プロセスを照合し、同梱版は `browsers.json` の版とも照合します。`COAST_CHROME_CHANNEL=chrome` などの明示選択も維持し、そのチャネルの実行ファイル・実バージョンを別条件として記録します。特定のブラウザーバージョンや描画バックエンドを恒久的に固定しません。許可した起動フラグとheadless状態の一致を確認し、ページでは実際のapp canvasのrenderer・内部描画寸法を取得します。起動待機は有限の検証予算であり、製品の起動性能の目標値ではありません。

平面図からの設備選択と遠隔操作を変更した場合は、次の3ケースに絞って、メニューと現地操作の同期、3サイズの一覧・スクロール・キーボード、実設備の位置と状態を確認できます。

```sh
COAST_CHROME_CHANNEL=chromium RESIDENCE_SCREENSHOTS=/tmp/residence-spatial \
  node --test --test-name-pattern 'the residence (menu opens individual controls|remote directory keeps its bounds|plan selects real rooms)' \
  scripts/residence-browser.test.mjs
```

この3ケースは音声グラフの広域観測器を使わず、描画カメラと必要な実シーン・制御参照だけを観測します。元の配布chunkと参照観測を挿入した応答のhashを分け、観測用応答を未改変の配布物と扱いません。各APIと診断・終了処理には外部期限を設け、応答が止まった場合も所有するブラウザー子プロセスだけを終了します。設備一覧の高さは各カテゴリが選択されている間に検査します。純キーボード条件ではマウスを背景へ退避します。複合条件では実Tabで器具へ移動し、別の操作をhoverしてもキーボード対象が維持され、Spaceによる実操作後の位置印・説明が操作した器具へ戻ることを確認します。375pxでも実Tabで対象へ移動し、スクロール後のフォーカス枠が画面内に見えることを記録します。ワールド間移動は通常の文書navigationと同じ文書内での置換を区別し、移動先で古い住戸UIが残らないことを確認します。

住戸の近接陰影と反射を変更した場合は、茶室の高い取次から天井際、低い位置から部材の接触、寝室の枕と背板、洗面台と鏡を同じ実カメラ・時刻・品質で比較します。視点を小さく並進・回転させ、低周波の斑と規則的な筋、薄い吊材の周囲の明暗変化を確認します。診断用の陰影無効化は原因の切り分けに使い、通常表示へ戻した画像で品質を判断します。標本化の方向だけを比較するときは、深度・法線、20標本、フィルター、描画先画像の寸法を同一に保ちます。

初回起動、画面サイズ変更、`WEBGL_lose_context` による喪失と復元、軽量への切替、高品質への復帰を別の状態として記録します。旧世代のtexture・framebuffer・renderbufferへの削除や再利用、未生成shadow samplerの型不一致がなく、主カメラの影の生成後に反射が戻ることを、GLの分類診断と有効な主描画の両方で確認します。診断は個人環境やコンソール原文を保存せず、固定のエラー分類、所有画像の世代、入力版へ限定します。模擬XRでは高品質の眼別反射・近接陰影、軽量での追加処理の無効化、対象条件外の近似、終了後のdesktop画像再取得を分けて確認します。shader準備失敗と明示再試行も維持します。[近接陰影とcontextの単体検査](../../scripts/residence-screen-occlusion.test.mjs)

性能を比較するときは、影・反射・深度/法線・陰影積分・再構成を含む `prepareRender` 入口から最終主描画までの重複しないGPU区間を測ります。画像読戻し、DOM照会、ノード列挙、別の重い検査を区間から外し、同じ姿勢列、実viewport、時間帯、品質、shaderの増加、timerの有効性とdisjoint状態を記録します。主描画だけの時間とは比較せず、CPUのsubmit時間、GPU時間、音声制御と音声グラフ処理も分けます。局所120frameの結果を、実機の全frameやPCVRの期限保証へ拡張しません。

## モニター試験の切り分け

[入口](../../scripts/monitor-browser.test.mjs)がケースを順に登録し、[共通の準備と終了処理](../../scripts/monitor-browser/support.mjs)がブラウザーを管理します。ビルド後、たとえば移動中の接続と音の継続は `node --experimental-transform-types --test scripts/monitor-browser/cooperative-travel.mjs` で単独実行できます。単独確認の後、統合時は `npm run test:monitor:browser` で他の旅程とシェーダー・テクスチャ準備を含めて確認します。

[観測処理](../../scripts/app-observation.mjs)の `APP_OBSERVATION_BUNDLE_NOT_SEEN` は対象ファイルを取得できず、`APP_OBSERVATION_MARKER_MISMATCH` は挿入位置を一意に特定できなかったことを示します。検査対象のビルドと読込経路を照合し、製品側のエラーも独立に確認します。観測不能の項目を合格に含めません。

| 探したい検査 | 実装 |
| --- | --- |
| 接続と許可 | [connection](../../scripts/monitor-browser/connection.mjs) |
| 海岸構築中の音声と模擬XR | [cooperative-travel](../../scripts/monitor-browser/cooperative-travel.mjs) |
| 共有を保った移動 | [shared-travel](../../scripts/monitor-browser/shared-travel.mjs) |
| 映画館の投影 | [cinema-projection](../../scripts/monitor-browser/cinema-projection.mjs) |
| キャプチャ | [capture](../../scripts/monitor-browser/capture.mjs) |
| XRでの移動 | [xr-travel](../../scripts/monitor-browser/xr-travel.mjs) |
| XRの準備と再試行 | [xr-preparation](../../scripts/monitor-browser/xr-preparation.mjs) |
| 住戸の照明 | [residence-light](../../scripts/monitor-browser/residence-light.mjs) |
| 再接続と回復 | [recovery](../../scripts/monitor-browser/recovery.mjs) |
| PCVRの接続と移動 | [pcvr](../../scripts/monitor-browser/pcvr.mjs) |
| 同一端末 | [same-device](../../scripts/monitor-browser/same-device.mjs) |
| 映像経路 | [video-pipeline](../../scripts/monitor-browser/video-pipeline.mjs) |
| 住戸の音声処理 | [residence-upmix](../../scripts/monitor-browser/residence-upmix.mjs) |
| 配信中の音声処理 | [live-upmix](../../scripts/monitor-browser/live-upmix.mjs) |
| 映画館のゲイン | [cinema-gain](../../scripts/monitor-browser/cinema-gain.mjs) |

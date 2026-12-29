# 機器を使った運用確認

[検証の入口と選択表](../verification.md#ゲートの選び方)

## 実機での確認

この節と次節は所有者が運用中に使う手順です。[開発受け入れとの分離](../agent-harness.md#実機確認と開発受け入れの分離)に従い、実機を使う時期や結果報告をIssue・PRの完了条件にしません。対象版、機器・接続・設定、手順、実施状況、結果と限界を開発の受け入れ欄とは別に記録します。未実施の実機結果を合格へ置き換えず、機器で観測した不具合は再現条件とともに修正対象として評価します。

ゲームパッドの両スティックと上下・モード切替を試します。ヘッドホンでは滝との距離や視点を変え、定位と音割れ・途切れの有無を確認します。

足音は「種類別の音量」で歩行音をオンにし、環境音をオフにして確認します。同じ音量設定で、海岸の浜、丘陵展望台のデッキ・外周の石畳・東階段、住戸の木床とタイル、映画館の絨毯通路と段を歩きます。足音が足元から鳴り、材質によって着地と擦れの聞こえ方が変わります。立ち止まる、飛行する、歩行音をオフにする、歩行音を 0% にする各操作で足音が続かないことを確認します。音量とオン・オフは移動先の「種類別の音量」で確認します。

住戸の音を実機で確認するには、ヘッドホンで主寝室に入り、環境音をオンにして戸を閉めたまま聞きます。次に `E` で開けてバルコニーへ進み、南と東で音の方向が変わることを確認します。夜に切り替え、交通の間隔と室内外の音量差も聞き比べます。

映画館の本編と試映を対象機器で測定する項目は所有者の運用確認です。実機未測定だけで開発完了を止めず、アプリ内の出力・数値解析・模擬再生で実施した開発検証と区別します。WindowsのChromeでヘッドホンを使う場合と、同じPCからQuest Linkで入る場合に、中央席・側席・後方席で定位を確認できます。同期・長時間再生・フレーム時間を測る際は、[上映音響設計の参考測定](../cinema/cinema-sound-design.md#品質調整の参考測定)を参照してください。

### Windows PCVR

以下のWindows・Quest・GPUの確認は所有者の運用確認です。開発受け入れと分けて、機器・接続・設定と未確認事項を記録します。

WindowsのChromeが両眼の映像を描画し、Meta Horizon LinkがQuest 3への映像転送と頭部・Touch Plusの追跡を受け持ちます。Linkの対応GPUにはGeForce RTX 3080 Tiを含むRTX 30シリーズが掲載されています。 [MetaのWindows PC要件](https://www.meta.com/help/quest/140991407990979/) · [NVIDIAのRTX 30シリーズ一覧](https://www.nvidia.com/en-us/geforce/graphics-cards/30-series/)

1. WindowsにMeta Horizon LinkのPCアプリを入れ、アプリの「設定」→「一般」→「OpenXRランタイム」で「Meta Horizon Linkをアクティブに設定」を選びます。 [MetaのOpenXR設定と接続テスト](https://developers.meta.com/vr/documentation/unreal/unreal-link/?locale=ja_JP)
2. 初回は5 Gbps対応のUSB 3.2ケーブルで接続します。Quest 3のクイック設定で「Link」を選び、接続したPCを選んで起動します。無線の場合は同じ「Link」で「Air Linkを使用」を有効にし、PCとペアリングして起動します。 [MetaのLinkとAir Linkの設定](https://www.meta.com/help/quest/509273027107091/)
3. Windowsでリポジトリを開き、初回は `npm ci` を実行します。通常の `npm run pcvr` は毎回ビルドし、`127.0.0.1:4173` のプレビューと、インストール済みChromeの専用一時profileで互換設定のPCVR用URLを開きます。`npm run pcvr:compat` も同じ互換起動の入口です。既存のプレビューを使う場合は `npm run pcvr:browser` を実行します。ループバックのHTTPはChromeで安全なコンテキストとして扱われます。ChromiumのWindows OpenXR VRは既定で有効ですが、ランタイムが `XR_EXT_win32_appcontainer_compatible` に対応する必要があります。ADBやOSのruntime設定変更はランチャーに含みません。 [Secure Contextsのループバック規定](https://www.w3.org/TR/secure-contexts/#is-origin-trustworthy) · [ChromiumのOpenXR対応](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/README.md)
4. ページの描画品質は「高品質」から始まります。住戸で「VRの描画を準備しています。」が表示されている間は完了を待ち、準備に失敗した場合は「描画準備をやり直す」を押します。準備後に「VRを開始」を押し、Quest 3で左右眼の表示、頭を横に動かしたときの視差、Touch Plusの移動・旋回・メニューを確認します。VRを終了し、PCの通常画面とマウス操作に戻ることも確認します。

互換起動は `WebXRLayers`、`WebXRLayersCommon`、`WebXRGPUBinding` を専用Chrome内だけで無効にし、Three r184のbase layer経路を選ぶための入口です。一部のWindows/OpenXR環境でprojection layerの描画callbackが届かない場合に使います。Threeやブラウザーprototypeの書換えは行わず、sandbox・GPU・通常のVR許可操作を維持します。Blink featureのswitchは開発用機能で、Chrome更新に伴い変更され得るため、ゲームUIを開く前に `createProjectionLayer` が非公開になったことを確認します。設定が効かなければ固定のエラーで終了します。 [Chromiumのfeature定義](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/platform/runtime_enabled_features.json5) · [Blink switchの仕様](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/RuntimeEnabledFeatures.md#command_line-switches)

専用Chromeを閉じるか、起動したターミナルで `Ctrl+C` を押すと、その起動が所有するChromeとプレビューだけを終了します。`pcvr:browser` は接続先サーバーを停止しません。4173番ポートが使用中なら `pcvr`・`pcvr:compat` は別ポートへ移らず終了するため、既存配信には `pcvr:browser` を使います。毎回新しい一時profileを使うので、初回許可は起動ごとに必要になる場合があります。

Windowsで元のlayer公開状態と比較するときは `npm run pcvr -- --native-layers`、既存配信を使う場合は `npm run pcvr:browser -- --native-layers` を使います。接続先を変える場合は `--url=http://127.0.0.1:4173/?vr=pc` の形式で、ループバックHTTP・port・pathだけを指定できます。認証情報や外部URLは受け付けません。Windows以外の `npm run pcvr` は従来のビルド・strict portのプレビュー・既定browserでの起動を維持し、終了はターミナルの `Ctrl+C` で行います。比較用のlayerオプションはWindowsの専用起動向けです。

CPU回帰 `npm run test:pcvr` はURL、引数、専用起動、事前確認と所有資源の終了を検査します。API事前確認は `isSessionSupported()`、XRセッション、WebGL contextを作りません。feature設定によるnative layer選択・継続フレーム・表示・ミラー・再入場の確認は、対象Chrome／runtime版を記録した所有者の運用確認として実施してください。ランチャーの成功を材質・色出力の問題解消と扱いません。

HTTPSで配布したPCVR対応ビルドを使う場合は、WindowsのChromeで信頼済みのURLに `?vr=pc` を付けて開きます。すでにクエリがあるURLには `&vr=pc` を追加します。Quest 3では同じ手順でLinkを起動します。

VR中にXで操作画面を開き、「移動先」からワールドを移動し、ヘッドセットの表示と頭部追跡が続くことを確かめます。環境音をオンにし、音源に対して頭を回したとき、音の方向がQuest 3のスピーカーまたはヘッドホンで変わることも確認します。

「VRを開始」が使えないときは、Quest 3でLinkが起動していることを確認し、「VRの接続を再確認」を押します。再検出や描画準備のやり直しではVRを自動開始しません。準備が完了したら、あらためて「VRを開始」を押します。OpenXRランタイムを切り替えた後も検出しない場合は、Linkを起動した状態でChromeを完全に終了して開き直します。ChromiumのWindows実装はOpenXRインスタンスを再利用します。 [ChromiumのWindowsランタイム実装](https://chromium.googlesource.com/chromium/src/+/HEAD/device/vr/openxr/windows/openxr_platform_helper_windows.cc)

WindowsのChromeで `chrome://gpu` を開き、Graphics Feature StatusのWebGLが `Hardware accelerated` で、`GL_RENDERER` がRTX 3080 Tiを示すことを確認します。ここで確認するのはChromeの描画アダプターです。 [ChromeのGPU確認](https://developer.chrome.com/blog/supercharge-web-ai-testing)

有線の接続状態はLink PCアプリの「デバイス」→接続したQuest 3→「USBテスト」→「接続をテストする」で確認できます。実機記録には対象版、Windows・GPU・Chrome・Linkの版と設定、接続方式、両眼・追跡・Touch・音声の結果を残します。Macのブラウザー試験で使うWebXRは模擬セッションです。WindowsとQuest 3を組み合わせた実機確認は未実施です。GPUの描画性能、Linkの符号化・転送・復号、ヘッドセットの映像・音声・遅延は未測定で、模擬XRの結果から保証しません。 [MetaのLink接続テスト](https://developers.meta.com/vr/documentation/unreal/unreal-link/?locale=ja_JP)

## 仮想モニターの実機確認

共有音響の開発側確認では、`scripts/monitor-audio.test.mjs` と `scripts/monitor-pose.test.mjs` が左右の実表示縁、独立配線、出力切替後の同一音源・トラック保持を検査します。`scripts/cinema-audio.test.mjs` は共通設備表の57出力の配分、`scripts/atrium-audio.test.mjs` は館内18台・カフェ6台と入口／隔壁の伝搬を検査します。側壁・後壁・天井の取付48台と、幕裏・低域を含む共有音響57台は検証対象が異なります。

実ブラウザーの音声出力では、左右識別、モノラル、反相、無音、低域の位相合成、最大音量、近接・背面・移動・出力切替・品質切替を、同じ入力と耳位置で記録します。圧縮前後の有限値・ピーク・エネルギー、前方と拡散の到来順、尾の残り方、実時間の欠落と負荷を照合します。PCM測定、直接の試聴と独立評価、OSの画面共有・物理HMDの運用確認はそれぞれ別の結果として残します。

開発側の合成入力試験は `npm run test:monitor:browser` に含まれます。同じ解像度・動き・測定時間の15/30/60fps canvas入力で、取得・encoder・送信・受信・decode・videoフレーム更新・主カメラでの表示面draw・upload API提出を確認した新VideoTexture供給・VideoPlaybackQualityの表示/dropカウントを、3秒を目安とする同じ操作で、それぞれの実測期間に対して求めます。最終RTC統計応答の待機は、すでに閉じたrVFC・表示面の窓へ含めません。ブラウザー・GPU・表示更新と各段階の実測を記録し、設定値を到達値として扱いません。合成入力はOSの画面取得、HMDの実表示を証明しません。通常のCIは機能回帰と段階の計測を行い、環境負荷を含む60fps到達の判定は別に記録します。既定の機能回帰入力は320×180です。実利用に近いHD入力は `MONITOR_FRAME_SIZE=1280x720`（必要に応じて1920x1080）を追加し、同じ解像度で15/30/60を比べます。試験は元のcanvasの実pixel寸法・native track settings・encoder前後の寸法・最終video寸法を分け、同じサイズの入力から同じサイズの出力が届くとは仮定しません。`MONITOR_FRAME_WARMUP_SECONDS=15` で明示したencoder準備時間の比較もできます。60fpsの有限評価は `MONITOR_REQUIRE_60_FPS=1 node --test --test-name-pattern='15 30' scripts/monitor-browser.test.mjs` を使い、60入力の全段階と主カメラへの新映像供給について、丸め前の実測と60との差が観測窓の1フレーム相当以内かを確認します。これは端点を含む区間評価であり、常時60fpsや実画面を保証する判定ではありません。56fps台を60fps合格へ丸めません。通常は同梱Chromiumと既定の起動引数で実行し、実際のbrowser版・起動引数・backend分類を記録して、取得・送信・描画の制限を区別します。`MONITOR_BROWSER_GPU=metal` は原因を限定した比較用の明示オプションであり、起動成功やhardware利用を保証しません。

同じ端末では「この端末から共有」から配信画面を開き、画面選択と配信側承認を順に操作します。手動でコードを入れず接続でき、承認前に映像が届かないことを確認します。別端末では既存コード入力を使います。ポップアップ制限、2分を超えた受け渡し、拒否・停止後には手動コードまたは新しい共有で復帰します。

CPU回帰では、最終統計取得中に届く遅延callbackを窓へ混入させないことと、rVFC非対応で実際のThree fallbackが静止映像を再uploadしても新映像fpsを未取得とすることを確認します。後者でも描画・uploadは計測でき、未取得と0fpsを区別します。

接続後は動きのある入力を表示し、対象の映像面を視野内に保ち、対象ページを前面に置いて両側の「映像の滑らかさを計測」を実行します。取得元が低fpsなら入力・OS側、取得が高く送信が低ければencoder/帯域側、受信・デコードが高く映像更新が低ければ表示側を調べます。表示された制限理由はブラウザーの報告であり、未報告を無制限と断定しません。両側で別々に実行した値の厳密な同期は保証しません。OS・ブラウザー版、入力の解像度と動き、前面/背景、実測区間を合わせて比較します。

映画館を実機で確認する場合は、`?world=cinema` で起動して中段、前方、後方の席を順に選びます。タブを共有し、画面の白いフレームと同期するクリック音を再生します。ステレオ出力と映画館の空間音響で、同じ機材を使って追加遅延を比較します。VRでは首を振って幕と音源の方向が一致するかを確認し、暗転時の段鼻や出口の視認性と、明暗の切り替え時のちらつきを個別に記録します。実機の耳元音圧と表示輝度は較正した機器で確認します。

### Macの画面と音声

1. `npm run dev` で起動し、Chromeの2タブで同一のローカルURLを使います。[操作の手順](../exploration.md#仮想モニター) に沿って、開発用のウィンドウを一つ選択してペアリングします。ウィンドウ内でスクロールし、景観内の映像が更新されるか確認します。「共有を停止」で映像が消え、再接続案内が出ることも確認します。
2. Chromeが画面を取得できない場合は、macOSの「システム設定」→「プライバシーとセキュリティ」→「画面収録とシステムオーディオ録音」でChromeの許可を確認します。初回はChromeが再起動を求める場合があります。[Appleの画面収録の設定](https://support.apple.com/ja-jp/guide/mac-help/mchld6aa7d23/mac)
3. 音の出るテスト用Chromeタブを共有し、選択画面で音声共有を有効にします。視聴側の「モニター音声」で聞こえ方が切り替わることを確認します。オンにした状態で配信側を「両方」「PC側のみ」に切り替え、視聴側の出力を聞きます。「VR側のみ」は対応するタブを選び直し、PC側と視聴側を別々に聞きます。ウィンドウや画面全体の音声は、同じダイアログが音声共有を提示した場合に試します。

自動テストでは合成メディアでの伝送・描画・音声切替を確認できます。macOSの実画面選択とOSの音声経路には、対話型の共有ダイアログと利用者の許可が必要です。

### 別端末とVR

信頼済みLAN内で視聴端末と配信端末から同じHTTPS URLを開きます。サーバーに指定する名前またはIPと一致する証明書を用意し、両端末で発行元を信頼できる状態にします。秘密鍵と証明書はリポジトリ外に置きます。

```sh
npm run build
VIRTUAL_MONITOR_TLS_KEY=/path/to/lumen.key VIRTUAL_MONITOR_TLS_CERT=/path/to/lumen.crt npm exec -- vite preview --host 192.168.1.20
```

`192.168.1.20` をサーバーのLANアドレスに置き換え、表示されたポートを使って接続します。開発サーバーなら同じ環境変数で `npm run dev -- --host 192.168.1.20` を使えます。シグナリングにはこのViteサーバーが必要です。 `dist/` の静的配布では景観探索を起動できます。別端末同士の通信には、LANで相互に到達できることも必要です。[Viteのプレビュー設定](https://vite.dev/config/preview-options)

Quest 3 では純正のブラウザーで動作を確認します。LAN上のHTTPSを用意できない開発時は、開発者モードでUSB接続し、Android Platform Toolsの `adb devices` に機器が `device` と表示された状態で、`npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` と `adb reverse tcp:5173 tcp:5173` を実行します。ヘッドセットで `http://localhost:5173/` を開きます。USB転送はヘッドセット内の閲覧確認用です。別端末からの共有も試す場合は、両端末が同じHTTPS URLを開けるLAN手順を使います。 [MetaのUSB転送手順](https://developers.meta.com/vr/documentation/web/browser-remote-debugging/) · [Metaのlocalhost対応](https://developers.meta.com/vr/documentation/web/port-vr-xr/)

1. 共有未接続で「VRを開始」を押し、左右の映像と頭の追跡を確認します。頭を横へ向け、左スティックで見ている方向へ進みます。右スティックを倒したままにして、30°の旋回が1回で止まることを確認します。
2. Xで操作画面を開き、「移動先」から丘陵展望台の2階、住戸の主寝室、映画館の座席へ移動します。各着地点、昼夜、座席の視点高を確認します。住戸のバルコニー引戸を右トリガーで操作します。映画館で試映し、頭の向きに応じた音の定位を確認します。
3. 「音・環境」の照明操作でワールド照明を点灯・消灯し、既定に戻します。終了して通常画面の描画とマウス操作に戻ることを確認します。
4. 共有映像を接続して開始・移動・終了を試します。VR内の「画面共有」から共有音声をオフ・オンにし、動画と音声が同じ接続で続くことを確認します。グリップ、手のピンチ、両手での拡縮を試し、手を離すとモニターが固定されることを確認します。

住戸の向きによる描画は、ページを開き直し、`?world=residence&place=living-window&time=day` と `?world=residence&place=living-window&time=night` の両方で確認します。「VRを開始」が使えるようになったら入り、南窓から始めてテレビ側へ向きます。描画準備に失敗した場合は「描画準備をやり直す」で準備だけを再試行し、完了後に改めて「VRを開始」を押します。初めてテレビ側を向いたときと、元の向きに戻してからもう一度テレビ側を向いたときの追従を確認します。窓が片目の視野端に入るときも街が途切れず、キッチンを向いても映像が欠けたり追従が遅れたりしないことを確認します。主寝室から引戸を開けてバルコニーへ出入りし、昼にも窓とバルコニーの遠景を確認します。

展望台は `?world=overlook&place=main-deck&time=night` の中央デッキから街を向き、斜面や背後も見回します。上階でも左右に視線を動かし、建物の面と地形の境目で表示が飛ばず、視線に追従することを昼夜で確認します。

ブラウザー試験は模擬セッションです。Quest 3の機器上での接続と権限、フレームレート、レンズを通した表示、音声、物理コントローラーと手の追跡は実機で確認します。

### Windowsを配信元にする

LAN上の配信ページをWindowsのChromeで開き、同じコードで視聴先に接続します。Windowsでテスト用ウィンドウと画面全体をそれぞれ選び、入力した映像と音声が届くかを確認します。音声の有無は共有ダイアログと返されたトラックに従います。Windows機での取得・音声・PCVRは未検証です。

# 映像の伝送と遅延

[検証の入口と選択表](../verification.md#ゲートの選び方)

[接続・音声処理と住戸の出力](residence.md#住戸の境界と音の直接確認)・[機能別の試験](browser.md#モニター試験の切り分け)

## 確認項目

### 映像面の安定性と遅延の切り分け

[表示と計測の契約](../monitor.md#処理時間フレームの古さと間隔)を正本にし、変更した経路に対応する `node --test scripts/monitor-pose.test.mjs` と `node --test scripts/monitor-session.test.mjs`、ビルド後のモニターブラウザー試験を使います。CPUの合成カウンターや時刻を用いた判定と、実ブラウザーの伝送・描画・操作の結果を分けて記録します。

- **面と当たり判定:** 縦長・横長・正方形の実寸法を固定し、同じlive sourceでmute・pause・current data不足・寸法0を起こします。映像が状態表示へ替わり、以前のpixel/textureを参照せず、面の縦横寸法・姿勢・rayの内外境界が保たれることを確認します。繰り返しupdateと復帰、新解像度、浮遊/固定表示先切替を含めます。hide・切断・source/video交換・ended/error・終了/無効trackでは寸法も退役することを別に確認します。
- **配置UIと通常pointer:** 配置編集欄、上隅のメニュー入口を含むDOM全景で、中央の映像と実際にpointerが届く領域を確認します。表示された映像矩形の面内3点・面外2点を使い、pointerを通常の画面座標から操作して、面内でドラッグが始まり面外では始まらないことを確認します。UIを隠したり、検査のためだけにカメラや映像位置を移したりしません。幅50rem以上の左側・1列scrollと狭幅の既存配置をそれぞれ確認し、拡大・低高さでも先頭から末尾までの全操作へscroll/keyboardで到達でき、focusと実hitが一致すること、終了・復帰時に入力が残らないことを確認します。
- **一時停止と資源の寿命:** 同じ共有元のvideoをpauseし、playで復帰させ、同じ描画寸法・面内外の点で状態表示中と復帰後のhitを比較します。VideoTextureの退役・再生成と実際のGL資源解放、共有停止後のtextureとtrackを別々に観測します。一時的な表示用textureの解放を、共有のlive trackや音声の終了と混同しません。停止時は各所有者が表示資源と受信mediaを解放することを確認します。
- **時間と供給:** 同じ入力寸法・動き・音声mode・world・カメラ・前面状態・browser/backend・計測時間で比較し、fpsとともに符号化・packet待ち・buffer・受信から復号・decode・freeze、rVFC間隔と古さの分布・増減を保存します。欠測、各標本数、4096上限、実測区間を残し、重複する時間は合計しません。約60fpsで古い映像を供給する対照や不規則なcallbackを使い、平均fpsだけでは検出できない条件に計測器が反応するかを確認します。その合成対照は実接続の遅延改善の証明には使いません。
- **操作と終了:** 入力を配信元OSで行ったか、受信側の配置/掴み/UIで行ったか、通常画面かXRかを明記します。固定面を非編集中に見た条件と、実際のpointer/ray操作を分けます。停止・非表示・切断・取消・再接続、音声出力と音画同期、承認前にメディアを送らないこと、共有と表示面の独立した寿命を維持します。

開発用のHD映像・音画probeは、基準と候補の入力寸法・実decoded寸法・codec・約60fpsの供給、音声mode、worldと姿勢、前面状態、browser/backend、warmupと観測窓をそろえて比較します。probeの全pulse対応や試験成功は計測の完全性・機能回帰の確認であり、候補方式の品質合格とは分けます。採用条件は比較前に定め、結果を見て閾値や補償delayを変えて通しません。個別候補の工学的screenを、今後の全環境やWebXR知覚の一律許容値にはしません。

音画probeを選んで実行する入口は、ビルド後の `MONITOR_AV_SYNC_PROBE=1 node --test --test-name-pattern='bounded native flash and output PCM pulses' scripts/monitor-browser.test.mjs` です。詳細JSONを保存する場合は `COAST_SCREENSHOTS` に非公開の出力先を指定し、raw時計などを公開成果物へ自動同梱しません。未指定時の `t.diagnostic` は要約のみです。利用者向けの3秒診断とは別の、上限を持つ開発用観測として扱い、合成映像・pulse、計測器、実行条件と出力の対応を残します。

- **映像時刻と時計:** fixtureで実際に描いたframe IDとdraw時刻を記録し、受信したdecoded pixelの同じIDとrVFC `expectedDisplayTime` を照合します。予定した更新番号や直近のframeで代用せず、誤読・欠測・重複・上限超過を残します。取得元と受信側の時刻を比べる場合は、[HR-Timeの時計と原点](https://www.w3.org/TR/hr-time-3/#time-origin)に従い、通信可能な同一UAのcontextであることを確認して `sourceTime + sourceTimeOrigin − receiverTimeOrigin` で変換します。通信の実送受信区間と変換時刻の整合、単調性、時刻の丸めを記録し、検査不成立ならcontent ageを未取得にします。丸めと整合し得る小さな外れも成功へ書き換えず、観測した時刻刻みを総合誤差の上限や長時間の校正値にはしません。別のブラウザー実行、隔離session、別PCの時計にはこの変換だけを適用しません。rVFC `captureTime` 推定は意味・欠測・被覆を別に残します。
- **PCMと音画差:** 実出力経路を置換せず、無出力のAudioWorklet分岐でPCMの進行と同じpulseのonsetを確認します。packet受信やrunning contextだけで出力成功とせず、message到着時刻をonsetに使いません。[sample位置と近傍出力時計の写像](../learning/acoustics.md#幾何の遅延と処理の初期化)に従い、実sample rate、ブロック内index、近傍 `getOutputTimestamp()`、検出閾値と欠測を保持します。映像予定時刻から音声出力時刻推定を引いたsigned原値は、正なら音声が先行します。取得元の近傍AudioContext時刻で求める映像・音声phase差を引いた補正値と、初期epochから外挿した補正は別にし、両者の相違も残します。原値と補正値のmedian、各sampleを絶対化してから求めるp95、初期・持続後の変化を比較します。取得元時計に依存しない同receiver原値と、別ページ間の時計検査を要するcontent ageを区別し、補正だけで大きな原値のずれやdriftを免責しません。
- **観測の影響と限界:** pixel読取りは同じcallback内の一つの画像からIDとpulseを判定し、readbackの回数・平均・最大費用、rVFC gapと未観測frameを残します。probe付きの費用を通常製品の負荷やRTP dropへ読み替えません。sample量子化、音声ブロック、近傍時計写像の変動、source phase、観測負荷、未校正の物理系の系統誤差を分け、単一の小さい値で総合不確かさを代表させません。少数pulseのp95や離れた二つの区間から、母集団の裾や長期driftゼロを保証しません。停止後はcallback、計測分岐、portと一時資源を解放し、元の音声出力とmediaの寿命を維持します。

取得・送受信の設定を比較する場合は、基準と候補の変更値を明示し、60fps要求を維持した同条件で、読み取れる細部、間隔の裾・freeze、古さの増加、回復、音画同期まで照合してから採否を決めます。設定値、CPU成功やfps向上だけを理由に低遅延化を確定しません。rVFCの表示予定までの推定は主描画/GPU/物理提示の遅延と区別し、別端末の時計を直接差し引きません。未確認の入力条件・OS取得・物理HMDや、未測定の原因は結果に残します。

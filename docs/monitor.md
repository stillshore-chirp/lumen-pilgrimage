# 仮想モニターの技術仕様

このページは、仮想モニターの統合状態、シグナリング、メディア配信、配置、対応環境の契約をまとめます。利用者の操作は[探索ガイド](exploration.md#仮想モニター)、設計の概要は[アーキテクチャ](architecture.md#仮想モニターの設計)、試験手順は[検証と配布ビルド](verification.md#仮想モニターの実機確認)を参照してください。

## 起動と構成

- 通常の景観ページは、共通操作画面の「画面共有」から視聴機能を開きます。`?monitor=sender` を付けると、`src/main.ts` が専用の配信ページを起動します。配信ページはブラウザーの画面選択ダイアログから取得した映像・音声を、視聴先の確認と配信側の承認後に送ります。
- シグナリング API は `/api/virtual-monitor/{action}` です。`vite.config.mjs` のプラグインが Vite の開発サーバーとプレビューサーバーにだけミドルウェアを登録します。`dist/` を静的配信するだけでは API がなく、ペアリングできません。
- 画面・音声はシグナリングサーバーを通らず WebRTC で端末間に送ります。サーバーは一時的なペアリング状態と SDP をプロセス内メモリーに持ちます。録画・永続保存はしません。
- 画面取得と WebRTC に安全なコンテキストが必要です。localhost の HTTP はブラウザーの安全なコンテキスト例外として利用できます。別端末から使うときは、両端末が同じ信頼済み HTTPS URL を開き、互いに直接到達できるネットワークに置きます。

LAN 用 TLS の起動例と証明書の置き場所は[検証手順](verification.md#別端末とvr)を参照してください。秘密鍵と証明書はリポジトリ外に置きます。

## 共通UIと状態の所有

通常画面とVRは同じroute・command ID・availabilityを使い、DOMとXRへ別々に描画します。`availability` は操作可否と理由・回復先を持ち、操作直前にも読み直します。`busy` は進行表示であり、それだけでは無効にしません。音声開始の取消や、送信反映中の出力変更は操作可能なままです。操作の起点と入力機器別の手順は[探索ガイド](exploration.md#仮想モニター)を参照してください。

| 所有者 | 正本と責務 | UI・ワールド変更時の扱い |
| --- | --- | --- |
| [MonitorView](../src/monitor/monitorView.ts) | DOMの操作パネルを作らない視聴controller。receiver通知、同じvideo要素、音声、映像面、配置編集、再生待ち・計測処理を所有します。 | `read()` は現在のdomain getterからreadonlyな状態を導出し、`subscribe()` は変化を通知します。DOMの文字列・disabled・select値を状態の正本にしません。 |
| [MonitorSenderController](../src/monitor/monitorSenderController.ts) | 画面取得、配信セッション、確認中の操作、出力の希望値と実効値、選び直しの要否を所有します。 | 遅延して完了した取得は世代と破棄状態を照合し、停止済みなら取得トラックを解放します。 |
| [ExplorationUIHost](../src/coast/ui/ExplorationUIHost.ts) | route、戻り先、フォーカス、スクロール、一時入力を所有します。 | 一つのdialogと配置編集バーを切り替えます。閉じると一時入力を消去しますが、共有の切断や上映素材の解放は行いません。 |
| [MonitorObject](../src/monitor/monitorObject.ts) / [MonitorAudio](../src/monitor/monitorAudio.ts) | 映像面の表示・表示先・姿勢と、音響mode・対応能力・AudioContextの状態・音量をそれぞれ所有します。 | 画面表示、音響、接続は別の状態です。表示先の選択だけから音声の出力先を推測しません。 |
| [CinemaControls](../src/coast/world/cinema/CinemaControls.ts) / [CinemaWorld](../src/coast/world/cinema/CinemaWorld.ts) | 上映素材、再生位置、再生可否を管理します。 | 同じ文書の移動ではassetと位置を保持し、映画館の再生資源を再生成します。 |

上映素材のbookmarkは選択済みFileを含むassetと位置を文書内メモリーに保持します。映画館を離れるとデコーダーと上映用AudioContextを破棄し、戻ってから明示的な再生操作で再生成します。他ワールドで上映音・映像を継続する契約ではありません。「上映素材を閉じる」はbookmarkも解放します。再読込みをまたぐFileの保存は行いません。

[Monitor commands](../src/monitor/monitorCommands.ts) は実handlerとsafe descriptorを同じ定義から作ります。catalogに出すのはID、種類、表示面、routeとの対応、静的なfeature/option、adapter、現在のsource symbolなどのmetadataだけです。catalog生成は状態getter・動的なUI値・機微表示readerを呼びません。配信ページの`entry.sender`も、実mountが参照する同じ起動descriptorを公開します。[配信ページ](../src/monitor/monitorSender.ts)はこのcommandとcontrollerを使い、[共通token](../src/coast/ui/explorationTokens.css)と日本語system fontで描画します。外部font/CDNは追加していません。

### 視聴routeと接続の独立

次の図はUIの遷移です。待機中の接続状態はreceiverから同じviewへ反映し、routeへ複製しません。

```mermaid
flowchart TD
  source["watch.source: 共有元・手動コード"] -->|"この端末の画面を共有"| local["同一端末のコード待機"]
  source -->|"接続を送信"| session["watch.session: 承認待ち・接続中・視聴中"]
  local -->|"一回コードを受取"| session
  session --> display["watch.display: 表示先・表示・配置"]
  session --> sound["watch.sound: 共有音声・音量・音響"]
  display --> session
  sound --> session
  session -->|"探索へ戻る / Close"| closed["UI閉鎖: 同じ共有を保持"]
  closed -->|"視聴操作"| session
  session -->|"共有を切断"| ended["接続と受信メディアを解放"]
```

共有元画面は、未接続時の入口です。コードを送信すると承認待ち・接続中へ進み、確認番号を配信元で照合して許可すると視聴へ進みます。同一端末の配信画面を待つ状態は`localPairingPending`として扱い、receiverの接続phaseとは分けます。視聴側は配信元のOS選択の細かな進捗を観測していないため、未観測の工程を完了済みと表示しません。

「探索へ戻る」またはUIを閉じる操作はrouteを閉じます。共有は同じ接続のまま続き、「メニュー」→「画面共有」から再び開けます。「共有を切断」は別commandです。映像面を隠す、表示先を変える、共有音声をオフにする操作も接続の切断を意味しません。視聴controllerのlazy load中は準備状態を表示し、読込み失敗後は再読込みを提示します。読み込み中に開いたrouteは、準備完了でも操作列を自動展開せず、既存の準備行を「共有操作を開く」へ更新します。その明示操作で共有項目を展開し、準備済みの再入場と接続中の視聴経路は直接表示します。準備完了を待った処理から画面取得やXR開始を自動実行しません。

### 公開状態、機微表示、計測値

| 経路 | 扱う情報 | 出力境界 |
| --- | --- | --- |
| `read()` / `UICommand.read()` | phase、表示先、音声の希望・実効状態、対応可否、固定の失敗案内・回復先。 | コード・確認番号・入力下書き・役割トークンは含めません。上映素材の失敗も、汎用状態にはファイル名を含まないcode/messageを返します。 |
| `readPairingDisplay()` / `readSensitiveForUI()` | 接続コード、確認番号、ファイル名を含み得る上映失敗の詳細。 | 専用のDOM/XR表示だけが読みます。汎用snapshot、route、catalog、診断、ログ、保存領域には渡しません。役割トークンはこのUI経路にも出しません。 |
| sensitive入力欄 | 同じlive inputにある送信前の一時入力。 | 入力中には接続せず、明示的な「接続」のsubmit時だけ読み、送信後・view切替・Close時に消去します。 |
| 計測結果 | `MonitorVideoMeasurement`のfps、期間、寸法、処理時間・フレーム間隔・表示予定までの推定時間の集計、制限理由と欠測。 | SDP、ICEアドレス、トラック名を含まない数値診断です。視聴viewのstatus要素と配信ページは、同じsafe結果を`data-monitor-video-measurement`へJSONとして投影します。コード等の機微表示とは別経路です。 |

通常の描画で継続的に`getStats()`を採取せず、計測は明示commandで開始します。UI上の結果文、機械読取り用の数値、実画面/HMDでの知覚・更新速度は別の証拠です。

## シグナリング契約

各 POST は `application/json` を使います。`create` と `join` 以外は、ペアリング時に割り当てられた役割別トークンを `Authorization: Bearer …` で送ります。リビジョンが変わるたびに snapshot を更新し、待機中の poll を起こします。

通常の要求と成功応答の形は次のとおりです。コードとトークンは形式を示すプレースホルダーです。

```text
POST /api/virtual-monitor/create
{}
→ {
  "sessionId": "<session-id>",
  "token": "<sender-token>",
  "code": "XXXX-XXXX-XXXX",
  "snapshot": {
    "revision": 0,
    "phase": "waiting",
    "audio": { "available": false, "output": "both" }
  }
}

POST /api/virtual-monitor/join
{ "code": "XXXX-XXXX-XXXX" }
→ {
  "sessionId": "<session-id>",
  "token": "<viewer-token>",
  "snapshot": {
    "revision": 1,
    "phase": "pending",
    "verification": "<six-digit-number>",
    "audio": { "available": false, "output": "both" }
  }
}
```

それ以降の要求は共通の `sessionId` と役割トークンを使います。`poll` は `{ "sessionId": "<session-id>", "revision": 1 }`、`approve` は `{ "sessionId": "<session-id>", "accept": true }`、`offer` と `answer` は `{ "sessionId": "<session-id>", "description": { "type": "offer", "sdp": "<complete-sdp>" } }` の形です。`answer` では `type` を `answer` にします。`audio` は `{ "sessionId": "<session-id>", "audioSequence": 1, "audio": { "available": true, "output": "both" } }`、`close` は `{ "sessionId": "<session-id>" }` です。

`create` は `sessionId`、`token`、`code`、`snapshot` を返し、`join` は `sessionId`、`token`、`snapshot` を返します。それ以外の成功応答は `{ "snapshot": { … } }` です。snapshot には常に `revision`、`phase`、`audio` があり、`verification`、`offer`、`answer` はその状態で値がある場合にだけ含まれます。音声情報の `pcPlaybackSuppressed` も必要な状態でだけ含まれます。承認済みの応答には `authorization` が加わり、応答生成時点から承認上限までの `approvalRemainingMs` と、両端末のうち先に通信が途絶えた側の失効までの `activityRemainingMs` をミリ秒で返します。既存クライアントはこの追加項目を無視できます。更新後のクライアントは期限を返す同梱のシグナリングサーバーを使います。すでに開いている共有へ端末側の期限を適用するには、配信・視聴の両方のページを更新し、新しいコードで接続します。

| action | 実行できる側 | 契約 |
| --- | --- | --- |
| `create` | 認証前 | 配信側セッションと 12 桁の大文字コードを作成します。コードは表示上 `XXXX-XXXX-XXXX` に区切られます。 |
| `join` | 認証前 | コードから空白・ハイフンを除き、大文字小文字をそろえて照合します。成功すると視聴側を 1 件だけ予約し、6 桁の確認番号を発行します。 |
| `poll` | 配信側または視聴側 | 役割のトークンと安全な整数の `revision` が必要です。同じ役割から同時に複数の poll はできません。 |
| `approve` | 配信側 | `pending` の間だけ `accept: true/false` を受け付けます。拒否はセッションを閉じます。承認は確認番号を破棄して `approved` に進めます。 |
| `offer` | 配信側 | 承認後に一度だけ送れます。description の type は `offer`、SDP は空でない文字列である必要があります。 |
| `answer` | 視聴側 | 承認後に offer が届いた場合だけ一度送れます。description の type は `answer`、SDP は空でない文字列である必要があります。 |
| `audio` | 配信側 | `available` は boolean、`output` は `pc`・`viewer`・`both` のいずれかです。PC 側の再生抑止情報を付ける場合は、音声あり・`pc` 出力の組み合わせだけを受け付けます。設定を変更するたびに正の整数 `audioSequence` を増やします。古い番号や重複は設定と生存確認の時刻を更新しません。従来の番号なし要求は、その共有で番号付きの最初の更新が受理されるまで使えます。 |
| `close` | どちらの役割も | セッションを閉じ、コード、確認番号、SDP、役割トークンを破棄します。 |

配信側のコードは発行から 120 秒で失効し、1 件の視聴先が join すると再利用できません。承認後は 8 時間で失効します。承認後、配信側または視聴側のどちらかから 90 秒間、認証済みリクエストが届かない場合も閉じます。通常は poll がこの生存確認を担います。poll は最大 10 秒待ちます。サーバーの終了時には全セッションを閉じます。

リクエスト本文は 64 KiB、SDP は UTF-8 で 32 KiB が上限です。API は同一オリジンの POST のみを受け付けます。送信元の役割と現在の phase に合わない操作、同じ方向への二度目の SDP は拒否されます。これらは正常なペアリング・交換の前提であり、別オリジン配信や多人数ルームは提供していません。

実装は[シグナリングサーバー](../server/virtual-monitor-signaling.mjs)と[クライアントセッション](../src/monitor/monitorSession.ts)にあります。

シグナリングエラーの HTTP 応答は `{ "error": "<code>" }` です。

| HTTP | 正常な統合での意味 |
| --- | --- |
| `400` | JSON 本文、revision、承認、音声設定、description の形式が不正です。 |
| `401` | ペアリング後の要求に有効な Bearer トークンがありません。 |
| `403` | オリジンが一致しないか、その役割では実行できない操作です。 |
| `404` | 操作名、コード、セッションが存在しないか、期限切れです。 |
| `409` | 現在の phase では実行できない操作、重複した SDP、または同じ役割の poll が進行中です。 |
| `413` | JSON 本文または SDP がサイズ上限を超えています。 |
| `429` | リクエスト予算、同時処理数、セッション数の上限に達しています。 |
| `503` | シグナリングサーバーが終了処理中です。 |

## 接続、切断、失敗時の状態

サーバー phase は `waiting → pending → approved → closed` です。画面に出すクライアント状態は `idle`、`waiting`、`approval`、`connecting`、`connected`、`ended`、`failed` で、phase と通信状態をまとめています。

1. 配信側はユーザー操作中に画面選択ダイアログを開きます。映像トラックが必要で、音声トラックは任意です。取得後に `create` し、コードを表示して視聴先を待ちます。
2. 視聴側がコードを送ると、両画面に同じ確認番号が表示されます。利用者が番号を照合して配信側で許可するまでは、WebRTC peer を作らず、画面トラックも送信しません。
3. 承認後、配信側が offer を作り、視聴側が answer を返します。両側は ICE 候補の収集完了を待ってから SDP 全体を交換します。トリクル ICE は使いません。
4. クライアントは `RTCPeerConnection({ iceServers: [] })` を使います。シグナリング API が交換するのは offer・answer・音声状態で、映像・音声の経路は WebRTC です。外部 STUN/TURN サーバーは設定されていません。別端末間では直接接続できるネットワークが必要です。
5. 接続中も両端末が poll して生存を知らせます。配信側の共有停止、視聴側の切断、映像トラックの終了、接続障害の確定、セッションの終了・失効時にメディアを解放します。音声トラックだけが終わった場合は映像を続け、音声を利用不可として通知します。

クライアントのシグナリング要求は 15 秒、ICE 候補収集は 8 秒、接続確立は 30 秒、WebRTC の `disconnected` 状態からの猶予は 5 秒です。接続確立に失敗したときや接続が終了したときは、配信側で共有を開始し、新しいコードで接続します。

確立済みの接続で映像トラックが `live` の間は、通信エラー、要求のタイムアウト、前の poll の処理中（`409`）、要求制限（`429`）、一時的なサーバーエラーが起きた poll を、同じセッションと最後に受け取った revision で再試行します。待機間隔は 1 秒から最大 8 秒まで段階的に延ばします。その間も同じ接続とトラックを使います。サーバーからセッション終了や期限切れの通知、認証・権限エラーを受け取った場合は終了します。応答が途絶えても、端末は確認できた承認と生存確認の期限の早い方で接続とメディアを解放します。有効な応答を受け取った場合に限り生存確認の期限を更新します。承認の上限は延長しません。WebRTC 自体の切断猶予も適用します。

メニューの開閉、映像面の表示・非表示と表示先、住戸の照明、時間帯や描画品質の変更中も共有を維持します。視聴ページの `pagehide` でブラウザーが履歴キャッシュへの保持を通知した場合は、既存の接続とメディアをページに残します。視聴ページの通常終了と配信ページからの離脱では接続とメディアを解放します。

同じワールド内のファストトラベルでは、受信接続とワールド座標上の映像面の配置を維持します。WebXR 中は視聴者の XR rig を移動後の視点へ合わせ直します。

接続中または配信元の承認待ちに別ワールドへ移動すると、移動先を読み込んでからシーンと共通UIのワールドadapterを交換します。同じビデオ要素、WebRTC 接続、受信メディア、音声コンテキストを使い、同じ文書内の履歴を戻る・進むときも引き継ぎます。シーンの切り替え時は、元のテレビや映画館スクリーンから映像を外し、到着先で浮遊表示に切り替えます。音量、モニター音声のオン・オフ、ヘッドホンのステレオまたは浮遊モニター左右からの再生の選択を保持し、設備専用の音響からは浮遊モニター左右からの再生へ切り替えます。移動先の読み込みに失敗したときは元のワールドで視聴を続けられます。[移動処理](../src/coast/CoastApp.ts) · [controllerと映像面の引き継ぎ](../src/monitor/monitorView.ts)

### 寿命の境界

| 操作・終了条件 | 保持するもの | 変更・解放するもの |
| --- | --- | --- |
| Close / 探索へ戻る | 共有接続、受信video・トラック、音声、上映素材。 | route、一時入力、配置編集、UIの入力占有。 |
| 映像面の非表示・表示先変更 | 接続と受信メディア。音声のオン・オフも別の選択です。 | 表示面・投影先・表示用textureは必要に応じて付け替え・再生成します。 |
| 共有音声のオフ | 接続、video、受信トラック、AudioContext。 | 共有音声の出力利得を止め、利用者の選択を保持します。 |
| 同じ文書でのワールド交換 | 同じ視聴controller、接続、video、受信メディア、共有音声のAudioContext。上映Fileと位置のbookmark。 | 旧ワールドのUI・映像面接続・音場を解放し、新しいsceneへbindします。上映用のデコーダー・AudioContextは別の寿命です。 |
| 上映素材を閉じる | 独立した画面共有接続。 | 選択・bookmark・再生資源を解放し、保留中の読込み結果を無効化します。 |
| 共有を切断・配信停止・失効・映像終了・確定した接続失敗 | UIは状態と再接続手段を表示できます。 | 対象セッション、peer、受信/取得トラック、共有音声の再生資源。 |
| 通常のページ終了・`dispose()` | 永続化を約束する共有状態はありません。 | controller、リスナー、計測、ペアリング、video、音声、GPU表示資源を終了します。 |

## 同じ端末からの接続

通常画面の「この端末の画面を共有」は、同じオリジンの配信ページを利用者のクリックで開きます。配信側の画面選択後、発行された一回コードを元の視聴ページへ渡し、手入力を省きます。確認番号を照合して配信側で許可するまでは、従来どおり peer を作らず、メディアも送りません。別端末やポップアップ制限時は既存の手動コードを使えます。

コードの受け渡しは、開いたウィンドウとの `origin`・`source`・メッセージ形式の照合後に転送した `MessagePort` を使います。配信ページは初期化時に `window.opener` を解除します。コードと役割トークンを URL、履歴、referrer、永続ストレージ、共有 broadcast channel へ保存しません。役割トークンは渡さず、シグナリング API が役割ごとに発行します。受け渡しは一回だけで、起動から2分、再試行、停止、ページ離脱、破棄時に終了します。配信ページの選択に2分以上かかった場合も、画面に表示された有効なコードを手入力できます。サーバー側のコード期限・一回利用・配信側承認・失効条件は変更しません。

根拠は [HTML Standard 9.3.2–9.3.3 と 9.4](https://html.spec.whatwg.org/multipage/web-messaging.html#security-postmsg) の送信先オリジン、受信元・形式確認と channel messaging です。`MonitorLocalPairing.pending`と終端通知により、待機・期限切れ・取消・ポップアップ不可を共通UIへ返します。実装は[ローカル接続](../src/monitor/monitorPairing.ts)と両controllerにあります。

## 映像の滑らかさと計測

画面取得は `frameRate: { ideal: 60, max: 60 }` を要求し、映像トラックの `contentHint` を対応時に `motion`、送信用 encoding の `maxFramerate` を60にします。動きを優先するため、帯域や処理負荷が不足する場合はブラウザーが解像度・画質を下げることがあります。送信用の `maxBitrate` は開始時の入力画素数×入力fps（最大60）×0.1bit/pixel/frameを2〜12Mbpsに収めた工学的な上限とします（720p60で約5.53Mbps）。最低送信量を強制せず、ネットワーク・CPUに応じた適応を維持します。この予算は画質や到達fpsの保証値ではありません。固定ビットレート、フレーム補間は行わず、映像のSDPは変更しません。

60fpsは目標であり、取得元が15/30fps、OS・ブラウザー・encoder・通信・描画に制約がある場合に60fpsへ変換するものではありません。[Screen Capture 5.4・5.4.1](https://www.w3.org/TR/screen-capture/#constrainable-properties) は取得元と制約による間引きを定義し、追加フレームの生成を認めていません。[Content Hints 3.2・4.3](https://www.w3.org/TR/mst-content-hint/#video-content-hints) の `motion` はフレームレート保持を優先する助言です。[WebRTCのencoding設定](https://www.w3.org/TR/webrtc/#dom-rtcrtpencodingparameters-maxframerate) の値も上限であり、到達保証ではありません。

接続中の「映像の滑らかさを計測」は、前面のページで3秒間、`getStats()` の累積カウンター差と各統計の時刻差から fps を求めます。配信側は取得元 `media-source.frames`・encoder `framesEncoded`・送信 `framesSent`、視聴側は受信 `framesReceived`・デコード `framesDecoded` を分けます。視聴側の「映像フレーム更新」は `requestVideoFrameCallback` の `presentedFrames` の差（先頭観測の1枚を含む）を、更新が止まった時間も含む全観測区間の単調時計の経過時間で割ります。観測窓の終了時にcallbackを取り消して分子を固定し、その後の最終統計取得の待機中は加算しません。表示面の開始・終了カウンターも取得時の値で固定します。RTC統計は各timestampの差、映像更新は `presentationDurationMs`、表示面は `surfaceDurationMs` を使うため、各層の期間を区別します。初回callbackまでの待ちや主スレッドの処理遅延により、実際のcompositor更新より少なく観測される場合があります。これは video の compositor 提出であり、Three.js の描画回数、HMDの走査や実画面のフレームレートではありません。「景観描画」は浮遊面・テレビ面を主カメラ（XRでは左右の目）で実際にdrawした回数、「景観への映像供給」はrVFC対応時に限り、`Texture.onUpdate` でupload APIへの提出を確認した新しいVideoTextureのversionを、そのdrawに使った回数として測ります。主表示先と異なるrender target、反射・影・副カメラを除き、同じ描画tickの複数passと左右の目は重複計上しません。映画館の専用投影shaderや非表示中はこの面の計測対象外として「未取得」にします。rVFC非対応ではThreeのfallbackが同じ映像を描画毎に再提出できるため、描画・uploadのfpsは保持し、新映像の供給fpsだけを「未取得」にします。未対応を0fpsや再提出のfpsへ置き換えません。version更新、upload API提出、main draw提出、compositor更新を分けます。raw診断の `uploadFps` は共有texture全体へのAPI提出であり、反射などを除いたmain描画のfpsとは別です。`onUpdate` もGPUでの転送完了や実画面の走査完了を保証しません。景観側は同じVideoTextureを更新し、別の30fps制限を加えていません。hiddenのvideoに対する `VideoPlaybackQuality` のDOM表示/dropカウンターは、3D映像面の表示数を表さないため補完には使いません。診断でもこの組み合わせは未対応として扱います。観測方法はThree.js 0.184.0の `VideoTexture`・`WebGLTextures`・`WebGLRenderer` 実装と、[onAfterRender](https://threejs.org/docs/pages/Object3D.html#onAfterRender)・[Texture.version](https://threejs.org/docs/pages/Texture.html#version) の契約を照合しています。

カウンター欠測、統計IDの変更、リセットは0fpsへ置き換えず「未取得」とします。背景化した区間は結果を採用せず再計測を案内します。診断は利用者の操作時だけ行い、SDP、ICEアドレス、トラック名を診断結果へ出しません。原典は [WebRTC Statistics 8.5・8.8・8.13](https://www.w3.org/TR/webrtc-stats/) と [Video Frame Callback 2.2](https://wicg.github.io/video-rvfc/#video-frame-callback-metadata) です。[計測実装](../src/monitor/monitorVideoMetrics.ts)・[表示面のdraw観測](../src/monitor/monitorObject.ts)・[検証手順](verification.md#仮想モニターの実機確認)を参照してください。

### 処理時間、フレームの古さと間隔

平均fpsが同じでも、古い映像を一定間隔で受け取る場合と、新しい映像が不規則に届く場合があります。fpsから遅延や入力の正確さを確定せず、[計測実装](../src/monitor/monitorVideoMetrics.ts)は同じ明示計測で次の値を分けて返します。RTCの時間カウンターは秒をミリ秒へ換算します。

| 診断値 | 計算と単位 | 観測範囲 |
| --- | --- | --- |
| `encodeMs` | `1000 × ΔtotalEncodeTime / ΔframesEncoded`、ms/frame | 送信側の符号化平均。 |
| `packetSendWaitMs` | `1000 × ΔtotalPacketSendDelay / ΔpacketsSent`、ms/packet | RTP packetizerからOS socketへ渡すまでのローカル待ち。ネットワーク全体の時間ではありません。 |
| `jitterBufferMs`、`jitterBufferTargetMs`、`jitterBufferMinimumMs` | 各delayの差分を `ΔjitterBufferEmittedCount` で割り1000倍、ms/frame | 実際・目標・最小の受信buffer時間の平均。設定した待ち時間と実際の待ち時間を区別します。 |
| `receiveToDecodeMs` | `1000 × ΔtotalProcessingDelay / ΔframesDecoded`、ms/frame | フレームの最初のRTP packet受信から復号完了まで。 |
| `decodeMs` | `1000 × ΔtotalDecodeTime / ΔframesDecoded`、ms/frame | 受信側の復号平均。 |
| `freezeCount`、`freezeDurationMs` | RTC観測窓の回数差分と `1000 × ΔtotalFreezesDuration` | ブラウザーがfreezeと分類した区間。回数/秒ではなく、停止が観測窓を越える場合の全時間を表すものでもありません。 |

同じ統計ID・種類、増加したtimestamp、有限かつ非減少のカウンター、正の分母を持つ行だけを使います。複数行は有効な分子・分母をそれぞれ合算して平均し、行ごとの平均を単純平均しません。有効な0ms・0回は保持し、欠測・リセット・分母0とは分けます。受信から復号までの時間にはbufferや復号の区間が重なるため、これらを足して端から端の遅延としません。定義は[WebRTC Statistics §8.5・8.8](https://www.w3.org/TR/webrtc-stats/)を参照します。

| rVFCの診断値 | 計算と単位 | 限界 |
| --- | --- | --- |
| `frameIntervalP50Ms/P95Ms/MaxMs` | 隣り合う `presentationTime` の正の差、ms | compositorへ提出されたフレーム間隔。callbackを取り逃すと、その間も含む観測になります。 |
| `callbackGapMaxMs`、`missedVideoFrameCallbacks` | callback実行の最大間隔、msと、隣接 `presentedFrames` 差から求める未観測枚数 | 主スレッド側の観測間隔と未観測枚数。映像自体のdrop原因とは断定しません。 |
| `captureToDisplayEstimateP50Ms/P95Ms/MaxMs` | `expectedDisplayTime − captureTime`、ms | 遠隔の取得時刻は時計同期によるbest-effort推定。Three.js主描画やGPU完了・物理表示までの実測ではありません。 |
| `captureToDisplayGrowthMsPerSecond` | 最後と最初の上記推定値の差 ÷ `presentationTime` の経過、ms/s | 観測窓の両端による増減。回帰直線や全区間の最大増加率ではありません。 |
| `receiveToDisplayP95Ms`、`frameProcessingP95Ms` | `expectedDisplayTime − receiveTime` と `processingDuration × 1000`、ms | 前者のreceiveは最後のpacket到着。後者は復号以外の変換・stagingを含む場合があります。RTCの最初のpacketからの処理時間とは起点が異なります。 |
| `mediaTimeRegressions` | 有効な隣接 `mediaTime` が減少した回数 | 同値は逆行へ数えません。有効な比較がなければ未取得です。 |

分位点は有効値を昇順にしたnearest-rank方式です。`timingSamples` は有効callback数、`frameIntervalSamples`・`captureToDisplaySamples`・`receiveToDisplaySamples`・`frameProcessingSamples` はそれぞれの集計標本数です。各分布は先頭の有効4096標本まで保持し、`timingSampleLimit` に上限を返します。上限到達後の分布・最大値は観測窓全体を代表せず、先頭部分の結果として扱います。callback数と古さの増減の両端は引き続き更新します。任意の時刻が欠ける場合や差が非有限・負になる場合は、その標本を採用せず0で補いません。標本数が異なる分布を同じ被覆として比較しません。

遠隔の `captureTime` はRTP時刻と時計同期からの推定です。同期の関連付けを変える比較では、値の利用可否や推定の成立条件も変わる可能性があるため、同じ起点・終点と標本の被覆を確認します。欠測や推定基準の変化を遅延短縮へ換算しません。開発用fixtureで取得元の実描画と受信pixel内のframe IDを対応させるcontent ageは、この推定とは別系列です。必要な時計検査が不成立なら未取得のままにし、rVFC推定で置き換えません。両者とも映像の表示予定までの評価であり、OSの実画面取得から物理提示までの実測ではありません。

音画の相対時刻も映像の古さからは決まりません。開発用probeでは、同じ受信側の時計で求める映像の表示予定時刻と音声の出力時刻推定の差、取得元の映像・音声phase差による補正値、時間に伴う変化を分けます。別ページ間の時計検査が不成立でも、取得元時計を使わない受信側の原値まで同じ理由で無効とはしません。ただし受信側の原値も物理的な音画同期の校正値ではなく、補正で大きな原値のずれを合格扱いにはしません。[比較の手順と未確認範囲](verification.md#映像面の安定性と遅延の切り分け)に従います。

[rVFCの定義とbest-effort条件](https://wicg.github.io/video-rvfc/#video-frame-callback-metadata)に従い、取得から表示予定までの推定、videoのcompositor提出、映像textureのupload API提出、主カメラのdraw、GPU完了、画面/HMDの物理提示を別の観測点として扱います。利用者向け診断はraw時刻・media PTS・RTP timestamp・frame IDを結果へ返さず、数値集計だけを既存の診断経路へ渡します。常設の観測や新たなフレーム待ち行列は追加しません。取消、共有元変更、背景化、観測窓終了の扱いは既存の計測寿命に従います。

## 画面と音声

配信側は `getDisplayMedia()` に映像と音声を要求します。共有ダイアログが音声トラックを返さないときは映像のみで動作します。音声の出力先は次のとおりです。

| 選択 | 動作と条件 |
| --- | --- |
| 共有元のみ（`pc`） | 音声トラックの送信を止め、共有先を無音にします。ブラウザーが共有タブのローカル再生を抑止中の場合、共有元で音を戻すには共有対象を選び直します。 |
| 共有先のみ（`viewer`） | 音声付きの共有タブで、ブラウザーがローカル再生の抑止を報告した場合に使えます。条件を満たさない場合は「共有元と共有先」を選ぶか、タブを選び直すよう案内します。 |
| 共有元と共有先（`both`） | 共有対象から音声トラックが得られた場合に、その音声を共有先にも送ります。 |

出力先の変更は配信側の音声トラックに先に適用します。確立済みの映像が続いている間に視聴先への設定通知が一時的な通信障害で失敗した場合は、同じ接続で間隔を延ばして再送します。「音声の設定を視聴先に反映中です。」と表示されている間も、出力先を変更したり共有を停止したりできます。通知は一件ずつ処理し、再送には最新の出力先と音声トラックの状態を使います。

画面全体の音声を同じ PC で共有すると、視聴側の音が配信側へ戻ることがあります。共有先の音声をオフにする、共有元で「共有元のみ」を選ぶ、音声を出すタブだけを共有する、のいずれかで回り込みを防げます。OS の選択ダイアログ、権限、共有対象が返すトラックによって音声の有無が決まります。[キャプチャの判定](../src/monitor/monitorCapture.ts) · [配信ページ](../src/monitor/monitorSender.ts)

受信側の video 要素はミュートして映像を表示し、音声は受信トラックを専用 Web Audio グラフで再生します。共有音声は接続ごとにオフから始まります。「共有映像の音を再生」を押すと、その操作内で音声再生を開始します。環境音のオン・オフとは独立しています。共有元の送信設定と共有先の再生設定を別に表示し、再生希望だけで実効状態を「オン」としません。[視聴controller](../src/monitor/monitorView.ts) · [音声グラフ](../src/monitor/monitorAudio.ts)

実効状態は、音声トラックの受信・生存・ミュート状態、グラフ接続、AudioContext、音量、上映・表示先の条件から求めます。音声待ち、共有元の停止、ブラウザーの許可待ち、音量0、上映停止、映像の再生待ちを区別し、それぞれ現在の理由と復帰操作を示します。音声の再試行は同じコンテキストを再開し、映像の再生待ちは「映像を再生」へ案内します。共有先の物理的な出力機器はOS・Linkの設定に従い、この選択だけでQuestへの出力先を変更しません。

映像より音声が遅れて届く場合も、同じ受信AV容器へ追加して音声グラフを同期します。アプリ自身の `MediaStream.addTrack()` / `removeTrack()` は同名のトラックイベントを発火しないため、受信セッションが内容変更を明示通知します。同じ容器への通知でvideoの `srcObject`・再生位置・接続を作り直しません。トラック終了やミュート解除、コンテキスト状態の変化でも表示を更新し、明示オフの選択は再開後も保持します。

この通知の区別は [Media Capture and Streams §4.2・§8 のイベント定義](https://www.w3.org/TR/2026/CRD-mediacapture-streams-20261119/#event-summary)、既存コンテキストの再開は [Web Audio API 1.1 §1.2.3 `resume()`](https://www.w3.org/TR/2026/WD-webaudio-1.1-20260922/#dom-audiocontext-resume) に基づきます。これらはブラウザー内の経路の根拠であり、OS・ヘッドセットの実際の聴取を証明しません。

送信時のstream関連付け、受信videoへ渡すAV容器、WebAudioの出力経路は別の層です。現行方式は元の共有AV streamの関連付けと、受信側で音声・映像をまとめた再生用AV容器、専用WebAudioグラフを維持します。映像だけの推定遅延が小さくても、音声出力と音画関係の維持を確認するまで配信方式の改善とは判断しません。

浮遊表示の既定は「モニター左右から」です。実際に映像を収めた面の左右縁に、描画しないL/R音源を置きます。標準のステレオ変換後に左右を離散分離するため、モノラルは両側へ入り、反相ステレオは中央でモノラル化されません。映像の縦横比、拡大、回転、移動に音源が追従します。「ヘッドホンのステレオ」では空間配置を外した左右再生を選べます。 [チャンネル処理と空間化の原典](https://www.w3.org/TR/2026/WD-webaudio-1.1-20260922/#ChannelSplitterNode) · [表示面の音源](../src/monitor/monitorObject.ts)

ワールドは、浮遊表示の2音源、テレビの単点音源と6チャンネルのスピーカーを、そのワールドの音場へ接続する同期factoryを任意で供給できます。テレビの単点入力は明示的にモノラルへ変換し、6チャンネルは L・R・C・LFE・SL・SR の順を維持します。[住戸の6スピーカー再生](#住戸の6スピーカー再生)では、実入力数に応じた前処理を共有側で一度だけ行います。音場側が距離・壁や扉・到来方向・HRTFを処理する場合、従来のPannerを直列には接続しません。factoryを供給しないワールドは左右別の空間Pannerを使い、浮遊表示・ヘッドホンのステレオ・映画館の経路はそれぞれ独立しています。

商業アトリウムでは「館内スピーカー」と「カフェのスピーカー」を追加で選べます。館内18台は3層の側壁、カフェ6台は[カフェ共通平面](../src/coast/world/atrium/atriumCafePlan.ts)の客席側に置き、描画と音響が同じ位置・向きを使います。ステレオの基準は館内が−Z方向、カフェが入口から奥の＋X方向です。カフェでは入口から見た左壁（local uの高い側）へLを送り、機器IDの末尾をチャンネル順の代用にしません。台別の左右重み、短い遅延と位相応答を変え、距離・向き・遮蔽による利得と帯域を更新します。近接時の同相信号の合計を抑え、音量は受信側の選択音量へ戻します。カフェの外で聞くカフェ音声と、店内で聞く館内音声は入口経由へ切り替えます。店舗の閉じた壁を直通する定位にはしません。

カフェ内の反射は床・天井の一次鏡像2本、後期成分は既存の屋根下用応答を使う近似です。カフェ全体の幾何学的室内応答の解や実測IRとは扱いません。備品室の共通隔壁を横切る経路では利得と高域を下げ、床・天井反射を除きます。館内は既存の `atriumSoundPath` と吹抜／屋根下の応答を使います。左右入力は別の残響応答を持ちます。出力先選択は視聴側だけの再生経路を変え、映像面・共有トラック・WebRTC接続を保持します。 [館内の配線と伝搬](../src/coast/world/atrium/atriumMonitorAudio.ts) · [映画館の57出力](cinema/cinema-sound-design.md#画面共有と試映)

音場側は渡されたAudioContext内に自分のノードを作り、すべての直接音・残響を共有側のモード音量へ返します。モード切替と最終音量・消音はその後に適用します。共有側は受信トラック・音源ノード・AudioContextとlistenerを所有し、音場側へは初期化済みの音源・聴取姿勢と品質設定を渡します。映画館と選択式の館内出力には、共有側が所有する入力分岐とモード出力を置きます。音場の解放が例外を返す場合も、この両端を切り離して残る枝の解放を続けます。ワールド移動では旧音場の入力と参照を解放してから旧ワールドを破棄し、受信メディアを保持します。音場の生成・更新に失敗したモードは利用不可とし、利用可能なステレオへ戻します。他の正常なモードは保持します。

ワールドの読み込みが成功し、再構築・廃止する音場が再生中の場合は、旧ワールドが生存している間に共有音声を24msで下げます。32msの待機後に表示先と音場を同期して切り替え、その後24msで現在の音量へ戻します。受信メディアと音源は停止せず、途中で変更した音量や消音状態も保持します。読み込みの取消・失敗・画面終了では音量遷移を解放します。同じステレオ・浮遊音源の経路が続く場合や音声オフ・音量0では適用せず、照明・操作画面・描画品質などの操作にも適用しません。

### 住戸の6スピーカー再生

「リビングの5.1chスピーカー」は、受信したPCMを6つの設備用信号へ配り、既存の住戸音場へ渡します。通常の浮遊表示・頭部固定ステレオ・テレビの単点出力や、映画館の57出力への処理とは別です。音場側が距離、壁や戸を回る経路、頭部応答、残響を一度だけ処理し、前処理側で同じ空間効果を重ねません。

AudioWorkletはsource直後を `channelCountMode='max'`・`channelInterpretation='discrete'` で受け、各処理ブロックの実channel配列長で分類します。事前に2chや6chへ標準mixして観測を潰さず、`getSettings().channelCount` の欠測をstereoと断定しません。出力は一つの6ch busで、順序は L・R・C・LFE/redirected bass・SL・SR です。

| 実入力 | 配分と低域処理 |
| --- | --- |
| 1ch | Cを主音とし、前方左右へ各0.015、後方へ各0.02の弱い帯域制限・位相拡散成分を加えます。元信号を80HzのLR4でC側の高域と低音用の低域へ分けます。 |
| 2ch | 左右のcoherenceとbalanceから控えめな共通成分をCへ配り、前方左右から対応量を引きます。低いレベルの差分拡散を後方へ配り、同相の共通成分や片側だけの信号を後方へ広げ過ぎないようにします。80HzのLR4低域は分配係数0.25を低音用へ、0.75を前方へ残す部分的なbass管理とし、左右差分の低域も前方へ保持します。 |
| 6ch | 元L・R・C・SL・SRを同じ役割のまま離散通過させ、元LFEだけを従来応答の120Hzローパスへ一度通します。新しいupmix、main低域のredirect、peak保護は加えません。 |
| 0ch・終了 | 無音とし、古い処理状態を残しません。 |
| 4ch | 既存quad配分に合わせ L・R・0・0・SL・SR とし、新しいupmixは行いません。 |
| その他 | mono/stereoを推定せず、旧6出力制限と同じdiscrete配分へ縮退します。先頭の最大6chを従来どおり配分し、index3には従来の120Hz処理を適用します。余る出力は無音、6を超える入力の保持は保証しません。 |

stereoは `M=(L+R)/2`、`S=(L−R)/2`、80HzのLR4 HPを `H`、LPを `B`、位相をそろえた和を `A=H+B` とします。既存のcoherence/balance推定・平滑化・片側guardによる `g∈[0,1]` を使い、`C0=0.1gM`、`C=H(C0)`、低音用 `D=0.25B(M)`、共通前方 `F=H(M−C0/√2)+0.75B(M)`、`FL=A(S)+F`、`FR=−A(S)+F` とします。`B(M)` は同じsampleで一度だけ計算し、前方と低音用へ再利用します。centerの係数0.1と低域分配0.25は固定で、gに合わせて低域の分配係数を往復させません。M自体の変化や音場内の干渉までなくなるという意味ではありません。

peak保護が作動しない線形域では、同じsampleの処理値で `FL+C/√2+D=A(L)`、右も `A(R)` を保ちます。center gainをHP後へ移す近似は行いません。低域の0.25/0.75は振幅の分配係数であり、耳元のpower分担率ではありません。電気的なfoldが一致しても、別位置の前方・中央・低音用スピーカーは異なる位相・伝達を持つため、耳元の周波数応答や音量の一致は別に確認します。stereoのCはphantom centerを置換する主音ではなく控えめな補助で、その知覚効果の十分さを保証しません。

mono/stereoの後方成分は250Hz〜5kHzの帯域制限と異なるallpassを使い、左右に12/15msの遅延を与えます。monoの前方の弱い拡散にはこの追加遅延を入れません。左右差分を二つの後方へ同じ波形で複製する処理ではありません。中心抽出は信号の共通性の推定であり、台詞の意味や任意の楽器を分離する機能ではありません。相関した音楽も中心候補になるため、片側音、逆相、台詞と音楽の重なりを別に評価します。

mono/stereoの生成低域と元6chのLFEは出力index3を排他的に使い、生成済みLR4低域へ120Hzローパスを重ねません。新LR4と後方のLP/HPにはButterworthの線形Q `1/√2` を使います。元LFEは旧WebAudioのLP `Q=0.70710678dB` の応答を保ち、独自biquadでは `Qlinear=10^(QdB/20)` へ換算します。この互換値を新LR4の線形Qと混同しません。未知の入力へLFEの校正gainを自動加算しません。[低域分配とQの原理](learning/acoustics.md#入力チャンネルと再生設備を区別する)

mono/stereoだけ、生成低域を含む全6feedへ共通gainのsample-peak保護を掛け、上限を−1dBFSとします。下降は即時、回復は50ms、先読みはありません。これは空間内で合成した耳元のtrue peak保証ではありません。形式・source変更時はfilterと遅延履歴を消去し、新形式を最大5msで立ち上げます。元6chもこの短い切替過渡と、その後の定常identityを分けて扱い、旧形式のtailを混ぜません。80Hz、拡散gain、遅延、保護の時定数はこの設備用の工学的な設計値であり、規格の一律推奨値や実聴品質の保証ではありません。

AudioContextの生成・resumeは音声を開始する利用者操作から先に呼び、module準備で操作の有効性を失わせません。moduleはcontext単位で共有し、準備中の停止、track交換、ワールド移動後に遅れて完了しても、現在のgraph世代と一致しなければ接続しません。音量やmodeの変更でsource、context、共有trackを作り直さず、解放は所有するnode・port・履歴に限定します。Worklet非対応、load失敗、processor異常では従来のnative-node経路を維持し、「自動拡張なし」と従来再生の継続を表示します。その縮退ではmonoはC、stereoはL/Rへ入り、元6chは従来配分を保ちます。再試行は「リビングの5.1chスピーカー」を明示的に選び直すか、音声を開始したときに行い、tick・modeの自動正規化・contextのresumeだけでは繰り返しません。

`getSurroundProcessing()` は実効状態の `phase`（pending/ready/fallback）、`inputChannels`（未確認はnull）、任意の `reason`（unsupported/module/processor/transition）を返します。設備の利用可否とは区別し、音声オンかつsurround選択時だけ `getSurroundDetail()` の説明を既存の音声詳細欄へ反映します。stereo選択中や音声オフでは現在のmode・音声状態を表示し、非選択のsurroundの保留理由を常時表示するものではありません。形式を含む状態の変化時だけ通知し、同じ入力数の連続報告では通知を増やしません。[処理と縮退](../src/monitor/monitorSurround.ts) · [共有音声の所有](../src/monitor/monitorAudio.ts)

即時に交換できる静音状態は、mode音量またはmasterの予約targetが0で、audio currentTimeがそのfade終端へ到達した場合に限り、交換直前のticketでも再確認します。mode非選択・音声オフというフラグだけでは、まだ進行中の音量遷移の静音を証明しません。静音を確認できず、専用fadeを準備できる再生状態でもなければ交換を保留し、旧枝と利用者の予約を維持します。

準備が遅れて音の出ているsurround枝をWorkletへ切り替える場合は、音場出力→mode音量→切替専用Gain（通常1）→masterの順にし、専用Gainだけを5msで下げます。利用者のmode切替の音量遷移とは独立に所有します。8ms指定のwall timerは再確認を起こすためだけに使い、音声時刻が進まない間も同じ試行を最大16回、または起床時に単調時計128msへ達するまで継続します。交換直前に同じ生存中の枝・surround選択・音声オン・有効な音量・contextのrunning状態、予約した専用automationのversion、audio currentTimeがfade終端へ達したことをticketで確認します。成立したときだけ枝を交換し、専用Gainを5msで戻します。位相の異なる旧配線とLR4経路を並列にcrossfadeしません。

待機中のmode変更・消音・出力遷移、suspended/interrupted、または待機上限までの時計未進行で確認が成立しなければ、旧枝を保持して所有する専用Gainだけを復帰させます。contextの中断とAbortSignalはtimerおよびstatechange listenerを直ちに解除します。利用者のmode音量を上書きせず、無期限には待ちません。状態は `fallback`・`reason='transition'`・入力数nullとして切替保留と再試行方法を表示します。停止・source/ワールド交換時はAbortSignalで待機timerとticketを退役します。8msは実際のwall時間や無音区間の上限保証ではなく、[制御した実出力での確認](verification.md#住戸の6スピーカー音声処理)と分けます。

rendererへ実6chが届いたときの保持と、共有元OSからの5.1伝送は別の契約です。[単一Opus stream](https://www.rfc-editor.org/rfc/rfc6716.html#section-2.1.2)はmono/stereoで、標準の[Opus RTP payload](https://www.rfc-editor.org/rfc/rfc7587.html#section-7)の `opus/48000/2` は独立6chを表しません。送信前・codec・受信PCMを確認せず、元OSの5.1が全行程で保存されたとは案内しません。上流で失われた独立チャンネルをupmixで復元するものではありません。直接出力、性能、聴感と伝送の確認は[検証手順](verification.md#住戸の6スピーカー音声処理)へ分けます。

Opusのstereo交渉では、UAが生成した原descriptionを保持したうえで、送信offerのOpus fmtpの `sprop-stereo=1`、視聴answerの `stereo=1` だけをlocal適用前に限定補正するUA互換workaroundを使います。[RFC7587 §6.1・§7.1](https://www.rfc-editor.org/rfc/rfc7587.html#section-6.1)では、前者は送信側がstereoを生成し得るという宣言、後者は受信側のstereo希望で、どちらも未指定時は0です。受信した対向descriptionの明示的な `stereo=0` は上書きしません。映像・ICE・認証・msid・共有trackはこの補正で変えません。

[JSEP RFC9429 §5.4](https://www.rfc-editor.org/rfc/rfc9429.html#section-5.4)は生成SDPをlocal適用前に変更することを禁じ、[§5.5](https://www.rfc-editor.org/rfc/rfc9429.html#section-5.5)もlocal descriptionが生成内容と同一であることを要求します。このlocal補正はその要件に準拠しないworkaroundです。対象UAの限定probeで送信用コピーだけの補正では実左右分離が得られず、local補正で分離を得たことを採用理由とし、標準APIでの設定保証や他UA互換とは主張しません。限定probeの合格と、実製品の全RTC経路の確認も分けます。

補正descriptionのlocal適用をUAが拒否した場合だけ、取消されていない同じ接続・peerが生存し、signaling stateがofferではstable、answerではhave-remote-offerのまま、localDescriptionのtypeとSDPも適用前から不変であることを確認して、保持した原descriptionで一度再試行します。確認できない場合や再試行も失敗した場合は、既存の接続失敗・解放処理へ戻します。ICE収集やその後のシグナリング失敗ではlocal適用をやり直しません。ICE後のpeer.localDescriptionは追加のwire補正をせず送ります。対応範囲は実PCMを確認したUA版・条件に限り、Chromiumでの確認を他UAへ広げません。これは独立6chへの伝送拡張ではなく、左右の実信号の保証でもありません。`opus/48000/2`、track metadataや受信配列が2chであることだけでは、複製monoを除外できません。

## 表示面、配置、WebXR

視聴側はワールド座標に映像面を置きます。未接続時と既定配置の基準寸法は 16:9 です。映像を再生すると、表示面は共有メディア本来の縦横比に合わせて枠内に収まります。

同じliveかつenabledな共有元での一時的なmute・pause・current data不足・縦横寸法0では、VideoTextureを解放して映像を状態表示へ即時に置き換え、最後の有効な縦横寸法だけを保持します。描画面とrayの当たり面は同じ矩形を使い、一時的な不足で16:9へ戻しません。古い映像pixelや `projectedTexture` を保持する扱いではありません。表示先を変えた場合は、その枠へ保持した縦横比を再適合させます。

非表示、明示的な切断、video要素・共有元の変更、ended・error、liveかつenabledな映像trackの消失では寸法も退役します。再開時は実際の新しい映像寸法でtextureを作り直します。浮遊面の位置・向き・一様倍率と、テレビ等の固定面を掴めない契約は変えません。

初回表示または「視界の前に置き直す」では視線の前方、通常は約 3.25 m 先へ置きます。縦長画面では画面比率に合わせて距離を調整し、サイズは既定位置に対して 0.25〜5 倍に制限します。非表示にしている間も配置はそのページ内で保持され、再読み込み後には保持されません。[映像面](../src/monitor/monitorObject.ts)

デスクトップの「配置を調整」はdialogを閉じ、同じhostの配置編集バーへ切り替えます。controllerの`placementMode`だけが編集状態の正本で、移動・向き・大きさに応じたドラッグと方向ボタンを用意します。位置は視点基準の左・右・上・下・近く・遠く、向きは左右・上下・傾き、大きさは一様倍率で調整します。画面の外をつかんだドラッグは始まりません。「配置を確定して戻る」またはEscapeでmodeを解除し、表示先・配置のviewと編集入口のfocusへ戻ります。別routeへの「戻る」、UI全体の閉鎖、別taskの開始、ワールド交換、XR開始時にも編集を終了します。[ドラッグ](../src/monitor/monitorDesktop.ts) · [方向・回転・倍率の代替操作](../src/monitor/monitorPlacement.ts)

幅の広いデスクトップ画面では、配置編集欄を左側に寄せ、中央側の映像を見ながら調整できるようにします。幅50rem以上では欄幅を `min(calc(24 * var(--ui-unit)),40%)` とし、共通CSSの上限 `70rem` も適用します。`--ui-unit` は高解像度向けの基準単位と利用者のUI倍率を反映するため、文字とともに欄幅も広がります。操作を1列に並べて縦にスクロールし、全操作への到達と上隅の「メニュー」入口を維持します。狭幅では画面幅に収め、方向ボタンによる代替操作も維持します。画面幅や利用者が移した映像位置によらず、常にドラッグ領域全体が露出することを保証する配置ではありません。[確認手順](verification.md#映像面の安定性と遅延の切り分け)

共有は映像と音声の受信であり、受信側のポインターやXR rayを配信元OSのマウス・キーボード入力へ送る機能はありません。配信元でのクリックが映像へ現れるまでの時間と、受信側で映像面を選ぶ・掴む操作を区別して検証します。

hostの`canUseSceneInput()`と編集状態により、操作画面・配置編集・通常の移動/掴みを排他にします。編集中のcanvas pointerは配置editorへ渡し、通常の歩行やワールドの物体掴みを同時に実行しません。共通UIを閉じた探索画面では、表示中の浮遊モニターを照準に入れ、`F`で掴めます。視点との相対位置と向きを保って移動させ、もう一度`F`を押すとワールド座標に固定します。操作画面を開く、表示先や表示状態を変える、XRを開始する際も保持を解除します。[掴み](../src/coast/DesktopGrab.ts) · [入力と表示の境界](../src/monitor/monitorView.ts)

探索と視聴は同じ[没入型セッション](../src/xr/ImmersiveSession.ts)を使います。WebXR は `local-floor` を必須、`hand-tracking` を任意に要求します。モーションコントローラーは映像面に照準を合わせ、squeeze/grip でつかみます。手の追跡があるときは親指と人差し指の pinch を使えます。片手で移動・回転し、左右の手を使って拡大縮小できます。追跡を失う、セッションを終了する、またはモニターを隠すと掴みを解除します。視聴の途中でVRを終了しても同じ接続で再生を続けます。 [モニターのXR入力](../src/monitor/monitorXR.ts) · [VR探索の操作](exploration.md#meta-quest-3-で探索する)

### XR入力と通常画面での準備

XRの投影も同じcommand ID・可否・理由を使い、rangeは現在値と段階調整、choiceは選択肢として描画します。Back/Closeやview/world revisionを含むinvocationを現在のviewへ照合し、退役したviewの操作を新しいワールドへ実行しません。操作不可の理由と回復先は表示対象です。[XR投影](../src/xr/ImmersiveProjection.ts) · [実行境界](../src/coast/ui/ExplorationDispatch.ts)

接続コードは`session.isSystemKeyboardSupported === true`とlive inputへのfocus成功を確認できる場合にsystem keyboardを使います。入力欄を複製せず、明示的な「接続」で同じ欄から送信します。blur・session終了で一時的な配置とリスナーを戻します。未対応、欄を取得できない、focusできない場合は通常画面の同じ接続taskへ戻します。この判定は実行時の能力検出であり、機器・ブラウザー全体の対応保証ではありません。[入力adapter](../src/xr/ImmersiveTextInput.ts) · [XR menu](../src/xr/ImmersiveMenu.ts)

XRからの配信画面起動と上映File選択は、通常画面で準備する経路へ明示的に移ります。操作された時だけXRを終了し、非秘密の`task`と`resume: watch`で同じ文書の準備viewを開きます。ポップアップ、OS選択、File pickerは通常画面での別のtrusted clickから開始します。準備・取消後も同じ共有や選択済み素材を保持し、VRへ入る時は利用者が改めて開始します。画面取得やXR再入場を自動実行せず、権限・OSの選択を迂回しません。[準備への遷移](../src/coast/CoastApp.ts) · [共有入口](../src/monitor/monitorCommands.ts) · [上映素材の入口](../src/coast/ui/ExplorationViews.ts)

## 対応条件と確認済み範囲

| 環境・機能 | 実装条件 | リポジトリに記録された確認範囲 |
| --- | --- | --- |
| 画面共有 | 安全なコンテキスト、`getDisplayMedia()`、`RTCPeerConnection`、`MediaStream` が必要です。 | 操作ガイドは Mac の Chrome を案内します。自動テストではピッカー API だけを合成し、canvas と Web Audio のトラックを実際の WebRTC で二つのタブ間に送ります。OS の画面選択や許可ダイアログを検証したことにはなりません。 |
| macOS | 画面共有と音声のコード経路は共通です。Chrome の画面収録・システムオーディオ録音許可が結果に影響します。 | [手動手順](verification.md#macの画面と音声)はあります。自動テストは macOS の実画面選択と OS 音声経路を確認しません。現在の検証記録には実機手順の実施結果がありません。 |
| Windows | 同じ画面取得とトラック契約を使います。実際に返る音声トラックはブラウザーと選択対象に依存します。 | Windows 機での画面取得・音声・PCVR は未検証です。[配信元の手順](verification.md#windowsを配信元にする)を実機で確認してください。 |
| WebXR | `navigator.xr` が immersive VR をサポートし、必須 reference space を取得できる必要があります。 | 単体テストの入力はモックです。ヘッドセットと別端末を使う実接続、実機の controller/hand tracking は[実機手順](verification.md#別端末とvr)で別に確認します。 |

このページの API 条件はコード上のガード、確認範囲は現在の文書とテスト構成に基づきます。macOS、Windows、ヘッドセットで実際に使えることを自動テストから推定しません。Linux やブラウザーの版別サポートは、現行文書に確認記録がありません。

## トラブルシューティング

| 表示・症状 | 確認と対応 |
| --- | --- |
| HTTPS または localhost が必要 | 配信側・視聴側とも安全な URL を開きます。別端末では信頼された HTTPS URL を使います。 |
| ブラウザーが共有に対応していない | `getDisplayMedia()` と WebRTC が使えるブラウザーで開きます。権限がある URL から操作してください。 |
| 共有がキャンセルされた・許可されなかった | 配信ページの「共有する画面を選ぶ」を押して、ブラウザーの画面選択を完了します。 |
| 画面を取得できない | macOS ではシステム設定の「プライバシーとセキュリティ」から Chrome の「画面収録とシステムオーディオ録音」権限と再起動要求を確認します。他の OS でも画面共有権限と選択対象を確認します。 |
| コードを使えない | コードの発行から 2 分以内に接続し、配信側で現在表示中のコードを使います。コードは視聴先 1 件で消費されるため、配信を再開して新しいコードを発行します。 |
| 確認番号の後も接続できない | 両画面の 6 桁の番号を照合してから配信側で許可します。接続が 30 秒で失敗する場合は、両端末が同じ HTTPS サーバーを使い、ネットワークが WebRTC の直接接続を許可する環境か確認します。システムに STUN/TURN 中継はありません。 |
| 共有映像が表示されない | 接続状態を確認し、映像再生が求められたら「映像を再生」を押します。配信側で共有を停止した場合は新しいコードで接続します。 |
| 視聴側で音が出ない | 配信側で共有音声トラックが取れているか、出力先が「共有元のみ」になっていないか確認します。視聴側では「モニター音声」をオンにします。「共有先のみ」は音声付きタブを選び、PC 再生抑止が確認できる場合に限ります。 |
| 音が配信側へ回り込む | 同じ PC の画面全体を共有している場合は、視聴側で「モニター音声」をオフにするか、配信側で「共有元のみ」を選びます。 |
| 「VRを開始」が使えない | ブラウザーが immersive VR を提供するか、接続した機器が対応しているかを確認します。XR セッション開始が拒否された場合は、画面の状態表示を確認してユーザー操作から再試行します。 |
| ファストトラベル後に映像面を見つけにくい | 同じワールド内の移動では接続とワールド配置が続きます。視点の前へ置き直すには「視界の前に置き直す」を押します。別ワールドへの到着時は視線の前へ再配置します。映像面を隠していた場合は「モニターを表示」を押します。 |

## 再現・検証の入口

- `npm run test:monitor` はシグナリング、接続、キャプチャ判定、映像面配置、WebXRモック、音声グラフとcontrollerのCPUテストを実行します。
- ビルド後の `COAST_CHROME_CHANNEL=chrome npm run test:monitor:browser` は二つのタブを使い、合成キャプチャから実ブラウザーの WebRTC 映像・音声、配置、切断と解放を確認します。詳細な条件は[ブラウザー回帰テスト](verification.md#ブラウザでの回帰テスト)にあります。
- macOS の画面選択と OS 音声、Windows の画面・音声、別端末のネットワーク経路、実機 WebXR は自動テストから切り離し、[仮想モニターの実機確認](verification.md#仮想モニターの実機確認)に従って確認します。

共通UI移行の実装段階では、[controllerのCPU回帰](../scripts/monitor-controller.test.mjs)8ケースと既存モニターCPU回帰71ケースの成功を確認しています。これは状態境界、承認前のpeer未生成、機微値の分離、同期chooser入口と遅延停止、配置代替、XRからの準備遷移などの開発側確認です。新UIを統合したブラウザー操作、4K相当の判読性・レイアウト、応答時間、実OSの画面選択、物理HMDをすべて確認した意味ではありません。実装段階の結果と最終統合版の結果を区別し、後者は[検証ガイド](verification.md)に従って記録します。

関連コード: [エントリー](../src/main.ts) · [シグナリング](../server/virtual-monitor-signaling.mjs) · [セッション](../src/monitor/monitorSession.ts) · [キャプチャ](../src/monitor/monitorCapture.ts) · [視聴controller](../src/monitor/monitorView.ts) · [配信controller](../src/monitor/monitorSenderController.ts) · [共通command](../src/monitor/monitorCommands.ts) · [WebXR](../src/monitor/monitorXR.ts)

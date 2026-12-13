# 検証と配布ビルド

依存関係は [README の起動手順](../README.md#起動と操作) に沿って用意します。変更時に必要な共通ゲートは [AGENTS.md](../AGENTS.md#検証)、文書変更の受け入れ条件は [文書の責務と更新基準](documentation-structure.md#更新と受け入れ) を参照してください。

## 制作前の検証設計

調査・設計・制作実装・検証の共通工程は[専門分野の業務工程](agent-harness.md#専門分野の業務工程)、合否と証拠の原則は[受け入れと実物検証](agent-harness.md#受け入れと実物検証)に従います。制作前に、依頼と設計の正本から受け入れ条件を定め、各条件について次の確認方法を設計資料またはIssueへ記録します。全関連分野の確認を、単体の生成・構造、配置・組合せ・伝達、知覚・体験と、分野間の相互作用へ対応付けます。

| 記録項目 | 確認する内容 |
| --- | --- |
| 受け入れ条件と判定基準 | どの用途・要件を満たすか、合否を分ける観察結果・測定値・許容範囲、依頼内で必須か任意か。数値だけで表せない品質には、比較対象と観察する差を示します。 |
| 入力と条件 | 使用する素材・データ・版、初期状態、位置・向き・画角、時刻、移動経路、音量、描画設定、操作手順など、結果に影響する条件。 |
| 機器と環境 | OS、ブラウザー、画面・音響・入力機器と設定、必要な較正、模擬した部分、実機を使う場合の機種と接続方法。 |
| 観察・測定方法 | 見る・聴く・操作する対象、測定する量と方法、比較条件、保存する画像・音声・ログとその参照先。 |
| 結果と制約 | 実施日時と対象版、期待結果と実結果、合否、その方法で確認できた範囲、未実施・未確認の必須条件と解消方法。 |

見た目、定位、材質感、空間のつながり、操作感などの知覚要求は、成果物を観察・試聴・操作し、必要な測定を組み合わせて直接評価します。設計した数値が入っていることや画像の画素差だけで、要求した体験を合格にしません。下記の既存ゲートが受け入れ条件を拾えない場合は、対象に近い検証や利用条件をそろえた直接評価を追加します。

## 証拠の範囲と確認できない条件

証拠には、次の種類と確認範囲を併記します。直接観察した結果と、資料・計算からの推定を区別し、各手法で示せない部分は[受け入れと実物検証](agent-harness.md#受け入れと実物検証)の原則に従って扱います。

| 証拠の種類 | このリポジトリでの例 | 別に確認が必要な範囲 |
| --- | --- | --- |
| 計算・シミュレーション | 形状の余裕、音の経路・残響の計算。 | モデルや仮定の適用条件、制作物・出力での成立。 |
| 模擬入力・模擬メディア | WebXR、共有ダイアログ、合成映像・音声を用いるブラウザー試験。 | 実コントローラーの操作・追跡、OSの画面取得・音声経路。 |
| ブラウザー出力の測定 | 描画の画素値、Web Audioの波形・遅延。 | 表示機器やレンズを通した見え方、耳元での定位・聴感。 |
| 実機測定 | 使用機器と条件を記録したフレーム時間、表示・音響・入力の測定。 | 測定していない機種・環境への一般化、測定量に含まれない知覚品質。 |
| 知覚評価 | 条件をそろえた観察・試聴・操作と、評価者の所見。 | 評価していない経路・条件、別の利用者の反応。利用者の反応を測った結果と所見を分けます。 |

開発側の必須検証で機器、データ、権限、観測手段を利用できず代替確認を行った場合は、結果に「代替方法・確認範囲・限界・未確認の必須条件・解消に必要な環境や操作」を併記します。たとえば合成音の伝送が通っても、OSの音声経路が受け入れに含まれるなら、その条件は未確認のまま保持します。独立して進められる工程を続け、阻害された工程の達成済み成果・残作業・解消条件はIssue・PRへ記録します。未実施を確認済みへ置き換えたり、結果に合わせて必須を任意へ変更したりせず、元の受け入れ条件と照合します。

所有者の対象機器で行う確認は、[実機確認と開発受け入れの分離](agent-harness.md#実機確認と開発受け入れの分離)に従います。下記の実機手順は運用確認用で、Issue受け入れ・Ready・マージ・closeの前提ではありません。開発環境で実行できる確認を終え、その証拠と実機の未確認を分けて記録します。

全体の判定・画面上の要約・レポートは、下位の必須ケース、演奏イベント、工程の不合格と未検証を引き継いでください。下位の測定結果を詳細JSONにだけ置き、上位では「不合格なし」と表示して合格を連想させてはいけません。`null`、測定窓の無音、対象不足、検査していない項目、空の検査集合を合格へ変換しません。上位の判定に反映する集約規則を設計し、不合格・欠測を含む実データで、保存値と利用者が読む要約の両方を検証します。

### 運用確認の記録と既存Issueの整理

受け入れ欄には実装・開発環境の描画/音/操作・模擬XR・計測・回帰・レビューと配送の条件を置きます。機器固有の判読性、姿勢、色、追跡、コントローラー、実音声、実GPUの性能は別の運用確認欄へ置き、未実施を開発進捗の分母へ数えません。通常画面や模擬XRで確認できる同じ機能まで省略しないでください。

既存の実機待ちは、関連PRがmainに入っているか、開発側の条件・回帰・レビューが完了したかを先に照合します。移す条件と理由・影響を記録し、旧条件を取り消し線等で追跡できるようにして運用手順へ参照します。開発側も配送済みならcloseできます。未merge・未実装・開発側の未検証/不合格はそのまま残し、必要な作業を終えてから判定します。

## ワールド制作の検証記録

適用と進行可否の正本は[初回提示の品質基準](agent-harness.md#ワールドの初回提示の品質基準)です。本節はその証拠の取得・比較・再検証の方法を定めます。対象の設計正本と検証記録を参照し、Issue・PRへ同じ内容を多重転記しません。対象版、確認者、日時、受け入れ条件IDと実結果を結び、未実施・不合格を上位の判定にも引き継ぎます。

### 観察・設計・出力を結ぶ記録

参考画像の原資料IDと版、解像度・縦横比・向き、取得と利用条件を[素材ガイド](assets.md#参考画像と解析用の派生物)へ対応付けます。全景、重複グリッドの範囲、対象別切り出しは原画像の画素座標（原点・軸・矩形範囲の規約を明記）で識別します。同一物体のID、特徴点・輪郭・支持/接続・遮蔽の関係、観察と推定の確度を設計正本で統合し、3Dの座標・寸法・生成定義へ結びます。切り出しの確認だけで全景の整合を省略しません。

設計記録では、世界の平面・断面と、許可する移動/姿勢、窓・開口・反射・遮蔽解除から決めた観察範囲を対応付けます。画像に対応する観察点と、画像外・構造・環境の成立を調べる観察点は別のIDにします。粗い3Dモデルの起動方法・入力版・実巡回結果・独立設計レビューと是正、詳細版の結果を同じ対象へ対応付け、重大な構造問題の解消前に詳細制作へ進んでいないことを確認します。

### 撮影と照合の記入表

[原画像とプレイ画面の照合](agent-harness.md#原画像とプレイ画面の照合)では、目標にする画像ごとに以下を用います。先に設計正本へ撮影手順と判定基準を置き、版を固定します。実測と判定は対象の検証記録に追記します。

**撮影手順**　資料ID・版／用途・合意した変更／ワールドと到着点／そこからの操作、足元と視線の目印／姿勢・画角・画面比・時刻・画質／その場を離れ、裏側や室内を経て戻る経路。座標を知らない人が通常の画面から再現できるように書き、[実測値](#比較画像の取得条件)を添えます。

**制作前の判定表**　全景に一行、必須の関係ごとに一行を使います。見える物の名前だけでは判定できません。次の観点で、欠けると景観が変わる特徴を拾います。

- 構図は、前景が画面を縁取る幅、主役の輪郭と周囲の抜け、背景の層と見える面積を測ります。配置合わせに使った点以外の境界も選びます。
- 造形は、大きな形、中くらいの部材、近づいて見える継ぎ目や表面の順で比べます。段差や厚みを平面で済ませた箇所、同じ形の反復で原画像の密度や変化が失われた箇所を探します。
- 光は、最も明るい場所、暗部に残る色、照り返しや接触部の陰、距離による輪郭と色の変化を比べます。灯具が点灯していても、周囲の材質に光が届いているかは別に確かめます。

下は架空の回廊を想定した記入例です。数値は他の画像に流用しません。

| ID・初回判定 | 原画像で見える関係 | 許容範囲と根拠 | 差し戻す例 |
| --- | --- | --- | --- |
| 全景・粗い3D | 左右の暗い柱の間から明るい庭が開き、奥に小さな門が立つ | 門の両脇に庭が残り、手前の柱が最大の暗部を作る | 門が画面を占め、回廊から見通す距離が消える |
| 開口・粗い3D | 幅2000 pxの原画像で左から測った柱の内縁は600と1400 px。門の右端は1360 pxで、右柱まで40 pxの空き | 柱の内縁と門の右端は各±10 px。隙間の半分以上を残すため、両側のずれの合計を20 px以内にする | 中心点が合っても、柱が門に重なる |
| 灯り・代表箇所 | 床の反射が格子の影で途切れ、奥ほど弱くなる | 水滴による個々の輝点は変化してよい。影との交差と減衰は維持 | 床全体が同じ明るさで発光する |

**版ごとの結果表**　全景・各ID・移動と再撮影を分けます。新しい版では以前の不合格も追跡できるようにします。

| 段階・版・判定者 | ID・比較証拠 | 実際に見えた関係・差 | 判定 | 原因・戻り先・再検証 |
| --- | --- | --- | --- | --- |
| 例・模型1・設計評価者 | 開口・全景と右柱の同一矩形 | 右柱の内縁は1350 px。門の右端1360 pxを10 px隠す | 不合格 | 柱間と視点を断面で再検討し、模型2で全景・両縁・横移動を再確認 |

[既存出力での適用例](kasumi/verification.md#参照景観の再判定)では、撮影点への復帰と景観の一致を別々に判定しています。

**比較の順序**

1. 通常の到着点から手順どおりに移動し、操作表示だけを除いた実画面を保存します。撮影専用の差し替え、原画像の貼り込みによる代用、デバッグ飛行、非公開のカメラ位置、撮影後の補正で成立する構図は受け入れません。
2. 原画像と出力を同じ画面比・表示寸法で並べ、まず全景で視線を引く場所、明暗の大きな塊、奥行きと密度を記します。次に交互表示か重ね合わせで輪郭、端、隙間を追い、同じ矩形を原寸で見比べます。解像度が違う場合は全体の等比換算を記録し、片側だけの切り直し・部分ごとの位置合わせはしません。
3. 原画像で見えたものの欠落と、新たに画面を占めたものの両方を探します。数値は原画像の観測位置からの差を記します。動く光や水は連続フレームで方向・明暗・広がりを比較し、偶然合った一枚に依存しません。最後に全景へ戻って局所の修正が別の関係を崩していないか確認します。
4. 撮影点の左右へ動き、近づいて裏へ回り、[全方向と連続経路](#全方向と連続経路の確認)を確認してから再撮影します。独立評価では到着点からの再現も試し、結果を同じIDへ対応付けます。
5. 提示時は最終版のプレイ画面、再撮影の手順、全景と主要箇所を同じ大きさで見比べられる資料、許容した差と根拠をまとめます。[利用条件](assets.md#参考画像と解析用の派生物)に従い、公開できない原画像や比較図は非公開のまま扱います。

### 比較画像の取得条件

候補版と最終版では、全景と初期解析のグリッド・対象領域を再取得します。比較元・変更後の実行入力（commitに加え未回収の入力差分があればその同一性）、参照原本、撮影手順・ツール/版と次の値を保存します。

| 条件 | 記録・照合する値 |
| --- | --- |
| 表示と内部描画 | CSS viewport、出力画像の画素寸法、aspect、devicePixelRatio、実際のdrawing buffer幅/高さ、レンダー倍率・品質設定。CSS寸法から内部解像度を推測しません。 |
| カメラ | ワールド位置、方向/quaternion、眼高・姿勢、垂直FOV、zoom、aspect、near/far、projection/view matrixとview offsetの使用有無。XRは眼ごとの投影と模擬/実機の区分。 |
| 光・環境 | 時刻と経過時間、照明/露出/色処理、天候、雲/水/風/生物の状態、必要なseed、可視/LOD条件。制御していない変数は差として残します。 |
| 比較方法 | 全景の対応、原寸並列、同一座標のcrop、必要なoverlay・特徴点/輪郭/接点の誤差と許容値、観察結果。加工した画像は原出力との対応。 |

Three.jsでは[WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html)の `getDrawingBufferSize` と実際の出力を照合し、[PerspectiveCamera](https://threejs.org/docs/pages/PerspectiveCamera.html)の投影条件を取得します。使用中の版のAPIと実値を確認し、設定値の保存だけで出力一致を認定しません。写真の撮影条件は確認できた値と推定を分け、単眼画像で一意に復元できない深度・材質・寸法を仮定として残します。投影差・露出差・動く対象の差を、形状や材質の不良と区別して診断します。画素差や単一の類似度を完成品質の合否の代用にはしません。

### 全方向と連続経路の確認

[粗いモデル](agent-harness.md#粗い3dモデルと独立設計レビュー)、制作候補、最終版それぞれで、設計した範囲と経路に確認結果を対応付けます。開始点・写真方向・反対方向・左右・上下、座位/立位/低姿勢、主要動線・移動端・高低差・窓端・開口・遮蔽物の背後を対象に、重要点での360°観察と連続した移動を行います。許可する入力や頭部移動が増えた場合は観察範囲も更新します。

対象点・経路・視線/姿勢・環境状態ごとの被覆表から画像/動画・録音・操作・計測へ参照を置きます。固定点の画像だけでは、移動中に現れる欠落や出現/消失を確認済みにしません。有限個の視点を撮った数だけで連続領域全体を証明せず、共有座標・支持面・開口・水際・地形の接続という設計上の条件と、危険箇所を横切る経路の直接確認を組み合わせます。確認していない領域・状態は明示します。

幾何検査は、実メッシュと実カメラの投影、接地/支持・開口・重複面の検査を対象にします。[Raycaster](https://threejs.org/docs/pages/Raycaster.html)を使う場合は対象layer・子孫・表裏の扱いを記録します。別の代理形状だけに接点があることや、裏面を無視したrayの非交差を立体の成立証拠にしません。材・水・霞・影などを診断用に分離した結果は原因分析用とし、最終の通常表示でも再確認します。

昼夜、灯具の点消灯、天候・時間進行、音源/生物の状態、離脱/再訪など該当する変化について、切替中と安定後を確認します。構造の切断、支持や裏面の欠落、奥行きの不足、不自然な水際やLOD境界、状態の不連続が見つかった場合は、不合格の位置・入力・画像を保存します。形状・配置・材・光・投影・環境モデルへ原因を分け、設計起因なら正本・図面・共通データ・生成処理を直し、同じ失敗経路と変更の影響先で再判定します。

### 通常画面の姿勢移行

[論理姿勢と表示視点の契約](worlds.md#通常画面の姿勢と表示視点)を、`node --test scripts/coast-controls.test.mjs` と変更経路のビルド後ブラウザー試験で確認します。数値補間、実Appのcamera接続、実際の画面出力を別の証拠として記録します。

- `C` と既存の姿勢選択を使い、立位→しゃがみ、復帰、途中の反転の時系列を保存します。論理眼高・姿勢結果は即時に切り替わり、足元は保たれ、表示高さは途中値を通って0.18秒で終端へ達することを照合します。秒の経過時間とmのoffsetを分け、異なる `dt` 分割・長いframe・非有限/負の入力、終端の残差0をCPUで確認します。静止画1枚や目標値だけで実trajectoryの成立を判定しません。
- 低天井で立位要求を拒否したときは、論理姿勢も表示移行も変わらないことを確認します。しゃがみ直後に低い開口へ向かい、足元の支持層を保ちながら残る表示頭部で進入を保留し、頭部が通れる高さになると移動が再開することを確認します。水平移動の判定をXR扱いや速度上限の変更で代用していないことも照合します。
- ファストトラベル・着席・ワールド変更、跳躍/落下、入水/潜水、飛行、XR開始/姿勢要求、退役で残offsetが再出現しないことを確認します。メニューを開いた間は移動が止まり視点移行は終わること、OSの動きを減らす設定を初めから/途中で有効にすると即時切替になることを分けて確認します。
- cameraとrayの整合は三層で照合します。`copyDesktopView` の途中の表示cameraからは実Meshへhitし、即時切替済みの論理cameraからはmissする正負対照を、本物のThree.js `Raycaster` を使うCPU unitで確認します。Appのイベント時更新とray・モニター・掴み・listener・描画のcamera参照はsourceの独立査読で対応付け、実main renderとlistenerのtrajectoryはブラウザーで観測します。これらを遷移中のブラウザーactual hitの測定と混同せず、その実入力hitとXR実機は未評価として記録します。共有や保持中の物、音声の寿命を視点補間のために作り直しません。
- 模擬XRでは既存の眼ごとのposeとrig/座席offsetが使われ、通常画面の残offsetを持ち込まず、追跡された頭部へ人工的な上下補間を加えないことを確認します。0.18秒の数式・回帰成功と、実HMDの快適性・追跡・提示品質を分け、未確認の機器固有結果を保証しません。

### 家具の身体透過

[全ワールド共通の方針](worlds.md#家具と身体移動)に従い、変更した家具の種類と登録経路を棚卸しし、身体の移動阻害・支持高さ・頭上制限のすべてから対象が外れていることを確認します。CPU用の配置定義と、バッチ化前の実メッシュから作る判定の両方がある場合は、それぞれを照合します。関連するナビゲーション試験と[変更影響によるゲート選択](#変更影響によるゲート選択)を使い、新たな受け入れ条件を既存試験の成功だけで確認済みにしません。

通常画面と模擬XRで同じ代表経路を通り、椅子の背・肘・脚、机の天板・脚を正面・斜め・横から横断します。立位・低姿勢・ジャンプ、対応ワールドの飛行と上下移動、非ゼロの頭部offsetを含め、終点まで進めること、家具の高さへ持ち上がらないこと、下面で上昇や姿勢変更が止まらないことを身体・頭部座標と実出力で照合します。映画館の背もたれ、住戸バルコニーの椅子、アトリウムのソファ・共用カフェ・R2客席・店舗の机と座席を、変更経路に対応する代表例として使います。海岸・展望台のベンチ、湖畔の低卓は既存の透過を保ちます。

同じ検証で、壁・固定窓・閉扉・床端・階段・手すりと、対象外の鉢・展示ケース・サービスカウンターなどの境界が維持されることを否定系で確認します。座席移動後の位置・眼高、通常表示の家具、湖畔行灯の床と天板への解放、家具に遮られた対象の把持拒否を別に確認し、身体透過を描画・小物支持・ray遮蔽の無効化へ広げていないことを照合します。音響の入力や形状を変更していない場合は、その入力閉包と既存証拠の再利用範囲を記録します。模擬XRの結果から実HMDでの知覚・追跡・性能を保証せず、機器固有の確認は[所有者の運用確認](agent-harness.md#実機確認と開発受け入れの分離)へ分けます。

### 高さに応じた飛行の確認

`node --test scripts/coast-controls.test.mjs` は、純粋な上昇/下降、斜め移動、衝突時の最後に安全なXYZ、従来の2引数判定、床/天井、模擬head offsetと退避を確認します。亭は段違い屋根上の通過と主外殻内の停止、ドーム頂部および側面の余裕境界の内外を調べます。形状と移動の検査は、[ナビゲーション契約](worlds.md#共通座標ナビゲーション契約)と同じカメラ中心・余裕半径を使います。

ビルド後の直接確認では、`?world=overlook` を開き、通常の自由飛行で屋根の側面・下面・上方へ近づきます。屋根の実体で停止し、その上空を水平に通過できることを同じ姿勢と入力時間で比較します。上階西端x=10.88 mを越える上空経路と、純粋な上昇/下降、斜め接近を含め、cameraの時系列位置と主描画を保存します。代表的な比較起点は(x=29 m, y≈400.265 m, z=20 m)です。x=24 m付近は既存の上階平面内にあるため、その通過だけで旧平面境界の解消を判定しません。

模擬XRでは頭部を含む移動停止と重なりからの退避を調べ、1対1の物理head追跡を制限した結果へ読み替えません。実HMDの追跡や機器固有の見え方は所有者の運用確認として別記します。飛行修正の確認は、地形・植生・舗装・遠景・音響を含むワールド全域の完成判定を代替しません。

### 展望台の自由探索経路

ビルド後の限定試験は `node --test scripts/overlook-navigation.browser.test.mjs` で実行します。`test:coast:browser` と影響ゲートの海岸ブラウザー群にも登録しています。`OVERLOOK_NAVIGATION_ARTIFACTS` へ出力先を指定すると、入力条件、元配布chunkと参照観測を加えた応答のhash、経路の位置・支持、実表示三角形との照合、通常描画の画像を保存します。観測応答は未改変の配布chunkと区別します。

中央・西・東・上階の4着地点を昼夜の通常UIから選び、URLの `world`・`place`・`time` と実眼高を確認します。東階段は主床から踊り場・上階を往復します。欄干を保ち、上空から旧矩形の外へ進み、標高451 mを越え、(50,−50) mと(0,−200) m付近へ着地して歩きます。着地点の足元を、実表示geometryのFloat32三角形から独立計算した高さへ照合します。昼夜の同じ地点を見回し、海岸への往復でもURL・時刻と着地を確認します。

長い経路は実Controlsへの固定dtの模擬XR入力で進め、途中に通常描画を挟みます。開始点を固定した接触診断と、移動先UIからの到着・連続経路を分けて記録します。実模擬XRセッションでは頭部offsetを実欄干へ重ね、スティック相当の接近停止と退避、1対1頭部追跡と実両眼の描画を確認します。これは実機入力、実時間の移動速度、GPU性能の保証ではありません。既存の通常歩行・足音・階段ブラウザー試験も関連変更に応じて選びます。

表示field外は追加制作せず、支持なしとします。外側へ人工壁や全域デッキ支持を置かないこと、有限座標での落下と飛行再開はControls・地形の直接回帰で確認します。遠方都市・動く車両の全面的な物理化や物理HMDの運用確認は、この限定試験と分けます。

### 展望台の表示地形と局所支持

`node --test scripts/coast-terrain.test.mjs` は、地形のtile化前後で面・頂点・法線が保たれることと、`sampleHeight` が実Float32三角形への独立ray交差に一致することを確認します。格子の対角線の両側、格子/帯の境、表示field端と非有限入力を含めます。解析標高関数を同じ関数で再計算しただけの一致は、表示面の検査へ数えません。

配置全数を調べる場合は、実instance matrixで変換した幹下部/株元・岩の基部と、同座標の実表示triangleを照合します。葉先を基部の分母に含めず、地下根リングの離隔と目に見える幹の地表交差を区別します。基部の最高点が−10 mm以下（Float32誤差±0.1 mm）へ入ること、支持polygonが退化しないこと、全体埋没がないこと、個体数・局所形状・XZが意図せず変わらないことを合わせて記録します。

実画面は、同定したsage/buckwheatと緩斜面/急斜面の岩を、同じcamera・投影・内部buffer・時刻・品質で前後比較します。通常画角を主証拠にし、狭い診断画角やcropは補助へ分けます。目標位置に別の大きい株が重なる場合はactual world AABBと画面投影で対象を同定し、遠方の点が読めない画像を全個体の接触証明にしません。音源7点の支持高さと、無効な支持入力を音声graphの確保前に拒否することも確認します。

地形の入力が変われば、その入力と交差する個体/音源の支持を再検証します。全域や景観の合否、環境音の自然さ、実HMDの挙動はこの局所支持の判定と分けます。

### 展望台の床断面と受影

敷石は全fieldの厚み・閉鎖面・面向き・重複面と、bed/grout/既存capの接触を実geometryで照合します。非石部と外縁の旧高さ、亭の実6footprintのbearing、backingからcap/foundationまでの連続を確認し、敷居の抽出前後で亭の描画属性/indexと飛行volumeが変わらないことを比較します。歩行の基準Y=346 mと足音の材区分も保持します。

通常画角で床の全景、notch、敷居、rear外周を立位・低姿勢・許可された低い飛行から比較します。敷居前の例はcamera(0,346.30,7.45) m、target(0,345.985,8.565) mです。カメラ・投影・raster・時刻・品質を揃え、支持帯が前面へつながること、床の不意な段差や過度な目地の溝がないことを確認します。上面が床裏を遮る画像は、下面の支持証明へ使いません。

斜めの縞などが現れる場合は、map/bump無効とreceiveShadow無効を別々に比較し、材・geometry・受影の原因を分けます。診断後は元の状態へ復帰して通常frameとの一致を確認し、診断画像で品質合格を出しません。全影無効や支持寸法の変更で原因を隠さず、受影の是正は通常の光と接触影を残す条件で確認します。床支持と材/影の最終品質は別の判定です。

局所受影のCPU回帰も `node --test scripts/coast-terrain.test.mjs` に含めます。domainを実支持前面へ照合し、normalBias付き比較座標と実面のUVアンカーを混同したときの内外判定反転を、独立なUV連立式で再現します。生成shaderでunbiased UVの受け渡しと比較深度の分離を確認し、options未指定・非選択材の経路を照合します。これはGPU compileや完成画質の代替ではありません。

ブラウザーでは低眼高の敷居前、昼夜、左右の実端、通常のベンチ・手すり、固定方向の小移動を確認します。対象前面の縞だけでなく、別casterの接触影、支持面と周辺との境界、domainに有効texelがない場合の切替を観察します。少数の静止点は、その間のすべての頭部移動や連続境界を証明しません。材の斑と影の細筋を区別し、原因を再分離していない残留模様は観察結果のまま記録します。

深度を診断する場合は、通常frameの描画直後に取得したactual shadow matrix、map寸法、比較方式と現在の受影点からkernel texelを求めます。別frameのindexを流用しません。比較samplerの逆算には、実textureのtype/format/filter/compare、実uniform binding、比較深度0/1と既知depth control、kernelの被覆、原map不変、診断資源の解放と通常PNG hashの復帰を対応付けます。depth=1は正当なclear領域の場合があり、全binaryという条件だけで正しい取得としません。比較samplerの逆算、raw attachment取得、実fragment導関数の取得は区別します。source/distと実画面・数値の版付き証拠はIssue/PRの検証記録から参照し、実GPU費用と未確認の物理HMD条件も別記します。

2026-11-28の固定候補比較では、ANGLE/Metal・1920×1080・DPR1・high/day、同じcameraと姿勢で各24有効queryを取得しました。展望台はprepareRenderを持たないためmain描画だけを測り、受影補正前C9の中央値5.174 msに対し有限面v2入りC11Rは5.337 ms（約3.16%増）でした。disjoint、未取得query、計測中のprogram増加は0です。単回・固定順・短時間の局所費用であり、全域の平均や実HMDの達成保証ではありません。

### 展望台の道路地形と道路音

設計入力と生成順は [道路と地形の設計](overlook/road-terrain-design.md) を正本とします。`node --test scripts/coast-terrain.test.mjs` で元16路のXZ/横断frame、縦断の小さい持上げ、実chordの勾配、近側の地中曲線、実地面の切断と合成sampler、実headwallの開孔、背面の土断面と車両matrixの有限性を確認します。幅とshared XYZ、車両包絡、slabの閉鎖は共通planと生成geometryを別途照合します。独立した全数検査では、lining外三角形と掘削前地表の交差polygon全体で土被りを調べ、橋脚の全footprintと実地盤・slabを照合します。頂点だけのsampleや公称中心の重なりを全域の最小離隔へ読み替えません。

道路の支持volumeと描画面の所有も分けて確認します。閉鎖slab全三角形のedge閉鎖、実asphaltとの上面一致、下面と両端面の保持、内部上面・側面の非描画、道路あたり一つの可視groupと資源解放をterrain testで調べます。遠方の通常像に破片や筋が出た場合は、実camera/projectionと深度bufferの精度を記録し、同一状態の一時表示切替で原因を分離します。診断の非表示像を採用品質とせず、修正後は正常な全外殻を描いて昼夜・斜め・下面・端面・隣接物の遮蔽を比較します。

実画面では主床の同cameraの昼夜・左右・背面と、高さ450 mの全周を比較します。旧切断の比較点はcamera(33,450付近,−22.5) mの東向き見下ろしです。坑口は実ID、入口・上/下・側面、車/灯火の通過を対応付け、手前地形に遮られた像と口内の確認を分けます。遠方13端は通常画角の実投影・遮蔽・原寸可読性で分類し、必要な端だけ追加観察します。外部XZや通常到達しないYを使う診断は、合法経路の実証と別記します。移動範囲や霞を変えて可視境界を隠すことは受け入れません。

道路音では源長の分割総和、左右孔のarrival、manualの内外距離、Panner rolloff=0、元8路の再生率/offset、非有限metadataのgraph生成前拒否をCPUで確認します。実PCMは同じ音源buffer・開始位相・seed・mix・cameraで旧8声と新22声を各30秒、正規化なしのlossless LRへ収録します。mono/LRの20–125 Hzと125 Hz–4 kHzの帯域RMS、1秒envelope、peak、声間相関を比較し、源powerと耳元の合算を同一視しません。固定yawと左右90°は区間を分け、聴感では定位の飛び、反復・位相のうなり、音量・高域の不自然な変化を調べます。

CPU/GCとHRTF負荷は録音器を外した実ブラウザーで、同じpose・画質・warm-up・区間を使って測ります。Nodeの伝搬計算時間だけを音声graphやGPU/HMD性能へ読み替えません。音声の採用素材は変えず、坑内反射・放射指向性の測定モデルを実装したとは報告しません。実HMDの確認は所有者の運用記録へ分けます。

### 最適化と実行性能

空間構造の検査と、LOD・カリング・チャンク/読込み・更新頻度の選択の検査を分けます。正面だけでなく、境界横断、急な向き変更、接近/離脱、影・反射に見える対象、再訪の経路で確認します。遠方という分類だけで板状化や未完成面を許容せず、利用距離・視角・移動速度・重要性から選んだ簡略化の結果を直接比較します。音・生物・環境の状態も同じ世界の時間と位置へ整合することを確認します。

性能要件がある場合は、機器・OS/ブラウザー・解像度/DPR・画質・状態・経路、ウォームアップと計測区間を定め、GPU/CPUフレーム時間、メモリ、初期化/更新コストなど必要な量と判定基準を記録します。GPU時間の測定ができない場合は未測定とし、draw callや三角形数、ソフトウェア描画や模擬XRの値を実GPU/HMD性能と同一視しません。最適化で負荷が下がっても知覚品質の不合格は解消扱いにしません。

### 過去事例を工程設計に使う

以下は指定されたIssue/PRと現行設計・検証記録を照合した、工程の検出点への対応です。過去に実施した確認を新規則の全項目への適合証明へ拡張しません。現行座標・仕様は[アトリウム内装](atrium/tenant-interior-design.md)・[ソファ正面](atrium/sofa-facing-facility-design.md)・[湖畔](lake/lake-hall-design.md)の最新版を参照します。

| 履歴 | 技術上の問題・改訂 | 先行する検出点と修正確認 |
| --- | --- | --- |
| [Issue225](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/225) / [PR226](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/226) | 写真の構成を立体化し、探索接続と重複する床/手すりを調整。 | 全景/投影の整理から共通座標へ統合し、粗い3Dの階段・床の実移動で接続を評価。 |
| [Issue229](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/229) / [PR230](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/230) | 上階部材・売場奥行き・天窓/塔の重なり、受光・床の階調を再照合。 | グリッドと対象観察、投影固定の比較、斜視と照明切替で形/材/光の原因を分離。 |
| [Issue231](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/231) / [PR232](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/232) | 店頭の奥の回遊・壁・什器・光の詳細を設計。 | 観察と補完仮定を分け、平面/断面・共通データと目線の見通しを詳細制作前に照合。 |
| [Issue233](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/233) / [PR234](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/234) | 外殻が店内の奥行きを遮り、入口/什器を実画面から改訂。 | 粗い3Dで全入口と斜めの視線・床の連続を確認。実画面の遮蔽からシェル/開口設計へ戻す。 |
| [Issue269](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/269) / [PR270](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/270) | ソファ正面の写真外を設計。初期候補の上階が用途を伝えず、改訂査読RF1〜RF3・再実装・最終比較を実施。 | 主視点の粗い3Dを独立評価し、用途と遮蔽を判定。[実際の設計差し戻しと最終比較](atrium/sofa-facing-facility-verification.md)を候補段階でも繰り返す。 |
| [Issue241](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/241) / [PR242](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/242)・[PR243](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/243) | 画像外の仕上げ・地形終端・移動境界、石環の投影を改訂。 | 全域設計、粗い3Dの背面/上下と端部、画像対応方向の投影比較を別々に実施。 |
| [Issue250](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/250) / [PR251](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/251) | 窓端で岸の終端と反復する白線が露出。 | 端部・低姿勢・遮蔽解除の連続経路と、材/水の診断、通常表示での再検証。 |
| [Issue254](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/254) / [PR256](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/256) | 遠景の単純な箱・規則的ファサードを改訂。 | 小さい重要対象を周囲付きで原寸観察し、庇/格子/基壇/斜面の接続を複数方向で確認。 |
| [Issue258](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/258) / [PR264](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/264) | 建築/地勢の断絶と雲による切断を改訂。 | 全域設計で地形・基壇・柱廊を接続し、正面/両窓辺と雲層を分けた診断を実施。 |
| [Issue265](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/265) / [PR266](https://github.com/stillshore-chirp/lumen-pilgrimage/pull/266) | 基壇/屋根の浮き、斜面と霞の境界差を原寸で再照合。 | 実メッシュの支持・広域斜面・共通座標の霞を、原寸比較と左右で変わる遮蔽から評価。 |

### ハーネスの机上適用検証

以下は本工程の適用を検討した5ケースです。各ケースの検出、証拠、不合格、戻し先、修正判定を規範と照合しました。結果はいずれも、指摘を未達として保持し必要な設計・実物確認へ戻す工程が接続されることです。これは実ワールドの描画・操作・音・性能を測った結果ではありません。将来の制作では各欄に対象版と実物の証拠が必要です。

#### ケースA：主視点と写真方向が異なる施設

- 検出：着手で開始位置と用途を確定し、全域設計と粗い3Dの主視点/反対方向を独立設計レビューへ出す。候補版でも同方向を観察する。
- 証拠：開始位置/向き・写真対応点の図とcamera値、用途/配置の設計、粗い3Dの正面/背面画像、レビュー指摘と是正の版。
- 不合格：写真方向が一致していても、開始視界に意図した用途・奥行きが成立しない。
- 差し戻し：全域のゾーニング、開始体験、視線/用途の設計正本と粗いモデル。
- 修正判定：同じ主視点と360°/移動経路で用途・接続を再評価し、独立設計レビューの重大指摘を閉じてから詳細制作。最終版でも再確認。

#### ケースB：窓端で現れる水際の切断

- 検出：観察包絡の設計、粗い3Dの両窓端/低姿勢、窓へ寄る連続移動と斜めの視線。
- 証拠：岸/水/斜面の共通座標、端部の経路と眼高・視線、切断が現れる画像/動画、支持/接続の実メッシュ検査。
- 不合格：岸と斜面の終端、隙間や制作境界が許可された位置/姿勢から露出する。
- 差し戻し：全域の地形・湖岸・水面の連続、移動/観察境界の設計。視界を隠すだけの修正で必要範囲を削らない。
- 修正判定：失敗位置と両端を横切る同条件経路、通常の水/材/霞の状態で切断が消え、支持・接続と周辺の見通しが成立することを確認。

#### ケースC：建築の裏面と開口の欠落

- 検出：全域の平面/断面と支持構造のレビュー、粗い3Dの背面・見上げ・見下ろし・開口の奥・反射面。
- 証拠：建築の閉鎖面/支持/隣接空間の図、対象IDと実形状、表裏を区別したray/接触検査、各視点の実出力。
- 不合格：輪郭が一致しても、見える背面/床裏/屋根裏が欠ける、支持がない、開口の先の空間が成立しない。
- 差し戻し：建築の全体形状・床/屋根・支持・開口/隣接空間の設計と生成定義。
- 修正判定：同じ視点/姿勢と開口沿いの移動、影/反射を含む通常出力で再確認し、図と実形状・移動支持面の一致を照合。

#### ケースD：移動や時間で崩れる環境

- 検出：設計で地勢・植生・生物・光/音の位置と状態を照合し、候補/最終版の連続巡回、時間/天候・LOD・再訪を評価。
- 証拠：共通座標/状態と時間の定義、経路・切替時刻・seed・品質、動画/録音・負荷測定、出現/消失と伝搬の比較結果。
- 不合格：遠景や植生が不自然に消える、音や生物が地形に整合しない、切替・再訪で環境の関係が不連続になる。
- 差し戻し：地形/生態/音/照明の環境モデル、状態寿命と最適化の選択設計。
- 修正判定：同経路と状態遷移、近接/離脱/反射/再訪を再実行し、連続性・実出力品質と該当性能要件の両方を確認。

#### ケースE：設計対象が実視界では遮蔽される

- 検出：原画像の遮蔽関係を再統合し、粗い3Dの主視点と候補版の全体/対象cropを独立評価。
- 証拠：対象ID・特徴点・可視領域の設計、実カメラの投影と遮蔽メッシュ、原寸の対応画像、独立レビューの判定。
- 不合格：解析・図面がそろっていても、体験に必要な対象や用途が開始点/必要な動線から読み取れない。
- 差し戻し：配置・高さ・開口・主視線と用途の設計。必要に応じ観察時の前後関係も再解釈する。
- 修正判定：同一camera/環境で全景と対象領域を比較し、連続経路で見通し・用途・周囲との接続を直接評価。座標テスト成功のみで通さない。

形式検査が確認するのは、[検査実装](../scripts/validate-harness.mjs)に定義した入口・正本見出し・様式の参照契約とリンクです。A〜Eの不合格の認識、専門判断、実物の確認や修正完了は、設計/コード/品質レビューと対象版の検証証拠で判定します。形式上の成功を、それらの実施や合格の証明にはしません。

## ゲートの選び方

外部音声を採用・加工する変更では、[音声の採用基準](assets.md#外部音声の採用基準)と個別案件の条件を照合し、`npm run validate:audio-samples` で台帳・配布ファイルのhash/bytes・使用パスを確認します。候補と採用済みを区別し、今回の箏に対するCC0限定を他案件の一律禁止へ広げません。この検査は権利連鎖・倫理・聴感の妥当性を保証せず、原典・切出し内容・品質の実質レビューが必要です。元録音を保持できない場合も、実際に取得した原本の種類・完全性・hashと取得手順を記録し、別の音声を同じ原本と扱いません。

| 変更範囲 | 実行するゲート | 確認できること |
| --- | --- | --- |
| 文書と参照だけ | `npm run validate:harness` | 現行文書と素材クレジットのリポジトリ内リンク、記載した npm スクリプト名、README からの到達可能性と、ワールド工程の正本見出し・入口/様式の参照契約を検査します。内容の正確さ、工程の実施、実画面品質や実機での動作は証明しません。 |
| アプリのコード | `npm run check:affected` | 比較元と変更入力から型/build・文書/素材・該当機能のNode試験を選びます。CIも同じ選択器を使います。 |
| 探索、移動、描画、音響、ワールド遷移 | `npm run check:affected -- --browser` | ビルドしたアプリの操作・描画・音響・時間帯引き継ぎをブラウザーで確認します。 |
| 仮想モニター、WebXR | `npm run check:affected -- --browser` | 別タブの接続、合成メディアの伝送、表示・配置・音声、Fキーでの掴みと解放、模擬WebXRでの探索を確認します。OSの画面選択ダイアログは試験用に置き換えます。 |
| 住戸または映画館 | `npm run check:affected -- --browser`（個別は residence/cinema のbrowser） | 該当ワールドの画面操作とブラウザー描画を確認します。物理ディスプレイ、スピーカー、VR機器の出力品質は所有者の運用確認へ分けます。 |
| 商業アトリウム | `npm run check:affected -- --browser`（個別は `test:atrium:browser`） | ソファ初期位置、立ち上がり、上階への移動、点灯による画面の変化を確認します。 |
| 星渦の大広間 | `npm run check:affected -- --browser`（個別は `test:sidereal`、ビルド後に `test:sidereal:browser`） | [投影・着地点と境界](../scripts/sidereal-navigation.test.mjs)、[固定視点の運動・飛行・音量・模擬XR・再訪](../scripts/sidereal-browser.test.mjs)。追加の比較は[設計資料](sidereal/hall.md)に従う。[撮影・巡回と移流の測定結果](sidereal/verification.md)。 |
| 水都・霞ノ宮 | `npm run check:affected -- --browser`（個別は `test:kasumi`、ビルド後に `test:kasumi:browser`） | [投影と街路・建物の境界](../scripts/kasumi-navigation.test.mjs) · [全域の検証記録](kasumi/verification.md) · [水面の動き・明暗・入室・登坂・音・模擬XR・再訪](../scripts/kasumi-browser.test.mjs) |
| 湖畔の広間 | `npm run check:affected -- --browser`（個別は `test:lake:browser`） | 正面の昼夜、Fキーと模擬WebXRのグリップによる行灯と光源の持ち運び、両窓と背面の歩行境界、全方向の見え方、ワールド間の時刻、環境音と模擬WebXRを確認します。 |

`npm run check:affected` は通常のローカルとCIの選択ゲートです。ブラウザー試験と実機の画面共有・入力・音響は、それぞれ別の確認です。`validate:harness` は維持対象の各文書を README から辿れることも検査します。

## 変更影響によるゲート選択

通常の検証と全検査は目的を分けます。変更のないワールドの試験を、別のワールドを改修したというだけで実行しません。[選択器](../scripts/ci-impact.mjs)は単体試験・ブラウザーのconsumerから静的import、型依存、literal URLやsource読込みを追い、比較元の旧版と実際の実行treeの依存を合わせます。PRのmergeによってmain側に増えたconsumerも含め、topic headだけのgraphへ限定しません。JSON内の音声入力hash、生成bank/WAV、配布音源、共通音声素材などimportに現れない入力は、理由付きの宣言で補います。単なるディレクトリ名だけを影響判定に使いません。ブラウザーsuiteの名前だけで対象を決めず、海岸試験の住戸/映画館の足音、モニター試験の住戸照明・Quest操作など、そのsuiteが実際に開いて検証するsceneもconsumerとして保持します。

```sh
# origin/mainとの分岐点からHEAD、staged/unstagedとuntrackedを含める。
npm run check:affected

# 選択だけを確認し、検査は実行しない。
npm run check:affected -- --plan-only

# 必要なブラウザーゲートも実行。必要時だけbuildを補う。
npm run check:affected -- --browser

# 任意の確定版と比較する例（BASE_SHAを実際のcommitへ置き換える）。
npm run check:affected -- --base BASE_SHA --head HEAD
```

同じHEADで一度通した関連gateは、比較元、入力path・素材・設定・環境の閉包が変わらなければ再利用できます。merge後のclean mainで空差分になった計画を、以前の変更の検証結果に使いません。確定版との再検証には `--base` / `--head` を明示します。全検査を明示する場合は下の `npm run check` を使います。

| 入力の例 | 選択する範囲・扱い |
| --- | --- |
| 箏のオフライン物理モデルだけ | 共通の型/buildと箏の数値・音源入力の検査。変更していない他ワールドやbrowserは選ばない |
| 同梱箏WAV・音声bank・権利台帳 | 実ファイル/台帳/音源の整合、必要な湖畔・比較画面consumer。WAVの実出力をmock fetchだけで合格にしない |
| 共通の音声出力・操作/XR | その入力に依存する複数ワールド/モニターを選ぶ。共有入力の変更である根拠を残す |
| 文書だけ、リンク先の削除/改名 | harness。文書の本文が変わらなくても消失する参照先を検査。アプリやbrowserの合格とは記録しない |
| オフライン図面の生成・改訂入力 | `scripts/draw-cinema-speaker-mounts.mjs`、`scripts/revise-residence-drawings.py`、`docs/residence/source/residence-70f-revisions.json` はharness。再生成一致・可読性・実装との整合は各図面の手順で別に確認する |
| 同梱ソフトウェア通知 | `scripts/prepare-cinema-code-licenses.mjs` と既知のThree.js 0.184.0通知3ファイルはbuildとharness。実import/URL・試験consumerも加算し、同梱後の通知・記録の版/バイト/hashを別途照合する |
| build/依存/CIの設定、未知の実行入力、履歴不足、構文解析不能 | 理由付きの全標準gate。browser計画も保持し、未実行を合格にしない |

図面と通知の宣言は[選択器](../scripts/ci-impact.mjs)のexact pathに限定します。未登録の生成処理・改訂JSON・別版通知は理由付き全検査です。選択やgate成功だけで、再生成一致や権利条件への適合を保証しません。

操作台帳のinvariant生成と、constructorを呼ばず実メソッドを検査するUI単体試験は、実際に読むソースモジュールと推移的なコード・JSONを入力にします。CSSをstubする生成器とワールドを作らない単体試験が取得しない音源・画像の宣言を、再生consumerとして扱いません。この境界は選択器で明示した読込み元と対象へ限定します。通常のruntime・browser consumer、明示的な素材読込み、旧版の依存は保持し、コード変更と未使用WAVの変更を分ける回帰で確認します。

[実行器](../scripts/check-affected.mjs)は固定したコマンド配列をshellなしで実行します。選択ゼロでは子processを起動せず、未選択を「非対象」、選択したが未実行のものを「未検証」とします。先行gateが失敗すると以後を止め、非ゼロ終了・signal・起動失敗・例外はCIの失敗です。成功した検査数で失敗を上書きしません。

`artifacts/ci/plan.json` に比較元/対象版・変更path・選択/非対象・理由、`results.json` に実結果、`summary.md` とgate別logへ証跡を残します。CIは同じ内容をStep Summaryと14日保存の `affected-validation` artifactへ出します。実機・知覚品質は、この選択結果で確認済みにしません。

### GitHubでの比較と必須チェック

[GitHubのPRイベント](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)では、既定checkoutはmerge treeです。選択はイベントのbase SHAとtopic head SHAの分岐点からの差分、実行はcheckoutしたmerge treeとし、両者を記録します。main pushは[push payload](https://docs.github.com/en/webhooks/webhook-events-and-payloads#push)のbeforeからafterを直接比較します。可変のorigin/mainや固定HEADの親で代用しません。[Gitのmerge-base](https://git-scm.com/docs/git-merge-base)と[差分仕様](https://git-scm.com/docs/git-diff)に従い、削除/改名の旧新pathとNUL区切りを扱います。初期pushのzero SHAや不足履歴を空の成功へ変えません。checkoutは全履歴を取得します。

[必須チェックのskip仕様](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#handling-skipped-but-required-checks)に従い、workflow自体をpath filterで消さず、既存の `validate` jobを常時起動して内部でgateを選びます。CIは標準gateを実行し、browserは従来どおり別のローカル/対象環境の検証です。[upload-artifact v4](https://github.com/actions/upload-artifact/blob/v4/README.md#inputs)は結果の保存に限定し、[GitHub/寄稿者のMIT条件](https://github.com/actions/upload-artifact/blob/v4/LICENSE)を確認しました。Actionのソースをゲームへ同梱しません。

### 選択規則の保守とレビュー

新しいworld、試験、動的読込み、素材/生成物を追加・変更するときは、選択器のテスト一覧・consumer・非import入力の宣言も照合します。packageの実コマンドと試験一覧がずれた場合、未登録の新しい試験がある場合は計画を不合格にし、登録・修正するまで成功にしません。未知の実行入力や履歴不足は理由付きの全検査とし、非対象へ放置しません。未知入力の対応を追加するときは、必要gateを選ぶ正例と無関係gateを省く負例の両方を `npm run test:ci-impact` で確かめます。任意の動的ファイルアクセスを完全に静的証明する仕組みではありません。新しい必須受け入れ条件が既存gateにない場合は、該当する直接評価を追加します。

## 一括検証

```sh
npm run check
```

型チェック、本番ビルド、ハーネス文書の静的検査、探索の回帰テストと仮想モニターの単体・統合テストを実行します。CIは変更影響に応じたgateだけを実行します。このコマンドは意図的に全標準gateを実行する互換入口です。

- `npm run build` は型チェックと Vite の本番ビルドを行います。
- `npm run validate:harness` は現行文書のリポジトリ内リンクと、記載された npm スクリプト名を確認します。
- `npm run test:coast` は探索の移動・地形・音響と、海岸の休憩所4か所でベンチを通過する歩行を検証します。
- `npm run test:monitor` はシグナリングの承認・期限・権限、共有と切断、画面取得の報告、映像面の配置、WebXRの模擬入力、音声ミキサーを検証します。
- [XRのCPU fixture](../scripts/monitor-xr.test.mjs)は、installed Threeの実WebXRManagerでbase/projection layerの生成引数、倍率1の開始前指定、初期化中・表示中の倍率変更拒否、両品質の最小foveation要求0の反映と再入場、古いbindingと未対応layerのfallbackを確認します。frame callbackやGPU描画は実行しません。Threeの `getFoveation()` はlayerが未対応でも要求値を返すため、その値だけを実適用や周辺の精細さの証拠にしません。実表示・負荷と物理HMDの知覚は、それぞれの直接確認へ分けます。
- `XR-QUALITY-22` は実アプリの品質操作から模擬XRのbase/projection layerを切り替え、倍率1、両品質のfoveation要求0、session/layerと描画寸法の維持、再入場と実WebGL描画の継続を確認します。模擬layerのsetterは設定値を記録するだけで、実際の周辺解像度を変えません。アプリの要求値、対応layerからの読戻し、物理HMDの画素・知覚・負荷を分け、設定値だけを実適用の証明には使いません。このfixtureではfoveation変更による実機GPU負荷の増減は測定できません。
- `npm run test:cinema` は客席数と通路、着地点、幕の光量・室内反射、音の経路と残響、PCM入力とスピーカーへの配線を検証します。
- `npm run test:residence` は寝室3室・茶室・書斎への経路、室内家具の通過、窓・引戸・手すりの歩行判定、音源の距離・壁・戸による減衰を検証します。軽量・高品質の昼夜で街区と共有都市の描画形状を調べ、住戸の脇を通る幹線の舗装、外周の先での交差点への接続、車道や通りの先の見通しへの建物・基壇の張り出しを確認します。
- `npm run test:atrium` は曲階段と回廊の支持面、上階への接続、境界、場所による環境音の反射と遮蔽を検証します。ソファ正面の施設では、実際に生成したガラスの表裏、奥壁、床裏、支持柱と空いた通路も検査します。
- `npm run test:lake` は広間から両窓辺・背面への支持面、窓と外周の歩行境界、低卓の位置を通過できることを検証します。石環は外周の半径を上弧と下弧で照合します。音響は固定ガラスと換気ルーバーの経路、畳・板床の判定を検証します。

## 配布ビルドの確認

`dist/` のローカル確認には、ビルド後に `npm exec -- vite preview` を使います。

## ブラウザでの回帰テスト

海岸の歩行・音声・再読み込みを通す試験とワールド往復試験は、それぞれ全体120秒の有限枠を使います。共有映像配置の9組の画面寸法/倍率と7退出経路を通す試験は全体360秒です。個々の入力・待機の既存期限は維持し、全体の長さを操作応答の測定と混同しません。固定stageと経過時間、TestContextの取消による所有pageの終了を記録します。展望台の姿勢検証は、基準高度に石面の±1.5mm差があるため、実navigationの支持面に対する眼高を1mm以内で照合します。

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

初回起動、画面サイズ変更、`WEBGL_lose_context` による喪失と復元、軽量への切替、高品質への復帰を別の状態として記録します。旧世代のtexture・framebuffer・renderbufferへの削除や再利用、未生成shadow samplerの型不一致がなく、主カメラの影の生成後に反射が戻ることを、GLの分類診断と有効な主描画の両方で確認します。診断は個人環境やコンソール原文を保存せず、固定のエラー分類、所有画像の世代、入力版へ限定します。模擬XRでは高品質の眼別反射・近接陰影、軽量での追加処理の無効化、対象条件外の近似、終了後のdesktop画像再取得を分けて確認します。shader準備失敗と明示再試行も維持します。[近接陰影とcontextの単体検査](../scripts/residence-screen-occlusion.test.mjs)

性能を比較するときは、影・反射・深度/法線・陰影積分・再構成を含む `prepareRender` 入口から最終主描画までの重複しないGPU区間を測ります。画像読戻し、DOM照会、ノード列挙、別の重い検査を区間から外し、同じ姿勢列、実viewport、時間帯、品質、shaderの増加、timerの有効性とdisjoint状態を記録します。主描画だけの時間とは比較せず、CPUのsubmit時間、GPU時間、音声制御と音声グラフ処理も分けます。局所120frameの結果を、実機の全frameやPCVRの期限保証へ拡張しません。

### VR全体の時間変化と点灯時の出力

メニュー面の安定性と、ワールド全体のVR映像のちらつき・振動は別の検証対象です。固定視点の画素一致だけでは、頭を動かしたときのcamera更新や描画時間を確認できません。所有者の個人ブラウザーを使わず、専用のブラウザーと合成入力を使い、GPU・native XR・重いCPU検査は同時実行しません。

[`xr-visual-motion-profile.mjs`](../scripts/xr-visual-motion-profile.mjs) は住戸・映画館・アトリウムで連続6DoFの頭部移動を与えます。既定は片眼2064×2272、60 warmup・60計測・12整合性確認frameです。通常のworld時刻を進め、CPUのupdate/prepare/main/mirror/tailと、重ならない非同期GPU timerを記録します。計測中はreadPixels・gl.finish・画面取得・全scene走査を行いません。別区間でrig×XRView、左右眼の間隔・viewport、実GPUのview/projection uniformを照合します。品質とミラー有無は一条件ずつ比較し、必要なときだけ時刻固定を追加します。

```powershell
$env:COAST_CHROME_CHANNEL = 'chrome'
$env:XR_MOTION_QUALITIES = 'light' # highも同じ入力で比較
$env:XR_MOTION_MIRRORS = 'on' # offでcopyの追加負荷を分離
$env:XR_MOTION_WORLD = 'residence' # cinema/atriumも選択可能
node --experimental-transform-types scripts/xr-visual-motion-profile.mjs
```

manifestはharnessとruntimeの入力hash、元bundleと観測挿入後のhash、GPU timerの有効性・disjoint・shader準備、時間統計を分けます。標準の対称投影fixtureとdesktopの合成RAFであり、native compositor・reprojection・HMDの実刷新間隔は測りません。72/90Hzの時間予算は比較シナリオであり、実HMDのfpsや症状の解消と同一視しません。

[`xr-visual-frame-probe.mjs`](../scripts/xr-visual-frame-probe.mjs) は映画館の固定時刻・視点・品質・照明で、両眼の実framebufferと左眼PCミラーを比較します。`XR_VISUAL_LIGHTING=on|off|auto`、`XR_VISUAL_SOURCE=none|black|white`、`XR_VISUAL_AISLE=none|left|right`、`XR_VISUAL_HEAD_HEIGHT` を条件として記録します。120frameの行列・画素変化、足元矩形と地物に当たる疎なray、alpha、照明uniform、mirror copyとGL状態を確認します。読戻しを含むため性能測定には使いません。画面の相対輝度は実照度・HMDの光学系やパネル輝度ではありません。

アトリウムの固定出力比較では `XR_VISUAL_WORLD=atrium`、`XR_VISUAL_PLACE=concourse` と `XR_VISUAL_ATRIUM_VIEW=concourse|reverse|garden-close` を使えます。実眼の中心と向きが要求したworld姿勢へ一致することを記録し、同一条件の通常画面・両眼・PCミラーを比較します。この3視点を実歩行や全域可視性の証拠には使わず、庭側ガラスと影の更新・再利用は施設browser試験でも確認します。 `XR_VISUAL_CAPTURE_FIRST_DELTA=1`は、最初に1codeを超える変化が出た各眼の画像、変化範囲と最大8画素の前後RGBAを追加保存します。追加のGL読戻しや許容値の変更は行わず、微小な固定画素の変化と広域の提示変化を切り分けます。

`XR_MOTION_STATE_PROFILE=1` は描画と選択したGL状態取得の呼出数・CPU時間を分類します。追加のobserver費用を含むため、非計測時のprofileと区別し、CPU API時間をGPU実行時間と呼びません。アトリウムのbatch inventoryは論理頂点・index・material・instance数と重複を除いたgeometry buffer量です。総heapやGPUメモリーの測定ではありません。

既存サーバーを比較に使うときはoriginと実際のbuild rootを対で指定し、別checkoutのソースを対象版の証拠へ混ぜません。自動検証の出力は既定でローカルの非公開cacheへ置き、個人の共有画面・OS音声を素材にしません。

共有映像の光量比較では、同じgainの直近6行に通常更新とperiodic更新の両方がある時点で、draw総数と内訳を一つのbrowser turnで保存します。PNG取得後に変わる履歴を再切出しせず、保存したgain・時刻・draw serialと、取得後のallocation/readback counterを分けます。これは同条件の描画履歴であり、PNGと同一frameの計数という意味ではありません。lossy RTCの色鮮度は正規化chromaで調べ、実受信RGBと絶対色差は別に保持します。室内の色・光量・contrastの判定条件は維持します。

### 海岸構築中のVR・共有メディア継続

`monitor-browser.test.mjs` の `cooperative Coast construction` 条件は、住戸の実描画と合成WebRTCの再生から、実XRメニューで海岸へ移ります。Window RAFを保留した間も既存XR callbackで頭部姿勢と左右眼を更新し、同じsession・peer・stream・track・AudioContext/source、最終PCMと映像の進行を照合します。読取専用observerを入れた元/変更後bundleのhashを分け、factory内とfactory後の初回描画を別に測ります。250msは長い停止の回帰を検出する工学条件であり、XRの目標fpsや快適性の合格値ではありません。

到着準備の所要時間と描画間隔は別に扱います。共通browser helperでは、別worldから海岸へ移る到着待ちだけを軽量25秒・高品質35秒とし、入力前の可用性・押下・同一world内の操作の期限は維持します。高品質ではcallbackごとに進めるprogram準備の総時間も含め、実際の段階進行・完了と描画継続を照合します。軽量の上記通し試験は独自の25秒期限と250ms条件を維持し、通常画面のクリックでは自動navigation barrierを到着確認と重複させません。XR終了後の再入場は通常画面1回の描画だけで完了とせず、期待world・終了数、公開entryの可視/有効・aria-busy=false・開始labelを確認します。再試行labelを準備成功とは扱いません。

生成の一致は、同じgeneratorの同期/協調実行だけで判定しません。変更前sourceの独立閉包と、全attribute/index/instance・材/GLSL・texture byte・要求/child/乱数順を比較します。部分取消では借用textureを保ち、未接続root、専用map、GLTF decodeのImageBitmapも所有者の退役時に回収することを近傍CPU試験で確認します。program準備は現在target・通常RT・全program union、KHR完了後の診断、取消/終了/lossと旧world保持を個別に検査します。 [`scene-shader-preparation.browser.test.mjs`](../scripts/scene-shader-preparation.browser.test.mjs) は新しい実Three rendererをreference/batchごとに作り、defaultとXR相当の所有RTでprogram key集合と128×96の左右・通常RTのRGBAを厳密比較します。実drawableを再生する小batchと元Sceneを使い、reparent・独自のmaterial key省略は行いません。これはnative XRの試験ではありません。[`scene-texture-preparation.browser.test.mjs`](../scripts/scene-texture-preparation.browser.test.mjs) は48pxの制御した実Three出力で、事前転送の有無のRGBA、初回/再描画のupload回数、共有sourceのsampler差、非ゼロUNPACKを含むstate cache復元と旧sceneの再描画を比較します。Byte上限・deferred/partial・取消・LOD読取り・全5到着点と実Controlsの対応は近傍CPU試験へ分けます。VRAM実測や非対象textureの準備成功とは扱いません。`test:monitor:browser` は両fixture計4条件と本来の共有試験をファイル間でも直列に実行します。模擬XRからnative compositorの提示周期や実機の酔い改善を保証しません。

### XR出力境界の低輝度ステップ

[`xr-visual-luminance-steps.mjs`](../scripts/xr-visual-luminance-steps.mjs) は、0〜32のRGB8符号値と、独立したsRGB参照値からThree.js r184のOETFへ通す線形入力を分けて検査します。左右眼と同一callbackのPCミラーから1行ずつを保存し、alpha、GL error、copy範囲、前後のGL状態も照合します。保存物は細い検査列と数値で、共有映像や画面全体は収録しません。

```sh
# 各条件を直列に実行。出力先はXR_LUMINANCE_OUTPUTで分けられます。
XR_LUMINANCE_GPU=software node scripts/xr-visual-luminance-steps.mjs
XR_LUMINANCE_GPU=hardware node scripts/xr-visual-luminance-steps.mjs
```

このCLIは所有するPlaywrightページでRGBA8のbase、原点をずらした4x MSAA、projection相当の3条件を作ります。実際の `ImmersiveMirror` と色変換shader chunkを使いますが、rendererとXR sessionは制御fixtureです。アプリのThree.js renderer全体、native opaque framebuffer、compositor、HMDの黒レベルを測った結果ではありません。既知のsoftware rendererを優先分類し、明示したGPU vendor以外はunknownとして、要求したbackendの確認を不合格にします。

nativeの追加観測は、既存の許可済みセッションがある専用検証ページだけに明示的に接続します。ページ遷移前に `installLuminanceStepsOnPage(page)` を登録し、実行中の同ページで `window.xrLuminanceSteps.captureRegisteredNative()` を呼びます。すでにApp参照を公開した検証ページでは `registerApp()` による接続も可能です。App参照を持たない未計測ページへ後付けするために、再読み込みやVRの終了・再開は行いません。このhelperにセッション開始経路はありません。

native経路は一致するXR callbackを2回待ち、終了・context loss・5秒のcallback期限で解除します。この期限は同期driver呼出しの強制中断を保証しません。opaque attachmentの形式と符号化は照会せず、取得不可の理由とnullを保存します。制御fixtureの成功からnative経路の成功や、HMDの知覚上の暗さの解消を推定しません。物理機材での確認は運用確認として別に記録します。

### PCVRミラーの直接検証

`?vr=pc` のミラーは、同じXRフレームで主描画を終えた左眼をPCのcanvasへ複写します。[実装契約](architecture.md#pcvrの通常画面へのミラー)と[観測点](learning/vr-evaluation.md#実眼画像を複写して観測する)を確認し、通常画面から描き直した比較画像と区別します。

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

所有者の運用確認では[Windows PCVR](#windows-pcvr)で接続し、昼夜・描画品質・ワールド・頭部姿勢を記録して、HMD左眼とPCミラーの対応、VR終了後の通常画面復帰を確認します。結果はアプリ眼画像と最終表示の差を分けて記録し、未実施は実機未確認として残します。

### 実眼反射と近接陰影の直接検証

[共通passのCPU対照](../scripts/planar-reflection.test.mjs)は鏡映と非対称投影、眼別target、主callback連番、同callbackでの再bind、所有状態の復元、再帰拒否、context世代とdisposeを確認する。

軽量cacheは撮影行列の保持、眼別の更新間隔と移動閾値、projection・面・寸法・内容・品質の即時更新、同じ眼cameraを使う別sessionへの再入場、住戸の次主描画後の影更新と床/AOの無効維持も確認する。

住戸の軽量は、capture処理で時計が進んでも両眼が同じcallback時刻を使うこと、通常画面と同じ4mm・quaternion内積0.999995の更新条件、静止・閾値未満の再利用、可視性の復帰による再取得を実際のconsumerを通して確認する。旧XR専用36ms待ちの記録は過去版の証拠とし、現行の待ち時間へ流用しない。

[住戸AOの対照](../scripts/residence-screen-occlusion.test.mjs)は眼別image/depthと行列の組、元の眼cameraの非破壊、2眼置換と通常復帰を確認する。CPUの成功を実GPU bindingや画像品質の証拠へ置き換えない。

GPUの直接評価は[海岸の反射probe](../scripts/vr-reflection-probe.mjs)、[world別probe](../scripts/vr-world-reflection-probe.mjs)、[反射性能probe](../scripts/vr-reflection-performance.mjs)の対象版・build入力・fixture条件へ結び付ける。主描画のreceiverからCURRENT_PROGRAMを読み、sampler unitに結ばれたnative WebGLTextureと期待する眼のThree.Textureを照合する。texture行列はGPUのfloat32値と期待値をfloat32化した値を比較する。住戸AOでは陰影imageだけでなくdepth sampler、view/projection/inverse projectionも同じ眼の組で照合する。JSのuniform値やtexture IDの違いだけではGPUへの反映を認定しない。

手動probeはリポジトリのrootから次の順で一つずつ実行する。[共通のbrowser準備](#ブラウザでの回帰テスト)を済ませ、他のGPU検証と実行窓を分ける。3本ともsourceの `chromium.launch` によりPlaywright同梱Chromiumを使う。下の準備はheadless shellも含めて導入し、インストール済みChromeへ切り替えない。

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

画像は主描画と左右のraw targetを両方確認する。raw PNGは線形targetを診断gammaと8bit量子化で表示した像であり、HMDの最終表示やnative HalfFloat値のbit一致ではない。昼夜、品質往復、通常画面への復帰、再入場、視点の並進・回転、近接限界・coverage境界を比較し、lakeのbasin-onlyなど[対象制約](worlds.md#実眼反射と近接陰影)による除外と描画欠落を区別する。時刻を固定する対照でも主callbackの境界を進め、夜へ変更した後に新しい画像が取得されたことを確認する。

画像読戻し、uniform/GL照会、診断DOMや別probeを性能区間から外す。実行版、world、眼viewport、target寸法、品質、姿勢列、CPU submit、反射/AOを含む重複しないGPU区間、timer有効性とdisjointを記録して比較する。小さい模擬viewportの機能試験を、runtime推奨寸法での速度、実HMD、Link符号化、runtimeのfoveation適用の保証へ広げない。測定の数値と全scenarioの成否は対象版の検証記録で判定し、本節の手順だけで完了とはしない。

### 通常画面とXRの軽量描画比較

[軽量比較](../scripts/xr-light-parity.browser.test.mjs)は、隔離したlocalhostの実アプリで軽量を明示し、模擬XRの実際の眼cameraを通常のdefault framebuffer描画と比べる。通常起動とPCVR起動の品質既定値が違うため、起動URLだけで同じ品質と判断しない。全6ワールドの16条件と、反射差を確認するbase/projection両方式を対象版に合わせて選ぶ。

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

性能は[専用probe](../scripts/xr-light-parity-performance.mjs)でwarmup後40frameのprepareから主描画までを測り、stationary/micro-head-motion、眼viewport480×480と1600×1800、3場面を分ける。各条件を新しいページで始め、mode間でworld時刻を戻さない。setup中は42秒を保ち、warmupの60stepを `42 + step / 90`、計測の40stepを続くstep61〜100で進め、armedとGPU queryのdrain中は直前の時刻を保つ。計測関数内の補助変数だけでなく、実際の `world.update` に渡した値を記録する。

時刻の負差分・非有限値は0件、全体stepは100、warmupと計測の進行数は60・40でなければ取得を不合格とする。各計測rowの経過秒も期待値と照合する。住戸の戸のworld行列は計測区間の前後で読み、意図しない状態変化を頭部移動の費用へ混ぜていないか確認する。以前の時刻巻き戻りを含む記録は残すが、戸などのアニメーションが動いた区間を純粋な頭部移動のbenchmarkとして扱わない。固定時刻のcadence機能観測とは入力条件が違うため、そのcapture回数の減少を性能改善率へ置き換えない。

比較前後は計測script全体と計測関数のhash、配信したbundle・素材、条件の一致を確認する。`captureValid` は時刻・row数・軽量設定・眼viewport・実行環境など取得条件の成立を表し、GPU timerの成功とは分ける。GPU比較にはさらに `gpuStatus` が `measured` であることを確認し、timer未対応・未完了・disjointを0msにしない。取得が有効でも、見た目の同等性、追加負荷の妥当性、受け入れ条件への適合を自動的に合格とはしない。

CPU submit、draw/triangle、capture回数、target寸法と推定offscreen payloadを記録する。payloadは対象targetの形式・mipmap・MSAA等に基づく推定で、driverを含む総VRAM実測ではない。readback・PNG生成・scene inventoryを区間へ含めず、foveationが無効なfixtureから実機の追加負荷や表示周波数達成を保証しない。既存sceneの負荷と変更による増分を分け、画像と性能の受け入れは対象版の直接証拠で判定する。

### 共通UIの操作・表示・応答

`XR-MENU-SCROLL-01` はトップのVR・画面共有と既定オフのビネット、スティック保持による任意offset、スクロール中の誤選択防止、見切れた行のhit範囲、rayによるthumb drag、末尾到達、固定footer、戻ったときの小数offset復元を実描画で確認します。`XR-HANDS-11` は手・視線を含む6条件で案内全文を描画し、dragを必要としないscrollbarの位置選択も確認します。新しい選択は最新Canvas世代の両眼提示を待ちますが、受理済みの連続scrollを自分の再描画待ちで止めないことをCPU回帰と照合します。

`XR-HANDS-07` はメニュー側のスティックによる探索移動・本文scrollを遮断し、選択側のスティックでは連続offsetが増え、保持中の新規選択が拒否されることを左右の役割で確認します。`XR-HANDS-09` の出現途中の押下は、全ワールドで最初から見える「VR」を対象にします。条件付きの上映入口によって本文の順序が変わるため、clip外の行を未表示のまま指定せず、待機やscrollを足して出現途中の検査時点を変えません。

[操作設計](interaction-design.md)の目的別経路と[生成台帳](interaction-catalog.json)を使い、通常画面・XR・配信画面・現地操作を照合します。台帳は状態getterや機微な入力を呼ばず、実定義とその対応を検査します。操作を変えたときは生成してから検査します。

```sh
npm run generate:interaction-catalog
npm run validate:interaction-catalog
node --test --test-concurrency=1 scripts/exploration-ui.browser.test.mjs
npm run test:ui:xr:browser
```

メニューの応答計測は、同じ配布ビルドに対して `XR_HANDHELD_RESPONSE=1 npm run test:ui:xr:browser` で明示的に実行します。通常のブラウザー回帰ではXR168試料・設定DOM42試料の計測だけを理由付きで省略し、機能・描画・入力・寿命の検査は実行します。XRは開く・閉じる・hover・決定の4操作×左右2役割×初回1＋継続20試料、DOMは手の役割と演出設定の2操作×初回1＋継続20試料を記録します。XRの模擬入力から両眼の描画提出までと、DOMの実Event Timingを区別し、欠測を0や別の時計の値で補いません。GPU backend、実描画寸法、品質・言語・入力条件をそろえ、機器の識別文字列を出力せずbackendの分類と観測可否を記録します。

直接試験は配布ビルドを使います。通常画面の共通UI試験は `test:coast:browser` に含め、XR専用試験は `test:ui:xr:browser` または変更影響のブラウザー計画から実行します。同じマシンで複数のnative browser/GPU試験を並列起動しません。入力・ルート・可用性・音響controller・XR投影・台帳のCPU回帰は `test:coast`、媒体controllerは `test:monitor`、設備の定義は `test:residence` が扱います。実行するゲートは変更影響で選び、共通UIの変更では実consumerへ影響が広がることを確認します。

目的ごとに開始から終了まで操作し、現在状態、不可理由、次の操作、戻る・閉じる・再訪、focusとscroll、入力排他を記録します。共有を閉じた後の同じ接続・track、上映素材とFileの寿命、現地Eと遠隔平面図の違い、配置編集の完了/Escape/別作業/移動/VR切替も確認します。設備の平面図が別目的に残るなど、DOMの残存も不合格です。自動試験の操作列と専門家による観察は、人の初見利用試験と区別します。

通常画面のメニューと移動では、次の開始状態から実入力で終点まで確認します。試験途中のcanvasへの明示focusやDOMのclickで、探索復帰やhit targetの不成立を隠しません。この表は確認条件であり、実施結果ではありません。

| 開始状態と操作列 | 判定する結果 |
| --- | --- |
| 起動・探索中→Escape→home→Escape→WASD・Space・F | 一度だけ開閉し、探索へfocusが戻る。メニュー中は歩行・視点が動かず、閉鎖後は再clickなしで対象のキー操作が成立する。古い押下を引き継がない。 |
| pointer lock中→DOMへ届くEscape、外部解除、blur・非表示、プログラム解除、VR切替 | DOMのEscapeからhomeを開く際の内部解除と、DOMへ届かないOS操作後の外部解除を分け、一度だけ開いて同じEscapeで直後に閉じないことを確認する。他の解除から誤って開かず、閉鎖時の自動再lockもない。 |
| home→移動→ワールド→到着点、戻る、同じワールドの再選択 | ワールド選択だけでは移動しない。到着点の一回の実行でURL・時刻・着地点・姿勢が対応し、到着後は探索へ戻る。同一画面だけの履歴を重ねず、戻るで選択とscrollを復元する。 |
| 移動の読み込み中→ワールド一覧・到着点一覧を再開→後着の失敗→再試行 | 閉じた探索画面のglobal通知と、各modal内の通知を分けて確認する。後着の失敗が現在のtask内で読め、通知更新だけで入力対象・focus・revisionを置き換えない。失敗時のURL・ワールド・媒体を保ち、再試行と成功後の旧error消去、配置終了の契約を維持する。 |
| 初回の視聴準備→独立した上映入口の押下中に準備完了、失敗・再読込み、共有項目の明示展開 | XRの対象ID・矩形・view/world revisionを準備更新だけで変えず、一回のselectで上映設定へ到達する。<br>通常画面も狭幅・4Kで準備中の実mousedownから完了後の同座標mouseupまで上映入口の実矩形を保ち、一回で到達する。<br>古い押下のガードを維持し、待機や再試行で競合を隠さない。<br>「共有操作を開く」でだけ共有項目を展開し、準備済み再入場・Back・接続中・通常画面での準備経路を保つ。 |
| 設定・設備・視聴→戻る/閉じる、配置編集中→Escape | 戻ると配置完了のfocusを保ち、配置Escapeで戻り先まで閉じない。閉鎖で媒体・設備を停止せず、inactiveやXRの閉鎖通知でDOM focusを奪わない。 |
| home→「探索を再開」、Close・Escapeとの比較 | 「探索を再開」の明示click・キーボード操作だけがcloseからlock要求へ進み、Close・Escapeでは自動再lockしない。取得失敗時も探索へ戻れる。 |
| 探索、pointer lock、共有継続、配置編集 | 通常の常設表示は上隅のcompactな入口へ収まり、場所・姿勢・共有詳細の帯がない。lock中は入口も隠れる。編集内容と入口が重ならず、共有の状態確認と再開へメニュー内から到達できる。 |

ブラウザー自動入力でEscapeのkeydown/keyupが届いても、UAの予約したpointer lock解除が起きるとは限りません。送信方法、DOMイベントの到達、lock状態、menu状態を別々に記録します。実ブラウザーの外部解除を観測した試料、解除通知を模擬した試料、物理OS操作を分け、自動入力や模擬通知だけで物理Escapeによる解除を実証したとしません。移動も途中の短いsnapshotだけで失敗とせず、各試料で最終到着を観測できたか、未観測かを明記します。

固定配置のメニューと左右設定の変更では、次の条件を[操作設計](interaction-design.md#手の役割と設定の変更)へ対応付けます。この表は確認手順であり、今回の実施結果や実機の品質保証ではありません。

常設入口の表示条件は `XR-HANDS-21` で左右それぞれを確認します。物理メニューボタンが使える間は両眼の主描画回数が0でrayからも開けず、物理ボタンでは開閉できることを照合します。メニュー手の追跡喪失時は代替入口が両眼へ描画され、追跡復帰で古い押下を取り消すことも確認します。手・視線・汎用コントローラーと観測の無効状態は、対応する既存ケースを併用します。

`XR-PRESENTATION-CLOCK-01`は、通常画面のWindow RAF callbackだけを保留し、session RAFと実際のray選択を継続する条件で画質変更とワールド移動を確認します。Windowのsentinelが未実行のまま完了し、同じsession・input source・gamepad、XR frame進行と新しいUI rootへの移管を維持することを要求します。通常画面が必ず停止するという仮定や、物理HMD症状の再現とは区別します。

monitorのXR画質・移動試験では、初回shader使用の準備と操作後の応答を区別します。entryのDOM生成から2回の実Window RAFを観測する冷起動準備を60秒で制限し、接続・可視性・contextとpage errorを確認した後に、従来の12秒の操作期限でXR開始・品質・移動を判定します。準備時間は専用artifactへ保存し、操作遅延の測定へ混ぜません。

既存のブラウザー統合試験でcontrollerの姿勢をそろえる箇所は、[`prepareSimulatedXRMenu`](../scripts/simulated-xr-menu-setup.mjs)で追跡中の頭に対するgrip姿勢を明示し、実両眼の完全な濃さ・texture upload・hit許可を待ちます。現在の通常パネルはworld固定であり、このgrip姿勢を手元配置の必要条件や追従の証拠には使いません。fixtureの既定値や安全域外を調べる入力は変更せず、ボタン・スティック・グリップを勝手に中立へ戻しません。続けて把持の物理挙動を測るケースは、画面を閉じて保存したraw gripを復元します。native selectの送信とXRフレームの更新も分け、入力送信直後の古いsnapshotを描画済みとして扱いません。

| 対象 | 入力と観測 | 判定と証拠 |
| --- | --- | --- |
| 設定の保存と現在値 | 左右・出現演出の変更、再読込、不正な保存値、保存拒否、端末の動きを減らす設定の変更、破棄後の通知 | 現在値を一つの所有者から読み、利用不能時もページ内の操作を保つ。通知・保存・observer解除をCPUで確認する。 |
| 両手の役割 | 左手設定と右手設定でメニュー、移動、旋回、ジャンプ、遊泳・飛行の上下、飛行切替、近接操作、両手のグリップ | X/YとA/Bの機能を対称に保ち、メニューとジャンプを同時実行しない。描画された左右のコントローラー姿勢、パネル、pointer、決定対象と実際の結果を記録する。 |
| 変更と入力の寿命 | trigger・grip・stickを保持した設定変更、設定直後から次frameまでのsqueeze、追跡/入力源/visibilityの喪失と復帰 | 同じ論理画面を保ち、古い押下を取消す。解除待ち中はモニターを含む把持・移動を開始せず、中立後の新しい入力だけで再開する。接続・stream・track・上映素材の同一性も照合する。 |
| 出現と安定化 | 出現の前・途中・後の左右変更、演出設定と端末設定の変更、静止時の微動、短い姿勢欠測 | 表示とhit判定の変換が一致する。演出省略時も固定配置と押下の反応を保ち、欠測位置へ操作しない。数値による状態確認と時系列の実描画を分けて保存する。 |
| 姿勢を要求しない配置 | 低い手・高い手・顔付近・背後・遠い手からの開閉、押下中の切替、前方表示への頭の接近 | 開いた時の正面へworld固定し、手や頭の微動・grip欠落で追従や再fadeを行わない。背後600msでの再配置とcapture中の保留、顔への接近時の即時退避を区別する。最終矩形の距離、両眼描画とhitの一致、旧押下の取消、中立後の新しい選択を左右設定で確認する。実HMDの快適性は別に確認する。 |
| 入力源と案内 | 通常の左右設定2条件、片側コントローラー、手のみ、視線のみ、face buttonを持たない未知profileの計6条件 | 実際のray/selectと理由に一致し、保存した役割を勝手に変えない。設定・戻る・探索への復帰・VR終了の到達性を確認する。選択不能は理由付きの不可状態として残す。 |

「いまの操作方法」は、メニュー、平面移動、旋回、ジャンプ、遊泳の上昇/下降、飛行切替、飛行の上昇/下降、両手の把持、解除待ち、一時代行、保存した役割の不変という13の意味を、上記6条件で照合します。getter全文だけでなく、本文を連続スクロールして実Canvasへ描かれた文字列と最終行までの可視性を確かめます。案内専用の安全な出力と、接続コード・確認番号などの機微なUI読取りを混在させません。モデルの資産・照明・明暗環境を含む判読性、左右眼、通常画面の回帰は別の実出力条件として残します。

比較検証用の明示hand経路に残る手元追従の100mmステップは、CPUで72/90/120Hzと欠落frameを入力し、正確な200ms時点で残差5mm以内を確認します。ブラウザーの描画間隔にはずれがあるため、200msより前は開始時の3mm deadbandを含めた実経過時間の残差を検査し、200ms以後の最初の表示sample（250ms以内）を別の描画観測として保存します。これを正確な200msの表示実測と混同しません。速度によるhover固定の試験はframeごとの固定変位ではなく経過時間×0.25m/sで動かし、実際に0.15m/sを超えた試料で固定されないことを確認します。

4Kの確認では、3840×2160の画像出力、CSS viewport、DPR、実drawing buffer、本文・補助文字のCSS値と画像上の実字面を別に保存します。3840×2160/DPR1と1920×1080/DPR2の条件を区別し、基準単位 `clamp(1rem, 1.481481dvh, 2rem)` と利用者UI倍率から得た本文・補助文字の値を実画像へ対応付けます。既定1rem=16 CSS px・UI100%では1080 CSS px高の20/16と2160 CSS px高の40/32 CSS pxを区別します。XAG101の字面のbody heightをCSS font-sizeで置き換えず、記述だけで同指針への適合を宣言しません。

画像の寸法から物理モニターやHMDでの表示を確認済みとしません。DPR1と2、実ブラウザーzoom 100%と200%、製品UI拡大、狭幅・低高さを混同しません。見出し・本文操作・戻る・閉じる・フォーカス枠が見え、実hit targetへ到達することを画像と操作の両方で確認します。実タブzoomのスクリーンショットはCSS寸法だけのclipを使わず、出力PNG寸法と実描画範囲を照合します。XRでは同じviewとcommandを実投影し、左右の入力と左右眼の描画、追跡姿勢、姿勢変更・reset・再入場を別途確認します。通常画面の画像からXRの判読性を認定しません。

配置編集中もメニュー入口と編集バーが重ならず、「メニュー」の中心が実際のhit targetであることを確認します。320×300と製品UI200%など短い表示では、編集先頭・末尾・完了へスクロールとキーボードで到達できることを検査します。強制クリックやDOMのclick呼出で、実際に押せない入口を合格にしません。VRの状態文は見える重複とARIA関連・状態通知を確認し、実読み上げは別の確認として扱います。

応答の比較は通常CIの計算負荷へ追加せず、任意の計測入口を使います。ビルド済みの比較元と候補を別の固定入力として用意し、同じ機器で一つずつ実行します。

```sh
npm run measure:ui -- --prepare --root /absolute/path/to/built-snapshot --output /tmp/ui-measure-prepare
npm run measure:ui -- --run --root /absolute/path/to/built-snapshot --output /tmp/ui-measure-run
```

出力先は未使用のディレクトリにします。通常はcurrent adapterを使い、旧UIを対象にするときだけ `--adapter baseline` を指定します。Gitで確定したclean入力は `--expect-commit`、保存済み閉包との照合は `--expect-input-hash` を使えます。Gitを持たないsnapshotはcommitをnullにし、宣言したorigin/baseとGitによる検証を区別します。実行入力はsrc・public・distだけでなく、Vite/TypeScript設定と推移依存、fixture・測定器のhashへ結び付けます。出力ディレクトリ自身を入力へ含めません。

8 workload・51操作の各初回1試料と継続操作各20試料を分け、実際の品質設定と内部bufferを操作前に確認します。fresh browserによる初回機構の追加試験は、この通常の初回群とも区別します。入力待ち、handler、提示までのEvent Timing、semantic状態変化、次paint、非同期完了を別の値で保存します。native値の欠測はnullのまま残し、8ms単位の量子化も限界に記録します。目的入口を経由する複数入力の総時間を、一回の入力遅延と比較しません。音声と描画の初回準備は、trusted操作前後の状態・処理中表示・完了・取消/失敗・資源量を観測し、継続操作の良好な値で隠しません。合否は操作設計の閾値を維持し、実GPU時間・物理表示・HMD遅延と呼び替えません。

イベント保存は操作単位で区切り、計測外・時間窓外・interaction IDが0の件数とoverflowを診断へ残します。容量超過の試料を合格にせず、元の欠測を保持して計測器を修正・再検証します。3区間は同じ代表イベントから取り、複数イベント間のspanとは別に記録します。計測器のCPU回帰も通常のcoast検査へ含めます。

### VRの移動時のビネット

配布ビルドの模擬XRに対し、[`xr-vignette.browser.test.mjs`](../scripts/xr-vignette.browser.test.mjs) で設定・移動・描画を対応付けます。判定は[発動条件と設計値](worlds.md#vrの移動時のビネット)を使い、CPUの強度値やdraw通知だけで見え方を合格にしません。

[共通のブラウザー準備](#ブラウザでの回帰テスト)を済ませ、`npm run build` の後に `node --test --test-concurrency=1 scripts/xr-vignette.browser.test.mjs` を実行します。既存のXR群を実行する `npm run test:ui:xr:browser` にも含まれます。既定の出力先は `artifacts/xr-interaction/vr-vignette/` で、環境変数 `XR_VIGNETTE_EVIDENCE` で変更できます。native GPUを測定する場合は環境変数 `XR_BROWSER_GPU` を `native` にします。白背景のlive TS classによる直接描画・effect-only比較と、配布ビルドの実XR layer描画は別条件として記録し、結果を混同しません。

- 初期オフ、通常画面とVRの同じ設定、再読込、旧version 1の左右・演出設定を保った追加項目の既定、不正値・保存拒否を確認します。
- 左右眼の実描画を、オフ、静止、人工並進、停止後で比較し、中央の透明域、周辺の減光、開始・復帰の時系列を保存します。非対称投影、眼の傾き、頭の回転も入力し、画面中央の円との取り違えを検出します。
- 確定した移動と、壁で止められた入力、物理頭部追跡だけ、離散旋回だけを区別します。歩行以外の跳躍・落下・飛行・遊泳・潜水も同じ人工並進判定へ接続していることを照合します。
- メニュー、設定オフ、追跡・visibility喪失、reference reset、再配置、ワールド移動、セッション終了・再入場で減光が残らないことを確認します。設定オフ・reset時は非表示による描画呼出し0、可視meshのcapture guardは頂点・三角形0と画素無変化を区別します。既存の反射・陰影captureによる非表示、入力対象への混入、GPU資源解放も別に確認します。

出力には対象版・入力閉包、viewport・眼の投影と姿勢、設定、操作、経過時間と画像を結び付け、実行結果は対象版のIssue・PRへ記録します。本節は再現・判定条件であり、全条件の試験成功や性能値を表しません。物理HMDでの周辺の見え方、表示遅延、快適性と個人差は所有者の運用確認へ分け、模擬XR画像から医学的な効果や実機の安全性を推定しません。

### 住戸の境界と音の直接確認

設計寸法と近似の正本は[住戸設計](residence/residence-70f-design.md#編集と再検証の入口)です。次を同じ配布入力・実カメラ・時間帯・品質へ結び付け、各結果の対象を記録します。

1. 茶室は板・梁の下面で飛行が止まり、高い取次では元の高さを保つことを実操作で確認します。tracked headは拘束せず、上面・吊材・主天井貫通・上階スラブを見回します。バルコニーは描画の実三角形へrayを当て、室内から敷居・勾配・手すりへ歩行と低姿勢で往復し、眼高を引いた足元と床を比べます。
2. 無窓室の昼は同じ位置から「全戸閉・人工灯off」「正規操作で開戸・off」「全戸閉・on」を比較します。対象の戸板の実位置も記録します。表示画素の平均はalphaを除外し、露出を固定します。画素平均を照度と呼ばず、暗部の形と材、点灯差を実画像で判定します。
3. 音源を固定し、壁から24/12/6/1 cm、閉戸・複数戸の連鎖、開いた戸板の背後、同室L字の角や固定ガラスの両側を比較します。全経路区間の実壁/leaf交差、方向・帯域・幾何遅延を照合します。動的な順位交代、短時間の再交代、消滅、軽量/高品質切替では、dry/sendの全応答と入力履歴を保ち、実PCMのclock・欠測・初動・差分を調べます。
4. TV/浮遊モニターは代替MediaStreamから実providerへ接続し、同じcontext/source/stream/track/利用者音量の保持を確認します。単点と6chの2接続（14 IR/21 HRTF）と環境音7 IRを同居させ、個別音量0・全体mute・停止後のtail、world離脱時の全接続解放を記録します。制御JavaScript、作者Worklet、ネイティブ全graphの負荷を分けます。CDPのrenderCapacityは実装・単位を確認して生比率で保存し、低頻度標本を全callbackの最大負荷にしません。OfflineのHRTF初期化をRealtimeへ同一視しません。
5. 窓端の外皮は合法なbody位置と1:1 tracked leanを固定し、期待する棟面のpointを実眼行列へ投影します。外向きraymissだけで欠落とせず、枠の遮蔽、frustum、通常主描画のpixelを対にします。factoryのinstance番号は街区を詰める前後で変わるため、productionのprefixとdescriptor、実draw数・ID・face・hit位置を照合します。星などのPointsは不透明な外皮のfirst-hit判定から除き、打切り記録を不透明面なしと解釈しません。

開発測定では、初期shadowの型不一致、自己反射へのread/write、context復元時の旧世代6資源の削除をそれぞれ切り分け、修正版の対象状態で0を確認しました。これは対象版・状態の局所結果で、全描画の無警告や実機性能の保証ではありません。近接陰影の16段階分散は旧来の筋を減らす一方、細粒の斑の主観品質は数値誤差だけで合格にしません。

1920×1080でprepareRenderから最終主描画までを測ったC7→C11Rの中央値7.1539→7.1242 msは、各24 queryの全閉包による単回の短い比較です。AOだけの改善率・統計的な同等性・PCVRの期限を示しません。C11Rの同階外皮は、productionでfactory107へ街区prefix4944を加えた実5051へ帰属し、昼のstrip ray4本と実画像を照合しました。runtimeのinstance行列自体は未採取で、Float32行列の再構成はCPUの証拠です。夜の保存rayは星のPointsで打ち切られたため、夜の不透明first-hit同定は未確認として残します。原寸画像の見え、通常の窓・BL・玄関C1、移動結果は別に記録します。

「メニュー」→「設備」を開き、照明・カーテン・家電と水栓の切り替えで外枠の寸法と位置がそろうことを、通常の画面、幅の狭い画面、幅と高さの小さい画面で確認します。320×300・製品UI100%では設備一覧を末尾までスクロールし、最後の設備、設備の種類の選択欄、「閉じる」が同時に画面内へ収まり、それぞれの中心で実際にhitすることを確認します。キーボードで一覧末尾の設備を開き、戻ったときに部屋・種類、本文と一覧のスクロール位置、フォーカスが復元されることも確認します。拡大時のreflowと全設備への到達を維持し、非選択の設備は操作対象から外します。

夜の南窓と東窓では、同じ画角で少しずつ視点を振ります。軽量・高品質の両方で街の画素の急な明暗変動を計測し、窓明かりが見える輝度も確認します。

仮想モニターの通し試験はビルド後に `COAST_CHROME_CHANNEL=chrome npm run test:monitor:browser` で実行します。別のブラウザコンテキスト間のWebRTC接続、承認、映像面の描画、音声波形、音量と描画品質の独立性、配置操作、停止と解放を検証します。ワールド間移動では、住戸のテレビと映画館スクリーンからの浮遊表示への切り替え、履歴移動、読み込み失敗・競合、同じ WebRTC 接続とメディアでの再生継続を検証します。WebXR セッションを模擬し、4ワールドで両眼の位置と追跡を確かめ、Touch の移動・旋回・飛行・近接操作・メニューによる移動、および VR 終了後の通常描画への復帰を確認します。描画パターンと合成音からブラウザーのメディアトラックを生成し、テスト側で `getDisplayMedia()` の画面選択を差し替えます。OSの実画面取得やシステム音声経路はこの試験の対象外です。`npm run test:monitor` のWebXR入力試験も模擬セッションで実行します。

共有音声の位置を調べるobserverは、作成・接続されたPannerの一覧と、現在の入力枝から到達しdry/mode gainが有効な経路を別に記録します。住戸providerは無音の経路slotも保持するため、一覧の先頭を物理音源とみなしません。既知の見通し条件では、寄与可能な到来経路の中にTVの物理位置とHRTFが含まれることを、実stream・context・mode・master・出力peakと合わせて確認します。surroundはsplitterの6出力ごとの経路帰属を保ちます。このgain判定は各入力chのPCM非ゼロを測るものではありません。従来の列挙値は残し、停止・切替・解放の検査を隠さないようにします。

再現調査では、元の試験module URL・作業ディレクトリ・ブラウザーchannelを保持し、版と条件を記録します。既定のChromiumと明示したChromeの結果は区別し、別の起動構成で対象場面へ到達できなかった診断を、元の機能不具合の再現として扱いません。

住戸の仮想モニターでは、テレビと浮遊表示の両方で、遠隔操作パネルと現地スイッチからリビング・ダイニングの照明を一括で切り替えます。パネルの開閉、映像面の非表示と再表示、時間帯・描画品質の変更、模擬した BFCache の保持・復帰通知を通じて、元の WebRTC 接続、受信ストリームとトラック、映像フレーム、音声波形が続くことを確認します。別の試験で配信側と視聴側の poll に一時障害を起こし、接続の維持、共有停止、再ペアリング、切断時の解放を確認します。BFCache の試験は保持・復帰通知を模擬します。実際にブラウザーがページをキャッシュする条件は端末とブラウザーに依存します。

配信音声の出力先は、サーバーが設定を反映した直後に応答だけを失わせて確認します。配信側のトラックの送出を先に切り替え、反映中に選んだ最新の設定が視聴側へ届くまで同じ接続で映像が続くことを確認します。設定の再送を待っている間に共有を停止できることも検証します。単体試験では、遅れて届いた旧音声設定が反映済みの値と生存確認の期限を更新しないことを確認します。模擬時計でシグナリング停止中の同一接続での復帰と、承認または生存確認の期限に達したときのメディア解放を確認します。

「モニター音声」を同じボタンでオン→オフ→オンと切り替え、共有音声の波形と押下状態を検証します。音声なしと「PC側のみ」での停止表示、出力先を「両方」に戻したときの再開、ワールド間でのオン・オフの引き継ぎ、再接続時の初期状態も確認します。ブラウザーの再生開始を保留・拒否させて再試行を確認し、保留中に取り消したときはブラウザーが遅れて再開しても無音を保つことを測定します。

映画館の [配置テスト](../scripts/cinema-navigation.test.mjs) は、通常席の眼高1.15 mと車いす席の眼高1.00 mから幕の下端へ線を引き、前列の背もたれと床上1.30 mの頭頂モデルを越えることを確認します。頭頂モデルの高さに対する最小余裕は2 cmです。座位から見て手すりと支柱が幕に重ならないこと、段数、踏面26 cm以上とけあげ18 cm以下、横通路と車いすスペースの高さ、8か所の扉との接続も検証します。

住戸の音響browser試験は、音源から伝搬用Gain・Delayを経由して最初のBiquadまでの接続を追跡します。二つの遅延tapが同じfilterへ合流しても一つとして数えます。襖・バルコニー引戸・玄関戸の実操作後に、交通音の帯域係数、室への送り、乾いた成分のgainが変わることを確認します。家電の完了音は短音の種類・非loop・実際のstartイベントを区別し、伝搬入力への接続から追跡します。接続・係数・イベントの通過を、最終波形の帯域応答や聴感の合格と同一視しません。PCMの到来・尾部・欠測や聞こえ方は、同じ入力と姿勢による直接確認へ分けて記録します。

### 住戸の6スピーカー音声処理

[配分・低域・寿命の契約](monitor.md#住戸の6スピーカー再生)を基準に、`node --test scripts/monitor-audio.test.mjs` の同一production kernel検証と、ビルド後のモニターブラウザー試験で直接出力を照合します。計算上の伝達関数、Nodeの波形、実ブラウザーのOffline/Realtime PCM、既存住戸音場を通った耳元出力、直接試聴を別の証拠にします。試験や波形の成功を、人間が自然さを確認した結果へ置き換えません。

- **実入力と役割:** metadata欠測・不一致、同trackの0/1/2/4/6/その他への形式変化を実channel配列と照合します。6chの個別impulse・toneではmain5chの定常identity、順序・符号、他feedへの漏れ、元LFEの120Hz・旧Qの形式的な伝達特性との同等性を確認します。LFE参照は独立したRBJ係数のnative IIRと形式応答で精度を検査し、identity誤差≤1e−6を維持します。旧native Biquadの実出力との差も別の数値として残し、それが同じ幅へ収まったとは扱いません。生成低域への二重LP、旧形式のfilter/delay tail、空間処理の二重適用がないことを確認します。形式切替先頭の最大5msは過渡窓、その後は定常窓として別評価し、任意stepのゼロclickは保証しません。
- **mono/stereoと低域:** mono、dualmono、片側、逆相、位相が90度異なる信号、独立した左右、台詞と音楽の混合を使い、前方・中央・後方の直接stem、原定位、帯域、peakとguardの作動を測ります。raw LR4のHP/LPは80Hzで各−6.02dB、stereo部分分配では共通主経路 `H+0.75B` が約−1.15984dB、低音用 `0.25B` が約−18.0618dBとなる理論期待値を別々に検査します。共通主経路は中心差引き前、またはCを電気的に折り戻した状態で評価し、実frontのすべてが同じ応答とはしません。monoの全LR4とstereoの部分分配を混同せず、native Float32出力のfold誤差≤2e−6、sample peak−1dBFSと既存guard条件を維持します。左右や後方の信号を単に算術加算してパワー比としません。住戸の同じ3姿勢で従来native配線（monoはC、stereoはL/R）と新経路へ同一入力とgainを与える18比較（6刺激×3姿勢）を再評価し、全帯域power比±1dB・低域±3dB・片側入力の左右差と符号、元6chのroom後互換性を維持します。両耳の非重み付きpower/RMS比はlevelのproxyであり、LUFSや知覚loudness、台詞の聴取明瞭度とは呼びません。
- **窓と分母:** 基準の−12dBFSは入力全channelのsample peakを指します。定常刺激は2秒以上とし、先頭1秒を除いた次の連続1秒を測ります。形式・制御変更後は250msを定常評価から除き、その後の1秒を確保します。0〜50msの過渡は別に残します。mono後方の300Hz〜4kHz直接stem比は、同じ窓の出力Cを参照した `10log10((ΣSL²+ΣSR²)/ΣC²)` です。これはRSS power比で、同相圧力和やHRTF/room後の耳元比ではありません。分母不足は欠測とします。peak保護の作動率は回復中も含む `gain<1−1e−6` のsampleframe数を全sampleframe数で割り、6channelを重複計上しません。energy guardの作動率は別項目です。
- **性能と時間:** 実sample rate・block長・warmup・標本数・環境を残し、同じproduction kernelのNode/browser-main benchmarkでp95を `min(0.5ms, block時間×0.2)` と比較します。browser-mainでは観測した時計刻みと、その刻みをp95へ足した比較値も保存します。観測刻みを総合誤差の上限とせず、このbenchmarkを音声render threadの実処理時間とはしません。実threadのp95を取得できなければ未測定とし、native PCMの進行、利用可能なdropout指標、観測負荷、source/context増殖を別に記録します。未取得dropoutを0としません。直接経路の追加bulk delayとIIR群遅延、後方の意図的な12/15msを分け、同receiverの音画差も前後で比較します。
- **開始・失敗・解放:** trusted操作からのresume、同contextのmodule共有、準備中の停止/再開・source/ワールド変更、load拒否と明示再試行、processor異常を確認します。遅い完了が退役graphへ接続されず、準備中・縮退の状態が表示に反映され、元mediaと音量/modeが保たれること、node・port・履歴を二重再生や残留なしに解放することを確認します。

中心補助と部分低域分配の比較では、積分powerだけで周波数の深い穴を隠さないため、次の直接評価を併用します。解析値や保存PCMからの再構成は予測であり、新しいnative音声render・出力の実績や人間の聴感合格へ置き換えません。

- **tone別:** 同じ3姿勢と31/47/73/101/503/733/1091/1601/2347/3169Hzの各toneで、左右耳別の複素振幅・位相と、両耳power和の従来native配線に対する比を保存します。全3姿勢×10toneのpower比±3dBと、初期upmix候補の保存した同条件測定に対する中央503Hzの6dB以上・右姿勢733Hzの4dB以上の改善を工学条件とします。同条件の設計予測との診断照合は両耳和±0.05dB・耳別±0.10dBとし、ずれは原因調査へ戻します。分母や位相を求める振幅が不足する場合はnullとします。診断予測の一致や個別toneの合格を、既存の全帯域・低域条件や知覚平坦性の代用にはしません。
- **branch実介入:** 中央姿勢の共通前方F・中央C・低音用Dを同条件で個別に励振し、その和と全経路の実波形のRMS誤差≤1e−5を確認します。各枝の複素振幅、power、枝間の交差項を分けます。参照不足はnullとし、保存PCM由来の予測だけで実介入済みとしません。
- **滑らかなcoherence変化:** 同一2ch/nodeを維持した8秒入力でdualmono→quadrature→独立左右→片側→dualmonoを100msの滑らかな遷移でつなぎ、旧経路にも同じ入力を与えます。startup1秒を除外し、100msの両耳band-power包絡を20ms hopで比較します。旧経路のband RMS≥0.001の窓で、低域20〜125Hzと中域125Hz〜4kHzの新旧差±3dBを確認し、基準未満・欠測はnullとします。定常の連続1秒と移行0〜250msは別に保存します。gやcounterの同kernel計算予測をnative Workletの実観測と呼ばず、正常製品へprobe APIを加えません。

moduleの準備を意図的に保留し、音が出ている従来経路からの遅い交換も確認します。mode音量と切替専用Gainを別に追い、専用5msの下降・復帰のschedule、8ms指定timerのwake、交換直前のaudio時計終端・予約version・同枝同mode・runningの再確認を記録します。module解決前にmode変更やmuteを開始し、旧mode/masterのgainがまだ非0の間はフラグだけで交換せず、旧枝と予約を保持することも確認します。mode/masterのtarget0とaudio時計の終端到達で静音を確認した後は、明示startで即時準備できることを別に検査します。待機中のmode変更、runningのまま時計未進行、suspended/interruptedでは旧枝と利用者のmode遷移を保ち、内部の切替保留stateをsource/CPUと照合したうえで、音声オンかつsurround選択時の音声詳細には保留案内が反映され、stereo選択中・音声オフでは現在のmode・音声状態が表示されることを区別して確認します。停止・source/ワールド交代時のtimer/ticket取消と、明示的なsurround選択/音声開始でだけ再試行し、tick・正規化・resumeだけでは再試行しないことも含めます。制御したnative比較では、sourceと耳元の実PCMを2msごとの全channel RMS包絡へ変換し、切替前の安定区間の中央値の半分未満となる連続区間の最長を50ms以下とする事前の工学条件で判定します。切替前・交換・復帰後を含む窓がなければ未取得とし、8ms指定そのものを実無音時間の上限としません。この局所条件を任意の機器や負荷での保証へ広げません。

moduleが同contextのcacheで準備済みの場合も、実UIの `start()` →完了をawait→音声を有効化する順序で確認します。確実な静音ticketの検証と交換は同じmodule完了microtask内で同期的に行い、専用fadeを待つgateだけを非同期にして、最初の明示音声オンで交換後にmasterの80ms fadeが始まることを、同じsource/contextとともにCPU・実ブラウザーで別々に確認します。

rendererへ届いた実6chの保持は、OS取得からWebRTCまでの6ch伝送の証明ではありません。標準Opusのmono/stereo制約と、送信前・選択codec・受信実PCMの各観測を分けます。RTCのstereo確認には左右で異なる既知toneを送り、sourceの実2chと受信PCMの左右のtone帰属・差分・相関を照合し、2ch配列の複製monoを除外します。UA生成の原description保持と、local適用前のoffer `sprop-stereo`・answer `stereo` だけの限定差分を確認します。補正拒否時は取消・signaling state・localDescriptionを照合し、安全な場合だけ原文一度fallback、不確実な状態や再失敗では既存cleanupとなることを確認します。受信した明示的な対向 `stereo=0` を上書きしない対照、旧clientとの従来交渉、映像・ICE・認証・msid・共有trackの維持を含めます。選択codec、実入力数、同じ音量/modeと観測窓、UA版・条件を記録します。この方式のJSEP非準拠という区分は、UAの動作成功で標準準拠へ変わるものではありません。最小UA probeの左右分離と実製品のfull RTCを別々に確認し、他UAの未確認を残します。宣言は必要なparameterの有無・差分の要約として確認し、raw SDPを公開診断へ含めません。独立左右の到着後にspeaker feedを評価し、同相のdualmonoでは後方差分が0になる対照も維持します。交渉条件を変えた結果を、変更前のRTC成功や直接Buffer6の結果へ混ぜません。工学的な波形・実出力の判定と、levelをそろえた直接の聴取で確認する台詞の前方定位、panの狭まり、金属的な尾、chorus、pumping、低域過剰も分けます。人間の聴取、物理機器/HMD、実render-thread CPUの未確認はそのまま記録し、所有者端末の確認待ちを開発の新しいgateへ追加しません。

### 映像面の安定性と遅延の切り分け

[表示と計測の契約](monitor.md#処理時間フレームの古さと間隔)を正本にし、変更した経路に対応する `node --test scripts/monitor-pose.test.mjs` と `node --test scripts/monitor-session.test.mjs`、ビルド後のモニターブラウザー試験を使います。CPUの合成カウンターや時刻を用いた判定と、実ブラウザーの伝送・描画・操作の結果を分けて記録します。

- **面と当たり判定:** 縦長・横長・正方形の実寸法を固定し、同じlive sourceでmute・pause・current data不足・寸法0を起こします。映像が状態表示へ替わり、以前のpixel/textureを参照せず、面の縦横寸法・姿勢・rayの内外境界が保たれることを確認します。繰り返しupdateと復帰、新解像度、浮遊/固定表示先切替を含めます。hide・切断・source/video交換・ended/error・終了/無効trackでは寸法も退役することを別に確認します。
- **配置UIと通常pointer:** 配置編集欄、上隅のメニュー入口を含むDOM全景で、中央の映像と実際にpointerが届く領域を確認します。表示された映像矩形の面内3点・面外2点を使い、pointerを通常の画面座標から操作して、面内でドラッグが始まり面外では始まらないことを確認します。UIを隠したり、検査のためだけにカメラや映像位置を移したりしません。幅50rem以上の左側・1列scrollと狭幅の既存配置をそれぞれ確認し、拡大・低高さでも先頭から末尾までの全操作へscroll/keyboardで到達でき、focusと実hitが一致すること、終了・復帰時に入力が残らないことを確認します。
- **一時停止と資源の寿命:** 同じ共有元のvideoをpauseし、playで復帰させ、同じ描画寸法・面内外の点で状態表示中と復帰後のhitを比較します。VideoTextureの退役・再生成と実際のGL資源解放、共有停止後のtextureとtrackを別々に観測します。一時的な表示用textureの解放を、共有のlive trackや音声の終了と混同しません。停止時は各所有者が表示資源と受信mediaを解放することを確認します。
- **時間と供給:** 同じ入力寸法・動き・音声mode・world・カメラ・前面状態・browser/backend・計測時間で比較し、fpsとともに符号化・packet待ち・buffer・受信から復号・decode・freeze、rVFC間隔と古さの分布・増減を保存します。欠測、各標本数、4096上限、実測区間を残し、重複する時間は合計しません。約60fpsで古い映像を供給する対照や不規則なcallbackを使い、平均fpsだけでは検出できない条件に計測器が反応するかを確認します。その合成対照は実接続の遅延改善の証明には使いません。
- **操作と終了:** 入力を配信元OSで行ったか、受信側の配置/掴み/UIで行ったか、通常画面かXRかを明記します。固定面を非編集中に見た条件と、実際のpointer/ray操作を分けます。停止・非表示・切断・取消・再接続、音声出力と音画同期、承認前にメディアを送らないこと、共有と表示面の独立した寿命を維持します。

開発用のHD映像・音画probeは、基準と候補の入力寸法・実decoded寸法・codec・約60fpsの供給、音声mode、worldと姿勢、前面状態、browser/backend、warmupと観測窓をそろえて比較します。probeの全pulse対応や試験成功は計測の完全性・機能回帰の確認であり、候補方式の品質合格とは分けます。採用条件は比較前に定め、結果を見て閾値や補償delayを変えて通しません。個別候補の工学的screenを、今後の全環境やWebXR知覚の一律許容値にはしません。

音画probeを選んで実行する入口は、ビルド後の `MONITOR_AV_SYNC_PROBE=1 node --test --test-name-pattern='bounded native flash and output PCM pulses' scripts/monitor-browser.test.mjs` です。詳細JSONを保存する場合は `COAST_SCREENSHOTS` に非公開の出力先を指定し、raw時計などを公開成果物へ自動同梱しません。未指定時の `t.diagnostic` は要約のみです。利用者向けの3秒診断とは別の、上限を持つ開発用観測として扱い、合成映像・pulse、計測器、実行条件と出力の対応を残します。

- **映像時刻と時計:** fixtureで実際に描いたframe IDとdraw時刻を記録し、受信したdecoded pixelの同じIDとrVFC `expectedDisplayTime` を照合します。予定した更新番号や直近のframeで代用せず、誤読・欠測・重複・上限超過を残します。取得元と受信側の時刻を比べる場合は、[HR-Timeの時計と原点](https://www.w3.org/TR/hr-time-3/#time-origin)に従い、通信可能な同一UAのcontextであることを確認して `sourceTime + sourceTimeOrigin − receiverTimeOrigin` で変換します。通信の実送受信区間と変換時刻の整合、単調性、時刻の丸めを記録し、検査不成立ならcontent ageを未取得にします。丸めと整合し得る小さな外れも成功へ書き換えず、観測した時刻刻みを総合誤差の上限や長時間の校正値にはしません。別のブラウザー実行、隔離session、別PCの時計にはこの変換だけを適用しません。rVFC `captureTime` 推定は意味・欠測・被覆を別に残します。
- **PCMと音画差:** 実出力経路を置換せず、無出力のAudioWorklet分岐でPCMの進行と同じpulseのonsetを確認します。packet受信やrunning contextだけで出力成功とせず、message到着時刻をonsetに使いません。[sample位置と近傍出力時計の写像](learning/acoustics.md#幾何の遅延と処理の初期化)に従い、実sample rate、ブロック内index、近傍 `getOutputTimestamp()`、検出閾値と欠測を保持します。映像予定時刻から音声出力時刻推定を引いたsigned原値は、正なら音声が先行します。取得元の近傍AudioContext時刻で求める映像・音声phase差を引いた補正値と、初期epochから外挿した補正は別にし、両者の相違も残します。原値と補正値のmedian、各sampleを絶対化してから求めるp95、初期・持続後の変化を比較します。取得元時計に依存しない同receiver原値と、別ページ間の時計検査を要するcontent ageを区別し、補正だけで大きな原値のずれやdriftを免責しません。
- **観測の影響と限界:** pixel読取りは同じcallback内の一つの画像からIDとpulseを判定し、readbackの回数・平均・最大費用、rVFC gapと未観測frameを残します。probe付きの費用を通常製品の負荷やRTP dropへ読み替えません。sample量子化、音声ブロック、近傍時計写像の変動、source phase、観測負荷、未校正の物理系の系統誤差を分け、単一の小さい値で総合不確かさを代表させません。少数pulseのp95や離れた二つの区間から、母集団の裾や長期driftゼロを保証しません。停止後はcallback、計測分岐、portと一時資源を解放し、元の音声出力とmediaの寿命を維持します。

取得・送受信の設定を比較する場合は、基準と候補の変更値を明示し、60fps要求を維持した同条件で、読み取れる細部、間隔の裾・freeze、古さの増加、回復、音画同期まで照合してから採否を決めます。設定値、CPU成功やfps向上だけを理由に低遅延化を確定しません。rVFCの表示予定までの推定は主描画/GPU/物理提示の遅延と区別し、別端末の時計を直接差し引きません。未確認の入力条件・OS取得・物理HMDや、未測定の原因は結果に残します。

### 映画館の映像に連動する場内光

[場内光の契約](worlds.md#ワールド照明)と[保存値](worlds.md#設定の保存)を、映画館のCPU試験とビルド後のブラウザー試験で確認します。CPUやmock rendererの成功と、実GPUの描画・通常入力・模擬XRの結果を分けて記録します。

- カメラ位置・向き・projection、CSS viewport・DPR・実描画寸法、品質、館内モード、露出、入力frameと安定待ちをそろえ、白を軽量・高品質それぞれで0・100・500%にして比較します。赤緑青の0・500%は代表品質で比較し、既存の左右部分白の反射・移動の回帰と分けて条件を残します。壁・床・客席への色と増減、同条件の100%が変更前の基準と一致すること、0%でも幕・建築光・誘導灯が残ることを確かめます。幕の同じ領域は倍率で変わらないことも別に比較します。出力画像はトーンマッピング後なのでpixel値の単純な5倍を要求しません。黒は既存の映写下限と履歴の安定後を観測し、映写停止・清掃・非常点検では倍率差による映像由来の場内光がないことを確認します。
- 通常UIの両入口で同じ値・現在の%・既定へ戻す操作が同期すること、共有映像が未準備でも設定できること、他worldには操作が出ないことを確認します。[WAI sliderの操作](https://www.w3.org/WAI/ARIA/apg/patterns/slider/)に照らし、可視labelと実rangeの対応、矢印で5%刻み、Home/Endで端点、keyboardのfocusと表示値を確認します。再訪・再読み込み、範囲外・不正な保存値、読書き拒否、退役後の要求を含め、館内モードの初期化と倍率の保存を混同しません。
- 静止・一時停止した入力でも次の描画へ設定が反映され、uniform変更で追加pass・readback・material再コンパイルや伝達係数の再生成を生じないことを、CPUと実rendererで対応付けます。共有controller・接続・stream/trackの同一性、映像の継続、音量・音声modeが設定操作で変わらないことを確認します。
- XRも同じcommandと値を操作し、外部からの変更やresetが開いた表示へ反映されることを確認します。通常画面の物理4K、CSS viewport、DPR、UI200%・狭幅を分け、range・現在値・reset・Closeへの到達とscrollを確認します。模擬XRや画像上の比較を、物理HMDの見え方・実測lux・表示装置の輝度・好みの評価へ拡張しません。

### 映画館の機器接続と接近

[筐体と取付の現行設計](cinema/cinema-speaker-mounts.md)を基準に、全48台の放射面と音響中心・向き、支持材両端と取付板、屋根・壁への接続を配置試験で照合します。実メッシュの詳細が共通の接触箱内にあることと、丸みで生じる保守的な差も確認します。

実画面では清掃モードで、天井機器を横からと上から、後壁機器を壁沿いの斜めから観察します。同じ位置・quaternion・projection・描画解像度・画質・照明で比較し、筐体、背面板、2本の支持材、屋根・壁側の取付座まで接続が読めることを確認します。

前面材は0.35m・1mの正面と斜め、複数台が重なる浅い視角で、円孔、縁、黒い裏当て、alphaの縁と裏抜けを確認します。白・黒・赤を実際の上映入力から映し、照明が安定してから同条件で比べます。黒刺激で全画素が0の像を細部の証拠にしません。High→Light→Highでbumpの有無と復元、色とheightの別所有、退出後の解放も確認します。

[還気口](cinema/cinema-ventilation.md)は4か所の下面・斜めと、元のコファー下面を貫通する実空隙を確認します。口の下から正規飛行で上昇・保持・逆向き退避し、有限の実姿勢と最終clear判定を保存します。静止頭部追跡から見た内面は別に記録します。環境音は同ループ位相・音量・頭部で前後の距離、帯域レベル、左右差とオン・オフ、退出再訪を比較します。対象版ごとの実施範囲は[再評価の検証記録](cinema/cinema-reevaluation-verification.md)に記します。

通常の移動入力では下・横・上・斜めと垂直だけの飛行を試し、模擬XRでは頭部offsetを加えた実際の頭部中心で移動が止まること、重なった位置から安全な向きへ退避できることを確かめます。一方、静止中の追跡された頭部の1:1移動は衝突で遮断しません。その頭部移動で見える閉じた筐体、上面、裏面、取付の奥も可視包絡に含め、隠れた面の欠落や接続の破綻を確認します。locomotionの停止と静止中の頭部追跡を別に記録します。全台の共通定義・実メッシュ検査と危険箇所の連続経路を組み合わせ、少数の写真だけで全台を合格にしません。


最終の連続巡回では、R09からR01、左縦通路、R08・R15の車いす位置、後方横通路、右縦通路、R09へ戻ります。座位・立位・低姿勢と回頭を同じ連続経路で記録し、別poseへ移した写真と区別します。幕端、コファー、左右の映写窓の実開口中心、上部機器を含めます。共有映像は実受信寸法とtrack状態、2.39・左右部分白・白・黒8秒・復帰を記録します。再訪時は既存のarrival/auto初期化と、その後の通常UI設定・表示を確認します。館内モード・一括点灯の初期化と、[保存される映像由来の場内光の倍率](worlds.md#設定の保存)を分けて確認します。

幕の裏は、bodyを`z=0.65m`に置いてから模擬XRを開始し、静止headを`z=-1m`へ動かします。要求値だけでなく実両眼のworld座標（代表値`z=-0.35m`）を記録し、裏・縁を見ます。追加薄膜は閉36indexとrayを保ち、通常描画は可視30index/1group/各眼1回だけであることをactual rendererのcallbackと照合します。後方席で白・部分白をHigh/Light・短い横移動で比べ、同じmain frameのscene/camera/atlasを保った薄膜on/off/restoreが正面のpixelを変えないことも確かめます。これは性能計測と分けた私用観測条件です。

床の帯を調べるときは、High/Light切替でrasterまで変える前に、同じcamera・照明・色map/UV・roughnessを保ってbumpだけを外し復帰します。shaderの再準備は必要でも、world時刻とsource frameを進めず同じnative描画で比べ、復帰像の一致を残します。色柄と法線の寄与を分けた後、近・遠・斜めと短い正規移動で材を評価します。静止した数値だけでHMDの時間品質を合格にしません。

映画館はビルド後に `COAST_CHROME_CHANNEL=chrome npm run test:cinema:browser` で確認します。`--no-shell` で導入した Chromium を使う場合は、`COAST_CHROME_CHANNEL=chromium npm run test:cinema:browser` を実行してください。音響試験はチャンネル未指定時に Chromium のヘッドレスシェルを使います。

音響のnative offlineだけを再現する場合は、`CINEMA_AUDIO_BROWSER=1 node --test --test-name-pattern 'Chromium OfflineAudioContext' scripts/cinema-audio.test.mjs` を使います。標準targetは5代表席×2品質を含む21 responseと30帯域clarity、各1秒の51 OfflineAudioContextを描画し、その後に環境音のgesture・4mix・足音・解放を検査します。全体予算は有限180秒です。初期化・描画・後続操作の各stageとcontextの終端を保存し、offline全体の所要時間をrealtime Workletの処理期限とは区別します。

環境音のゲイン検査では、観測器とgraph/contextの準備を有限予算で先に行い、元の4秒・誤差0.002の全条件を50ms timerで観測します。試験用の連続入力を実3バスへ加え、実バスとtrim/limiter前masterのnative振幅も確認します。getterの条件成立後、analyserの1窓＋2render quantumがaudio clock上で進んでから読み、窓の開始・取得時刻を残します。probeは実足音のBufferSource計数から分けてstop・disconnectします。フレーム性能の検査をtimerへ置き換える手順ではありません。

ローカル上映の回帰試験には、H.264をデコードできるChromeと、`libx264` を使えるFFmpegが必要です。WindowsのPowerShellでは `$env:COAST_CHROME_CHANNEL = "chrome"` を設定してから `npm run test:cinema:browser` を実行します。[上映のブラウザー試験](../scripts/cinema-screening.browser.test.mjs) は、生成した7.1.4素材と位置付き音源の組を利用者と同じファイル選択から開き、映像フレームとテスト信号の出力、シーク、非常点検中の停止と復帰、模擬WebXRでの再生継続を確かめます。

座位の初期位置から移動し、客席の段床と着地点、ジャンプと座席背面を越える飛行、飛行中の天井の停止、非常口の閉じた境界、ファストトラベルでの入り江往復、照明と試映の制御を確認します。ChromeのOfflineAudioContextで直接音・残響の波形、席間と品質間の音量差を測ります。`CINEMA_SCREENSHOTS` にディレクトリを指定すると中段中央・後方側席・車いす席からの画面と、上映時・清掃時の場内を撮影します。

暗転の比較では「上映」を選び、「仮想モニター」の「投影を止める」が「スクリーンに映す」に変わったことと、試映が停止中であることを確認します。暗転の切り替えが終わった後、後方側席（R20）の同じ画角で軽量と高品質を撮り、天井と客席の残光、出口表示と段鼻の受光を画素値で確認します。画素値はブラウザーの描画結果です。実機での見え方と物理的な照度・輝度は実機で確認します。

仮想モニターの通し試験では、映画館の幕に横長と縦長の共有映像を映します。前方の床に映る反射光の色が映像に合わせて左右で入れ替わり、黒いフレームで弱まることを画素値で確認します。接続したまま投影を止めると反射が消え、同じ映像を再表示すると反射が戻ることも検証します。非常点検時の映写・音声停止、共有終了も確認します。

商業アトリウムでは `npm run test:atrium` で上下に重なる床、曲階段の昇降、手すりの境界、歩行面と音の伝搬を確認します。ビルド後に `COAST_CHROME_CHANNEL=chromium npm run test:atrium:browser` を実行すると、通常画面での開始姿勢、移動、照明操作を確認できます。`ATRIUM_SCREENSHOTS` に保存先を指定すると確認用の画像を残せます。写真と照合するときは正面通路・昼・既定照明・視野角42°を使い、ソファと上階からも店先や吹抜けを確認します。ヘッドセット固有のフレーム時間と耳元の聴感は、所有者の運用確認として別記録にし、開発受け入れの待ちにしません。開発側の描画・音の直接出力評価は別に実施します。

ソファ正面を変更するときは `ATRIUM_OUTPUT=/absolute/output/path npm run capture:atrium:facility` で座位正面・左右、原画方向、上階の5視点を保存します。2944×1648、DPR1、縦FOV42°、各初期pitch、アニメーション時刻を固定し、実際の投影行列とカメラ位置を `atrium-views.json` に記録します。比較には同条件の原本を使います。`ATRIUM_CAPTURE_MODE=audit` は時刻を進め、通常歩行で庭前の低い姿勢/立位、店舗斜視、上階端と振り返りの6視点へ移動します。`ATRIUM_TIME=day|night`、`ATRIUM_QUALITY=high|default`、`ATRIUM_LIGHTING=default|on|off` を指定できます。

今回取得した画像・描画量・検証結果は[ソファ正面の比較・検証記録](atrium/sofa-facing-facility-verification.md)にまとめています。

追加の施設ブラウザー検査はガラス越しの受光面の点消灯差と、通常歩行・ジャンプ・模擬XR両眼で庭前の同じ境界に停止することを確認します。透過材や接地の自然さは近接画像を目視し、画素差や単体テストだけで美観を合格にしません。模擬XRは実機のフレーム時間や聴感の実証とは分けます。

湖畔の広間では `COAST_CHROME_CHANNEL=chromium npm run test:lake:browser` を使います。`LAKE_SCREENSHOTS` を指定すると、正面の昼夜、固定視点での昼の時間差、中央から見回した全方向と床・天井、両窓辺と背面の画像を保存できます。参照と照合する場合は、正面の広間、縦52°、約16:9を使います。窓辺では水面下の魚と背後の室内を観察します。窓と背面へ歩き続け、素材の見える境界で進めなくなることを確かめます。 [確認する構図](lake/lake-hall-design.md#写真と照合する視点)

環境設定では布団と灯籠の表示・収納、再読み込み、昼夜それぞれの天体方向と月の表示、横長の小画面での操作を確認します。雲は通常の時間経過を待たず、同じワールドに最大3時間分の時刻を与え、画面上に積雲が現れ続けることを確認します。行灯は床から天板、天板から床へ移し、紙と光源が一緒に動くことを確認します。 琴は環境音・歩行音を切った状態で通常画面と模擬WebXRから再生・停止し、天井4基×3列の音源配置と実際の音声出力を確認します。


浅瀬の魚は `npm run test:lake` で4分間の軌跡を測る。旧周回の周期で同じ位置関係に戻らないこと、窓から見える水域内の移動、水面・湖底に対する体全体の余裕、可変のフレーム間隔と昼夜切替での連続性を確認する。左右の窓辺からは、尾を振って進むときと惰行するときの姿勢、魚同士が寄って離れる様子を時系列で観察する。 [魚の設計](lake/lake-hall-design.md#生き物と音)

窓端の岸を比較する場合は、変更前後の各ビルドで出力先を変えて同じ経路を撮影します。

```sh
LAKE_SCREENSHOTS=/tmp/lake-window-review COAST_CHROME_CHANNEL=chromium \
  node --test --test-name-pattern='lake window edge viewpoints' scripts/lake-browser.test.mjs
```

昼・軽量・縦52°・1440×808で、広間の正面から左右それぞれの岸へ視線を向けます。中央から東へ約2.5 mまたは約6 m平行移動し、正面を向いて窓へ歩きます。正面から見て西へ約70°・上へ約14°、東へ約66°・上へ約7°に視点を振り、窓からの距離が縮むにつれて袖壁や窓枠の陰から岸が現れる順序を撮影します。そのまま窓辺へ進み、袖壁手前のガラス越し（`x≈±20.3 m`）に水際を見下ろします。袖壁に達したら室内を振り返ります。試験は歩行による到達、眼高、視線、窓と袖壁での停止を確認します。`lake-window-review.json` に撮影順、各画像のカメラ位置と視線ベクトル、画角と描画設定を記録します。

同じ構図の画像を並べ、正面で岩の環と両岸の収まりを確認します。左右の `approach`、`opening`、`oblique` は順に見比べ、岸が開口から現れる位置、岸と水の接点、岩壁の根元、遠い尾根へのつながりを目視します。視界の変化の滑らかさは、実際に同経路を歩いて確認します。

## XR色診断

`/tools/xr-color-probe.html` は材質・照明・テクスチャ・シェーダー・トーンマッピングを使わず、既知のRGB符号値を描画してアプリのGLバッファから読み戻す独立ページです。[HTML](../tools/xr-color-probe.html)と[TypeScript](../src/tools/XRColorProbe.ts)を[Viteの独立entry](../vite.config.mjs)としてビルドします。通常ゲームの読み込み・描画品質・設定には接続しません。画像・音声・外部通信・追加ライブラリはありません。

### 実行と結果の保存

1. `npm run dev` が表示するURLの `/tools/xr-color-probe.html` を開きます。配布ビルドは `npm run build` 後、`npm exec -- vite preview` の同じパスを使います。WebXRは信頼済みHTTPSまたはlocalhostで利用し、機器へ接続する手順は[別端末とVR](#別端末とvr)に従います。
2. 「通常画面を測定」で通常canvasの13パッチを取得します。ページを開いた直後にも1回取得します。11段階の灰色（0、4、8、12、17、24、32、48、64、128、255）と暗色17/23/27、32/16/8を、各viewportの左上から4列で並べます。未使用部分は96/96/96です。
3. VR利用時は「VR対応を再確認」を選び、表示時間5・10・15秒を指定して「VRの色見本を表示」を押します。この操作から直接セッションを要求し、各眼へ同じ配列を表示します。床や境界、手、カメラ、マイクは要求せず、`viewer` reference spaceだけを使います。
4. コントローラーの選択操作、ページの終了ボタン、Escape、本体の終了操作で終了できます。設定した時間にはタイマーとXR frame内の期限から終了を要求します。初期化のPromise待機中もタイマーは動きます。開始要求の取消または20秒の応答期限後に許可されたセッションも終了を要求します。終了拒否や3秒以内に終了を確認できない場合は、完了扱いにせず再試行と本体の操作を案内します。ページはブラウザー・OSの停止を強制解除できません。
5. 終了後の表と詳細JSONを確認し、「結果をJSON保存」を押します。通常とVRを別レポートで最新10回までページ内メモリーに保持します。再読込みや閉じる前に保存してください。

### 入力・参照値・実測値の区別

RGB8は光量ではなくバッファへ入れる符号値です。17/23/27なら `clearColor(17/255, 23/255, 27/255, 1)` とscissor付きclearを使います。8bit正規化RGB/RGBA格納を仮定したRGBA/UNSIGNED_BYTEの参照値は17/23/27/255ですが、実測結果とは別欄に置きます。追加の線形→sRGB変換は行いません。格納精度や丸めによる差を保存し、最大差1コード以内かを参考比較します。物理輝度や知覚品質の合否へ換算しません。

各パッチ中央3×3画素の全36byte、入力RGB8、clearの値、8bit参照RGBA、最大絶対差、patch/sample矩形、viewportと左下原点をJSONに保存します。ディザー・ブレンド・depthを無効にし、alphaは1で描き、AAは要求しません。通常画面はdefault framebuffer、VRは専用WebGL1 contextの従来型 `XRWebGLLayer` です。XR layerはalpha=false、倍率0.35を要求しますが、実装のclamp・丸めを含む実寸を記録し、要求倍率から推定しません。各フレームで見本を再描画し、readPixelsは最初の有効な姿勢で一度だけ行います。

XR互換化の `makeXRCompatible()` は正常なGPU移行としてcontext lossと復元を伴う場合があります。互換化中だけはそのPromiseの完了を待ち、復元後に色空間・ディザー・ブレンド・depth・書込みmaskを再設定します。未復元・拒否・取消・期限切れは測定を開始せず、表示開始後の予期しないcontext lossはレポートを未取得として終了要求します。

opaque XR framebufferへのbind・clear・readはXR animation callback内に限定し、attachmentの検査・変更は行いません。framebufferの完全性、channel bit数、layer種別・実寸、context属性を記録します。対応するcontextには `drawingBufferColorSpace='srgb'` を指定し報告値も保存しますが、これはXR attachmentやcompositor出力を実測した値ではありません。attachmentのcolor encodingは取得不可の理由を残します。projection layerの検証には一般化しません。

GL error、context loss、無効なframebuffer、pose/view/viewportの欠落、領域不足、例外、書き換わらない読取り先は、理由と未取得・`null` を保持します。白の確認用パッチを含む全ゼロ読取りは値を保存しても判定不能とし、参照比較を実施しません。上位レポートも未取得を引き継ぎ、空配列・0初期値・未実施を一致扱いにしません。「取得済み」はGL読取りの成立を示し、表示品質の合格ではありません。

### 原典と開発側の検証

| 一次資料・参照箇所 | 実装へ反映した条件 |
| --- | --- |
| [WebXR Device API §11.2](https://immersive-web.github.io/webxr/#xrwebgllayer-interface)、opaque framebuffer | XR callback内だけでアクセスし、attachmentは照会・変更しません。compositorがRGB/RGBA backingをsRGB符号値として扱う条件に合わせ、二重の符号変換を加えません。 |
| [WebXR Device API §11.3](https://immersive-web.github.io/webxr/#webgl-context-compatibility) | 互換化に伴うcontextの再作成と通常の描画失敗を分け、Promise完了とGL復元を確認して状態を設定し直してからlayerを作ります。 |
| [WebXR Device API §4.1](https://immersive-web.github.io/webxr/#xrsession-interface)、[§6.2](https://immersive-web.github.io/webxr/#xrreferencespace-interface)、[§13.5.1](https://immersive-web.github.io/webxr/#immersiveness) | 開始は利用者操作から行い、viewerだけを要求します。終了要求と終了確認を分け、途中終了でも測定結果を残します。 |
| [WebGL 1.0 §5.14.11–12](https://registry.khronos.org/webgl/specs/latest/1.0/) | scissor/clearで既知値を描き、その呼出し内またはXR callback内で直近の描画をRGBA/UNSIGNED_BYTEへ読みます。framebuffer状態・GL errorと実際の値を記録します。 |

ビルド後の `npm run test:monitor:browser` 内で、[専用helper](../scripts/xr-color-probe-browser.mjs)の17 subtestを実行します。通常画面の実WebGL読取りとJSON保存、実WebGL texture framebufferを使う模擬XRの左右13パッチ、開始時activation、許可拒否・再試行・選択操作による終了、読取り拒否、全ゼロ、タイマー終了、初期化待機中の終了、pose欠落、終了拒否・再試行、遅延許可後の取消、狭幅表示と外部通信なしを確認します。追加の互換化ケースは実WebGLの `WEBGL_lose_context` でloss/restoreを発生させ、復元後の状態と読取り、拒否、未復元のままの完了、復元待ちの期限切れ、取消後の遅延復元、開始後の予期しないlossを確認します。GPUアダプターの実切替そのものは模擬しています。模擬XRはアプリのlifecycleとGL描画の検査で、実機opaque framebufferやcompositorの実証ではありません。`COAST_SCREENSHOTS` を指定すると通常画面・狭幅の画像、通常/模擬両眼のJSON、HTML/TSのhash付き結果を保存します。helperのliteral `new URL` / `readFile` からHTMLとTSのCI入力閉包を追跡します。

住戸の夜間画質は、[住戸browser試験](../scripts/residence-browser.test.mjs)で同じ視点の木目・スピーカーの輪郭・消灯画面・窓外の建物を比較します。夜間の間接光と空反射のRGB係数は制作上の調整で、色温度や物理輝度の校正値ではありません。XRの画素倍率とfoveation要求値は[描画設定の正本](architecture.md#景観と描画)に従い、base/projection両方式の設定値、同一セッションでの移動、通常画面への復帰と描画品質の保持を模擬入力で確認します。準備待機・失敗中の品質操作は、PR215で導入した開始待機・明示再試行・終了の状態を維持します。画素測定や模擬layerへの設定だけで機器上の効果を保証しません。

### 実機表示・撮影経路の運用確認

本ページの読取り対象はアプリのGL framebufferまでです。その後のXR compositor、表示駆動、明るさ・コントラスト、レンズ、撮影露出・ホワイトバランス、写真の処理は測定しません。実機を使う機会には対象版、接続方式、機器・OS・ブラウザー版、表示設定と同一パッチの見え方を別に記録します。写真を使う場合は撮影条件と順序を固定し、GL取得値とは別資料として保存します。差があってもこのページで補正せず、どの経路を観測したかと未確定事項を残します。ページはpose行列・IPD・unmasked GPU情報・user agent・URL・自由入力を記録しません。

この運用確認は[開発受け入れから分離](agent-harness.md#実機確認と開発受け入れの分離)します。未実施のHMD表示・compositor出力・機器撮影を、開発ブラウザーの成功結果から合格と推定しません。

## 実機での確認

この節と次節は所有者が運用中に使う手順です。[開発受け入れとの分離](agent-harness.md#実機確認と開発受け入れの分離)に従い、実機を使う時期や結果報告をIssue・PRの完了条件にしません。対象版、機器・接続・設定、手順、実施状況、結果と限界を開発の受け入れ欄とは別に記録します。未実施の実機結果を合格へ置き換えず、機器で観測した不具合は再現条件とともに修正対象として評価します。

ゲームパッドの両スティックと上下・モード切替を試します。ヘッドホンでは滝との距離や視点を変え、定位と音割れ・途切れの有無を確認します。

足音は「種類別の音量」で歩行音をオンにし、環境音をオフにして確認します。同じ音量設定で、海岸の浜、丘陵展望台のデッキ・外周の石畳・東階段、住戸の木床とタイル、映画館の絨毯通路と段を歩きます。足音が足元から鳴り、材質によって着地と擦れの聞こえ方が変わります。立ち止まる、飛行する、歩行音をオフにする、歩行音を 0% にする各操作で足音が続かないことを確認します。音量とオン・オフは移動先の「種類別の音量」で確認します。

住戸の音を実機で確認するには、ヘッドホンで主寝室に入り、環境音をオンにして戸を閉めたまま聞きます。次に `E` で開けてバルコニーへ進み、南と東で音の方向が変わることを確認します。夜に切り替え、交通の間隔と室内外の音量差も聞き比べます。

映画館の本編と試映を対象機器で測定する項目は所有者の運用確認です。実機未測定だけで開発完了を止めず、アプリ内の出力・数値解析・模擬再生で実施した開発検証と区別します。WindowsのChromeでヘッドホンを使う場合と、同じPCからQuest Linkで入る場合に、中央席・側席・後方席で定位を確認できます。同期・長時間再生・フレーム時間を測る際は、[上映音響設計の参考測定](cinema/cinema-sound-design.md#品質調整の参考測定)を参照してください。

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

1. `npm run dev` で起動し、Chromeの2タブで同一のローカルURLを使います。[操作の手順](exploration.md#仮想モニター) に沿って、開発用のウィンドウを一つ選択してペアリングします。ウィンドウ内でスクロールし、景観内の映像が更新されるか確認します。「共有を停止」で映像が消え、再接続案内が出ることも確認します。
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

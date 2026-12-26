# 素材の所在と再現手順

`public/` は配布時にそのまま読み込む完成素材、`src/` は実行時に地形・形状・材質・音響を組み立てる正本です。素材ごとの権利者、ライセンス、クレジット、加工記録は各 `ATTRIBUTION.md` を正本として参照してください。差し替えや新しい出力を加える場合は、同じ変更で該当するクレジットも更新します。

## 素材の選定・採用・加工

音声、画像、3Dモデル、地理・計測データ、ライブラリ、既製アセットと、独自に生成・制作する素材の選定には、個別に調査を依頼されていなくても[専門分野の業務工程](agent-harness.md#専門分野の業務工程)を適用します。外部採用の権限と権利確認は[外部素材と技術方式の採用](agent-harness.md#外部素材と技術方式の採用)、受け入れの設計と評価は[検証手順](verification.md#制作前の検証設計)に従います。

1. **用途と候補を照合する** 対象の設計正本から、必要な形状・信号・表面特性、利用距離・視点・聴取位置、配置、処理、対象環境を確認します。音声は生成した素材の内容と聴取条件だけでなくループ・空間配置・残響との組合せ、3Dモデルや仕上げ材は寸法・輪郭・材質と照明・移動境界との整合も比較します。独自制作と外部採用の候補は、科学技術上の妥当性、知覚品質、機能、性能、権利、保守、再現性、検証可能性で比較し、対象の設計資料またはIssueに採否と理由を記録します。
2. **予定する取得・加工・配布の経路を確認する** 提供元の一次情報と利用条件の該当箇所を、下記の受け入れ記録へ残します。参照だけか、改変して取り込むか、ビルドに同梱するか、実行時に取得するかを明記し、配布されるファイルと必要な表示・ライセンス文・添付物の配置を決めます。技術方式の権利情報、遵守可能性・管理負担、懸念がある候補の扱いは、[外部素材と技術方式の採用](agent-harness.md#外部素材と技術方式の採用)に従って判断します。
3. **加工して実装へ組み込む** 編集元や取得物を保持し、座標・寸法・ピボット、色や材質の扱い、音声のチャンネル・サンプルレート、データの座標系など、実装側が要求する契約へ合わせます。使用ツール・版・設定・コマンドと、設計した配置・処理の実装箇所を記録し、編集元から配布物までたどれる状態にします。
4. **同じ利用条件で成果物を確認する** 加工後のファイルと実装上の配置・処理を、制作前に定めた受け入れ条件で評価します。[差し替え後の確認](#差し替え後の確認)に加え、素材固有の見え方・聞こえ方・操作・性能を確認し、採用時の期待と実際の結果、残る制約を記録します。

### 参考画像と解析用の派生物

参考画像の分析には[段階的解析](agent-harness.md#参考画像の段階的解析)を適用します。原資料のID・版またはhash、取得元、原寸・縦横比・向き、利用できる解像度を記録し、グリッドと対象別切り出しを原画像の矩形座標へ対応付けます。切り出し・表示倍率・色変換等の処理と再取得方法を残し、補間や生成で追加した細部を原資料で観察した事実にしません。解析・設計の記録は対象の設計正本、制作候補との比較条件と結果は[検証記録](verification.md#ワールド制作の検証記録)へ置きます。

参照できることと再配布できることを分け、原画像・切り出し・比較図・画面への重ね合わせごとに公開条件を確認します。公開できない資料は配布ツリーや公開添付物へ入れず、許される範囲の資料ID・参照箇所・観察結果・確認方法で追跡します。出典と利用条件の記録は下記の受け入れ記録と該当クレジットへ集約し、同じ画像の派生物ごとに矛盾する権利判断を作りません。条件を満たす素材の採用権限は既存の自律採用規則に従います。

## 素材の受け入れ記録

素材を追加・差し替え・再現するときは、次の項目を記録します。素材ごとの出典・権利条件・加工記録は該当する `ATTRIBUTION.md`、科学技術上の根拠・モデル・仮定と設計判断は対象の設計資料、工程の実績はIssue・PRへ残し、相互に参照します。取得できなかった値や残る不確実性は未確認と明示します。過去の調査や採用記録を再利用するときは、出典・適用条件・現行要件・変更の影響を照合し、記録の存在だけで現在の条件への適合を認定しません。

| 項目 | 素材選定から検証まで追える記録内容 |
| --- | --- |
| 原本・取得元 | 編集可能な原本の場所、または配布元・取得先と素材・データの識別情報。調査の出典の参照箇所と適用条件、候補の比較・採用理由を対象の設計資料からたどれるようにします。 |
| 出典・利用条件 | 権利者・提供者、ライセンス、確認した一次情報と確認日、必要な表示・添付物、改変・再配布条件。予定する利用・改変・同梱・配布との対応、関連する技術権利、遵守可能性・管理負担と代替の判断を記録し、該当する `ATTRIBUTION.md` を更新します。 |
| 作成・加工 | 使用ツールと版、設定値、実行コマンド、入力素材から出力までの手順。根拠とモデル・仮定から選定・加工・配置・処理をどう設計したか、制作物と実装のどこへ反映したかを対応付けます。 |
| 出力・実行条件 | 生成物の形式・配置、実行時の依存や制約、対象ブラウザー・品質設定などの条件。編集元・取得物・加工後の配布ファイルの対応を記録します。 |
| 検証・証拠 | 制作前に定めた受け入れ条件、代表的な手順、入力・機器・利用条件、期待結果と実結果、確認用画像・音声・測定値・ログの参照先、確認できた範囲と未確認事項・制約。 |

## ゲーム音源の制作基準

新設・既存を問わず、ゲームが提供する環境音、接触音、設備音、合図、演奏、劇伴を **OpenAI Sound** で制作します。一般の外部素材の採用手順より、この音源固有の条件を優先します。[生成機能の仕様](https://help.openai.com/en/articles/20001764-generating-sound-in-chatgpt-and-codex)と利用条件を制作時に確認し、開発時に書き出した音を同梱します。ゲームの実行中に生成サービスへの接続や認証を求めません。

| 境界 | 判断 |
| --- | --- |
| 音の起源 | 実録音、自前・第三者の素材集、CC0、既存の楽器サンプル、他の生成器、波形や雑音をコードで作る音色合成は禁止。旧素材との混合や障害時の代用にも使いません。 |
| 編集 | Sound 由来の素材同士の重ね合わせ、切り出し、フェード、濾波、音量・速度・チャンネル数の調整、形式変換を認めます。元の音源と編集条件を対応付けます。 |
| 空間と時間 | 距離・方向、動作同期、遮蔽、残響用の応答計算は維持します。応答を単体で鳴らしたり、独立した発音を効果処理として加えたりしません。 |
| 利用者の媒体 | 映画館の上映ファイルと仮想モニターの共有音声は入力のまま扱います。制作音源へ流用せず、台帳や試聴資料に収録しません。 |
| 失敗 | 候補を採用できない場合は理由を記録し、新しい素材が用意できるまで未達とします。読み込み不能な素材を別方式の音で補わず、復帰と退出を確認します。 |

### 制作と採用の記録

1. 発音体、聴取位置、長さ、動作、無音区間を定め、[音環境の評価手順](learning/acoustics.md#生成素材を空間に置く前後の評価)で比較します。独自曲には楽器、テンポ、展開と休止を指定します。特定の作品・演奏の模倣や第三者音声の取り込みを避けます。
2. 原本と継続用データを非公開で保全します。公開台帳には生成元、制作日、生成条件の要約、原本の識別用ハッシュ、編集区間・加工、配布先、形式・長さ・容量・ハッシュ、用途と再生箇所を記録します。生成の非決定性を考慮し、同じ説明文からの再生成を原本の復元と扱いません。署名付きリンク、継続用データ、内部の識別子は公開しません。
3. 候補ごとの採否と根拠、異音・権利・配布条件の確認、試聴と負荷測定の環境、未確認事項を台帳または関連する検証記録へ対応付けます。過去の録音素材の採用判断とクレジットは履歴として保持します。
4. 配布時には、台帳にないファイル、実装が使わない中間音、既存の合成経路、ビルドに残った旧ファイルを点検します。検査と[検証ガイド](verification.md)の直接評価を両方実施します。

### 初回移行の検証記録

[統合課題](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/376)の比較元は `d500c4a`。以下の値は初回移行時点の記録です。現在の構成は[音源台帳](../assets/sound/catalog.json)で確認します。

- 空間配置用48点と劇伴7点、計48,344,194バイト。生成した原音と継続用データは配布せず、採用した原音のSHA-256を照合しました。箏の長い空白を含む候補と、異音を含む乗用車の候補は除外しました。
- 持続音は左右を等量で混合し、22 Hzのハイパスを適用。指定区間の先頭と末尾を正弦・余弦の重みで重ね、必要に応じて継ぎ目を移動しました。台帳の時間は秒、`rotation` は48 kHzでのフレーム数です。接地音は同じ長さの複数の区間に切り、各区間に3 msの立ち上がりと末尾の減衰を付けました。
- 全55ファイルを復号。接地音などを分けた105区間の最大サンプルピークは−4.0 dBFS。持続音19点は継ぎ目の前後各1秒を試聴し、境界の段差は一次差分の実効値に対し最大3.44倍でした。自動検査は大きな段差を検出します。音色の不自然さや周期的な違和感は聴取でも確認します。

#### 同じ条件での比較

ヘッドレスChromiumの各ワールドの音響モジュールに位置・向き・時間帯・動作を入力し、出力直前のステレオ信号を44.1 kHzで取得しました。効果音の初期音量は等倍、任意の劇伴はオフ。各80秒で、12、24、36、50秒に位置を切り替え、60秒から歩行、63秒から低姿勢、66秒から非接地、68秒から接地音オフ、73秒から全体消音。その後に退出・再訪しました。ワールドにより対応する操作が異なります。箏は14〜59秒に再生。展望台では道路を線分で模擬しました。

| ワールド | 主な比較場面 | 前 → 後のピーク dBFS | 初回取得 MB | 復号したPCM MB |
| --- | --- | ---: | ---: | ---: |
| 星渦 | 広間、欄干、柱背後、飛行 | −11.9 → −12.6 | 0 → 5.16 | 0 → 23.79 |
| 湖畔 | 水辺、左右の窓、奥、独奏 | −16.1 → −21.6 | 5.97 → 5.05 | 14.91 → 23.99 |
| 水都 | 水路、鐘楼側、茶屋、坂 | −17.2 → −15.1 | 0 → 3.48 | 0 → 14.88 |
| 浜 | 岸、滝、林、水中 | −8.3 → −9.9 | 3.53 → 10.44 | 55.57 → 37.68 |
| 展望台 | 展望地点、斜面、昼夜 | −18.8 → −17.9 | 1.08 → 2.81 | 30.16 → 11.93 |
| 住戸 | 室内、開口、隣室、家電 | −11.2 → −14.2 | 0.71 → 3.12 | 18.87 → 13.76 |
| アトリウム | 下階、上階、換気、設備 | −34.6 → −25.6 | 0 → 1.76 | 0 → 7.85 |
| 映画館 | 客席、出入口、定位の合図 | −29.3 → −27.0 | 0 → 1.10 | 0 → 4.84 |

容量は別の初回起動試験で観測。1 MBは100万バイト。取得した音源本文の合計と、`decodeAudioData` の戻り値のフレーム数×チャンネル数×4バイトです。住戸の比較は窓のみを接続し、湖畔は箏を含みます。旧版の0は復号対象の取得がないことを示します。合成時の確保、複製、残響、ブラウザー全体の占有量は含みません。負荷が一律に下がるわけではなく、特に浜は初回転送が約6.91 MB増えました。

#### 採用の判断と限界

- 星渦では左右の流体に埋もれた低域を補うため、天体に独立した圧力波を追加し、飛行時の気流を下げました。湖畔では新規の独奏から39秒を選び、既存の演奏周期を維持。12か所のスピーカーで4周し、取得・復号・再生開始は各1回でした。44.1 kHzでは復号時に1フレーム短い場合があり、再生前に長さをそろえます。
- 水都では水音と離れた鐘、店先の風鈴を分けました。浜と斜面は水中、昼夜、森林を比較。住戸では開閉の6動作を各550 msとし、動き出す直前の開度を使って等速で再生します。家電は完了回数が増加する入力でも再検査しました。アトリウムと映画館では設備の連続音に対して接地が突出しないよう調整しました。
- 8地点とも非接地時と足音オフ時の新しい接地音は0、全体消音後の最後の1秒は全標本が0。再訪時は全地点で再生を再開しました。劇伴7曲は別の試験で同時に2回開始を要求しても各1回だけ復号し、上映信号による消音と解除、終了後のコンテキスト解放を確認しました。
- ピークはこの経路の測定値で、知覚音量や全場面の最大値を保証しません。位置の切替は連続歩行とは異なります。実機の装着感、個々の楽器の奏法の正確さ、長時間滞在での疲れは未確認です。

## 現行素材と編集元

[音源台帳](../assets/sound/catalog.json)は `public/sound/<識別名>.flac` に対応します。原本は非公開で保管し、配布版とハッシュを分けます。FFmpegを用意し、`npm run validate:audio-samples` で検査します。

| 対象 | 配布物と出典 | 実装の正本 |
| --- | --- | --- |
| XRコントローラー | [`public/xr-controllers/`](../public/xr-controllers/)の既知3種と汎用2種、左右10GLB。原bytes・registry・公式merged profile・MIT/W3C/商標noticeと加工差分は[出典と再現](../public/xr-controllers/ATTRIBUTION.md)へ集約します。 | [`prepare-xr-controller-assets.py`](../scripts/prepare-xr-controller-assets.py)が固定入力からruntime用profileをoffline再現・検査します。モデルを入力能力の根拠にせず、役割・追跡・表示の契約は[操作設計](interaction-design.md#vrへの投影)を参照します。 |
| 海岸・森・参道 | [`public/coast-materials/`](../public/coast-materials/) の WebP と4つの GLB。出典・利用条件は[景観素材のクレジット](../public/coast-materials/ATTRIBUTION.md)。 | 地形、植物、鳥、海、滝などの形状・動きは [`src/coast/world/`](../src/coast/world/) の TypeScript で生成。画像と3Dモデルの読込は [`coastSurface.ts`](../src/coast/world/coastSurface.ts)、[`coastSceneryAssets.ts`](../src/coast/world/coastSceneryAssets.ts)、[`coastVegetation.ts`](../src/coast/world/coastVegetation.ts)。 |
| 全8ワールドの音源 | [配布素材](../public/sound/)と[台帳](../assets/sound/catalog.json)。48 kHz・16 bit、空間に配置する素材はモノラル、劇伴はステレオ。 | [共通読み込み](../src/coast/soundBank.ts)、[浜の伝搬](../src/coast/CoastAudio.ts)、各ワールドの音響モジュール。 |
| 丘陵展望台と共有する街並み | [`public/coast-overlook/`](../public/coast-overlook/) の標高グリッド、街路画像、建物・街灯配置。取得元と利用条件は[展望台の出典](../public/coast-overlook/ATTRIBUTION.md)。 | 変換は [`prepare-overlook-elevation.py`](../scripts/prepare-overlook-elevation.py) と [`prepare-overlook-city.py`](../scripts/prepare-overlook-city.py)。地形・街路・建物の描画は [`overlookTerrain.ts`](../src/coast/world/overlook/overlookTerrain.ts) と [`overlookCity.ts`](../src/coast/world/overlook/overlookCity.ts)。 |
| 都心70階の住戸 | [住戸の仕上げ材](../public/residence-materials/ATTRIBUTION.md)。交通・設備・建具は共通音源台帳を参照。 | [平面・壁・開口](../src/coast/world/residence/residencePlan.ts) · [材料](../src/coast/world/residence/residenceMaterials.ts) · [都市](../src/coast/world/residence/residenceCity.ts) · [音響](../src/coast/world/residence/residenceAudio.ts) |
| 映画館と仮想モニター | 映画館の設計資料は[平面図](cinema/cinema-floor-plan.pdf)と[光・音の設計](cinema/cinema-light-sound-design.pdf)。仮想モニターの映像は接続した配信元から実行時に受け取ります。 | 映画館の形状・仕上げと空調の音源配置は [`src/coast/world/cinema/`](../src/coast/world/cinema/) で生成。モニターの面と接続映像は [`monitorObject.ts`](../src/monitor/monitorObject.ts) で生成・表示します。 |
| 映画館の生成仕上げ | [前板と黒い裏当て](cinema/cinema-speaker-mounts.md)、[壁・丸い張地の尺度](learning/modeling-materials.md#面の寸法と模様の周期を結び付ける)は独自の生成模様です。写真や製品素材を追加せず、壁の不透明模様と前板の透過coverageを区別します。 | [`cinemaSpeakerFinishes.ts`](../src/coast/world/cinema/cinemaSpeakerFinishes.ts)は共有512pxの色/coverageとheight、[`cinemaFinishes.ts`](../src/coast/world/cinema/cinemaFinishes.ts)は512px壁と128pxの織りを生成。8bit変換前に範囲をclampし、糸の明部が整数の折返しで黒点へ化けるのを防ぎます。張地と垂幕は画像を共有してUV変換を分け、床と垂幕の既存写像は保持します。 |
| 映画館の測定済みHRTF | [`public/cinema-audio/`](../public/cinema-audio/) のMIT KEMAR由来48 kHz・144 tap配布表。出典・利用条件・加工・バイナリ表仕様は[HRTFのクレジット](../public/cinema-audio/ATTRIBUTION.md)に記録します。 | [`prepare-cinema-hrtf.py`](../scripts/prepare-cinema-hrtf.py) が公式compact archiveから規則的な角度表を再生成します。上映側の読込・畳み込みは映画館の音響実装が所有します。 |
| 映画館の機器形状が使うソフトウェア | Three.js 0.184.0のMITライセンス全文と版・hashを[`public/licenses/`](../public/licenses/ATTRIBUTION.md)へ保存し、ビルドでは`dist/licenses/`へ同梱します。 | [`prepare-cinema-code-licenses.mjs`](../scripts/prepare-cinema-code-licenses.mjs)が実際のインストール済みpackageのLICENSEをバイト同一で転記。丸角筐体・支持・取付の[現行設計](cinema/cinema-speaker-mounts.md)から参照します。 |
| 商業アトリウム | [床材の取得と加工](../public/atrium-materials/ATTRIBUTION.md)。 | [建築・展示と音の編集先](worlds.md#商業アトリウム)。[室内応答](../src/coast/world/atrium/atriumAudioSamples.ts)は残響処理に使用。 |
| 星渦の大広間 | [実行時に生成する星渦と共用の石材](../public/sidereal-materials/ATTRIBUTION.md)。音源は共通音源台帳に記載。 | [建築・流体・音の編集先](worlds.md#星渦の大広間) |
| 水都・霞ノ宮 | 建築、植生、船体、面の模様を実行時に生成。参照画像や外部録音の配布なし。 | [制作方法](kasumi/town.md#立体化と表示) · [音と照明](worlds.md#水都霞ノ宮) |
| 湖畔の広間 | [雲と植生の出典・生成と変換](../public/lake-materials/ATTRIBUTION.md)。小葉の[編集元PNG](../assets/lake-materials/lake-broadleaf-clusters.png)を保持。箏独奏は[音源台帳](../assets/sound/catalog.json)の `reeds`。木材と岩は既存の仕上げ材・景観素材を使用。 | [植生の形態と配置](lake/lake-hall-design.md#植生の形態と配置)、[樹木・低木・地被](../src/coast/world/lake/lakeVegetation.ts)、[卓上の有花枝](../src/coast/world/lake/lakeHallArrangement.ts) · [ワールドの編集先](worlds.md#湖畔の広間)。 |

商業アトリウムの新設施設では、木・布・紙の模様を [`atriumFrontMaterials.ts`](../src/coast/world/atrium/atriumFrontMaterials.ts)、植物の形状を [`atriumFrontGarden.ts`](../src/coast/world/atrium/atriumFrontGarden.ts) から生成します。調査資料の図版・写真・製品意匠は転写せず、出典と適用条件は [施設設計](atrium/sofa-facing-facility-design.md)に記録します。 大型カフェの低振幅の木・布・鉱物肌と独自メニューは [`atriumCafeInterior.ts`](../src/coast/world/atrium/atriumCafeInterior.ts) で生成し、既存の許諾済み石材と組み合わせます。寸法・UV周期・接触AO・生成条件は[大型カフェの設計](atrium/cafe-interior-design.md#詳細造作素材の製作仕様)を参照します。

### 画像・3Dモデルの再作成と音源の履歴

- 海岸の4つの GLB は `GLTFLoader` で読み込み、各モデルのメッシュ名と `MeshStandardMaterial` を実行時に参照します。`moss.glb` は `moss01`〜`moss06`、`shelf.glb` は `rockShelf`、`boulder.glb` は `rockBoulder`、`ferns.glb` は `fernA`〜`fernD` を持ちます。差し替え時も [`coastSceneryAssets.ts`](../src/coast/world/coastSceneryAssets.ts) にある名前を保ち、メートル単位、X/Z 中央、Y=0 の底面ピボットを使います。現在のファイルでは `EXT_texture_webp` が必須です。メタデータの `glTF-Transform v4.5.1` は確認できますが、編集可能なモデル原本、利用アプリ、変換コマンドはリポジトリにありません。元モデルとライセンスは景観素材のクレジットから確認してください。
- 石灰岩と積雲の画像は本プロジェクト向けに ImageGen で作成され、プロンプトは[景観素材のクレジット](../public/coast-materials/ATTRIBUTION.md)に残っています。生成モデルの版とシードは記録されていないため、同じ画像の再生成は保証できません。Poly Haven 由来の画像も完成 WebP のみがリポジトリにあり、元のテクスチャ一式や画像編集コマンドはありません。
- 旧音源の出典とライセンスは[浜](../public/coast-audio/ATTRIBUTION.md)、[展望台](../public/coast-overlook/ATTRIBUTION.md#環境音)、[住戸](../public/residence-audio/ATTRIBUTION.md)、[湖畔](../public/lake-audio/ATTRIBUTION.md)から追跡できます。旧版の録音、単音表、制作CLIを配布経路から外しました。

3Dモデルを差し替えるときは次の順で進めます。

1. [景観素材のクレジット](../public/coast-materials/ATTRIBUTION.md)から対象モデルの出典と利用条件を確認し、取得した元モデルを編集原本にします。現行GLBから元形状や編集レイヤーは復元できません。
2. 編集元からGLBを作り、現行の material map 参照、`EXT_texture_webp`、[`coastSceneryAssets.ts`](../src/coast/world/coastSceneryAssets.ts) が要求するメッシュ名と `MeshStandardMaterial`、メートル単位、X/Z中央とY=0の底面ピボットを保ちます。元の編集アプリと書き出しコマンドは不明です。`glTF-Transform v4.5.1` はファイル内のメタデータとして確認できます。新しい出力では使用ツール、版、設定、コマンドを記録します。
3. `public/coast-materials/scenery/<name>.glb` にステージします。
4. `npm run build` の後に `npm exec -- vite preview` を起動し、表示されたローカルURLの既定の海岸で形状と表面を目視確認します。`COAST_CHROME_CHANNEL=chrome npm run test:coast:browser` でもモデルを含む素材の読込と海岸の操作を確認します。自動試験は視覚的な一致までは保証しません。

### 標高・街路データの再生成

標高の入力 GeoTIFF と Census の ZIP はリポジトリにありません。出典、記録済みの標高取得範囲、道路アーカイブは[展望台の出典](../public/coast-overlook/ATTRIBUTION.md)を参照してください。標高は [USGS 3DEP ImageServer](https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer) の `exportImage` を使います。リクエスト方式と `bbox`、`size`、座標系、画素形式、補間、TIFF 圧縮などの引数は [Esri の REST API リファレンス](https://developers.arcgis.com/rest/services-reference/enterprise/export-image/)に記載されています。

再取得時は `bboxSR=4326`、`imageSR=4326`、`format=tiff`、`pixelType=F32`、`compression=None`、`interpolation=RSP_BilinearInterpolation`、`adjustAspectRatio=false`、`f=image` を指定します。寸法は広域 `641,513`、近景 `321,321` です。広域の元リクエスト範囲は上記クレジットに記録されています。近景の元リクエスト範囲は記録されていません。現行 `HILL` グリッドのヘッダーから求めた近似 pixel-edge 範囲は、広域 `-118.5499380,33.8511237,-118.0508620,34.2505403`、近景 `-118.3117920,34.1070380,-118.2890080,34.1298220` です。これらは出力から推定した範囲で、元の取得範囲を示す証拠ではありません。広域はヘッダー推定値とクレジット記載値で南北範囲が異なります。

ヘッダー推定範囲で行った取得・変換では、両グリッドの範囲は現行ファイルから 0.004 m 以内でしたが、標高値には最大 0.25 m の差があり、バイト列は一致しませんでした。元の GeoTIFF が保存されていないため、同じ出力の再生成は未確認です。取得範囲の食い違いが解消するまでは、生成物を直接上書きしないでください。

```sh
ASSET_STAGE="$(mktemp -d)"
USGS_EXPORT_URL='https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage'
export_image() {
  curl --get --fail --silent --show-error "$USGS_EXPORT_URL" \
    --data-urlencode "bbox=$1" \
    --data-urlencode "size=$2" \
    --data-urlencode 'bboxSR=4326' \
    --data-urlencode 'imageSR=4326' \
    --data-urlencode 'format=tiff' \
    --data-urlencode 'pixelType=F32' \
    --data-urlencode 'compression=None' \
    --data-urlencode 'interpolation=RSP_BilinearInterpolation' \
    --data-urlencode 'adjustAspectRatio=false' \
    --data-urlencode 'f=image' \
    --output "$3"
}

export_image '-118.5499380,33.8511237,-118.0508620,34.2505403' '641,513' "$ASSET_STAGE/overlook-regional.tif"
export_image '-118.3117920,34.1070380,-118.2890080,34.1298220' '321,321' "$ASSET_STAGE/overlook-nearby.tif"
python3 scripts/prepare-overlook-elevation.py "$ASSET_STAGE/overlook-regional.tif" "$ASSET_STAGE/overlook-nearby.tif" --output "$ASSET_STAGE/elevation-check"

# Download the credited archive into the temporary stage; it is not a repo input.
curl --location --fail --silent --show-error \
  'https://www2.census.gov/geo/tiger/TIGER2025/ROADS/tl_2025_06037_roads.zip' \
  --output "$ASSET_STAGE/tl_2025_06037_roads.zip"

# This tested optional environment uses Python 3.14.5, NumPy 2.4.6, and Pillow 13.0.0.
python3 --version
python3 -m venv "$ASSET_STAGE/venv"
"$ASSET_STAGE/venv/bin/python" -m pip install numpy==2.4.6 Pillow==13.0.0

# The city script writes beside its own scripts/ directory, so copy it into the stage.
mkdir -p "$ASSET_STAGE/scripts"
cp scripts/prepare-overlook-city.py "$ASSET_STAGE/scripts/"
"$ASSET_STAGE/venv/bin/python" "$ASSET_STAGE/scripts/prepare-overlook-city.py" "$ASSET_STAGE/tl_2025_06037_roads.zip"

# Compare staged outputs before copying any file into public/.
cmp public/coast-overlook/overlook-streets.webp "$ASSET_STAGE/public/coast-overlook/overlook-streets.webp"
gzip -dc public/coast-overlook/overlook-buildings.bin.gz > "$ASSET_STAGE/tracked-ovc1.bin"
gzip -dc "$ASSET_STAGE/public/coast-overlook/overlook-buildings.bin.gz" > "$ASSET_STAGE/rebuilt-ovc1.bin"
cmp "$ASSET_STAGE/tracked-ovc1.bin" "$ASSET_STAGE/rebuilt-ovc1.bin"
```

GeoTIFF の再生成出力を追跡中の HILL グリッドと照合するには、同じシェルで次を実行します。標準ライブラリだけで、magic・想定寸法・24-byte ヘッダーに対するファイルサイズを検査し、サンプル中心の四辺と 0.25 m 単位の標高差を表示します。

```sh
python3 - "$ASSET_STAGE/elevation-check" <<'PY'
from pathlib import Path
import struct
import sys

staged, tracked = Path(sys.argv[1]), Path("public/coast-overlook")
grids = {"overlook-elevation.bin": (641, 513), "overlook-detail.bin": (321, 321)}

def read_grid(path, shape):
    data = path.read_bytes()
    if len(data) < 24:
        raise ValueError(f"short HILL file: {path}")
    magic, width, height, west, north, dx, dz = struct.unpack_from("<4sHH4f", data)
    if magic != b"HILL" or (width, height) != shape or len(data) != 24 + width * height * 2:
        raise ValueError(f"invalid HILL header, shape, or size: {path}")
    heights = struct.unpack_from(f"<{width * height}h", data, 24)
    extent = (west, north, west + (width - 1) * dx, north - (height - 1) * dz)
    return extent, heights

for filename, shape in grids.items():
    old_extent, old = read_grid(tracked / filename, shape)
    new_extent, new = read_grid(staged / filename, shape)
    deltas = tuple(new_value - old_value for new_value, old_value in zip(new_extent, old_extent))
    height_deltas = tuple(abs(a - b) for a, b in zip(new, old))
    print(f"{filename}: sample-center west/north/east/south delta (m)={deltas}; ")
    print(f"  changed heights={sum(value != 0 for value in height_deltas)}/{len(old)}, max delta={max(height_deltas) * 0.25:.2f} m")
PY
```

標高変換は無圧縮・単一チャンネル Float32 GeoTIFF を読み、`overlook-elevation.bin` と `overlook-detail.bin` を出力します。`--output` で確認用ディレクトリを指定できます。街路変換は ZIP 内の対応する `.shp` と `.dbf` を読みます。出力先は `scripts/prepare-overlook-city.py` の場所から決まるため、確認用の一時ツリーにスクリプトをコピーして実行してください。両変換には Python 3 が必要で、街路変換には Pillow と NumPy も必要です。版を固定する依存ファイルはありません。

標高ファイルは `HILL` ヘッダー（24 bytes）に幅・高さ、座標原点、格子間隔を記録し、その後ろに行優先の符号付き16 bit・0.25 m 刻み標高を格納します。街路画像は RGB のマスクで、赤が開発範囲、緑が道路、青が幹線です。`overlook-buildings.bin.gz` を展開した `OVC1` データは、12-byte ヘッダーの後に8-byteの建物記録と6-byteの街灯記録を続けます。ランタイム側の形式チェックは [`overlookTerrain.ts`](../src/coast/world/overlook/overlookTerrain.ts) と [`overlookCity.ts`](../src/coast/world/overlook/overlookCity.ts) にあります。

街路の実行例では Python 3.14.5、NumPy 2.4.6、Pillow 13.0.0 で `overlook-streets.webp` がバイト単位で一致し、gzip 展開後の OVC1 ペイロードも 2,051,160 バイトで一致しました。gzip ファイル自体は一致しませんでした。この組み合わせは検証済みの環境であり、履歴に記録された必須版や固定済み依存ではありません。出力には固定シードが使われますが、gzip の圧縮結果まで同一とは限らないため、上記のように展開したペイロードを比較します。

## 設計図と現在の実装

| 資料 | 内容と位置づけ |
| --- | --- |
| [映画館の平面図](cinema/cinema-floor-plan.pdf) | 客席、スクリーン、出入口、主要寸法を示す7ページの設計資料。 |
| [映画館の光・音の設計](cinema/cinema-light-sound-design.pdf) | 投影光、室内反射、座席位置ごとの音響を扱う9ページの設計資料。 |
| [映画館の機器取付](cinema/cinema-speaker-mounts.md)と[還気口の断面](cinema/cinema-ventilation.md) | 原稿未追跡の既存PDFを再作図せず、変更した機器・開口・支持の現行仕様を補います。各ページから同じランタイム定義を読むSVG生成コマンドをたどれます。 |
| [70階住戸の設計仕様](residence/residence-70f-design.md) と [図面](residence/residence-70f-drawings.pdf) | 現行住戸の設計正本。図面は平面、眺望断面、街区、茶室と書斎の詳細を収めた4ページです。 |
| [50階住戸の設計案](residence/residence-50f-design.md) と [図面](residence/residence-50f-drawings.pdf) | 過去の設計記録です。現在の住戸実装の正本ではありません。 |

これらの PDF は設計参照資料です。映画館の室内は [`cinemaLayout.ts`](../src/coast/world/cinema/cinemaLayout.ts)・[`cinemaAuditorium.ts`](../src/coast/world/cinema/cinemaAuditorium.ts) が生成し、仕上げ画像も [`cinemaFinishes.ts`](../src/coast/world/cinema/cinemaFinishes.ts) がコードから作ります。住戸の現在の寸法と室配置は `residencePlan.ts` にあります。映画館PDFの生成メタデータには Creator `HeadlessChrome/157`・Producer `Skia/PDF m157` が記録されていますが、編集用の原稿・書き出しコマンドは追跡されていません。住戸図面も元の作図原稿は未追跡ですが、改訂前PDFと入力ハッシュを保存し、共通設計データに基づくベクトル改訂を再現できます。[住戸図面の入力・座標・再生成手順](residence/source/README.md)を参照してください。訪問者向けの画面キャプチャは[ワールドギャラリー](gallery/README.md)に掲載しています。[撮影条件と再取得](gallery/capture.md)には撮影版・原寸・変換方法を記録します。回帰検証用の撮影の入口は[検証手順](verification.md)にあります。

## コード依存のライセンス同梱

共通描画と形状生成で使用するThree.js 0.184.0のMIT本文は、[ソフトウェア表示](../public/licenses/ATTRIBUTION.md)とともに `public/licenses/` に保持します。[再生成](../scripts/prepare-cinema-code-licenses.mjs)ではロック済みのpackage versionと原文を確認し、Viteが配布先の `dist/licenses/` へ同じbytesを同梱することを確認します。照明shaderの独自記述と既存Three由来の処理を区別し、資料の公開を特許許諾や無侵害の保証として扱いません。

## 差し替え後の確認

`public/` の既存パスを変えずに素材を差し替え、まず `npm run build` で配布用の読込を確認します。開発サーバーは `npm run dev` で起動します。既定 URL で海岸、`?world=overlook` で展望台、`?world=residence` で現行住戸、`?world=cinema` で映画館を開けます。

- 海岸、展望台、共有都市を含む変更: `COAST_CHROME_CHANNEL=chrome npm run test:coast:browser`
- 住戸の変更: `COAST_CHROME_CHANNEL=chrome npm run test:residence:browser`
- 映画館の変更: `COAST_CHROME_CHANNEL=chrome npm run test:cinema:browser`
- 仮想モニターの映像・配置・音声を変えた場合: `COAST_CHROME_CHANNEL=chrome npm run test:monitor:browser`
- 文書だけの変更: `npm run validate:harness`

ブラウザ試験の準備と検証範囲は[検証手順](verification.md)を参照してください。自動試験は読込失敗や操作・音響経路を検出しますが、素材の見た目や音の適合までは証明しません。外観を変えた場合は視点、昼夜、描画品質をそろえた画像を比較し、音を変えた場合は同じ場所と音量で聴いて記録してください。

# 箏実録音の候補比較と採用条件

> 旧方式の研究記録です。本文の配布版、測定値、制作コマンドは[当時の版](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/docs/lake/koto-sample-selection.md)に対応します。現行の独奏は[Soundの配布台帳](../../assets/sound/catalog.json)の `reeds` です。

本書は[Issue #275](https://github.com/stillshore-chirp/lumen-pilgrimage/issues/275)の実録音探索、候補ごとの事実と不確実性、加工・配布の判断を記録します。旧制作の経緯を示す資料です。現行の恒久ルールは[ゲーム音源の制作基準](../assets.md#ゲーム音源の制作基準)、ファイル単位の記録は[音声台帳](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/sample-manifest.json)、配布条件は[音声クレジット](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/ATTRIBUTION.md)を参照してください。

## 今回の要件と判定範囲

新規外部音声は、CC0 1.0の明示と、制作元・録音・実演・楽曲・第三者権利・倫理について合理的な確認ができるものに限ります。十三弦箏の単音実録音を最優先とし、既存の独自39秒曲、物理合成の研究開発、音色・演奏・空間の品質評価を継続します。この案件限定のCC0条件を、他案件の全ライセンスの禁止や既存素材の撤去へ拡張しません。

「箏の実録音候補」「十三弦と確認できた録音」「加工して配布する単音」「人間が合格と評価した音源」は別の状態です。圧縮プレビューや混ざった音を取得できたというだけで、十三弦単音の採用や最終音質を合格にしません。

## 原典と適用

2026年11月27日に以下の本文を確認しました。書誌・検索結果だけでなく、採用判断に必要な表示と対象範囲を読みます。Exa Searchで公式配布・CC0録音・単音素材・本人の録音説明を探索し、検索結果は候補抽出に使いました。繰り返し現れた転載を別の権利根拠として数えません。

| 一次資料・参照箇所 | 確認した内容と今回への適用 |
| --- | --- |
| [CC0 1.0 Legal Code](https://creativecommons.org/publicdomain/zero/1.0/legalcode) Statement of Purpose、§1–4 | 適用主体の著作権・関連権の放棄と代替ライセンス、商標・特許の除外、保証なし、他者の権利確認責任。CC0表示を録音・実演・楽曲の全権利保証にしない。 |
| [CC0 FAQ](https://wiki.creativecommons.org/CC0_FAQ) neighboring rights、全権利消滅、attribution、利用者の権利確認 | 録音の権利と別の作曲者等の権利は分かれる。人格権等の放棄には地域による限界がある。表示義務の有無と倫理上の希望は分ける。 |
| [Freesound Terms](https://freesound.org/help/tos_web/) Intellectual property rights in the Interactive Services And User Content / Outbound | 音声と関連メタデータは、個別音声について投稿者が選んだCCライセンスで配布される。一般のサイト構成等を同じ条件と扱わない。 |
| [Freesound FAQ](https://freesound.org/help/faq/) licenses、download | 個別ライセンスを守る必要があり、不適法な投稿の可能性もある。通常の原ファイルダウンロードにはログインが必要。認証が必要な原WAVを匿名で得たと扱わない。 |
| [RutgerMullerプロフィール](https://freesound.org/people/RutgerMuller/) と[公式bio](https://www.rutgermuller.nl) | 本人はFreesoundへCC0録音を公開すると説明し、加工利用を歓迎する。無加工素材の商用素材集等への再配布を控える希望と、共同制作に見える表示を避ける希望を配布設計へ反映する。 |

この確認は法的安全の絶対保証ではありません。本人による説明と矛盾がないことを合理的な根拠にし、未確認の役割・音・権利まで確認済みとしません。

## 候補比較

| 候補・原出典 | 確認できたこと | 不採用理由・残る条件 |
| --- | --- | --- |
| [RutgerMuller Session 2](https://freesound.org/people/RutgerMuller/sounds/365215/) / [Session 3](https://freesound.org/people/RutgerMuller/sounds/365242/) | 個別HTMLがCC0 1.0へリンク。本人の即興演奏・収録状況を説明し、公式プロフィールもCC0公開を裏付ける。公式の圧縮プレビューを部分取得できた。 | **初回5単音と追加240 Hz cutを採用**。同じ2出典から有限時間処理した4根を今回配送へ使用。終了合意は音質合格ではなく、弦数・収録層・人間の混入確認の未確認を保持。 |
| [yukinisuzume公式](https://yukinisuzume.seesaa.net/) 2007年7月24日・2009年8月1日 | 十三本の弦、十二平均律、一音一サンプル、本人の演奏・サンプリングという説明。 | **今回不採用**。公式は独自の利用条件でありCC0明示がない。転載のCC BY表示をCC0へ読み替えず、音声未取得。 |
| [Unreal Instruments: Koto](https://sfzinstruments.github.io/folk/koto/) | 十三弦KOTO、48 kHz FLACの案内。 | **今回不採用**。索引のライセンスはCustom。CC0の確認なし、音声未取得。 |
| [World Strings, Real Recordings](https://lilambdcrossing.itch.io/world-strings-real-recordings) | 原出典を追える複数ライセンスの素材集。 | **今回不採用**。箏はTorsodogのCC BY 3.0であり、ほかの素材に対するCC0表示は箏に及ばない。音声未取得。 |
| [zacate: The Koto](https://freesound.org/people/zacate/sounds/714936/) | CC0表示のあるMP3曲。 | **不採用**。録音者・演奏者・曲の出典を本人説明から追えない。表示だけで権利連鎖を確定せず、音声未取得。 |
| [spt3125: kayageum1](https://freesound.org/people/spt3125/packs/1534/) | 単音・音高・マイクの具体的説明がある。 | **対象外**。説明は23弦kayageum。検索タグのkotoを根拠に十三弦箏として採らない。音声未取得。 |
| [128 CC0 Synth Oscillators](https://musical-artifacts.com/artifacts/5952) / [Lapsy Koto](https://opengameart.org/content/lapsy-koto) | 前者は合成オシレーター集、後者はCC0楽曲とMIDI。 | **今回不採用**。実録音の十三弦単音として制作元・奏法を確認できない。音声未取得。 |
| [VCSL公式の楽器一覧](https://versilian-studios.com/vcsl/) / [Zithersの現行tree](https://github.com/sgossner/VCSL/tree/master/Chordophones/Zithers) | 追加探索時のmaster `c1ea7bcc`、公開主体Versilian Studios LLC、LICENSEはCC0 1.0。Dan Tranh Normalに48 WAV、ほかにPsaltery等がある。 | **箏の実録候補としては対象外**。Dan Tranh・Psalteryを十三弦箏と表示しない。音声未取得でrate/bit・音質も未確認。 |
| [Vanyamba: Analog Koto](https://freesound.org/people/Vanyamba/sounds/528744/) | WAV 44.1 kHz/16-bit/stereo、本人の説明はanalog synth。 | **実箏の録音候補として不採用**。名称だけで実録としない。権利条件を確定する前の音源種別による除外、音声未取得。 |
| [LakorpSound: koto-noise](https://freesound.org/people/LakorpSound/sounds/727162/) | WAV 48 kHz/24-bit/3.75秒の案内。本文から録音・演奏主体や単音性を追えない。 | **採用しない**。名称・録音形式だけで実箏の種類、権利連鎖、音色の一貫性を認定できない。音声未取得。 |

この探索で、十三弦と明示されたCC0単音集は確認できませんでした。存在しないとは断定しません。取得できるCC0箏候補の具体的な品質を調べ、適合しなければ物理方式を継続します。判断しにくい候補を所有者承認待ちに移して採用根拠を置き換えません。

追加探索は所有者の初回・限定試作の音色不適合を受け、同じ2026-11-27に行いました。既存素材の権利上の採用根拠と、完成音質を満たすかの判断を分けます。現在の短い圧縮録音、少ない音高、強弱層の不足を、CC0であることや形式上の高い配布bit数で解消したとは扱いません。実聴の未達と次の設計判断は[音源設計](koto-instrument-design.md#所有者による初回試聴と再設計の判断)を参照します。

## 取得できた音と同一性

Session 2/3のページは、原WAVのボタンにログインが必要と表示する一方、Share url用のHTML属性 `data-static-file-url` に公式CDNのhq MP3を公開しています。公開URLの音声を研究用ステージへ取得し、ログイン・アカウント作成・認証回避・非公開URLの推測を行っていません。これらは96 kHz・24-bit原WAVではありません。

公開CDNの転送が遅いため、取得は40秒・先頭2,000,000 bytesのRange要求で区切りました。両方ともcurl exit 28で終了し、得られた先頭部分だけを保存しました。MP3ヘッダーの全曲時間を取得済みの長さと見なさず、実際にデコードできたフレーム数で扱います。ファイルが途切れる末尾を音の自然な減衰や消音の証拠に使いません。

| 台帳ID | 取得MP3のbytes / SHA-256 | 実デコード結果 |
| --- | --- | --- |
| `freesound-365215` | 1,802,240 / `5c9f8925cee5618525d3dbc2a70e8bab956b3de55b9fc79dd52adcebf2e2cce1` | 48 kHz・stereo PCM16、3,653,039 frames、76.104979秒、FFmpeg exit 0。 |
| `freesound-365242` | 1,724,416 / `c59278af17194f544c1f2a364ffeadccad22a36c8af356b7215478266396c984` | 48 kHz・stereo PCM16、3,566,639 frames、74.304979秒、FFmpeg exit 0。 |

確認時刻、元ページの表示とhash、取得URL、デコードhash、ツール版は[台帳](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/sample-manifest.json)を正本とします。取得した元プレビューと全即興録音は公開・配布ツリーに含めません。部分取得の再実行では通信速度によりbytesが変わり得るため、同じhashになるとは保証しません。

厳密な同一prefixを再取得する確認は、Session 2が通信切断（curl exit 56・0 bytes）、Session 3が時間切れ（exit 28・188,416 bytes）で未達でした。元取得物は保全し、成功した再ダウンロードと記録しません。一方、保持したdecode入力のSHA-256を固定した[単音加工の再生成](koto-sample-processing.md#編集元と再現)では、5 WAVとbankがバイト単位で一致しました。取得の再現と同じ入力からの加工再現を区別します。続行する担当者は出典の条件を再照合し、新しい取得物のhashと加工範囲を記録します。

## 五単音の権利・倫理判定

以下の5区間は、加工単音の公開リポジトリ同梱、独自曲の生成、物理方式と組み合わせた暫定的な技術利用に採用可と判断します。個別CC0 1.0と本人の自己即興・録音公開の説明を根拠にし、短い音だから権利確認が不要という判断はしません。元録音のフレーズ・発音順・即興の間合いは転用しません。

採用対象は `low-151`、`mid-319`、`mid-452`、`high-640`、`high-792` の5単音です。出典の秒・フレーム範囲、推定基音、長さ、チャンネル、フェードと共通gainは[加工正本](koto-sample-processing.md#編集元と再現)と[同梱bank](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/samples/bank.json)を参照します。出力5 WAVのhash・bytes・フレーム数・48 kHz mono PCM16を実ファイルで照合済みで、合計3.093秒・297,148 bytesです。原録音全体を無加工で再配布せず、本作の加工・再生成に必要な入力として同梱します。

元ページに既成曲や第三者音源からの切出しを示す記述はなく、本人は加工・リミックスを歓迎しています。単音を調音して独自曲に配置する利用と、3,500 Hz以上のアタックを短時間利用して物理合成へつなぐ加工は、この制作意図に整合すると判断します。作者が推薦・参加・共同制作したという表示は付けません。5単音そのものを独立した商品用素材集として売る利用は今回の対象にしません。

単音候補の自動screenは、直前の静かな区間、推定発音位置、初期73–253 msの基音周辺の倍音energy比98.46–99.91%を利用しています。これは発音・倍音構造に関する補助情報であり、声・他音楽・第三者実演が存在しない証明ではありません。人間による混入確認・聴感評価は未実施です。一次出典と自動screenに矛盾する具体的兆候は現時点で確認していませんが、後に第三者音・特徴的なフレーズ等の混入が分かったcutは不採用へ戻し、依存する生成音を更新します。

初回5根による純サンプル方式は、押し手を含む最大調音幅±5半音の範囲に限り、A3・B♭3を含む全39秒曲を成立済みとはしませんでした。初回hybridは録音の高域attackを約75–145 msで物理方式へ渡す比較履歴です。追加240 Hzを含む現在の4根方式とは区別します。人間が自然な箏と評価したこと、十三弦の実録音と確認したこと、原WAVを取得したことはいずれも意味しません。[台帳](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/sample-manifest.json)の `adopted` は、この権利・倫理と加工単音の同梱の判定です。5 WAVと共有bank、加工・比較・演奏コードを実ファイルへ対応付けています。同梱生成曲も、次節の出力と元出典IDへ登録しています。

## 追加240 Hzと現在の配送

追加の `low-240` は確認済み365242の38.769–39.580秒、channel 0、元decode SHA `133eff375b227d0d2480bec544cbaa535994adf8cbeb5708235d8c73c5c47430` からの切出しです。0.811秒、DC除去・0.5 ms開始fade・55 ms終端fade・初回bankと共通のgainを含み、[原6根bank](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/samples/recorded-bank.json)へ元フレームと加工値を残します。新規の録音者や出典は採用していません。

最大peakが約481 Hzでも、240/720/1200 Hzの系列と周期が240 Hz rootを支持したため、この根を使用します。これらは音高screenであり、単一弦、第三者音の不存在、実物十三弦、録音者の権利を追加で証明するものではありません。権利・倫理は同じ原出典のCC0と本人の自己即興・加工希望の根拠を再利用します。

現在は240/452/638/792 Hzの4根を使います。[処理bank](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/samples/sustain/bank.json)は、240のtailの要求1.175倍、452/638の要求3倍を上限とした有限atempo処理、792の時間伸長なし、各実出力長・hashを区別して記録します。有限時間加工は録音されなかった自然な余韻の回復ではありません。[相対励振FIR](../../src/coast/world/lake/kotoExcitationColor.ts)は仮定したτ–velocity関係による自作補正で、実測velocity層や同定body IRではありません。FFmpegはオフライン処理ツールだけに使用し、GPL buildの実行ファイルやライブラリを配布せず、CC0原録音とは別に版・hash・commandを台帳へ記録します。

[同梱39秒曲](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/koto-performance.wav)は `sample-sustain-color` / 48 kHz・mono・24-bit PCMです。[生成記録](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/production.json)の元出典ID、入力hash、全48発音、相対FIR44発音、fallbackなしを実配布hashへ対応付けます。原即興のフレーズや音列は転用せず、[独自の演奏入力](../../src/coast/world/lake/kotoPerformance.ts)を使います。初回hybridと当時の入力・生成記録は[履歴](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/history/hybrid96-production.json)へ残し、現在の採用と混同しません。

所有者は今回の改良turnをここで区切り配送することを指示しました。これは最終の自然さ・一つの箏としての音色が人間に合格と評価された記録ではありません。以前のhybrid等への否定的な音色評価は保持します。十三弦の個体、録音強弱層、収音条件の同一性、人間による第三者混入確認は未確認であり、終了合意を理由に確認済みへ変更しません。詳細な配布・加工対応は[クレジット](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/ATTRIBUTION.md)と[台帳](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/assets/lake-audio/sample-manifest.json)を参照します。

## 加工・配布・使用の設計

上記の権利・倫理判定に加え、次の条件を満たした加工物を実際の配布・利用へ対応付けます。技術上の採用と人間の最終音質合格は別に判定します。

1. 振幅包絡とスペクトルで、立ち上がり前後・持続・減衰が他の弦や雑音に埋もれない候補を選びます。単音と判断できない区間、特徴的な即興フレーズ、会話等の第三者音は採りません。
2. 出典時刻、入力hash、切出し長、音高・許容調音幅、フィルター・正規化・前後フェード、チャンネル処理、再サンプリングと出力形式を記録します。圧縮や収録条件に由来する制約を消したと断定しません。
3. 同じ音量・音域・奏法条件で物理合成、実録音利用、ハイブリッドを実レンダーし、立ち上がり、倍音と減衰、押し手・消音、重なり、変調・ループ・空間処理、性能を比較します。音量を大きくした効果を音質向上と取り違えません。
4. 配布するのは有用性を確認した加工物と、それを用いた独自演奏です。無加工の即興録音を素材集として丸ごと同梱せず、実使用に必要な範囲にします。作者の推薦や共同制作に見える表現を付けません。
5. 採用したファイルを `distribution`、使用コードを `usage`、加工・検証を各該当欄へ反映し、[クレジット](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/d500c4a7f5749f21dbd24b797500ef9c9e0ecd71/public/lake-audio/ATTRIBUTION.md)を更新します。人間の聴感未実施、弦数未確認、使えない奏法や音域は保持します。外部音声を使っても、全研究・制作・検証の受け入れ条件は省略しません。

## 残る確認

十三弦の明示、単音ごとの混入・音域・爪と指・減衰・圧縮への適合、人間の自然さ評価が未確定です。本人の記述から実演の主体と録音公開の意思は追えますが、録音時の全員・権利の完全な連鎖を独立に立証したものではありません。合理的な調査・切出し評価で解消できない権利・倫理懸念、または品質不適合がある区間は採用しません。

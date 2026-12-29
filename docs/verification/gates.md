# 変更影響と配布ビルド

[検証の入口と選択表](../verification.md#ゲートの選び方)

## 変更影響によるゲート選択

担当交代時は[検証記録からの引き継ぎ](../agent-harness.md#検証記録からの引き継ぎ)で、同一実行の計画・結果・ログを成果番号と照合します。

`artifacts/ci/summary.md` は選択理由の抜粋です。`plan.json` の各ゲートの `traces` には、変更入力ごとに起点 `root` と到達経路 `edges` を一つ記録します。型だけの参照は `type`、静的・動的読込は `runtime`・`dynamic`、素材や台帳は `asset`・`url`・`read`・`manifest`・`loader` です。辺ごとに実行版 `current` または比較元 `previous` を示します。両版を合わせた影響判定なので、単一の版でそのまま実行された履歴とは限りません。明示登録は `declared`、全検査への切替は `fallbackReasons` で確認します。

撮影リスト、ギャラリー台帳、登録済みGIFは `validate:harness` で画像の存在・ハッシュ、撮影条件・枚数とGIFの基本構造を照合します。実行側からの参照は別に追跡します。未知のJSON・GIF・制作ツールを拡張子だけで除外しません。

操作台帳の生成器、旧版と現行の入力、台帳本体では最初に `catalog` を実行します。`GENERATED_CATALOG_STALE` なら `artifacts/ci/catalog.log` で入力と操作IDの追加・変更・消失を分けて調べ、定義・登録の不足を直します。`npm run generate:interaction-catalog` で更新して差分を確認し、再検査してください。CIは書き換えません。`npm run test:coast` と `npm run check` も台帳を先に検査し、後続は重複しない `test:coast:unit` を使います。

通常の検証と全検査は目的を分けます。変更のないワールドの試験を、別のワールドを改修したというだけで実行しません。[選択器](../../scripts/ci-impact.mjs)は単体試験・ブラウザーのconsumerから静的import、型依存、literal URLやsource読込みを追い、比較元の旧版と実際の実行treeの依存を合わせます。PRのmergeによってmain側に増えたconsumerも含め、topic headだけのgraphへ限定しません。JSON内の音声入力hash、生成bank/WAV、配布音源、共通音声素材などimportに現れない入力は、理由付きの宣言で補います。単なるディレクトリ名だけを影響判定に使いません。ブラウザーsuiteの名前だけで対象を決めず、海岸試験の住戸/映画館の足音、モニター試験の住戸照明・Quest操作など、そのsuiteが実際に開いて検証するsceneもconsumerとして保持します。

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
| アプリのTS・CSS、独立HTML入口 | テスト側からしか参照されない場合も型検査を含むbuildを選ぶ。所有先・利用元とも不明なら全検査を維持する |
| 箏のオフライン物理モデルだけ | 共通の型/buildと箏の数値・音源入力の検査。変更していない他ワールドやbrowserは選ばない |
| 同梱箏WAV・音声bank・権利台帳 | 実ファイル/台帳/音源の整合、必要な湖畔・比較画面consumer。WAVの実出力をmock fetchだけで合格にしない |
| 共通の音声出力・操作/XR | その入力に依存する複数ワールド/モニターを選ぶ。共有入力の変更である根拠を残す |
| 文書だけ、リンク先の削除/改名 | harness。文書の本文が変わらなくても消失する参照先を検査。アプリやbrowserの合格とは記録しない |
| オフライン図面の生成・改訂入力 | `scripts/draw-cinema-speaker-mounts.mjs`、`scripts/revise-residence-drawings.py`、`docs/residence/source/residence-70f-revisions.json` はharness。再生成一致・可読性・実装との整合は各図面の手順で別に確認する |
| 同梱ソフトウェア通知 | `scripts/prepare-cinema-code-licenses.mjs` と既知のThree.js 0.184.0通知3ファイルはbuildとharness。実import/URL・試験consumerも加算し、同梱後の通知・記録の版/バイト/hashを別途照合する |
| build/依存/CIの設定、未知の実行入力、履歴不足、構文解析不能 | 理由付きの全標準gate。browser計画も保持し、未実行を合格にしない |

図面と通知の宣言は[選択器](../../scripts/ci-impact.mjs)のexact pathに限定します。未登録の生成処理・改訂JSON・別版通知は理由付き全検査です。選択やgate成功だけで、再生成一致や権利条件への適合を保証しません。

操作台帳のinvariant生成と、constructorを呼ばず実メソッドを検査するUI単体試験は、実際に読むソースモジュールと推移的なコード・JSONを入力にします。CSSをstubする生成器とワールドを作らない単体試験が取得しない音源・画像の宣言を、再生consumerとして扱いません。この境界は選択器で明示した読込み元と対象へ限定します。通常のruntime・browser consumer、明示的な素材読込み、旧版の依存は保持し、コード変更と未使用WAVの変更を分ける回帰で確認します。

[実行器](../../scripts/check-affected.mjs)は固定したコマンド配列をshellなしで実行します。選択ゼロでは子processを起動せず、未選択を「非対象」、選択したが未実行のものを「未検証」とします。先行gateが失敗すると以後を止め、非ゼロ終了・signal・起動失敗・例外はCIの失敗です。成功した検査数で失敗を上書きしません。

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
- [XRのCPU fixture](../../scripts/monitor-xr.test.mjs)は、installed Threeの実WebXRManagerでbase/projection layerの生成引数、倍率1の開始前指定、初期化中・表示中の倍率変更拒否、両品質の最小foveation要求0の反映と再入場、古いbindingと未対応layerのfallbackを確認します。frame callbackやGPU描画は実行しません。Threeの `getFoveation()` はlayerが未対応でも要求値を返すため、その値だけを実適用や周辺の精細さの証拠にしません。実表示・負荷と物理HMDの知覚は、それぞれの直接確認へ分けます。
- `XR-QUALITY-22` は実アプリの品質操作から模擬XRのbase/projection layerを切り替え、倍率1、両品質のfoveation要求0、session/layerと描画寸法の維持、再入場と実WebGL描画の継続を確認します。模擬layerのsetterは設定値を記録するだけで、実際の周辺解像度を変えません。アプリの要求値、対応layerからの読戻し、物理HMDの画素・知覚・負荷を分け、設定値だけを実適用の証明には使いません。このfixtureではfoveation変更による実機GPU負荷の増減は測定できません。
- `npm run test:cinema` は客席数と通路、着地点、幕の光量・室内反射、音の経路と残響、PCM入力とスピーカーへの配線を検証します。
- `npm run test:residence` は寝室3室・茶室・書斎への経路、室内家具の通過、窓・引戸・手すりの歩行判定、音源の距離・壁・戸による減衰を検証します。軽量・高品質の昼夜で街区と共有都市の描画形状を調べ、住戸の脇を通る幹線の舗装、外周の先での交差点への接続、車道や通りの先の見通しへの建物・基壇の張り出しを確認します。
- `npm run test:atrium` は曲階段と回廊の支持面、上階への接続、境界、場所による環境音の反射と遮蔽を検証します。ソファ正面の施設では、実際に生成したガラスの表裏、奥壁、床裏、支持柱と空いた通路も検査します。
- `npm run test:lake` は広間から両窓辺・背面への支持面、窓と外周の歩行境界、低卓の位置を通過できることを検証します。石環は外周の半径を上弧と下弧で照合します。音響は固定ガラスと換気ルーバーの経路、畳・板床の判定を検証します。

## 配布ビルドの確認

`dist/` のローカル確認には、ビルド後に `npm exec -- vite preview` を使います。

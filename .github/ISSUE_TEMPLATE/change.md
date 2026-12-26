---
name: 変更・不具合
about: 景観・音響・操作などの変更や不具合を記録する
---

## 依頼と着手理由

- 依頼:
- なぜ今扱うか:
- 関連する既存Issue:

## 現状と根拠

- 現状・利用者への影響:
- 確認した事実と出典:
- 仮説と確認方法:

## 関連分野と調査・設計

[必須の専門工程](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#専門分野の業務工程)に従い、詳細は設計正本へ記録して参照する。該当しない分野・工程は、要求と変更影響に基づく理由を示す。

- 関連分野と相互作用、生成・構造から最終体験までの対象工程:
- 既存調査の正本・原典と参照箇所、今回への適合確認、追加調査が必要な不確実性:
- 要求→原典・適用条件→原理/モデル/仮定→設計値・制作方法→実装/制作物→検証を追跡する正本:
- 外部素材・技術の候補比較、予定する利用・改変・配布と権利条件の照合先（対象がない場合は理由）:
- 制作音源の変更では、[OpenAI Sound の制作基準](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/assets.md#ゲーム音源の制作基準)に対応する生成・編集と配布の台帳、権利・倫理、実出力の比較と未確認事項を記録する。

### 参考画像・ワールド制作の工程証拠

適用範囲（参考画像の有無、新設/大幅改修または影響する既存構造、非該当の理由）を示す。各欄は設計正本へ参照し、証拠の版・確認範囲・未達・次の判定を対応付ける。着手時の予定と実施済みを分け、制作前の証拠を後続の進行条件にする。

- [制作担当による比較と是正](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#制作担当による比較と是正)　到着から再訪までの体験、通常操作で守る見え方と動き、想定する欠陥と検出方法の参照先
- [原画像とプレイ画面の照合](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#原画像とプレイ画面の照合)　画像ごとの用途・合意した変更、通常操作での撮影手順、全景と各必須項目の許容範囲・差し戻し例・初回判定段階を定めた正本
- [画像解析](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#参考画像の段階的解析)：原資料ID/原寸、全体・重複グリッド・対象別の観察と再統合、事実/推定/仮定の対応先:
- [全域先行設計](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#ワールド全域の先行設計)：用途・移動/視界の包絡、平面/断面・支持/接続・画像外・時間/環境・最適化の設計先:
- [粗い3Dと設計レビュー](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#粗い3dモデルと独立設計レビュー)：動くモデルの版と実巡回結果、独立設計レビューの対象版・指摘・是正、詳細制作への可否:
- [候補・最終検証](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#制作候補と最終版の全方向検証)：対応視点と局所比較、全方向/端部/連続経路/状態変化/性能の実結果、設計差し戻しと再判定:

## 期待する成果と対応範囲

- 期待する成果:
- 対象範囲・対象外:
- 実装者の判断・理由:
- 内部改善の場合、担当者の期待成果と維持する利用者の挙動:

## 所有者の運用確認（開発受け入れ対象外）

[実機確認の分類](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#実機確認と開発受け入れの分離)に従い、物理HMD/入力機器・所有者のPC/GPU等で行う項目を受け入れと進捗計算から分ける。実機の実施・返答待ちだけでReady・マージ・closeを止めない。開発側で実行できる検証と既知不具合の修正は別に完了させる。

- 対象版・機器/環境、項目と手順の参照（なければ非該当）:
- 実施状況・結果・未確認と観測限界（未実施を合格にしない）:
- 既存の受け入れから移した場合、旧条件・分類変更の理由/影響と開発側の完了根拠:

## リスクと未確認

- リスク:
- 未確認事項:

<!-- 不具合は再現条件と実際・期待する挙動を記す。途中で判断や範囲を変えた場合は、理由と影響をコメントに残し、本文の範囲と受け入れ条件を更新する。 -->

## [実画面の比較](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/agent-harness.md#視覚的な検証結果の掲載)

- 視覚的な変更は実画面を埋め込み、対象版・条件・差を併記。動きは短い動画や軽量なGIFで示す。検証後にPRと両方を更新。

## 受け入れ条件と確認方法

- [ ] 要求に対応する条件・確認方法・期待結果:

制作前に条件ごとの入力・環境・評価方法・判定基準を定め、[検証ガイド](https://github.com/stillshore-chirp/lumen-pilgrimage/blob/main/docs/verification.md)へ接続する。科学的妥当性・知覚品質・機能・性能・権利・保守性など、対象に必要な軸を含める。

| 条件 | 入力・環境・評価方法と判定基準 | 設計・根拠の参照 | 未解決事項・次の対応 |
| --- | --- | --- | --- |
| | | | |

<!-- チェックだけでは合格にしない。実施後は実際の成果物・検証結果を参照し、未実施の必須項目を保持する。条件変更は結果に合わせて独断で引き下げず、理由と影響・合意を記録する。 -->

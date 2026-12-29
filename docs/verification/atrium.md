# 商業アトリウムの回帰試験

[検証の入口と選択表](../verification.md#ゲートの選び方)

商業アトリウムでは `npm run test:atrium` で上下に重なる床、曲階段の昇降、手すりの境界、歩行面と音の伝搬を確認します。ビルド後に `COAST_CHROME_CHANNEL=chromium npm run test:atrium:browser` を実行すると、通常画面での開始姿勢、移動、照明操作を確認できます。`ATRIUM_SCREENSHOTS` に保存先を指定すると確認用の画像を残せます。写真と照合するときは正面通路・昼・既定照明・視野角42°を使い、ソファと上階からも店先や吹抜けを確認します。ヘッドセット固有のフレーム時間と耳元の聴感は、所有者の運用確認として別記録にし、開発受け入れの待ちにしません。開発側の描画・音の直接出力評価は別に実施します。

ソファ正面を変更するときは `ATRIUM_OUTPUT=/absolute/output/path npm run capture:atrium:facility` で座位正面・左右、原画方向、上階の5視点を保存します。2944×1648、DPR1、縦FOV42°、各初期pitch、アニメーション時刻を固定し、実際の投影行列とカメラ位置を `atrium-views.json` に記録します。比較には同条件の原本を使います。`ATRIUM_CAPTURE_MODE=audit` は時刻を進め、通常歩行で庭前の低い姿勢/立位、店舗斜視、上階端と振り返りの6視点へ移動します。`ATRIUM_TIME=day|night`、`ATRIUM_QUALITY=high|default`、`ATRIUM_LIGHTING=default|on|off` を指定できます。

今回取得した画像・描画量・検証結果は[ソファ正面の比較・検証記録](../atrium/sofa-facing-facility-verification.md)にまとめています。

追加の施設ブラウザー検査はガラス越しの受光面の点消灯差と、通常歩行・ジャンプ・模擬XR両眼で庭前の同じ境界に停止することを確認します。透過材や接地の自然さは近接画像を目視し、画素差や単体テストだけで美観を合格にしません。模擬XRは実機のフレーム時間や聴感の実証とは分けます。

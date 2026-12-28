# Lumen Pilgrimage

Lumen Pilgrimage は、景色の中を歩き、気に入った場所で過ごすブラウザー向けの景観探索プロトタイプです。自然の散策路、街を望む展望台や住戸、映画館、商業アトリウム、湖畔の広間、星渦の大広間、水都・霞ノ宮を巡ります。

昼夜、照明、環境音を切り替えながら探索できます。仮想モニターには端末の画面共有を表示できます。Three.js と TypeScript で開発し、開発サーバーとプレビューに Vite を使います。

## 過ごせる空間

各12秒の映像をここで再生できます。音を聴くにはミュートを解除してください。**写真**で各地の案内を、**MP4**で動画だけを開けます。

<table>
<tr>
<td width="50%" valign="top">

**[入り江と山道](docs/gallery/coast.md)**

<sub>

https://github.com/user-attachments/assets/1f57554b-6790-4209-b4f7-24e33790c3d9

</sub>

波打ち際から入り江の滝を望み、浜から稜線へ続く山道を歩けます。

[写真](docs/gallery/coast.md) · [MP4](https://github.com/user-attachments/assets/1f57554b-6790-4209-b4f7-24e33790c3d9)

</td>
<td width="50%" valign="top">

**[映画館シアター](docs/gallery/cinema.md)**

<sub>

https://github.com/user-attachments/assets/2dfca94b-3fa9-430b-88f0-7f91cb128e74

</sub>

空調の音が響く客席を巡り、大きなスクリーンの前で席を選べます。

[写真](docs/gallery/cinema.md) · [MP4](https://github.com/user-attachments/assets/2dfca94b-3fa9-430b-88f0-7f91cb128e74)

</td>
</tr>
<tr>
<td width="50%" valign="top">

**[丘陵展望台](docs/gallery/overlook.md)**

<sub>

https://github.com/user-attachments/assets/b91987b8-770f-4340-ae9f-3ddaa32109ac

</sub>

虫の声を聞きながら、展望デッキから夜の街に連なる光を追えます。

[写真](docs/gallery/overlook.md) · [MP4](https://github.com/user-attachments/assets/b91987b8-770f-4340-ae9f-3ddaa32109ac)

</td>
<td width="50%" valign="top">

**[商業アトリウム](docs/gallery/atrium.md)**

<sub>

https://github.com/user-attachments/assets/176efc21-f2cd-4192-968d-dbdae935570d

</sub>

光庭に面した吹き抜けを見上げ、曲階段を上って店先を巡れます。

[写真](docs/gallery/atrium.md) · [MP4](https://github.com/user-attachments/assets/176efc21-f2cd-4192-968d-dbdae935570d)

</td>
</tr>
<tr>
<td width="50%" valign="top">

**[湖畔の広間](docs/gallery/lake.md)**

<sub>

https://github.com/user-attachments/assets/72c843df-41b0-4a73-9442-df59039821ba

</sub>

箏の余韻に耳を澄ませ、畳の広間から湖に浮かぶ石の環を眺められます。

[写真](docs/gallery/lake.md) · [MP4](https://github.com/user-attachments/assets/72c843df-41b0-4a73-9442-df59039821ba)

</td>
<td width="50%" valign="top">

**[都心の70階住戸](docs/gallery/residence.md)**

<sub>

https://github.com/user-attachments/assets/0a54334c-ccba-4d03-a4f0-8521fef47813

</sub>

窓の外に広がる街を眺め、リビングから茶室や書斎へ移動できます。

[写真](docs/gallery/residence.md) · [MP4](https://github.com/user-attachments/assets/0a54334c-ccba-4d03-a4f0-8521fef47813)

</td>
</tr>
<tr>
<td width="50%" valign="top">

**[水都・霞ノ宮](docs/gallery/kasumi.md)**

<sub>

https://github.com/user-attachments/assets/56b8e55a-3f8e-4343-b42d-45d291ff8213

</sub>

川音を聞きながら朱の太鼓橋を渡り、茶屋や舟文庫に立ち寄れます。

[写真](docs/gallery/kasumi.md) · [MP4](https://github.com/user-attachments/assets/56b8e55a-3f8e-4343-b42d-45d291ff8213)

</td>
<td width="50%" valign="top">

**[星渦の大広間](docs/gallery/sidereal.md)**

<sub>

https://github.com/user-attachments/assets/5e22a40d-2c22-4f1d-bf21-15388b78b614

</sub>

低い轟きが響く回廊を抜け、渦に巻き上がる白い流れを見渡せます。

[写真](docs/gallery/sidereal.md) · [MP4](https://github.com/user-attachments/assets/5e22a40d-2c22-4f1d-bf21-15388b78b614)

</td>
</tr>
</table>

[全8ワールドのギャラリー](docs/gallery/README.md)

## 起動と操作

CI と同じ Node.js 22 系（22.18 以降）を使います。

```sh
npm ci
npm run dev
```

Vite が表示したローカル URL を Chrome で開くと、入り江の砂浜から始まります。`W` `A` `S` `D` で移動し、景観をクリックするとマウスで視点を動かせます。探索中の `Esc` または画面上隅の「メニュー Esc」でメニューを開きます。見回し中は常設表示が隠れ、`Esc` で解除してメニューを開けます。

通常画面では、対応環境で全ワールドの3D描画に WebGPU を使います。起動時と新しい材質の準備中は WebGL 2 で表示し、準備が整うと自動で切り替わります。WebGL 2 は引き続き必要です。VR 中は WebGL 2 のみを使い、終了後に通常表示へ戻ります。WebGPU が使えない場合も探索できます。互換性を確認するときは URL に `?renderer=webgl` を付けて開いてください（他の指定がある場合は `&renderer=webgl`）。[描画の仕組み](docs/architecture.md#通常画面のwebgpu出力)

メニュー先頭は「VR」「画面共有」で、その下に「移動先」「音・環境」「設備」「表示・操作」が並びます。VRの「移動時の視野制限（ビネット）」は既定でオフです。「戻る」で前の画面へ、「閉じる」またはメニュー内の `Esc` で探索へ戻れます。ホームの「探索を再開」はマウスの見回しも再開し、「閉じる」や `Esc` では自動的に見回しを再開しません。

VRのメニューは開いた時の正面に固定されます。長い本文は選択側のスティック上下、または右端のスクロールバーで連続して動かせます。バーは押したまま動かすほか、位置を選ぶだけでも使えます。「戻る」「探索へ戻る」「VRを終了」は本文を動かしても画面内に残ります。 [VRの操作](docs/exploration.md#meta-quest-3-で探索する)

「メニュー」→「移動先」でワールドと到着地点を選びます。都心の70階住戸にもここから移動できます。ローカル URL の末尾に `?world=residence` を付けると、夜のリビング南窓から始まります。

映画館は「移動先」から選ぶか、ローカル URL に `?world=cinema` を付けます。「メニュー」→「上映・場内設定」で館内の状態を切り替え、「試映を再生」で幕と場内音を体験できます。 [映画館の操作](docs/exploration.md#映画館シアター)

商業アトリウムは `?world=atrium` で奥のソファから始まります。ショーウィンドウ沿いの通路と曲階段からつながる上階を散策できます。 [商業アトリウムの操作](docs/exploration.md#商業アトリウム)

湖畔の広間は `?world=lake` で畳敷きの中央から始まります。広間の左右の窓辺で湖を見下ろし、夜に切り替えると星空を眺められます。 [湖畔の広間の操作](docs/exploration.md#湖畔の広間)

水都・霞ノ宮は `?world=kasumi` で見晴らし橋から始まります。花見茶屋の裏通りから朱橋に出て、対岸の石段を上ると大鳥居に着きます。 [町の歩き方と撮影条件](docs/exploration.md#水都霞ノ宮)

星渦の大広間は `?world=sidereal` で撮影点から始まります。広間の床に映る光をたどってアーチの下まで歩けます。 [撮影条件と散策路](docs/exploration.md#星渦の大広間)

「メニュー」→「画面共有」→「この端末の画面を共有」から配信画面を開き、共有対象を選びます。両画面の確認番号を照合し、配信画面で視聴先を許可すると映像が届きます。「閉じる」で探索に戻っても共有は続き、「メニュー」→「画面共有」から視聴操作へ戻れます。終了は「共有を切断」です。[共有・配置・音声の操作](docs/exploration.md#仮想モニター)

Meta Quest 3 のブラウザーで信頼済みの HTTPS URL を開き、「メニュー」→「VR」→「VRを開始」と進むと、Touch Plus で探索できます。 [Quest 3 の接続と操作](docs/exploration.md#meta-quest-3-で探索する)

Windows PCで描画してQuest 3で遊ぶ場合は、Meta Horizon Linkで接続し、Windows側で `npm run pcvr` を実行します。WindowsのChromeで [PCVR用ページ](http://127.0.0.1:4173/?vr=pc) を開き、「VRを開始」を押します。 [Windows PCVRの準備と確認](docs/verification.md#windows-pcvr)

## 文書案内

| 知りたいこと | 読む文書 |
| --- | --- |
| 各ワールドの音声付き映像と昼夜・別視点の写真 | [ワールドギャラリー](docs/gallery/README.md) |
| キー操作、散策路、視野角、描画・環境音の設定、仮想モニター | [探索ガイド](docs/exploration.md) |
| 通常画面・VRの操作体系、状態と復帰、4Kと応答の設計 | [探索の操作設計](docs/interaction-design.md) |
| ワールド切替、地形、描画、音響の設計 | [設計](docs/architecture.md) |
| 映画館ワールドの上映音響設計 | [入力・スピーカー・非VRとPC VRでの検証](docs/cinema/cinema-sound-design.md) |
| 70階住戸の間取りと窓からの眺望 | [基本設計](docs/residence/residence-70f-design.md) · [寸法入り設計図 PDF](docs/residence/residence-70f-drawings.pdf) |
| 映画館シアター（大）の客席・光・音の計画 | [基本設計 PDF](docs/cinema/cinema-floor-plan.pdf) · [音響・照明設計 PDF](docs/cinema/cinema-light-sound-design.pdf) |
| 商業アトリウム1階の店舗内装 | [詳細設計](docs/atrium/tenant-interior-design.md) · [寸法図 PDF](docs/atrium/tenant-interior-drawings.pdf) |
| 商業アトリウムのソファ正面 | [光庭・専門店・上階コモンズの施設設計](docs/atrium/sofa-facing-facility-design.md) |
| 水都・霞ノ宮の街路・屋内・水路 | [町の平面と断面](docs/kasumi/town.md) |
| 星渦の大広間の投影と飛行範囲 | [大開口・渦・外域の設計](docs/sidereal/hall.md) |
| 湖畔の広間の配置と環境設計 | [湖畔の広間の設計](docs/lake/lake-hall-design.md) |
| 建築・造形・照明・音響を学ぶ | [専門書「歩ける空間の設計」](docs/learning/README.md) |
| テストの実行、実機での確認、配布ビルド | [検証と配布ビルド](docs/verification.md) |
| 開発時の契約、変更に応じた文書の更新先 | [AGENTS.md](AGENTS.md) · [正本と更新先](docs/agent-harness.md#正本と更新先) |
| 旧ゲームの計画と進捗 | [旧ゲームの履歴](plans/README.md#旧ゲームの履歴) |

## 開発者の作業から探す

| 作業 | 読む文書 |
| --- | --- |
| 調査・設計・制作を始め、レビュー・完了を判定する | [全関連分野の必須工程](docs/agent-harness.md#専門分野の業務工程) · [段階判定](docs/agent-harness.md#進行段階の確認) |
| 開発環境を用意して作業を再開する | [開発環境と起動](docs/development.md) |
| コードを変更・レビューする | [コーディング規約](docs/coding-standards.md) |
| ワールドの構成、到着地点、移動と昼夜の引き継ぎを変更する | [ワールド案内](docs/worlds.md) · [実装設計](docs/architecture.md) |
| 仮想モニターの共有、接続、音声、対応環境を変更する | [仮想モニター仕様](docs/monitor.md) · [検証手順](docs/verification.md#仮想モニターの実機確認) |
| 素材を追加・加工し、出典や再現手順を記録する | [素材ガイド](docs/assets.md) · [素材の出典](docs/exploration.md#素材の出典) |
| 湖畔の箏音源を研究・再生成し、新旧を比較試聴する | [音源設計](docs/lake/koto-instrument-design.md) · [比較試聴の起動](docs/lake/koto-audition.md) |
| 配布と運用の確認手順を調べる | [運用ガイド](docs/operations.md) |
| 文書の正本、更新先、受け入れ基準を確認する | [文書の責務と更新基準](docs/documentation-structure.md) |

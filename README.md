# Lumen Pilgrimage

Lumen Pilgrimage は、景色の中を歩き、気に入った場所で過ごすブラウザー向けの景観探索プロトタイプです。自然の散策路、街を望む展望台や住戸、映画館、商業アトリウム、湖畔の広間、星渦の大広間、水都・霞ノ宮を巡ります。

[<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/coast-inlet-day.webp"><img src="docs/gallery/motion/coast.gif" width="100%" alt="浜に寄せる波と対岸の滝"></picture>](docs/gallery/coast.md)

昼夜、照明、環境音を切り替えながら探索できます。仮想モニターには端末の画面共有を表示できます。Three.js と TypeScript で開発し、開発サーバーとプレビューに Vite を使います。

## 過ごせる空間

景色を選ぶと、**音声付きの映像（各12秒）**と昼夜の写真を楽しめます。[静止画で一覧を見る](docs/gallery/README.md)

| 自然と眺望 | 建築と室内 |
| --- | --- |
| [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/coast-inlet-day-thumb.webp"><img src="docs/gallery/motion/coast.gif" width="384" alt="浜に寄せる波と対岸の滝"></picture>](docs/gallery/coast.md)<br>**[入り江と山道](docs/gallery/coast.md)**<br>浜から密林、山中の湖、朱の参道、稜線へ続く散策路。 | [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/cinema-rear-service-thumb.webp"><img src="docs/gallery/motion/cinema.gif" width="384" alt="後方の通路から見渡す客席とスクリーン"></picture>](docs/gallery/cinema.md)<br>**[映画館シアター](docs/gallery/cinema.md)**<br>大型スクリーンの前に座り、館内を歩いて席を選ぶ。 |
| [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/overlook-main-night-thumb.webp"><img src="docs/gallery/motion/overlook.gif" width="384" alt="中央デッキから見下ろす街の灯り"></picture>](docs/gallery/overlook.md)<br>**[丘陵展望台](docs/gallery/overlook.md)**<br>高さと方角を変えて、街並みと夜の灯りを眺める。 | [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/atrium-concourse-day-thumb.webp"><img src="docs/gallery/motion/atrium.gif" width="384" alt="吹き抜けを囲む回廊と曲階段"></picture>](docs/gallery/atrium.md)<br>**[商業アトリウム](docs/gallery/atrium.md)**<br>曲階段と回廊を巡り、店先とガラス越しの光庭を眺める。 |
| [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/lake-hall-day-thumb.webp"><img src="docs/gallery/motion/lake.gif" width="384" alt="低卓越しに見える湖と石の環"></picture>](docs/gallery/lake.md)<br>**[湖畔の広間](docs/gallery/lake.md)**<br>畳の広間から湖と石の環を望み、昼夜の景色の中で過ごす。 | [<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/residence-living-day-thumb.webp"><img src="docs/gallery/motion/residence.gif" width="384" alt="高層の窓辺から見渡すリビング"></picture>](docs/gallery/residence.md)<br>**[都心の70階住戸](docs/gallery/residence.md)**<br>窓外の街を眺め、リビング、茶室、書斎を行き来する。 |

### [水都・霞ノ宮](docs/gallery/kasumi.md)

[<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/kasumi-wharf-day-thumb.webp"><img src="docs/gallery/motion/kasumi.gif" width="512" alt="見晴らし橋から望む水路と太鼓橋"></picture>](docs/gallery/kasumi.md)

川沿いの茶屋で囲炉裏をのぞき、朱の太鼓橋を渡って大鳥居の先まで歩けます。23棟の戸口から、文庫や陶工の作業場、湯屋に立ち寄れます。

### [星渦の大広間](docs/gallery/sidereal.md)

[<picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/gallery/images/sidereal-nave-day-thumb.webp"><img src="docs/gallery/motion/sidereal.gif" width="512" alt="大アーチの先でブラックホールへ巻き上がる流体"></picture>](docs/gallery/sidereal.md)

大アーチを額縁に、白い流れが空へ巻き上がり、ブラックホールの縁で金色に変わる様子を見渡せます。欄干へ歩くと、足音の残響に低い轟きが重なります。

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

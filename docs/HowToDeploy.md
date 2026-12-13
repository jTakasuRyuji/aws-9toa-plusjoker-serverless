# HowToDeploy — ローカード捨てちゃったポーカー デプロイ手順

ローカード捨てちゃったポーカー（aws-9toa-plusjoker-serverless）を自分のAWSアカウントにデプロイする手順。
個人利用前提のため、リポジトリは非公開で運用してください（商標注記はREADME参照）。
構成は CloudFront + S3 + API Gateway HTTP API + Lambda (Node.js 22) + DynamoDB。
同じスタックへの更新デプロイではURLは変わらない。

## 前提

- AWSアカウントがあること（東京リージョン ap-northeast-1 を使用）
- 実行環境は次のどちらか:
  - AWS CloudShell（ブラウザのみで可。AWS CLI / SAM CLI が最初から入っている）
  - ローカルPC（AWS CLI と SAM CLI のインストールと認証が必要）

## 手順（CloudShell）

1. AWSマネジメントコンソールにログインし、リージョンを「アジアパシフィック（東京）」にする。
2. 画面上部の CloudShell アイコンをクリックして起動する。
3. リポジトリを取得する。

   ```sh
   git clone https://github.com/jTakasuRyuji/aws-9toa-plusjoker-serverless.git
   cd aws-9toa-plusjoker-serverless
   ```

   非公開リポジトリのためGitHub認証が必要（CloudShellでは認証情報を用意するか、zipでアップロードする）。

4. デプロイスクリプトを実行する。

   ```sh
   bash scripts/deploy.sh aws-9toa-plusjoker-serverless
   ```

   スクリプトは次を順に行う:
   - `sam build`（Lambdaのビルド）
   - `sam deploy`（CloudFormationスタック作成/更新。初回は数分）
   - スタックOutputsからAPIエンドポイントを取得し `frontend/config.js` を生成
   - フロントエンドをS3へアップロードし、CloudFrontキャッシュを無効化

5. 完了すると Frontend URL（CloudFront）と API Endpoint が表示される。
   Frontend URLをブラウザで開き、「対戦ルームを作る」から招待URLを発行してLINE等で共有する。

## オプション

環境変数で調整できる:

```sh
ALERT_EMAIL=you@example.com TTL_DAYS=365 bash scripts/deploy.sh aws-9toa-plusjoker-serverless
```

| 変数 | 初期値 | 説明 |
|---|---|---|
| `AWS_REGION` | `ap-northeast-1` | デプロイ先リージョン |
| `TTL_DAYS` | `365` | ルーム・履歴の保存日数 |
| `ALERT_EMAIL` | （なし） | 予算アラートの通知先メール |
| `MONTHLY_BUDGET_USD` | `3` | 月次予算アラートの上限（USD） |
| `LOG_RETENTION_DAYS` | `14` | CloudWatch Logsの保持日数 |

## 更新デプロイ

コードを変更したら、同じコマンドを再実行するだけ。URLは変わらない。

```sh
git pull
bash scripts/deploy.sh aws-9toa-plusjoker-serverless
```

## コスト目安

1対戦（数ハンド）・2人が1.5秒間隔ポーリングの場合、APIリクエストは1対戦あたり数百回程度。
勝率計算はLambda内で行うため追加の外部サービス料金はかからない。
Lambdaは無料枠（月100万リクエスト）内、DynamoDB・CloudFront・S3も数円未満。
合計で100対戦あたり10円以下が目安。

## 削除

```sh
sam delete --stack-name aws-9toa-plusjoker-serverless --region ap-northeast-1
```

DynamoDBテーブル内のデータもスタックと一緒に削除される。

## トラブルシューティング

- `sam: command not found`: ローカルPCの場合はSAM CLIをインストールする。CloudShellでは最初から入っている。
- SAM管理バケットを削除した場合、`sam deploy --resolve-s3` では再作成されない。
  同名バケットをバージョニング有効で手動再作成するか、別のスタック名でデプロイする。
- フロントエンドが古いまま: CloudFront無効化の完了まで数分かかることがある。
  ブラウザの強制再読み込みも試す。
- APIが401/403を返す: `frontend/config.js` のAPIエンドポイントが最新か確認し、再デプロイする。

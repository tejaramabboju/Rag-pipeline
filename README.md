# Automated RAG Sync Pipeline

S3 notifications feed a standard SQS queue. The Lambda reconciles just the affected key against the current S3 object, embeds changed content with Amazon Titan Text Embeddings v2, and replaces tracked vectors in an OpenSearch Serverless **NextGen** vector index. DynamoDB records committed hashes and chunk IDs, write recovery state, recent events, and configuration. FastAPI exposes the operator API and React provides a separate demo mode.

## Run the dashboard locally

Use Node.js 22.12+ and run from the project directory.

```powershell
cd frontend
npm ci
npm run dev
```

Open the local Vite URL. With no API URL configured, the dashboard uses mock data. Simulate consecutive storage events to see create, SHA-256 skip, and removal. Document operations, DLQ replay and sandbox queries have local demo implementations. Demo state resets on page reload.

If the development dependency scanner cannot read parent directories in a restricted environment, use `npm run build` followed by `npm run preview`. For offline worker regression checks, run `python -m unittest discover -s tests -v` after installing the Python requirements.

## Set up AWS manually

Use a region where **OpenSearch Serverless NextGen vector collections** and Titan Text Embeddings v2 are available. Keep the bucket, SQS and Lambda in the same region. All commands in this section are for the AWS operator to run after reviewing the target account and permissions.

### 1. Sign in and select the region

Prefer temporary credentials through IAM Identity Center, an approved assumed role, or your workload role. For an approved local SSO session:

```powershell
aws configure sso --profile rag-dev
aws sso login --profile rag-dev
$env:AWS_PROFILE = "rag-dev"
$env:AWS_REGION = "us-east-1"
aws sts get-caller-identity
```

AWS access keys and session tokens are unnecessary when the credential chain can use SSO or a role. If your organization supplies temporary credentials, set `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and `AWS_SESSION_TOKEN` only in the local process or approved secret store. The Lambda uses its execution role. The FastAPI service uses its own IAM role or your local SSO identity. The React app never receives AWS credentials.

### 2. Create the vector collection and index

1. In OpenSearch Service → Serverless, create a **NextGen vector search** collection, for example `rag-vectors`. Copy its collection ID and HTTPS **collection endpoint**. A Classic vector collection lacks the custom-ID support this adapter requires.
2. Configure encryption and network access. The provided SAM template has no VPC attachment. For that template, the signed HTTPS data endpoint must be reachable from Lambda and the API host. For a private deployment, first extend Lambda and the API deployment for your private network and permit the appropriate OpenSearch VPC endpoint in the collection network policy. A private Lambda needs routes or VPC endpoints for its AWS service calls.
3. Give your index bootstrap principal the collection-scoped IAM `aoss:APIAccessAll` permission and the index data access policy permissions required for index creation. Create `rag-chunks` with the supplied `opensearch-index.json` by issuing `PUT /rag-chunks` in authenticated OpenSearch Dashboards Dev Tools, or with an approved SigV4 client signed for service `aoss`. Use a clean index for cutover.
4. In Bedrock, confirm you can invoke `amazon.titan-embed-text-v2:0`. Choose an available Converse text model or inference profile for chat. Record the model/profile ID for the API and the permitted ARN(s) for SAM. Include the underlying model ARNs for allowed destinations if your chat model uses a cross-region inference profile.

### 3. Review and deploy SAM with the worker disabled

Install the AWS SAM CLI and Docker. Run these from the project root:

```powershell
sam validate --lint --template-file template.yaml
sam build --use-container
sam deploy --guided --no-execute-changeset
```

Use a short stack name such as `rag-sync`. Enter a globally unique **new** `SourceBucketName`, `SourcePrefix=documents/`, both table names, collection endpoint and ID, `OpenSearchIndex=rag-chunks`, the chat model ARNs, and `EnableConsumer=false`. SAM requires IAM acknowledgement for role and policy creation. Inspect and execute the CloudFormation change set in the intended account. For an existing S3 bucket, adapt the template to reference it and merge the notifications with its existing configuration before deploying. The supplied template creates a new bucket.

After the first deployment:

- Attach the `ApiPermissionsArn` managed policy to the intended FastAPI runtime role (or authorize your SSO role through your cloud administrator).
- In the OpenSearch **data access policy**, add the stack's `WorkerRoleArn` principal with `aoss:WriteDocument` scoped to `index/<collection-name>/<index-name>`. Add the API IAM role with `aoss:ReadDocument` on that index. Use IAM role ARNs for these principals. The bootstrap principal also needs `aoss:CreateIndex` on the target index. Keep the collection-scoped IAM and index-scoped data permissions in place.
- Review and run a second SAM deployment with the same settings and `EnableConsumer=true`. Check the Lambda SQS trigger reports enabled and `ReportBatchItemFailures`. The template sets a 300-second Lambda timeout, 1,800-second SQS visibility timeout, and redrive after three receives.
- Optionally restrict the DLQ redrive allow policy to the ARN of the ingestion queue after deployment. Configure CloudWatch alarms for visible DLQ messages and worker failures using your team's notification destination.

### 4. Place and verify files

S3 folders are key prefixes. The following paths use the default prefix:

| Purpose | Object key example |
| --- | --- |
| Main knowledge base | `documents/policies/security.md` |
| Manuals | `documents/manuals/runbook.pdf` |
| Archived material you still want indexed | `documents/archive/handbook.txt` |
| Uploads made by the dashboard | `documents/sandbox/<unique-id>/probe.md` |

Upload a small text file to the prefix. Expect a completed event, a DynamoDB item with its hash and chunk IDs, then searchable vectors after the index refresh. Upload identical bytes to the same key and expect a skipped event. Update the file and verify the previous and current hashes and the new chunks. Delete the current object and verify the tracked chunks disappear. With bucket versioning enabled, deleting the current key creates a delete marker, while deleting a noncurrent version reconciles against whatever version is currently visible. To verify DLQ handling, upload a malformed PDF and allow the configured visibility and retries to elapse. Repair the file before replaying its event.

Existing S3 objects do not emit retroactive notifications. For initial migration, explicitly queue a re-sync per existing key using the API or copy approved source files into the new bucket and prefix. Keep the old retrieval index available while validating the new one and switch the retrieval client only after verifying the expected sources. The worker performs no automatic whole-bucket rebuild and never clears the vector index.

## Connect FastAPI and React

From the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000
```

Fill the placeholders before starting Uvicorn. Generate a dashboard token with `python -c "import secrets; print(secrets.token_urlsafe(48))"` and store it securely. The token grants operator access to this API, including delete and replay. Enter it in the frontend connection dialog. Use TLS and an approved private ingress or identity-aware proxy for shared deployments, with per-operator access controls if your team needs individual authorization and audit attribution. At the HTTP ingress cap uploads to a little above 20 MiB to allow multipart overhead. Set `DASHBOARD_ORIGIN` to the exact allowed frontend origin.

| Setting | Value |
| --- | --- |
| `AWS_REGION` | Deployed AWS region. Lambda sets this automatically. |
| `S3_BUCKET_NAME`, `S3_PREFIX` | SAM source bucket and monitored key prefix. Use the exact same prefix in SAM and FastAPI, including the trailing slash when set. |
| `SQS_QUEUE_URL`, `SQS_DLQ_URL` | Queue **URLs** from the stack outputs. The worker receives messages via the Lambda event source mapping. |
| `DYNAMODB_TABLE_NAME`, `OPERATIONS_TABLE_NAME` | SAM state and operations tables. |
| `OPENSEARCH_ENDPOINT`, `OPENSEARCH_INDEX` | SigV4-signed collection endpoint and exact index name. |
| `BEDROCK_CHAT_MODEL_ID` | Available chat model ID or inference profile ID/ARN for the sandbox. |
| `DASHBOARD_ORIGIN`, `API_TOKEN` | Frontend origin and secret server-side API token. |
| `VITE_PIPELINE_API_URL` | Set to `http://localhost:8000/api/v1` in `frontend/.env.local` for AWS-backed mode. Restart Vite after changing it. |
| `VITE_PIPELINE_REGION`, `VITE_PIPELINE_ENVIRONMENT`, `VITE_PIPELINE_TABLE`, `VITE_PIPELINE_COLLECTION` | Optional display labels. |

## Operational behavior

- The worker handles duplicate and out-of-order notifications with a per-file lease, S3 sequencer high-water mark, and an atomic DynamoDB state/telemetry/receipt commit. It reads the object currently visible in S3, including on remove events. A deletion removes active hash and chunk state and retains a compact tombstone for ordering and explorer history. Retry failures are returned by SQS message ID.
- Before OpenSearch writes, DynamoDB records a durable journal. Retries can delete tracked IDs after partial writes and replace them idempotently. Parsing and embedding are prepared before old chunks are removed. The sandbox checks search results against committed IDs and excludes stale and in-progress chunks. Search becomes visible after OpenSearch refreshes. The UI cannot certify a physical deletion by checking search results alone.
- Supported files are UTF-8 TXT, Markdown, and PDFs with embedded text. The worker caps input at 20 MiB, 300 PDF pages, and 500 chunks. It splits by characters and reports estimated token counts. Size Lambda runtime and Bedrock quotas using representative files. If a document repeatedly exceeds the time budget, split it into smaller objects before replay. Configuration changes apply to future ingest events or explicit file re-syncs. The model and index dimension are fixed at Titan v2 / 1,024 for index compatibility.
- The dashboard's Auto toggle controls refresh polling. Ingestion remains configured in the AWS Lambda event source mapping. The document delete action deletes the S3 key and lets the worker clean up its vectors.
- A DLQ receive hides its batch for 90 seconds and returns signed, short-lived operator receipts. Replay sends to the main queue before acknowledging the DLQ receipt. A crash between those operations can enqueue another copy, which the worker deduplicates. Force Skip & Cache Hash is available only in the demo. Fix or purge a bad live message after inspection to avoid marking an unindexed document as current.
- The overview's latency averages the latest 50 committed events. Vector count reflects the OpenSearch index and can lag the state table during refresh. The document tree and metrics use paginated reads over the scoped bucket and DynamoDB state. For substantially larger corpora, materialize counters and paginate the API responses before increasing dashboard polling frequency. Retained operations telemetry is subject to asynchronous DynamoDB TTL cleanup.

### Worker progress in the dashboard

The overview polls `GET /api/v1/overview/progress` while Auto refresh is enabled. A probe upload can follow only its S3 key. Lambda records stages and outcomes in the existing operations table, and the graph highlights the most recently reported stage and the route taken. A deduplicated event stops at the hash check. Delete events use the direct cleanup route. The UI reports worker stages and may skip a brief animation when several stages complete between polls. Demo mode runs the same visual transitions with simulated stage records.

Deploy the updated Lambda handler and FastAPI together to use AWS-backed progress. Continue to use the existing operations table and its TTL configuration. For the console deployment workflow, upload `rag-worker-progress.zip` as a new artifact key. Review the console deployment or function-code update before applying it.

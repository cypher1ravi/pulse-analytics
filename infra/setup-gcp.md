# Deploy to Google Cloud (free tier)

Run these once with the [gcloud CLI](https://cloud.google.com/sdk/docs/install). Replace `PROJECT_ID`.
Everything here fits the Always Free limits for a portfolio's traffic. **Set a budget alert first.**

```bash
gcloud config set project PROJECT_ID
gcloud services enable run.googleapis.com pubsub.googleapis.com bigquery.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com
```

## 1. BigQuery table (partitioned by day, so queries only scan the days you ask for)

```bash
bq --location=asia-south1 mk --dataset PROJECT_ID:pulse
bq mk --table --time_partitioning_field ts --time_partitioning_type DAY \
  PROJECT_ID:pulse.events infra/bigquery-schema.json
```

## 2. Pub/Sub topic + BigQuery subscription (Pub/Sub writes rows itself, no loader code)

```bash
gcloud pubsub topics create pageviews
gcloud pubsub topics create pageviews-deadletter   # rows BigQuery rejects end up here
gcloud pubsub subscriptions create pageviews-deadletter-sub --topic pageviews-deadletter

# Let Pub/Sub write to BigQuery
PROJECT_NUMBER=$(gcloud projects describe PROJECT_ID --format='value(projectNumber)')
bq add-iam-policy-binding --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com" \
  --role=roles/bigquery.dataEditor PROJECT_ID:pulse.events

gcloud pubsub subscriptions create pageviews-to-bq --topic pageviews \
  --bigquery-table=PROJECT_ID:pulse.events --use-table-schema \
  --dead-letter-topic=pageviews-deadletter --max-delivery-attempts=5
# Let Pub/Sub forward rejected messages to the dead-letter topic
gcloud pubsub topics add-iam-policy-binding pageviews-deadletter   --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com" --role=roles/pubsub.publisher
gcloud pubsub subscriptions add-iam-policy-binding pageviews-to-bq   --member="serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com" --role=roles/pubsub.subscriber
```

> Test with one message first and check that a row appears. If nothing shows up, pull from
> `pageviews-deadletter-sub` to see the rejected message (usually a field/type mismatch).

## 3. Deploy the collector to Cloud Run (Mumbai)

```bash
gcloud iam service-accounts create pulse-collector
gcloud pubsub topics add-iam-policy-binding pageviews \
  --member="serviceAccount:pulse-collector@PROJECT_ID.iam.gserviceaccount.com" --role=roles/pubsub.publisher

gcloud run deploy pulse-collector --source . --region asia-south1 \
  --service-account pulse-collector@PROJECT_ID.iam.gserviceaccount.com \
  --allow-unauthenticated --max-instances 2 --memory 256Mi \
  --set-env-vars SINK=pubsub,PUBSUB_TOPIC=pageviews,ALLOWED_SITES=ravindrachaubey.vercel.app,VISITOR_SALT=<long-random-string>
```

`--max-instances 2` caps the cost even if someone floods the endpoint.

## 4. Add the tracker to your site

```html
<script defer src="https://YOUR-HOST/pulse.js" data-endpoint="https://pulse-collector-xxxx.a.run.app/collect"></script>
```

## 5. Example queries

```sql
-- Page views and unique visitors per day (last 30 days)
SELECT DATE(ts) AS day, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors
FROM `PROJECT_ID.pulse.events`
WHERE ts >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY) AND event = 'pageview'
GROUP BY day ORDER BY day;

-- Top pages this week
SELECT path, COUNT(*) AS views
FROM `PROJECT_ID.pulse.events`
WHERE ts >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
GROUP BY path ORDER BY views DESC LIMIT 10;
```

Always filter on `ts`: the table is partitioned by day, so BigQuery only reads those days (keeps you far under the 1 TB/month free query limit).

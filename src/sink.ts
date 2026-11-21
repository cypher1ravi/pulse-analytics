import { PubSub } from "@google-cloud/pubsub";
import { config } from "./config.ts";

/** One row in BigQuery (see infra/bigquery-schema.json). Field names must match the table columns. */
export type AnalyticsEvent = {
  ts: string; // ISO timestamp, accepted by BigQuery TIMESTAMP columns
  site: string;
  path: string;
  event: string;
  referrer: string | null;
  device: string;
  browser: string;
  screen_w: number | null;
  visitor_id: string;
};

export interface Sink {
  send(event: AnalyticsEvent): Promise<void>;
}

/** Local development: print events instead of sending them anywhere. */
class LogSink implements Sink {
  async send(event: AnalyticsEvent) {
    console.log("[event]", JSON.stringify(event));
  }
}

/**
 * Production: publish to Pub/Sub. A BigQuery subscription on the topic writes each
 * message into the events table, so no extra code is needed to load data.
 * On Cloud Run the service account is used automatically (no key file).
 * Locally, set PUBSUB_EMULATOR_HOST to use the emulator from docker-compose.yml.
 */
class PubSubSink implements Sink {
  private topic = new PubSub().topic(config.pubsubTopic, {
    batching: { maxMessages: 100, maxMilliseconds: 50 },
  });

  async send(event: AnalyticsEvent) {
    await this.topic.publishMessage({ json: event });
  }
}

export function createSink(): Sink {
  return config.sink === "pubsub" ? new PubSubSink() : new LogSink();
}

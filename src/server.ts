import { buildApp } from "./app.ts";
import { config } from "./config.ts";

const app = await buildApp();
await app.listen({ port: config.port, host: "0.0.0.0" });
app.log.info(`sink=${config.sink} topic=${config.pubsubTopic}`);

// Cloud Run sends SIGTERM before stopping an instance: finish in-flight requests first.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
}

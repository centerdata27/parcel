declare namespace Cloudflare {
  interface Env {
    PICKUP_SECRET: string;
    DB: D1Database;
    BUCKET: R2Bucket;
  }
}

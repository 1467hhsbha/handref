-- 错误日志（Cloudflare D1）。同一环境下的同一个错误只占一行，count 为发生次数。
CREATE TABLE errors (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  app TEXT NOT NULL,
  version TEXT NOT NULL,
  scene TEXT NOT NULL,
  system TEXT NOT NULL,
  webgpu TEXT NOT NULL,
  webgl TEXT NOT NULL,
  browser TEXT NOT NULL,
  stack TEXT NOT NULL
);

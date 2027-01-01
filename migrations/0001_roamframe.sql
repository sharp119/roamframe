CREATE TABLE page_views (
  day TEXT PRIMARY KEY,
  views INTEGER NOT NULL
);

CREATE TABLE usage_counts (
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  properties TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, event, properties)
) WITHOUT ROWID;

CREATE TABLE subscribers (
  email TEXT PRIMARY KEY,
  consented_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  token_hash TEXT NOT NULL UNIQUE
);

CREATE VIEW daily_usage AS
SELECT day, event, sum(total) AS total
FROM usage_counts GROUP BY day, event;

CREATE VIEW export_results AS
SELECT day, json_extract(properties, '$.source') AS source,
  json_extract(properties, '$.kind') AS kind,
  json_extract(properties, '$.style') AS style,
  json_extract(properties, '$.outcome') AS outcome,
  sum(total) AS total
FROM usage_counts WHERE event = 'export_end'
GROUP BY day, source, kind, style, outcome;

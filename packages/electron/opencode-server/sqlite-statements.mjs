// Keep prepared statements per connection without retaining Effect lookup fibers and request spans.
export const cacheStatements = (db, maxSize, ttlMs) => {
  const entries = new Map();
  const limit = Number.isFinite(maxSize) ? maxSize : 200;
  return (sql) => {
    const now = Date.now();
    const cached = entries.get(sql);
    if (cached) {
      if (now < cached.expiresAt) {
        entries.delete(sql);
        entries.set(sql, cached);
        return cached.statement;
      }
      entries.delete(sql);
    }
    const statement = db.prepare(sql);
    if (limit > 0 && ttlMs > 0) {
      if (entries.size >= limit) entries.delete(entries.keys().next().value);
      entries.set(sql, { statement, expiresAt: now + ttlMs });
    }
    return statement;
  };
};

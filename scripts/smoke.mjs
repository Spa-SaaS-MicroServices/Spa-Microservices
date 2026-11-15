const targets = [
  ['gateway', 'http://localhost:3000/health'],
  ...['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'].map((s) => [
    s,
    `http://localhost:3000/api/${s}/health`,
  ]),
  ['admin', 'http://localhost:5173'],
  ['client', 'http://localhost:5174'],
];
for (const [name, url] of targets) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(String(r.status));
    console.log(`${name}: OK`);
  } catch (e) {
    console.error(`${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

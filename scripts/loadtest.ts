/**
 * Load test: opens N WebSocket clients (default 50) against a running Krikbuzz Live server
 * and measures delivery latency (p50, p95, max), gaps, and duplicates.
 *
 * Usage:
 *   npx tsx scripts/loadtest.ts <baseUrl> [matchId=demo] [clients=50] [waitSeconds=15]
 * Example:
 *   npx tsx scripts/loadtest.ts http://localhost:3000 demo 50 15
 */
import WebSocket from 'ws';

const baseUrl = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const matchId = process.argv[3] || 'demo';
const clientCount = Math.max(1, Number(process.argv[4] || 50));
const waitSeconds = Math.max(5, Number(process.argv[5] || 15));

const wsBase = baseUrl.replace(/^http/i, 'ws');

interface ClientStats {
  id: number;
  seqs: number[];
  seen: Set<number>;
  duplicates: number;
  errors: number;
  firstArrivalBySeq: Map<number, number>;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function fetchCurrentMaxSeq(): Promise<number> {
  const res = await fetch(`${baseUrl}/api/matches/${encodeURIComponent(matchId)}/scoreboard`);
  if (!res.ok) throw new Error(`Failed to fetch scoreboard: HTTP ${res.status}`);
  const data = (await res.json()) as { scoreboard?: { lastSeq?: number } };
  return data.scoreboard?.lastSeq ?? 0;
}

async function main(): Promise<void> {
  const startSeq = await fetchCurrentMaxSeq();
  const wsUrl = `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${startSeq}`;
  console.log(`[loadtest] connecting ${clientCount} WS clients to ${wsUrl}`);

  const stats: ClientStats[] = [];
  const sockets: WebSocket[] = [];
  const earliestSeen = new Map<number, number>();

  await Promise.all(
    Array.from({ length: clientCount }, (_, id) =>
      new Promise<void>((resolve, reject) => {
        const st: ClientStats = {
          id,
          seqs: [],
          seen: new Set(),
          duplicates: 0,
          errors: 0,
          firstArrivalBySeq: new Map()
        };
        stats.push(st);

        const ws = new WebSocket(wsUrl);
        sockets.push(ws);

        ws.on('open', () => resolve());
        ws.on('error', () => {
          st.errors += 1;
          reject(new Error(`Client ${id} failed to open WebSocket`));
        });
        ws.on('message', (raw) => {
          const now = Date.now();
          let msg: { type?: string; seq?: number };
          try {
            msg = JSON.parse(raw.toString());
          } catch {
            return;
          }
          if (msg.type !== 'ball' || typeof msg.seq !== 'number') return;
          if (st.seen.has(msg.seq)) {
            st.duplicates += 1;
            return;
          }
          st.seen.add(msg.seq);
          st.seqs.push(msg.seq);
          st.firstArrivalBySeq.set(msg.seq, now);
          const prevEarliest = earliestSeen.get(msg.seq);
          if (prevEarliest === undefined || now < prevEarliest) {
            earliestSeen.set(msg.seq, now);
          }
        });
      })
    )
  );

  console.log(`[loadtest] all ${clientCount} clients connected; listening for ${waitSeconds}s…`);
  await new Promise((r) => setTimeout(r, waitSeconds * 1000));

  for (const ws of sockets) ws.close();

  const observedSeqs = Array.from(earliestSeen.keys()).sort((a, b) => a - b);
  const spreadDelaysMs: number[] = [];
  let missedClients = 0;
  let dupClients = 0;

  for (const st of stats) {
    if (st.duplicates > 0) dupClients += 1;
    const missed = observedSeqs.filter((s) => !st.seen.has(s));
    if (missed.length > 0) {
      missedClients += 1;
      console.error(`[loadtest] client ${st.id} missed seqs: ${missed.join(', ')}`);
    }
    for (const [seq, arrived] of st.firstArrivalBySeq) {
      const first = earliestSeen.get(seq) ?? arrived;
      spreadDelaysMs.push(arrived - first);
    }
  }

  console.log(`[loadtest] observed balls: ${observedSeqs.length} (${observedSeqs.join(', ') || 'none'})`);
  console.log(
    `[loadtest] fan-out spread ms — p50: ${percentile(spreadDelaysMs, 50)}ms, p95: ${percentile(spreadDelaysMs, 95)}ms, max: ${percentile(spreadDelaysMs, 100)}ms`
  );
  console.log(`[loadtest] missedClients: ${missedClients}, dupClients: ${dupClients}`);

  const maxMs = percentile(spreadDelaysMs, 100);
  if (observedSeqs.length === 0) {
    console.error('[loadtest] FAIL: no live balls received during window');
    process.exit(1);
  }
  if (missedClients > 0 || dupClients > 0 || maxMs >= 1000) {
    process.exit(1);
  }
  console.log('[loadtest] PASS');
}

main().catch((err) => {
  console.error('[loadtest] error:', err instanceof Error ? err.message : err);
  process.exit(1);
});

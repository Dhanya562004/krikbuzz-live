/**
 * Reconnect replay test: connects, receives live balls, disconnects for a short window,
 * reconnects with since=lastSeq, and asserts zero gaps and zero duplicates.
 *
 * Usage:
 *   npx tsx scripts/reconnect-test.ts <baseUrl> [matchId=demo] [offlineSeconds=8]
 */
import WebSocket from 'ws';

const baseUrl = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const matchId = process.argv[3] || 'demo';
const offlineSeconds = Math.max(4, Number(process.argv[4] || 8));
const wsBase = baseUrl.replace(/^http/i, 'ws');

function collectBalls(since: number, durationMs: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const seqs: number[] = [];
    const ws = new WebSocket(`${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          seqs.push(msg.seq);
        }
      } catch {
        // Ignore non-JSON
      }
    });

    ws.on('error', reject);
    setTimeout(() => {
      ws.close();
      resolve(seqs);
    }, durationMs);
  });
}

async function main(): Promise<void> {
  console.log(`[reconnect] phase 1: connecting to ${wsBase}/ws?matchId=${matchId}&since=0`);
  const phase1 = await collectBalls(0, 4500);
  if (phase1.length === 0) {
    throw new Error('No balls received during phase 1.');
  }
  const lastSeq = phase1[phase1.length - 1];
  console.log(`[reconnect] phase 1 got ${phase1.length} balls (lastSeq=${lastSeq})`);

  console.log(`[reconnect] simulating offline for ${offlineSeconds}s…`);
  await new Promise((r) => setTimeout(r, offlineSeconds * 1000));

  console.log(`[reconnect] phase 2: reconnecting with since=${lastSeq}`);
  const phase2 = await collectBalls(lastSeq, 4500);
  console.log(`[reconnect] phase 2 got ${phase2.length} balls: ${phase2.join(', ')}`);

  const combined = [...phase1, ...phase2];
  const unique = new Set(combined);
  if (unique.size !== combined.length) {
    throw new Error(`Duplicate seq detected! total=${combined.length}, unique=${unique.size}`);
  }
  for (let i = 1; i < combined.length; i++) {
    if (combined[i] !== combined[i - 1] + 1) {
      throw new Error(`Gap or out-of-order seq at index ${i}: ${combined[i - 1]} -> ${combined[i]}`);
    }
  }

  console.log(`[reconnect] PASS: ${combined.length} contiguous unique balls (${combined[0]}..${combined[combined.length - 1]})`);
}

main().catch((err) => {
  console.error('[reconnect] FAIL:', err instanceof Error ? err.message : err);
  process.exit(1);
});

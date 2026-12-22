/**
 * Hard-drop reconnect replay test:
 * 1. Connects, receives initial balls, records lastSeq, then hard-drops with ws.terminate().
 * 2. Waits offline (default 10s) with NO open socket.
 * 3. Reconnects with since=lastSeq.
 * 4. Fails if fewer than 3 missed balls are replayed (or 0 balls).
 * 5. Asserts the first replayed balls are strictly lastSeq+1, lastSeq+2, ... with 0 gaps/dupes.
 *
 * Usage:
 *   npx tsx scripts/reconnect-test.ts <baseUrl> [matchId=demo] [offlineSeconds=10] [since]
 */
import WebSocket from 'ws';

const baseUrl = (process.argv[2] || 'http://localhost:3000').replace(/\/+$/, '');
const matchId = process.argv[3] || 'demo';
const offlineSeconds = Math.max(10, Number(process.argv[4] || 10));
const wsBase = baseUrl.replace(/^http/i, 'ws');

async function getCurrentMaxSeq(): Promise<number> {
  const res = await fetch(`${baseUrl}/api/matches/${encodeURIComponent(matchId)}/scoreboard`);
  if (!res.ok) throw new Error(`Failed to fetch scoreboard: HTTP ${res.status}`);
  const data = (await res.json()) as { scoreboard?: { lastSeq?: number } };
  return data.scoreboard?.lastSeq ?? 0;
}

function collectAndHardDrop(since: number, durationMs: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const seqs: number[] = [];
    let dropped = false;
    const ws = new WebSocket(`${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`);

    const finish = () => {
      if (dropped) return;
      dropped = true;
      ws.terminate();
    };

    const timer = setTimeout(finish, durationMs);

    ws.on('message', (raw) => {
      if (dropped) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          seqs.push(msg.seq);
        }
      } catch {
        // Ignore non-JSON
      }
    });

    ws.on('error', (err) => {
      if (dropped) return;
      clearTimeout(timer);
      dropped = true;
      reject(err);
    });

    ws.on('close', () => {
      clearTimeout(timer);
      dropped = true;
      resolve(seqs);
    });
  });
}

async function main(): Promise<void> {
  const currentMax = await getCurrentMaxSeq();
  const initialSince =
    process.argv[5] !== undefined ? Number(process.argv[5]) : Math.max(0, currentMax - 5);

  console.log(
    `[reconnect] phase 1: connecting to ${wsBase}/ws?matchId=${matchId}&since=${initialSince}`
  );
  const phase1 = await collectAndHardDrop(initialSince, 5000);
  if (phase1.length === 0) {
    throw new Error('No balls received during phase 1.');
  }
  const lastSeq = phase1[phase1.length - 1];
  console.log(
    `[reconnect] phase 1 got ${phase1.length} balls (first=${phase1[0]}, lastSeq=${lastSeq}) — hard dropped with ws.terminate()`
  );

  console.log(`[reconnect] offline for ${offlineSeconds}s with NO open socket…`);
  await new Promise((r) => setTimeout(r, offlineSeconds * 1000));

  console.log(`[reconnect] phase 2: reconnecting with since=${lastSeq}`);
  const phase2 = await collectAndHardDrop(lastSeq, 5000);
  console.log(
    `[reconnect] phase 2 got ${phase2.length} balls: ${phase2.join(', ') || '(none)'}`
  );

  if (phase2.length < 3) {
    throw new Error(
      `Expected at least 3 missed balls replayed in phase 2, got ${phase2.length}.`
    );
  }

  if (phase2[0] !== lastSeq + 1) {
    throw new Error(
      `First replayed ball must be lastSeq+1 (${lastSeq + 1}), got ${phase2[0]}.`
    );
  }

  for (let i = 1; i < phase2.length; i++) {
    if (phase2[i] !== phase2[i - 1] + 1) {
      throw new Error(
        `Gap or duplicate in phase 2 at index ${i}: ${phase2[i - 1]} -> ${phase2[i]}`
      );
    }
  }

  const combined = [...phase1, ...phase2];
  const unique = new Set(combined);
  if (unique.size !== combined.length) {
    throw new Error(`Duplicate seq detected! total=${combined.length}, unique=${unique.size}`);
  }
  for (let i = 1; i < combined.length; i++) {
    if (combined[i] !== combined[i - 1] + 1) {
      throw new Error(
        `Gap or out-of-order seq at index ${i}: ${combined[i - 1]} -> ${combined[i]}`
      );
    }
  }

  console.log(
    `[reconnect] PASS: ${phase2.length} missed balls replayed strictly after ${lastSeq} (${combined[0]}..${combined[combined.length - 1]})`
  );
}

main().catch((err) => {
  console.error('[reconnect] FAIL:', err instanceof Error ? err.message : err);
  process.exit(1);
});

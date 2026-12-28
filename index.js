import express from 'express';
import { distributeToNJWines } from './handlers/newjerseywines.js';
import { distributeToLocalWine } from './handlers/localwineevents.js';

const app  = express();
const PORT = process.env.PORT || 3000;

const SHARED_SECRET  = process.env.SHARED_SECRET;
const NJWINES_COOKIES   = JSON.parse(process.env.NJWINES_COOKIES || '[]');
const NJWINES_USER      = process.env.NJWINES_USERNAME;
const NJWINES_PASS      = process.env.NJWINES_PASSWORD;
const LOCALWINE_USER = process.env.LOCALWINE_USERNAME;
const LOCALWINE_PASS = process.env.LOCALWINE_PASSWORD;
const WP_URL         = (process.env.WP_URL || '').replace(/\/$/, '');

app.use(express.json());

// Verify shared secret on every request.
app.use((req, res, next) => {
  if (!SHARED_SECRET) {
    console.error('SHARED_SECRET env var not set');
    return res.status(500).json({ error: 'Service misconfigured' });
  }
  const incoming = req.headers['x-ed-secret'];
  if (incoming !== SHARED_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
});

/**
 * POST /distribute
 * Body: { events: Event[], destinations: string[] }
 * Each destination string: "visitnj" | "njwines" | "localwine"
 */
const CONCURRENCY = 1; // One event at a time — concurrent logins to the same account invalidate each other's sessions.

app.post('/distribute', async (req, res) => {
  const { events, destinations } = req.body;

  if (!Array.isArray(events) || !Array.isArray(destinations)) {
    return res.status(400).json({ error: 'events and destinations must be arrays' });
  }

  // Respond immediately so WordPress does not time out waiting for Puppeteer.
  res.json({
    results: events.flatMap(event =>
      destinations.map(destination => ({
        event_id:    event.id,
        event_title: event.title,
        destination,
        status:      'initiated',
        detail:      'Processing in background — check Railway logs for results.',
      }))
    ),
  });

  // Process in background after the response is sent.
  processInBackground(events, destinations).catch(err =>
    console.error('[distribute] Background processing crashed:', err.message)
  );
});

const delay = ms => new Promise(r => setTimeout(r, ms));

async function notifyWordPress(eventId, destination, status, detail) {
  if (!WP_URL || !SHARED_SECRET) {
    console.log('[callback] Skipped — WP_URL or SHARED_SECRET not set in Railway env');
    return;
  }
  try {
    const res = await fetch(`${WP_URL}/wp-json/ed/v1/callback`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'X-ED-Secret': SHARED_SECRET },
      body:    JSON.stringify({ event_id: eventId, destination, status, detail }),
    });
    if (res.ok) {
      console.log(`[callback] ✓ Updated WordPress event ${eventId} (${destination})`);
    } else {
      console.error(`[callback] WordPress returned HTTP ${res.status} for event ${eventId}`);
    }
  } catch (e) {
    console.error('[callback] Failed to reach WordPress:', e.message);
  }
}

async function processInBackground(events, destinations) {
  for (const destination of destinations) {
    for (let i = 0; i < events.length; i += CONCURRENCY) {
      if (i > 0) await delay(3000);
      const batch = events.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map(event => dispatchOne(destination, event))
      );
      settled.forEach((r, idx) => {
        const event = batch[idx];
        if (r.status === 'fulfilled' && r.value?.status !== 'error') {
          console.log(`[${destination}] ✓ ${event.title}: ${r.value.detail || 'ok'}`);
          notifyWordPress(event.id, destination, 'success', r.value.detail || '');
        } else {
          const detail = r.status === 'rejected' ? r.reason?.message : r.value?.detail;
          console.error(`[${destination}] ✗ ${event.title}: ${detail}`);
          notifyWordPress(event.id, destination, 'error', detail || '');
        }
      });
    }
  }
  console.log('[distribute] Background processing complete.');
}

async function dispatchOne(destination, event) {
  const base = { event_id: event.id, event_title: event.title, destination };

  try {
    switch (destination) {
      case 'njwines': {
        const url = await distributeToNJWines(event, {
          cookies:  NJWINES_COOKIES,
          username: NJWINES_USER,
          password: NJWINES_PASS,
        });
        return { ...base, status: 'success', detail: url || '' };
      }
      case 'localwine': {
        const url = await distributeToLocalWine(event, { username: LOCALWINE_USER, password: LOCALWINE_PASS });
        return { ...base, status: 'success', detail: url || '' };
      }

      default:
        return { ...base, status: 'error', detail: `Unknown destination: ${destination}` };
    }
  } catch (err) {
    console.error(`[${destination}] ${event.title}:`, err.message);
    return { ...base, status: 'error', detail: err.message };
  }
}

app.listen(PORT, () => console.log(`Event Distributor Service listening on port ${PORT}`));

import express from 'express';
import { distributeToVisitNJ } from './handlers/visitnj.js';
import { distributeToNJWines } from './handlers/newjerseywines.js';
import { distributeToLocalWine } from './handlers/localwineevents.js';

const app  = express();
const PORT = process.env.PORT || 3000;

const SHARED_SECRET  = process.env.SHARED_SECRET;
const VISITNJ_USER   = process.env.VISITNJ_USERNAME;
const VISITNJ_PASS   = process.env.VISITNJ_PASSWORD;
const NJWINES_USER   = process.env.NJWINES_USERNAME;
const NJWINES_PASS   = process.env.NJWINES_PASSWORD;
const LOCALWINE_USER = process.env.LOCALWINE_USERNAME;
const LOCALWINE_PASS = process.env.LOCALWINE_PASSWORD;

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
app.post('/distribute', async (req, res) => {
  const { events, destinations } = req.body;

  if (!Array.isArray(events) || !Array.isArray(destinations)) {
    return res.status(400).json({ error: 'events and destinations must be arrays' });
  }

  const results = [];

  for (const destination of destinations) {
    for (const event of events) {
      const result = await dispatchOne(destination, event);
      results.push(result);
    }
  }

  return res.json({ results });
});

async function dispatchOne(destination, event) {
  const base = { event_id: event.id, event_title: event.title, destination };

  try {
    switch (destination) {
      case 'visitnj':
        await distributeToVisitNJ(event, { username: VISITNJ_USER, password: VISITNJ_PASS });
        return { ...base, status: 'success' };

      case 'njwines':
        await distributeToNJWines(event, { username: NJWINES_USER, password: NJWINES_PASS });
        return { ...base, status: 'success' };

      case 'localwine':
        await distributeToLocalWine(event, { username: LOCALWINE_USER, password: LOCALWINE_PASS });
        return { ...base, status: 'success' };

      default:
        return { ...base, status: 'error', detail: `Unknown destination: ${destination}` };
    }
  } catch (err) {
    console.error(`[${destination}] ${event.title}:`, err.message);
    return { ...base, status: 'error', detail: err.message };
  }
}

app.listen(PORT, () => console.log(`Event Distributor Service listening on port ${PORT}`));

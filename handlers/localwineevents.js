import puppeteer from 'puppeteer';

const LOGIN_URL  = 'https://www.localwineevents.com/sign-in';
const SUBMIT_URL = 'https://www.localwineevents.com/submit/step-2/local';

export async function distributeToLocalWine(event, { username, password }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();

  try {
    // Step 1 — Log in.
    await page.goto(LOGIN_URL, { waitUntil: 'networkidle2' });
    await page.type('#email', username);
    await page.type('#password', password);
    await page.click('button.btn-primary');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 2 — Navigate to the event submission form.
    await page.goto(SUBMIT_URL, { waitUntil: 'networkidle2' });

    // Step 3 — Fill the form.
    await page.type('#title', event.title);
    await page.click('.ql-editor');
    await page.keyboard.type(stripHtml(event.description));
    await page.type('input[name="start[]"]', formatDate(event.start));
    await page.type('input[name="end[]"]', formatDate(event.end));
    await page.type('input[name="start_time[]"]', formatTime(event.start));
    await page.type('input[name="end_time[]"]', formatTime(event.end));

    if (event.venue) {
      await page.type('#venue', event.venue);          
    }
    if (event.address) {
      await page.type('#venue_address', event.address); 
    }
    if (event.city) {
      await page.type('#venue_city', event.city);            
    }
    if (event.state) {
      await page.type('#venue_administrative', event.state);
    }
    if (event.zip) {
      await page.type('#venue_postal_code', event.zip);               
    }
    if (event.phone) {
      await page.type('#phone', event.phone);
    }
    if (event.url) {
      await page.type('#url', event.url);              
    }

    await page.select('#free', event.is_free ? 'Free' : '');
    if (!event.is_free && event.price) {
      await page.type('#price', event.price);
    }

    // Step 4 — Submit main form.
    await page.click('button.btn-md');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 5 — Add-ons page. Click the same button every time.
    await page.click('#exposure-form button.btn-primary');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 6 — Registration/ticketing page. Expand the dropdown then click "No Thanks".
    await page.click('a[href="#collapsePitch"]');
    await page.waitForSelector('#collapsePitch.show', { timeout: 3000 });
    await page.click('#collapsePitch a.btn-muted');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 7 — Detect success or failure.
    const successEl = await page.$('.success-message, .alert-success').catch(() => null); // TODO: confirm success selector
    if (!successEl) {
      const errorEl = await page.$('.error-message, .alert-danger').catch(() => null);
      if (errorEl) {
        const msg = await errorEl.evaluate(el => el.textContent);
        throw new Error(`LocalWineEvents form error: ${msg.trim()}`);
      }
    }
  } finally {
    await browser.close();
  }
}

function launchOptions() {
  return {
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  };
}

function stripHtml(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function formatDate(datetime) {
  const d = new Date(datetime);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

function formatTime(datetime) {
  const d = new Date(datetime);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

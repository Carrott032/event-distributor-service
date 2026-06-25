import puppeteer from 'puppeteer';

const LOGIN_URL  = 'https://www.localwineevents.com/sign-in';
const SUBMIT_URL = 'https://www.localwineevents.com/submit/step-2/local';

export async function distributeToLocalWine(event, { username, password }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();

  try {
    // Step 1 — Log in.
    console.log('[localwine] Step 1: Logging in');
    await page.goto(LOGIN_URL, { waitUntil: 'load' });
    await page.waitForSelector('#email', { visible: true });
    await page.type('#email', username);
    await page.type('#password', password);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
      page.click('button.btn-primary'),
    ]);

    // Step 2 — Navigate to the event submission form.
    console.log('[localwine] Step 2: Navigating to submission form');
    await page.goto(SUBMIT_URL, { waitUntil: 'load' });

    // Step 3 — Fill the form.
    console.log('[localwine] Step 3: Filling title');
    await page.type('#title', event.title);
    console.log('[localwine] Step 3: Filling description');
    await page.click('.ql-editor');
    await page.keyboard.type(stripHtml(event.description));
    console.log('[localwine] Step 3: Filling dates');
    // Resolve end datetime — fall back to start + 3 hours if missing or invalid.
    const startDt = new Date(event.start);
    const rawEnd  = event.end ? new Date(event.end) : null;
    const endDt   = (rawEnd && !isNaN(rawEnd.getTime())) ? rawEnd : new Date(startDt.getTime() + 3 * 60 * 60 * 1000);
    console.log('[localwine] Step 3: start =', event.start, '| end =', event.end, '| using end =', endDt.toISOString());
    await page.type('input[name="start[]"]', formatDate(event.start));
    await page.type('input[name="start_time[]"]', formatTime(event.start));
    // End fields may have pre-filled default values — use direct assignment to replace, not append.
    await page.$eval('[name="end[]"]', (el, val) => {
      el.value = val;
      el.dispatchEvent(new Event('input',  { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, formatDateFromObj(endDt));
    await page.$eval('[name="end_time[]"]', (el, val) => {
      el.value = val;
      el.dispatchEvent(new Event('input',  { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, formatTimeFromObj(endDt));
    // Venue fields — fall back to Sharrott Winery defaults if the event has no venue data.
    const venueName  = event.venue   || 'Sharrott Winery';
    const venueAddr  = event.address || '370 South Egg Harbor Road';
    const venueCity  = event.city    || 'Hammonton';
    const venueState = event.state   || 'NJ';
    const venueZip   = event.zip     || '08037';
    const venuePhone = event.phone   || '609-567-9463';
    console.log('[localwine] Step 3: Filling venue fields');
    await page.waitForSelector('#venue', { visible: true });
    await page.type('#venue', venueName, { delay: 50 });
    await page.keyboard.press('Escape');
    console.log('[localwine] Step 3: Address value:', venueAddr);
    await page.waitForSelector('#venue_address', { visible: true });
    await page.$eval('#venue_address', (el, val) => {
      el.value = val;
      el.dispatchEvent(new Event('input',  { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, venueAddr);
    await page.waitForSelector('#venue_city', { visible: true });
    await page.type('#venue_city', venueCity, { delay: 50 });
    await page.waitForSelector('#venue_administrative', { visible: true });
    await page.type('#venue_administrative', venueState, { delay: 50 });
    await page.waitForSelector('#venue_postal_code', { visible: true });
    await page.type('#venue_postal_code', venueZip, { delay: 50 });
    await page.waitForSelector('#phone', { visible: true });
    await page.type('#phone', venuePhone, { delay: 50 });
    if (event.url) {
      await page.waitForSelector('#url', { visible: true });
      await page.type('#url', event.url, { delay: 50 });
    }
    console.log('[localwine] Step 3: Filling price');
    await page.select('#free', event.is_free ? 'Free' : '');
    if (!event.is_free && event.price) {
      // Wait for the price field to become visible after selecting "not free".
      await page.waitForSelector('#free-dependent #price', { visible: true, timeout: 5000 });
      await page.type('#free-dependent #price', event.price);
    }

    // Step 4 — Submit main form.
    console.log('[localwine] Step 4: Submitting main form');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15000 }).catch(() => null),
      page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const next = buttons.find(b => b.textContent.includes('Next Step'));
        if (next) next.click();
        else console.error('Next Step button not found');
      }),
    ]);
    console.log('[localwine] Step 4: URL after submit:', page.url());
    // Log any validation errors visible on the page.
    const validationErrors = await page.evaluate(() => {
      const errors = Array.from(document.querySelectorAll('.invalid-feedback, .alert-danger, .error'));
      return errors.map(el => el.textContent.trim()).filter(t => t.length > 0);
    });
    if (validationErrors.length > 0) {
      console.log('[localwine] Step 4: Validation errors:', validationErrors);
    }

    // Step 5 — Exposure page: click "Basic Listing" (free) — the SELECT button without a price.
    console.log('[localwine] Step 5: Current URL after form submit:', page.url());
    if (!page.url().includes('/submit/step-3/')) {
      const errDetail = validationErrors.length ? validationErrors.join('; ') : 'form did not advance past step 2';
      throw new Error(`Form validation failed: ${errDetail}`);
    }
    console.log('[localwine] Step 5: Page title:', await page.title());
    await page.waitForSelector('#exposure-form button', { visible: true, timeout: 10000 });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load', timeout: 15000 }),
      page.evaluate(() => {
        const slug = document.querySelector('input[name="exposure_slug"][value="basic"]');
        if (!slug) throw new Error('Basic Listing SELECT button not found on exposure page');
        slug.closest('form').querySelector('button').click();
      }),
    ]);

    // Step 6 — Ticketing page: expand "No thanks" collapse and click "No Thanks".
    console.log('[localwine] Step 6: Ticketing page URL:', page.url());
    await page.waitForSelector('a[href="#collapsePitch"]', { visible: true, timeout: 20000 });
    await page.click('a[href="#collapsePitch"]');
    await page.waitForSelector('#collapsePitch.show', { timeout: 5000 });
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
      page.click('#collapsePitch a.btn-muted'),
    ]);

    // Step 7 — Detect success or failure.
    const confirmationUrl = page.url();
    console.log('[localwine] Step 7: Final URL:', confirmationUrl);

    // Log confirmation page content so we can see what actually happened.
    const pageText = await page.evaluate(() =>
      document.body.innerText.replace(/\s+/g, ' ').trim().substring(0, 800)
    );
    console.log('[localwine] Step 7: Confirmation page text:', pageText);

    // Look for the actual public listing URL on the confirmation page.
    // Pattern: /view/event/slug/ID
    const listingUrl = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      const match = links.find(a => /\/view\/event\/[^/]+\/\d+/.test(a.href));
      return match ? match.href : null;
    });
    if (listingUrl) {
      console.log('[localwine] Step 7: Public listing URL found:', listingUrl);
    } else {
      console.log('[localwine] Step 7: No public listing URL on confirmation page — checking all links');
      const allLinks = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href]')).map(a => a.href).join(', ')
      );
      console.log('[localwine] Step 7: All links on page:', allLinks);
    }

    const errorEl = await page.$('.error-message, .alert-danger').catch(() => null);
    if (errorEl) {
      const msg = await errorEl.evaluate(el => el.textContent);
      throw new Error(`LocalWineEvents form error: ${msg.trim()}`);
    }

    return listingUrl || confirmationUrl;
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
  return html
    .replace(/\[\/?\w[^\]]*\]/g, '')   // strip WordPress shortcodes e.g. [maxbutton ...]
    .replace(/&lt;[^&]*?&gt;/g, ' ')   // remove encoded HTML tags e.g. &lt;div ...&gt;
    .replace(/<[^>]+>/g, ' ')           // remove real HTML tags
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDate(datetime) {
  const d = new Date(datetime);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

function formatDateFromObj(d) {
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

function formatTime(datetime) {
  const d = new Date(datetime);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatTimeFromObj(d) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

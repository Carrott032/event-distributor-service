import puppeteer from 'puppeteer';

const LOGIN_URL  = 'https://www.localwineevents.com/sign-in';
const SUBMIT_URL = 'https://www.localwineevents.com/submit/step-2/local';

export async function distributeToLocalWine(event, { username, password }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();

  try {
    // Step 1 — Log in.
    console.log('[localwine] Step 1: Logging in');
    await page.goto(LOGIN_URL, { waitUntil: 'networkidle2' });
    await page.type('#email', username);
    await page.type('#password', password);
    await page.click('button.btn-primary');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 2 — Navigate to the event submission form.
    console.log('[localwine] Step 2: Navigating to submission form');
    await page.goto(SUBMIT_URL, { waitUntil: 'networkidle2' });

    // Step 3 — Fill the form.
    console.log('[localwine] Step 3: Filling title');
    await page.type('#title', event.title);
    console.log('[localwine] Step 3: Filling description');
    await page.click('.ql-editor');
    await page.keyboard.type(stripHtml(event.description));
    console.log('[localwine] Step 3: Filling dates');
    await page.type('input[name="start[]"]', formatDate(event.start));
    await page.type('input[name="end[]"]', formatDate(event.end));
    await page.type('input[name="start_time[]"]', formatTime(event.start));
    await page.type('input[name="end_time[]"]', formatTime(event.end));
    console.log('[localwine] Step 3: Filling venue fields');
    if (event.venue) {
      await page.waitForSelector('#venue', { visible: true });
      await page.type('#venue', event.venue, { delay: 50 });
      // Dismiss any autocomplete dropdown that may appear.
      await page.keyboard.press('Escape');
    }
    console.log('[localwine] Step 3: Address value:', event.address);
    if (event.address) {
      await page.waitForSelector('#venue_address', { visible: true });
      await page.$eval('#venue_address', (el, val) => {
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, event.address);
    } else {
      console.log('[localwine] Step 3: WARNING — address is empty, form will fail validation');
    }
    if (event.city) {
      await page.waitForSelector('#venue_city', { visible: true });
      await page.type('#venue_city', event.city, { delay: 50 });
    }
    if (event.state) {
      await page.waitForSelector('#venue_administrative', { visible: true });
      await page.type('#venue_administrative', event.state, { delay: 50 });
    }
    if (event.zip) {
      await page.waitForSelector('#venue_postal_code', { visible: true });
      await page.type('#venue_postal_code', event.zip, { delay: 50 });
    }
    if (event.phone) {
      await page.waitForSelector('#phone', { visible: true });
      await page.type('#phone', event.phone, { delay: 50 });
    }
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

    // Step 5 — Add-ons page.
    console.log('[localwine] Step 5: Current URL after form submit:', page.url());
    console.log('[localwine] Step 5: Page title:', await page.title());
    await page.waitForSelector('#exposure-form button.btn-primary', { visible: true, timeout: 10000 });
    await page.click('#exposure-form button.btn-primary');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 6 — Registration/ticketing page.
    console.log('[localwine] Step 6: Ticketing page URL:', page.url());
    const collapseTrigger = await page.$('a[href="#collapsePitch"]').catch(() => null);
    if (collapseTrigger) {
      await page.click('a[href="#collapsePitch"]');
      await page.waitForSelector('#collapsePitch.show', { timeout: 3000 });
      await page.click('#collapsePitch a.btn-muted');
      await page.waitForNavigation({ waitUntil: 'networkidle2' });
    } else {
      // Page structure differs — log all links to find the right selector.
      const links = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a')).map(a => ({ text: a.textContent.trim(), href: a.getAttribute('href') }))
      );
      console.log('[localwine] Step 6: Links on page:', JSON.stringify(links));
    }

    // Step 7 — Detect success or failure.
    const successEl = await page.$('h3.mb-3').catch(() => null);
    if (successEl) {
      const text = await successEl.evaluate(el => el.textContent);
      if (!text.includes('Your listing has been submitted')) {
        throw new Error(`LocalWineEvents: unexpected page after submission — ${text.trim()}`);
      }
    } else {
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

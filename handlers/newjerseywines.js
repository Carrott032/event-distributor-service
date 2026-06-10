import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
puppeteer.use(StealthPlugin());

const LOGIN_URL  = 'https://www.newjerseywines.com/wp-login.php';
const SUBMIT_URL = 'https://www.newjerseywines.com/events/community/add/';

export async function distributeToNJWines(event, { username, password }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();

  try {
    // Step 1 — Log in (skip if the form is public and login is not required).
    if (username && password) {
      await page.goto(LOGIN_URL, { waitUntil: 'load' });
      console.log('[njwines] Step 1: Login page URL:', page.url());
      await page.waitForSelector('#user_login', { visible: true });
      await page.type('#user_login', username);
      await page.type('#user_pass', password);
      await page.click('#wp-submit');
      // Wait for either a successful redirect or a login error message.
      await Promise.race([
        page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
        page.waitForSelector('#login_error', { timeout: 30000 }),
      ]).catch(() => null);
      const postLoginUrl = page.url();
      console.log('[njwines] Step 1: Post-login URL:', postLoginUrl);
      if (postLoginUrl.includes('wp-login.php')) {
        const errEl = await page.$('#login_error').catch(() => null);
        const bodyText = await page.evaluate(() => document.body?.innerText?.substring(0, 500) ?? '');
        console.log('[njwines] Step 1: Page body after login:', bodyText);
        const errMsg = errEl ? await errEl.evaluate(el => el.textContent.trim()) : 'unknown — possibly Cloudflare challenge';
        throw new Error(`NJ Wines login failed: ${errMsg}`);
      }
    }

    // Step 2 — Navigate to the event submission form.
    await page.goto(SUBMIT_URL, { waitUntil: 'load' });
    console.log('[njwines] Step 2: URL after nav:', page.url());
    console.log('[njwines] Step 2: Page title:', await page.title());

    // Step 3 — Fill the form.
    await page.type('#post_title', event.title);
    await page.click('#tinymce');
    await page.keyboard.type(stripHtml(event.description));
    await page.type('#EventStartDate', formatDate(event.start));
    await page.type('#EventStartTime', formatTime(event.start));
    await page.type('#EventEndDate', formatDate(event.end));
    await page.type('#EventEndTime', formatTime(event.end));

    if (event.venue) {
      // Select2 dropdown — must click to open, type to search, then click the result.
      await page.click('#select2-saved_tribe_venue-container');
      await page.waitForSelector('.select2-search__field', { visible: true });
      await page.type('.select2-search__field', event.venue);
      await page.waitForSelector('.select2-results__option', { visible: true });
      await page.click('.select2-results__option');
    }
    if (event.url) {
      await page.type('#EventURL', event.url);   
    }

    // Step 4 — Submit.
    await page.click('#post');
    await page.waitForNavigation({ waitUntil: 'networkidle2' });

    // Step 5 — Detect success or failure.
    const successEl = await page.$('.tribe-community-notice-success').catch(() => null);
    if (!successEl) {
      const errorEl = await page.$('.tribe-community-notice-error').catch(() => null);
      if (errorEl) {
        const msg = await errorEl.evaluate(el => el.textContent);
        throw new Error(`NJ Wines form error: ${msg.trim()}`);
      }
      throw new Error('NJ Wines: submission may have failed — success message not found.');
    }

    return page.url();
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
    .replace(/&lt;[^&]*?&gt;/g, ' ')  // remove encoded HTML tags e.g. &lt;div ...&gt;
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

function formatTime(datetime) {
  const d = new Date(datetime);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
}

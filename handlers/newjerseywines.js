import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { writeFileSync, unlinkSync } from 'fs';
puppeteer.use(StealthPlugin());

const LOGIN_URL  = 'https://www.newjerseywines.com/wp-login.php';
const SUBMIT_URL = 'https://www.newjerseywines.com/events/community/add/';

export async function distributeToNJWines(event, { cookies }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();

  try {
    // Step 1 — Inject session cookies (avoids Cloudflare-protected login form).
    console.log('[njwines] Step 1: Injecting session cookies');
    if (!cookies || cookies.length === 0) throw new Error('NJ Wines: no session cookies provided — set NJWINES_COOKIES in Railway');
    await page.setCookie(...cookies);

    // Step 2 — Navigate to the event submission form.
    await page.goto(SUBMIT_URL, { waitUntil: 'load' });
    console.log('[njwines] Step 2: URL after nav:', page.url());
    console.log('[njwines] Step 2: Page title:', await page.title());

    // Step 3 — Fill the form.
    console.log('[njwines] Step 3: Filling title');
    await page.waitForSelector('#post_title', { visible: true });
    await page.type('#post_title', event.title);
    console.log('[njwines] Step 3: Filling description');
    // TinyMCE lives in an iframe — set content via its JS API, then trigger save
    // so the underlying textarea is synced before form submission.
    await page.waitForFunction(() => window.tinyMCE && tinyMCE.activeEditor, { timeout: 10000 });
    await page.evaluate((text) => {
      tinyMCE.activeEditor.setContent(text);
      tinyMCE.activeEditor.save();
    }, stripHtml(event.description));
    console.log('[njwines] Step 3: Filling dates');
    await page.type('#EventStartDate', formatDate(event.start));
    await page.type('#EventStartTime', formatTime(event.start));
    await page.type('#EventEndDate', formatDate(event.end));
    await page.type('#EventEndTime', formatTime(event.end));

    console.log('[njwines] Step 3: Filling venue');
    if (event.venue) {
      // Select2 dropdown — must click to open, type to search, then click the result.
      await page.click('#select2-saved_tribe_venue-container');
      await page.waitForSelector('.select2-search__field', { visible: true, timeout: 5000 });
      await page.type('.select2-search__field', event.venue);
      await page.waitForSelector('.select2-results__option', { visible: true, timeout: 5000 });
      await page.click('.select2-results__option');
    }
    console.log('[njwines] Step 3: Filling URL');
    if (event.url) {
      await page.type('#EventURL', event.url);
    }

    // Upload featured image.
    if (event.image_url) {
      console.log('[njwines] Step 3: Uploading image');
      const imgResponse = await fetch(event.image_url);
      const buffer = Buffer.from(await imgResponse.arrayBuffer());
      const ext = (event.image_url.split('.').pop().split('?')[0] || 'jpg').toLowerCase();
      const tempPath = `/tmp/njwines-img-${Date.now()}.${ext}`;
      writeFileSync(tempPath, buffer);
      const fileInput = await page.$('#event_image');
      if (fileInput) await fileInput.uploadFile(tempPath);
      unlinkSync(tempPath);
    }

    // Step 4 — Submit.
    console.log('[njwines] Step 4: Submitting');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
      page.click('#post'),
    ]).catch(async () => {
      const url = page.url();
      const body = await page.evaluate(() => document.body?.innerText?.substring(0, 800) ?? '');
      // Check for HTML5 validation — find any invalid fields.
      const invalidFields = await page.evaluate(() =>
        Array.from(document.querySelectorAll(':invalid')).map(el => ({
          id: el.id, name: el.name, type: el.type, value: el.value?.substring(0, 50),
        }))
      );
      console.log('[njwines] Step 4: Navigation timeout — URL:', url);
      console.log('[njwines] Step 4: Invalid fields:', JSON.stringify(invalidFields));
      console.log('[njwines] Step 4: Page body:', body);
      throw new Error('NJ Wines: submit navigation timed out');
    });

    // Step 5 — Detect success or failure.
    console.log('[njwines] Step 5: URL after submit:', page.url());
    const successEl = await page.$('.tribe-community-notice-success').catch(() => null);
    if (successEl) {
      const msg = await successEl.evaluate(el => el.textContent.trim());
      console.log('[njwines] Step 5: Success message:', msg);
    } else {
      const errorEl = await page.$('.tribe-community-notice-error').catch(() => null);
      if (errorEl) {
        const msg = await errorEl.evaluate(el => el.textContent);
        throw new Error(`NJ Wines form error: ${msg.trim()}`);
      }
      const bodyText = await page.evaluate(() => document.body?.innerText?.substring(0, 500) ?? '');
      console.log('[njwines] Step 5: No success element — body:', bodyText);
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

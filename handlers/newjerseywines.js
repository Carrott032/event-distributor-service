import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { writeFileSync, unlinkSync } from 'fs';
puppeteer.use(StealthPlugin());

const LOGIN_URL  = 'https://www.newjerseywines.com/wp-login.php';
const SUBMIT_URL = 'https://www.newjerseywines.com/events/community/add/';

export async function distributeToNJWines(event, { cookies }) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();
  let imgTempPath = null;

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
    try {
      await page.waitForSelector('#post_title', { visible: true, timeout: 10000 });
    } catch {
      const bodyText = await page.evaluate(() => document.body?.innerText?.replace(/\s+/g, ' ').trim().substring(0, 400) ?? '');
      throw new Error(`#post_title not found — cookies may be expired. Page says: ${bodyText}`);
    }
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
    // Set date/time values directly to avoid overwriting pre-filled field values.
    await page.evaluate((sd, st, ed, et) => {
      const set = (sel, val) => {
        const el = document.querySelector(sel);
        if (el) { el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })); }
      };
      set('#EventStartDate', sd);
      set('#EventStartTime', st);
      set('#EventEndDate', ed);
      set('#EventEndTime', et);
      // Remove the hidden EventAllDay="yes" input so it isn't submitted,
      // then uncheck the visible checkbox to keep the UI consistent.
      document.querySelectorAll('input[type="hidden"][name="EventAllDay"]').forEach(el => el.remove());
      const allDay = document.querySelector('#EventAllDay');
      if (allDay) {
        allDay.checked = false;
        allDay.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, formatDate(event.start), formatTime(event.start), formatDate(event.end), formatTime(event.end));

    console.log('[njwines] Step 3: Filling venue and organizer');
    const venueLog = await page.evaluate(() => {
      const find = (name) => {
        const el = document.querySelector(`[name="${name}"]`);
        return el ? `${el.tagName} type=${el.type} value=${el.value}` : 'NOT FOUND';
      };
      return {
        venueID:  find('venue[VenueID][]'),
        venue:    find('venue[Venue][]'),
        orgID:    find('organizer[OrganizerID][]'),
        org:      find('organizer[Organizer][]'),
        allDay:   find('EventAllDay'),
      };
    });
    console.log('[njwines] Step 3: Field types:', JSON.stringify(venueLog));
    await page.evaluate(() => {
      const set = (sel, val) => {
        const el = document.querySelector(`[name="${sel}"]`);
        if (el) { el.value = val; el.dispatchEvent(new Event('change', { bubbles: true })); }
        else { console.warn('NOT FOUND:', sel); }
      };
      // Use existing Sharrott Winery venue/organizer IDs — avoids creating duplicates.
      set('venue[VenueID][]', '22481');
      set('venue[Venue][]', '');
      set('organizer[OrganizerID][]', '27360');
      set('organizer[Organizer][]', '');
      // Remove hidden EventAllDay so it isn't submitted.
      document.querySelectorAll('input[type="hidden"][name="EventAllDay"]').forEach(el => el.remove());
      const allDay = document.querySelector('#EventAllDay');
      if (allDay) { allDay.checked = false; allDay.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    console.log('[njwines] Step 3: Filling URL');
    if (event.url) {
      await page.type('#EventURL', event.url);
    }
    console.log('[njwines] Step 3: Filling cost');
    await page.evaluate((isFree, price) => {
      const el = document.querySelector('#EventCost');
      if (!el) return;
      if (isFree) { el.value = '0'; }
      else if (price) { el.value = price; }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, event.is_free, event.price || '');

    // Select "Live Music" category when the event title contains "live music".
    if (/live music/i.test(event.title)) {
      console.log('[njwines] Step 3: Selecting Live Music category');
      try {
        const searchInput = await page.$('input.select2-search__field[placeholder="Search from existing categories"]');
        if (!searchInput) throw new Error('category search input not found');
        await searchInput.click();
        await searchInput.type('Live');
        // Trigger Select2 search events so it filters results.
        await page.evaluate(() => {
          const el = document.querySelector('input.select2-search__field[placeholder="Search from existing categories"]');
          if (el) {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'e' }));
          }
        });
        // Wait for results, then log whatever appeared.
        await page.waitForSelector('.select2-results__option', { visible: true, timeout: 8000 });
        await new Promise(r => setTimeout(r, 600));
        const found = await page.evaluate(() => {
          const opts = Array.from(document.querySelectorAll('.select2-results__option'));
          console.log('[njwines] Category options:', opts.map(o => o.textContent.trim()).join(' | '));
          const match = opts.find(o => /live music/i.test(o.textContent));
          if (match) { match.click(); return true; }
          return opts.map(o => o.textContent.trim()).join(' | ');
        });
        if (found === true) {
          console.log('[njwines] Step 3: Live Music category selected');
        } else {
          console.warn('[njwines] Step 3: Live Music not found — options were:', found);
        }
      } catch (e) {
        console.warn('[njwines] Step 3: Could not select category:', e.message);
      }
    }

    // Upload featured image — keep temp file alive until after form submission.
    if (event.image_url) {
      console.log('[njwines] Step 3: Uploading image');
      const imgResponse = await fetch(event.image_url);
      const buffer = Buffer.from(await imgResponse.arrayBuffer());
      const ext = (event.image_url.split('.').pop().split('?')[0] || 'jpg').toLowerCase();
      imgTempPath = `/tmp/njwines-img-${Date.now()}.${ext}`;
      writeFileSync(imgTempPath, buffer);
      const fileInput = await page.$('#event_image');
      if (fileInput) await fileInput.uploadFile(imgTempPath);
    }

    // Step 4 — Log form field values, then submit.
    console.log('[njwines] Step 4: Submitting');
    const formData = await page.evaluate(() => {
      const btn = document.querySelector('#post');
      const form = btn?.closest('form');
      if (!form) return { error: 'submit button or form not found' };
      return {
        action: form.action,
        fields: Object.fromEntries(
          Array.from(form.elements)
            .filter(e => e.name)
            .map(e => [e.name, e.value?.substring(0, 80)])
        ),
      };
    });
    console.log('[njwines] Step 4: Form data:', JSON.stringify(formData));
    await page.click('#post');
    await Promise.race([
      page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }),
      page.waitForSelector('.tribe-community-notice-success, .tribe-community-notice-error', { timeout: 30000 }),
    ]).catch(() => null);
    console.log('[njwines] Step 4: URL after submit:', page.url());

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
    if (imgTempPath) unlinkSync(imgTempPath);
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

function formatTime(datetime) {
  const d = new Date(datetime);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:00`;
}

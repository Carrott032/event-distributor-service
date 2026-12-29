import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { writeFileSync, unlinkSync } from 'fs';
import { fileURLToPath } from 'url';
puppeteer.use(StealthPlugin());

const LOGIN_URL  = 'https://www.newjerseywines.com/wp-login.php';
const SUBMIT_URL = 'https://www.newjerseywines.com/events/community/add/';
const DEFAULT_IMAGE_PATH = fileURLToPath(new URL('../assets/default-event.jpg', import.meta.url));

export async function distributeToNJWines(event, credentials) {
  try {
    return await submitEvent(event, credentials, false);
  } catch (err) {
    // The site rejected the image — retry once with the bundled default image.
    if (/images must be|not an image/i.test(err.message)) {
      console.warn('[njwines] Image rejected by NJ Wines — retrying with default image');
      return await submitEvent(event, credentials, true);
    }
    throw err;
  }
}

async function submitEvent(event, { cookies, username, password }, useDefaultImage) {
  const browser = await puppeteer.launch(launchOptions());
  const page    = await browser.newPage();
  let imgTempPath = null;

  try {
    // Step 1 — Inject session cookies if we have them (fastest path, skips the login form).
    if (cookies && cookies.length > 0) {
      console.log('[njwines] Step 1: Injecting session cookies');
      await page.setCookie(...cookies);
    } else {
      console.log('[njwines] Step 1: No session cookies — will log in with username/password');
    }

    // Step 2 — Navigate to the event submission form; log in via the form if prompted.
    await page.goto(SUBMIT_URL, { waitUntil: 'load' });
    console.log('[njwines] Step 2: URL after nav:', page.url());
    console.log('[njwines] Step 2: Page title:', await page.title());

    if (!(await page.$('#post_title')) && (await page.$('#user_login'))) {
      console.log('[njwines] Step 2: Login form shown (cookies missing/expired) — logging in');
      await loginWithForm(page, username, password);
      await page.goto(SUBMIT_URL, { waitUntil: 'load' });
      console.log('[njwines] Step 2: URL after login:', page.url());
    }

    // Step 3 — Fill the form.
    console.log('[njwines] Step 3: Filling title');
    try {
      await page.waitForSelector('#post_title', { visible: true, timeout: 10000 });
    } catch {
      const bodyText = await pageText(page);
      throw new Error(`#post_title not found — login did not succeed. Page says: ${bodyText}`);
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
        // Inject the Live Music term ID (580) directly — bypasses the AJAX search.
        const result = await page.evaluate(() => {
          const sel = document.querySelector('select[name="tax_input[tribe_events_cat][]"]');
          if (!sel) return 'category select not found';
          const opt = new Option('Live Music', '580', true, true);
          sel.add(opt);
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          if (window.jQuery) window.jQuery(sel).trigger('change');
          return 'injected term 580';
        });
        console.log('[njwines] Step 3: Category result:', result);
      } catch (e) {
        console.warn('[njwines] Step 3: Could not select category:', e.message);
      } finally {
        // Close any open Select2 dropdown so it doesn't block form submission.
        await page.keyboard.press('Escape');
      }
    }

    // Upload featured image — keep temp file alive until after form submission.
    // NJ Wines only accepts png/jpg/gif; anything else falls back to the default image.
    if (event.image_url || useDefaultImage) {
      console.log('[njwines] Step 3: Uploading image');
      let uploadPath = DEFAULT_IMAGE_PATH;
      if (!useDefaultImage) {
        const img = await downloadImage(event.image_url);
        if (img) {
          imgTempPath = `/tmp/njwines-img-${Date.now()}.${img.ext}`;
          writeFileSync(imgTempPath, img.buffer);
          uploadPath = imgTempPath;
        } else {
          console.warn('[njwines] Step 3: Image is not png/jpg/gif — using default image');
        }
      } else {
        console.log('[njwines] Step 3: Using default image (retry)');
      }
      const fileInput = await page.$('#event_image');
      if (fileInput) await fileInput.uploadFile(uploadPath);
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

// Log in using the WordPress login form embedded on the community events pages.
async function loginWithForm(page, username, password) {
  if (!username || !password) {
    throw new Error('NJ Wines: session cookies expired and NJWINES_USERNAME / NJWINES_PASSWORD are not set');
  }

  await page.waitForSelector('#user_login', { visible: true, timeout: 10000 });
  await page.type('#user_login', username);
  await page.type('#user_pass', password);

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: 30000 }).catch(() => null),
    page.click('#wp-submit'),
  ]);
  console.log('[njwines] Login: URL after submit:', page.url());

  // Still seeing the login form (or a WP error box) means the login failed.
  const loginError = await page.$eval('#login_error, .login-error', el => el.textContent.trim()).catch(() => null);
  if (loginError) throw new Error(`NJ Wines login failed: ${loginError}`);

  const title = await page.title();
  if (/just a moment|attention required|cloudflare/i.test(title)) {
    throw new Error('NJ Wines login blocked by a Cloudflare challenge — refresh NJWINES_COOKIES manually');
  }

  if (await page.$('#user_login')) {
    throw new Error(`NJ Wines login failed — still on login form. Page says: ${await pageText(page)}`);
  }
  console.log('[njwines] Login: success');
}

// Download an image and confirm by its file signature that it is png, jpg or gif.
// Returns { buffer, ext } or null if it can't be fetched or is another format (e.g. webp).
async function downloadImage(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 4) return null;
    if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return { buffer, ext: 'jpg' };
    if (buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47]))) return { buffer, ext: 'png' };
    if (buffer.subarray(0, 3).toString('ascii') === 'GIF') return { buffer, ext: 'gif' };
    return null;
  } catch {
    return null;
  }
}

async function pageText(page) {
  return page.evaluate(() => document.body?.innerText?.replace(/\s+/g, ' ').trim().substring(0, 400) ?? '');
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

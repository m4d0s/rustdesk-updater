// Drives the LuCI page of the add-on in a real browser: every button the
// user can press, checking the toasts, the status block and the journal.
// usage: node ui-test.js http://ROUTER [screenshot-dir]
const { chromium } = require('playwright');

const base = process.argv[2];
const shots = process.argv[3];
let failed = 0;
const errors = [];

function ok(msg) { console.log('  ok   ' + msg); }
function bad(msg) { failed++; console.log('  FAIL ' + msg); }

(async () => {
	const browser = await chromium.launch();
	const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
	page.on('dialog', d => d.accept());
	page.on('pageerror', e => errors.push(String(e)));
	page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

	await page.goto(base + '/cgi-bin/luci/');
	await page.fill('input[name=luci_username]', 'root');
	await page.fill('input[name=luci_password]', '');
	await Promise.all([page.waitForNavigation(), page.press('input[name=luci_password]', 'Enter')]);

	const url = base + '/cgi-bin/luci/admin/services/rustdesk-server/updater';
	await page.goto(url);
	await page.waitForSelector('#rdu-status .rdu-box', { timeout: 30000 });
	ok('page loaded');
	errors.length = 0; // the login page itself logs expected 403 errors

	async function toast(timeout = 120000) {
		const el = await page.waitForSelector('.rdu-toast', { timeout });
		const text = (await el.textContent()).trim();
		const cls = await el.getAttribute('class');
		await el.click().catch(() => {});
		return { text, error: cls.includes('rdu-toast-error') };
	}

	// Waits for the final toast of a background task (the first one says it started).
	async function runTask(selector, label, expectError = false) {
		await page.click(selector);
		const first = await toast(30000);
		if (first.error) {
			(expectError ? ok : bad)(`${label}: ${first.text}`);
			return first;
		}
		await page.waitForSelector(`[data-rdu-action="check"]:not([disabled])`, { timeout: 120000 });
		const last = await toast(30000);
		(last.error === expectError ? ok : bad)(`${label}: «${first.text}» → «${last.text}»`);
		return last;
	}

	async function statusText() {
		return (await page.textContent('#rdu-status')).replace(/\s+/g, ' ');
	}

	async function shot(name) {
		if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
	}

	// Check
	await page.click('[data-rdu-action="check"]');
	let t = await toast(60000);
	(!t.error ? ok : bad)('check: ' + t.text);
	await shot('1-after-check');

	// Update / install / reinstall (one button)
	await runTask('[data-rdu-action="update"]', 'update button');
	await shot('2-after-update');
	let s = await statusText();
	/Последняя задача.*код|успешно/.test(s) ? ok('last task shown') : bad('last task not shown: ' + s);

	// The same button now reinstalls.
	const label = await page.textContent('[data-rdu-action="update"]');
	label.includes('Переустановить') ? ok('button says reinstall') : bad('button label: ' + label);
	await runTask('[data-rdu-action="update"]', 'reinstall button');

	// Delete
	await runTask('[data-rdu-action="delete"]', 'delete button');
	s = await statusText();
	s.includes('не найден') ? ok('status shows binaries removed') : bad('status after delete: ' + s);
	(await page.$('[data-rdu-action="delete"]')) ? bad('delete button still shown') : ok('delete button hidden');
	await shot('3-after-delete');

	// Install after delete
	const l2 = await page.textContent('[data-rdu-action="update"]');
	l2.includes('Установить') ? ok('button says install') : bad('button label after delete: ' + l2);
	await runTask('[data-rdu-action="update"]', 'install after delete');

	// Journal
	const log = await page.textContent('.rdu-log-output');
	/Запуск: удаление компонентов/.test(log) && /Завершено: удаление компонентов, код 0/.test(log)
		? ok('journal shows delete start and end') : bad('journal lacks delete lines');
	/Запуск: переустановка/.test(log) ? ok('journal shows reinstall') : bad('journal lacks reinstall');

	// Rollback from the settings tab
	await page.click('a[data-tab="settings"], li[data-tab="settings"] a');
	const rb = await page.waitForSelector('[data-rdu-action="rollback"]', { timeout: 10000 }).catch(() => null);
	if (rb) {
		const v = await rb.getAttribute('data-version');
		await runTask(`[data-rdu-action="rollback"][data-version="${v}"]`, 'rollback to ' + v);
	} else bad('no rollback button');
	await shot('4-settings');

	// Settings: turn on the debug journal and Save & Apply.
	const dbg = await page.$('.cbi-value[data-name="debug"] input[type=checkbox]');
	if (dbg) {
		await dbg.check();
		await page.click('.cbi-page-actions .cbi-button-apply');
		await page.waitForSelector('.alert-message, .notice', { timeout: 30000 }).catch(() => {});
		await page.waitForTimeout(6000);
		if (process.env.UCI_CMD) {
			const v = require('child_process').execSync(process.env.UCI_CMD + ' rustdesk-updater.main.debug').toString().trim();
			v === '1' ? ok('debug option saved') : bad('debug option is ' + v);
		}
	} else bad('no debug checkbox');
	await page.goto(url);
	await page.waitForSelector('#rdu-status .rdu-box', { timeout: 30000 });

	// Failure: the download fails
	if (process.env.FAIL_CMD) {
		require('child_process').execSync(process.env.FAIL_CMD);
		await page.click('a[data-tab="status"], li[data-tab="status"] a');
		const r = await runTask('[data-rdu-action="update"]', 'failing update shows error', true);
		/код/.test(r.text) ? ok('error toast has exit code') : bad('error toast without code: ' + r.text);
		await shot('5-error');
	}

	errors.length ? bad('browser errors: ' + errors.join(' | ')) : ok('no browser errors');
	await browser.close();
	console.log(failed ? `\nUI: ${failed} failed` : '\nUI: all passed');
	process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

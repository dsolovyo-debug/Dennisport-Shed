"""End-to-end test of the review site against a mock of the Apps Script web app.

Two separate 'devices' (desktop + phone) post notes, sync, reply and delete, exactly like
apps-script/Code.gs v2 behaves. Never touches the real Google Sheet: config.js is rewritten
to point at the local mock before the site is served.

    python3 tests/test_site.py            # uses Playwright's Chromium (CHROME=/path to override)
Exit code 1 if any check fails or the page logs an unexpected error.
"""
import json, os, pathlib, re, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
SITE = HERE.parent
WORK = pathlib.Path(tempfile.mkdtemp(prefix='shed_site_'))
shutil.rmtree(WORK)
shutil.copytree(SITE, WORK, ignore=shutil.ignore_patterns('.git', '.github', 'tests', 'tools'))
cfg = re.sub(r'WEBHOOK_URL: "[^"]*"', 'WEBHOOK_URL: "http://127.0.0.1:8766/exec"', (WORK / 'config.js').read_text())
assert '8766' in cfg and 'script.google.com/macros' not in cfg
(WORK / 'config.js').write_text(cfg)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', str(WORK), '-b', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
mock = subprocess.Popen([sys.executable, str(HERE / 'mock_ledger.py'), '8766'])
time.sleep(1.5)
LAUNCH = {'executable_path': os.environ['CHROME']} if os.environ.get('CHROME') else {}
get = lambda p: json.loads(urllib.request.urlopen('http://127.0.0.1:8766' + p).read())
errors = []
results = []


def check(name, cond):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name)


try:
    with sync_playwright() as p:
        br = p.chromium.launch(args=['--no-sandbox'], **LAUNCH)
        # ---------------- device A (desktop)
        ctxA = br.new_context(viewport={'width': 1400, 'height': 900})
        A = ctxA.new_page()
        A.on('pageerror', lambda e: errors.append('A: ' + str(e)))
        A.on('console', lambda m: m.type == 'error' and errors.append('A console: ' + m.text))
        A.goto('http://127.0.0.1:8765/index.html')
        A.wait_for_selector('#welcomeModal.open', timeout=5000)
        check('welcome dialog on first visit', A.is_visible('#welcomeModal'))
        A.click('#welcomeNames .choice-pill:has-text("Aunt")')
        A.click('#btnWelcomeStart')
        check('welcome closes after picking a name', not A.is_visible('#welcomeModal'))
        check('23 sheets listed', A.locator('.sheet-item').count() == 23)
        A.click('#btnAbout')
        A.wait_for_function("document.getElementById('aboutVersion').textContent.startsWith('v')")
        ver = json.loads((SITE / 'version.json').read_text())['version']
        check('About popup shows version, build and deploy time',
              A.inner_text('#aboutVersion') == 'v' + ver and 'ET' in A.inner_text('#aboutBuilt') and 'ET' in A.inner_text('#aboutDeployed'))
        A.click('#btnCloseAbout')
        A.wait_for_function("document.getElementById('sheetImg').naturalWidth > 0")
        check('sheet image loads at 3060 px', A.evaluate("document.getElementById('sheetImg').naturalWidth") == 3060)
                # go to A-201 and drop a pin by tap
        A.click('.sheet-item:has-text("A-201")')
        A.wait_for_function("document.getElementById('sheetImg').complete")
        A.click('#toolPin')
        vp = A.locator('#stageViewport').bounding_box()
        A.mouse.click(vp['x'] + vp['width'] * 0.45, vp['y'] + vp['height'] * 0.5)
        check('pin draft created on tap', A.evaluate("document.querySelectorAll('#markupSvg g').length") == 1)
        # drag in pin mode should pan, not add a pin
        A.mouse.move(vp['x'] + 300, vp['y'] + 300)
        A.mouse.down(); A.mouse.move(vp['x'] + 380, vp['y'] + 340, steps=6); A.mouse.up()
        check('drag in pin mode pans (pin stays #1)', A.evaluate("document.getElementById('composerTarget').textContent").endswith('#1'))
        A.click('#categoryPills .choice-pill:has-text("Change")')
        A.fill('#commentInput', '=SUM(A1) - move the door 6" to the left?  <b>bold</b>')
        A.click('#btnSaveComment')
        A.wait_for_timeout(800)
        rows = get('/rows')
        check('note reached the ledger', len(rows) == 1 and rows[0]['sheetId'] == 'A-201' and rows[0]['markupNum'] == 1 and rows[0]['reviewer'] == 'Aunt')
        check('category sent', rows and rows[0]['category'] == 'Change Request')
        check('html is shown as text', '<b>bold</b>' in A.inner_text('#commentsList') and A.locator('#commentsList b').count() == 0)
        check('own note has Delete', A.locator('.btn-del-card').count() == 1)
        # box on same sheet
        A.click('#toolBox')
        A.mouse.move(vp['x'] + 500, vp['y'] + 200); A.mouse.down(); A.mouse.move(vp['x'] + 650, vp['y'] + 320, steps=8); A.mouse.up()
        A.fill('#commentInput', 'Box note')
        A.click('#btnSaveComment'); A.wait_for_timeout(600)
        rows = get('/rows')
        check('box saved as #2', len(rows) == 2 and rows[1]['markupNum'] == 2 and rows[1]['markupType'] == 'box')
        # general note (no markup) on G-001
        A.click('.sheet-item:has-text("G-001")')
        A.fill('#commentInput', 'General note on the cover')
        A.click('#btnSaveComment'); A.wait_for_timeout(600)
        check('general note saved without markup', get('/rows')[-1]['markupType'] == 'none')
        # offline: next POST fails, note queued, then retried
        get('/fail?n=1')
        A.click('.sheet-item:has-text("S-101")')
        A.click('#toolPin'); A.mouse.click(vp['x'] + 400, vp['y'] + 300)
        A.fill('#commentInput', 'Queued while offline')
        A.click('#btnSaveComment'); A.wait_for_timeout(700)
        check('failed send is kept as Sending...', 'Sending' in A.inner_text('#commentsList') and len(get('/rows')) == 3)
        A.click('#btnRefresh'); A.wait_for_timeout(900)
        check('queued note sent on retry, not lost', len(get('/rows')) == 4 and 'Queued while offline' in A.inner_text('#commentsList'))

        # ---------------- device B (phone)
        ctxB = br.new_context(viewport={'width': 390, 'height': 800}, has_touch=True, is_mobile=True)
        B = ctxB.new_page()
        B.on('pageerror', lambda e: errors.append('B: ' + str(e)))
        B.goto('http://127.0.0.1:8765/index.html')
        B.wait_for_selector('#welcomeModal.open')
        B.fill('#welcomeOther', 'Uncle Bob')
        B.click('#btnWelcomeStart')
        B.wait_for_timeout(800)
        check('device B sees device A notes', B.inner_text('#mobileNotesCount') == '4')
        B.click('#btnToggleSheets'); B.wait_for_timeout(300)
        B.click('.sheet-item:has-text("A-201")'); B.wait_for_timeout(400)
        check('B sees A markups on A-201', B.evaluate("document.querySelectorAll('#markupSvg g.markup-interactive').length") == 2)
        # B cannot delete A's note
        B.click('#btnToggleComments'); B.wait_for_timeout(300)
        check('no Delete on other people\'s notes', B.locator('.btn-del-card').count() == 0)
        B.click('#btnCloseComments'); B.wait_for_timeout(300)
        # B pins on A-201 with stale numbering: server must renumber if clash
        B.click('#toolPin')
        vb = B.locator('#stageViewport').bounding_box()
        B.tap('#stageViewport', position={'x': vb['width'] * 0.25, 'y': vb['height'] * 0.55})
        B.wait_for_timeout(300)
        B.fill('#commentInput', 'Phone pin from uncle')
        try:
            B.click('#btnSaveComment', timeout=5000)
        except Exception as e:
            print('SAVE CLICK FAIL', str(e)[-700:]); raise
        B.wait_for_timeout(700)
        last = get('/rows')[-1]
        check('phone pin saved as #3 by Uncle Bob', last['markupNum'] == 3 and last['reviewer'] == 'Uncle Bob')
        # forced clash: post directly with markupNum 1 on A-201
        req = urllib.request.Request('http://127.0.0.1:8766/exec', data=json.dumps({'action': 'add', 'id': 'CMT-CLASH1', 'sheetId': 'A-201', 'markupType': 'pin', 'markupNum': 1, 'geometry': {'type': 'pin', 'x': .5, 'y': .5}, 'text': 'x', 'deviceKey': 'zzz', 'category': 'Note'}).encode(), headers={'Content-Type': 'text/plain'})
        r = json.loads(urllib.request.urlopen(req).read())
        check('server renumbers a clashing markup', r['markupNum'] == 4)
        # malicious markupType from outside is neutralised
        req = urllib.request.Request('http://127.0.0.1:8766/exec', data=json.dumps({'action': 'add', 'id': 'CMT-XSS1', 'sheetId': 'A-201', 'markupType': 'pin" onmouseover="alert(1)', 'text': '<img src=x onerror=alert(1)>', 'deviceKey': 'zzz'}).encode(), headers={'Content-Type': 'text/plain'})
        urllib.request.urlopen(req)
        # Dmitry replies in the Sheet; A refreshes and sees it
        aid = get('/rows')[0]['id']
        get('/reply?id=' + aid + '&text=Good%20idea%2C%20will%20do%20in%20Rev%20C')
        A.click('#btnRefresh'); A.wait_for_timeout(800)
        A.click('#tabAllComments')
        txt = A.inner_text('#commentsList')
        check('reply shows to the author', 'will do in Rev C' in txt and 'Answered' in txt)
        check('injected markup shows as text only', A.locator('#commentsList img').count() == 0 and A.evaluate("window.__x === undefined"))
        # A deletes own note (confirm dialog accepted)
        A.on('dialog', lambda d: d.accept())
        A.click('.sheet-item:has-text("A-201")'); A.click('#tabSheetComments')
        n_before = A.locator('.comment-card').count()
        A.locator('.comment-card:has-text("Box note") .btn-del-card').click()
        A.wait_for_timeout(700)
        rows = {r['id']: r for r in get('/rows')}
        check('own delete marks row Deleted', any(r['status'] == 'Deleted' and r['text'] == 'Box note' for r in rows.values()))
        # B tries to delete A's note via API with its own key -> refused
        keyB = B.evaluate("localStorage.getItem('shed_review_device_v2')")
        req = urllib.request.Request('http://127.0.0.1:8766/exec', data=json.dumps({'action': 'delete', 'id': aid, 'deviceKey': keyB}).encode(), headers={'Content-Type': 'text/plain'})
        r = json.loads(urllib.request.urlopen(req).read())
        check('server refuses deleting someone else\'s note', r['ok'] is False)
        # reload keeps reviewer + no welcome
        A.reload(); A.wait_for_timeout(800)
        check('returning visitor skips welcome', not A.is_visible('#welcomeModal'))
        check('reviewer remembered', A.evaluate("document.querySelector('#reviewerPills .choice-pill.active') && document.querySelector('#reviewerPills .choice-pill.active').dataset.reviewer") == 'Aunt')
        br.close()
finally:
    srv.terminate(); mock.terminate()
    shutil.rmtree(WORK, ignore_errors=True)

# The offline-retry check makes the mock answer 503 without CORS headers on purpose;
# the browser logs that as an error, which is expected.
unexpected = [e for e in errors if 'blocked by CORS policy' not in e and 'net::ERR_FAILED' not in e]
passed = sum(1 for _, ok in results if ok)
print(f'{passed} / {len(results)} passed; unexpected page errors: {unexpected}')
sys.exit(0 if passed == len(results) and results and not unexpected else 1)

"""Voice notes in Russian: the speaking-language picker drives the speech recognizer.

Uses a stub recognizer (no microphone): checks ru-RU is used, Cyrillic text and names
reach the mock ledger, the choice is remembered, and the picker hides without a speech API.
"""
import json, os, pathlib, re, shutil, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
HERE = pathlib.Path(__file__).resolve().parent
SITE = HERE.parent
W = pathlib.Path(tempfile.mkdtemp(prefix='shed_ru_')); shutil.rmtree(W)
shutil.copytree(SITE, W, ignore=shutil.ignore_patterns('.git', '.github', 'tests', 'tools'))
cfg = re.sub(r'WEBHOOK_URL: "[^"]*"', 'WEBHOOK_URL: "http://127.0.0.1:8771/exec"', (W / 'config.js').read_text()); (W / 'config.js').write_text(cfg); assert 'script.google.com/macros' not in cfg
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8770', '-d', str(W), '-b', '127.0.0.1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
mock = subprocess.Popen([sys.executable, str(HERE / 'mock_ledger.py'), '8771']); time.sleep(1.5)
LAUNCH = {'executable_path': os.environ['CHROME']} if os.environ.get('CHROME') else {}
STUB = """
window.__started = [];
class FakeSR { constructor(){ this.lang=''; } start(){ window.__started.push(this.lang); const self=this; setTimeout(()=>{ self.onstart && self.onstart();
  const res=[{0:{transcript:'Сделайте дверь шире'}, isFinal:true, length:1}]; self.onresult && self.onresult({results:res});
  self.onend && self.onend(); }, 50); } stop(){ this.onend && this.onend(); } }
window.webkitSpeechRecognition = FakeSR; window.SpeechRecognition = FakeSR;
"""
errs = []
results = []
def check(name, cond):
    results.append(bool(cond)); print(('PASS ' if cond else 'FAIL ') + name)

try:
    with sync_playwright() as p:
        br = p.chromium.launch(args=['--no-sandbox'], **LAUNCH)
        ctx = br.new_context(viewport={'width': 1300, 'height': 850}, locale='ru-RU'); ctx.add_init_script(STUB)
        A = ctx.new_page(); A.on('pageerror', lambda e: errs.append(str(e)))
        A.goto('http://127.0.0.1:8770/index.html'); A.wait_for_selector('#welcomeModal.open')
        A.fill('#welcomeOther', 'Тётя Галя'); A.click('#btnWelcomeStart')
        check('Russian phone defaults to Русский', A.inner_text('#speechLangRow .choice-pill.active') == 'Русский')
        A.click('#btnMic'); A.wait_for_timeout(300)
        check('recognizer started with ru-RU', A.evaluate('window.__started') == ['ru-RU'])
        check('dictated Russian text lands in the note', A.input_value('#commentInput') == 'Сделайте дверь шире')
        A.click('#btnSaveComment'); A.wait_for_timeout(700)
        rows = json.loads(urllib.request.urlopen('http://127.0.0.1:8771/rows').read())
        check('Cyrillic note and name reach the ledger', rows and rows[-1]['reviewer'] == 'Тётя Галя' and rows[-1]['text'] == 'Сделайте дверь шире')
        A.click('#speechLangRow .choice-pill:has-text("English")'); A.click('#btnMic'); A.wait_for_timeout(300)
        check('switching to English uses en-US', A.evaluate('window.__started')[-1:] == ['en-US'])
        A.reload(); A.wait_for_timeout(800)
        check('language choice remembered', A.inner_text('#speechLangRow .choice-pill.active') == 'English')
        check('Cyrillic shows on the card', 'Сделайте дверь шире' in A.inner_text('#commentsList'))
        ctx2 = br.new_context(locale='en-US'); ctx2.add_init_script(STUB); B = ctx2.new_page()
        B.goto('http://127.0.0.1:8770/index.html'); B.wait_for_timeout(600)
        check('English phone defaults to English', B.inner_text('#speechLangRow .choice-pill.active') == 'English')
        ctx3 = br.new_context(); ctx3.add_init_script('delete window.webkitSpeechRecognition; delete window.SpeechRecognition;')
        C = ctx3.new_page(); C.goto('http://127.0.0.1:8770/index.html'); C.wait_for_timeout(600)
        check('picker hidden without a speech API', not C.is_visible('#speechLangRow'))
        br.close()
finally:
    srv.terminate(); mock.terminate(); shutil.rmtree(W, ignore_errors=True)

print(f'{sum(results)} / {len(results)} passed; page errors: {errs}')
sys.exit(0 if results and all(results) and not errs else 1)

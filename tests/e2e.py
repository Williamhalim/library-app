"""Two browser contexts (computer and phone) syncing through a fake GitHub API.
Run: python3 tests/e2e.py   (needs: pip install playwright; playwright install chromium)"""
import base64, hashlib, json, pathlib, subprocess, sys, time
from playwright.sync_api import sync_playwright, expect

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/shots'); SHOTS.mkdir(exist_ok=True)
blobs, trees, commits = {}, {'t0': {}}, {'c0': 't0'}
ref = {'sha': 'c0'}

def git_sha(text):
    b = text.encode(); return hashlib.sha1(b'blob %d\0' % len(b) + b).hexdigest()

def api(route):
    req = route.request
    path = req.url.split('/repos/me/notes', 1)[1].split('?')[0]
    body = json.loads(req.post_data) if req.post_data else None
    cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*'}
    def reply(data, status=200): route.fulfill(status=status, headers=cors, content_type='application/json', body=json.dumps(data))
    if req.method == 'OPTIONS': return reply({})
    if path == '': return reply({'private': True, 'default_branch': 'main'})
    if path == '/git/ref/heads/main': return reply({'object': {'sha': ref['sha']}})
    if path.startswith('/git/commits/'): return reply({'tree': {'sha': commits[path.split('/')[-1]]}})
    if path.startswith('/git/trees/'):
        return reply({'tree': [{'path': p, 'sha': s, 'type': 'blob'} for p, s in trees[path.split('/')[-1]].items()]})
    if path.startswith('/git/blobs/'): return reply({'content': base64.b64encode(blobs[path.split('/')[-1]].encode()).decode()})
    if path == '/git/trees':
        files = dict(trees[body['base_tree']])
        for e in body['tree']: s = git_sha(e['content']); blobs[s] = e['content']; files[e['path']] = s
        tid = f't{len(trees)}'; trees[tid] = files; return reply({'sha': tid}, 201)
    if path == '/git/commits':
        cid = f'c{len(commits)}'; commits[cid] = body['tree']; return reply({'sha': cid}, 201)
    if path == '/git/refs/heads/main': ref['sha'] = body['sha']; return reply({})
    reply({'message': 'unknown'}, 404)

server = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '-d', str(ROOT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
errors = []
try:
  with sync_playwright() as p:
    browser = p.chromium.launch()
    def device(**kw):
        ctx = browser.new_context(**kw)
        ctx.route('https://api.github.com/**', api)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: m.type == 'error' and 'ERR_INTERNET' not in m.text and not m.location['url'].endswith('/x') and errors.append(m.text))
        page.goto('http://localhost:8765/'); page.wait_for_selector('#results .none')
        return ctx, page
    def connect(pg, phone=False):
        if phone: pg.click('#menu')
        pg.click('#openSettings'); pg.fill('#repo', 'me/notes'); pg.fill('#token', 'x'); pg.click('#syncForm .primary')
        expect(pg.locator('#syncMsg')).to_contain_text('Synced'); pg.click('#closeSettings')
    def sync(pg):
        pg.evaluate("window.dispatchEvent(new Event('online'))"); pg.wait_for_timeout(700)
    def write(pg, title, text, cat='', tags=()):
        pg.click('#new'); pg.fill('#title', title)
        if pg.locator('[data-mode=write]').get_attribute('aria-pressed') != 'true': pg.click('[data-mode=write]')
        pg.fill('#body', text); pg.fill('#category', cat)
        for t in tags: pg.fill('#tagInput', t); pg.press('#tagInput', 'Enter')
        expect(pg.locator('#saved')).to_have_text('Saved')

    cctx, pc = device(viewport={'width': 1280, 'height': 780})
    connect(pc)
    write(pc, 'Memory is reconstruction', '## Idea\nWe **rebuild** memories each time we recall them.\n\n- Open question: does writing fix them?\n- <img src=x onerror="window.pwned=1">', 'Psychology', ['memory', 'learning'])
    write(pc, 'Gardens over streams', 'Notes should grow, not scroll past.', 'Writing', ['learning'])
    pc.click('#pin'); sync(pc)
    assert len(trees[commits[ref['sha']]]) == 2

    mctx, phone = device(viewport={'width': 390, 'height': 800}, is_mobile=True, has_touch=True)
    connect(phone, True)
    expect(phone.locator('.item')).to_have_count(2)

    # search and filters
    phone.fill('#search', 'rebuild psych'); expect(phone.locator('.item')).to_have_count(1)
    phone.screenshot(path=SHOTS / 'phone-search.png'); phone.fill('#search', '')
    phone.click('#menu'); phone.locator('#facets button', has_text='learning').first.click()
    phone.screenshot(path=SHOTS / 'phone-browse.png'); phone.click('#scrim', position={'x': 370, 'y': 400})
    expect(phone.locator('.item')).to_have_count(2)
    phone.locator('#chips button').click()

    # offline edits on both devices to the same note
    mctx.set_offline(True)
    phone.locator('.item', has_text='Gardens').click(); phone.click('[data-mode=write]')
    phone.fill('#body', 'Phone version, written offline.'); expect(phone.locator('#saved')).to_have_text('Saved')
    pc.locator('.item', has_text='Gardens').click(); pc.click('[data-mode=write]')
    pc.fill('#body', 'Computer version.'); expect(pc.locator('#saved')).to_have_text('Saved'); sync(pc)
    mctx.set_offline(False); sync(phone); sync(pc)
    for pg in (pc, phone):
        pg.evaluate("location.hash=''"); expect(pg.locator('.item')).to_have_count(3)
        expect(pg.locator('.item', has_text='conflicted copy')).to_have_count(1)

    # a remote change shows up in the open note
    pc.locator('.item', has_text='Memory').click(); phone.locator('.item', has_text='Memory').click()
    pc.click('[data-mode=write]'); pc.press('#body', 'Control+End'); pc.type('#body', '\nAdded on the computer.')
    expect(pc.locator('#saved')).to_have_text('Saved'); sync(pc); sync(phone)
    assert 'Added on the computer.' in phone.input_value('#body')
    phone.screenshot(path=SHOTS / 'phone-note.png')
    pc.click('[data-mode=split]'); pc.screenshot(path=SHOTS / 'computer.png')
    assert pc.evaluate('window.pwned') is None

    # delete, trash, restore
    pc.click('#trash'); expect(pc.locator('.item')).to_have_count(2)
    pc.locator('#views button', has_text='Trash').click(); pc.locator('.item').click(); pc.click('#trash')
    expect(pc.locator('.item')).to_have_count(0); pc.locator('#views button', has_text='All notes').click()
    expect(pc.locator('.item')).to_have_count(3)

    # export, then import into an empty device
    pc.click('#openSettings')
    with pc.expect_download() as d: pc.click('#export')
    zpath = SHOTS / 'export.zip'; d.value.save_as(zpath); pc.screenshot(path=SHOTS / 'settings.png'); pc.click('#closeSettings')
    _, fresh = device()
    fresh.click('#openSettings'); fresh.set_input_files('#import', str(zpath))
    expect(fresh.locator('#backupMsg')).to_contain_text('Added 3'); fresh.click('#closeSettings')

    # the app opens with no network
    phone.evaluate('navigator.serviceWorker.ready.then(() => true)'); phone.wait_for_timeout(500)
    mctx.set_offline(True); phone.goto('http://localhost:8765/'); expect(phone.locator('.item')).to_have_count(3)
    browser.close()
  assert not errors, errors
  print('ALL BROWSER TESTS PASSED')
finally:
  server.terminate()
